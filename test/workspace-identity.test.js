const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const { WorkspaceIdentity,proof,token }=require('../server/workspaces/identity');
const { authenticator }=require('./helpers/passkey-fixture');

function pilot(t) {
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'dialogue-v2-identity-'));
  const origin='https://workspace.example.test';
  let now=Date.now();
  const store=new WorkspaceIdentity({directory,origin,clock:()=>now});
  t.after(()=>{store.close();fs.rmSync(directory,{recursive:true,force:true});});
  async function register(input,session=null,device=authenticator()) {
    const start=await store.beginRegistration(input,session);
    const result=await store.finishRegistration({challengeId:start.challengeId,credential:device.register(start.options,origin)},session);
    return {device,session:result.session?store.session(result.session,'web'):session,raw:result.session};
  }
  async function login(device,session=null,testSpare=false) {
    const start=await store.beginSignIn(session,testSpare);
    return store.signIn({challengeId:start.challengeId,credential:device.authenticate(start.options,origin)},session);
  }
  async function create(kind='solo') {
    const owner=await register({kind,token:store.grant('admit').token,name:'Designer',workspace:'Test studio'});
    const workspace=store.account(owner.session).workspaces[0].id;
    assert.throws(()=>store.invite(owner.session,workspace),/recovery passkey/);
    const spare=await register({kind:'spare'},owner.session);
    await login(spare.device,owner.session,true);
    return {...owner,workspace,spare:spare.device};
  }
  return {store,register,create,login,advance:ms=>{now+=ms;},directory,origin};
}

test('workspace invitations enrol once, preserve a solo identity, survive restart and expose lifecycle states',async t=>{
  const f=pilot(t); const {store}=f;
  const owner=await f.create(),team=await f.create('team');
  const invite=store.invite(owner.session,owner.workspace);
  assert.equal(store.previewInvite(invite.token).workspaceName,'Designer’s workspace');
  assert.equal(store.previewInvite(invite.token).workspaceName,'Designer’s workspace');
  const input={kind:'invite',token:invite.token,name:'Second designer'};
  const attempts=await Promise.all([f.register(input),f.register(input)].map(p=>p.then(value=>({value}),error=>({error}))));
  assert.equal(attempts.filter(x=>x.value).length,1);
  const member=attempts.find(x=>x.value).value;
  assert.equal(store.account(member.session).workspaces[0].id,owner.workspace);
  assert.throws(()=>store.previewInvite(invite.token),/already been used/);
  assert.throws(()=>store.invite(member.session,owner.workspace),/access/);
  assert.throws(()=>store.members(team.session,owner.workspace),/access/);
  assert.throws(()=>store.removeMember(owner.session,owner.workspace,owner.session.user),/owner/);
  const cancelled=store.invite(owner.session,owner.workspace);
  store.revokeInvite(owner.session,owner.workspace,cancelled.id);
  assert.throws(()=>store.previewInvite(cancelled.token),/revoked/);
  const existing=store.invite(owner.session,owner.workspace);
  assert.equal(store.join(team.session,existing.token).workspaces.length,2);
  store.removeMember(owner.session,owner.workspace,member.session.user);
  assert.throws(()=>store.members(member.session,owner.workspace),/access/);
  const restarted=new WorkspaceIdentity({directory:f.directory,origin:f.origin});
  try {assert.equal(restarted.account(restarted.session(owner.raw,'web')).id,owner.session.user);}
  finally {restarted.close();}
  const expired=store.invite(owner.session,owner.workspace);f.advance(8*86400000);
  assert.throws(()=>store.previewInvite(expired.token),/expired/);
});

test('app sign-in uses a one-time proof-bound return code, scoped device sessions and revocation',async t=>{
  const f=pilot(t),owner=await f.create();const {store}=f;
  const state=token(), verifier=token();
  const issued=store.issueCode(owner.session,{state,challenge:proof(verifier)});
  assert.throws(()=>store.exchange({...issued,verifier:token()}),/another device/);
  assert.throws(()=>store.exchange({...issued,state:token(),verifier}),/another device/);
  const raw=store.exchange({...issued,verifier});
  assert.equal(store.session(raw,'web'),null);
  const mac=store.session(raw,'mac');assert.equal(mac.user,owner.session.user);
  assert.throws(()=>store.exchange({...issued,verifier}),/another device/);
  store.revokeDevice(owner.session,mac.device);
  assert.equal(store.session(raw,'mac'),null);
  const later=store.issueCode(owner.session,{state,challenge:proof(verifier)});
  f.advance(61000);assert.throws(()=>store.exchange({...later,verifier}),/expired/);
});

test('a spare passkey recovers a solo owner and a designated administrator can recover only an authorised member',async t=>{
  const f=pilot(t),owner=await f.create();const {store}=f;
  const member=await f.register({kind:'invite',token:store.invite(owner.session,owner.workspace).token,name:'Guest'});
  assert.throws(()=>store.recover(owner.session,member.session.user),/designated/);
  assert.throws(()=>store.recover(owner.session,owner.session.user),/separately held/);
  store.designate(member.session,owner.session.user);
  const cancelled=store.recover(owner.session,member.session.user);
  store.designate(member.session,null);
  await assert.rejects(f.register({kind:'recover',token:cancelled.token}),/revoked/);
  store.designate(member.session,owner.session.user);
  const recovered=await f.register({kind:'recover',token:store.recover(owner.session,member.session.user).token});
  assert.equal(recovered.session.user,member.session.user);
  assert.equal(store.session(member.raw,'web'),null);
  await assert.rejects(f.login(member.device),/could not sign in/);
  const spareSession=store.session((await f.login(owner.spare)).session,'web');
  const fresh=await f.register({kind:'recover',token:store.recover(spareSession,owner.session.user).token});
  assert.equal(fresh.session.user,owner.session.user);
  assert.equal(store.account(fresh.session).workspaces[0].role,'owner');
  assert.equal(store.session(owner.raw,'web'),null);
  await assert.rejects(f.login(owner.device),/could not sign in/);
});
