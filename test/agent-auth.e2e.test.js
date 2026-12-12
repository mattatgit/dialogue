// End-to-end: the web sign-in flow against the real Dialogue server and the
// real omp binary, with a fake model provider served from this process.
// The provider is an omp extension (discovered from the temp HOME) whose
// login sends the browser to the fake server and completes when the code
// from that page is pasted back — the remote-browser path.
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fsp = require('node:fs/promises');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');

const { seedAccounts } = require('./helpers/account-fixture.js');
let authHeaders = {};
const authByOrigin = new Map();
const ROOT = path.join(__dirname, '..');
const OMP_BIN = process.env.DIALOGUE_OMP || 'omp';
const AUTH_CODE = 'fake-code-4242';
const API_KEY = 'fake-key-9f1c';

const ompAvailable = spawnSync(OMP_BIN, ['--version'], { stdio: 'ignore' }).status === 0;

const chunk = (delta, finish) => `data: ${JSON.stringify({ id: 'c1', object: 'chat.completion.chunk', created: 0, model: 'fake-model', choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;

// OpenAI-compatible completions plus the "sign in" page a browser would land on.
function fakeProvider() {
  const state = { mode: 'ok', requests: [] };
  const server = http.createServer((req, res) => {
    if (req.method === 'GET' && req.url.startsWith('/authorize')) {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end(`<html><body><p>Your code: <code id="code">${AUTH_CODE}</code></p></body></html>`);
      return;
    }
    if (req.method === 'POST' && req.url === '/v1/chat/completions') {
      let body = '';
      req.setEncoding('utf8');
      req.on('data',chunk=>body+=chunk);
      req.on('end', () => {
        const request = JSON.parse(body);
        state.requests.push({ authorization:req.headers.authorization, model:request.model, tools:request.tools || [] });
        if (state.mode !== 'ok' || req.headers.authorization !== `Bearer ${API_KEY}`) {
          res.writeHead(401, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: { message: 'invalid api key' } }));
          return;
        }
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        res.end(`${chunk({ role: 'assistant', content: 'OK' }, null)}${chunk({}, 'stop')}data: [DONE]\n\n`);
      });
      return;
    }
    res.writeHead(404);
    res.end();
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ server, state, base: `http://127.0.0.1:${server.address().port}` })));
}

const extensionSource = (base) => `
export default function (pi) {
  pi.registerProvider('fake-cloud', {
    baseUrl: '${base}/v1',
    api: 'openai-completions',
    authHeader: true,
    models: [{ id: 'fake-model', name: 'Fake Model', reasoning: false, input: ['text'], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 8000, maxTokens: 1000 }],
    oauth: {
      name: 'Fake Cloud',
      async login(callbacks) {
        callbacks.onAuth({ url: '${base}/authorize?state=abc', instructions: 'Sign in on the page that opens.' });
        callbacks.onProgress?.('Waiting for browser authentication...');
        const raw = await callbacks.onPrompt({ message: 'Paste the authorization code (or full redirect URL):' });
        const code = raw.includes('code=') ? new URL(raw).searchParams.get('code') : raw.trim();
        if (code !== '${AUTH_CODE}') throw new Error('The code was not accepted.');
        return '${API_KEY}';
      }
    }
  });
}
`;

function freePort() {
  return new Promise((resolve) => {
    const probe = net.createServer();
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
}

async function api(base, method, route, body) {
  const response = await fetch(`${base}${route}`, { method, headers: authByOrigin.get(base) || authHeaders, body: body ? JSON.stringify(body) : undefined });
  return { status: response.status, body: await response.json() };
}

// Collect SSE events; `next(name)` resolves with the first event of that name.
function subscribe(url) {
  const events = [];
  const waiters = [];
  const settle = () => {
    for (const waiter of [...waiters]) {
      const hit = events.find((entry) => entry.event === waiter.name && !entry.taken);
      if (hit) {
        hit.taken = true;
        waiters.splice(waiters.indexOf(waiter), 1);
        waiter.resolve(hit.data);
      } else if (events.some(entry => entry.event === 'error')) {
        waiters.splice(waiters.indexOf(waiter), 1);
        waiter.reject(new Error(events.find(entry => entry.event === 'error').data.message));
      }
    }
  };
  const request = http.get(url, { headers: authHeaders }, (res) => {
    let buffer = '';
    res.setEncoding('utf8');
    res.on('data', (piece) => {
      buffer += piece;
      let index;
      while ((index = buffer.indexOf('\n\n')) !== -1) {
        const block = buffer.slice(0, index);
        buffer = buffer.slice(index + 2);
        let event = 'message';
        let data = '';
        for (const line of block.split('\n')) {
          if (line.startsWith('event: ')) event = line.slice(7);
          else if (line.startsWith('data: ')) data += line.slice(6);
        }
        if (data) events.push({ event, data: JSON.parse(data) });
      }
      settle();
    });
  });
  return {
    events,
    next: (name, timeoutMs = 60000) => new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`No "${name}" event within ${timeoutMs}ms; saw ${JSON.stringify(events)}`)), timeoutMs);
      waiters.push({ name, reject: error => { clearTimeout(timer); reject(error); }, resolve: (value) => { clearTimeout(timer); resolve(value); } });
      settle();
    }),
    close: () => request.destroy()
  };
}

async function waitForServer(base, child) {
  const deadline = Date.now() + 20000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`Server exited with ${child.exitCode}`);
    try {
      const response = await fetch(`${base}/api/health`);
      if (response.ok) return;
    } catch {
      // not up yet
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error('Server did not start.');
}

test('a designer signs in to a model provider from the web UI and the agent becomes ready', { skip: ompAvailable ? false : `${OMP_BIN} is not on PATH` }, async (t) => {
  const provider = await fakeProvider();
  const tmp = await fsp.mkdtemp(path.join(os.tmpdir(), 'dialogue-agent-e2e-'));
  const home = path.join(tmp, 'home');
  const dataRoot = path.join(tmp, 'data');
  await fsp.mkdir(path.join(home, '.omp', 'agent', 'extensions'), { recursive: true });
  await fsp.writeFile(path.join(home, '.omp', 'agent', 'extensions', 'fake-cloud.js'), extensionSource(provider.base));

  const env = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (key.endsWith('_API_KEY') || key.startsWith('PI_') || key.startsWith('OMP_')) continue;
    env[key] = value;
  }
  const port = await freePort();
  const accountFixture = seedAccounts(dataRoot, port);
  authHeaders = accountFixture.headers;
  authByOrigin.set(`http://127.0.0.1:${port}`, authHeaders);
  Object.assign(env, accountFixture.env);
  Object.assign(env, { HOME: home, DIALOGUE_DATA: dataRoot, PORT: String(port), HOST: '127.0.0.1' });
  const server = spawn(process.execPath, [path.join(ROOT, 'server.js')], { cwd: tmp, env, stdio: ['ignore', 'pipe', 'pipe'] });
  let serverLog = '';
  server.stdout.on('data', (piece) => { serverLog += piece; });
  server.stderr.on('data', (piece) => { serverLog += piece; });
  t.after(async () => {
    server.kill('SIGTERM');
    provider.server.close();
    await new Promise((resolve) => server.on('exit', resolve));
    await fsp.rm(tmp, { recursive: true, force: true });
  });
  const base = `http://127.0.0.1:${port}`;
  await waitForServer(base, server);

  // 3. Nothing is signed in: not ready.
  const before = await api(base, 'POST', '/api/agent/check');
  assert.equal(before.status, 200, serverLog);
  assert.equal(before.body.status.ready, false);
  assert.equal(before.body.status.reason, 'not-connected');
  assert.equal(before.body.model, 'openrouter/anthropic/claude-opus-5.5');
  assert.equal(provider.state.requests.length, 0);

  // 4. The GUI flow: pick the provider, open its page, paste the code back.
  const providers = await api(base, 'GET', '/api/agent/providers');
  const fake = providers.body.providers.find((entry) => entry.id === 'fake-cloud');
  assert.deepEqual(fake, { id: 'fake-cloud', name: 'Fake Cloud', authenticated: false });

  const started = await api(base, 'POST', '/api/agent/login', { providerId: 'fake-cloud' });
  assert.equal(started.status, 201);
  const stream = subscribe(`${base}/api/agent/login/${started.body.id}/events`);
  t.after(() => stream.close());
  const opened = await stream.next('open_url');
  assert.ok(opened.url.startsWith(`${provider.base}/authorize`), opened.url);
  assert.equal(opened.instructions, 'Sign in on the page that opens.');
  const page = await (await fetch(opened.url)).text();
  const code = /<code id="code">([^<]+)<\/code>/.exec(page)[1];
  await stream.next('input');
  const tooEarly = await api(base, 'POST', `/api/agent/login/${started.body.id}/input`, { value: '' });
  assert.equal(tooEarly.status, 400);
  // The browser lands on a redirect URL the user copies wholesale.
  const pasted = await api(base, 'POST', `/api/agent/login/${started.body.id}/input`, { value: `http://localhost:54549/callback?code=${code}&state=abc` });
  assert.equal(pasted.status, 202);
  const done = await stream.next('done', 90000);
  assert.equal(done.status.ready, true, JSON.stringify(done.status));
  assert.equal(done.status.model, 'fake-cloud/fake-model');
  assert.ok(provider.state.requests.some(r=>r.model==='fake-model'));
  assert.ok(provider.state.requests.every(r=>r.tools.length===0),'readiness requests advertise no tools');
  assert.ok(stream.events.some((entry) => entry.event === 'progress' && /Waiting for browser/.test(entry.data.message)));

  // 5. Ready, the probe carried the issued key, and the choice persisted.
  const after = await api(base, 'GET', '/api/agent');
  assert.equal(after.body.status.ready, true);
  assert.equal(after.body.model, 'fake-cloud/fake-model');
  assert.ok(provider.state.requests.length >= 1);
  assert.ok(provider.state.requests.every((entry) => entry.authorization === `Bearer ${API_KEY}`));
  assert.deepEqual(JSON.parse(await fsp.readFile(path.join(dataRoot, 'agent.json'), 'utf8')), { model: 'fake-cloud/fake-model' });
  const signedIn = await api(base, 'GET', '/api/agent/providers');
  assert.equal(signedIn.body.providers.find((entry) => entry.id === 'fake-cloud').authenticated, true);
  const models = await api(base, 'GET', '/api/agent/models');
  assert.ok(models.body.models.some((entry) => entry.id === 'fake-cloud/fake-model'));
  assert.ok(!models.body.models.some((entry) => entry.provider === 'dialogue-bootstrap'));

  // A fresh Dialogue data directory must discover an omp sign-in completed
  // elsewhere instead of remaining on the unsigned-in OpenRouter default.
  const freshData = path.join(tmp, 'fresh-data');
  const freshPort = await freePort();
  const freshAccounts = seedAccounts(freshData, freshPort);
  authByOrigin.set(`http://127.0.0.1:${freshPort}`, freshAccounts.headers);
  const fresh = spawn(process.execPath, [path.join(ROOT, 'server.js')], {
    cwd: tmp, env: { ...env, ...freshAccounts.env, DIALOGUE_DATA: freshData, PORT: String(freshPort) }, stdio: ['ignore', 'pipe', 'pipe']
  });
  t.after(async () => {
    fresh.kill('SIGTERM');
    await new Promise((resolve) => fresh.on('exit', resolve));
  });
  const freshBase = `http://127.0.0.1:${freshPort}`;
  await waitForServer(freshBase, fresh);
  const discovered = await api(freshBase, 'POST', '/api/agent/check');
  assert.equal(discovered.body.status.ready, true, JSON.stringify(discovered.body));
  assert.equal(discovered.body.model, 'fake-cloud/fake-model');
  assert.deepEqual(JSON.parse(await fsp.readFile(path.join(freshData, 'agent.json'), 'utf8')), { model: 'fake-cloud/fake-model' });

  // 6. The provider starts rejecting the key.
  provider.state.mode = 'reject';
  const rejected = await api(base, 'POST', '/api/agent/check');
  assert.equal(rejected.body.status.ready, false);
  assert.equal(rejected.body.status.reason, 'rejected', rejected.body.status.detail);

  // Disconnect is a Dialogue selection, not deletion of the native profile.
  provider.state.mode = 'ok';
  assert.equal((await api(base, 'DELETE', '/api/agent/connection')).status, 200);
  const callsBefore = provider.state.requests.length;
  assert.equal((await api(base, 'POST', '/api/agent/check')).body.status.ready, false);
  assert.equal(provider.state.requests.length, callsBefore, 'a disconnected Dialogue must not probe or use the provider');
  assert.equal((await api(base, 'GET', '/api/agent/providers')).body.providers.find(p => p.id === 'fake-cloud').authenticated, true);
  const reconnect = await api(base, 'PUT', '/api/agent/model', { model: 'fake-cloud/fake-model' });
  assert.equal(reconnect.body.status.ready, true, JSON.stringify(reconnect.body));
});

// No replacement OAuth implementation: drive the pinned runtime's built-in
// device alias, polling, token exchange and canonical credential storage.
test('ChatGPT device approval completes automatically, survives cancellation and never needs a localhost paste', { skip: ompAvailable ? false : `${OMP_BIN} is not on PATH` }, async (t) => {
  const { deviceProvider, deviceExtension, DEVICE_CODE, ACCESS } = require('./helpers/device-provider.js');
  const provider = await deviceProvider();
  const tmp = await fsp.mkdtemp(path.join(os.tmpdir(), 'dialogue-device-e2e-'));
  const home = path.join(tmp, 'home'), dataRoot = path.join(tmp, 'data');
  await fsp.mkdir(path.join(home, '.omp', 'agent', 'extensions'), { recursive: true });
  await fsp.writeFile(path.join(home, '.omp', 'agent', 'extensions', 'device-test.js'), deviceExtension(provider.base));
  const port = await freePort();
  const account = seedAccounts(dataRoot, port);
  // Select only the disposable model: the built-in catalog remains installed.
  await fsp.writeFile(path.join(dataRoot, 'agent.json'), JSON.stringify({ model: 'openai-codex/device-test' }));
  authHeaders = account.headers;
  const base = `http://127.0.0.1:${port}`;
  authByOrigin.set(base, authHeaders);
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.endsWith('_API_KEY') && !key.startsWith('PI_') && !key.startsWith('OMP_')));
  const server = spawn(process.execPath, [path.join(ROOT, 'server.js')], { cwd: tmp,
    env: { ...env, ...account.env, HOME: home, DIALOGUE_DATA: dataRoot, PORT: String(port), HOST: '127.0.0.1' }, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = ''; server.stdout.on('data', x => log += x); server.stderr.on('data', x => log += x);
  t.after(async () => {
    server.kill('SIGTERM'); provider.server.close();
    if (server.exitCode === null) await new Promise(resolve => server.once('exit', resolve));
    await fsp.rm(tmp, { recursive: true, force: true });
  });
  await waitForServer(base, server);
  const providers = (await api(base, 'GET', '/api/agent/providers')).body.providers;
  const chatgpt = providers.filter(p => p.id.startsWith('openai-codex'));
  assert.deepEqual(chatgpt, [{ id: 'openai-codex', name: 'ChatGPT', authenticated: false, loginMethods: ['device', 'browser'] }], log);
  const started = await api(base, 'POST', '/api/agent/login', { providerId: 'openai-codex' });
  assert.equal(started.status, 201, JSON.stringify(started.body));
  const stream = subscribe(`${base}/api/agent/login/${started.body.id}/events`);
  t.after(() => stream.close());
  assert.equal((await stream.next('method')).method, 'device');
  const opened = await stream.next('open_url');
  assert.equal(opened.url, 'https://auth.openai.com/codex/device');
  assert.equal(opened.userCode, DEVICE_CODE);
  assert.equal(opened.method, 'device');
  assert.equal(stream.events.some(e => e.event === 'input'), false);
  await fetch(`${provider.base}/approve`, { method: 'POST' });
  const done = await stream.next('done', 90000);
  assert.equal(done.status.ready, true, JSON.stringify(done));
  assert.equal(done.status.model, 'openai-codex/device-test');
  assert.ok(provider.state.probes.every(p => p === `Bearer ${ACCESS}`));
  assert.ok(provider.state.probes.length > 0);
  assert.equal(stream.events.some(e => e.event === 'input'), false);
  const publicEvents = JSON.stringify(stream.events);
  for (const secret of [ACCESS, 'private-device-id', 'private-authorization-code', 'private-verifier', 'private-refresh-token']) assert.equal(publicEvents.includes(secret), false);
  const signedIn = (await api(base, 'GET', '/api/agent/providers')).body.providers;
  assert.equal(signedIn.find(p => p.id === 'openai-codex').authenticated, true);
  assert.equal(signedIn.some(p => p.id === 'openai-codex-device'), false);

  // Canceling a retry leaves the working credentials and selected model intact.
  provider.state.approved = false;
  const retry = await api(base, 'POST', '/api/agent/login', { providerId: 'openai-codex', method: 'device' });
  const retryStream = subscribe(`${base}/api/agent/login/${retry.body.id}/events`);
  t.after(() => retryStream.close());
  await retryStream.next('open_url');
  assert.equal((await api(base, 'DELETE', `/api/agent/login/${retry.body.id}`)).status, 200);
  assert.equal((await api(base, 'POST', '/api/agent/check')).body.status.ready, true);

  provider.state.deny = true;
  const denied = await api(base, 'POST', '/api/agent/login', { providerId: 'openai-codex' });
  const deniedStream = subscribe(`${base}/api/agent/login/${denied.body.id}/events`);
  t.after(() => deniedStream.close());
  assert.match((await deniedStream.next('error')).message, /device code login.*security.*Browser sign-in/s);
});

test('local ChatGPT browser sign-in completes through OMP’s loopback callback', { skip: !ompAvailable || process.platform !== 'darwin', timeout: 60000 }, async t => {
  const { AgentAuth } = require('../server/agent-auth');
  const { deviceProvider } = require('./helpers/device-provider');
  const provider = await deviceProvider();
  const tmp = await fsp.mkdtemp(path.join(os.tmpdir(), 'dialogue-browser-oauth-'));
  const home = path.join(tmp, 'home'), extensions = path.join(home,'.omp','agent','extensions');
  await fsp.mkdir(extensions,{recursive:true});
  // Keep the actual Codex OAuth implementation. Only token exchange and
  // discovery use fixture responses; no personal account or external login.
  await fsp.writeFile(path.join(extensions,'fixture.js'), `
    export default function() {
      const original = globalThis.fetch;
      globalThis.fetch = (input, init) => {
        const url = new URL(input.url || input);
        if (url.origin === 'https://auth.openai.com') return original('${provider.base}'+url.pathname,init);
        if (url.origin === '${provider.base}') return original(input,init);
        throw Error('External request blocked by browser fixture');
      };
    }`);
  const launches=[];
  const auth = new AgentAuth({dataRoot:tmp,appRoot:ROOT,directBrowser:true,openBrowser:async url=>launches.push(url),
    env:{HOME:home,PI_CODING_AGENT_DIR:path.join(home,'.omp','agent')}});
  t.after(async()=>{auth.shutdown();provider.server.close();await fsp.rm(tmp,{recursive:true,force:true});});
  await auth.saveModel('openai-codex/saved-selection');
  const session = await auth.startLogin('openai-codex');
  const event = async name => {
    const end = Date.now()+25000;
    while(Date.now()<end) {
      const error=session.events.find(e=>e.event==='error');
      if(error)throw Error(error.data.message);
      const hit=session.events.find(e=>e.event===name);
      if(hit)return hit.data;
      await new Promise(r=>setTimeout(r,50));
    }
    throw Error('Missing OAuth event '+name+'; observed '+session.events.map(e=>e.event).join(', '));
  };
  const opened=await event('open_url');
  assert.equal(opened.method,'browser');
  assert.equal(session.state().canOpen,true);
  await Promise.all([auth.openSignIn(session),auth.openSignIn(session)]);
  assert.deepEqual(launches,[opened.url]);
  const url=new URL(opened.url),callback=new URL(url.searchParams.get('redirect_uri'));
  assert.equal(url.hostname,'auth.openai.com');
  assert.ok(['localhost','127.0.0.1','[::1]'].includes(callback.hostname));
  callback.searchParams.set('state',url.searchParams.get('state'));callback.searchParams.set('code','fixture-code');
  assert.equal((await fetch(callback)).status,200);
  assert.equal((await event('done')).status.model,'openai-codex/saved-selection');
  const reopened = new AgentAuth({dataRoot:tmp,appRoot:ROOT,directBrowser:true,env:auth.ompEnv()});
  t.after(()=>reopened.shutdown());
  assert.equal(reopened.connectedProvider,'openai-codex');
  assert.equal(reopened.model,'openai-codex/saved-selection');
  await assert.rejects(auth.settingsCatalogue.bind({...auth,catalogue:async()=>{throw Error('fixture offline');}}),/fixture offline/);
  assert.ok((await reopened.providers()).some(p=>p.id==='openai-codex' && p.authenticated));
  assert.ok(provider.state.calls.includes('/oauth/token'));
  assert.equal(session.events.some(e=>e.event==='input'),false);
  // Exercise a provider-supported gateway catalogue independently of OAuth.
  // OMP scopes its cache to the gateway and only sends its disposable key there.
  await fsp.writeFile(path.join(home,'.omp','agent','models.yml'),JSON.stringify({providers:{
    'openai-codex':{baseUrl:provider.base+'/backend-api',apiKey:'fixture-gateway-key'}
  }}));
  const models=await auth.models();assert.ok(models.some(m=>m.id==='openai-codex/future-test'), JSON.stringify(models.map(m=>m.id)));
  assert.ok(!models.some(m=>m.id.endsWith('/hidden-test')));
  provider.state.catalogueOffline=true;
  const cache=new (require('node:sqlite').DatabaseSync)(path.join(home,'.omp','agent','models.db'));
  try {cache.prepare("UPDATE model_cache SET updated_at=0 WHERE provider_id LIKE 'openai-codex%'").run();} finally {cache.close();}
  const offline=await auth.catalogue();
  assert.ok(offline.models.some(m=>m.id==='openai-codex/future-test'),'last available gateway model retained');
  assert.ok(['stale','failed'].includes(offline.discovery['openai-codex']),JSON.stringify(offline.discovery));

});
