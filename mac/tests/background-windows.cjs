// Desktop acceptance using the disposable project from mac/tests/workflow.cjs.
// Observe the real WindowServer externally. A worker cannot prove its own invisibility.
const fs = require('node:fs/promises');
const path = require('node:path');
const assert = require('node:assert/strict');
const exec = require('node:util').promisify(require('node:child_process').execFile);
async function main() {
  const [app, profile] = process.argv.slice(2);
  assert.ok((await fs.realpath(profile)).startsWith('/private/tmp/'), 'Use a disposable workflow fixture');
  const resources = path.resolve(app, 'Contents/Resources');
  const data = path.join(profile, 'data');
  const catalog = JSON.parse(await fs.readFile(path.join(data, 'catalog.json')));
  const project = catalog.builds.find(b => b.name === 'Pocket dock' && b.localDesign);
  assert.ok(project, 'Run the packaged Mac fixture first');
  const dir = path.join(data, 'workspaces', project.id, 'main');
  const tmp = await fs.mkdtemp('/private/tmp/dialogue-window-check-');
  const helper = path.join(tmp, 'window-probe');
  process.env.DIALOGUE_NATIVE_VERSION = 'window-qa';
  const { Workers, workerConfig } = require(path.join(resources, 'Application/server/workers.js'));
  const runtime = new Workers({ dataRoot: data, appRoot: path.join(resources, 'Application'),
    config: workerConfig({ DIALOGUE_MODE: 'test', DIALOGUE_LOCAL_V2: '1',
      DIALOGUE_WORKER_MODE: 'macos-trusted', DIALOGUE_MAC_TRUSTED_REPOS: '[]' }) });
  try {
    await exec('/usr/bin/xcrun', ['swiftc', path.join(__dirname, 'PreviewWindowProbe.swift'), '-o', helper]);
    await runtime.assertReady();
    for (const kind of ['control', 'agent', 'install', 'preview']) {
      const marker = path.join(tmp, kind);
      const args = ['show', marker];
      const [watch] = await Promise.all([
        exec(helper, ['watch', marker], { timeout: 15000 }),
        kind === 'control' ? exec(helper, args, { timeout: 10000 }) :
          runtime.run(helper, args, { cwd: dir, env: { PATH: '/usr/bin:/bin', HOME: tmp }, timeout: 10000 }, { kind })
      ]);
      assert.equal(watch.stdout.trim(), kind === 'control' ? 'visible' : 'hidden', kind);
      console.log(kind, watch.stdout.trim());
    }
  } finally {
    await runtime.shutdown();
    await fs.rm(tmp, { recursive: true, force: true });
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
