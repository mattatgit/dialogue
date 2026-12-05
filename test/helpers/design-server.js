const path = require('node:path'),
  fs = require('node:fs/promises'),
  os = require('node:os'),
  net = require('node:net');
const { spawn } = require('node:child_process');
const { seedAccounts } = require('./account-fixture.js');
async function designServer(t) {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'dialogue-design-')));
  const data = path.join(root, 'data'),
    home = path.join(root, 'home');
  await fs.mkdir(home, { mode: 0o700 });
  const port = await new Promise((resolve) => {
    const s = net.createServer().listen(0, '127.0.0.1', () => {
      const p = s.address().port;
      s.close(() => resolve(p));
    });
  });
  const owner = seedAccounts(data, port),
    viewer = seedAccounts(data, port, 'editor@example.test');
  const env = {
    ...owner.env,
    PATH: process.env.PATH,
    HOME: home,
    DIALOGUE_DATA: data,
    DIALOGUE_SEED: '',
    DIALOGUE_WORKER_MODE: 'macos-trusted',
    DIALOGUE_MAC_TRUSTED_REPOS: '[]',
    DIALOGUE_LOCAL_V2: '1',
    DIALOGUE_OMP: path.join(__dirname, 'design-omp.cjs'),
    DIALOGUE_ACCEPTANCE_UI_TIMEOUT_MS: '15000',
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_AUTHOR_NAME: 'Fixture',
    GIT_AUTHOR_EMAIL: 'fixture@example.invalid',
    GIT_COMMITTER_NAME: 'Fixture',
    GIT_COMMITTER_EMAIL: 'fixture@example.invalid'
  };
  const origin = owner.env.DIALOGUE_ORIGIN;
  let child,
    log = '';
  async function start() {
    child = spawn(process.execPath, [path.join(__dirname, '../../server.js')], {
      env,
      stdio: ['ignore', 'pipe', 'pipe']
    });
    child.stdout.on('data', (b) => (log += b));
    child.stderr.on('data', (b) => (log += b));
    await wait(async () => {
      if (child.exitCode !== null) throw Error('Server stopped. ' + log);
      return fetch(origin + '/api/health').then(
        (r) => r.ok,
        () => false
      );
    });
  }
  async function stop(signal = 'SIGTERM') {
    if (child && child.exitCode === null && !child.signalCode) {
      const done = new Promise((resolve) => child.once('exit', resolve));
      child.kill(signal);
      await done;
    }
  }
  async function wait(fn) {
    for (let i = 0; i < 300; i++) {
      const value = await fn();
      if (value) return value;
      await new Promise((r) => setTimeout(r, 100));
    }
    throw Error('Local designer workflow timed out. ' + log.slice(-1600));
  }
  async function call(route, body, account = owner) {
    const r = await fetch(origin + route, {
      headers: account.headers,
      method: body === undefined ? 'GET' : 'POST',
      ...(body === undefined ? {} : { body: JSON.stringify(body) })
    });
    return { status: r.status, ...(await r.json()) };
  }
  const cleanups = [];
  t.after(async () => {
    try {
      for (const cleanup of cleanups.reverse()) await cleanup();
    } finally {
      await stop();
      await fs.rm(root, { recursive: true, force: true });
    }
  });
  await start();
  return {
    root,
    data,
    origin,
    port,
    owner,
    viewer,
    start,
    stop,
    wait,
    call,
    after: (fn) => cleanups.push(fn),
    log: () => log
  };
}
module.exports = { designServer };
