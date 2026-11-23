const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { execFile, spawn } = require('node:child_process');
const { promisify } = require('node:util');
const { once } = require('node:events');
const { createHash, randomUUID } = require('node:crypto');
const { Workers, workerConfig } = require('../server/workers.js');
const { MacWorkers } = require('../server/macos-workers.js');
const exec = promisify(execFile);

const local = { DIALOGUE_MODE: 'test', DIALOGUE_WORKER_MODE: 'macos-trusted', DIALOGUE_MAC_TRUSTED_REPOS: '["/trusted/repo"]' };
test('Mac supervision requires explicit local trust and cannot replace hosted isolation', () => {
  assert.deepEqual([...workerConfig(local, 'darwin').macSources], ['/trusted/repo']);
  for (const override of [{DIALOGUE_MODE:'production'}, {NODE_ENV:'production'}, {DIALOGUE_MODE:''}, {HOST:'0.0.0.0'},
    {DIALOGUE_ORIGIN:'https://example.com'}, {DIALOGUE_MAC_TRUSTED_REPOS:'["*"]'}, {DIALOGUE_MAC_TRUSTED_REPOS:'[]'}]) {
    assert.throws(() => workerConfig({...local,...override}, 'darwin'));
  }
  assert.throws(() => workerConfig(local, 'linux'));
  assert.equal(workerConfig({}, 'darwin').macSources, null);
  assert.equal(workerConfig({DIALOGUE_MODE:'production'}, 'linux').isolated, true);
});

test('Mac worker admission checks the actual linked worktree and repository origin', async t => {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'dialogue-mac-trust-')));
  t.after(() => fs.rm(root, {recursive:true,force:true}));
  const origin = path.join(root,'origin');
  const mirror = path.join(root,'repos','sample.git');
  const work = path.join(root,'workspaces','sample','main');
  await exec('git',['init','--bare',mirror]);
  const gitdir = path.join(mirror,'worktrees','main');
  await fs.mkdir(gitdir,{recursive:true});
  await fs.mkdir(work,{recursive:true});
  await fs.mkdir(origin);
  await fs.writeFile(path.join(work,'.git'),'gitdir: '+gitdir+'\n');
  await fs.writeFile(path.join(gitdir,'gitdir'),path.join(work,'.git')+'\n');
  const mac = new MacWorkers(root,new Set([origin]));
  await exec('git',['-C',mirror,'config','remote.origin.url',origin]);
  await mac.admit('preview',{cwd:work},{workspaceRoot:work});
  await assert.rejects(mac.admit('install',{cwd:root},{workspaceRoot:work}));
  await assert.rejects(mac.admit('agent',{cwd:root},{sourceRoot:work,readOnlyWorkspace:true}));
  await exec('git',['-C',mirror,'config','remote.origin.url',origin+'-other']);
  for (const kind of ['agent','install','preview','terminal']) await assert.rejects(mac.admit(kind,{cwd:work},{}), /explicit local trust/);
});

const native = process.platform === 'darwin' && process.env.DIALOGUE_TEST_MAC_LAUNCHD === '1';
test('Mac startup safely retires an inactive registration and refuses an identically labelled foreign job', {skip:!native}, async t => {
  const data = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'dialogue-mac-launchd-')));
  t.after(() => fs.rm(data,{recursive:true,force:true}));
  const config = workerConfig(local);
  const runtime = () => new Workers({dataRoot:data,appRoot:process.cwd(),config});
  const first = runtime();
  await first.assertReady();
  try { await assert.rejects(runtime().assertReady(), /locked/i); } finally { await first.shutdown(); }
  const root = path.join(data,'workers','macos');
  const uuid = randomUUID();
  const job = path.join(root,'dialogue-worker-'+uuid+'.scope');
  await fs.mkdir(job,{mode:0o700});
  const label = 'studio.idealogue.dialogue.'+createHash('sha256').update(root).digest('hex').slice(0,16)+'.'+uuid;
  const domain = 'gui/'+process.getuid();
  const target = domain+'/'+label;
  const own = path.join(job,'job.plist');
  const foreign = path.join(data,'foreign.plist');
  const plist = '<plist version="1.0"><dict><key>Label</key><string>'+label+'</string><key>ProgramArguments</key><array><string>/bin/sleep</string><string>60</string></array></dict></plist>';
  await fs.writeFile(own,plist);
  await fs.writeFile(foreign,plist);
  const ctl = (...args) => exec('/bin/launchctl', args);
  await ctl('bootstrap',domain,foreign);
  try {
    await ctl('kickstart',target);
    await assert.rejects(runtime().assertReady(),/Foreign launchd registration/);
    assert.ok((await ctl('print',target)).stdout.includes('path = '+foreign));
  } finally { await ctl('bootout',target); }
  // A real launchd entry may still exist after its owner has already exited.
  await ctl('bootstrap',domain,own);
  const unrelated = spawn(process.execPath,['-e','process.stdin.resume()'],{detached:true,stdio:['pipe','ignore','ignore']});
  const closed = once(unrelated,'exit');
  try {
    await fs.mkdir(path.join(data,'workers','records'),{recursive:true});
    await fs.writeFile(path.join(data,'workers','records','stale.json'),JSON.stringify({pid:unrelated.pid,id:label}));
    // Model PID reuse even in the ownership directory. A live reused PGID
    // blocks verification. It must never become authority to send a signal.
    await fs.writeFile(path.join(job,'owner'),String(unrelated.pid));
    await assert.rejects(runtime().assertReady(),/Could not verify release/);
    assert.equal(unrelated.exitCode,null);
    assert.equal(unrelated.signalCode,null);
    await assert.rejects(ctl('print',target), /Could not find service/);
  } finally { unrelated.stdin.end(); await closed; }
  const next = runtime();
  try {
    await next.assertReady();
    await assert.rejects(fs.access(job),{code:'ENOENT'});
    const result = await next.run('/bin/echo',['ready'],{cwd:data},{kind:'control'});
    assert.equal(result.stdout.trim(),'ready');
  } finally { await next.shutdown(); }
});
