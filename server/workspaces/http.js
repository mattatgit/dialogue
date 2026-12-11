// The workspace service serves an explicit set of application files. It has no worker or preview execution routes.
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { isIP } = require('node:net');
const { AccountError, digest } = require('../accounts');
const { avatarPNG } = require('../avatar');
const { WorkspaceIdentity, requireValue, token } = require('./identity');
const root = path.resolve(__dirname,'../..');
const files = new Map();
for (const name of ['/', '/invite', '/recover', '/admit', '/connect', '/connected', '/settings']) files.set(name,['workspaces/index.html','text/html; charset=utf-8']);
for (const name of ['index.js','style.css']) files.set('/'+name,['workspaces/'+name,name.endsWith('js')?'text/javascript':'text/css']);
for (const name of ['Line','Line323553','DialogueLogo','Passkey','Team','Solo','Invite','TriggerArrow']) files.set('/assets/'+name+'.svg',['workspaces/assets/'+name+'.svg','image/svg+xml']);
files.set('/assets/InterTight.woff2',['assets/fonts/InterTight-Latin.woff2','font/woff2']);

async function readBody(req) {
  requireValue(/^application\/json(?:;|$)/i.test(req.headers['content-type'] || ''),415,'Use a JSON request.');
  let bytes=0; const chunks=[];
  for await(const chunk of req) {
    bytes+=chunk.length;
    requireValue(bytes<=370000,413,'This upload is too large.');
    chunks.push(chunk);
  }
  try {
    const data=JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (data && typeof data==='object' && !Array.isArray(data)) return data;
  } catch {}
  throw new AccountError(400,'The request could not be read.');
}
function createWorkspaceServer({directory,origin,applicationId,behindProxy=false}) {
  const accounts=new WorkspaceIdentity({directory,origin});
  const secure=origin.startsWith('https:'), host=new URL(origin).host;
  const cookie=secure?'__Host-DialogueWorkspace':'DialogueWorkspaceLocal';
  function sessionCookie(raw) {
    return cookie+'='+raw+'; Path=/; HttpOnly; SameSite=Lax; Max-Age='+(raw?2592000:0)+(secure?'; Secure':'');
  }
  const admissionCookie=secure?'__Host-DialoguePilotAdmission':'DialoguePilotAdmissionLocal';
  const admissionHeader=(raw,maxAge)=>admissionCookie+'='+raw+'; Path=/; HttpOnly; SameSite=Strict; Max-Age='+maxAge+(secure?'; Secure':'');
  // The public launch ID carries no invitation or account authority. Only the
  // browser that prepared it holds the second, HttpOnly value for this lookup.
  const inviteBrowserCookie=secure?'__Host-DialogueInviteBrowser':'DialogueInviteBrowserLocal';
  const preparedInvites=new Map();
  const server=http.createServer(async(req,res)=>{
    const json=(data,status=200)=>{res.writeHead(status,{'Content-Type':'application/json'});res.end(JSON.stringify(data));};
    try {
      res.setHeader('Cache-Control','no-store');
      res.setHeader('Referrer-Policy','no-referrer');
      res.setHeader('X-Content-Type-Options','nosniff');
      res.setHeader('Content-Security-Policy',"default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' blob:; font-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
      requireValue(req.headers.host===host,421,'Unknown workspace host.');
      const route=new URL(req.url,origin).pathname;
      if (req.method==='GET' && route==='/.well-known/apple-app-site-association' && applicationId) {
        return json({webcredentials:{apps:[applicationId]},applinks:{details:[{appIDs:[applicationId],components:[{'/':'/invite'},{'/':'/connected'}]}]}});
      }
      if(req.method==='GET' && files.has(route)) {
        const [asset,type]=files.get(route);
        const content=await fs.promises.readFile(path.join(root,asset));
        res.writeHead(200,{'Content-Type':type});res.end(content);return;
      }
      const bearer=req.headers.authorization?.match(/^Bearer ([\w-]{43})$/);
      const webCookie=(req.headers.cookie||'').split(';').map(v=>v.trim()).find(v=>v.startsWith(cookie+'='));
      const session=bearer?accounts.session(bearer[1],'mac'):accounts.session(webCookie?.slice(cookie.length+1),'web');
      if(req.method==='GET' && route==='/api/account') return json(accounts.account(session));
      if(req.method==='GET' && route==='/api/devices') {
        accounts.current(session);return json(accounts.db.prepare('SELECT device,kind,authenticated,expires,(device=?) AS current FROM sessions WHERE user=? AND expires>? ORDER BY authenticated DESC').all(session.device,session.user,accounts.clock()));
      }
      if(req.method==='GET' && route.startsWith('/api/avatar/')){
        accounts.current(session);
        const id=route.slice('/api/avatar/'.length);
        const shared=accounts.db.prepare('SELECT 1 FROM members a JOIN members b ON a.workspace=b.workspace WHERE a.user=? AND b.user=?').get(session.user,id);
        requireValue(id===session.user || shared,404,'Unknown avatar.');
        const row=accounts.db.prepare('SELECT avatar FROM users WHERE id=?').get(id);
        requireValue(row?.avatar,404,'Unknown avatar.');res.writeHead(200,{'Content-Type':'image/png'});res.end(row.avatar);return;
      }
      requireValue(req.method==='POST' && route.startsWith('/api/'),404,'Unknown workspace action.');
      const exchange=route==='/api/app/exchange';
      if(!exchange && !bearer) requireValue(req.headers.origin===origin,403,'Open this action in Dialogue.');
      else requireValue(!req.headers.origin || req.headers.origin===origin,403,'Unknown workspace origin.');
      const address=behindProxy && isIP(req.headers['x-real-ip']||'') ? req.headers['x-real-ip'] : req.socket.remoteAddress;
      accounts.limit(address || 'local');
      const body=await readBody(req);
      if(route==='/api/admission/prepare'){
        const grant=accounts.lookup(body.token,'admit');
        res.setHeader('Set-Cookie',admissionHeader(body.token,Math.max(1,Math.floor((grant.expires-accounts.clock())/1000))));
        return json({});
      }
      const permit=(req.headers.cookie||'').split(';').map(v=>v.trim()).find(v=>v.startsWith(admissionCookie+'='))?.slice(admissionCookie.length+1);
      if(route==='/api/admission/check'){accounts.lookup(permit,'admit');return json({});}
      if(route==='/api/auth/register/start' && ['team','solo'].includes(body.kind) && !body.token) body.token=permit;
      if(route==='/api/workspace/create')return json(accounts.createForAccount(session,body.workspace,permit));
      if(route==='/api/workspace/select')return json(accounts.select(accounts.current(session),body.workspace));
      if(route==='/api/setup/recovery-code')return json(accounts.recoveryCode(session));
      if(route==='/api/setup/confirm')return json(accounts.confirmRecovery(session,body.code));
      if(route==='/api/auth/register/start') return json(await accounts.beginRegistration(body,session));
      if(route==='/api/auth/login/start') return json(await accounts.beginSignIn(session,body.testSpare===true,body.reauthenticate===true));
      if(route==='/api/auth/register/finish'||route==='/api/auth/login/finish'){
        const result=route.includes('/register/')?await accounts.finishRegistration(body,session):await accounts.signIn(body,session);
        if(result.session) {
          res.setHeader('Set-Cookie',sessionCookie(result.session));
          return json(accounts.account(accounts.session(result.session,'web')));
        }
        return json(result);
      }
      if(route==='/api/invite/prepare' || route==='/api/invite/resume'){
        const now=accounts.clock();
        for(const [id,item] of preparedInvites)if(item.expires<=now)preparedInvites.delete(id);
        const cookieValue=(req.headers.cookie||'').split(';').map(v=>v.trim()).find(v=>v.startsWith(inviteBrowserCookie+'='))?.slice(inviteBrowserCookie.length+1);
        if(route==='/api/invite/prepare'){
          const preview=accounts.previewInvite(body.token), name=typeof body.name==='string'?body.name.trim():'';
          requireValue(name.length<=80,400,'Enter a shorter name.');
          requireValue(preparedInvites.size<512,429,'Try opening the invitation again in a few minutes.');
          const id=token(), browser=/^[\w-]{43}$/.test(cookieValue||'')?cookieValue:token();
          preparedInvites.set(id,{browser,invite:body.token,name,user:session?.user,expires:Math.min(preview.expires,now+600000)});
          res.setHeader('Set-Cookie',inviteBrowserCookie+'='+browser+'; Path=/; HttpOnly; SameSite=Strict; Max-Age=600'+(secure?'; Secure':''));
          return json({id});
        }
        const item=preparedInvites.get(body.id);
        requireValue(item && item.browser===cookieValue,410,'Open the invitation in the browser Dialogue uses, or paste the original invitation link here.');
        requireValue(!item.user || item.user===session?.user,409,'The browser account changed. Reopen your invitation to choose the intended account.');
        const preview=accounts.previewInvite(item.invite);
        return json({...preview,token:item.invite,name:item.name});
      }
      if(route==='/api/invite/preview') return json(accounts.previewInvite(body.token));
      if(route==='/api/invite/join'){
        if(body.expectedUser)requireValue(session?.user===body.expectedUser,409,'The account changed. Reopen the invitation.');
        return json(accounts.join(session,body.token));
      }
      if(route==='/api/app/code') return json(accounts.issueCode(session,body));
      if(exchange) return json({token:accounts.exchange(body)});
      accounts.current(session);
      if(route==='/api/logout'){
        accounts.db.prepare('DELETE FROM sessions WHERE hash=?').run(session.hash);
        res.setHeader('Set-Cookie',sessionCookie(''));return json({});
      }
      if(route==='/api/profile'){
        const name=typeof body.name==='string'?body.name.trim():'';
        requireValue(name.length>0 && name.length<=80,400,'Enter a display name of up to 80 characters.');
        accounts.db.prepare('UPDATE users SET name=? WHERE id=?').run(name,session.user);return json(accounts.account(session));
      }
      if(route==='/api/avatar'){
        const avatar=body.png===null?null:avatarPNG(body.png);
        accounts.db.prepare('UPDATE users SET avatar=?,avatar_hash=? WHERE id=?').run(avatar,avatar?digest(avatar.toString('base64')):null,session.user);
        return json(accounts.account(session));
      }
      if(route==='/api/device/revoke'){accounts.revokeDevice(session,body.device);return json({});}
      if(route==='/api/recovery/eligible')return json(accounts.db.prepare('SELECT id,name FROM users WHERE recovery_admin=?').all(session.user));
      if(route==='/api/recovery/designate'){accounts.designate(session,body.id);return json({});}
      if(route==='/api/recovery/authorise')return json(accounts.recover(session,body.user));
      if(route==='/api/workspace/members')return json(accounts.members(session,body.workspace).map(person=>({...person,isSelf:person.id===session.user})));
      if(route==='/api/workspace/remove'){accounts.removeMember(session,body.workspace,body.user);return json({});}
      if(route==='/api/workspace/invitations')return json(accounts.invitations(session,body.workspace));
      if(route==='/api/workspace/invite')return json(accounts.invite(session,body.workspace));
      if(route==='/api/workspace/revoke'){accounts.revokeInvite(session,body.workspace,body.id);return json({});}
      throw new AccountError(404,'Unknown workspace action.');
    } catch(error) {
      json({error:error instanceof AccountError?error.message:'The workspace service could not complete this request.'},error instanceof AccountError?error.status:500);
    }
  });
  server.headersTimeout=10000;server.requestTimeout=15000;
  server.on('close',()=>accounts.close());
  return {server,accounts};
}
module.exports={createWorkspaceServer};
