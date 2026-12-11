const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const net=require('node:net');
const {randomUUID}=require('node:crypto');
const {execFileSync}=require('node:child_process');
const {compileReturn,startReturn}=require('./helpers/workspace-return');
const {token,proof}=require('../server/workspaces/identity');
const {createWorkspaceServer}=require('../server/workspaces/http');
const {authenticator}=require('./helpers/passkey-fixture');
const {Workers,workerConfig}=require('../server/workers');
const {previewBrowser,until}=require('../server/browser-driver');

async function fixture(t) {
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'dialogue-workspace-web-'));
  const port=await new Promise(resolve=>{const probe=net.createServer().listen(0,'127.0.0.1',()=>{const available=probe.address().port;probe.close(()=>resolve(available));});});
  const origin='http://localhost:'+port,applicationId='TEST123456.studio.idealogue.Dialogue.WorkspacePilot';
  const {server,accounts}=createWorkspaceServer({directory,origin,applicationId});
  await new Promise((resolve,reject)=>server.once('error',reject).listen(port,'127.0.0.1',resolve));
  const cleanup=[];
  t.after(async()=>{try{for(const fn of cleanup)await fn();}finally{await new Promise(resolve=>server.close(resolve));fs.rmSync(directory,{recursive:true,force:true});}});
  function post(route,body={},headers={}){return fetch(origin+'/api/'+route,{method:'POST',headers:{Origin:origin,'Content-Type':'application/json',...headers},body:JSON.stringify(body)});}
  return {accounts,origin,applicationId,post,directory,cleanup};
}

test('standalone workspace HTTP service uses exact browser origin, private cookies and only its own files',async t=>{
  const f=await fixture(t);
  const associations=await (await fetch(f.origin+'/.well-known/apple-app-site-association')).json();
  assert.deepEqual(associations.applinks.details[0].appIDs,[f.applicationId]);
  assert.deepEqual(associations.webcredentials.apps,[f.applicationId]);
  assert.equal((await fetch(f.origin+'/server.js')).status,404);
  assert.equal((await fetch(f.origin+'/api/account')).status,401);
  const {token}=f.accounts.grant('admit'),device=authenticator();
  const input={kind:'team',token,name:'Designer',workspace:'Studio'};
  assert.equal((await f.post('auth/register/start',input,{Origin:'https://preview.example.test'})).status,403);
  const start=await (await f.post('auth/register/start',input)).json();
  const result=await f.post('auth/register/finish',{challengeId:start.challengeId,credential:device.register(start.options,f.origin)});
  assert.equal(result.status,200);assert.match(result.headers.get('Set-Cookie'),/HttpOnly; SameSite=Lax/);
  const raw=result.headers.get('Set-Cookie').split(';')[0];
  const account=await (await fetch(f.origin+'/api/account',{headers:{Cookie:raw}})).json();
  assert.equal(account.workspaces[0].name,'Studio');
  assert.equal(account.name,'Designer');
  assert.equal((await fetch(f.origin.replace('localhost','127.0.0.1')+'/')).status,421);
  assert.equal((await f.post('workspace/invite',{workspace:account.workspaces[0].id},{Cookie:raw})).status,428);
  assert.equal((await f.post('logout',{}, {Cookie:raw})).status,200);
  assert.equal((await fetch(f.origin+'/api/account',{headers:{Cookie:raw}})).status,401);
});

test('two browser profiles create and join through the designed passkey flows', {
  skip:process.platform!=='darwin'||process.env.DIALOGUE_TEST_MAC_LAUNCHD!=='1',timeout:180000
},async t=>{
  const f=await fixture(t);
  const runtime=new Workers({dataRoot:path.join(f.directory,'qa'),appRoot:path.resolve(__dirname,'..'),config:workerConfig({DIALOGUE_MODE:'test',DIALOGUE_WORKER_MODE:'direct'})});
  const browsers=[];
  f.cleanup.push(async()=>{for(const b of browsers)await b.close();await runtime.shutdown();});
  async function browser(){
    const b=await previewBrowser(runtime,await runtime.directory('browser'));browsers.push(b);
    await b.call('WebAuthn.enable');
    return b;
  }
  const addKey=(b,transport)=>b.call('WebAuthn.addVirtualAuthenticator',{options:{protocol:'ctap2',transport,hasResidentKey:true,hasUserVerification:true,isUserVerified:true,automaticPresenceSimulation:true}});
  async function wait(b,label,check){
    try{await until(()=>check().catch(error=>{if(/context.*(destroyed|not found)|Cannot find context/i.test(error.message))return false;throw error;}),10000);}
    catch{throw Error(label+'='+await b.evaluate('document.querySelector("h1")?.textContent+" / "+document.getElementById("notice")?.textContent'));}
  }
  async function click(b,text){
    await wait(b,text,()=>b.evaluate('Array.from(document.querySelectorAll("button")).some(x=>!x.disabled && x.textContent.includes('+JSON.stringify(text)+'))'));
    await b.evaluate('Array.from(document.querySelectorAll("button")).find(x=>x.textContent.includes('+JSON.stringify(text)+')).click()');
  }
  async function shown(b,text){await wait(b,text,()=>b.evaluate('document.body?.innerText.includes('+JSON.stringify(text)+')'));}
  const a=await browser();
  await addKey(a,'internal');
  await a.navigate(f.origin);
  await shown(a,'Welcome to Dialogue');
  const artwork=await a.evaluate(`Array.from(document.querySelectorAll('#screen img')).map(img=>({file:img.src.split('/').pop(),size:[img.offsetWidth,img.offsetHeight]}))`);
  assert.deepEqual(artwork.map(x=>x.file),['DialogueLogo.svg','Team.svg','TriggerArrow.svg','Invite.svg','TriggerArrow.svg']);
  assert.deepEqual(artwork.map(x=>x.size),[[32,32],[24,24],[24,24],[20,20],[24,24]]);
  async function fill(browser,values) {
    await browser.evaluate('document.querySelectorAll("#screen input").forEach((input,i)=>{input.value='+JSON.stringify(values)+'[i];input.dispatchEvent(new Event("input",{bubbles:true}));})');
  }
  async function capture(browser,name,hideSecret=false) {
    const dir=process.env.DIALOGUE_ONBOARDING_SCREENSHOTS;
    if(!dir)return;
    fs.mkdirSync(dir,{recursive:true});
    // Keep disposable invitations and recovery secrets out of the evidence.
    if(name==='B1')await browser.evaluate('document.querySelectorAll("#screen input")[1].value=""');
    const original=hideSecret && await browser.evaluate('document.querySelector(".linkrow code").textContent');
    if(hideSecret)await browser.evaluate('document.querySelector(".linkrow code").textContent="••••–••••–••••–••••–••••–••••–••••–••••"');
    await browser.screenshot(path.join(dir,name+'.png'));
    if(hideSecret)await browser.evaluate('document.querySelector(".linkrow code").textContent='+JSON.stringify(original));
    if(name==='B1')await browser.evaluate('document.querySelectorAll("#screen input")[1].value=draft.invite');
  }
  assert.equal(await a.evaluate('document.querySelector(".card").offsetWidth'),408);
  await capture(a,'welcome');
  await click(a,'Sign in');await shown(a,'Use this passkey');await capture(a,'C1');await click(a,'Cancel');
  await a.navigate(f.origin+'/admit#'+f.accounts.grant('admit').token);
  await shown(a,'Workspace name');await capture(a,'A1');
  await a.evaluate('document.querySelector("input").focus()');
  assert.equal(await a.evaluate('getComputedStyle(document.activeElement,"::placeholder").opacity'),'0');
  await fill(a,['Studio','First tester']);await click(a,'Continue');await shown(a,'Use a saved passkey');await capture(a,'A2');
  await click(a,'Back');assert.equal(await a.evaluate('document.querySelector("input").value'),'Studio');
  await click(a,'Continue');await click(a,'Create a passkey');
  await shown(a,'I’ve saved my code');await capture(a,'A3',true);
  // Exercise feedback without writing a fixture secret into the designer's clipboard.
  await a.evaluate('Object.defineProperty(navigator.clipboard,"writeText",{value:async value=>{if(value!==document.querySelector(".linkrow code").textContent)throw Error("Different code");}})');
  await click(a,'Copy');await shown(a,'Copied');await click(a,'I’ve saved my code');
  await a.navigate(f.origin+'/settings');await shown(a,'First tester');
  await click(a,'Invite to workspace');
  await shown(a,'Copy');
  const discarded=await a.evaluate('document.querySelector("input[readonly]").value');
  await click(a,'Cancel');
  await shown(a,'Invite to workspace');
  assert.equal((await f.post('invite/preview',{token:new URL(discarded).hash.slice(1)})).status,410);
  await click(a,'Invite to workspace');await shown(a,'Copy');
  const link=await a.evaluate('document.querySelector("input[readonly]").value');
  await click(a,'Done');
  await shown(a,'First tester');
  // Exercise the actual system-browser page and Swift listener in the same exchange.
  const exe=compileReturn(f.directory), state=token(), verifier=token();
  const mac=await startReturn(exe,state);
  const params=new URLSearchParams({challenge:proof(verifier),state,port:mac.port});
  const stray=await fetch(mac.url+'?'+new URLSearchParams({state:token(),code:token()}));
  assert.equal(stray.status,400);
  await a.navigate(f.origin+'/connect?'+params);
  await shown(a,'Open Projects');await a.navigate(await a.evaluate('location.href'));
  await click(a,'Open Projects');
  const reply=await mac.result();
  assert.equal(reply.status,0,reply.error);
  const data={state,code:reply.code,port:mac.port,verifier};
  const exchange=await f.post('app/exchange',data);
  assert.equal(exchange.status,200);
  const session=(await exchange.json()).token;
  assert.equal((await fetch(f.origin+'/api/account',{headers:{Authorization:'Bearer '+session}})).status,200);
  assert.equal((await f.post('app/exchange',data)).status,403);
  await assert.rejects(fetch(mac.url));
  const cancel=await startReturn(exe,state);
  params.set('port',cancel.port);
  await a.navigate(f.origin+'/connect?'+params);
  await click(a,'Cancel');
  assert.match((await cancel.result()).error,/cancelled/);
  const expired=await startReturn(exe,token(),0.3);
  assert.match((await expired.result()).error,/expired/);
  await assert.rejects(fetch(expired.url));
  // A2 reuses an existing passkey and retains the requested workspace.
  await a.navigate(f.origin+'/admit#'+f.accounts.grant('admit').token);
  await shown(a,'Workspace name');await fill(a,['Second studio','First tester']);
  await click(a,'Continue');await click(a,'Use a saved passkey');await click(a,'Use this passkey');
  await shown(a,'Second studio is ready');await a.navigate(f.origin+'/settings');
  await shown(a,'Second studio');
  const second=f.accounts.db.prepare('SELECT id FROM workspaces WHERE name=?').get('Second studio').id;
  const owner=f.accounts.db.prepare('SELECT user FROM members WHERE workspace=?').get(second).user;
  const another=f.accounts.grant('invite',{workspace:second,issuer:owner}).token;
  await a.close(); browsers.splice(browsers.indexOf(a),1);
  const b=await browser();
  await addKey(b,'internal');
  await b.navigate(link);
  await shown(b,'Join Studio');
  await capture(b,'B1');
  await fill(b,['Second tester',discarded]);await shown(b,'revoked');
  assert.equal(await b.evaluate(`(()=>{const footer=document.querySelector('.join-footer'),note=footer.querySelector('[role=status]'),back=footer.querySelector('button');const a=note.getBoundingClientRect(),b=back.getBoundingClientRect();return note.getAttribute('aria-live')==='polite' && a.right<=b.left && Math.abs(a.top+a.height/2-b.top-b.height/2)<2})()`),true);
  assert.equal(await b.evaluate('Array.from(document.querySelectorAll("button")).find(x=>x.textContent==="Join workspace").disabled'),true);
  await fill(b,['Second tester',link]);await click(b,'Join workspace');
  await shown(b,'Opening Dialogue');
  const launch=new URL(await b.evaluate('document.querySelector("#screen a").href'));
  assert.equal(launch.host,'join');const prepared=launch.pathname.split('/').pop();
  assert.match(prepared,/^[\w-]{43}$/);assert.ok(!launch.href.includes(new URL(link).hash.slice(1)));
  assert.equal((await f.post('invite/resume',{id:prepared})).status,410);
  const guestVerifier=token(),guestState=token(),guestReturn=await startReturn(exe,guestState);
  const guestParams=new URLSearchParams({challenge:proof(guestVerifier),state:guestState,port:guestReturn.port});
  await b.navigate(f.origin+'/connect?'+guestParams+'#flow=join&prepared='+prepared);
  await shown(b,'Use a saved passkey');await capture(b,'B2');await click(b,'Create a passkey');
  await shown(b,'I’ve saved my code');await capture(b,'B3',true);await click(b,'I’ve saved my code');
  const guestReply=await guestReturn.result();assert.equal(guestReply.status,0);
  const guestDevice=await f.post('app/exchange',{code:guestReply.code,state:guestState,verifier:guestVerifier,port:guestReturn.port});
  assert.equal(guestDevice.status,200);
  await b.navigate(f.origin+'/settings');await shown(b,'First tester');await shown(b,'Second tester');
  assert.equal(await b.evaluate('document.body?.innerText.includes("Invite to workspace")'),false);
  assert.equal((await f.post('invite/preview',{token:new URL(link).hash.slice(1)})).status,410);
  await b.call('Network.clearBrowserCookies');
  await b.navigate(f.origin+'/invite#'+another);
  await shown(b,'Join Second studio');await fill(b,['Second tester',another]);await click(b,'Join workspace');
  await shown(b,'Opening Dialogue');await click(b,'Continue in this browser');await click(b,'Join workspace');
  await click(b,'Use a saved passkey');await click(b,'Use this passkey');
  await shown(b,'You’ve joined Second studio');
  assert.equal(f.accounts.db.prepare('SELECT count(*) AS n FROM users').get().n,2);
  await b.call('Network.clearBrowserCookies');await b.navigate(f.origin);
  await click(b,'Sign in');await click(b,'Use this passkey');await shown(b,'Studio is ready');

});

test('the pilot session persists across process restarts in a separate disposable Keychain item', {
  skip:process.platform!=='darwin'||process.env.DIALOGUE_TEST_MAC_LAUNCHD!=='1',timeout:120000
},async t=>{
  const f=await fixture(t);
  const exe=compileReturn(f.directory), id=randomUUID();
  const run=op=>execFileSync(exe,[op,id],{timeout:10000});
  try {run('store');run('reopen');} finally {run('clear');}
  run('missing');
});
