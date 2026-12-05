// Standalone disposable acceptance harness. Run from the Dialogue checkout.
const fs = require('node:fs/promises');
const path = require('node:path');
const net = require('node:net');
const http = require('node:http');
const {spawn,execFile} = require('node:child_process');
const {promisify} = require('node:util');
const run = promisify(execFile);
const {once} = require('node:events');
const assert = require('node:assert/strict');
const root = process.cwd();
const {ProjectStore} = require(path.join(root,'server/projects.js'));
const {seedAccounts} = require(path.join(root,'test/helpers/account-fixture.js'));
const {commit,sh} = require(path.join(root,'test/helpers/git-fixture.js'));
const {Workers,workerConfig} = require(path.join(root,'server/workers.js'));
const {previewBrowser,until} = require(path.join(root,'server/browser-driver.js'));
const artifacts = path.resolve(process.argv[2]);
const host = process.argv[3];
const delay = ms => new Promise(r=>setTimeout(r,ms));
const prototype = kind => '<!doctype html><meta charset=utf-8><title>Dialogue gate '+kind+'</title><style>body{font:20px system-ui;background:#f4f5f6;padding:42px}button{padding:12px}</style><h1>'+kind+' prototype</h1><button id="gate" onclick="this.textContent=&quot;Selected&quot;">Choose</button><input aria-label="Note"><script>parent.postMessage({kind:"gate-render",title:document.title},"*")</script>';
async function availablePort() {
  const server=net.createServer().listen(0,'127.0.0.1');await once(server,'listening');const port=server.address().port;
  await new Promise(r=>server.close(r)); return port;
}
async function main(){
 const profile=await fs.mkdtemp(path.join(require('node:os').tmpdir(),'dialogue-wk-profile-'));
 const data=path.join(profile,'data'), home=path.join(profile,'home');
 await fs.mkdir(home,{mode:0o700}); await fs.mkdir(data,{mode:0o700});
 const store=new ProjectStore(path.join(data,'db.json')), seeds=[];
 const port=await availablePort(), origin='http://127.0.0.1:'+port;
 const account=seedAccounts(data,port);
 let server,chrome,runtime; const streams=[]; let log='';
 try {
 for(const kind of ['static','managed']){
   const dir=path.join(profile,kind); await fs.mkdir(dir);sh(dir,'init','-q','-b','main');
   const recipe=kind==='static'?{version:1,kind:'static',root:'.'}:{version:1,kind:'server',root:'.',start:'node serve.cjs',reload:'dialogue',transport:'socket',browserRoutes:['/']};
   const files={'index.html':prototype(kind),'.dialogue/preview.json':JSON.stringify(recipe)};
   if(kind==='managed')files['serve.cjs']="require('node:http').createServer((req,res)=>{res.setHeader('content-type','text/html');res.end(require('node:fs').readFileSync('index.html'))}).listen(process.env.DIALOGUE_PREVIEW_SOCKET)";
   await commit(dir,files);
   const url=await fs.realpath(dir);seeds.push(url);
   await store.insert({slug:kind,name:kind+' study',local:true,repo:{url,host:'local',owner:'Dialogue',repo:kind},createdAt:new Date().toISOString(),previewSetup:{status:'ready'}});
 }
 const env={...process.env,...account.env,HOME:home,DIALOGUE_SEED:'',DIALOGUE_DATA:data,DIALOGUE_WORKER_MODE:'macos-trusted',DIALOGUE_MAC_TRUSTED_REPOS:JSON.stringify(seeds)};
 server=spawn(process.execPath,[path.join(root,'server.js')],{cwd:root,env,stdio:['ignore','pipe','pipe']});
 for(const s of [server.stdout,server.stderr])s.on('data',b=>{log=(log+b).slice(-8000)});
 await until(async()=>{if(server.exitCode!==null)throw Error('Server stopped');return fetch(origin+'/api/health').then(r=>r.ok,()=>false)},15000);
 const pages=[{name:'projects',url:origin+'/projects.html',check:"({title:document.title,tiles:document.querySelector('main')?.innerText?.slice(0,180),fonts:document.fonts.status})"}];
 const previews=[];
 for(const kind of ['static','managed']){
   const res=await fetch(origin+'/api/projects/'+kind+'/workspaces',{method:'POST',headers:account.headers,body:JSON.stringify({ref:'main'})});
   if(!res.ok)throw Error('Opening '+kind+' returned '+res.status+': '+(await res.text()).slice(0,240));
   const {workspace}=await res.json();
   const s=http.get(origin+'/api/workspaces/'+kind+'/main/events',{headers:account.headers},r=>r.resume());streams.push(s);s.on('error',()=>{});
   const check="(()=>{const b=document.querySelector('#gate');b?.click();const n=document.querySelector('input');n?.focus();return {title:document.title,button:b?.textContent||'',focused:document.activeElement?.tagName,bridge:typeof window.webkit?.messageHandlers}})()";
   previews.push({name:kind,url:workspace.previewUrl,check});
   pages.push({name:kind+'-editor',url:origin+'/'+workspace.viewerUrl,check:"({title:document.title,editor:!!document.querySelector('[data-prototype-frame]'),mode:document.body.dataset.mode,tools:[...document.querySelectorAll('[data-tool]')].map(b=>b.textContent.trim())})"});
 }
 if(process.argv[4]==='--manual'){
   await fs.writeFile(path.join(artifacts,'input.json'),JSON.stringify({origin,cookie:account.headers.Cookie.slice('dialogue-session='.length),manual:pages[1].url}),{mode:0o600});
   await run(host,[artifacts]);
   return;
 }
 runtime=new Workers({dataRoot:path.join(profile,'reference'),appRoot:root,config:workerConfig({...account.env,DIALOGUE_WORKER_MODE:'direct'})});
 chrome=await previewBrowser(runtime,await runtime.directory('browser'));
 await chrome.call('Emulation.setDeviceMetricsOverride',{width:1280,height:880,deviceScaleFactor:1,mobile:false});
 const reference=[];
 for(const page of previews){
   await chrome.navigate(page.url);
   await until(async()=>{if(await chrome.evaluate("!!document.querySelector('#gate')"))return true;await delay(200);await chrome.navigate(page.url);return false},22000);
   reference.push({name:page.name,result:await chrome.evaluate(page.check)});
   await chrome.screenshot(path.join(artifacts,'chromium-'+page.name+'.png'));
 }
 await fs.writeFile(path.join(artifacts,'chromium.json'),JSON.stringify(reference,null,2));
 const cookie=account.headers.Cookie.slice('dialogue-session='.length);
 await chrome.call('Network.setCookie',{name:'dialogue-session',value:cookie,url:origin,httpOnly:true,sameSite:'Lax'});
 await chrome.navigate(pages[1].url);
 await until(()=>chrome.evaluate("!!window.DialogueWorkspace?.current && !document.querySelector('[data-prototype-frame-shell]').hidden"),15000);
 const presentation="(()=>{const rail=document.querySelector('.conversation-sidebar'),canvas=document.querySelector('.review-canvas');return {mode:document.body.dataset.mode,railHidden:rail.hidden,railDisplay:getComputedStyle(rail).display,railWidth:rail.getBoundingClientRect().width,canvasLeft:canvas.getBoundingClientRect().left,tool:document.querySelector('button[data-tool][aria-pressed=true]')?.dataset.tool,modePressed:document.querySelector('[data-mode-button][aria-pressed=true]')?.dataset.modeButton}})()";
 await chrome.evaluate("document.querySelector('[data-mode-button=comment]').click();document.querySelector('button[data-tool=arrow]').click();true");
 await delay(250);
 const [x,y]=await chrome.evaluate("(()=>{const r=document.querySelector('iframe').getBoundingClientRect();return [r.x+.35*r.width,r.y+.22*r.height]})()");
 await chrome.call('Input.dispatchMouseEvent',{type:'mousePressed',x,y,button:'left',buttons:1,clickCount:1});
 await chrome.call('Input.dispatchMouseEvent',{type:'mouseMoved',x:x+50,y:y+35,button:'left',buttons:1});
 await chrome.call('Input.dispatchMouseEvent',{type:'mouseReleased',x:x+50,y:y+35,button:'left',clickCount:1});
 await until(()=>chrome.evaluate("!document.querySelector('[data-annotation-form]').hidden"),5000);
 await chrome.call('Input.insertText',{text:'a'});
 await chrome.screenshot(path.join(artifacts,'chromium-arrow.png'));
 await fs.writeFile(path.join(artifacts,'chromium-editor.json'),JSON.stringify(await chrome.evaluate(presentation),null,2));
 await fs.writeFile(path.join(artifacts,'input.json'),JSON.stringify({origin,cookie,presentation,pages:[pages[0],...previews,...pages.slice(1)]}),{mode:0o600});
 const observer = new AbortController();
 const changes = Promise.all(['static','managed'].map(async kind=>{
   const marker=path.join(artifacts,'change-'+kind+'-editor');
   while(!observer.signal.aborted){
     if(await fs.stat(marker).then(()=>true,()=>false)){
       const file=path.join(data,'workspaces',kind,'main','index.html');
       await fs.writeFile(file,prototype(kind).replace('Dialogue gate '+kind,'Changed fixture'));
       return;
     }
     await delay(100);
   }
 }));
 try {await run(host,[artifacts],{timeout:120000});} finally {observer.abort();await changes;}
 const rows=JSON.parse(await fs.readFile(path.join(artifacts,'webkit.json'),'utf8'));
 for(const row of rows)assert.equal(row.navigation,'loaded',row.name);
 assert.equal(rows.find(row=>row.name==='projects').check.fonts,'loaded');
 for(const {name,result} of reference){
   assert.deepEqual(rows.find(row=>row.name===name).check,result);
   assert.equal(result.button,'Selected');
   assert.equal(result.focused,'INPUT');
   assert.equal(result.bridge,'undefined');
   const editor=rows.find(row=>row.name===name+'-editor');
   assert.deepEqual(editor.frameBoundary,{separateOrigin:true,documentUnavailable:true});
   assert.deepEqual(editor.reload,{diskChange:true,shortcut:true});
   for(const tool of ['area','arrow',...(name==='static'?['selection']:[])]){
     assert.ok(editor.annotations[tool].open && editor.annotations[tool].typed,name+' '+tool);
   }
   if(name==='managed')assert.equal(editor.annotations.selection.enabled,false,'V1 managed Select contract');
   assert.ok(editor.smallCanvas.open && editor.smallCanvas.typed);
   assert.ok(editor.smallCanvas.frameWidth < editor.annotations.area.frameWidth);
   for(const width of [editor.annotations.area.areaWidth,editor.smallCanvas.areaWidth,editor.annotations.arrow.arrowDelta]){
     assert.ok(Math.abs(width-50)<2,'50-point annotation remains aligned');
   }
 }
 }catch(e){console.error(log.replace(/[A-Za-z0-9_-]{32,}/g,'[redacted]'));throw e}
 finally{
   for(const s of streams)s.destroy();
   await chrome?.close().catch(()=>{});await runtime?.shutdown();
   if(server&&server.exitCode===null&&server.signalCode===null){const closed=once(server,'exit');server.kill('SIGTERM');await closed;}
   await fs.rm(path.join(artifacts,'input.json'),{force:true});
   await fs.rm(profile,{recursive:true,force:true});
 }
}
main().catch(e=>{console.error(e.message);process.exitCode=1});
