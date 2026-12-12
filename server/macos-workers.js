// Trusted projects run as the logged-in Mac user. launchd owns each worker group.
const fs = require('node:fs');
const path = require('node:path');
const { spawn, execFile, execFileSync } = require('node:child_process');
const { promisify } = require('node:util');
const { DatabaseSync } = require('node:sqlite');
const { WorkerError } = require('./workers.js');
const exec = promisify(execFile);
const python = process.env.DIALOGUE_NATIVE_VERSION ? path.resolve(__dirname, '../../Runtime/python/bin/python3') : '/usr/bin/python3';
const helper = path.join(__dirname, 'macos_worker.py');
const helperEnv = { PATH: '/usr/bin:/bin', LANG: 'C' };

function trustedSources(env, platform) {
  if (!['development','test'].includes(env.DIALOGUE_MODE) || platform !== 'darwin' || !['localhost','127.0.0.1','::1'].includes(env.HOST || '127.0.0.1') ||
      !['localhost','127.0.0.1','[::1]'].includes(new URL(env.DIALOGUE_ORIGIN || 'http://localhost').hostname)) {
    throw Error('Trusted Mac workers require explicit development/test mode on macOS and a loopback server and origin.');
  }
  let sources;
  try { sources = JSON.parse(env.DIALOGUE_MAC_TRUSTED_REPOS || 'null'); } catch {}
  if (!Array.isArray(sources) || (!sources.length && env.DIALOGUE_LOCAL_V2 !== '1') || !sources.every(s => typeof s === 'string' && s.trim() === s &&
      (path.isAbsolute(s) || /^https:\/\/[^\s]+$/.test(s) || /^git@[^:\s]+:[^\s]+$/.test(s)) && !s.includes('*'))) {
    throw Error('Set DIALOGUE_MAC_TRUSTED_REPOS to a JSON array of exact trusted repository paths or URLs.');
  }
  return new Set(sources);
}

class MacWorkers {
  constructor(dataRoot, sources) {
    this.data = dataRoot;
    this.sources = sources;
  }
  // Admission receipts are device-local, outside all project trees and their
  // Git histories. Bind the exact generated origin to its filesystem identity.
  admissionFile(source) {
    const base = path.join(this.data, 'local-origins');
    if (path.dirname(source) !== base || !/^build-[0-9a-f-]{36}\.git$/.test(path.basename(source))) return null;
    return path.join(this.root, 'admissions', path.basename(source)+'.json');
  }
  localSourceRevision(source) {
    // Stage 2 origins are local immutable seeds. All edits live in a separate mirror.
    const ref = path.join(source, 'refs', 'heads', 'main');
    let sha;
    try {
      if (fs.realpathSync(ref) !== ref) throw new Error('Linked seed ref');
      sha = fs.readFileSync(ref, 'utf8').trim();
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      sha = execFileSync('git', ['--git-dir', source, 'rev-parse', '--verify', 'refs/heads/main^{commit}'],
        {encoding:'utf8', env:{PATH:process.env.PATH, GIT_CONFIG_GLOBAL:'/dev/null', GIT_CONFIG_NOSYSTEM:'1'}, timeout:2000}).trim();
    }
    if (!/^[0-9a-f]{40}$/.test(sha)) throw new WorkerError('Invalid local seed revision.',403);
    return sha;
  }
  admitted(source) {
    const file = this.admissionFile(source);
    if (!file) return false;
    try {
      if (fs.realpathSync(file) !== file || fs.realpathSync(source) !== source) return false;
      const stat = fs.statSync(source,{bigint:true});
      const receipt = JSON.parse(fs.readFileSync(file,'utf8'));
      return stat.isDirectory() && receipt.source === source && receipt.dev === String(stat.dev) && receipt.ino === String(stat.ino) && receipt.revision === this.localSourceRevision(source);
    } catch { return false; }
  }
  admitLocalOrigin(source, expectedRevision) {
    const file = this.admissionFile(source);
    if (!file || fs.realpathSync(source) !== source) throw new WorkerError('Invalid local project origin.',403);
    const stat = fs.statSync(source,{bigint:true});
    if (!stat.isDirectory()) throw new WorkerError('Invalid local project origin.',403);
    const revision = this.localSourceRevision(source);
    if (revision !== expectedRevision) throw new WorkerError('The source changed. Duplicate its verified revision again to review it.',403);
    fs.mkdirSync(path.dirname(file),{recursive:true, mode:0o700});
    fs.writeFileSync(file,JSON.stringify({source,revision,dev:String(stat.dev),ino:String(stat.ino)}),{mode:0o600, flag:'wx'});
  }
  requireSource(source) {
    if ((!this.sources.has(source) && !this.admitted(source)) || (path.isAbsolute(source) && (!fs.existsSync(source) || fs.realpathSync(source) !== source))) {
      throw new WorkerError('This repository requires explicit local trust before Dialogue can open it.', 403);
    }
  }
  async checkMirror(mirror, expectedSource) {
    const config = path.join(mirror, 'config');
    if (fs.realpathSync(config) !== config) throw new WorkerError('The repository mirror must use its own Git configuration.', 403);
    const { stdout } = await exec('git', ['config', '--null', '--file', config, '--get-all', 'remote.origin.url']);
    const origins = stdout.split('\0');
    if (origins.length !== 2 || origins[1]) throw new WorkerError('The mirror must have exactly one trusted repository origin.', 403);
    const source = origins[0];
    if (this.admissionFile(source) && path.basename(source) !== path.basename(mirror)) throw new WorkerError('The local seed belongs to a different project.',403);
    this.requireSource(source);
    if (expectedSource && source !== expectedSource) throw new WorkerError('The existing working copy belongs to a different repository.', 409);
  }
  async admit(kind, options, policy) {
    const cwd = fs.realpathSync(options.cwd);
    if (['browser','provider','control'].includes(kind)) {
      // Service helpers have app-selected binaries and private scratch directories.
      for (const dir of [path.resolve(options.cwd), cwd]) {
        const area = path.relative(this.data, dir).split(path.sep)[0];
        if (['workspaces','setup','repos'].includes(area)) throw new WorkerError('Service helpers cannot run inside a project.', 403);
      }
      return;
    }
    const work = path.resolve(policy.sourceRoot || policy.workspaceRoot || options.cwd);
    if (work !== fs.realpathSync(work) || cwd !== path.resolve(options.cwd)) throw new WorkerError('The working copy must use its canonical directory.', 403);
    if (policy.sourceRoot) {
      if (kind !== 'agent' || !policy.readOnlyWorkspace || path.dirname(cwd) !== path.join(this.data,'workspaces','.read-only')) throw Error('Invalid discussion directory.');
    } else if (cwd !== work && !cwd.startsWith(work + path.sep)) throw Error('Worker directory is outside the working copy.');
    const [area, slug, ref, ...tail] = path.relative(this.data, work).split(path.sep);
    if (!['workspaces','setup'].includes(area) || !slug || !ref || tail.length) throw Error('A trusted Mac worker requires a Dialogue working copy.');
    const gitfile = path.join(work,'.git');
    if (!fs.lstatSync(gitfile).isFile()) throw Error('Expected a linked working copy.');
    const entry = /^gitdir: ([^\r\n]+)$/.exec(fs.readFileSync(gitfile, 'utf8').trimEnd());
    const mirror = path.join(this.data, 'repos', slug + '.git');
    const gitdir = entry && fs.realpathSync(path.resolve(work, entry[1]));
    if (!gitdir || path.dirname(gitdir) !== path.join(mirror, 'worktrees') ||
        fs.realpathSync(fs.readFileSync(path.join(gitdir,'gitdir'),'utf8').trimEnd()) !== gitfile) throw Error('Working copy is outside its registered mirror.');
    const common = fs.readFileSync(path.join(gitdir, 'commondir'), 'utf8').trimEnd();
    if (fs.realpathSync(path.resolve(gitdir, common)) !== mirror) throw new WorkerError('Git points to a different repository mirror.', 403);
    await this.checkMirror(mirror);
  }
  claim() {
    if (this.lock) return;
    this.data = fs.realpathSync(this.data);
    this.root = path.join(this.data, 'workers', 'macos');
    fs.mkdirSync(this.root, { recursive: true, mode: 0o700 });
    const st = fs.lstatSync(this.root);
    if (fs.realpathSync(this.root) !== this.root || st.uid !== process.getuid() || st.mode & 0o077) throw Error('Mac worker registry must be a private owned directory.');
    // SQLite releases this exclusive application lease in the kernel on death.
    this.lock = new DatabaseSync(path.join(this.root, 'instance.sqlite'));
    try {
      this.lock.exec('BEGIN IMMEDIATE');
    } catch (error) { this.close(); throw error; }
  }
  async start() {
    this.claim();
    try { await this.invoke('recover'); }
    catch (error) { this.close(); throw error; }
  }
  invoke(role, ...args) {
    return exec(python, ['-I','-B',helper,role,this.root,...args], {env:helperEnv, timeout:12000});
  }
  spawn(bin,args,options,id,background) {
    if (background) {
      args = ['-f', path.join(__dirname, 'mac-background.sb'), bin, ...args];
      bin = '/usr/bin/sandbox-exec';
    }
    const io = Array.isArray(options.stdio) ? [...options.stdio] : Array(3).fill(options.stdio || 'pipe');
    const leaseIndex = io.length;
    const request = JSON.stringify({bin,args,cwd:options.cwd,env:options.env || process.env}) + '\n';
    if (Buffer.byteLength(request) > 8 * 1024 * 1024) throw new WorkerError('The Mac worker request exceeds 8 MiB.');
    const job = path.join(this.root,id);
    fs.mkdirSync(job, {mode:0o700});
    const child = spawn(python, ['-I','-B',helper,'bridge',this.root,id,String(leaseIndex)], {env:helperEnv, stdio:[...io,'pipe'], detached:true});
    const lease = child.stdio[leaseIndex];
    lease.on('error', () => {}); // A closing owner can race cancellation.
    lease.write(request);
    child.workerStop = () => { child.workerClosing = true; lease.destroy(); };
    child.verifyMacRelease = async () => {
      lease.destroy();
      if (fs.existsSync(job)) await this.invoke('recover',id);
    };
    return child;
  }
  close() { this.lock?.close(); this.lock = null; }
}
module.exports = { MacWorkers, trustedSources };
