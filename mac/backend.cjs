// Owned by the AppKit window. Only the private stdout pipe carries the first session.
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const { once } = require('node:events');

async function launch() {
  const [support, version, ownerName, workspaceName, memberCount, workspaceRole, accountProfile] = process.argv.slice(2);
  if (process.platform !== 'darwin' || !path.isAbsolute(support || '') || !/^\d+\.\d+\.\d+$/.test(version))
    throw Error('Invalid Mac application profile.');
  const runtime = path.resolve(__dirname, '../../Runtime');
  // The authenticated Mac host supplies the original local profile. Workspaces keep
  // separate project data, while the same designer keeps their model connection.
  const profile = accountProfile || support;
  if (profile !== support && (path.dirname(support) !== path.join(profile,'workspaces') || !/^[A-Za-z0-9_-]{43}$/.test(path.basename(support))))
    throw Error('Invalid workspace profile.');
  const data = path.join(support, 'data'), home = path.join(profile, 'home');
  for (const dir of [support, data, home]) fs.mkdirSync(dir, {recursive:true, mode:0o700});
  const probe = net.createServer();
  probe.listen(0, '127.0.0.1');
  await once(probe, 'listening');
  const port = probe.address().port;
  await new Promise(resolve => probe.close(resolve));
  // No development-shell paths, provider keys, profiles or credential socket are inherited.
  Object.assign(process.env, {
    PATH: [path.join(runtime,'node/bin'),path.join(runtime,'bin'),path.join(runtime,'git/bin'),'/usr/bin','/bin','/usr/sbin','/sbin'].join(':'),
    ...(workspaceName && {DIALOGUE_PILOT_NAME:workspaceName,DIALOGUE_PILOT_MEMBERS:memberCount,DIALOGUE_PILOT_ROLE:workspaceRole,DIALOGUE_PILOT_MODEL_DIRECTORY:path.join(profile,'data')}),
    HOME: home, DIALOGUE_DATA:data, HOST:'127.0.0.1', PORT:String(port),
    DIALOGUE_ORIGIN:'http://127.0.0.1:'+port, DIALOGUE_MODE:'development',
    DIALOGUE_LOCAL_V2:'1', DIALOGUE_WORKER_MODE:'macos-trusted', DIALOGUE_MAC_TRUSTED_REPOS:'[]',
    DIALOGUE_OWNER_NAME:ownerName || 'Designer', DIALOGUE_NATIVE_VERSION:version,
    DIALOGUE_OMP:path.join(runtime,'bin/omp'),
    DIALOGUE_CHROMIUM:path.join(runtime,'chromium/chrome-headless-shell'),
    GIT_CONFIG_GLOBAL:'/dev/null', GIT_CONFIG_NOSYSTEM:'1'
  });
  // Reserve stdout for the private handshake; operational logs go to stderr.
  console.log = console.error;
  require('../server.js');
}
launch().catch(error=>{console.error(error.message);process.exitCode=1;});
