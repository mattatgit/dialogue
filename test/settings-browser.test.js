const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path');
const {setup,request,PNG}=require('./helpers/settings-fixture.js');const{Workers,workerConfig}=require('../server/workers.js');const{previewBrowser,until}=require('../server/browser-driver.js');
test('Settings matches its Figma geometry and supports autosave, avatars, one LLM connection, passkeys and member controls', {timeout:60000},async t=>{
 let browser,runtime;t.after(async()=>{await browser?.close().catch(()=>{});await runtime?.shutdown();});
 const f=await setup(t,{workingCopy:true});runtime=new Workers({dataRoot:f.data,appRoot:path.resolve(__dirname,'..'),config:workerConfig({...process.env,DIALOGUE_MODE:'test',DIALOGUE_WORKER_MODE:'direct'})});browser=await previewBrowser(runtime,await runtime.directory('browser'));
 await browser.call('Network.setCookie',{name:'dialogue-session',value:f.account.headers.Cookie.split('=')[1],url:f.origin,httpOnly:true,sameSite:'Lax'});
 await browser.call('Emulation.setDeviceMetricsOverride',{width:1440,height:1312,deviceScaleFactor:1,mobile:false});
 // Hold provider discovery until the initial loading cards and member rows are visible.
 // Counting those cards alone must not count as a connected, rendered Settings view.
 const providerGate=await browser.call('Page.addScriptToEvaluateOnNewDocument',{source:`(()=>{const originalFetch=window.fetch;let release;const gate=new Promise(resolve=>release=resolve);window.releaseSettingsProviders=release;window.fetch=async(...args)=>{const response=await originalFetch(...args);if(new URL(args[0],location.href).pathname==='/api/agent/providers')await gate;return response;};})()`});
 await browser.navigate(f.origin+'/settings.html');const wait=e=>until(()=>browser.evaluate(e),15000),click=s=>browser.evaluate(`document.querySelector(${JSON.stringify(s)}).click()`),fill=(s,v)=>browser.evaluate(`(()=>{const e=document.querySelector(${JSON.stringify(s)});e.value=${JSON.stringify(v)};e.dispatchEvent(new Event('input',{bubbles:true}));})()`);
 await wait(`document.readyState==='complete' && document.querySelectorAll('.settings-provider').length===5 && document.querySelectorAll('.settings-member').length===2`);
 assert.equal(await browser.evaluate(`document.querySelector('.settings-connected-dot')`),null,'loading cards do not claim a connection');
 assert.equal(await browser.evaluate(`[...document.querySelectorAll('.settings-provider .connect-action')].every(button=>button.disabled)`),true,'loading services cannot start a connection');
 await browser.evaluate('window.releaseSettingsProviders()');await browser.call('Page.removeScriptToEvaluateOnNewDocument',{identifier:providerGate.identifier});
 await wait(`document.querySelector('[data-provider="openai-codex"].is-connected .settings-model')?.value==='openai-codex/gpt-6.1-sol' && [...document.images].every(image=>image.complete && image.naturalWidth>0)`);await browser.evaluate('document.fonts.ready');
 assert.deepEqual(await browser.evaluate(`['#account','#members','#llm-connection','#grid'].map(s=>{const r=document.querySelector(s).getBoundingClientRect();return [r.x,r.y,r.width,r.height]})`),[[288,128,504,264],[288,432,504,152],[288,624,504,344],[288,1008,504,216]]);
 for(const [selector,width,height] of [['.settings-avatar',128,128],['.settings-provider-icon',32,32],['.settings-connected-dot',8,8],['.settings-model-control>img',24,24],['.profile-chevron',24,24],['.brand .icon',32,32]]){
  assert.deepEqual(await browser.evaluate(`(()=>{const e=document.querySelector(${JSON.stringify(selector)});if(!e)return null;const r=e.getBoundingClientRect();return [r.width,r.height]})()`),[width,height],`Rendered asset slot: ${selector}`);
 }
 for(const file of ['avatar-default.png','chatgpt.svg','claude.svg','openrouter.svg','copilot.svg','gemini.svg','connected-dot.svg','model-chevron.svg','profile-chevron.svg','logo.svg','projects.svg','settings.svg','design-systems.svg'])assert.ok((await fs.stat(path.join(__dirname,'../assets/settings-v2',file))).size>0);
 assert.equal(await browser.evaluate(`document.querySelector('#account-email').readOnly`),true);
 assert.equal(await browser.evaluate(`document.querySelectorAll('.settings-provider.is-connected').length`),1,'other signed-in credentials do not create more connected rows');
 const hover=async selector=>{const r=await browser.evaluate(`(()=>{const r=document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();return{x:r.x+r.width/2,y:r.y+r.height/2}})()`);await browser.call('Input.dispatchMouseEvent',{type:'mouseMoved',...r});};
 await browser.call('Input.dispatchMouseEvent',{type:'mouseMoved',x:0,y:0});await browser.evaluate('document.activeElement?.blur()');
 const inputMode=await browser.evaluate(`({hover:matchMedia('(hover:hover)').matches,noHover:matchMedia('(hover:none)').matches,touch:navigator.maxTouchPoints})`);t.diagnostic('Settings native input mode: '+JSON.stringify(inputMode));
 assert.equal(inputMode.noHover,!inputMode.hover,'browser reports one primary hover capability');
 const connectState=()=>browser.evaluate(`(()=>{const style=getComputedStyle(document.querySelector('[data-provider=anthropic] .connect-action'));return [style.opacity,style.pointerEvents]})()`),idleConnect=inputMode.hover?['0','none']:['1','auto'];
 assert.deepEqual(await connectState(),idleConnect,'idle Connect follows the actual input capability, not viewport width');
 await browser.call('Emulation.setTouchEmulationEnabled',{enabled:true,maxTouchPoints:1});assert.equal(await browser.evaluate(`matchMedia('(hover:none)').matches`),true,'touch emulation really reports no hover');assert.deepEqual(await connectState(),['1','auto'],'touch users can reach Connect without hover');
 await browser.call('Emulation.setTouchEmulationEnabled',{enabled:false});assert.deepEqual(await connectState(),idleConnect,'restoring native input restores its visibility policy');
 await browser.evaluate(`document.querySelector('[data-provider=anthropic] .connect-action').focus()`);assert.deepEqual(await connectState(),['1','auto'],'keyboard focus reveals Connect');await browser.evaluate('document.activeElement.blur()');assert.deepEqual(await connectState(),idleConnect);
 await hover('[data-provider=anthropic]');assert.deepEqual(await connectState(),['1','auto'],'mouse hover reveals Connect');await hover('[data-provider=anthropic] .connect-action');await wait(`getComputedStyle(document.querySelector('[data-provider=anthropic] .connect-action')).backgroundColor==='rgb(235, 235, 235)'`);
 await hover('.settings-model');await wait(`getComputedStyle(document.querySelector('.settings-model')).backgroundColor==='rgb(224, 242, 238)'`);
 await fill('#account-name','Matt revised');await browser.evaluate(`document.querySelector('#account-name').dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}))`);await wait(`document.querySelector('[data-account-profile] strong').textContent==='Matt revised'`);assert.equal((await request(f,'/api/auth/session')).json.user.name,'Matt revised');
 await fill('#account-name','Bad\u0001name');await browser.evaluate(`document.querySelector('#account-name').dispatchEvent(new Event('blur'))`);await wait(`document.querySelector('[data-profile-save]').textContent==='Not saved'`);assert.equal((await request(f,'/api/auth/session')).json.user.name,'Matt revised');await fill('#account-name','Matt revised');await browser.evaluate(`document.querySelector('#account-name').dispatchEvent(new Event('blur'))`);
 // Hold one upload in the disposable browser to exercise both appearances.
 await browser.evaluate(`(() => {
   const real = window.fetch;
   window.fetch = async (...args) => {
     if(String(args[0]).endsWith('/api/account/avatar') && args[1]?.method==='PUT') {
       await new Promise(resolve => window.releaseAvatarUpload = resolve);
       window.fetch = real;
     }
     return real(...args);
   };
 })()`);
 const photo=path.join(f.root,'photo.png');await fs.writeFile(photo,Buffer.from(PNG,'base64'));const dom=await browser.call('DOM.getDocument'),fileInput=await browser.call('DOM.querySelector',{nodeId:dom.root.nodeId,selector:'#avatar-file'});await browser.call('DOM.setFileInputFiles',{nodeId:fileInput.nodeId,files:[photo]});
 await wait(`!!window.releaseAvatarUpload && getComputedStyle(document.querySelector('[data-avatar-image]')).opacity==='0.6'`);
 await browser.evaluate('window.releaseAvatarUpload()');
 await wait(`getComputedStyle(document.querySelector('[data-avatar-image]')).opacity==='1' && document.querySelector('[data-avatar-image]').src.includes('/api/account/avatars/') && document.querySelector('[data-avatar-image]').complete && document.querySelector('.settings-member-avatar img')!==null`);assert.ok((await request(f,'/api/auth/session')).json.user.avatarUrl);assert.equal(await browser.evaluate(`document.querySelector('[data-account-profile] .avatar img')?.complete`),true);
 const savedPhoto=await browser.evaluate("document.querySelector('[data-avatar-image]').src");
 const invalid=path.join(f.root,'invalid.png');await fs.writeFile(invalid,'invalid image');
 await browser.call('DOM.setFileInputFiles',{nodeId:fileInput.nodeId,files:[invalid]});
 await wait(`document.querySelector('[data-profile-save]').textContent==='Not saved' && !document.querySelector('[data-avatar-upload]').hasAttribute('aria-busy')`);
 assert.equal(await browser.evaluate("getComputedStyle(document.querySelector('[data-avatar-image]')).opacity"),'1');
 assert.equal(await browser.evaluate("document.querySelector('[data-avatar-image]').src"),savedPhoto);
 await fill('[name=gridSize]','12');await browser.evaluate(`document.querySelector('[name=gridSize]').dispatchEvent(new Event('change',{bubbles:true}))`);assert.equal(await browser.evaluate(`JSON.parse(localStorage.getItem('dialogue.review.grid.v1')).size`),12);
 await fill('[name=gridOpacity]','73');await browser.evaluate(`document.querySelector('[name=gridOpacity]').dispatchEvent(new Event('change',{bubbles:true}))`);assert.equal(await browser.evaluate(`JSON.parse(localStorage.getItem('dialogue.review.grid.v1')).opacity`),73);
 await browser.evaluate(`(()=>{const e=document.querySelector('.settings-model');e.value='openai-codex/gpt-6.1-mini';e.dispatchEvent(new Event('change'));})()`);await wait(`document.querySelector('.settings-model')?.value==='openai-codex/gpt-6.1-mini' && document.querySelector('[data-connection-status]').textContent===''`);
 await click('.disconnect-action');await wait(`document.querySelectorAll('.settings-provider.is-connected').length===0`);assert.equal((await request(f,'/api/agent/check',{method:'POST',body:{}})).json.status.ready,false);
 await click('[data-provider=anthropic] .connect-action');await wait(`document.querySelector('[data-provider=anthropic]').classList.contains('is-connected') && document.querySelector('.setup-modal-layer').hidden`);assert.equal(await browser.evaluate(`document.querySelectorAll('.settings-provider.is-connected').length`),1);
 await browser.call('WebAuthn.enable');await browser.call('WebAuthn.addVirtualAuthenticator',{options:{protocol:'ctap2',transport:'internal',hasResidentKey:true,hasUserVerification:true,isUserVerified:true,automaticPresenceSimulation:true}});await browser.call('Page.bringToFront');await browser.call('Runtime.evaluate',{expression:"document.querySelector('[data-add-passkey]').click()",userGesture:true,awaitPromise:true});try{await wait(`document.querySelector('[data-passkey-count]').textContent==='1 passkey registered'`);}catch(e){throw Error('Passkey UI: '+await browser.evaluate(`document.querySelector('[data-account-status]').textContent`)+'; '+e.message);}
 assert.equal((await request(f,'/api/account/passkeys')).json.passkeys.length,1);
 await click('.section-manager>summary');await fill('[data-member-tools] input','new@example.test');await browser.evaluate(`document.querySelector('[data-member-tools] form').requestSubmit()`);await wait(`document.querySelector('[data-settings-members]').textContent.includes('new@example.test')`);
 await browser.navigate(f.origin+'/settings.html');await wait(`document.querySelector('#account-name')?.value==='Matt revised' && document.querySelector('[data-avatar-image]')?.src.includes('/api/account/avatars/') && document.querySelector('[data-passkey-count]').textContent==='1 passkey registered' && document.querySelector('[data-provider="anthropic"].is-connected .settings-model')?.value==='anthropic/claude-test'`);assert.equal(await browser.evaluate(`document.querySelector('[name=gridOpacity]').value`),'73');
 await browser.call('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:1,mobile:true});assert.equal(await browser.evaluate('document.documentElement.scrollWidth<=innerWidth'),true);
 await browser.screenshot(path.join(f.root,'settings-mobile.png'));
 await browser.evaluate('window.confirm=()=>true');await click('[data-key-manager]>summary');await click('[data-passkey-list] button');await wait(`document.querySelector('[data-passkey-count]').textContent==='No passkeys registered'`);
 await click('#members .section-manager>summary');await wait(`document.querySelector('[data-working-copies]').textContent.includes('fixture/main')`);await click('[data-working-copies] button');await wait(`document.querySelector('[data-working-copies]').textContent.includes('No working copies')`);
 await browser.evaluate(`[...document.querySelectorAll('[data-member-tools] .settings-management-row')].find(r=>r.textContent.includes('New')).querySelector('button').click()`);await wait(`!document.querySelector('[data-settings-members]').textContent.includes('new@example.test')`);
 await click('[data-profile-button]');assert.equal(await browser.evaluate(`document.querySelector('[data-profile-menu]').hidden`),false);await click('[data-sign-out]');await wait(`location.pathname==='/'`);assert.equal((await request(f,'/api/catalog/projects')).status,401);

 const errors=browser.events.filter(e=>e.event==='Runtime.exceptionThrown'&&!e.text.startsWith('InvalidStateError: Transition was aborted'));assert.deepEqual(errors,[]);
});
