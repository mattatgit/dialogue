// Stage 1 experiment. These read-only views are intentionally local to the test.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { Catalog } = require('../server/catalog.js');
const { ProjectRepo, workspaceId } = require('../server/git.js');
const { WorkspaceRequests } = require('../server/requests.js');
const { conversationDir, attachmentDir } = require('../server/conversation.js');
const { makeProject, sh } = require('./helpers/git-fixture.js');

function flatProjects(catalog) {
  return catalog.builds.map(build => ({
    id: build.id, name: build.name, containerId: build.projectId, sourceId: build.sourceId,
    slug: build.storageSlug, root: build.root, recipe: build.recipePath,
    workingCopy: build.workspaceId || (build.destinationRef && workspaceId(build.storageSlug, build.destinationRef)) || null
  }));
}

test('one existing Build per project keeps independent drafts, history and conversations on the original keys', async t => {
  const f = await makeProject({'index.html':'saved'});
  t.after(f.cleanup);
  const file = path.join(f.root, 'catalog.json');
  const legacy = {list: async () => []};
  const catalog = new Catalog(file, legacy);
  const container = await catalog.createProject('Collection');
  const source = await catalog.connect(container.id, 'https://github.com/example/fixture');
  const attempt = await catalog.startImport({projectId:container.id, sourceId:source.id, actorId:'fixture-member'});
  await catalog.patchImport(attempt.id, {state:'awaiting-confirmation'});
  const plan = await catalog.setPlan(attempt.id, {
    projectName:'Collection',
    builds:['site', 'dock'].map(root => ({name:'Study', target:'Web', root, ref:'main', destinationRef:'main'}))
  });
  await catalog.approve(attempt.id, plan.revision);
  const data = await catalog.snapshot();
  const workspacesRoot = path.join(f.root, 'workspaces');
  const requestPaths = {root:path.join(f.root, 'requests'), workspacesRoot};
  const requests = new WorkspaceRequests(requestPaths);
  const fixtures = [];
  for (const build of data.builds) {
    const repo = new ProjectRepo({slug:build.storageSlug, url:f.origin, reposRoot:path.join(f.root, 'repos'), workspacesRoot});
    await repo.ensure();
    const work = await repo.ensureWorkspace('main');
    const head = work.head.sha;
    sh(work.dir, 'tag', 'dialogue/main/V1', head);
    const tracked = path.join(work.dir, 'index.html');
    await fs.writeFile(tracked, 'staged '+build.root);
    sh(work.dir, 'add', 'index.html');
    await fs.writeFile(tracked, 'draft '+build.root);
    await fs.writeFile(path.join(work.dir, 'notes.txt'), build.root);
    const id = randomUUID();
    const sha = await repo.snapshotEdit(work, id, sh(work.dir, 'rev-parse', 'HEAD^{tree}'));
    const record = {id, workspaceId:work.id, status:'completed', feedback:build.root, snapshotSha:sha};
    requests.records.set(work.id, [record]);
    await requests.persist(work.id);
    const session = path.join(conversationDir(requests.root, work.id), 'session.jsonl');
    const attachment = path.join(attachmentDir(requests.root, work.id), id, 'brief.txt');
    for (const name of [session, attachment]) {
      await fs.mkdir(path.dirname(name), {recursive:true});
      await fs.writeFile(name, build.root);
    }
    fixtures.push({build, work, head, record, session, attachment});
  }
  const bytes = await fs.readFile(file);
  const rows = flatProjects(await new Catalog(file, legacy).snapshot());
  assert.deepEqual(rows, flatProjects(data));
  assert.deepEqual(rows.map(row => row.id), data.builds.map(build => build.id));
  assert.equal(new Set(rows.map(row => row.workingCopy)).size, 2);
  assert.equal(new Set(rows.map(row => row.recipe)).size, 2);
  const reopened = new WorkspaceRequests(requestPaths);
  await reopened.load();
  for (const {build, work, head, record, session, attachment} of fixtures) {
    const row = rows.find(project => project.id === build.id);
    assert.equal(row.workingCopy, work.id);
    assert.equal(row.slug, build.storageSlug);
    assert.equal(row.root, build.root);
    assert.equal(row.containerId, container.id);
    assert.equal(row.sourceId, source.id);
    assert.deepEqual(reopened.list(row.workingCopy), [record]);
    assert.equal(sh(work.dir, 'rev-parse', 'dialogue/main/V1'), head);
    assert.equal(sh(work.dir, 'show', record.snapshotSha+':index.html'), 'draft '+row.root);
    assert.equal(sh(work.dir, 'show', ':index.html'), 'staged '+row.root);
    assert.equal(await fs.readFile(path.join(work.dir, 'index.html'), 'utf8'), 'draft '+row.root);
    for (const name of [session, attachment, path.join(work.dir,'notes.txt')]) {
      assert.equal(await fs.readFile(name, 'utf8'), row.root);
    }
  }
  assert.deepEqual(await fs.readFile(file), bytes);
});

test('a legacy Build stays unresolved with multiple branch drafts and a detached historical checkout', async t => {
  const f = await makeProject();
  t.after(f.cleanup);
  const main = await f.repo.ensureWorkspace('main');
  const alt = await f.repo.ensureBranchFrom('study/alt', main.head.sha);
  const history = await f.repo.ensureWorkspace(main.head.sha);
  for (const work of [main, alt]) await fs.writeFile(path.join(work.dir, 'draft.txt'), work.id);
  const legacy = {list: async () => [{slug:f.repo.slug, name:'Study', repo:{url:f.origin}, createdAt:'2026-12-05'}]};
  const file = path.join(f.root, 'catalog.json');
  const [project] = flatProjects(await new Catalog(file, legacy).snapshot());
  assert.equal(project.workingCopy, null);
  const trees = await f.repo.openWorkspaces();
  assert.deepEqual(trees.filter(w => w.branch).map(w => w.branch).sort(), ['main','study/alt']);
  assert.deepEqual(trees.filter(w => w.detached).map(w => w.dir), [history.dir]);
  for (const work of [main, alt]) assert.equal(await fs.readFile(path.join(work.dir, 'draft.txt'), 'utf8'), work.id);
});
