const { AccountError } = require('./accounts.js');

function accountHttp({ accounts, localDesign = false, nativeApp = false, readJson, sendJson, onRevoke = () => {}, onRelease = async () => {} }) {
  if (nativeApp) accounts.db.exec('CREATE TABLE IF NOT EXISTS local_grid (user_id TEXT PRIMARY KEY, settings TEXT NOT NULL)');
  const finish = async (req, res, raw) => {
    const previous = accounts.identity(req);
    if (previous) { accounts.logout(previous); await onRevoke(previous.user.id, previous.session.hash); }
    res.setHeader('Set-Cookie', accounts.cookie(raw));
    sendJson(res, 200, { signedIn: true });
  };
  return async (req, res, url) => {
    const route = url.pathname;
    if (!route.startsWith('/api/auth/') && !route.startsWith('/api/account/')) return false;
    if (!['GET', 'HEAD'].includes(req.method)) accounts.checkOrigin(req);
    const body = () => readJson(req);
    const ip = req.socket.remoteAddress;
    if (route === '/api/auth/session' && req.method === 'GET') {
      const identity = accounts.identity(req);
      sendJson(res, 200, { user: identity?.user || null, workspace: identity?.workspace || null,
        development: !nativeApp && accounts.config.mode === 'development',
        ...(!nativeApp && accounts.config.mode === 'development' ? { developmentAccounts: accounts.members().map(m => localDesign ? {id:m.id,name:m.name} : { email: m.email, name: m.name }) } : {}) });
      return true;
    }
    if (route === '/api/auth/email/start' && req.method === 'POST') {
      sendJson(res, 200, await accounts.startEmail((await body()).email, ip)); return true;
    }
    if (route === '/api/auth/email/verify' && req.method === 'POST') {
      accounts.rate(`verify:${ip}`, 40);
      const { challengeId, code } = await body();
      const session = accounts.verifyEmail(challengeId, code);
      if (!session) throw new AccountError(400, 'That code is not valid. Please try again.');
      await finish(req, res, session); return true;
    }
    if (route === '/api/auth/passkey/options' && req.method === 'POST') {
      sendJson(res, 200, await accounts.authenticationOptions(ip)); return true;
    }
    if (route === '/api/auth/passkey/verify' && req.method === 'POST') {
      accounts.rate(`passkey-verify:${ip}`, 40);
      await finish(req, res, await accounts.authenticate(await body())); return true;
    }
    if (route === '/api/auth/development-session' && req.method === 'POST' && accounts.config.mode === 'development') {
      const person=await body();
      await finish(req, res, accounts.developmentSession(localDesign ? accounts.user(person.id || '')?.email : person.email)); return true;
    }
    const identity = accounts.requireIdentity(req);
    if (nativeApp && route === '/api/account/grid' && ['GET','PUT'].includes(req.method)) {
      const { gridSettings } = await import('../js/review-model.mjs');
      const id = identity.user.id;
      let grid;
      if (req.method === 'PUT') {
        grid = gridSettings((await readJson(req,2048)) || {});
        accounts.db.prepare('INSERT OR REPLACE INTO local_grid VALUES (?,?)').run(id,JSON.stringify(grid));
      } else {
        const saved = accounts.db.prepare('SELECT settings FROM local_grid WHERE user_id=?').get(id);
        grid = gridSettings(saved ? JSON.parse(saved.settings) : {});
      }
      sendJson(res,200,grid); return true;
    }
    if (route === '/api/auth/logout' && req.method === 'POST') {
      accounts.logout(identity); await onRevoke(identity.user.id, identity.session.hash);
      res.setHeader('Set-Cookie', accounts.cookie('', true)); sendJson(res, 200, { signedOut: true }); return true;
    }
    const avatarRoute = /^\/api\/account\/avatars\/([\w-]+)\.png$/.exec(route);
    if (avatarRoute && req.method === 'GET') {
      const row=accounts.member(avatarRoute[1]) && accounts.db.prepare('SELECT png,hash FROM avatars WHERE user_id=?').get(avatarRoute[1]);
      if (!row) throw new AccountError(404, 'This avatar is unavailable.');
      res.writeHead(200, { 'Content-Type':'image/png', 'Content-Length':row.png.length, 'Cache-Control':'private, no-cache', 'X-Content-Type-Options':'nosniff', 'Cross-Origin-Resource-Policy':'same-origin', ETag:'"'+row.hash+'"' });
      res.end(Buffer.from(row.png)); return true;
    }
    if (route === '/api/account/avatar' && req.method === 'PUT') {
      const png=require('./avatar.js').avatarPNG((await readJson(req, 400000)).png);
      const hash=require('node:crypto').createHash('sha256').update(png).digest('hex');
      accounts.db.prepare('INSERT OR REPLACE INTO avatars VALUES (?,?,?)').run(identity.user.id,png,hash);
      sendJson(res,200,{saved:true,avatarUrl:accounts.avatarUrl(identity.user.id)});return true;
    }
    if (route === '/api/account/avatar' && req.method === 'DELETE') {
      accounts.db.prepare('DELETE FROM avatars WHERE user_id=?').run(identity.user.id);sendJson(res,200,{saved:true,avatarUrl:null});return true;
    }
    if (route === '/api/account/profile' && req.method === 'PATCH') {
      const name = String((await body()).name || '').trim();
      if (!name || name.length > 80 || /[\u0000-\u001f]/.test(name)) throw new AccountError(400, 'Choose a name of 1–80 characters.');
      accounts.db.prepare('UPDATE users SET name=? WHERE id=?').run(name, identity.user.id);
      sendJson(res, 200, { saved: true }); return true;
    }
    if (route === '/api/account/members' && req.method === 'GET') {
      sendJson(res, 200, { members: accounts.members().map(user => accounts.publicUser(user)) }); return true;
    }
    if (route === '/api/account/members' && req.method === 'POST') {
      accounts.requireOwner(identity);
      const input = await body();
      const member = accounts.invite(input.email, input.name);
      // The invitation grants eligibility; the recipient verifies their own
      // email from the sign-in page. No unsolicited email is sent here.
      sendJson(res, 201, { member, signInUrl: accounts.config.origin }); return true;
    }
    const memberRoute = /^\/api\/account\/members\/([\w-]+)$/.exec(route);
    if (memberRoute && req.method === 'DELETE') {
      const copies = accounts.removeMember(identity, memberRoute[1]); await onRevoke(memberRoute[1], null, copies);
      sendJson(res, 200, { removed: true }); return true;
    }
    if (route === '/api/account/passkeys' && req.method === 'GET') {
      sendJson(res, 200, { passkeys: accounts.keys(identity.user.id) }); return true;
    }
    if (route === '/api/account/passkeys/options' && req.method === 'POST') {
      sendJson(res, 200, await accounts.registrationOptions(identity)); return true;
    }
    if (route === '/api/account/passkeys' && req.method === 'POST') {
      await accounts.register(identity, await body()); sendJson(res, 201, { saved: true }); return true;
    }
    const keyRoute = /^\/api\/account\/passkeys\/([\w-]+)$/.exec(route);
    if (keyRoute && req.method === 'DELETE') {
      accounts.removeKey(identity, keyRoute[1]); sendJson(res, 200, { removed: true }); return true;
    }
    if (route === '/api/account/editing' && req.method === 'GET') {
      const workingCopies = identity.workspace.role === 'owner'
        ? accounts.db.prepare('SELECT e.workspace_id AS id,u.name AS editorName FROM editors e JOIN users u ON u.id=e.user_id').all()
        : accounts.db.prepare('SELECT workspace_id AS id FROM editors WHERE user_id=?').all(identity.user.id);
      sendJson(res, 200, { workingCopies }); return true;
    }
    if (route === '/api/account/editing/release' && req.method === 'POST') {
      const id = (await body()).id;
      const editor = typeof id === 'string' && accounts.editor(id);
      if (!editor || (editor.id !== identity.user.id && identity.workspace.role !== 'owner')) throw new AccountError(403, 'This working copy belongs to another editor.');
      await onRelease(id, editor.id);
      sendJson(res, 200, { released: true }); return true;
    }
    throw new AccountError(404, 'Account action not found.');
  };
}
module.exports = { accountHttp };
