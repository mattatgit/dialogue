// Drive OMP's real local browser flow through WKWebView and the default browser,
// using a loopback provider fixture. No personal provider profile is opened.
const fs = require('node:fs/promises');
const http = require('node:http');
const path = require('node:path');
const {once} = require('node:events');
const {promisify} = require('node:util');
const {execFile} = require('node:child_process');
const assert = require('node:assert/strict');
const root = process.cwd();
const {AgentAuth} = require(path.join(root,'server/agent-auth.js'));
const {deviceProvider} = require(path.join(root,'test/helpers/device-provider.js'));
const delay = ms => new Promise(resolve=>setTimeout(resolve,ms));

async function main() {
  const [folder,host] = process.argv.slice(2);
  const home = await fs.mkdtemp(path.join(require('node:os').tmpdir(),'dialogue-wk-oauth-'));
  const provider = await deviceProvider();
  let portal, auth;
  try {
    const agentDir=path.join(home,'.omp','agent'), extensions=path.join(agentDir,'extensions');
    await fs.mkdir(extensions,{recursive:true});
    await fs.writeFile(path.join(extensions,'fixture.js'),
      'export default function(){const original=globalThis.fetch;globalThis.fetch=(input,init)=>{const u=new URL(input.url||input);if(u.origin==="https://auth.openai.com")return original('+JSON.stringify(provider.base)+'+u.pathname,init);if(u.origin==='+JSON.stringify(provider.base)+')return original(input,init);throw Error("External request blocked in fixture")}}');
    auth=new AgentAuth({dataRoot:home,appRoot:root,localBrowser:true,env:{HOME:home,PI_CODING_AGENT_DIR:agentDir}});
    // This check observes authenticated provider status, not billable inference.
    auth.probe=async({model})=>({model,ready:(await auth.providers()).some(p=>p.id==='openai-codex'&&p.authenticated)});
    const session=await auth.startLogin('openai-codex');
    async function event(name) {
      for(let i=0;i<500;i++){
        const error=session.events.find(e=>e.event==='error');if(error)throw Error('OMP provider fixture failed');
        const hit=session.events.find(e=>e.event===name);if(hit)return hit.data;
        await delay(50);
      }
      throw Error('Missing OMP event '+name);
    }
    const opened=await event('open_url');
    assert.equal(opened.method,'browser');
    const authorize=new URL(opened.url);
    assert.equal(authorize.origin,'https://auth.openai.com');
    const callback=new URL(authorize.searchParams.get('redirect_uri'));
    assert.ok(['localhost','127.0.0.1','[::1]'].includes(callback.hostname));
    callback.searchParams.set('state',authorize.searchParams.get('state'));callback.searchParams.set('code','fixture-code');
    let redeemed=false;
    portal=http.createServer((req,res)=>{
      res.setHeader('Cache-Control','no-store');
      if(req.url==='/'){
        res.setHeader('Content-Type','text/html');
        res.end('<title>Dialogue OAuth gate</title><a id="auth" target="_blank" rel="noopener" href="/approval">Open sign-in page</a>');
      }else if(req.url==='/approval' && !redeemed){
        redeemed=true;res.writeHead(302,{Location:callback.href});res.end();
      }else{res.writeHead(404);res.end();}
    });
    portal.listen(0,'127.0.0.1');await once(portal,'listening');
    const origin='http://127.0.0.1:'+portal.address().port;
    const fixtureBrowser=process.argv[4]==='default' ? undefined : require(path.join(root,'server/preview.js')).findChromium();
    if(process.argv[4]!=='default') assert.ok(fixtureBrowser,'Provide the pinned external Chromium');
    await fs.writeFile(path.join(folder,'input.json'),JSON.stringify({origin,cookie:'fixture',external:origin+'/approval',fixtureBrowser,pages:[{name:'oauth',url:origin+'/',check:'document.title'}]}),{mode:0o600});
    await promisify(execFile)(host,[folder],{timeout:25000});
    let done;
    try {done=await event('done');} finally {
      await fs.writeFile(path.join(folder,'oauth-status.json'),JSON.stringify({approvalPageVisited:redeemed,tokenExchanged:provider.state.calls.includes('/oauth/token'),events:session.events.map(e=>e.event)},null,2));
    }
    assert.equal(done.status.ready,true);
    assert.ok(redeemed&&provider.state.calls.includes('/oauth/token'));
    assert.ok(!session.events.some(e=>e.event==='input'));
    await fs.writeFile(path.join(folder,'oauth.json'),JSON.stringify({externalBrowser:true,loopbackCallback:true,nativeOMP:true,tokenExchange:'fixture',pasteRequired:false,liveInference:false},null,2));
  } finally {
    auth?.shutdown();portal?.close();provider.server.close();
    await fs.rm(path.join(folder,'browser-profile'),{recursive:true,force:true});
    await fs.rm(path.join(folder,'input.json'),{force:true});await fs.rm(home,{force:true,recursive:true});
  }
}
main().catch(e=>{console.error(e.message);process.exitCode=1;});
