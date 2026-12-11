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
    assert.throws(()=>store.invite(owner.session,workspace),/recovery code/);
    store.confirmRecovery(owner.session,store.recoveryCode(owner.session).code);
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

test('Mac return codes are bound to the exact loopback port and survive a schema upgrade',async t=>{
  const f=pilot(t), owner=await f.create(), {store}=f;
  store.db.exec('ALTER TABLE app_codes DROP COLUMN return_port');
  const upgraded=new WorkspaceIdentity({directory:f.directory,origin:f.origin});
  t.after(()=>upgraded.close());
  const state=token(), verifier=token(), challenge=proof(verifier), port=54702;
  for(const invalid of [0,443,65536,'54702',null,54702.1])
    assert.throws(()=>upgraded.issueCode(owner.session,{challenge,state,port:invalid}),/return address/);
  const issued=upgraded.issueCode(owner.session,{challenge,state,port});
  for(const other of [undefined,54703])
    assert.throws(()=>upgraded.exchange({...issued,verifier,port:other}),/another device/);
  const raw=upgraded.exchange({...issued,verifier,port});
  assert.equal(upgraded.session(raw,'mac').user,owner.session.user);
  assert.throws(()=>upgraded.exchange({...issued,verifier,port}),/expired/);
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

test('an offline restore clears transient access and admits only independently reconfirmed credentials and membership', async t=>{
  const {execFileSync}=require('node:child_process');
  const f=pilot(t), {store}=f, owner=await f.create();
  const member=await f.register({kind:'invite',token:store.invite(owner.session,owner.workspace).token,name:'Guest'});
  const oldInvite=store.invite(owner.session,owner.workspace);
  const oldCode=store.issueCode(owner.session,{challenge:proof(token()),state:token()});
  const op=(...args)=>execFileSync('python3',[path.resolve(__dirname,'../infra/workspaces/recover.py'),...args],{encoding:'utf8',stdio:['ignore','pipe','pipe']});
  const snapshot=path.join(f.directory,'snapshot.sqlite');
  op('snapshot',path.join(f.directory,'workspace-v2.sqlite'),snapshot);
  store.removeMember(owner.session,owner.workspace,member.session.user);
  store.revokeInvite(owner.session,owner.workspace,oldInvite.id);
  const {candidates,review}=JSON.parse(op('inventory',snapshot));
  review.credentials=candidates.credentials.filter(key=>key.user===owner.session.user);
  review.members=candidates.members.filter(member=>member.user===owner.session.user);
  const plan=path.join(f.directory,'review.json');
  const restoredDir=path.join(f.directory,'restored'); fs.mkdirSync(restoredDir);
  const restoredDb=path.join(restoredDir,'workspace-v2.sqlite');
  fs.writeFileSync(plan,JSON.stringify({...review,snapshot_sha256:'wrong snapshot'}));
  assert.throws(()=>op('restore',snapshot,restoredDb,'--review',plan));
  assert.equal(fs.existsSync(restoredDb),false);
  fs.writeFileSync(plan,JSON.stringify(review));
  op('restore',snapshot,restoredDb,'--review',plan);
  assert.throws(()=>op('restore',snapshot,restoredDb,'--review',plan));
  const restored=new WorkspaceIdentity({directory:restoredDir,origin:f.origin});
  try {
    assert.equal(restored.db.prepare('SELECT count(*) AS n FROM personal_recovery WHERE digest IS NOT NULL OR confirmed<>0').get().n,0);
    assert.equal(restored.session(owner.raw,'web'),null);
    assert.equal(restored.session(member.raw,'web'),null);
    assert.throws(()=>restored.previewInvite(oldInvite.token),/revoked/);
    assert.equal(restored.db.prepare('SELECT count(*) AS n FROM app_codes').get().n,0);
    assert.ok(oldCode.code);
    assert.equal(restored.db.prepare('SELECT count(*) AS n FROM credentials WHERE user=?').get(member.session.user).n,0);
    assert.equal(restored.db.prepare('SELECT count(*) AS n FROM members WHERE user=?').get(member.session.user).n,0);
    const login=await restored.beginSignIn();
    const {session}=await restored.signIn({challengeId:login.challengeId,credential:owner.device.authenticate(login.options,f.origin)});
    assert.equal(restored.account(restored.session(session,'web')).workspaces[0].role,'owner');
  } finally {restored.close();}
});

test('personal code and saved-passkey workspace lifecycle',async t=>{
  const f=pilot(t),{store}=f;
  const alice=await f.register({kind:'team',token:store.grant('admit').token,name:'Alice',workspace:'A'});
  const setup=store.recoveryCode(alice.session);
  assert.throws(()=>store.issueCode(alice.session,{challenge:proof(token()),state:token()}),/recovery setup/);
  store.confirmRecovery(alice.session,setup.code);
  assert.throws(()=>store.recoveryCode(alice.session),/already complete/);
  const home=store.account(alice.session).workspace.id;
  const permit=store.grant('admit').token;
  const other=store.createForAccount(alice.session,'B',permit).workspace.id;
  assert.equal(store.createForAccount(alice.session,'B',permit).workspace.id,other);
  assert.notEqual(home,other);
  const guest=await f.create('team');
  const grant=store.invite(guest.session,guest.workspace);
  const joined=store.join(alice.session,grant.token);
  assert.equal(joined.workspace.id,guest.workspace);
  assert.equal(store.join(alice.session,grant.token).workspace.id,guest.workspace);
  assert.throws(()=>store.join(guest.session,grant.token),/already been used/);
  assert.equal(joined.homeWorkspace,home);assert.equal(joined.id,alice.session.user);
  assert.equal(joined.needsRecoveryCode,false);
  const verifier=token(),state=token(),issued=store.issueCode(alice.session,{challenge:proof(verifier),state});
  store.select(alice.session,home);
  const mac=store.exchange({...issued,verifier});
  assert.equal(store.account(store.session(mac,'mac')).workspace.id,guest.workspace);
  const recovered=await f.register({kind:'personal-recover',token:setup.code});
  assert.equal(recovered.session.user,alice.session.user);
  assert.equal(store.session(mac,'mac'),null);assert.equal(store.session(alice.raw,'web'),null);
  await assert.rejects(f.login(alice.device));
  await assert.rejects(store.beginRegistration({kind:'personal-recover',token:setup.code}),/invalid/);
  assert.ok((await f.login(recovered.device)).session);
});
