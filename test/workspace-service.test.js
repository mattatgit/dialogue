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
  const primary=await addKey(a,'internal');
  await a.navigate(f.origin+'/admit#'+f.accounts.grant('admit').token);
  await shown(a,'Welcome to Dialogue');
  const artwork=await a.evaluate(`Array.from(document.querySelectorAll('#screen img')).map(img=>({file:img.src.split('/').pop(),size:[img.offsetWidth,img.offsetHeight]}))`);
  assert.deepEqual(artwork.map(x=>x.file),['DialogueLogo.svg','Team.svg','TriggerArrow.svg','Solo.svg','TriggerArrow.svg','Invite.svg','TriggerArrow.svg']);
  assert.deepEqual(artwork.map(x=>x.size),[[32,32],[24,24],[24,24],[24,24],[24,24],[20,20],[24,24]]);
  await click(a,'Create a workspace');
  await shown(a,'Your name');
  await a.evaluate('document.querySelectorAll("input")[0].value="Studio";document.querySelectorAll("input")[1].value="First tester"');
  await click(a,'Create workspace');
  await shown(a,'Add recovery passkey');
  await a.call('WebAuthn.removeVirtualAuthenticator',{authenticatorId:primary.authenticatorId});
  await addKey(a,'usb');
  await click(a,'Add recovery passkey');
  await shown(a,'Now test the key');
  await click(a,'Test recovery passkey');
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
  await click(a,'Connect');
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
  await a.close(); browsers.splice(browsers.indexOf(a),1);
  const b=await browser();
  await addKey(b,'internal');
  await b.navigate(link);
  await shown(b,'Join Studio');
  await b.evaluate('document.querySelector("input").value="Second tester"');
  await click(b,'Join workspace');
  await shown(b,'First tester');await shown(b,'Second tester');
  assert.equal(await b.evaluate('document.body?.innerText.includes("Invite to workspace")'),false);
  assert.equal((await f.post('invite/preview',{token:new URL(link).hash.slice(1)})).status,410);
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
