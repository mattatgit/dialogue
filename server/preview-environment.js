const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash } = require('node:crypto');

// Application-owned directories, outside all working copies. OMP profiles,
// inherited npm settings, shells and provider tokens belong to other jobs.
async function previewEnvironment(runner) {
  const key = createHash('sha256')
    .update(runner.attribution?.build || runner.attribution?.project || (await fs.realpath(runner.dir)))
    .digest('hex');
  const storage = await fs.realpath(runner.runtime?.dataRoot || runner.stampDir);
  const base = runner.runtime?.dataRoot
    ? path.join(storage, 'workers', 'preview-homes')
    : path.join(storage, 'homes');
  const home = path.join(base, key);
  const tmp = path.join(home, 'tmp');
  await fs.mkdir(base, { recursive: true, mode: 0o700 });
  if ((await fs.realpath(base)) !== base)
    throw Error('The preview worker home cannot use a linked directory.');
  for (const dir of [home, tmp]) {
    await fs.mkdir(dir, { mode: 0o700 }).catch((error) => {
      if (error.code !== 'EEXIST') throw error;
    });
    const named = await fs.lstat(dir);
    if (
      !named.isDirectory() ||
      named.mode & 0o077 ||
      path.join(await fs.realpath(base), path.relative(base, dir)) !== (await fs.realpath(dir))
    )
      throw Error('The preview worker home must be a private directory.');
  }
  const env = {};
  for (const key of ['PATH', 'LANG', 'LC_ALL', 'LC_CTYPE', 'TZ', 'NIX_SSL_CERT_FILE']) {
    const value = runner.env[key] ?? process.env[key];
    if (value) env[key] = value;
  }
  return {
    ...env,
    HOME: home,
    TMPDIR: tmp,
    XDG_CONFIG_HOME: path.join(home, '.config'),
    XDG_CACHE_HOME: path.join(home, '.cache'),
    npm_config_userconfig: '/dev/null',
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_TERMINAL_PROMPT: '0',
    BROWSER: 'none',
    CI: '1',
    FORCE_COLOR: '0'
  };
}
module.exports = { previewEnvironment };
