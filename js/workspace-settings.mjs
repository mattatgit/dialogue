// Only the signed-in pilot uses these hosted membership actions.
import {node, confirmAction} from './design-shell.mjs';

export function workspaceSettings(pilot, inviteRow, localPhoto) {
  const call = window.dialogueWorkspaceAction;
  const section = document.getElementById('members');
  const members = section.querySelector('[data-settings-members]');
  const inviteButton = inviteRow.querySelector('button');
  const invitations = node('div', {className:'settings-rows pilot-invitations'});
  const feedback = node('div', {className:'settings-error',role:'status',ariaLive:'polite'});
  inviteRow.after(invitations,feedback);
  section.querySelector('h2').textContent = pilot.name;
  inviteRow.querySelector('strong').textContent = 'Invite someone to '+pilot.name;
  inviteRow.querySelector('small').textContent = 'Create a link to join this workspace';
  inviteRow.hidden = pilot.role !== 'owner';
  inviteButton.disabled = false;
  const switcher=node('div',{className:'settings-rows'});
  section.querySelector('h2').after(switcher);
  const sessions=node('dialog',{className:'design-dialog pilot-sessions'});
  sessions.setAttribute('aria-labelledby','pilot-sessions-title');
  const deviceList=node('div',{className:'settings-rows'});
  const deviceNotice=node('p',{role:'status',className:'settings-error'});
  const manager=button('Manage sessions',async()=>{
    sessions.showModal();deviceList.replaceChildren();await loadDevices();
  });
  sessions.append(node('h1',{id:'pilot-sessions-title',textContent:'Sessions'}),deviceList,deviceNotice,
    node('footer',{},button('Done',()=>sessions.close())));
  sessions.onclose=()=>manager.focus();
  document.body.append(sessions);
  document.querySelector('#account').append(manager);
  manager.classList.add('pilot-manage-sessions');
  const sharePhoto=button('Use my current photo in the workspace',async()=>{
    const url=new URL(localPhoto(),location.href);
    if(url.origin!==location.origin)throw Error('Open your local profile photo first.');
    const response=await fetch(url,{cache:'no-store'});
    if(!response.ok)throw Error('Your local photo could not be opened.');
    const blob=await response.blob(),reader=new FileReader();
    if(blob.size>262144 || blob.type!=='image/png')throw Error('Choose a PNG photo for your workspace.');
    const data=await new Promise((resolve,reject)=>{reader.onload=()=>resolve(reader.result);reader.onerror=()=>reject(Error('Could not read the photo.'));reader.readAsDataURL(blob);});
    await call('setPhoto',{png:data.split(',')[1]});await refresh();
  });
  sharePhoto.hidden=true;document.querySelector('[data-avatar-remove]').after(sharePhoto);
  async function loadDevices(){
    try {
      const rows=await call('devices');deviceNotice.replaceChildren();
      rows.sort((a,b)=>Number(b.current)-Number(a.current));
      deviceList.replaceChildren(...rows.map(device=>{
        const label=device.current?'This Mac':(device.kind==='mac'?'Mac app session':'Browser session')+' · '+new Date(device.authenticated).toLocaleString();
        const row=node('div',{className:'settings-row-card'},node('span',{textContent:label}));
        if(!device.current)row.append(button('Sign out',async()=>{
          if(!await confirmAction('Sign out this session?',label,'Sign out'))return;
          try {await call('signOutDevice',{id:device.device});await loadDevices();}
          catch(error){report(deviceNotice,error,loadDevices);}
        }));
        return row;
      }));
    }catch(error){report(deviceNotice,error,loadDevices);}
  }
  window.addEventListener('focus',()=>{refresh();if(sessions.open)loadDevices();});
  let revision = 0;

  function report(target,error,retry) {
    target.replaceChildren(document.createTextNode(error.message));
    if (/sign in again/i.test(error.message)) {
      target.append(button('Verify with a passkey', async()=>{
        try {await call('verify');target.replaceChildren();await retry();}
        catch(problem){report(target,problem,retry);}
      },target));
    } else if(retry) {
      target.append(button('Retry',retry,target));
    }
  }
  function button(label,work,target=feedback) {
    const control=node('button',{type:'button',className:'settings-text-button',textContent:label});
    control.onclick=async()=>{
      control.disabled=true;
      try {await work();}
      catch(error){target.textContent=error.message;}
      finally{control.disabled=false;}
    };
    return control;
  }
  async function revoke(invitation) {
    await call('revoke',{id:invitation.id});
    await refresh();
  }
  async function remove(member) {
    if(!await confirmAction('Remove '+member.name+'?', 'They will lose access to '+pilot.name+'.','Remove'))return;
    try{await call('remove',{id:member.id});await refresh();}
    catch(error){report(feedback,error,()=>remove(member));}
  }
  async function refresh(){
    const sequence=++revision;
    try {
      const [people,links,spaces]=await Promise.all([call('members'),pilot.role==='owner'?call('invitations'):[],call('workspaces')]);
      if(sequence!==revision)return;
      switcher.replaceChildren(...spaces.filter(space=>!space.selected).map(space=>
        node('div',{className:'settings-row-card'},node('span',{textContent:space.name}),button('Open workspace',()=>call('select',{id:space.id})))));
      const portraits=await Promise.all(people.map(person=>person.avatar_hash?call('memberPhoto',{id:person.id}).catch(()=>null):null));
      if(sequence!==revision)return;
      sharePhoto.hidden=!localPhoto() || !people.some(person=>person.isSelf && !person.avatar_hash);
      members.replaceChildren(...people.map((person,index)=>{
        const initials=person.name.trim().split(/\s+/).map(word=>Array.from(word)[0]).slice(0,2).join('').toUpperCase();
        const row=node('div',{className:'settings-row-card settings-member'},
          node('span',{className:'settings-member-avatar'},portraits[index]?node('img',{src:portraits[index],alt:''}):initials),
          node('span',{className:'settings-member-copy'},node('strong',{textContent:person.name}),
            node('small',{textContent:person.role==='owner'?'Owner':'Member'})));
        if(pilot.role==='owner' && person.role!=='owner')row.append(button('Remove',()=>remove(person)));
        return row;
      }));
      invitations.replaceChildren(...links.map(link=>node('div',{className:'settings-row-card'},
        node('span',{textContent:'Invitation expires '+new Date(link.expires).toLocaleDateString()}),
        button('Revoke',()=>revoke(link)))));
      feedback.replaceChildren();
    }catch(error){if(sequence===revision)report(feedback,error,refresh);}
  }
  async function invite() {
    inviteButton.disabled=true;feedback.replaceChildren();
    try {
      const grant=await call('invite');
      const dialog=node('dialog',{className:'design-dialog pilot-invite-dialog'});
      const heading=node('h1',{id:'pilot-invite-title',textContent:'Invite to workspace'});
      dialog.setAttribute('aria-labelledby',heading.id);
      const input=node('input',{readOnly:true,value:grant.link,ariaLabel:'Invitation link'});
      const message=node('p',{role:'status',className:'settings-error'});
      const copy=button('Copy',async()=>{await call('copyInvite',{id:grant.id});copy.textContent='Copied';},message);
      const done=button('Done',()=>dialog.close(),message);
      done.classList.add('design-primary');
      const cancel=button('Cancel',async()=>{
        cancel.disabled=done.disabled=true;
        try {await call('revoke',{id:grant.id});dialog.close();}
        finally {cancel.disabled=done.disabled=false;}
      },message);
      dialog.oncancel=e=>{e.preventDefault();if(!cancel.disabled)cancel.click();};
      dialog.onclose=()=>{dialog.remove();inviteButton.disabled=false;inviteButton.focus();refresh();};
      dialog.append(heading,node('div',{className:'pilot-invite-link'},input,copy),message,node('footer',{},cancel,done));
      document.body.append(dialog);dialog.showModal();
    }catch(error){
      inviteButton.disabled=false;report(feedback,error,invite);
    }
  }
  inviteButton.onclick=invite;
  return refresh;
}
