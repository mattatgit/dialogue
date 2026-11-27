// Finder launches this in the pinned development shell. The foreground Terminal
// owns its child through IPC. Closing Terminal also closes the server's IPC lease.
const fs = require('node:fs/promises');
const path = require('node:path');
const { parseEnv, promisify } = require('node:util');
const { randomUUID } = require('node:crypto');
const { fork, execFile } = require('node:child_process');
const { createInterface } = require('node:readline');
const { setTimeout: delay } = require('node:timers/promises');
const { accountConfig } = require('../server/accounts');
const { workerConfig } = require('../server/workers');
const exec = promisify(execFile);

async function health(origin) {
  try {
    const response = await fetch(origin + '/api/health', { redirect:'manual', signal:AbortSignal.timeout(900) });
    await response.body?.cancel();
    return { id: response.ok && response.headers.get('x-dialogue-instance') };
  } catch (error) {
    const cause=error.cause;
    if (cause?.code === 'ECONNREFUSED' || cause?.errors?.every(e=>e.code==='ECONNREFUSED')) return null;
    throw Error('The configured address did not answer the readiness check. Check the profile and try again.');
  }
}

async function openBrowser(origin) {
  console.log(origin);
  if (process.env.OPEN === '0' || process.env.SSH_CONNECTION || process.env.SSH_TTY) return;
  try { await exec('/usr/bin/open', [origin]); }
  catch { console.log('Open the address above in your browser.'); }
}

async function launch(file) {
  const profile = parseEnv(await fs.readFile(file,'utf8'));
  if (process.platform !== 'darwin' || profile.DIALOGUE_MODE !== 'development' || profile.DIALOGUE_WORKER_MODE !== 'macos-trusted')
    throw Error('Choose a local macOS profile with trusted workers enabled.');
  for (const key of ['DIALOGUE_DATA','HOME']) {
    if (!path.isAbsolute(profile[key] || '') || !(await fs.stat(profile[key])).isDirectory())
      throw Error('The profile needs an existing absolute directory for '+key+'.');
  }
  if (process.env.SSH_CONNECTION || process.env.SSH_TTY) profile.DIALOGUE_CHATGPT_LOGIN_METHOD = 'device';
  const config = accountConfig(profile);
  workerConfig(profile);
  const origin = config.origin, url = new URL(origin);
  if (url.protocol !== 'http:' || Number(url.port || 80) !== Number(profile.PORT || 4173))
    throw Error('Set the profile origin and server port to the same local HTTP address.');
  const marker = path.join(profile.DIALOGUE_DATA,'launcher-instance');
  const existing = await health(origin);
  if (existing) {
    const recorded = await fs.readFile(marker,'utf8').catch(error=>{if(error.code !== 'ENOENT')throw error;return '';});
    if (recorded && existing.id === recorded) {
      console.log('Dialogue is already running. Use its original window to quit.');
      return openBrowser(origin);
    }
    throw Error('The address is already in use. If the previous Dialogue build is running, quit it in its original window and double-click Start Dialogue again.');
  }

  const id = randomUUID();
  const child = fork(path.resolve(__dirname,'../server.js'),[],{
    cwd:path.resolve(__dirname,'..'), env:{...profile, PATH:process.env.PATH, DIALOGUE_LAUNCH_ID:id},
    stdio:['ignore','inherit','inherit','ipc']
  });
  const exited = new Promise((resolve,reject)=>{child.once('exit',resolve);child.once('error',reject);});
  const quit = () => { if (child.connected) child.disconnect(); };
  const signals=['SIGINT','SIGTERM','SIGHUP'];
  for (const signal of signals) process.on(signal,quit);
  let input;
  try {
    const deadline = Date.now()+30000;
    while ((await health(origin))?.id !== id) {
      if (child.exitCode !== null || child.signalCode) throw Error('Dialogue stopped during startup. See the message above.');
      if (Date.now() >= deadline) throw Error('Dialogue did not become ready within 30 seconds.');
      await Promise.race([delay(150),exited]);
    }
    const temp = marker+'.'+id;
    await fs.writeFile(temp,id,{flag:'wx',mode:0o600});
    await fs.rename(temp,marker);
    console.log('Press Return in this window to quit Dialogue.');
    input=createInterface({input:process.stdin});
    input.once('line',quit);
    input.once('close',quit);
    await openBrowser(origin);
    if ((await exited) !== 0) throw Error('Dialogue stopped unexpectedly. Double-click Start Dialogue to reopen it.');
  } finally {
    quit();
    input?.close();
    for(const signal of signals)process.off(signal,quit);
  }
}

launch(process.argv[2]).catch(error=>{console.error(error.message);process.exitCode=1;});
