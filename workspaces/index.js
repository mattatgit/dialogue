'use strict';
const screen=document.getElementById('screen');
const notice=document.getElementById('notice');
const inApp=location.protocol==='file:' && document.documentElement.hasAttribute('data-workspace-entry');
const incoming=location.pathname;
const fragment=location.hash.slice(1);
const query=new URLSearchParams(location.search);
const appRequest=incoming==='/connect'?{challenge:query.get('challenge'),state:query.get('state')}:null;
const portText=appRequest && query.get('port');
if (appRequest && portText !== null) appRequest.port=/^[1-9]\d{3,4}$/.test(portText) ? Number(portText) : 0;
function returnToMac(params) {
  const {port}=appRequest;
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw Error('Reopen sign-in from the Dialogue app.');
  location.replace('http://127.0.0.1:'+port+'/dialogue/callback?'+new URLSearchParams(params));
}
let admission=incoming==='/admit'?fragment:'';
const handoff=appRequest && fragment.startsWith('flow=')?new URLSearchParams(fragment):null;
let invited=(incoming==='/invite'||appRequest) && !handoff?fragment:'';
let recovery=incoming==='/recover'?fragment:'';
let account=null;
let pending=null;
let preparedLocal=inApp && /^join=[\w-]{43}$/.test(fragment)?fragment.slice(5):'';
let browserOnly=false;
const draft={workspace:'',name:'',invite:invited};
let screenEpoch=0;
const interruptedHandoff=appRequest && !fragment && history.state?.passkeyHandoff===true;
if(!inApp)history.replaceState({passkeyHandoff:Boolean(handoff || interruptedHandoff)},'',location.pathname+(appRequest?location.search:''));
// Opening another invitation in the same tab may navigate only its fragment.
window.addEventListener('hashchange',()=>{if(location.hash)location.reload();});

function el(tag, text, css) {
  const node=document.createElement(tag);
  if(text)node.textContent=text;
  if(css)node.className=css;
  return node;
}
async function api(route,body) {
  const options=body===undefined?{}:{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)};
  const response=await fetch('/api/'+route,options);
  const result=await response.json();
  if(!response.ok) throw Object.assign(Error(result.error),{status:response.status});
  return result;
}
function action(text,run,css='secondary') {
  const button=el('button',text,css);button.type='button';
  button.addEventListener('click',async()=>{
    button.disabled=true;notice.textContent='';
    try {await run();}catch(error){
      notice.textContent=error.name==='NotAllowedError'?'The passkey request was cancelled. Try again when you’re ready.':error.message;
      if(error.status===428 && error.message.startsWith('Sign in again')) notice.append(action('Use a passkey',()=>reauthenticate(run)));
    }
    finally{if(button.isConnected)button.disabled=false;}
  });
  return button;
}
function picture(name,css,alt='') {
  const img=el('img',null,css);img.src='assets/'+name+'.svg';img.alt=alt;return img;
}
function titled(text) {
  if(screen.contains(notice))screen.after(notice);
  screenEpoch++;screen.className='';notice.textContent='';screen.replaceChildren();
  const heading=el('h1',text);heading.id='title';screen.append(heading);
}
function footer(...buttons) {
  const foot=el('footer');foot.append(...buttons);screen.append(foot);return foot;
}
function field(parent,text,value='',type='text') {
  const label=el('label',text);const input=el('input');
  input.type=type;input.value=value;input.autocomplete='off';
  label.append(input);parent.append(label);return input;
}
function choice(parent,title,description,icon,run) {
  const row=run?action('',run,'choice'):el('div',null,'info');
  const art=el('span',null,'icon');art.append(picture(icon));
  const copy=el('span',null,'copy');copy.append(el('strong',title),el('small',description));
  row.append(art,copy);
  if(run)row.append(picture('TriggerArrow','arrow'));
  parent.append(row);
}
function rawLink(value,route) {
  let url;
  try { url=new URL(value); } catch { throw Error('Paste the full invitation link or the invite code.'); }
  if(url.username || url.password || url.search || url.origin!==(inApp?'https://workspace-test.idealogue.studio':location.origin) || url.pathname!=='/'+route || !/^#[\w-]{43}$/.test(url.hash)) throw Error('Open a valid Dialogue '+route+' link.');
  return url.hash.slice(1);
}
function welcome() {
  pending=null;preparedLocal='';
  if(screen.contains(notice))screen.after(notice);
  screenEpoch++;screen.replaceChildren();notice.textContent='';screen.className='entry';
  const head=el('header',null,'welcome'),title=el('h1','Welcome to Dialogue');title.id='title';
  head.append(picture('DialogueLogo'),title,el('p','How would you like to get started?'));screen.append(head);
  choice(screen,'Create a workspace','Design solo or with your team','Team',()=>details('team'));
  choice(screen,'Join a workspace','Use an invite you received','Invite',()=>details('invite'));
  const foot=footer(el('span','Already using Dialogue?'),action('Sign in',()=>loginView()));
  foot.className='welcome-actions';
}
function inviteToken(value) {
  const text=value.trim();
  return /^[\w-]{43}$/.test(text)?text:rawLink(text,'invite');
}
async function credential(route,input,register) {
  if(!window.PublicKeyCredential)throw Error('Open this page in a browser that supports passkeys.');
  const {options,challengeId}=await api('auth/'+route+'/start',input);
  const publicKey=register?PublicKeyCredential.parseCreationOptionsFromJSON(options):PublicKeyCredential.parseRequestOptionsFromJSON(options);
  const result=await navigator.credentials[register?'create':'get']({publicKey});
  try {
    return await api('auth/'+route+'/finish',{challengeId,credential:result.toJSON()});
  } catch(error) {
    if(route==='login' && error.status===400)throw Error('Choose the original Dialogue passkey in your password manager and try again. If you have lost it, use Recover a passkey in the Workspace menu.');
    throw error;
  }
}
async function reauthenticate(resume) {
  const current=account;
  const renewed=await credential('login',{reauthenticate:true},false);
  if(current && renewed.id!==current.id)throw Error('Choose the passkey for your original account to continue.');
  account=current?.workspace ? await api('workspace/select',{workspace:current.workspace.id}) : renewed;
  await resume();
}
function previewInvite(token) {
  return inApp ? window.dialogueWorkspaceAction('previewInvite',{token}) : api('invite/preview',{token});
}
function openPasskey(operation) {
  return window.dialogueWorkspaceAction('authenticate',{operation,kind:pending||'',name:draft.name.trim(),
    workspace:draft.workspace.trim(),prepared:pending==='invite'?preparedLocal:'',invite:pending==='invite'?invited:''});
}
async function openJoinInApp(token,name,form){
  const {id}=await api('invite/prepare',{token,name});
  const href='dialogue-workspace-pilot://join/'+(form?'form':'continue')+'/'+id;
  titled('Opening Dialogue');
  screen.append(el('p','If the app didn’t open, try again or continue in this browser.'));
  const open=el('a','Open in Dialogue','action primary');open.href=href;
  footer(action('Continue in this browser',()=>{browserOnly=true;details('invite');}),open);
  location.assign(href);
}
function details(kind) {
  const join=kind==='invite';pending=kind;
  titled(join?'Join a workspace':'Create a workspace');
  const epoch=screenEpoch,body=el('div',null,'form');screen.append(body);
  const workspace=join?null:field(body,'Workspace name',draft.workspace);
  if(workspace)workspace.placeholder='Give your workspace a name';
  const name=field(body,'Your name',draft.name||account?.name||'');
  name.placeholder='What should we call you?';name.maxLength=80;
  if(workspace)workspace.maxLength=80;
  const invite=join && !preparedLocal?field(body,'Your invite code',draft.invite):null;
  if(join && preparedLocal)body.append(el('p','Using the invitation you opened in your browser.'));
  if(invite)invite.placeholder='Paste your invite code here';
  let validToken='',sequence=0;
  const next=action(join?'Join workspace':'Continue',async()=>{
    if(join && !preparedLocal){
      await previewInvite(validToken);
      invited=validToken;
      if(incoming==='/invite' && !browserOnly)return openJoinInApp(invited,name.value.trim(),false);
      if(account){await applyIntent();return;}
    }else if(!join && !inApp){await api('admission/check',{});}
    passkeyView();
  },'primary');
  function update(){
    draft.name=name.value;
    if(workspace)draft.workspace=workspace.value;
    next.disabled=!name.value.trim() || (join?!preparedLocal && !validToken:!draft.workspace.trim());
    if(openApp)openApp.disabled=!validToken;
  }
  async function validateInvite(){
    const n=++sequence;
    validToken='';draft.invite=invite.value;update();
    document.querySelector('#title').textContent='Join a workspace';notice.textContent='';
    if(!draft.invite.trim())return;
    try {
      const raw=inviteToken(draft.invite);
      const result=await previewInvite(raw);
      if(epoch!==screenEpoch || n!==sequence)return;
      validToken=raw;document.querySelector('#title').textContent='Join '+result.workspaceName;
    }catch(error){if(epoch===screenEpoch && n===sequence)notice.textContent=error.message;}
    if(epoch===screenEpoch && n===sequence)update();
  }
  name.oninput=update;if(workspace)workspace.oninput=update;
  if(invite)invite.oninput=validateInvite;
  const openApp=join && incoming==='/invite' && !browserOnly?action('Open in Dialogue',()=>openJoinInApp(validToken,name.value.trim(),true)):null;
  if(openApp)body.append(openApp);
  const navigation=footer(action('Back',welcome),next);
  if(join){navigation.classList.add('join-footer');navigation.prepend(notice);}
  update();if(invite)validateInvite();
}
async function applyIntent(){
  try {
    if(pending==='invite') account=await api('invite/join',{token:invited,expectedUser:handoff?.get('expected') || account?.id});
    if(pending==='team') account=await api('workspace/create',{workspace:draft.workspace});
  }catch(error){
    if([400,403,404,410].includes(error.status) && pending)details(pending);
    throw error;
  }
  await completedAccount();
}
function passkeyView() {
  titled('Create a passkey');
  const body=el('div',null,'passkey-body');screen.append(body);
  choice(body,'Create a passkey to secure your account','Save it securely in your password manager','Passkey');
  const saved=action('Use a saved passkey',()=>loginView(true),'secondary saved');
  footer(saved,action('Back',()=>details(pending)),action('Create a passkey',async()=>{
    if(inApp)return openPasskey('register');
    try{account=await credential('register',{kind:pending,token:pending==='invite'?invited:undefined,name:draft.name,workspace:draft.workspace},true);}
    catch(error){if([404,410].includes(error.status))details(pending);throw error;}
    await completedAccount();
  },'primary'));
}
function loginView(forIntent=false) {
  titled('Sign in to Dialogue');
  const body=el('div',null,'passkey-body');screen.append(body);
  choice(body,account?.name || 'Your saved passkey','Dialogue passkey • Choose in your password manager','Passkey');
  footer(action('Cancel',forIntent?passkeyView:welcome),action('Use this passkey',async()=>{
    if(inApp)return openPasskey('login');
    account=await credential('login',{},false);
    if(forIntent)await applyIntent();else await completedAccount();
  },'primary'));
}
async function completedAccount(){
  invited='';pending=null;
  if(account.needsRecoveryCode)return recoveryStep();
  return finishConnection();
}
async function recoveryStep() {
  titled('Save your recovery code');
  let code;
  try { ({code}=await api('setup/recovery-code',{})); }
  catch(error) {
    footer(action('Try again',error.status===428 ? ()=>reauthenticate(recoveryStep) : recoveryStep,'primary'));
    notice.textContent=error.message;return;
  }
  const body=el('div',null,'recovery-body');
  body.append(el('p','Keep this with your Dialogue passkey in your password manager. It is a backup in case of passkey issues.'));
  const row=el('div',null,'linkrow'),value=el('code',code);
  const copy=action('Copy',async()=>{await navigator.clipboard.writeText(code);copy.textContent='Copied';},'copy-button');
  row.append(value,copy);body.append(row);screen.append(body);
  footer(action('I’ve saved my code',async()=>{
    try { account=await api('setup/confirm',{code}); }
    catch(error) {
      if(error.status===409){await recoveryStep();notice.textContent='Save the replacement code shown here to finish setup.';return;}
      throw error;
    }
    if(invited)return details('invite');
    await finishConnection();
  },'primary'));
}
async function finishConnection() {
  const active=account.workspace;
  if(incoming==='/settings')return manage();
  if(!active)throw Error('This account has no active workspace. Open a current invitation to join one.');
  if(appRequest){
    titled('Return to Dialogue');
    screen.append(el('p','Open '+active.name+' in Dialogue on this Mac.'));
    const connect=async()=>{
      const {code,state}=await api('app/code',{...appRequest,expectedUser:account.id,expectedWorkspace:active.id});
      if(appRequest.port!==undefined){returnToMac({code,state});return;}
      const link=el('a','Return to Dialogue','action');link.href='/connected#'+new URLSearchParams({code,state});screen.append(link);
    };
    footer(action('Return to Dialogue',connect,'primary'));
    await connect();
  }else if(incoming==='/invite' && browserOnly){
    titled('You’ve joined '+active.name);
    screen.append(el('p','Open Dialogue and choose Sign in with the passkey for '+account.name+'.'));
  }else{
    titled('Workspace ready');screen.append(el('p',active.name+' is ready to open in Dialogue.'));
    const open=el('a','Open Dialogue','action primary');open.href='dialogue-workspace-pilot://open';
    footer(open);
  }
}
function resumeConnection(){
  titled('Open '+account.workspace.name);
  screen.append(el('p','Continue as '+account.name+' on this Mac.'));
  footer(action('Cancel',()=>{if(appRequest?.port)returnToMac({state:appRequest.state,error:'cancelled'});else welcome();}),
    action('Open Projects',finishConnection,'primary'));
}
function recoverView(){
  titled('Recover your Dialogue account');
  const body=el('div',null,'form');screen.append(body);
  const code=recovery?null:field(body,'Your recovery code','','password');
  footer(action('Back',welcome),action('Create a replacement passkey',async()=>{
    account=await credential('register',{kind:recovery?'recover':'personal-recover',token:recovery||code.value},true);
    recovery='';await completedAccount();
  },'primary'));
}
function linkView(title,url,onCancel) {
  titled(title);
  const row=el('div',null,'linkrow'),input=el('input');input.readOnly=true;input.value=url;input.setAttribute('aria-label',title+' link');
  row.append(input,action('Copy',async()=>{await navigator.clipboard.writeText(url);notice.textContent='Copied.';}));screen.append(row);
  footer(...(onCancel?[action('Cancel',async()=>{await onCancel();await manage();})]:[]),action('Done',manage,'primary'));
}
async function manage() {
  account=await api('account');titled(account.name);
  const body=el('div',null,'management');screen.append(body);
  if (incoming==='/invite' || incoming==='/admit' || incoming==='/recover')
    body.append(el('p','Open Dialogue Workspace Pilot on this Mac and choose Connect this Mac to use this account.'));
  const pictureInput=field(body,'Change profile photo','','file');pictureInput.accept='image/png,image/jpeg,image/webp';
  if(account.avatar_hash){const photo=el('img',null,'avatar');photo.src='/api/avatar/'+encodeURIComponent(account.id)+'?v='+account.avatar_hash;photo.alt='Your photo';body.prepend(photo);}
  pictureInput.onchange=async()=>{
    const file=pictureInput.files[0];if(!file)return;
    try{
      if(file.size>8*1024*1024)throw Error('Choose an image smaller than 8 MB.');
      const bitmap=await createImageBitmap(file);const canvas=document.createElement('canvas');canvas.width=canvas.height=128;
      const side=Math.min(bitmap.width,bitmap.height);
      canvas.getContext('2d').drawImage(bitmap,(bitmap.width-side)/2,(bitmap.height-side)/2,side,side,0,0,128,128);bitmap.close();
      await api('avatar',{png:canvas.toDataURL('image/png').split(',')[1]});await manage();
    }catch(error){notice.textContent=error.message;}
  };
  const displayName=field(body,'Display name',account.name);
  body.append(action('Save name',async()=>{await api('profile',{name:displayName.value});await manage();}));
  if(!account.hasTestedSpare){
    body.append(el('p','You can add an optional hardware passkey for account recovery.'),
      action('Add recovery passkey',async()=>{await credential('register',{kind:'spare'},true);notice.textContent='Now test the key you just added.';}),
      action('Test recovery passkey',async()=>{await credential('login',{testSpare:true},false);await manage();}));
  }
  for(const space of account.workspaces){
    body.append(el('h2',space.name));
    if(account.workspaces.length>1) {
      body.append(action('Open '+space.name,async()=>{
        account=await api('workspace/select',{workspace:space.id});
        if(appRequest)await finishConnection();else location.assign('dialogue-workspace-pilot://open');
      }));
    }
    const members=await api('workspace/members',{workspace:space.id});
    for(const member of members){
      const row=el('div',null,'member');row.append(el('strong',member.name),el('small',member.role==='owner'?'Owner':'Member'));
      if(member.id!==account.id){
        row.append(action(member.id===account.recovery_admin?'Remove recovery administrator':'Choose as recovery administrator',async()=>{
          if(confirm('Change who can help you recover this account?')){await api('recovery/designate',{id:member.id===account.recovery_admin?null:member.id});await manage();}
        }));
        if(space.role==='owner' && member.role!=='owner')row.append(action('Remove member',async()=>{
          if(confirm('Remove '+member.name+' from this workspace?')){await api('workspace/remove',{workspace:space.id,user:member.id});await manage();}
        }));
      }
      body.append(row);
    }
    if(space.role==='owner'){
      body.append(action('Invite to workspace',async()=>{
        const grant=await api('workspace/invite',{workspace:space.id});
        linkView('Invite to workspace',location.origin+'/invite#'+grant.token,()=>api('workspace/revoke',{workspace:space.id,id:grant.id}));
      },'primary'));
      const invites=await api('workspace/invitations',{workspace:space.id});
      for(const invite of invites)body.append(action('Revoke invitation expiring '+new Date(invite.expires).toLocaleString(),async()=>{await api('workspace/revoke',{workspace:space.id,id:invite.id});await manage();}));
    }
  }
  const recoveryTargets=await api('recovery/eligible',{});
  for(const target of recoveryTargets)body.append(action('Help '+target.name+' recover access',async()=>{
    if(!confirm('Have you independently verified this person’s identity?'))return;
    const grant=await api('recovery/authorise',{user:target.id});linkView('Passkey recovery',location.origin+'/recover#'+grant.token);
  }));
  body.append(action('Replace a lost sign-in passkey',async()=>{
    const grant=await api('recovery/authorise',{user:account.id});recovery=grant.token;recoverView();
  }));
  for(const device of await api('devices'))body.append(action('Sign out '+(device.kind==='mac'?'Dialogue for Mac':'browser')+' session from '+new Date(device.authenticated).toLocaleString(),async()=>{
    await api('device/revoke',{device:device.device});await start();
  }));
  footer(action('Sign out',async()=>{await api('logout',{});account=null;welcome();}));
}
// Reuse the hosted ceremony and the original app-bound return. Handoff details
// travel in the fragment and are removed from browser history on arrival.
async function browserPasskey(){
  const operation=handoff.get('flow'), prepared=handoff.get('prepared'), expected=handoff.get('expected');
  let kind=handoff.get('kind') || '', staged;
  if(prepared){
    try {staged=await api('invite/resume',{id:prepared});}
    catch(error){
      if(![409,410].includes(error.status))throw error;
      draft.invite='';details('invite');notice.textContent=error.message;return;
    }
    kind='invite';invited=staged.token;draft.invite=invited;
    if(operation==='join'){
      pending='invite';draft.name=staged.name;
      if(expected && account?.id!==expected){loginView(true);return;}
      if(!account && draft.name){passkeyView();return;}
      details('invite');return;
    }
  }
  if(!['register','login'].includes(operation) || !['team','invite',''].includes(kind) || (operation==='register' && !kind))
    throw Error('Restart this sign-in from Dialogue.');
  pending=kind;draft.name=handoff.get('name')||'';draft.workspace=handoff.get('workspace')||'';
  invited=kind==='invite'?(staged?.token || inviteToken(handoff.get('invite')||'')):'';
  const target=kind==='invite'?(await previewInvite(invited)).workspaceName:draft.workspace;
  const register=operation==='register', label=register?'Create a passkey':'Use this passkey';
  titled(register?'Create a passkey':'Sign in to Dialogue');
  const body=el('div',null,'passkey-body');screen.append(body);
  choice(body,kind=== 'invite'?'Join '+target:kind==='team'?'Create '+target: 'Your saved passkey',
    register?'Save it securely in your password manager':'Dialogue passkey • Choose in your password manager','Passkey');
  footer(action('Cancel',()=>{if(appRequest.port)returnToMac({state:appRequest.state,error:'cancelled'});else welcome();}),
    action(label,async()=>{
      if(register){
        if(kind==='team')await api('admission/check',{});
        account=await credential('register',{kind,name:draft.name,workspace:draft.workspace,token:invited||undefined},true);
      }else{
        account=await credential('login',{},false);
        const selected=handoff.get('selected');
        if(selected)account=await api('workspace/select',{workspace:selected});
        if(kind)return applyIntent();
      }
      await completedAccount();
    },'primary'));
}
async function start() {
  if(inApp){
    const dialog=document.querySelector('dialog');
    if(!dialog.open){dialog.oncancel=e=>e.preventDefault();dialog.showModal();}
    if(preparedLocal)details('invite');else welcome();return;
  }
  try {account=await api('account');} catch(error){if(error.status!==401)throw error;account=null;}
  if(incoming==='/connected'){titled('Return to Dialogue');screen.append(el('p','Reopen sign-in on the Mac where you started.'));return;}
  if(incoming==='/recover')return recoverView();
  if(admission){await api('admission/prepare',{token:admission});admission='';return details('team');}
  if(handoff)return browserPasskey();
  if(interruptedHandoff){
    titled('Return to Dialogue');screen.append(el('p','Start the passkey step again in the app.'));
    if(appRequest.port)footer(action('Back to Dialogue',()=>returnToMac({state:appRequest.state,error:'cancelled'}),'primary'));
    return;
  }
  if(account?.needsRecoveryCode)return recoveryStep();
  if(invited)return details('invite');
  if(incoming==='/settings')return account?manage():loginView();
  if(account && appRequest && account.workspace)return resumeConnection();
  if(account && !appRequest)return finishConnection();
  welcome();
}
start().catch(error=>{titled('Dialogue workspace');notice.textContent=error.message;footer(action('Try again',start),action('Back',welcome));});
