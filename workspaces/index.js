'use strict';
const screen=document.getElementById('screen');
const notice=document.getElementById('notice');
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
let invited=(incoming==='/invite'||incoming==='/connect')?fragment:'';
let recovery=incoming==='/recover'?fragment:'';
let account=null;
history.replaceState(null,'',location.pathname);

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
      if(error.status===401 || (error.status===428 && error.message.startsWith('Sign in again'))) notice.append(action('Sign in with a passkey',signIn));
    }
    finally{button.disabled=false;}
  });
  return button;
}
function picture(name,css,alt='') {
  const img=el('img',null,css);img.src='/assets/'+name+'.svg';img.alt=alt;return img;
}
function titled(text) {
  notice.textContent='';screen.replaceChildren();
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
  const url=new URL(value);
  if(url.origin!==location.origin || url.pathname!=='/'+route || !/^#[\w-]{43}$/.test(url.hash)) throw Error('Open a valid Dialogue '+route+' link.');
  return url.hash.slice(1);
}
function welcome() {
  screen.replaceChildren();notice.textContent='';
  const group=el('header',null,'welcome'),title=el('h1','Welcome to Dialogue');title.id='title';
  group.append(picture('DialogueLogo'),title,el('p','How would you like to get started?'));screen.append(group);
  choice(screen,'Create a workspace','Design alongside your team','Team',()=>enrol('team'));
  choice(screen,'Use Dialogue solo','Your own personal workspace','Solo',()=>enrol('solo'));
  choice(screen,'Join a workspace','Accept an invite from your team','Invite',async()=>{
    titled('Join a workspace');
    const input=field(screen,'Invitation link');
    footer(action('Back',welcome),action('Continue',async()=>{invited=rawLink(input.value,'invite');await enrol('invite');},'primary'));
  });
  footer(action('Already using Dialogue? Sign in',()=>signIn())).className='welcome-actions';
}
async function credential(route,input,register) {
  if(!window.PublicKeyCredential)throw Error('Open this page in a browser that supports passkeys.');
  const {options,challengeId}=await api('auth/'+route+'/start',input);
  const publicKey=register?PublicKeyCredential.parseCreationOptionsFromJSON(options):PublicKeyCredential.parseRequestOptionsFromJSON(options);
  const result=await navigator.credentials[register?'create':'get']({publicKey});
  return api('auth/'+route+'/finish',{challengeId,credential:result.toJSON()});
}
async function signIn() {
  account=await credential('login',{},false);
  await afterSignIn();
}
async function afterSignIn() {
  if(invited){await enrol('invite');return;}
  if(appRequest){
    titled('Connect this Mac');screen.append(el('p','Continue as '+account.name+' in the Dialogue app on this Mac.'));
    footer(action('Cancel',()=>{
      if (appRequest.port!==undefined) returnToMac({state:appRequest.state,error:'cancelled'});
      else welcome();
    }),action('Connect',async()=>{
      const {code,state}=await api('app/code',appRequest);
      if (appRequest.port!==undefined) { returnToMac({code,state}); return; }
      const link=el('a','Return to Dialogue','action');
      link.href='/connected#'+new URLSearchParams({code,state});
      screen.replaceChildren(link);notice.textContent='The return link is valid for one minute.';
    },'primary'));return;
  }
  await manage();
}
async function enrol(kind) {
  const invite=kind==='invite'?await api('invite/preview',{token:invited}):null;
  titled(invite?'Join '+invite.workspaceName:kind==='team'?'Create a team workspace':kind==='recover'?'Recover your Dialogue account':'Create a workspace');
  const body=el('div',null,'form');screen.append(body);
  if(invite && account){
    body.append(el('p','Join as '+account.name+'?'));
    footer(action('Back',welcome),action('Join workspace',async()=>{account=await api('invite/join',{token:invited});invited='';await afterSignIn();},'primary'));return;
  }
  const workspace=kind==='team'?field(body,'Workspace name'):null;
  const name=kind!=='recover'?field(body,'Your name'):null;
  const permit=!admission && ['solo','team'].includes(kind)?field(body,'Pilot admission link'):null;
  choice(body,kind==='recover'?'Register a replacement passkey':'Sign in with a passkey','Securely access projects across devices, no password','Passkey');
  const proceed=async()=>{
    if(permit)admission=rawLink(permit.value,'admit');
    account=await credential('register',{kind,token:invite?invited:kind==='recover'?recovery:admission,name:name?.value,workspace:workspace?.value},true);
    admission='';invited='';recovery='';await afterSignIn();
  };
  if(invite)body.append(action('Already using Dialogue? Sign in',signIn));
  footer(action('Back',welcome),action(invite?'Join workspace':kind==='recover'?'Recover account':'Create workspace',proceed,'primary'));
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
    body.append(el('p','Keep a separate hardware passkey somewhere safe. A workspace owner needs a tested recovery key before inviting anyone.'),
      action('Add recovery passkey',async()=>{await credential('register',{kind:'spare'},true);notice.textContent='Now test the key you just added.';}),
      action('Test recovery passkey',async()=>{await credential('login',{testSpare:true},false);await manage();}));
  }
  for(const space of account.workspaces){
    body.append(el('h2',space.name));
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
    if(space.role==='owner' && account.hasTestedSpare){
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
    const grant=await api('recovery/authorise',{user:account.id});recovery=grant.token;await enrol('recover');
  }));
  for(const device of await api('devices'))body.append(action('Sign out '+(device.kind==='mac'?'Dialogue for Mac':'browser')+' session from '+new Date(device.authenticated).toLocaleString(),async()=>{
    await api('device/revoke',{device:device.device});await start();
  }));
  footer(action('Sign out',async()=>{await api('logout',{});account=null;welcome();}));
}
async function start() {
  try {account=await api('account');} catch(error) {if(error.status!==401)throw error;account=null;}
  if(incoming==='/connected'){
    titled('Return to Dialogue');screen.append(el('p','Open the return link on the Mac where you started signing in. If it expired, start again in Dialogue.'));return;
  }
  if(recovery)return enrol('recover');
  if(invited)return enrol('invite');
  if(account)return afterSignIn();

  welcome();
}
start().catch(error=>{titled('Workspace invitation');notice.textContent=error.message;footer(action('Back to Dialogue',welcome));});
