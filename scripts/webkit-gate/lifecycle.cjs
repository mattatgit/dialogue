// Real AppKit owner, existing Finder launcher, trusted foreground server worker.
const fs=require('node:fs/promises');
const path=require('node:path');
const net=require('node:net');
const http=require('node:http');
const {spawn}=require('node:child_process');
const {once}=require('node:events');
const assert=require('node:assert/strict');
const root=process.cwd();
const {ProjectStore}=require(path.join(root,'server/projects.js'));
const {sh,commit}=require(path.join(root,'test/helpers/git-fixture.js'));
const {seedAccounts}=require(path.join(root,'test/helpers/account-fixture.js'));
const delay=ms=>new Promise(r=>setTimeout(r,ms));
async function wait(check,ms=10000){
  const end=Date.now()+ms;
  do {if(await check())return;await delay(45)} while(Date.now()<end);
  throw Error('Lifecycle condition timed out');
}
async function portOpen(port){
  return new Promise(r=>{const s=net.connect(port,'127.0.0.1');s.once('connect',()=>{s.destroy();r(true)});s.once('error',()=>r(false));});
}
async function main(){
  const [artifacts,host]=process.argv.slice(2);
  const profile=await fs.mkdtemp(path.join(require('node:os').tmpdir(),'dialogue-wk-life-'));
  const src=path.join(profile,'seed'),data=path.join(profile,'data'),home=path.join(profile,'home');
  const server=net.createServer().listen(0,'127.0.0.1');await once(server,'listening');
  const port=server.address().port;await new Promise(r=>server.close(r));
  const {env,headers}=seedAccounts(data,port),origin=env.DIALOGUE_ORIGIN;
  const marker=path.join(data,'workspaces','sample','main','fixture-port');
  let app,stream;
  try {
    await fs.mkdir(src);await fs.mkdir(home);
    sh(src,'init','-q','-b','main');
    await commit(src,{'serve.cjs':"const s=require('node:http').createServer((q,r)=>r.end('fixture ready'));s.listen(+process.env.PORT,'127.0.0.1',()=>require('node:fs').writeFileSync('fixture-port',process.env.PORT));",'.dialogue/preview.json':JSON.stringify({version:1,kind:'server',start:'node serve.cjs'})});
    const url=await fs.realpath(src);
    await new ProjectStore(path.join(data,'db.json')).insert({slug:'sample',name:'Lifecycle',local:true,repo:{url,host:'local',owner:'Dialogue',repo:'sample'},previewSetup:{status:'ready'}});
    const file=path.join(profile,'profile.env');
    const settings={...env,DIALOGUE_MODE:'development',HOME:home,DIALOGUE_DATA:data,DIALOGUE_WORKER_MODE:'macos-trusted',DIALOGUE_MAC_TRUSTED_REPOS:JSON.stringify([url])};
    await fs.writeFile(file,Object.entries(settings).map(([k,v])=>k+"='"+v+"'").join('\n')+'\n',{mode:0o600});
    await fs.writeFile(path.join(artifacts,'input.json'),JSON.stringify({launcher:{node:process.execPath,launcher:path.join(root,'scripts/local-launcher.js'),profile:file}}),{mode:0o600});
    const results=[],instances=new Set();
    for(const action of ['quit','abrupt-exit','quit']){
      await fs.rm(path.join(artifacts,'quit'),{force:true});await fs.rm(marker,{force:true});
      app=spawn(host,[artifacts],{stdio:['ignore','pipe','pipe']});app.stdout.resume();app.stderr.resume();
      const exited=once(app,'exit');
      await wait(async()=>{const id=await fetch(origin+'/api/health').then(r=>r.headers.get('x-dialogue-instance'),()=>null);if(!id)return false;assert.ok(!instances.has(id));instances.add(id);return true;});
      const ws=await fetch(origin+'/api/projects/sample/workspaces',{method:'POST',headers,body:JSON.stringify({ref:'main'})});
      assert.equal(ws.status,201);await ws.body.cancel();
      stream=http.get(origin+'/api/workspaces/sample/main/events',{headers},res=>res.resume());stream.on('error',()=>{});
      await wait(()=>fs.stat(marker).then(()=>true,()=>false),20000);
      const previewPort=Number(await fs.readFile(marker,'utf8'));assert.ok(await portOpen(previewPort));
      const start=Date.now();
      if(action==='quit')await fs.writeFile(path.join(artifacts,'quit'),'');else app.kill('SIGKILL');
      await exited;
      await wait(async()=>{
        const dirs=await fs.readdir(path.join(data,'workers','macos'));
        return !dirs.some(d=>d.startsWith('dialogue-worker-')) && !(await portOpen(port)) && !(await portOpen(previewPort));
      },5000);
      results.push({action,elapsedMs:Date.now()-start,appListenerReleased:true,previewListenerReleased:true,remainingWorkerRegistrations:0});
      stream.destroy();
    }
    await fs.writeFile(path.join(artifacts,'lifecycle.json'),JSON.stringify(results,null,2));
  }finally{
    stream?.destroy();if(app && app.exitCode===null && app.signalCode===null)app.kill('SIGTERM');
    await fs.rm(path.join(artifacts,'input.json'),{force:true});await fs.rm(profile,{recursive:true,force:true});
  }
}
main().catch(e=>{console.error(e.message);process.exitCode=1;});
