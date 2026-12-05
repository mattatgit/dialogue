const test = require('node:test'),
  assert = require('node:assert/strict'),
  fs = require('node:fs/promises'),
  path = require('node:path');
const { designServer } = require('./helpers/design-server.js');
test(
  'two local designers create, checkpoint, recover, view and independently duplicate a trusted web project',
  { skip: process.platform !== 'darwin' || process.env.DIALOGUE_TEST_MAC_LAUNCHD !== '1', timeout: 120000 },
  async (t) => {
    const s = await designServer(t),
      list = '/api/design/projects';
    assert.deepEqual((await s.call(list)).projects, []);
    const created = await s.call(list, { name: 'Dock study', prompt: 'Create a prototype' });
    assert.equal(created.status, 201, JSON.stringify(created));
    const p = created.project,
      base = list + '/' + p.id;
    async function edit(base, body, user = s.owner) {
      const started = await s.call(base + '/requests', body, user);
      assert.equal(started.status, 202, JSON.stringify(started));
      return s.wait(async () => {
        const r = (await s.call(base + '/conversation', undefined, user)).requests.find(
          (r) => r.id === started.request.id
        );
        return r && r.status !== 'running' && r;
      });
    }
    const first = await edit(base, {
      feedback: 'Create a prototype',
      attachments: [{ name: 'reference.png', data: Buffer.from('synthetic-image').toString('base64') }]
    });
    assert.equal(first.status, 'completed', JSON.stringify(first));
    let project = (await s.call(base)).project;
    assert.equal(project.history[0]?.state, 'verified', JSON.stringify(project.history));
    assert.equal(project.type, 'Prototype');
    const one = project.latest;
    await edit(base, {
      feedback: 'Use blue',
      anchor: { type: 'area', rect: { x: 10, y: 20, width: 40, height: 30 } }
    });
    project = (await s.call(base)).project;
    const two = project.latest;
    assert.notEqual(one, two);
    await edit(base, { feedback: 'Introduce a failed build' });
    project = (await s.call(base)).project;
    assert.equal(project.latest, two);
    assert.equal(project.history.at(-1).state, 'failed');
    assert.match(
      await fs.readFile(path.join(s.data, 'workspaces', p.id, 'main', 'site', 'index.html'), 'utf8'),
      /<body><\/body>/
    );
    const readonly = (await s.call(base, undefined, s.viewer)).project;
    assert.equal(readonly.owner, false);
    assert.equal(readonly.history, undefined);
    assert.ok((await s.call(base + '/preview', undefined, s.viewer)).url);
    assert.equal((await s.call(base + '/conversation', undefined, s.viewer)).requests.length, 3);
    for (const [name, body] of [
      ['rename', { name: 'Other' }],
      ['delete', {}],
      ['restore/' + one, {}],
      ['requests', { feedback: 'Orange' }],
      ['admit', {}],
      ['stop', {}]
    ])
      assert.equal((await s.call(base + '/' + name, body, s.viewer)).status, 403, name);
    assert.equal(
      (await s.call('/api/workspaces/' + p.id + '/main/requests', { feedback: 'Orange' }, s.viewer)).status,
      404
    );
    assert.equal((await s.call(base + '/preview/' + one, undefined, s.viewer)).status, 403);
    const restored = await s.call(base + '/restore/' + one, {});
    assert.equal(restored.checkpoint?.state, 'verified', JSON.stringify(restored));
    await s.stop();
    await s.start();
    project = (await s.call(base)).project;
    assert.equal(project.history.length, 4);
    assert.equal(project.latest, restored.checkpoint.id);
    assert.equal((await s.call(base + '/conversation')).requests.length, 3);
    for (const user of [s.viewer, s.owner]) {
      const result = await s.call(base + '/duplicate', {}, user);
      assert.equal(result.status, 201, JSON.stringify(result));
      const copy = result.project,
        copyBase = list + '/' + copy.id;
      assert.equal(copy.trusted, false);
      assert.equal(copy.history.length, 1);
      assert.notEqual(copy.id, p.id);
      assert.deepEqual((await s.call(copyBase + '/conversation', undefined, user)).requests, []);
      assert.equal((await s.call(copyBase + '/requests', { feedback: 'Use orange' }, user)).status, 403);
      const ref = path.join(s.data, 'local-origins', copy.id + '.git', 'refs', 'heads', 'main');
      const approved = await fs.readFile(ref);
      await fs.writeFile(ref, 'f'.repeat(40) + '\n');
      assert.equal((await s.call(copyBase + '/admit', {}, user)).status, 403);
      await fs.writeFile(ref, approved);
      assert.equal((await s.call(copyBase + '/admit', {}, user)).status, 200);
      await fs.writeFile(ref, 'f'.repeat(40) + '\n');
      assert.equal((await s.call(copyBase + '/requests', { feedback: 'Use orange' }, user)).status, 403);
      await fs.writeFile(ref, approved);
      const change = await edit(copyBase, { feedback: 'Use orange' }, user);
      assert.equal(change.status, 'completed', JSON.stringify(change));
      assert.equal((await s.call(copyBase, undefined, user)).project.history.at(-1).state, 'verified');
    }
    assert.equal((await s.call(base)).project.latest, project.latest);
    assert.match(
      await fs.readFile(path.join(s.data, 'workspaces', p.id, 'main', 'site', 'index.html'), 'utf8'),
      /First study/
    );
    // Simulate a local working-copy change still on disk at the instant of a crash.
    const index = path.join(s.data, 'workspaces', p.id, 'main', 'site', 'index.html');
    await fs.appendFile(index, '<!-- unsaved during crash -->');
    await s.stop('SIGKILL');
    await s.start();
    const passiveAfterCrash = (await s.call(base, undefined, s.viewer)).project;
    assert.equal(passiveAfterCrash.latest, project.latest);
    const recovered = (await s.call(base)).project;
    assert.equal(recovered.history.at(-1).label, 'Recovered local draft');
    assert.equal(recovered.history.at(-1).state, 'verified');
    assert.ok(recovered.history.some((item) => item.id === one));
    assert.equal((await s.call(base + '/conversation')).requests.length, 3);
    await edit(base, { feedback: 'Make this managed only' });
    const managed = (await s.call(base)).project;
    assert.ok(managed.canDuplicate);
    assert.equal(managed.passive, false);
    const registry = path.join(s.data, 'workers', 'records');
    const before = await fs.readdir(registry);
    const passive = await s.call(base + '/preview', undefined, s.viewer);
    assert.equal(passive.url, null);
    assert.match(passive.message, /Passive viewing is unavailable/);
    assert.deepEqual(await fs.readdir(registry), before);
    const live = await s.call(base + '/preview');
    assert.equal(live.managed, true, JSON.stringify(live));
  }
);
