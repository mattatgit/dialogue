// Exercises the installed backend, actual bundled OMP and its write tool against
// a disposable OpenAI-compatible provider. The application has no fixture switch.
const fs = require('node:fs/promises');
const http = require('node:http');
const path = require('node:path');
const assert = require('node:assert/strict');
const {spawn} = require('node:child_process');
const {once} = require('node:events');
const {createInterface} = require('node:readline');
const [app, profile, mode='create'] = process.argv.slice(2);
const pause = ms => new Promise(resolve=>setTimeout(resolve,ms));
const seen = new Set();
const page = label => '<!doctype html><meta charset="utf-8"><title>Dock</title><style>body{background:'+ (label === 'Pocket dock' ? '#df0bad' : '#f9c806') +';margin:0}main{position:absolute;left:80px;top:100px;width:280px;height:180px;border-radius:22px;background:white}h1{margin:12px}</style><main data-dialogue-root><h1>'+label+'</h1><button onclick="this.textContent=\'Opened\'">Notes</button></main>';
function changes(text) {
  if (text.includes('Hold checkpoint for')) return {
    'site/index.html': '<body>Checkpoint fixture: ' + (text.includes('app quit') ? 'quit' : 'stop') +
      '<script>window.requestAnimationFrame = () => 0</script></body>',
    '.dialogue/preview.json': JSON.stringify({version:1,kind:'static',root:'.',browserOutput:{directory:'site'}})
  };
  if(text.includes('Break the preview')) return {'site/index.html':'<!doctype html><body></body>'};
  if(text.includes('Use the managed preview')) return {
    'package.json':JSON.stringify({name:'dock-review',version:'1.0.0',private:true,dependencies:{'dock-label':'file:./dock-label'}}),
    'dock-label/package.json':JSON.stringify({name:'dock-label',version:'1.0.0',main:'index.cjs'}),
    'dock-label/index.cjs':"module.exports='Managed dock';",
    'serve.cjs':"require('node:http').createServer((req,res)=>{res.setHeader('content-type','text/html');res.end('<h1>'+require('dock-label')+'</h1><button onclick=\"this.textContent=1\">Open</button>')}).listen(process.env.DIALOGUE_PREVIEW_SOCKET)",
    '.dialogue/preview.json':JSON.stringify({version:1,kind:'server',transport:'socket',browserRoutes:['/'],install:'npm install --offline --ignore-scripts --no-audit --no-fund',start:'node serve.cjs'})
  };
  const annotation=/Visual selection context[^\n]+/.exec(text)?.[0];
  const kind=annotation && /"type":"(selection|area|arrow)"/.exec(annotation)?.[1];
  if(kind) seen.add(kind);
  return {'site/index.html':page(kind || 'Pocket dock'),'.dialogue/project.json':JSON.stringify({type:'Prototype'})};
}
function provider(req,res) {
  if(req.method!=='POST' || req.url!=='/v1/chat/completions'){res.writeHead(404).end();return;}
  let body='';req.on('data',b=>body+=b);req.on('end',()=>{
    if(req.headers.authorization!=='Bearer dialogue-demo-token'){res.writeHead(401).end();return;}
    const {messages,tools=[]}=JSON.parse(body);
    const userIndex=messages.findLastIndex(m=>m.role==='user');
    const content=messages[userIndex]?.content;
    const prompt=typeof content==='string'?content:(content || []).filter(part=>part.type==='text').map(part=>part.text).join('\n');
    const changed=prompt.includes('Designer feedback');
    const names=tools.map(t=>t.function?.name);
    const calls=messages.slice(userIndex+1).flatMap(m=>m.tool_calls || []);
    const written=new Set(calls.flatMap(c=>{try{return [JSON.parse(c.function.arguments).path];}catch{return [];}}));
    const next=changed && Object.entries(changes(prompt)).find(([file])=>!written.has(file));
    const stream=(delta,finish_reason)=>'data: '+JSON.stringify({id:'test',model:'dock',object:'chat.completion.chunk',created:1,choices:[{index:0,delta,finish_reason}]})+'\n\n';
    let chunks;
    if(next && names.includes('write')){
      const [file,contents]=next;
      const definition=tools.find(t=>t.function.name==='write').function.parameters;
      const input={path:file,content:contents};
      if(!definition.properties?.content && definition.properties?.contents){delete input.content;input.contents=contents;}
      chunks=stream({role:'assistant',tool_calls:[{index:0,id:'write_'+calls.length,type:'function',function:{name:'write',arguments:JSON.stringify(input)}}]},null)+stream({},'tool_calls');
    } else {
      if(next)console.error('Write tool missing in synthetic edit:',names.join(','));
      chunks=stream({role:'assistant',content:changed?'Updated the dock prototype.':'OK'},null)+stream({},'stop');
    }
    res.writeHead(200,{'Content-Type':'text/event-stream'});res.end(chunks+'data: [DONE]\n\n');
  });
}
async function main() {
  assert.ok(path.resolve(profile).startsWith('/private/tmp/'),'Use a disposable acceptance profile.');
  const resources=path.resolve(app,'Contents/Resources'), server=http.createServer(provider);
  let child,closed,browser;
  try{
    server.listen(0,'127.0.0.1');await once(server,'listening');
    const ext=path.join(profile,'home/.omp/agent/extensions');
    await fs.mkdir(ext,{recursive:true,mode:0o700});
    await fs.writeFile(path.join(ext,'stage3-test.js'),`export default function(pi){pi.registerProvider('mac-review',{baseUrl:'http://127.0.0.1:${server.address().port}/v1',api:'openai-completions',authHeader:true,models:[{id:'dock',name:'Review Dock',reasoning:false,input:['text'],cost:{input:0,output:0,cacheRead:0,cacheWrite:0},contextWindow:64000,maxTokens:6000}],oauth:{name:'Mac review fixture',async login(){return 'dialogue-demo-token';}}});}`);
    const actualVersion=require('node:child_process').execFileSync('/usr/libexec/PlistBuddy',['-c','Print CFBundleShortVersionString',path.resolve(app,'Contents/Info.plist')],{encoding:'utf8'}).trim();
    child=spawn(path.join(resources,'Runtime/node/bin/node'),[path.join(resources,'Application/mac/backend.cjs'),profile,actualVersion,'Designer'],{cwd:'/',env:{HOME:path.join(profile,'home'),PATH:'/usr/bin:/bin',LANG:'en_US.UTF-8'},stdio:['pipe','pipe','pipe']});
    closed=once(child,'exit');let log='';child.stderr.on('data',b=>log=(log+b).slice(-8000));
    const line=await Promise.race([once(createInterface({input:child.stdout}),'line').then(([s])=>s),closed.then(()=>{throw Error('Packaged backend exited: '+log)})]);
    const {origin,cookie}=JSON.parse(line);
    async function api(route,body,method=body===undefined?'GET':'POST'){
      const r=await fetch(origin+route,{method,headers:{Origin:origin,Cookie:'dialogue-session='+cookie,'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});
      const value=await r.json();assert.ok(r.ok,route+' '+JSON.stringify(value));return value;
    }
    assert.equal((await fetch(origin+'/api/design/projects')).status,401);
    assert.equal((await fetch(origin+'/api/auth/development-session',{method:'POST',headers:{Origin:origin,'Content-Type':'application/json'},body:'{}'})).status,404);
    async function wait(check,message,ms=75000){
      const until=Date.now()+ms;while(Date.now()<until){const v=await check();if(v)return v;await pause(220);}
      throw Error(message+' '+log.slice(-2200));
    }
    const providers=(await api('/api/agent/providers')).providers;
    assert.ok(providers.some(p=>p.id==='mac-review'),'Native OMP discovered the disposable provider: '+JSON.stringify(providers.map(p=>p.id)));
    const creating = ['create','static','preview-lifecycle'].includes(mode);
    if(creating){
      await api('/api/agent/login',{providerId:'mac-review'});
      await wait(async()=>(await api('/api/agent/providers')).providers.some(p=>p.id==='mac-review'&&p.authenticated),'provider connection');
      await api('/api/agent/model',{model:'mac-review/dock'},'PUT');
    }
    const checked=await api('/api/agent/check',{});assert.ok(checked.status.ready,JSON.stringify(checked.status));
    assert.equal(checked.model,'mac-review/dock');
    const grid={enabled:true,style:'lines',color:'#557788',size:16,opacity:40,
      dots:{enabled:false,color:'#BAE6FF',opacity:50}};
    if(creating) assert.deepEqual(await api('/api/account/grid',grid,'PUT'),grid);
    assert.deepEqual(await api('/api/account/grid'),grid);
    const receipt=path.join(profile,'workflow-receipt.json');
    if(!creating){
      const original=JSON.parse(await fs.readFile(receipt,'utf8')),base='/api/design/projects/'+original.id;
      const reopened=(await api(base)).project;
      if(mode==='verify-retest') {
        const checks=JSON.parse(await fs.readFile(path.join(profile,'retest.json'),'utf8'));
        assert.ok(checks.droppedAvatar);
        const who = (await api('/api/auth/session')).user;
        assert.equal(who.avatarUrl,checks.droppedAvatar);
        assert.ok((await api(base+'/conversation')).requests.every(r=>r.actor.id===who.id && r.actor.avatarUrl===who.avatarUrl));
      }
      assert.equal(reopened.latest,original.latest);assert.equal(reopened.history.length,original.count);
      assert.equal((await api(base+'/conversation')).requests.length,original.requests);
      console.log('Reopened '+actualVersion+' with model authentication, latest revision, history and conversation intact.');return;
    }
    const project=(await api('/api/design/projects',{name:'Pocket dock',prompt:'Create the Pocket dock prototype'})).project;
    const base='/api/design/projects/'+project.id;
    async function edit(feedback,anchor,expected='completed'){
      const {request}=await api(base+'/requests',{feedback,anchor});
      const result=await wait(async()=>{const r=(await api(base+'/conversation')).requests.find(r=>r.id===request.id);return r&&r.finishedAt&&r;},feedback);
      assert.equal(result.status,expected,JSON.stringify(result));
      return (await api(base)).project;
    }
    let good=await edit('Create the Pocket dock prototype');
    assert.equal(good.type,'Prototype',JSON.stringify(good.history));
    for(const type of ['selection','area','arrow']){
      const previous=good.latest;
      good=await edit('Change the dock label for '+type,{type,rect:{x:10,y:10,width:80,height:35},text:'Notes'});
      assert.notEqual(good.latest,previous,JSON.stringify(good.history.at(-1)));
    }
    assert.deepEqual([...seen].sort(),['area','arrow','selection']);
    if(mode==='static'){
      await fs.writeFile(receipt,JSON.stringify({id:project.id,latest:good.latest,count:good.history.length,requests:4}));
      return;
    }
    const failed=await edit('Break the preview',undefined,'failed');
    assert.equal(failed.latest,good.latest);assert.equal(failed.history.at(-1).state,'failed');
    await api(base+'/restore/'+good.latest,{});
    const managed=await edit('Use the managed preview');
    assert.equal(managed.history.at(-1).state,'verified',JSON.stringify(managed.history.at(-1)));
    const preview=await api(base+'/preview');
    assert.equal(preview.managed,true,JSON.stringify(preview));
    // Use the installed browser for interaction as well as the app's own verification pass.
    const driver=require(path.join(resources,'Application/server/browser-driver.js'));
    const chrome=path.join(resources,'Runtime/chromium/chrome-headless-shell');
    process.env.DIALOGUE_CHROMIUM=chrome;
    const tmp=path.join(profile,'acceptance-browser');await fs.mkdir(tmp,{recursive:true});
    const {Workers,workerConfig}=require(path.join(resources,'Application/server/workers.js'));
    const runtime=new Workers({dataRoot:tmp,appRoot:path.join(resources,'Application'),config:workerConfig({DIALOGUE_MODE:'test',DIALOGUE_WORKER_MODE:'direct'})});
    browser=await driver.previewBrowser(runtime,await runtime.directory('browser'));
    await browser.navigate(preview.url);
    await wait(()=>browser.evaluate('document.querySelector("h1")?.textContent==="Managed dock"'),'managed browser page');
    assert.equal(await browser.evaluate('(()=>{const b=document.querySelector("button");b.click();return b.textContent;})()'),'1');
    await browser.close();browser=null;await runtime.shutdown();
    if (mode === 'preview-lifecycle') {
      const records = path.join(profile,'data/workers/records');
      async function browsers() {
        const all = await Promise.all((await fs.readdir(records)).filter(f=>f.endsWith('.json')).map(async f=>
          JSON.parse(await fs.readFile(path.join(records,f),'utf8'))));
        return all.filter(w=>w.kind==='browser' && w.attribution.project===project.id && !w.finishedAt);
      }
      for (const reason of ['stop','app quit']) {
        await api(base+'/requests',{feedback:'Hold checkpoint for '+reason});
        await wait(async()=>(await browsers()).length===1,'checkpoint browser launch');
        const retained=await api(base+'/preview');
        assert.equal(retained.revision,managed.latest);
        assert.equal(retained.url,preview.url);
        assert.equal(retained.managed,true);
        if (reason==='stop') {
          await api(base+'/stop',{});
          assert.equal((await api(base)).project.latest,managed.latest);
          const stopped=(await api(base+'/conversation')).requests.at(-1);
          assert.equal(stopped.status,'failed');
        } else {
          child.stdin.end(); await closed;
        }
        assert.equal((await browsers()).length,0,'Temporary Chromium still running after '+reason);
      }
      const registry=path.join(profile,'data/workers/macos');
      assert.deepEqual((await fs.readdir(registry)).filter(name=>name.endsWith('.scope')),[]);
      console.log('Verified retained managed preview, cancellation, app shutdown and empty Mac worker registry.');
      return;
    }
    await fs.writeFile(receipt,JSON.stringify({id:project.id,latest:managed.latest,count:managed.history.length,requests:(await api(base+'/conversation')).requests.length}));
    console.log('Passed native OMP writes, Select/Area/Arrow context, npm install, managed preview interaction, failed build and restore in '+actualVersion);
  }finally{
    await browser?.close();if(child && child.exitCode===null && !child.signalCode){child.stdin.end();await closed;}
    server.closeAllConnections();server.close();
  }
}
main().catch(e=>{console.error(e);process.exitCode=1;});
