// Keeps omp signed in to a model provider without a terminal. Three jobs:
// the readiness check other code gates on (`omp token` presence check, then
// a live `omp -p` probe), the model selection every omp spawn shares, and
// the web sign-in flow driven over `omp --mode rpc` (the same machinery as
// omp's `/login`, so credentials land where omp expects them: agent.db).
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { spawnWorker, killWorker } = require('./workers.js');

const OMP_BIN = process.env.DIALOGUE_OMP || 'omp';
const PROBE_TIMEOUT_MS = 60 * 1000;
const READY_TTL_MS = 10 * 60 * 1000;
const RPC_START_TIMEOUT_MS = 30 * 1000;
const RPC_CALL_TIMEOUT_MS = 30 * 1000;
const LOGIN_TIMEOUT_MS = 10 * 60 * 1000;
const PROBE_PROMPT = 'Reply with exactly: OK';
const launchBrowser = promisify(execFile);
const openDefaultBrowser = (url, signal) =>
  launchBrowser('/usr/bin/open', [url], { signal, timeout: 10000 });

const CODEX_DEVICE = 'openai-codex-device';
function publicLoginProviders(providers, localBrowser = false, directBrowser = false) {
  const available = providers.filter(p => p.available !== false);
  const device = available.some(p => p.id === CODEX_DEVICE);
  const unique = new Map();
  for (const provider of available) {
    const previous = unique.get(provider.id);
    unique.set(provider.id, { ...provider, authenticated: Boolean(provider.authenticated || previous?.authenticated) });
  }
  return [...unique.values()].filter(p => p.id !== CODEX_DEVICE).map(({ id, name, authenticated }) => ({
    id, name: id === 'openai-codex' ? 'ChatGPT' : name, authenticated: Boolean(authenticated),
    ...(id === 'openai-codex' ? { loginMethods: device && !directBrowser ? (localBrowser ? ['browser', 'device'] : ['device', 'browser']) : ['browser'] } : {})
  }));
}
function loginURL(value) {
  try {
    const url = new URL(value);
    if (url.username || url.password || !(url.protocol === 'https:' || url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))) return null;
    return url.href;
  } catch { return null; }
}
// Chat models worth picking first when a fresh sign-in cannot serve the
// current selection.
const MODEL_PREFERENCE = [/opus/i, /sonnet/i, /gpt-5/i, /gemini.*pro/i, /claude/i, /gpt/i];

class AgentAuthError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function configDefaultModel(configPath) {
  const text = fs.readFileSync(configPath, 'utf8');
  const match = /^modelRoles:[^\n]*\n(?:[ \t]+[^\n]*\n)*?[ \t]+default:[ \t]*([^\s#]+)/m.exec(text);
  return match ? match[1] : null;
}

function isModelId(value) {
  return typeof value === 'string' && /^[\w.-]+\/[\w./:-]+$/.test(value);
}

// Turn `omp -p` output into the reason a designer needs to act on.
function classifyFailure(text, timedOut) {
  if (timedOut) return ['unreachable', 'The model did not answer within a minute.'];
  if (/No models available|No API key/i.test(text)) return ['not-connected', 'No sign-in for this model yet.'];
  if (/\b401\b|\b403\b|invalid|unauthorized/i.test(text)) return ['rejected', 'The provider rejected the sign-in. Sign in again.'];
  if (/\b402\b|\b429\b|usage limit|quota|rate limit|insufficient/i.test(text)) return ['quota', 'The provider reports the account is out of credit or over its limit.'];
  if (/ECONNREFUSED|ENOTFOUND|fetch failed|timeout|timed out|network/i.test(text)) return ['unreachable', 'The provider could not be reached.'];
  return ['unknown', 'The model did not answer as expected.'];
}

function lastLines(text, count = 6) {
  return text.trim().split('\n').filter((line) => line.trim() && line.trim() !== 'Working...').slice(-count).join('\n');
}

// One `omp --mode rpc` child: JSON lines in and out.
class RpcChild {
  constructor(child) {
    this.child = child;
    this.frameHandlers = new Set();
    this.pending = new Map();
    this.nextId = 1;
    this.stderr = '';
    this.exited = new Promise((resolve) => {
      this.child.on('exit', (code) => resolve(code));
      this.child.on('error', () => resolve(-1));
    });
    this.child.stderr.on('data', (chunk) => { this.stderr = (this.stderr + chunk).slice(-4000); });
    this.ready = new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('omp did not start in time.')), RPC_START_TIMEOUT_MS);
      this.frameHandlers.add((frame) => {
        if (frame.type !== 'ready') return;
        clearTimeout(timer);
        resolve();
      });
      this.exited.then(() => {
        clearTimeout(timer);
        reject(new Error(lastLines(this.stderr) || 'omp exited before it was ready.'));
      });
    });
    this.ready.catch(() => {});
    const receive = (line) => {
      let frame;
      try {
        frame = JSON.parse(line);
      } catch {
        return;
      }
      if (frame.type === 'extension_ui_request' && frame.method === 'setStatus' && frame.statusKey === 'dialogue-model-catalogue') {
        try {
          const states = Object.entries(JSON.parse(frame.statusText));
          this.catalogueStates = Object.fromEntries(states.filter(([provider, state]) =>
            /^[\w.-]+$/.test(provider) && ['failed', 'stale', 'online', 'cached'].includes(state)));
        } catch { /* Older runtimes can omit discovery status. */ }
      }
      if (frame.type === 'response' && this.pending.has(frame.id)) {
        const { resolve, timer } = this.pending.get(frame.id);
        this.pending.delete(frame.id);
        clearTimeout(timer);
        resolve(frame);
      }
      for (const handler of this.frameHandlers) handler(frame);
    };
    // readline buffers an unterminated line without a limit. A worker must
    // not be able to exhaust the trusted parent's memory through its pipe.
    let partial = '', received = 0, oversized = false;
    this.child.stdout.setEncoding('utf8');
    this.child.stdout.on('data', chunk => {
      if (oversized) return;
      received += Buffer.byteLength(chunk);
      partial += chunk;
      let newline;
      while ((newline = partial.indexOf('\n')) >= 0 && newline <= 1024 * 1024) {
        receive(partial.slice(0, newline)); partial = partial.slice(newline + 1);
      }
      if (partial.length > 1024 * 1024 || received > 16 * 1024 * 1024) {
        oversized = true; partial = '';
        this.stderr = 'omp returned an oversized response.';
        this.kill();
      }
    });
    this.exited.then(() => {
      for (const { reject, timer } of this.pending.values()) {
        clearTimeout(timer);
        reject(new Error('omp stopped unexpectedly.'));
      }
      this.pending.clear();
    });
  }

  onFrame(handler) {
    this.frameHandlers.add(handler);
  }

  send(frame) {
    if (this.child.exitCode !== null || this.child.stdin.destroyed) return;
    this.child.stdin.write(`${JSON.stringify(frame)}\n`);
  }

  // Send a command and resolve with its response frame.
  call(command, timeoutMs = RPC_CALL_TIMEOUT_MS) {
    const id = String(this.nextId++);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`omp did not answer "${command.type}" in time.`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.send({ id, ...command });
    });
  }

  async request(command, timeoutMs) {
    const response = await this.call(command, timeoutMs);
    if (!response.success) throw new Error(response.error || `omp could not ${command.type}.`);
    return response.data;
  }

  close() {
    if (this.child.exitCode !== null) return;
    this.child.stdin.end();
    const timer = setTimeout(() => killWorker(this.child, 'SIGKILL'), 3000);
    this.exited.then(() => clearTimeout(timer));
  }

  kill() {
    if (this.child.exitCode === null) killWorker(this.child, 'SIGKILL');
  }
}

// A sign-in in progress: the rpc child, the prompt it is waiting on, and
// the SSE clients following along. Events are buffered so a client that
// connects after `open_url` was emitted still sees it.
class LoginSession {
  constructor(providerId, requestedMethod = 'auto') {
    this.id = randomUUID();
    this.providerId = providerId;
    this.requestedMethod = requestedMethod;
    this.method = 'browser';
    this.loginProviderId = providerId;
    this.events = [];
    this.clients = new Set();
    this.pendingInput = null;
    this.inputKind = null;
    this.signInURL = null;
    this.browserOpened = false;
    this.rpc = null;
    this.ended = false;
    this.timer = null;
    this.abort = new AbortController();
  }

  subscribe(res) {
    for (const entry of this.events) LoginSession.write(res, entry);
    if (this.ended) {
      res.end();
      return;
    }
    this.clients.add(res);
    res.on('close', () => this.clients.delete(res));
  }

  static write(res, { event, data }) {
    res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  }

  push(event, data) {
    if (this.ended) return;
    const entry = { event, data };
    this.events.push(entry);
    for (const res of this.clients) LoginSession.write(res, entry);
    if (event === 'done' || event === 'error') {
      this.result = { event, message: data.message };
      this.end();
    }
  }

  state() {
    return {
      id: this.id, provider: this.providerId,
      state: this.result?.event || 'pending',
      message: this.result?.message,
      canOpen: !this.ended && Boolean(this.signInURL) && !this.browserOpened,
      input: !this.ended ? this.inputKind : null
    };
  }

  answer(value) {
    if (!this.pendingInput) throw new AgentAuthError(409, 'Nothing to paste into right now.');
    const id = this.pendingInput;
    this.pendingInput = null;
    this.inputKind = null;
    this.rpc.send({ type: 'extension_ui_response', id, value });
  }

  end() {
    this.abort.abort();
    this.ended = true;
    clearTimeout(this.timer);
    this.rpc?.kill();
    this.signInURL = null;
    this.pendingInput = null;
    for (const res of this.clients) res.end();
    this.clients.clear();
  }
}

class AgentAuth extends EventEmitter {
  constructor({ dataRoot, appRoot, env = {}, runtime = null, localBrowser = false, directBrowser = false, openBrowser = openDefaultBrowser, loginTimeout = LOGIN_TIMEOUT_MS }) {
    super();
    this.dataRoot = dataRoot;
    this.environment = env;
    this.runtime = runtime;
    this.localBrowser = localBrowser || directBrowser;
    this.directBrowser = directBrowser;
    this.openBrowser = openBrowser;
    this.loginTimeout = loginTimeout;
    this.abort = new AbortController();
    this.configPath = path.join(appRoot, 'omp', 'config.yml');
    this.bootstrapPath = path.join(appRoot, 'omp', 'bootstrap-provider.js');
    this.settingsPath = path.join(dataRoot, 'agent.json');
    this.defaultModel = configDefaultModel(this.configPath);
    this.model = this.defaultModel;
    this.disconnected = false;
    this.connectedProvider = null;
    this.explicitConnection = false;
    this.changes = Promise.resolve();
    try {
      const saved = JSON.parse(fs.readFileSync(this.settingsPath, 'utf8'));
      if (isModelId(saved.model)) { this.model = saved.model; this.explicitConnection = true; }
      if (this.directBrowser && typeof saved.provider === 'string' && /^[\w.-]+$/.test(saved.provider)) {
        this.connectedProvider = saved.provider;
        this.model = isModelId(saved.model) && saved.model.split('/')[0] === saved.provider ? saved.model : null;
        this.explicitConnection = true;
      }
      this.disconnected = saved.disconnected === true;
    } catch {
      // no saved selection: use the config default
    }
    this.last = null;
    this.inflight = null;
    this.login = null;
  }

  status() {
    return this.last;
  }

  // Extra argv every omp spawn must include so terminals, probes and
  // sign-ins agree on the model.
  ompArgs(model = this.model) {
    return model && model !== this.defaultModel ? ['--model', model] : [];
  }

  ompEnv() {
    return { ...this.environment };
  }

  spawnEnv() {
    return { ...process.env, ...this.ompEnv() };
  }

  // Arguments shared by every headless omp run: the Dialogue overlay and no
  // project-derived extras, so the probe only measures the model.
  headlessArgs(model = this.model) {
    return ['--config', this.configPath, '--no-session', '--no-skills', '--no-rules', '--no-title', ...this.ompArgs(model)];
  }

  async check({ force = false, onValidation } = {}) {
    await this.changes?.catch(() => {});
    if (!force && this.last?.ready && Date.now() - Date.parse(this.last.checkedAt) < READY_TTL_MS) return this.last;
    if (!this.disconnected && this.model) onValidation?.();
    if (this.inflight) return this.inflight;
    this.inflight = this.probe()
      .then((result) => {
        const wasReady = Boolean(this.last?.ready);
        this.last = result;
        if (result.ready && !wasReady) this.emit('ready', result);
        return result;
      })
      .finally(() => {
        this.inflight = null;
      });
    return this.inflight;
  }

  noteRequestResult(model, readiness, connected) {
    if (!readiness?.ready || this.last !== readiness || this.model !== model || this.disconnected) return;
    this.last = connected
      ? { ...readiness, checkedAt: new Date().toISOString() }
      : { ready: false, reason: 'rejected', detail: 'Reconnect your model in Settings.', model, checkedAt: new Date().toISOString() };
  }

  // Run omp in an empty directory so no project `.env` leaks into the
  // measurement; only HOME-level configuration counts.
  async withEmptyCwd(fn) {
    const cwd = await fsp.mkdtemp(path.join(os.tmpdir(), 'dialogue-agent-'));
    try {
      return await fn(cwd);
    } finally {
      await fsp.rm(cwd, { recursive: true, force: true });
    }
  }

  async runOmp(args, { cwd, timeoutMs }) {
    const child = await spawnWorker(this.runtime, OMP_BIN, args, { cwd, env: this.spawnEnv(), stdio: ['ignore', 'pipe', 'pipe'] }, { kind: 'provider', home: this.ompEnv().HOME, signal: this.abort.signal });
    return new Promise((resolve) => {
      let stdout = '';
      let stderr = '';
      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        killWorker(child, 'SIGKILL');
      }, timeoutMs);
      child.stdout.on('data', (chunk) => { stdout = (stdout + chunk).slice(-65536); });
      child.stderr.on('data', (chunk) => { stderr = (stderr + chunk).slice(-65536); });
      child.on('error', (error) => {
        clearTimeout(timer);
        resolve({ code: -1, stdout, stderr: `${stderr}\n${error.message}`, timedOut });
      });
      child.on('close', (code) => {
        clearTimeout(timer);
        resolve({ code, stdout, stderr, timedOut });
      });
    }).then(async result => { await child.workerFinished; return result; });
  }

  async probe({ model = this.model, disconnected = this.disconnected, explicit = this.explicitConnection, catalogueVerified = false } = {}) {
    if (disconnected) return { ready:false, reason:'not-connected', detail:'Connect an LLM service to continue.', model:this.model, checkedAt:new Date().toISOString() };
    const checkedAt = () => new Date().toISOString();
    if (!model) return { ready: false, reason: 'unknown', detail: 'No model is configured.', model: null, checkedAt: checkedAt() };
    return this.withEmptyCwd(async (cwd) => {
      const provider = model.split('/')[0];
      const presence = await this.runOmp(['token', provider], { cwd, timeoutMs: PROBE_TIMEOUT_MS });
      if (presence.code !== 0) {
        if (explicit) return { ready:false, reason:'not-connected', detail:`Connect ${provider} again, or choose another service.`, model, checkedAt:checkedAt() };
        // A sign-in may have happened in omp outside Dialogue. Only switch
        // when one other provider has available models; never guess between accounts.
        let available = [];
        try {
          available = await this.models();
        } catch {
          // Keep the original "not connected" status if discovery is unavailable.
        }
        const providers = [...new Set(available.map((entry) => entry.provider).filter((id) => id !== provider))];
        const picked = providers.length === 1 ? AgentAuth.pickModel(available, providers[0]) : null;
        if (!isModelId(picked) || (await this.runOmp(['token', providers[0]], { cwd, timeoutMs: PROBE_TIMEOUT_MS })).code !== 0) {
          return { ready: false, reason: 'not-connected', detail: `No sign-in for ${provider} yet.`, model, checkedAt: checkedAt() };
        }
        await this.saveModel(picked);
        model = picked;
      }
      if (explicit && !catalogueVerified) {
        let available;
        try { available = await this.models(); }
        catch {
          return { ready:false, reason:'unreachable', detail:'Could not load the model list. Check the connection again in Settings.',
            model, checkedAt:checkedAt() };
        }
        if (!available.some(entry => entry.id === model)) {
          return { ready:false, reason:'model-unavailable', detail:'Your saved model is unavailable. Choose an available model in Settings.',
            model, checkedAt:checkedAt() };
        }
      }
      const probe = await this.runOmp(['-p', ...this.headlessArgs(model), '--tools', '', '-e',
        path.join(path.dirname(this.configPath), 'connection-probe.js'), PROBE_PROMPT], { cwd, timeoutMs: PROBE_TIMEOUT_MS });
      if (probe.code === 0 && /\bOK\b/.test(probe.stdout)) {
        return { ready: true, reason: null, detail: `${model} answered.`, model, checkedAt: checkedAt() };
      }
      const output = `${probe.stdout}\n${probe.stderr}`;
      const [reason, summary] = classifyFailure(output, probe.timedOut);
      const tail = lastLines(output);
      return { ready: false, reason, detail: tail ? `${summary}\n${tail}` : summary, model, checkedAt: checkedAt() };
    });
  }

  async saveModel(model) {
    if (model === this.model && !this.disconnected && this.explicitConnection) return;
    await this.writeSettings({model});
    this.model = model;
    this.connectedProvider = null;
    this.disconnected = false;
    this.explicitConnection = true;
    this.last = null;
    this.emit('model', model);
  }

  async writeSettings(value, current = () => true) {
    await fsp.mkdir(this.dataRoot,{recursive:true});
    const file=this.settingsPath+'.'+require('node:crypto').randomUUID()+'.tmp';
    try {
      await fsp.writeFile(file,JSON.stringify(value)+'\n',{mode:0o600,flag:'wx'});
      if (!current()) return false;
      // Commit after the final synchronous attempt check, with no cancellation
      // window between the check and the atomic rename.
      fs.renameSync(file,this.settingsPath);
      return true;
    }
    finally { fs.rmSync(file,{force:true}); }
  }
  change(task) {
    const next=(this.changes || Promise.resolve()).catch(()=>{}).then(task);
    this.changes=next; return next;
  }
  async setModel(model) {
    if (!isModelId(model)) throw new AgentAuthError(400, 'Choose a model as provider/model-id.');
    return this.change(async () => {
      await this.inflight?.catch(() => {});
      const available = await this.models();
      if (!available.some(entry => entry.id === model)) {
        throw new AgentAuthError(409, 'This model is unavailable for this connection. Reload Settings and choose an available model.');
      }
      // Verify the candidate in its own run before changing the active model.
      const status = await this.probe({ model, explicit: true, disconnected: false, catalogueVerified: true });
      if (!status.ready) {
        const reason = status.reason === 'rejected' ? 'The provider rejected this model.' : status.detail.split('\n')[0];
        throw new AgentAuthError(409, reason + ' Choose another model or retry.');
      }
      await this.saveModel(model);
      this.last = status;
      this.emit('ready', status);
      return status;
    });
  }
  async disconnect() {
    this.cancelLogin();
    return this.change(async()=>{
      await this.inflight?.catch(()=>{});
      await this.writeSettings({model:this.model,disconnected:true,...(this.connectedProvider && {provider:this.connectedProvider})});
      this.disconnected=true;
      this.last={ready:false,reason:'not-connected',detail:'Connect an LLM service to continue.',model:this.model,checkedAt:new Date().toISOString()};
      this.emit('model',this.model);return this.last;
    });
  }

  // A short-lived rpc child for catalog questions. The bootstrap provider
  // lets omp start before any real sign-in exists.
  async withRpc(fn) {
    return this.withEmptyCwd(async (cwd) => {
      const rpc = await this.rpcChild(cwd);
      try {
        await rpc.ready;
        return await fn(rpc);
      } finally {
        rpc.close();
        if (this.runtime?.mac) await rpc.child.workerFinished;
      }
    });
  }

  async rpcChild(cwd, signal = this.abort.signal) {
    const child = await spawnWorker(this.runtime, OMP_BIN, ['--mode', 'rpc', ...this.headlessArgs('dialogue-bootstrap/bootstrap'), '-e', this.bootstrapPath],
      { cwd, env: this.spawnEnv(), stdio: ['pipe', 'pipe', 'pipe'] }, { kind: 'provider', home: this.ompEnv().HOME, signal });
    return new RpcChild(child);
  }

  async providers() {
    const data = await this.withRpc((rpc) => rpc.request({ type: 'get_login_providers' }));
    const providers = publicLoginProviders(data.providers, this.localBrowser, this.directBrowser);
    if (this.directBrowser) this.lastProviders = providers;
    return providers;
  }

  static publicModels(models) {
    return models
      .filter(model => typeof model?.provider === 'string' && typeof model.id === 'string' && model.provider !== 'dialogue-bootstrap' && isModelId(`${model.provider}/${model.id}`)
        && (!model.kind || model.kind === 'chat') && !model.hidden && !['hide','hidden'].includes(model.visibility)
        && (!Array.isArray(model.outputModalities) || model.outputModalities.includes('text')))
      .map((model) => ({ id: `${model.provider}/${model.id}`, provider: model.provider, name: model.name || model.id }));
  }

  async models() {
    return (await this.catalogue()).models;
  }

  async catalogue() {
    return this.withRpc(async rpc => {
      const data = await rpc.request({ type: 'get_available_models' });
      return { models: AgentAuth.publicModels(data.models || []), discovery: rpc.catalogueStates || {} };
    });
  }

  async settingsCatalogue() {
    const provider = this.connectedProvider;
    const catalogue = await this.catalogue();
    if (provider && !this.model && !this.disconnected) {
      const picked = AgentAuth.pickModel(catalogue.models, provider);
      if (picked) await this.change(async () => {
        if (this.connectedProvider === provider && !this.model && !this.disconnected) await this.saveModel(picked);
      });
    }
    return catalogue;
  }

  static pickModel(models, providerId) {
    const candidates = models.filter((model) => model.provider === providerId);
    for (const pattern of MODEL_PREFERENCE) {
      const hit = candidates.find((model) => pattern.test(model.id));
      if (hit) return hit.id;
    }
    return candidates[0]?.id ?? null;
  }

  // Start a web sign-in for one provider. Only one runs at a time.
  async startLogin(providerId, method = 'auto') {
    if (typeof providerId !== 'string' || !providerId.trim()) throw new AgentAuthError(400, 'Choose a provider to sign in to.');
    if (!['auto', 'device', 'browser'].includes(method)) throw new AgentAuthError(400, 'Choose a valid sign-in method.');
    providerId = providerId.trim();
    if (providerId === CODEX_DEVICE) { providerId = 'openai-codex'; method = 'device'; }
    if (method === 'device' && providerId !== 'openai-codex') throw new AgentAuthError(400, 'Device sign-in is not supported for this service.');
    if (this.directBrowser) {
      if (method === 'device') throw new AgentAuthError(400, 'Choose browser sign-in in Dialogue.');
      if (this.login && !this.login.ended) {
        if (this.login.providerId === providerId) return this.login;
        throw new AgentAuthError(409, 'Finish or cancel the current sign-in first.');
      }
    }
    this.cancelLogin();
    const session = new LoginSession(providerId, method);
    this.login = session;
    session.timer = setTimeout(() => session.push('error', { message: 'Sign-in timed out.' }), this.loginTimeout);
    const running = this.runLogin(session);
    if (this.directBrowser) running.catch(() => session.push('error', { message: 'Sign-in could not be started.' }));
    else await running;
    return session;
  }

  async openSignIn(session) {
    if (!this.directBrowser || !session.state().canOpen) return;
    session.browserOpened = true;
    try { await this.openBrowser(session.signInURL, session.abort.signal); }
    catch { session.push('error', { message: 'Could not open your default browser.' }); }
  }

  async runLogin(session) {
    const cwd = await fsp.mkdtemp(path.join(os.tmpdir(), 'dialogue-login-'));
    let rpc;
    try { rpc = await this.rpcChild(cwd, AbortSignal.any([this.abort.signal, session.abort.signal])); }
    catch (error) { await fsp.rm(cwd, { recursive: true, force: true }); session.push('error', { message: 'The model connection could not be started. Please try again.' }); throw error; }
    if (session.ended) {
      rpc.kill(); await rpc.exited; await rpc.child.workerFinished;
      await fsp.rm(cwd, { recursive: true, force: true }); return;
    }
    session.rpc = rpc;
    rpc.exited.then(() => fsp.rm(cwd, { recursive: true, force: true }).catch(() => {}));
    rpc.onFrame((frame) => {
      if (frame.type !== 'extension_ui_request') return;
      switch (frame.method) {
        case 'open_url':
          if (!loginURL(frame.url)) { session.push('error', { message: 'The service returned an invalid sign-in address.' }); break; }
          // OMP can race its loopback listener against an optional paste prompt.
          // Only suppress that prompt when OMP advertised an actual local listener.
          if (this.localBrowser && session.method === 'browser' && (this.directBrowser || session.providerId === 'openai-codex')) {
            const redirect = loginURL(new URL(frame.url).searchParams.get('redirect_uri'));
            const launch = loginURL(frame.launchUrl);
            session.automaticCallback = Boolean(redirect && launch && new URL(redirect).protocol === 'http:'
              && new URL(redirect).origin === new URL(launch).origin);
          }
          if (this.directBrowser && !session.signInURL && !session.ended) session.signInURL = loginURL(frame.url);
          session.push('open_url', { url: loginURL(frame.url), method: session.method, automaticCallback: Boolean(session.automaticCallback),
            ...(frame.instructions ? { instructions: frame.instructions } : {}),
            ...(session.method === 'device' ? { userCode: /^Enter code:\s*([A-Z0-9-]{4,40})\s*$/i.exec(frame.instructions || '')?.[1] || null } : {}) });
          break;
        case 'notify':
          if (frame.message) session.push('progress', { message: frame.message });
          break;
        case 'input':
          if (session.automaticCallback && /paste.*(?:code|url|address)/i.test(frame.title || '')) break;
          session.pendingInput = frame.id;
          if (this.directBrowser) session.inputKind = /api[ -]*key/i.test(frame.title || '') ? 'key' : 'code';
          session.push('input', { title: frame.title || 'Paste the code', ...(frame.placeholder ? { placeholder: frame.placeholder } : {}) });
          break;
        case 'select':
        case 'confirm':
        case 'editor':
          // Dialogs the web flow cannot render; let omp fall back.
          rpc.send({ type: 'extension_ui_response', id: frame.id, cancelled: true });
          break;
        default:
          break;
      }
    });
    this.driveLogin(session, rpc).catch((error) => {
      if (this.directBrowser) {
        if (/cancelled|canceled|access_denied|user denied/i.test(error.message)) this.cancelLogin(session);
        else session.push('error', { message: 'Sign-in could not be completed.' });
        return;
      }
      session.push('error', { message:
        session.method === 'device' && /(?:device authorization initiation failed|device token polling failed):\s*(?:401|403|404)/i.test(error.message)
          ? 'ChatGPT did not allow device sign-in. Check that device code login is enabled in your ChatGPT security or workspace settings, then try again. Browser sign-in is also available.'
          : error.message });
    });
  }

  async driveLogin(session, rpc) {
    await rpc.ready;
    if (session.ended) return;
    if (session.providerId === 'openai-codex' && (session.requestedMethod === 'device' || session.requestedMethod === 'auto' && !this.localBrowser)) {
      const { providers } = await rpc.request({ type: 'get_login_providers' });
      if (session.ended) return;
      if (providers.some(p => p.id === CODEX_DEVICE && p.available !== false)) {
        session.loginProviderId = CODEX_DEVICE; session.method = 'device';
      } else if (session.requestedMethod === 'device') throw new Error('Device sign-in is not available in this model runtime. Use browser sign-in instead.');
    }
    session.push('method', { method: session.method });
    await rpc.request({ type: 'login', providerId: session.loginProviderId }, LOGIN_TIMEOUT_MS);
    if (session.ended) return;
    if (this.directBrowser) {
      rpc.close(); await rpc.exited; await rpc.child.workerFinished;
      await this.change(async () => {
        const current = () => this.login === session && !session.ended;
        if (!current()) return;
        const model = this.model?.split('/')[0] === session.providerId ? this.model : null;
        if (!await this.writeSettings({model,provider:session.providerId},current)) return;
        this.model = model;
        this.connectedProvider = session.providerId;
        this.disconnected = false;
        this.explicitConnection = true;
        this.last = null;
        this.emit('model', model);
        session.push('done', { status: { model } });
      });
      return;
    }
    session.push('progress', { message: 'Signed in. Checking the connection...' });
    // A provider that cannot serve the current model gets a model of its own.
    const provider = this.model?.split('/')[0];
    const available = provider !== session.providerId
      ? await rpc.request({ type: 'get_available_models' }).then((data) => AgentAuth.publicModels(data.models || [])).catch(() => []) : [];
    // Native login and verification share one heavy reservation. Finish the
    // login worker before starting a fresh credential/model probe.
    rpc.close(); await rpc.exited; await rpc.child.workerFinished;
    if (session.ended) return;
    const picked = provider === session.providerId ? this.model : AgentAuth.pickModel(available, session.providerId);
    if (!picked) throw new AgentAuthError(409, 'Signed in, but this service has no available model. Choose another service or retry.');
    // Selecting the newly connected service is deliberate. Other credentials
    // may belong to a local OMP installation and are never deleted here.
    session.push('done', { status: await this.setModel(picked) });
  }

  loginSession(id) {
    if (!this.login || this.login.id !== id) throw new AgentAuthError(404, 'That sign-in is no longer running.');
    return this.login;
  }

  cancelLogin(session = this.login) {
    if (!session || this.login !== session || session.ended) return;
    if (this.directBrowser) {
      session.result = { event: 'cancelled' };
      session.end();
    } else {
      this.login = null;
      session.push('error', { message: 'Sign-in cancelled.' });
    }
  }

  shutdown() {
    this.abort.abort();
    this.cancelLogin();
  }
}

module.exports = { AgentAuth, AgentAuthError, classifyFailure, configDefaultModel, publicLoginProviders, loginURL };
