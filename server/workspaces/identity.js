const fs = require('node:fs');
const path = require('node:path');
const { randomBytes, createHash } = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const { AccountError, DAY, digest } = require('../accounts');
const passkeys = require('../passkey-ceremony');

const token = () => randomBytes(32).toString('base64url');
const proof = value => createHash('sha256').update(value).digest('base64url');
const minutes = n => n * 60_000;
function requireValue(condition, status, message) {
  if (!condition) throw new AccountError(status, message);
}
function label(value, description) {
  requireValue(typeof value === 'string' && value.trim().length > 0 && value.trim().length <= 80, 400, 'Enter a ' + description + ' (up to 80 characters).');
  return value.trim();
}

// Only a port crosses the trust boundary. Both peers construct the same fixed IPv4 callback.
function returnPort(port) {
  if (port === undefined) return 0; // The signed Universal Link route.
  requireValue(Number.isInteger(port) && port >= 1024 && port <= 65535,400,'Invalid Mac return address.');
  return port;
}

class WorkspaceIdentity {
  constructor({ directory, origin, clock = Date.now }) {
    const url = new URL(origin);
    requireValue(url.origin === origin && (url.protocol === 'https:' || (url.protocol === 'http:' && ['127.0.0.1','localhost'].includes(url.hostname))), 400, 'Set an exact HTTPS workspace origin.');
    this.config = { origin, rpID: url.hostname };
    this.clock = clock;
    fs.mkdirSync(directory, {recursive:true, mode:0o700});
    const file = path.join(directory,'workspace-v2.sqlite');
    this.db = new DatabaseSync(file);
    fs.chmodSync(file, 0o600);
    this.db.exec(fs.readFileSync(path.join(__dirname,'identity.sql'),'utf8'));
    this.transaction(() => {
      if (!this.db.prepare('PRAGMA table_info(app_codes)').all().some(column => column.name === 'return_port'))
        this.db.exec('ALTER TABLE app_codes ADD COLUMN return_port INTEGER NOT NULL DEFAULT 0');
      if (!this.db.prepare('PRAGMA table_info(app_codes)').all().some(column => column.name === 'workspace'))
        this.db.exec('ALTER TABLE app_codes ADD COLUMN workspace TEXT REFERENCES workspaces(id)');
      // The original pilot stored one local profile per account. Keep its
      // original workspace bound even if that membership is subsequently removed.
      this.db.exec(`INSERT OR IGNORE INTO profile_workspaces(user,workspace)
        SELECT user,workspace FROM members WHERE rowid IN (SELECT min(rowid) FROM members GROUP BY user)`);
    });
  }

  transaction(fn) {
    this.db.exec('BEGIN IMMEDIATE');
    try { const value = fn(); this.db.exec('COMMIT'); return value; }
    catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }
  audit(event, actor = null, subject = null, workspace = null) {
    this.db.prepare('INSERT INTO audit(at,event,actor,subject,workspace) VALUES (?,?,?,?,?)').run(this.clock(),event,actor,subject,workspace);
  }
  limit(address) {
    const now = this.clock();
    this.db.prepare('DELETE FROM limits WHERE expires<=?').run(now);
    this.db.prepare('DELETE FROM ceremonies WHERE expires<=?').run(now);
    this.db.prepare('DELETE FROM sessions WHERE expires<=?').run(now);
    this.db.prepare('DELETE FROM app_codes WHERE expires<=?').run(now);
    const key = digest(address);
    const row = this.db.prepare('INSERT INTO limits VALUES (?,1,?) ON CONFLICT(key) DO UPDATE SET count=count+1 RETURNING count').get(key, now + minutes(5));
    requireValue(row.count <= 100, 429, 'Try again in a few minutes.');
  }
  session(raw, kind) {
    if (typeof raw !== 'string' || !/^[\w-]{43}$/.test(raw)) return null;
    return this.db.prepare('SELECT * FROM sessions WHERE hash=? AND kind=? AND expires>?').get(digest(raw),kind,this.clock()) || null;
  }
  current(session, fresh = false) {
    const row = session && this.db.prepare('SELECT * FROM sessions WHERE hash=? AND expires>?').get(session.hash,this.clock());
    requireValue(row,401,'Sign in to Dialogue.');
    requireValue(!fresh || row.authenticated + minutes(10) > this.clock(),428,'Sign in again with your passkey.');
    return row;
  }
  newSession(user, credential, kind = 'web', authenticated = this.clock()) {
    const raw = token();
    this.db.prepare('INSERT INTO sessions VALUES (?,?,?,?,?,?,?)').run(digest(raw),user,token(),kind,authenticated,this.clock()+30*DAY,credential);
    return raw;
  }
  account(session) {
    const {user} = this.current(session);
    const profile = this.db.prepare('SELECT id,name,avatar_hash,recovery_admin FROM users WHERE id=?').get(user);
    const workspaces=this.db.prepare(`SELECT w.id,w.name,m.role,
      (SELECT count(*) FROM members team WHERE team.workspace=w.id) AS memberCount
      FROM workspaces w JOIN members m ON m.workspace=w.id WHERE m.user=? ORDER BY m.rowid`).all(user);
    const home=this.db.prepare('SELECT workspace FROM profile_workspaces WHERE user=?').get(user)?.workspace;
    const selected=this.db.prepare('SELECT workspace FROM session_workspaces WHERE session=?').get(session.hash);
    const active=selected ? workspaces.find(w=>w.id===selected.workspace) : workspaces[0];
    const setup=this.db.prepare('SELECT confirmed FROM personal_recovery WHERE user=?').get(user);
    return {...profile, workspaces, workspace:active || null, homeWorkspace:home,
      needsRecoveryCode:setup?.confirmed===0,
      hasTestedSpare:!!this.db.prepare('SELECT 1 FROM credentials WHERE user=? AND spare=1 AND tested=1').get(user)};
  }
  select(session, workspace) {
    this.member(session,workspace);
    this.db.prepare('INSERT OR REPLACE INTO session_workspaces VALUES (?,?)').run(session.hash,workspace);
    return this.account(session);
  }
  recoveryCode(session) {
    this.current(session,true);
    const raw=randomBytes(16).toString('hex').toUpperCase();
    const row=this.db.prepare('UPDATE personal_recovery SET digest=? WHERE user=? AND confirmed=0').run(digest(raw),session.user);
    requireValue(row.changes===1,409,'Recovery setup is already complete.');
    return {code:raw.match(/.{4}/g).join('-')};
  }
  codeDigest(value) {
    const clean=typeof value==='string' ? value.replace(/[\s-]/g,'').toUpperCase() : '';
    requireValue(/^[A-F0-9]{32}$/.test(clean),400,'Enter the complete recovery code from your password manager.');
    return digest(clean);
  }
  confirmRecovery(session,code) {
    this.current(session,true);
    const result=this.db.prepare('UPDATE personal_recovery SET confirmed=1 WHERE user=? AND digest=?').run(session.user,this.codeDigest(code));
    requireValue(result.changes===1,409,'This code has changed. Reopen recovery setup and save the current code.');
    return this.account(session);
  }
  member(session, workspace, owner = false) {
    const {user} = this.current(session);
    const row = this.db.prepare('SELECT * FROM members WHERE workspace=? AND user=?').get(workspace,user);
    requireValue(row && (!owner || row.role==='owner'),403,'You do not have access to that workspace action.');
    return row;
  }
  owner(session, workspace) {
    const member = this.member(session,workspace,true);
    requireValue(!this.account(session).needsRecoveryCode,428,'Save your personal recovery code first.');
    return member;
  }
  grant(kind, {workspace=null, subject=null, issuer=null, ttl=DAY}={}) {
    const raw = token(), id = token(), expires = this.clock()+ttl;
    this.db.prepare("INSERT INTO grants VALUES (?,?,?,?,?,?,?,'active')").run(id,digest(raw),kind,workspace,subject,issuer,expires);
    return {id,token:raw,expires};
  }
  activeGrant(id, kind) {
    const row = this.db.prepare('SELECT * FROM grants WHERE id=? AND kind=?').get(id,kind);
    requireValue(row,404,'This link is unknown.');
    requireValue(row.status!=='revoked',410,'This link has been revoked.');
    requireValue(row.status!=='used',410,'This link has already been used.');
    requireValue(row.expires>this.clock(),410,'This link has expired.');
    return row;
  }
  lookup(raw,kind) {
    requireValue(typeof raw==='string' && /^[\w-]{43}$/.test(raw),400,kind==='admit'?'Open the Get started link from your pilot organiser in this browser, then continue.':'Enter a valid Dialogue link or code.');
    const id=this.db.prepare('SELECT id FROM grants WHERE digest=?').get(digest(raw))?.id;
    return this.activeGrant(id || '',kind);
  }
  previewInvite(raw) {
    const grant=this.lookup(raw,'invite');
    return {workspaceName:this.db.prepare('SELECT name FROM workspaces WHERE id=?').get(grant.workspace).name, expires:grant.expires};
  }
  invite(session, workspace) {
    this.owner(session,workspace);
    return this.grant('invite',{workspace,issuer:session.user,ttl:7*DAY});
  }
  revokeInvite(session,workspace,id) {
    this.owner(session,workspace);
    this.db.prepare("UPDATE grants SET status='revoked' WHERE id=? AND workspace=? AND kind='invite' AND status='active'").run(id,workspace);
  }
  members(session,workspace) {
    this.member(session,workspace);
    return this.db.prepare('SELECT u.id,u.name,u.avatar_hash,m.role FROM members m JOIN users u ON u.id=m.user WHERE m.workspace=? ORDER BY m.role DESC,u.name,u.id').all(workspace);
  }
  invitations(session,workspace) {
    this.owner(session,workspace);
    return this.db.prepare("SELECT id,expires FROM grants WHERE workspace=? AND kind='invite' AND status='active' AND expires>? ORDER BY expires").all(workspace,this.clock());
  }
  removeMember(session,workspace,id) {
    this.transaction(()=>{
      this.current(session,true); this.owner(session,workspace);
      const row=this.db.prepare('SELECT role FROM members WHERE workspace=? AND user=?').get(workspace,id);
      requireValue(row && row.role!=='owner',409,'Keep the workspace owner in place.');
      this.db.prepare('DELETE FROM members WHERE workspace=? AND user=?').run(workspace,id);
      // Membership removal ends recovery authority when the two people no longer share a workspace.
      this.db.prepare(`UPDATE users SET recovery_admin=NULL WHERE recovery_admin IS NOT NULL
        AND (id=? OR recovery_admin=?) AND NOT EXISTS (
          SELECT 1 FROM members a JOIN members b ON a.workspace=b.workspace
          WHERE a.user=users.id AND b.user=users.recovery_admin)`).run(id,id);
      this.db.prepare(`UPDATE grants SET status='revoked' WHERE kind='recover' AND status='active'
        AND subject<>issuer AND NOT EXISTS (SELECT 1 FROM users WHERE id=grants.subject AND recovery_admin=grants.issuer)`).run();
      this.audit('remove-member',session.user,id,workspace);
    });
  }
  completedGrant(session,raw,kind) {
    if(typeof raw!=='string')return null;
    return this.db.prepare(`SELECT w.id,w.name FROM grants g JOIN workspaces w ON w.id=g.workspace
      JOIN members m ON m.workspace=w.id AND m.user=g.subject WHERE g.digest=? AND g.kind=?
      AND g.status='used' AND g.subject=? AND g.expires>?`).get(digest(raw),kind,session.user,this.clock());
  }
  join(session, raw) {
    return this.transaction(()=>{
      const {user}=this.current(session,true);
      const previous=this.completedGrant(session,raw,'invite');
      if(previous)return this.select(session,previous.id);
      const grant=this.lookup(raw,'invite');
      this.acceptInvite(grant,user);
      return this.select(session,grant.workspace);
    });
  }
  acceptInvite(grant,user) {
    requireValue(!this.db.prepare('SELECT 1 FROM members WHERE workspace=? AND user=?').get(grant.workspace,user),409,'You already belong to this workspace.');
    this.db.prepare("INSERT INTO members VALUES (?,?,'member')").run(grant.workspace,user);
    this.consume(grant);
    this.db.prepare('UPDATE grants SET subject=? WHERE id=?').run(user,grant.id);
    this.audit('join',user,user,grant.workspace);
  }
  createWorkspace(user,name,grant) {
    const id=token();
    this.db.prepare('INSERT INTO workspaces VALUES (?,?)').run(id,label(name,'workspace name'));
    this.db.prepare("INSERT INTO members VALUES (?,?,'owner')").run(id,user);
    this.consume(grant);
    this.db.prepare('UPDATE grants SET subject=?,workspace=? WHERE id=?').run(user,id,grant.id);
    this.audit('create',user,user,id);
    return id;
  }
  createForAccount(session,name,permit) {
    return this.transaction(()=>{
      const {user}=this.current(session,true);
      const previous=this.completedGrant(session,permit,'admit');
      if(previous && previous.name===label(name,'workspace name')) return this.select(session,previous.id);
      const workspace=this.createWorkspace(user,name,this.lookup(permit,'admit'));
      return this.select(session,workspace);
    });
  }
  consume(grant) {
    requireValue(this.db.prepare("UPDATE grants SET status='used' WHERE id=? AND status='active' AND expires>?").run(grant.id,this.clock()).changes===1,410,'This link is no longer active.');
  }

  challenge(kind, options, context) {
    const id=token();
    this.db.prepare('INSERT INTO ceremonies VALUES (?,?,?,?)').run(id,kind,this.clock()+minutes(5),JSON.stringify({...context,challenge:options.challenge}));
    return {challengeId:id,options};
  }
  take(id, kind) {
    const row=this.db.prepare('DELETE FROM ceremonies WHERE id=? AND kind=? AND expires>? RETURNING data').get(id,kind,this.clock());
    requireValue(row,410,'This passkey request has expired. Start again.');
    return JSON.parse(row.data);
  }
  async beginRegistration(input, session) {
    const kind=input.kind;
    let user,name,grantId=null,workspaceName=null,sessionHash=null;
    if (kind==='spare') {
      const current=this.current(session,true);
      user=current.user; sessionHash=current.hash;
      name=this.account(current).name;
    } else if (kind==='personal-recover') {
      const row=this.db.prepare('SELECT p.user,p.digest,u.name FROM personal_recovery p JOIN users u ON p.user=u.id WHERE p.digest=? AND confirmed=1').get(this.codeDigest(input.token));
      requireValue(row,410,'This recovery code is invalid or has been replaced.');
      user=row.user; name=row.name; grantId=row.digest;
    } else {
      requireValue(['team','solo','invite','recover'].includes(kind),400,'Choose a valid enrolment.');
      const grant=this.lookup(input.token,kind==='recover'?'recover':kind==='invite'?'invite':'admit');
      grantId=grant.id;
      user=kind==='recover'?grant.subject:token();
      name=kind==='recover'?this.db.prepare('SELECT name FROM users WHERE id=?').get(user).name:label(input.name,'display name');
      if (kind==='team') workspaceName=label(input.workspace,'workspace name');
      if (kind==='solo') workspaceName=name+'’s workspace';
    }
    const prior=this.db.prepare('SELECT id FROM credentials WHERE user=?').all(user);
    const options=await passkeys.registration(this.config,{id:user,name,username:name},prior,kind==='spare');
    return this.challenge('register',options,{kind,user,name,grantId,workspaceName,sessionHash});
  }
  async finishRegistration(input, session) {
    const ctx=this.take(input.challengeId,'register');
    const info=await passkeys.verifyRegistration(this.config,ctx.challenge,input.credential);
    const key=info.credential;
    return this.transaction(()=>{
      let grant;
      if(ctx.kind==='spare'){
        requireValue(this.current(session,true).hash===ctx.sessionHash,403,'The account changed during enrolment.');
        requireValue(info.credentialDeviceType==='singleDevice' && !info.credentialBackedUp,400,'Use an independently held hardware passkey for recovery.');
      } else if(ctx.kind==='personal-recover') {
        requireValue(this.db.prepare('SELECT 1 FROM personal_recovery WHERE user=? AND digest=? AND confirmed=1').get(ctx.user,ctx.grantId),410,'This recovery code is no longer valid.');
        this.resetCredentials(ctx.user,ctx.user);
      } else {
        grant=this.activeGrant(ctx.grantId,ctx.kind==='recover'?'recover':ctx.kind==='invite'?'invite':'admit');
        if(ctx.kind==='recover') this.completeRecovery(grant,ctx.user);
        else this.db.prepare('INSERT INTO users(id,name) VALUES (?,?)').run(ctx.user,ctx.name);
      }
      requireValue(!this.db.prepare('SELECT 1 FROM credentials WHERE id=?').get(key.id),409,'This passkey is already in use.');
      this.db.prepare('INSERT INTO credentials VALUES (?,?,?,?,?,?,0)').run(key.id,ctx.user,Buffer.from(key.publicKey),key.counter,JSON.stringify(key.transports||[]),Number(ctx.kind==='spare'));
      if(ctx.kind==='spare') return {registered:true};
      let workspace;
      if(ctx.kind==='invite'){
        this.acceptInvite(grant,ctx.user);
        workspace=grant.workspace;
      } else if(ctx.kind==='team' || ctx.kind==='solo') {
        workspace=this.createWorkspace(ctx.user,ctx.workspaceName,grant);
      }
      if(workspace){
        this.db.prepare('INSERT OR IGNORE INTO profile_workspaces VALUES (?,?)').run(ctx.user,workspace);
        this.db.prepare('INSERT INTO personal_recovery(user) VALUES (?)').run(ctx.user);
      }
      const raw=this.newSession(ctx.user,key.id);
      if(workspace)this.select(this.session(raw,'web'),workspace);
      return {session:raw};
    });
  }
  async beginSignIn(session, testSpare=false, reauthenticate=false) {
    const options=await passkeys.authentication(this.config);
    if(reauthenticate)this.current(session);
    if(testSpare){
      this.current(session,true);
      options.allowCredentials=this.db.prepare('SELECT id FROM credentials WHERE user=? AND spare=1').all(session.user).map(({id})=>({id,type:'public-key'}));
      requireValue(options.allowCredentials.length,409,'Register your recovery passkey first.');
    }
    return this.challenge('login',options,{sessionHash:testSpare?session.hash:null,expectedUser:reauthenticate?session.user:null});
  }
  async signIn(input, session) {
    const ctx=this.take(input.challengeId,'login');
    const key=this.db.prepare('SELECT * FROM credentials WHERE id=?').get(String(input.credential?.id||''));
    requireValue(key,400,'This passkey could not sign in.');
    if(ctx.expectedUser)requireValue(key.user===ctx.expectedUser,403,'Choose the passkey for your original account to continue.');
    const handle=input.credential.response?.userHandle;
    requireValue(!handle || Buffer.from(handle,'base64url').toString()===key.user,400,'This passkey could not sign in.');
    const info=await passkeys.verifyAuthentication(this.config,ctx.challenge,input.credential,key);
    return this.transaction(()=>{
      if(ctx.sessionHash) requireValue(this.current(session,true).hash===ctx.sessionHash && session.user===key.user && key.spare,403,'Use the recovery passkey for this account.');
      const changed=this.db.prepare('UPDATE credentials SET counter=?,tested=1 WHERE id=? AND user=? AND counter=?').run(info.newCounter,key.id,key.user,key.counter);
      requireValue(changed.changes===1,409,'The passkey changed. Sign in again.');
      if (ctx.sessionHash) return {tested:true};
      return {session:this.newSession(key.user,key.id)};
    });
  }

  designate(session, id) {
    this.current(session,true);
    if (id!==null) {
      const shared=this.db.prepare('SELECT 1 FROM members a JOIN members b ON a.workspace=b.workspace WHERE a.user=? AND b.user=?').get(session.user,id);
      requireValue(id!==session.user && shared,400,'Choose another member you know.');
    }
    this.transaction(()=>{
      this.db.prepare('UPDATE users SET recovery_admin=? WHERE id=?').run(id,session.user);
      this.db.prepare("UPDATE grants SET status='revoked' WHERE kind='recover' AND subject=? AND status='active'").run(session.user);
      this.audit('designate-recovery-admin',session.user,id);
    });
  }
  recover(session,subject) {
    this.current(session,true);
    if (subject===session.user) {
      requireValue(this.db.prepare('SELECT 1 FROM credentials WHERE user=? AND id=? AND spare=1 AND tested=1').get(subject,session.credential),403,'Sign in with your separately held recovery passkey.');
    } else {
      requireValue(this.db.prepare('SELECT 1 FROM users WHERE id=? AND recovery_admin=?').get(subject,session.user),403,'Only the designated recovery administrator can authorise this.');
    }
    return this.transaction(()=>{
      this.db.prepare("UPDATE grants SET status='revoked' WHERE kind='recover' AND subject=? AND status='active'").run(subject);
      this.audit('authorise-recovery',session.user,subject);
      return this.grant('recover',{subject,issuer:session.user,ttl:minutes(10)});
    });
  }
  completeRecovery(grant,user) {
    if (grant.issuer!==user) {
      requireValue(this.db.prepare('SELECT 1 FROM users WHERE id=? AND recovery_admin=?').get(user,grant.issuer),403,'Recovery authority changed.');
    }
    this.consume(grant);
    this.resetCredentials(user,grant.issuer);
  }
  resetCredentials(user,issuer) {
    this.db.prepare('INSERT INTO personal_recovery(user) VALUES (?) ON CONFLICT(user) DO UPDATE SET digest=NULL,confirmed=0').run(user);
    // A new session starts with the replacement key. Re-register and test a spare after recovery.
    this.db.prepare('DELETE FROM credentials WHERE user=?').run(user);
    this.db.prepare("UPDATE grants SET status='revoked' WHERE (issuer=? OR (kind='recover' AND subject=?)) AND status='active'").run(user,user);
    this.db.prepare('DELETE FROM sessions WHERE user=?').run(user);
    this.db.prepare('UPDATE users SET generation=generation+1 WHERE id=?').run(user);
    this.audit('recover',issuer,user);
  }
  issueCode(session,{challenge,state,port,expectedUser,expectedWorkspace}) {
    this.current(session,true);
    requireValue(session.kind==='web' && typeof challenge==='string' && typeof state==='string' && /^[\w-]{43}$/.test(challenge) && /^[\w-]{43}$/.test(state),400,'Invalid app sign-in.');
    const account=this.account(session);
    requireValue(!account.needsRecoveryCode && account.workspace,409,'Complete workspace and recovery setup first.');
    requireValue((!expectedUser || account.id===expectedUser) && (!expectedWorkspace || account.workspace.id===expectedWorkspace),409,'The browser account or workspace changed. Restart this sign-in.');
    const raw=token();
    this.db.prepare('INSERT INTO app_codes (digest,session,proof,state,expires,return_port,workspace) VALUES (?,?,?,?,?,?,?)').run(digest(raw),session.hash,challenge,state,this.clock()+minutes(1),returnPort(port),account.workspace.id);
    return {code:raw,state};
  }
  exchange({code,state,verifier,port}) {
    const expectedPort=returnPort(port);
    requireValue(typeof code==='string' && /^[\w-]{43}$/.test(code) && typeof state==='string' && /^[\w-]{43}$/.test(state),400,'Invalid app sign-in.');
    requireValue(typeof verifier==='string' && /^[\w-]{43,128}$/.test(verifier),400,'Invalid app sign-in.');
    return this.transaction(()=>{
      const row=this.db.prepare('SELECT a.*,s.user,s.authenticated,s.credential FROM app_codes a JOIN sessions s ON s.hash=a.session WHERE a.digest=? AND s.expires>? AND a.expires>?').get(digest(code),this.clock(),this.clock());
      requireValue(row && row.return_port===expectedPort && row.proof===proof(verifier) && row.state===state,403,'The app sign-in has expired or belongs to another device.');
      this.db.prepare('DELETE FROM app_codes WHERE digest=?').run(row.digest);
      const workspace=row.workspace || this.account({hash:row.session}).workspace?.id;
      this.member({hash:row.session},workspace || '');
      const raw=this.newSession(row.user,row.credential,'mac',row.authenticated);
      this.select(this.session(raw,'mac'),workspace);
      return raw;
    });
  }
  revokeDevice(session,device) {
    this.current(session,true);
    this.transaction(()=>{
      const removed=this.db.prepare('DELETE FROM sessions WHERE user=? AND device=?').run(session.user,device);
      if (!removed.changes) return;
      this.db.prepare("UPDATE grants SET status='revoked' WHERE kind='recover' AND issuer=? AND status='active'").run(session.user);
      this.audit('revoke-device',session.user,device);
    });
  }
  close() { this.db.close(); }
}

module.exports = { WorkspaceIdentity, requireValue, proof, token };
