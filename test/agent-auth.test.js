const test = require('node:test');
const assert = require('node:assert/strict');
const { AgentAuth, publicLoginProviders, loginURL } = require('../server/agent-auth.js');

test('ChatGPT has one account row, canonical authentication and device/browser choices', () => {
  const canonical = { id: 'openai-codex', name: 'ChatGPT Plus/Pro', authenticated: true };
  const alias = { id: 'openai-codex-device', name: 'Headless', authenticated: false };
  const custom = { id: 'custom', name: 'Custom', authenticated: false };
  assert.deepEqual(publicLoginProviders([canonical, alias, custom, { ...canonical, authenticated: false }]), [
    { id: 'openai-codex', name: 'ChatGPT', authenticated: true, loginMethods: ['device', 'browser'] }, custom
  ]);
  assert.deepEqual(publicLoginProviders([canonical, { ...alias, available: false }])[0].loginMethods, ['browser']);
  assert.deepEqual(publicLoginProviders([canonical])[0].loginMethods, ['browser']);
});

test('sign-in links allow HTTPS and local test providers, never executable or credential-bearing URLs', () => {
  for (const url of ['https://auth.openai.com/codex/device', 'http://localhost:1234/auth', 'http://127.0.0.1:1234/auth', 'http://[::1]:1234/auth']) assert.equal(loginURL(url), url);
  for (const url of ['javascript:alert(1)', 'data:text/html,test', '//evil.example', 'http://evil.example/auth', 'https://user:secret@example.com', 'garbage']) assert.equal(loginURL(url), null);
});

test('device selection uses the canonical account for verification and keeps a browser fallback', async () => {
  for (const [method, available, expected] of [['auto', true, 'openai-codex-device'], ['browser', true, 'openai-codex'], ['auto', false, 'openai-codex'], ['device', false, null]]) {
    const auth = Object.create(AgentAuth.prototype);
    auth.model = 'other/previous';
    const calls = [], events = [];
    const session = { providerId: 'openai-codex', loginProviderId: 'openai-codex', requestedMethod: method, method: 'browser', ended: false,
      push(event, data) { events.push({ event, data }); } };
    const rpc = { ready: Promise.resolve(), exited: Promise.resolve(), child: { workerFinished: Promise.resolve() }, close() { calls.push('close'); },
      async request(command) {
        calls.push(command);
        if (command.type === 'get_login_providers') return { providers: available ? [{ id: 'openai-codex-device' }] : [] };
        if (command.type === 'get_available_models') return { models: [{ id: 'fake', provider: 'openai-codex', name: 'Fake' }] };
        return {};
      } };
    auth.withEmptyCwd = async fn => fn('/unused');
    auth.runOmp = async () => { assert.equal(calls.at(-1), 'close'); return { code: 1 }; };
    auth.setModel = async model => ({ ready: true, model });
    if (!expected) { await assert.rejects(auth.driveLogin(session, rpc), /not available.*browser/i); continue; }
    await auth.driveLogin(session, rpc);
    assert.equal(calls.find(c => c.type === 'login').providerId, expected);
    assert.equal(events.at(-1).data.status.model, 'openai-codex/fake');
    assert.equal(session.method, expected.endsWith('-device') ? 'device' : 'browser');
  }
});

test('invalid method requests do not cancel an existing sign-in', async () => {
  const auth = Object.create(AgentAuth.prototype);
  auth.cancelLogin = () => assert.fail('must validate before cancellation');
  await assert.rejects(auth.startLogin('openai-codex', 'unknown'), { status: 400 });
  await assert.rejects(auth.startLogin('another-provider', 'device'), { status: 400 });
});

test('the catalogue follows runtime IDs, hides non-chat entries and keeps providers distinct', () => {
  const models = ['alpha','beta'].map(provider => ({ provider, id:'future-release', kind:'chat' }));
  const excluded = [{kind:'image'}, {hidden:true}, {outputModalities:['audio']}].map(fields=>({provider:'alpha',id:'other',...fields}));
  assert.deepEqual(AgentAuth.publicModels([...models,...excluded]).map(m=>m.id), ['alpha/future-release','beta/future-release']);
});

test('catalogue changes and failed candidate probes retain the working selection on disk', async t => {
  const fs = require('node:fs/promises'), path = require('node:path');
  const dataRoot = await fs.mkdtemp(path.join(require('node:os').tmpdir(),'dialogue-choice-'));
  t.after(()=>fs.rm(dataRoot,{recursive:true,force:true}));
  const config = { dataRoot, appRoot:path.resolve(__dirname,'..') }, auth = new AgentAuth(config);
  await auth.saveModel('account/old');
  auth.models = async()=>[{id:'account/new'}];
  auth.probe = async({model})=>({model,ready:false,detail:'Provider rejected this model.'});
  await assert.rejects(auth.setModel('account/missing'), /unavailable/);
  await assert.rejects(auth.setModel('account/new'), /rejected/);
  assert.equal(new AgentAuth(config).model,'account/old');
  auth.probe = async({model})=>({model,ready:true});
  await auth.setModel('account/new');
  assert.deepEqual(new AgentAuth(config).ompArgs(), ['--model','account/new']);
});

test('a missing saved model leaves credentials and choice available for recovery without a fallback inference', async t => {
  const fs = require('node:fs/promises'), path = require('node:path');
  const dataRoot = await fs.mkdtemp(path.join(require('node:os').tmpdir(),'dialogue-saved-'));
  t.after(()=>fs.rm(dataRoot,{recursive:true,force:true}));
  const auth = new AgentAuth({dataRoot,appRoot:path.resolve(__dirname,'..')});
  await auth.saveModel('example/previous');
  auth.runOmp = async args => { assert.deepEqual(args,['token','example']); return {code:0}; };
  auth.models = async () => [{id:'example/replacement'}];
  assert.equal((await auth.check()).reason,'model-unavailable');
  assert.equal(auth.model,'example/previous');
  assert.equal(auth.disconnected,false);
  auth.models = async () => {throw Error('RPC failed');};
  assert.equal((await auth.check({force:true})).reason,'unreachable');
  assert.equal(auth.model,'example/previous');
});

test('Mac sign-in closes cancelled and expired attempts, opens once and ignores late completion', async t => {
  const fs = require('node:fs/promises');
  const os = require('node:os');
  const path = require('node:path');
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'dialogue-direct-login-'));
  const launches = [];
  const auth = new AgentAuth({ dataRoot:root, appRoot:path.resolve(__dirname,'..'), directBrowser:true,
    loginTimeout:120, openBrowser:async url => { launches.push(url); if(url.endsWith('/fail'))throw Error('browser unavailable'); } });
  t.after(async () => { auth.shutdown(); await fs.rm(root,{recursive:true,force:true}); });
  await auth.saveModel('old/selected');
  const pending = [];
  auth.rpcChild = async (_cwd, signal) => {
    let receive, result, finished;
    const attempt = {
      signal,
      emit: (method, data={}) => receive({ type:'extension_ui_request', method, ...data }),
      finish: data => result(data),
      ready: Promise.resolve(),
      exited: new Promise(resolve => { finished=resolve; }),
      child: {},
      onFrame: handler => { receive=handler; },
      request: () => new Promise(resolve => { result=resolve; }),
      close: () => finished(0),
      kill: () => finished(0)
    };
    pending.push(attempt);
    return attempt;
  };
  async function until(condition) {
    for(let i=0;i<200;i++) {
      if(condition())return;
      await new Promise(resolve=>setTimeout(resolve,5));
    }
    assert.fail('sign-in did not settle');
  }
  const early = await auth.startLogin('other');
  auth.cancelLogin(early);
  assert.equal(early.state().state,'cancelled');
  await until(()=>pending[0]?.signal.aborted);
  assert.deepEqual(launches,[]);
  const failed = await auth.startLogin('other');
  await until(()=>pending.length===2 && failed.rpc);
  pending[1].emit('open_url',{url:'https://example.test/fail'});
  await auth.openSignIn(failed);
  assert.equal(failed.state().message,'Could not open your default browser.');
  assert.equal(pending[1].signal.aborted,true);
  const abandoned = await auth.startLogin('other');
  await until(()=>pending.length===3 && abandoned.rpc);
  pending[2].emit('open_url',{url:'https://example.test/abandoned'});
  await Promise.all([auth.openSignIn(abandoned),auth.openSignIn(abandoned)]);
  assert.equal(await auth.startLogin('other'),abandoned);
  await until(()=>abandoned.ended);
  assert.equal(abandoned.state().message,'Sign-in timed out.');
  assert.equal(pending[2].signal.aborted,true);
  const fresh = await auth.startLogin('other');
  await until(()=>pending.length===4 && fresh.rpc);
  pending[2].finish({});
  pending[3].emit('input',{title:'Enter API key'});
  assert.equal(fresh.state().input,'key');
  pending[3].emit('open_url',{url:'https://example.test/retry'});
  await auth.openSignIn(fresh);
  await auth.disconnect();
  pending[3].finish({});
  await until(()=>pending[3].signal.aborted);
  assert.equal(auth.disconnected,true);
  assert.equal(auth.model,'old/selected');
  assert.deepEqual(launches,['https://example.test/fail','https://example.test/abandoned','https://example.test/retry']);
});

test('request readiness announces validation only when it runs and records confirmed provider outcomes', async () => {
  const agent = Object.create(AgentAuth.prototype);
  agent.model = 'fixture/model';
  let probes = 0, announcements = 0;
  agent.probe = async () => {
    probes++;
    return { ready: true, model: agent.model, checkedAt: new Date().toISOString() };
  };
  const check = () => agent.check({ onValidation: () => { announcements++; } });
  const first = await check();
  assert.deepEqual([probes, announcements], [1, 1]);
  assert.equal(await check(), first);
  assert.deepEqual([probes, announcements], [1, 1]);

  first.checkedAt = '2000-01-01';
  agent.noteRequestResult(agent.model, first, true);
  const refreshed = await check();
  assert.deepEqual([probes, announcements], [1, 1]);
  assert.notEqual(refreshed.checkedAt, first.checkedAt);

  agent.noteRequestResult(agent.model, refreshed, false);
  assert.equal(agent.status().reason, 'rejected');
  await check();
  assert.deepEqual([probes, announcements], [2, 2]);

  agent.disconnected = true;
  agent.last = null;
  await check();
  assert.equal(announcements, 2);
});
