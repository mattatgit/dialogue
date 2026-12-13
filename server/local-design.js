const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { CatalogError } = require('./catalog.js');
const { designIntent, claimsChange, genericReply } = require('./design-conversation.js');
const { desktopViewport, validViewport } = require('../js/design-viewport.mjs');
const { createOrigin, git, restoreTree, verifyRevision, savedOutput } = require('./design-revisions.js');

const problem = (status, message) => new CatalogError(status, message);
function requestViewport(size) {
  if (!validViewport(size)) throw problem(400, 'Invalid canvas viewport dimensions.');
  return {width:size.width, height:size.height};
}
function projectName(name) {
  if (typeof name !== 'string' || !name.trim() || name.trim().length > 160 || /[\x00-\x1f]/.test(name))
    throw problem(400, 'Enter a project name of up to 160 characters.');
  return name.trim();
}
class LocalDesign {
  constructor(options) {
    Object.assign(this, options);
    this.pending = new Map();
    this.opened = new Set();
    this.managed = new Map();
  }
  async record(id, identity, owner = false) {
    const row = (await this.catalog.snapshot()).builds.find(
      (b) => b.id === id && b.localDesign && !b.deleted && b.team === identity.workspace.id
    );
    if (!row) throw problem(404, 'Project not found.');
    if (owner && row.owner !== identity.user.id)
      throw problem(403, 'Only the project owner can change this project.');
    return row;
  }
  origin(id) {
    return path.join(this.data, 'local-origins', id + '.git');
  }
  async engine(b) {
    this.workers.mac.requireSource(this.origin(b.id));
    const repo = await this.repoFor(await this.guided.engineRecord(b));
    const work = await repo.ensureWorkspace('main');
    return { repo, work: { ...work, buildId: b.id, projectId: b.id } };
  }
  async create(identity, input, source = null) {
    const name = projectName(input.name);
    const id = 'build-' + randomUUID();
    const verified = source?.history.find((r) => r.id === source.latest && r.state === 'verified');
    if (source && !verified)
      throw problem(409, 'This project has no verified runnable revision to duplicate.');
    const origin = await createOrigin(
      this.data,
      id,
      source && {
        mirror:
          source.provenance && verified.id === source.history[0]?.id
            ? this.origin(source.id)
            : path.join(this.data, 'repos', source.id + '.git'),
        sha: verified.sha
      }
    );
    const b = {
      id,
      storageSlug: id,
      projectId: 'local-' + identity.workspace.id,
      localDesign: true,
      seedRevision: await git(origin, ['rev-parse', 'refs/heads/main']),
      owner: identity.user.id,
      creator: identity.user.id,
      team: identity.workspace.id,
      name,
      sourceId: null,
      target: 'Web',
      root: '.',
      ref: 'main',
      destinationRef: 'main',
      recipePath: '.dialogue/preview.json',
      publication: 'local only',
      workspaceId: id + '/main',
      createdAt: new Date().toISOString(),
      history: [],
      latest: null,
      type: source?.type || null,
      prompt: source ? null : String(input.prompt || '').slice(0, 16000)
    };
    if (source) {
      b.provenance = { project: source.id, revision: verified.id };
      const copy = {
        ...verified,
        id: randomUUID(),
        sha: b.seedRevision,
        at: b.createdAt,
        label: 'Duplicated project',
        request: null
      };
      const dest = path.join(this.data, 'browser-revisions', id, copy.id);
      await fs.mkdir(dest, { recursive: true, mode: 0o700 });
      const from = path.join(this.data, 'browser-revisions', source.id, verified.id);
      if (verified.browserOutput)
        await fs.cp(path.join(from, 'site'), path.join(dest, 'site'), {
          recursive: true,
          errorOnExist: true,
          force: false
        });
      await fs.copyFile(path.join(from, 'thumbnail.png'), path.join(dest, 'thumbnail.png'));
      b.latest = copy.id;
      b.history = [copy];
    } else this.workers.mac.admitLocalOrigin(origin, b.seedRevision);
    return this.catalog.mutate((data) => {
      if (!data.projects.some((p) => p.id === b.projectId))
        data.projects.push({
          id: b.projectId,
          name: 'Local projects',
          sourceIds: [],
          createdAt: b.createdAt
        });
      data.builds.push(b);
      return b;
    });
  }
  async exclusive(id, job) {
    if (this.pending.has(id)) throw problem(409, 'Another change to this project is in progress.');
    const running = Promise.resolve().then(job);
    this.pending.set(id, running);
    try {
      return await running;
    } finally {
      this.pending.delete(id);
    }
  }
  async checkpoint(b, repo, work, label, request = null, force = false, saveOnly = null, signal, canvasViewport, phase) {
    const tree = await repo.draftTree(work);
    const current = (await this.catalog.snapshot()).builds.find((row) => row.id === b.id);
    const previous = current.history.at(-1);
    if (!force && previous?.tree === tree) return previous;
    const id = randomUUID();
    const parent = previous?.sha || (await repo.git(['rev-parse', 'refs/heads/main'])).trim();
    const sha = await git(repo.bareDir, ['commit-tree', tree, '-p', parent, '-m', label.slice(0, 180)]);
    await repo.git(['update-ref', 'refs/dialogue/checkpoints/' + id, sha, '0'.repeat(40)]);
    const revision = {
      id,
      sha,
      tree,
      at: new Date().toISOString(),
      label: label.slice(0, 180),
      request,
      canvasViewport: canvasViewport || previous?.canvasViewport || desktopViewport,
      state: 'checking',
      browserOutput: false
    };
    await this.catalog.mutate((data) => {
      this.catalog.build(data, b.id).history.push(revision);
    });
    let result;
    try {
      result = saveOnly
        ? { state: 'failed', error: saveOnly }
        : await verifyRevision(this, b, repo, revision, signal, phase);
    } catch (error) {
      result = { state: 'failed', error: error.message.slice(-1200) };
    }
    return this.catalog.mutate((data) => {
      const row = this.catalog.build(data, b.id);
      const entry = row.history.find((r) => r.id === id);
      if (signal?.aborted) result = { state: 'failed', error: signal.reason.message };
      Object.assign(entry, result);
      if (result.state === 'verified' && row.history.at(-1)?.id === id) {
        row.latest = id;
        row.type ||= result.classification || null;
      }
      return entry;
    });
  }
  async recover() {
    await this.catalog.mutate((data) => {
      for (const b of data.builds.filter((b) => b.localDesign))
        for (const r of b.history)
          if (r.state === 'checking') {
            r.state = 'interrupted';
            r.error = 'Verification stopped when Dialogue closed. Your checkpoint was saved.';
          }
    });
  }
  async afterRequest(work, repo, record, signal) {
    const b = (await this.catalog.snapshot()).builds.find((b) => b.localDesign && b.workspaceId === work.id);
    if (!b || record.intent === 'discuss') return;
    if (!record.snapshotSha && record.status === 'completed') {
      if (claimsChange(record.reply) || genericReply(record.reply)) record.reply = 'The project files are unchanged. No new checkpoint was created.';
      return;
    }
    const checkpoint = await this.checkpoint(
      b,
      repo,
      work,
      record.displayFeedback || record.feedback,
      record.id,
      false,
      record.status === 'completed' ? null : record.error || 'The request stopped before verification.',
      signal,
      record.canvasViewport,
      phase => { record.workingDetail = phase; }
    );
    if (record.status === 'completed' && checkpoint.state === 'verified' && genericReply(record.reply)) {
      const title = checkpoint.previewTitle;
      record.reply = title ? 'Saved and verified the “'+title+'” preview.' : 'Saved the changes and verified that the prototype opens.';
    }
    if (record.status === 'completed' && checkpoint.state !== 'verified') {
      record.status = 'failed';
      record.reply = null;
      record.summary = null;
      record.error = 'The draft was saved, but its preview check failed. ' +
        (b.latest ? 'The previous working preview is still available.' : 'There is no verified preview yet.');
    }
  }
  async recoverOwnerDraft(b) {
    if (
      this.opened.has(b.id) ||
      this.pending.has(b.id) ||
      this.requests.active.has(b.workspaceId) ||
      !this.workers.mac.admitted(this.origin(b.id))
    )
      return;
    await this.exclusive(b.id, async () => {
      const { repo, work } = await this.engine(b);
      const last = b.history.at(-1);
      const tree = await repo.draftTree(work);
      const previous = last?.tree || (await repo.git(['rev-parse', 'refs/heads/main^{tree}'])).trim();
      if (tree !== previous || last?.state === 'interrupted')
        await this.checkpoint(b, repo, work, 'Recovered local draft', null, true);
      this.opened.add(b.id);
    });
  }
  // The displayed server uses an immutable checkpoint, separate from the editing tree.
  // Retain it when the local budget has room for another revision to verify.
  canKeepManagedPreview() {
    const { counts, profiles, budget } = this.workers.config;
    const memory = Math.max(profiles.agent.memory, profiles.provider.memory, profiles.install.memory,
      profiles.preview.memory + profiles.browser.memory);
    return counts.preview >= 2 && profiles.preview.memory + memory <= budget;
  }
  async startEdit(b, identity, input) {
    if (this.managed.has(b.id) && !this.canKeepManagedPreview()) {
      await this.live.close(this.managed.get(b.id));
      this.managed.delete(b.id);
    }
    const { repo, work } = await this.engine(b);
    const later = this.requests.list(work.id).some((r) => r.status === 'completed');
    const canvas = requestViewport(input.canvasViewport ?? desktopViewport);
    const fixed = b.history.find(r => r.id === b.latest)?.fixedViewport;
    const layout = fixed || canvas;
    const instructions =
      'Use site/ for browser files and .dialogue/preview.json for the recipe. Keep private source and configuration outside browser output. Bundle recipes use a finite start command and browserOutput.directory. Never run a dev server or publish to GitHub. Dialogue checks the finished revision and takes its screenshot headlessly. Leave visual verification to Dialogue. Do not open a browser, launch a native WebKit window, or create a screenshot helper. For a small targeted edit, locate the element in source, make the smallest change, and report exactly what you changed. Dialogue runs the preview check after your reply.';
    const feedback = input.feedback;
    if (typeof feedback !== 'string' || !feedback.trim() || feedback.length > 16000)
      throw problem(400, 'Enter a message of up to 16,000 characters.');
    work.conversationContext = { project: { name: b.name }, preview: {
      layout: fixed ? 'fixed artboard' : 'responsive', width: layout.width, height: layout.height,
      units: 'CSS pixels', availableCanvas: canvas
    } };
    work.localDesignInstructions =
      instructions +
      ' Preserve Figma dimensions and component spacing. Canvas zoom is independent of CSS layout. Use responsive layout for websites. For a fixed phone or desktop artboard set viewport: {width, height} in .dialogue/preview.json in CSS pixels. Keep individual components at their intended size. A component’s bounds alone do not specify the whole browser viewport.' +
      (!later
        ? ' From the initial request, write {"type":"Prototype"} or {"type":"Website"} in .dialogue/project.json.'
        : '');
    return this.requests.start(work, repo, { ...input, feedback, intent: designIntent(feedback, input.intent) }, identity.user, { canvasViewport: canvas, initialBuild: !b.latest });
  }
  async restore(b, id, canvasViewport) {
    const chosen = b.history.find((r) => r.id === id);
    if (!chosen) throw problem(404, 'Checkpoint not found.');
    const size = requestViewport(canvasViewport ?? chosen.canvasViewport ?? desktopViewport);
    const { repo, work } = await this.engine(b);
    await this.checkpoint(b, repo, work, 'Draft before restore', null, false, null, null, size);
    await restoreTree(work, repo, chosen.sha);
    return this.checkpoint(b, repo, work, 'Restored ' + chosen.label, null, true, null, null, size);
  }
  view(b, identity) {
    const latest = b.history.find((r) => r.id === b.latest);
    const owner = b.owner === identity.user.id;
    return {
      id: b.id,
      name: b.name,
      type: b.type,
      owner,
      creator: {
        name: this.accounts.user(b.creator)?.name || 'Member',
        avatar: this.accounts.avatarUrl(b.creator)
      },
      trusted: owner && this.workers.mac.admitted(this.origin(b.id)),
      createdAt: b.createdAt,
      editedAt: b.history.at(-1)?.at || b.createdAt,
      latest: b.latest,
      passive: !!latest?.browserOutput,
      thumbnailBackground: latest?.thumbnailBackground || null,
      thumbnail: b.latest ? '/api/design/projects/' + b.id + '/thumbnail/' + b.latest : null,
      canDuplicate: !!latest,
      ...(owner && {
        prompt: b.prompt,
        history: b.history.map(({ id, label, at, state, error, browserOutput }) => ({
          id,
          label,
          at,
          state,
          error,
          browserOutput
        }))
      })
    };
  }
  async conversation(b) {
    const records = await this.requests.conversationRecords(b.workspaceId);
    const authors = new Map();
    for (const { actor } of records) {
      if (actor?.id && !authors.has(actor.id))
        authors.set(actor.id, this.accounts.conversationMember(actor.id, b.team));
    }
    return records.map((r) => ({
      id: r.id,
      clientRequestId:r.clientRequestId,
      feedback: r.displayFeedback || r.feedback,
      reply: r.finishedAt && r.status === 'completed' ? r.reply : null,
      status: r.finishedAt ? r.status : 'running',
      anchor: r.anchor,
      figmaUrl: r.figmaUrl,
      figmaLabel: r.figmaLabel,
      actor: authors.get(r.actor?.id) || (r.actor && { id: r.actor.id, name: r.actor.name }),
      createdAt: r.createdAt,
      finishedAt: r.finishedAt,
      workingDetail: r.workingDetail,
      liveReply: !r.finishedAt ? r.liveReply : undefined,
      error: r.error,
      reconnect: r.reconnect === true,
      attachments: r.attachments?.map((f) => ({ name: f.name, size: f.size }))
    }));
  }
  grant(b, rev, identity, headers) {
    if (!rev?.browserOutput || rev.state !== 'verified') return null;
    const key = 'design:' + b.id + ':' + rev.id + ':' + identity.session.hash;
    const target = savedOutput(this.data, b.id, rev);
    this.proxy.register(key, () => {
      const current = this.catalog.data.builds.find((row) => row.id === b.id);
      if (
        !current ||
        current.deleted ||
        (current.owner !== identity.user.id && current.latest !== rev.id) ||
        !this.accounts.member(identity.user.id) ||
        !this.accounts.db
          .prepare('SELECT 1 FROM sessions WHERE hash=? AND expires_at>?')
          .get(identity.session.hash, this.accounts.clock())
      )
        return {
          kind: 'failed',
          status: 403,
          title: 'Preview closed',
          message: 'Reopen the project to view its current preview.'
        };
      return target;
    });
    return this.proxy.urlFor(key, { headers }).replace(/\/$/, '') + rev.entry;
  }
  idle(b) {
    if (this.requests.active.has(b.workspaceId) || this.pending.has(b.id))
      throw problem(409, 'Wait for the current change to finish.');
  }
}
module.exports = { LocalDesign, projectName };
