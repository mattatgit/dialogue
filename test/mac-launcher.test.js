const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { setTimeout: delay } = require('node:timers/promises');

test('Mac launcher reopens only its profile, quits on Return and recovers after its owner exits', {
  skip: process.platform !== 'darwin' || process.env.DIALOGUE_TEST_MAC_LAUNCHD !== '1', timeout:60000
}, async t => {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'dialogue-launcher-')));
  const repo = path.join(root,'source.git'), home = path.join(root,'Model Home');
  await fs.mkdir(repo);await fs.mkdir(home);
  const socket = net.createServer().listen(0,'127.0.0.1');await once(socket,'listening');
  const port=socket.address().port;await new Promise(resolve=>socket.close(resolve));
  const origin='http://localhost:'+port;
  async function profile(name) {
    const data=path.join(root,name),file=path.join(root,name+'.env');
    await fs.mkdir(data);await fs.writeFile(path.join(data,'agent.json'),JSON.stringify({model:'sample/offline',disconnected:true}));
    await fs.writeFile(file,[
      'DIALOGUE_MODE=development','DIALOGUE_WORKER_MODE=macos-trusted','DIALOGUE_MAC_TRUSTED_REPOS='+JSON.stringify([repo]),
      'DIALOGUE_DATA='+data,'HOME='+home,'HOST=127.0.0.1','PORT='+port,'DIALOGUE_ORIGIN='+origin
    ].join('\n'));
    return file;
  }
  const file=await profile('First Data'), other=await profile('Other Data');
  const children=[];
  t.after(async()=>{for(const c of children){if(c.child.exitCode===null && !c.child.signalCode)c.child.stdin.end();}await Promise.all(children.map(c=>c.done));await fs.rm(root,{recursive:true,force:true});});
  function start(profile) {
    const child=spawn(process.execPath,[path.resolve(__dirname,'../scripts/local-launcher.js'),profile],{
      env:{...process.env,OPEN:'0'},stdio:['pipe','pipe','pipe']
    });
    const run={child,log:'',done:once(child,'exit')};
    child.stdout.on('data',chunk=>run.log+=chunk);child.stderr.on('data',chunk=>run.log+=chunk);children.push(run);return run;
  }
  async function id() {
    try {const r=await fetch(origin+'/api/health',{signal:AbortSignal.timeout(500)});await r.body.cancel();return r.headers.get('x-dialogue-instance');}
    catch {return null;}
  }
  async function until(check) {const end=Date.now()+10000;while(Date.now()<end){if(await check())return;await delay(50);}assert.fail(children.map(c=>c.log).join('\n'));}
  const first=start(file);await until(()=>first.log.includes('Press Return') && first.log.includes(origin));
  const firstId=await id();assert.ok(firstId);
  const reopened=start(file);assert.equal((await reopened.done)[0],0,reopened.log);assert.match(reopened.log,/already running/);
  const foreign=start(other);assert.equal((await foreign.done)[0],1);assert.match(foreign.log,/address is already in use/);
  assert.equal(await id(),firstId);
  first.child.stdin.write('\n');assert.equal((await first.done)[0],0,first.log);await until(async()=>!(await id()));
  const second=start(file);await until(()=>second.log.includes('Press Return'));assert.notEqual(await id(),firstId);
  second.child.kill('SIGKILL');await second.done;await until(async()=>!(await id()));
  const third=start(file);await until(()=>third.log.includes('Press Return'));third.child.stdin.end();assert.equal((await third.done)[0],0);
});
