const http = require('node:http');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const net = require('node:net');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { AsyncLocalStorage } = require('node:async_hooks');
const { Accounts, AccountError, accountConfig, mailer } = require('./server/accounts.js');
const { accountHttp } = require('./server/account-http.js');
const { AccountAgents } = require('./server/agent-accounts.js');
const { Workers, WorkerError, workerConfig } = require('./server/workers.js');

const git = require('./server/git.js');
const { DeployKeys, classifyPushError, hostingSetup, pushUrl } = require('./server/deploy-key.js');
const { ProjectError, ProjectStore } = require('./server/projects.js');
const { TerminalManager, TerminalError } = require('./server/terminal.js');
const { activityPath, readActivity } = require('./server/activity.js');
const { WatchRegistry } = require('./server/watch.js');
const { PreviewRenderer } = require('./server/preview.js');
const { PreviewProxy } = require('./server/preview-proxy.js');
const { LivePreviews } = require('./server/live-preview.js');
const { PreviewSetup } = require('./server/setup.js');
const { AgentAuthError } = require('./server/agent-auth.js');
const { WorkspaceRequests, RequestError } = require('./server/requests.js');
const { parseRecipe } = require('./server/recipe.js');
const { FigmaError } = require('./server/figma.js');
const { Catalog, CatalogError, sourceView } = require('./server/catalog.js');
const { GuidedImports } = require('./server/guided-import.js');
const { catalogHttp } = require('./server/catalog-http.js');

// npm start does not use direnv. Inherited variables take precedence over
// optional local configuration; keep the Figma credential out of every child
// process (including Git hooks, terminals, preview setup and model probes).
if (fs.existsSync(path.join(__dirname, '.env'))) process.loadEnvFile(path.join(__dirname, '.env'));
const figmaToken = process.env.DIALOGUE_NATIVE_VERSION ? undefined : process.env.FIGMA_ACCESS_TOKEN;
delete process.env.FIGMA_ACCESS_TOKEN;

const ROOT = __dirname;
const localV2 = process.env.DIALOGUE_LOCAL_V2 === '1';
if (localV2 && (process.env.DIALOGUE_WORKER_MODE !== 'macos-trusted' || !process.env.DIALOGUE_DATA))
  throw Error('Local V2 requires a dedicated data directory and trusted Mac workers.');
const nativeVersion = process.env.DIALOGUE_NATIVE_VERSION;
if (nativeVersion && (!localV2 || !/^\d+\.\d+\.\d+$/.test(nativeVersion))) throw Error('Invalid native app profile.');
const HOST = process.env.HOST || '127.0.0.1';
const PORT = Number(process.env.PORT || 4173);
fs.mkdirSync(path.resolve(process.env.DIALOGUE_DATA || path.join(ROOT, '.dialogue-data')), { recursive: true, mode: 0o700 });
const DATA_ROOT = fs.realpathSync(path.resolve(process.env.DIALOGUE_DATA || path.join(ROOT, '.dialogue-data')));
const designMarker=path.join(DATA_ROOT,'.dialogue-v2-local');
if (localV2 && !fs.existsSync(designMarker)) {
  if (['db.json','catalog.json','repos','workspaces'].some(name=>fs.existsSync(path.join(DATA_ROOT,name)))) throw Error('Choose a new local V2 profile. Existing projects require a separate migration.');
  fs.writeFileSync(designMarker,'2\n',{flag:'wx',mode:0o600});
} else if (!localV2 && fs.existsSync(designMarker)) throw Error('Open this profile in local V2 mode.');
const workers = new Workers({ dataRoot: DATA_ROOT, appRoot: ROOT, config: workerConfig() });
workers.mac?.claim();
const identityContext = new AsyncLocalStorage();
const accountsConfig = accountConfig();
const launchId = accountsConfig.local && process.env.DIALOGUE_WORKER_MODE === 'macos-trusted'
  ? process.env.DIALOGUE_LAUNCH_ID : null;
delete process.env.DIALOGUE_LAUNCH_ID;
const accounts = new Accounts({ dataRoot: DATA_ROOT, config: accountsConfig, sendMail: mailer(accountsConfig, DATA_ROOT) });
// Mail-server credentials and bootstrap settings never enter agent/preview children.
for (const key of Object.keys(process.env)) if (/^DIALOGUE_(?:SMTP_|MAIL_|OWNER_|INITIAL_MEMBERS)/.test(key)) delete process.env[key];
const DB_PATH = path.join(DATA_ROOT, 'db.json');
const REPOS_ROOT = path.join(DATA_ROOT, 'repos');
const WORKSPACES_ROOT = path.join(DATA_ROOT, 'workspaces');
const KEYS_ROOT = path.join(DATA_ROOT, 'keys');
const PREVIEWS_ROOT = path.join(DATA_ROOT, 'previews');
const SETUP_ROOT = path.join(DATA_ROOT, 'setup');
const REQUESTS_ROOT = path.join(DATA_ROOT, 'requests');
const STAMPS_ROOT = path.join(DATA_ROOT, 'stamps');
const ACTIVITY_ROOT = path.join(DATA_ROOT, 'activity');
const FIX_PROMPT_PATH = path.join(ROOT, 'omp', 'preview-fix-prompt.md');
const SETUP_PROMPT_PATH = path.join(ROOT, 'omp', 'preview-setup-prompt.md');
// Preview origins normally use the port the browser reached Dialogue on;
// the dev script sets this because browser-sync rewrites the Host header.
const PREVIEW_PORT = process.env.DIALOGUE_PREVIEW_PORT || null;
const SEED_PATH = process.env.DIALOGUE_SEED ? path.resolve(process.env.DIALOGUE_SEED) : null;
const FETCH_TTL_MS = 10 * 1000;
const MAX_BODY_BYTES = 64 * 1024;

const MIME_TYPES = new Map([
  ['.html', 'text/html; charset=utf-8'],
  ['.css', 'text/css; charset=utf-8'],
  ['.js', 'text/javascript; charset=utf-8'],
  ['.mjs', 'text/javascript; charset=utf-8'],
  ['.json', 'application/json; charset=utf-8'],
  ['.svg', 'image/svg+xml'],
  ['.png', 'image/png'],
  ['.jpg', 'image/jpeg'],
  ['.jpeg', 'image/jpeg'],
  ['.gif', 'image/gif'],
  ['.webp', 'image/webp'],
  ['.ico', 'image/x-icon'],
  ['.woff', 'font/woff'],
  ['.woff2', 'font/woff2'],
  ['.ttf', 'font/ttf'],
  ['.txt', 'text/plain; charset=utf-8'],
  ['.md', 'text/plain; charset=utf-8'],
  ['.mp3', 'audio/mpeg'],
  ['.wav', 'audio/wav'],
  ['.mp4', 'video/mp4'],
  ['.webm', 'video/webm']
]);

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const agentAuth = new AccountAgents({ accounts, context: identityContext, dataRoot: DATA_ROOT, appRoot: ROOT, runtime: workers });
const terminals = new TerminalManager({ appRoot: ROOT, agentAuth, runtime: workers, activityRoot: ACTIVITY_ROOT });
// Open terminals keep the model they started with; new connections pick up
// the new one because attach.sh rotates the tmux session on changed args.
agentAuth.on('model', (userId) => {
  for (const [id, record] of terminals.terminals) if (record.userId === userId) terminals.stop(id);
});
const requests = new WorkspaceRequests({
  root: REQUESTS_ROOT, workspacesRoot: WORKSPACES_ROOT, agent: agentAuth, runtime: workers,
  configPath: path.join(ROOT, 'omp', 'config.yml'), activityExtension: path.join(ROOT, 'omp', 'activity.js'), figmaToken,
  localFigmaOwner: localV2 ? accounts.ownerId : null, renderFigma: localV2,
  internalOrigin: accountsConfig.origin
});
const watchers = new WatchRegistry();
const deployKeys = new DeployKeys(KEYS_ROOT);
const previews = new PreviewRenderer(PREVIEWS_ROOT, { runtime: workers });
const proxy = new PreviewProxy();
const previewSessions = new Map();
const accountConnections = new Set();
const live = new LivePreviews({ proxy, previews, runtime: workers, stampsRoot: STAMPS_ROOT, internalPort: PORT });
requests.previewPause = workspace => live.pause(workspace.id);
requests.previewUnhold = workspace => live.held.delete(workspace.id);
requests.previewStatus = id => live.state(id);
requests.previewOperation = (workspace, operation) => live.operation(workspace, operation);
requests.previewReleased = workspace => { live.held.delete(workspace.id); return live.filesChanged(workspace.id); };
const repos = new Map();
const fixFailures = new Map(); // slug -> setup error handed to "Fix with agent"

// --- data -------------------------------------------------------------------

const projects = new ProjectStore(DB_PATH);
const catalog = new Catalog(path.join(DATA_ROOT, 'catalog.json'), projects);
const guided = new GuidedImports({ catalog, projects, repoFor, requests, dataRoot: DATA_ROOT,
  reserve: (workspace, user) => accounts.claimEditor(workspace.id, { user }), validatePreview: validateBuildPreview });
const design = localV2 && new (require('./server/local-design.js').LocalDesign)({data:DATA_ROOT,catalog,guided,repoFor,accounts,workers,requests,proxy,live,port:PORT});
const handleDesign = design && require('./server/design-http.js').designHttp(design,{sendJson,readJson:readJsonBody,identity:()=>identityContext.getStore(),
  headersFor:req=>PREVIEW_PORT?{...req.headers,host:'localhost:'+PREVIEW_PORT}:req.headers});
if (design) requests.afterLocalEdit = (...args)=>design.afterRequest(...args);
const handleCatalog = catalogHttp({ catalog, guided, projects, repoFor, preview: withPreview, identity: () => identityContext.getStore(), readJson: readJsonBody, sendJson });
function agentAgentsForRequest() { return agentAuth.current(); }
function trackConnection(identity, stream) {
  const entry = { identity, stream };
  accountConnections.add(entry);
  const timer = setInterval(() => {
    if (!accounts.db.prepare('SELECT 1 FROM sessions WHERE hash=? AND expires_at>?').get(identity.session.hash, accounts.clock()) || !accounts.member(identity.user.id)) stream.destroy();
  }, 15000);
  timer.unref();
  stream.once('close', () => { clearInterval(timer); accountConnections.delete(entry); });
}
const handleAccounts = accountHttp({ accounts, nativeApp:Boolean(nativeVersion), localDesign:localV2, readJson: readJsonBody, sendJson,
  onRevoke: async (userId, sessionHash, copies = []) => {
    for (const entry of accountConnections) if (entry.identity.user.id === userId && (!sessionHash || entry.identity.session.hash === sessionHash)) entry.stream.destroy();
    for (const [id, identity] of previewSessions) if (identity.user.id === userId && (!sessionHash || identity.session.hash === sessionHash)) { proxy.unregister(id); previewSessions.delete(id); }
    if (!sessionHash) {
      agentAuth.agents.get(userId)?.shutdown();
      agentAuth.agents.delete(userId);
      for (const [id] of requests.active) if (requests.list(id).some(r => r.status === 'running' && r.actor?.id === userId)) await requests.stop(id);
      for (const copy of copies) {
        const found = await resolveWorkspace(copy.id).catch(() => null);
        if (found) await identityContext.run({ user: { id: userId } }, () => terminals.retire(found.workspace));
      }
    }
  },
  onRelease: async (id, editorId) => {
    if (requests.active.has(id) || requests.saving.has(id)) throw new AccountError(409, 'Wait for the agent or version save to finish before releasing this working copy.');
    const { workspace, project } = await resolveWorkspace(id);
    if (project.previewSetup?.status === 'running') throw new AccountError(409, 'Wait for preview setup to finish before releasing this working copy.');
    accounts.db.prepare('DELETE FROM editors WHERE workspace_id=? AND user_id=?').run(id, editorId);
    await identityContext.run({ user: { id: editorId } }, () => terminals.retire(workspace));
  }
});

// Setup screenshots go through a temporary preview origin so they render
// exactly like the workspace preview will.
async function screenshotTarget(target, files, entry = '/') {
  if (!previews.available) return;
  const id = `setup:${files[0]}`;
  const token = proxy.register(id, () => target);
  try {
    await previews.capture(`http://${token}.preview.localhost:${PORT}${entry}`, files);
  } finally {
    proxy.unregister(id);
  }
}

const setup = new PreviewSetup({
  runtime: workers,
  projects,
  repoFor: async (slug) => repoFor(await findProject(slug)),
  agent: agentAuth,
  agentFor: project => {
    const userId = project.previewSetup?.requestedBy || accounts.ownerId;
    return accounts.member(userId) ? agentAuth.forUser(userId) : { check: async () => ({ ready: false, reason: 'not-connected', detail: 'The member who requested setup no longer has access. Retry setup from your own account.' }) };
  },
  reserveWorkspace: async (workspace, slug) => {
    const project = await projects.find(slug);
    if (requests.active.has(workspace.id) || requests.saving.has(workspace.id)) throw new AccountError(409,'Wait for this working copy’s request or version save before setup.');
    const user = accounts.user(project.previewSetup?.requestedBy || accounts.ownerId);
    if (!accounts.member(user.id)) throw new AccountError(403, 'The member who requested setup no longer has access. Retry setup from your own account.');
    accounts.claimEditor(workspace.id, { user });
  },
  previews,
  screenshot: screenshotTarget,
  setupRoot: SETUP_ROOT,
  promptPath: SETUP_PROMPT_PATH
});
setup.on('ready', (slug) => live.projectRecipeChanged(slug).catch((error) => console.error(error)));

async function ensureData() {
  await fsp.mkdir(DATA_ROOT, { recursive: true });
  await fsp.mkdir(REPOS_ROOT, { recursive: true });
  await fsp.mkdir(WORKSPACES_ROOT, { recursive: true });
  await fsp.mkdir(ACTIVITY_ROOT, { recursive: true, mode: 0o700 });
  const lastActivity = new WeakMap();
  const activityWatch = fs.watch(ACTIVITY_ROOT, { persistent: false }, (_event, filename) => {
    if (!filename) return;
    for (const [id, watcher] of watchers.watchers) {
      if (filename.toString() !== path.basename(activityPath(ACTIVITY_ROOT, id))) continue;
      readActivity(activityPath(ACTIVITY_ROOT, id)).then((terminalActivity) => {
        if (watchers.watchers.get(id) !== watcher) return;
        const fingerprint = JSON.stringify(terminalActivity);
        if (lastActivity.get(watcher) === fingerprint) return;
        lastActivity.set(watcher, fingerprint);
        watcher.broadcast('activity', { terminalActivity });
      }).catch((error) => console.error(error));
    }
  });
  activityWatch.on('error', (error) => console.error(error));
  await requests.load();
  await projects.load();
  if (SEED_PATH && !localV2) {
    let entries = [];
    try {
      entries = JSON.parse(await fsp.readFile(SEED_PATH, 'utf8'));
    } catch (error) {
      console.error(`Could not read DIALOGUE_SEED ${SEED_PATH}: ${error.message}`);
    }
    if (Array.isArray(entries)) await projects.seed(entries);
  }
  await catalog.load();
  await catalog.recover();
  if (design) await design.recover();
}

async function findProject(slug) {
  try {
    return await projects.find(slug);
  } catch (error) {
    if (error instanceof ProjectError && error.status === 404) {
      const build = (await catalog.snapshot()).builds.find(b => b.storageSlug === slug);
      if (build && !build.legacy) return guided.engineRecord(build);
    }
    if (error instanceof ProjectError) throw new HttpError(error.status, error.message);
    throw error;
  }
}

// The connect-panel payload for a project whose deploy key the host rejects.
function setupFor(project, repo, detail) {
  return { slug: project.slug, publicKey: repo.publicKey, repository: `${project.repo.owner}/${project.repo.repo}`, ...hostingSetup(project.repo.url), detail };
}

class CloneError extends HttpError {
  constructor(project, repo, reason, message) {
    super(502, message);
    this.reason = reason;
    this.setup = reason === 'key' && repo.publicKey ? setupFor(project, repo, message) : null;
  }
}

async function repoFor(project, { signal } = {}) {
  const source = (await catalog.snapshot()).sources.find(s => s.keySlug === (project.keySlug || project.slug));
  if (source && source.url !== project.repo.url) project = { ...project, repo: { ...project.repo, url: source.url } };
  workers.mac?.requireSource(project.repo.url);
  let repo = repos.get(project.slug);
  if (repo && repo.url !== project.repo.url) { repos.delete(project.slug); repo = null; }
  if (!repo) {
    repo = new git.ProjectRepo({
      slug: project.slug,
      url: project.repo.url,
      pushUrl: project.local ? project.repo.url : pushUrl(project.repo.url),
      reposRoot: REPOS_ROOT,
      workspacesRoot: WORKSPACES_ROOT,
      recipePath: project.recipePath
    });
    if (project.buildId) repo.fallbackRecipe = async () => (await catalog.snapshot()).builds.find(b => b.id === project.buildId)?.previewRecipe || null;
    repo.ready = (async () => {
      if (workers.mac && fs.existsSync(path.join(repo.bareDir, 'HEAD'))) await workers.mac.checkMirror(repo.bareDir, repo.url);
      // Key generation is local and cheap; a failed host-key scan (offline)
      // must not block browsing, so it only disables pushing for now.
      try {
        const key = !project.local && await deployKeys.ensure(project.keySlug || project.slug, project.repo.url);
        if (key) {
        repo.sshCommand = key.sshCommand;
        repo.publicKey = key.publicKey;
        }
      } catch (error) {
        console.error(`Deploy key for ${project.slug} unavailable: ${error.message}`);
        repo.pushUrl = null;
      }
      await repo.ensure({ signal });
    })();
    repos.set(project.slug, repo);
  }
  try {
    await repo.ready;
  } catch (error) {
    repos.delete(project.slug);
    if (error instanceof WorkerError) throw error;
    const stderr = error.stderr || error.message || '';
    throw new CloneError(project, repo, classifyPushError(stderr), stderr.trim() || 'Could not clone the repository.');
  }
  return repo;
}

// Drop the in-memory repo and everything on disk for a project.
async function discardRepo(project) {
  requests.blockProject(project.slug);
  try {
    const repo = repos.get(project.slug);
    repos.delete(project.slug);
    const instance = repo || new git.ProjectRepo({ slug: project.slug, url: project.repo.url, reposRoot: REPOS_ROOT, workspacesRoot: WORKSPACES_ROOT });
    for (const workspace of await instance.openWorkspaces().catch(() => [])) {
      const id = git.workspaceId(project.slug, workspace.ref);
      await requests.stop(id);
      terminals.stop(id);
      watchers.drop(id);
      await fsp.rm(activityPath(ACTIVITY_ROOT, id), { force: true });
      await live.close(id);
    }
    await requests.removeProject(project.slug);
    await instance.destroy();
    await setup.remove(project.slug);
    await deployKeys.remove(project.slug);
    await previews.remove(project.slug);
  } finally {
    requests.unblockProject(project.slug);
  }
}

// Screenshot URL for a commit; the route falls back to the latest main image.
function previewUrl(project, sha) {
  if (!previews.available || !sha) return null;
  return `/api/projects/${encodeURIComponent(project.slug)}/preview/${sha}.png`;
}

// Default-branch preview for a project card. Only consults mirrors that
// already exist so listing never triggers a clone. A default branch that
// moved since its last screenshot gets a background refresh.
async function withPreview(project) {
  const cloned = await fsp.access(path.join(REPOS_ROOT, `${project.slug}.git`, 'HEAD')).then(() => true, () => false);
  if (!cloned) return { ...project, previewUrl: null };
  try {
    const repo = await repoFor(project);
    const head = await repo.defaultBranch();
    const shot = head && previews.available ? await previews.lookup(project.slug, head.sha) : null;
    if (head && previews.available && !shot?.exact && project.previewSetup?.status === 'ready') setup.refresh(project.slug);
    return { ...project, defaultBranch: head?.name || null, previewUrl: shot ? previewUrl(project, head.sha) : null };
  } catch {
    return { ...project, previewUrl: null };
  }
}

async function fetchIfStale(repo) {
  if (Date.now() - repo.fetchedAt < FETCH_TTL_MS) return null;
  try {
    await repo.fetch();
    return null;
  } catch (error) {
    return error.message || 'Fetch failed.';
  }
}

// `headers`: the request's, so the preview origin matches how the browser
// reached Dialogue.
async function publicWorkspace(project, repo, workspace, headers) {
  const found = await repo.readRecipe(workspace.dir).catch(() => null);
  const parsed = found ? parseRecipe(found.text) : null;
  const entry = parsed?.ok ? parsed.recipe.entry : '/';
  live.ensureToken(workspace.id);
  const identity = identityContext.getStore();
  const grantId = `view:${workspace.id}:${identity.session.hash}`;
  proxy.register(grantId, () => {
    if (!accounts.db.prepare('SELECT 1 FROM sessions WHERE hash=? AND expires_at>?').get(identity.session.hash, accounts.clock()) || !accounts.member(identity.user.id)) return { kind: 'failed', status: 403, title: 'Sign in required', message: 'Open this working copy in Dialogue again.' };
    const entry = live.entries.get(workspace.id);
    return entry ? live.resolve(entry) : { kind: 'pending', title: 'Starting', message: 'Open the working copy in Dialogue to start its preview.' };
  }, { onUpgrade: socket => trackConnection(identity, socket) });
  previewSessions.set(grantId, identity);
  const origin = proxy.urlFor(grantId, { headers: PREVIEW_PORT ? { ...headers, host: `localhost:${PREVIEW_PORT}` } : headers });
  const editor = accounts.editor(workspace.id);
  const canEdit = !editor || editor.id === identity.user.id;
  const data = await catalog.snapshot();
  const build = data.builds.find(b => b.storageSlug === project.slug);
  const container = build && catalog.project(data, build.projectId);
  return {
    id: workspace.id,
    project: { slug: container?.legacySlug || container?.id || project.slug, name: container?.name || project.name, previewSetup: project.previewSetup },
    ...(build ? { build: { id: build.id, name: build.name, target: build.target, root: build.root, recipePath: build.recipePath, publication: build.publication }, sourceUrl: sourceView(data.sources.find(s => s.id === build.sourceId))?.url || null } : {}),
    ref: workspace.ref,
    kind: workspace.kind,
    head: workspace.head,
    dirty: workspace.dirty,
    ahead: workspace.ahead,
    terminal: workspace.kind === 'branch' && canEdit && !['preparing','validating'].includes(build?.state),
    editingOwner: editor || null,
    viewerUrl: `workspace.html?id=${encodeURIComponent(workspace.id)}`,
    previewUrl: `${origin.replace(/\/$/, '')}${entry}`,
    runner: live.state(workspace.id)
  };
}

async function resolveWorkspace(id) {
  const parsed = git.parseWorkspaceId(id);
  if (!parsed) throw new HttpError(404, 'Workspace not found.');
  const project = await findProject(parsed.slug);
  if (project.catalogRole === 'inspection') throw new HttpError(404, 'Import inspection is read-only. Continue from the import assessment.');
  const repo = await repoFor(project);
  const workspace = await repo.findWorkspace(parsed.ref);
  if (!workspace) throw new HttpError(404, 'Workspace not found.');
  const build = (await catalog.snapshot()).builds.find(b => b.storageSlug === project.slug);
  return { project, repo, workspace: build ? await guided.decorate(workspace, build) : workspace };
}

async function requireBuildIdle(slug) {
  const build = (await catalog.snapshot()).builds.find(b => b.storageSlug === slug);
  if (['preparing','validating'].includes(build?.state)) throw new HttpError(409, 'Wait for preparation, or cancel it from the import/build page before using this working copy.');
}

// Verification describes a particular draft, never every future edit.
requests.on('request', (id, record) => {
  if (!(record.status === 'completed' && record.snapshotSha) && !(record.status === 'failed' && record.intent !== 'discuss')) return;
  catalog.mutate(data => {
    const build = data.builds.find(b => id.startsWith(b.storageSlug + '/'));
    if (build?.uiVerified && !['preparing','validating'].includes(build.state)) Object.assign(build, { uiVerified: false, state: 'configured', verificationOutstanding: 'The draft changed after its last UI check. Verify the current preview before relying on it.' });
  }).catch(error => console.error('Build verification status:', error));
});

// Uses exactly the ordinary managed runner. Browser checks happen after the
// agent reservation is released and are charged to the browser worker class.
async function validateBuildPreview(...args) {
  return require('./server/build-verification.js').verifyBuild({ workers, live, proxy, port: PORT, previews, dataRoot: DATA_ROOT, check: run => guided.check(run) }, ...args);
}

// --- http helpers -------------------------------------------------------------

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store'
  });
  res.end(body);
}

function sendText(res, status, text) {
  res.writeHead(status, {
    'Content-Type': 'text/plain; charset=utf-8',
    'Content-Length': Buffer.byteLength(text),
    'Cache-Control': 'no-store'
  });
  res.end(text);
}

async function readJsonBody(req, limit = MAX_BODY_BYTES) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw new HttpError(413, 'Request body too large.');
    chunks.push(chunk);
  }
  if (!chunks.length) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new HttpError(400, 'Invalid JSON body.');
  }
}

function streamFile(res, absolute, stat, extraHeaders = {}) {
  const contentType = MIME_TYPES.get(path.extname(absolute).toLowerCase()) || 'application/octet-stream';
  res.writeHead(200, {
    'Content-Type': contentType,
    'Content-Length': stat.size,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    ...extraHeaders
  });
  fs.createReadStream(absolute).pipe(res);
}

// --- file serving ----------------------------------------------------------------

async function serveAppFile(res, pathname, identity) {
  let relativePath;
  try {
    relativePath = decodeURIComponent(pathname === '/' ? '/index.html' : pathname);
  } catch {
    throw new HttpError(400, 'Invalid URL.');
  }

  const segments = relativePath.split('/').filter(Boolean);
  if (!segments.length || segments.some((segment) => segment === '..' || segment.startsWith('.'))) {
    throw new HttpError(404, 'Not found.');
  }

  const top = segments[0];
  const isAllowedDirectory = ['assets', 'css', 'js'].includes(top);
  const isAllowedPage = segments.length === 1 && top.endsWith('.html');
  if (!isAllowedDirectory && !isAllowedPage) throw new HttpError(404, 'Not found.');

  const absolute = path.resolve(ROOT, ...segments);
  if (!absolute.startsWith(`${ROOT}${path.sep}`)) throw new HttpError(403, 'Forbidden.');

  const stat = await fsp.stat(absolute).catch(() => null);
  if (!stat?.isFile()) throw new HttpError(404, 'Not found.');
  // Local and hosted editors share the canvas markup. Select the local shell before
  // the browser parses the page, so its first paint uses the final stylesheet.
  if (localV2 && ['design-projects.html', 'design-systems-v2.html', 'settings.html', 'workspace.html'].includes(top)) {
    let html = await fsp.readFile(absolute, 'utf8');
    if (top !== 'workspace.html') {
      const { pageNavigation } = await import('./js/design-navigation.mjs');
      const { user } = identity;
      // Use only the current member's bounded, saved PNG. The response is never cached.
      const saved = user.avatarUrl && accounts.db.prepare('SELECT png FROM avatars WHERE user_id=?').get(user.id);
      const image = saved ? Buffer.from(saved.png).toString('base64') : '';
      const page = { 'settings.html':'settings', 'design-systems-v2.html':'systems', 'design-projects.html':'projects' };
      const nav = pageNavigation(page[top], user, nativeVersion, image);
      html = html.replace('<!-- local design navigation -->', () => nav);
    }
    if (top === 'settings.html') {
      html = html.replace('<html ', '<html data-local-design="true" ')
        .replace('<body class="', '<body class="design-settings ')
        .replace('<script src="/js/local-experience.js"></script>', '')
        .replace('</head>', '<link rel="stylesheet" href="/css/design-v2.css"></head>')
        .replace('<aside class="sidebar">', '<aside class="sidebar" hidden>')
        .replace('<header class="page-head">', '<header class="page-head" hidden>');
      if (identity.user.avatarUrl) {
        html = html.replace('src="assets/settings-v2/avatar-default.png"', () => `src="${identity.user.avatarUrl}"`);
      }
    }
    if (top === 'workspace.html') {
      html = html.replace('<html ', '<html data-local-design="true" ')
        .replace('<body class="', '<body class="design-editor ')
        .replace('<!-- workspace profile stylesheet -->', '<link rel="stylesheet" href="/css/design-v2.css">');
    }
    res.writeHead(200, {'Content-Type':'text/html; charset=utf-8', 'Content-Length':Buffer.byteLength(html),
      'Cache-Control':'no-store', 'Referrer-Policy':'same-origin'});
    res.end(html);
    return;
  }
  streamFile(res, absolute, stat, { 'Referrer-Policy': 'same-origin' });
}

// --- api ---------------------------------------------------------------------------

async function serveEvents(req, res, id) {
  const { project, repo, workspace } = await resolveWorkspace(id);
  const roots = await repo.watchRoots(workspace);
  const onRequest = (workspaceId, request) => {
    if (workspaceId === id && !res.writableEnded && !res.destroyed) res.write(`event: request\ndata: ${JSON.stringify(publicRequest(request))}\n\n`);
  };
  requests.on('request', onRequest);
  res.on('close', () => requests.off('request', onRequest));
  sendEventStream(res);
  for (const request of requests.list(id)) onRequest(id, request);

  watchers.subscribe(id, roots, res, async (watcher, files) => {
    try {
      const fresh = await repo.findWorkspace(workspace.ref);
      if (!fresh) {
        watchers.drop(id);
        return;
      }
      if (files) live.filesChanged(id).catch((error) => console.error(error));
      // `git status` refreshes the index, which the git-dir watch sees; only
      // announce when something observable moved.
      const payload = { head: fresh.head, dirty: fresh.dirty, ahead: fresh.ahead };
      const fingerprint = JSON.stringify(payload);
      if (!files && watcher.last === fingerprint) return;
      watcher.last = fingerprint;
      watcher.broadcast('change', { ...payload, files });
    } catch (error) {
      console.error(error);
    }
  });
  const terminalActivity = await readActivity(activityPath(ACTIVITY_ROOT, id));
  if (!res.writableEnded) res.write(`event: activity\ndata: ${JSON.stringify({ terminalActivity })}\n\n`);

  // A historical canvas can retain the live branch's conversation without
  // retaining an otherwise unused live preview worker on the small host.
  if (new URL(req.url, 'http://localhost').searchParams.get('preview') === '0') return;

  // Viewing a workspace keeps its preview server running.
  const isDefault = workspace.kind === 'branch' && workspace.ref === (await repo.defaultBranchName());
  const release = await live.open(id, {
    slug: project.slug,
    projectId: workspace.projectId,
    buildId: workspace.buildId,
    ref: workspace.ref,
    dir: workspace.dir,
    repo,
    isDefault,
    readOnly: workspace.kind !== 'branch',
    head: async () => (await repo.findWorkspace(workspace.ref))?.head?.sha || null
  }, (payload) => {
    if (!res.writableEnded) res.write(`event: runner\ndata: ${JSON.stringify(payload)}\n\n`);
    // Fixed by hand ("Fix with agent"): the default branch now previews, so
    // the project's setup is done.
    if (isDefault && payload.state === 'ready') markSetupFixed(project.slug).catch((error) => console.error(error));
  });
  if (res.writableEnded || res.destroyed) release();
  else res.on('close', release);
}

async function markSetupFixed(slug) {
  const current = (await projects.find(slug)).previewSetup;
  if (current?.status === 'ready' || current?.status === 'running') return;
  await projects.setPreviewSetup(slug, { status: 'ready', error: null, finishedAt: new Date().toISOString() });
}

function sendEventStream(res) {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-store',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no'
  });
  res.write(`retry: 2000\n\n`);
  const keepAlive = setInterval(() => res.write(': ping\n\n'), 25000);
  res.on('close', () => clearInterval(keepAlive));
}

// --- agent sign-in ------------------------------------------------------------------

function publicRequest(record) {
  const user=record.actor?.id && accounts.user(record.actor.id);
  return user ? {...record,actor:{...record.actor,name:user.name,avatarUrl:accounts.member(user.id) ? accounts.avatarUrl(user.id) : null}} : record;
}

async function handleAgentApi(req, res, pathname) {
  const agentAuth = agentAgentsForRequest();
  if (['PUT','POST','DELETE'].includes(req.method) && ['/api/agent/model','/api/agent/login','/api/agent/connection'].includes(pathname)) {
    const userId=identityContext.getStore().user.id;
    for (const id of [...requests.active.keys(),...requests.saving.keys()]) if (accounts.editor(id)?.id===userId || requests.list(id).some(r=>r.status==='running'&&r.actor?.id===userId)) throw new HttpError(409,'Finish or stop your current request before changing the LLM connection.');
  }
  if (req.method === 'GET' && pathname === '/api/agent') {
    sendJson(res, 200, { status: agentAuth.status(), model: agentAuth.model, defaultModel: agentAuth.defaultModel, disconnected: agentAuth.disconnected, connectedProvider: agentAuth.connectedProvider });
    return true;
  }
  if (req.method === 'POST' && pathname === '/api/agent/check') {
    const status = await agentAuth.check({ force: true });
    sendJson(res, 200, { status, model: agentAuth.model, defaultModel: agentAuth.defaultModel, disconnected: agentAuth.disconnected });
    return true;
  }
  if (req.method === 'GET' && pathname === '/api/agent/providers') {
    sendJson(res, 200, { providers: await agentAuth.providers() });
    return true;
  }
  if (req.method === 'GET' && pathname === '/api/agent/models') {
    sendJson(res, 200, await agentAuth.settingsCatalogue());
    return true;
  }
  if (req.method === 'PUT' && pathname === '/api/agent/model') {
    const body = await readJsonBody(req);
    const status = await agentAuth.setModel(body.model);
    sendJson(res, 200, { status, model: agentAuth.model, defaultModel: agentAuth.defaultModel, disconnected: agentAuth.disconnected });
    return true;
  }
  if (req.method === 'DELETE' && pathname === '/api/agent/connection') {
    sendJson(res,200,{status:await agentAuth.disconnect(),model:agentAuth.model,disconnected:true});return true;
  }
  if (req.method === 'POST' && pathname === '/api/agent/login') {
    const body = await readJsonBody(req);
    const session = await agentAuth.startLogin(body.providerId, body.method);
    sendJson(res, 201, { id: session.id });
    return true;
  }
  if (req.method === 'GET' && pathname === '/api/agent/login' && agentAuth.directBrowser) {
    const attempt = agentAuth.login?.state() ?? null;
    sendJson(res, 200, { attempt, ...(attempt?.state === 'pending' && { providers: agentAuth.lastProviders || [] }) });
    return true;
  }
  const match = /^\/api\/agent\/login\/([^/]+)(?:\/(events|input|open))?$/.exec(pathname);
  if (!match) return false;
  const session = agentAuth.loginSession(match[1]);
  if (req.method === 'POST' && match[2] === 'open' && agentAuth.directBrowser) {
    await agentAuth.openSignIn(session);
    sendJson(res, 200, session.state());return true;
  }
  if (req.method === 'GET' && match[2] === 'events' && !agentAuth.directBrowser) {
    sendEventStream(res);
    session.subscribe(res);
    return true;
  }
  if (req.method === 'POST' && match[2] === 'input') {
    const body = await readJsonBody(req);
    if (typeof body.value !== 'string' || !body.value.trim() || body.value.length > 8192) throw new HttpError(400, 'Paste the code or address first.');
    session.answer(body.value.trim());
    sendJson(res, 202, { accepted: true });
    return true;
  }
  if (req.method === 'DELETE' && !match[2]) {
    agentAuth.cancelLogin(session);
    sendJson(res, 200, { cancelled: session.id });
    return true;
  }
  return false;
}

const figmaRoute = /^\/api\/workspaces\/([^/]+(?:\/[^/]+)?)\/requests\/([0-9a-f-]{36})\/figma(\/export)?$/;

async function handleApi(req, res, url) {
  const pathname = url.pathname;
  if (design) {
    if (pathname.startsWith('/api/design/')) return handleDesign(req,res,url);
    if (pathname === '/api/agent' || pathname.startsWith('/api/agent/')) return handleAgentApi(req,res,pathname);
    // The Figma capability requires its independently authenticated running
    // request. All other V1 project, import, terminal and workspace APIs stay
    // outside this local profile's surface.
    if (!(req.method === 'GET' && figmaRoute.test(pathname) && url.searchParams.has('access'))) return false;
  }
  if (await handleCatalog(req, res, url)) return true;
  if (!['GET', 'HEAD'].includes(req.method)) {
    const match = req.method === 'DELETE'
      ? /^\/api\/workspaces\/(.+)$/.exec(pathname)
      : /^\/api\/workspaces\/(.+)\/(?:requests|requests\/stop|versions|fix-preview|preview\/restart|editing)$/.exec(pathname);
    if (match) {
      const id = match[1].includes('/') ? match[1] : decodeURIComponent(match[1]);
      const { project } = await resolveWorkspace(id);
      await requireBuildIdle(project.slug);
      accounts.claimEditor(id, identityContext.getStore());
    }
    if (req.method === 'DELETE' && /^\/api\/projects\/[^/]+$/.test(pathname)) accounts.requireOwner(identityContext.getStore());
  }

  if (req.method === 'POST' && /^\/api\/workspaces\/.+\/editing$/.test(pathname)) {
    sendJson(res, 200, { claimed: true }); return true;
  }

  if (req.method === 'GET' && pathname === '/api/health') {
    sendJson(res, 200, { ok: true, mode: 'local-functional-build' });
    return true;
  }

  if (pathname === '/api/agent' || pathname.startsWith('/api/agent/')) {
    try {
      return await handleAgentApi(req, res, pathname);
    } catch (error) {
      if (error instanceof AgentAuthError) throw new HttpError(error.status, error.message);
      throw error;
    }
  }

  if (req.method === 'GET' && pathname === '/api/projects') {
    const list = await projects.list();
    sendJson(res, 200, { projects: await Promise.all(list.map(withPreview)) });
    return true;
  }

  // Add a repository. The mirror is cloned before answering so a wrong or
  // unreachable address fails right in the dialog; on failure the record is
  // kept only when the problem is a missing deploy key (SSH URL to a private
  // repository), because the connect panel needs the project to exist.
  if (req.method === 'POST' && pathname === '/api/projects') {
    const body = await readJsonBody(req);
    let stored;
    try {
      stored = await projects.add(body.url);
      await projects.setPreviewSetup(stored.slug, { requestedBy: identityContext.getStore().user.id });
    } catch (error) {
      if (error instanceof ProjectError) throw new HttpError(error.status, error.message);
      throw error;
    }
    const project = await findProject(stored.slug);
    let repo;
    try {
      repo = await repoFor(project);
    } catch (error) {
      if (!(error instanceof CloneError && error.reason === 'key')) {
        await discardRepo(project).catch(() => {});
        await projects.remove(project.slug).catch(() => {});
      }
      throw error;
    }
    setup.enqueue(project.slug);
    sendJson(res, 201, { project: await findProject(project.slug) });
    return true;
  }

  let match = /^\/api\/projects\/([^/]+)$/.exec(pathname);
  if (req.method === 'GET' && match) {
    sendJson(res, 200, { project: await findProject(decodeURIComponent(match[1])) });
    return true;
  }
  if (req.method === 'DELETE' && match) {
    const project = await findProject(decodeURIComponent(match[1]));
    if (project.catalogRole === 'build') throw new HttpError(409, 'Build removal is not available in this first slice. Source and local work were retained.');
    await discardRepo(project);
    await projects.remove(project.slug);
    sendJson(res, 200, { removed: project.slug });
    return true;
  }

  match = /^\/api\/projects\/([^/]+)\/refs$/.exec(pathname);
  if (req.method === 'GET' && match) {
    const project = await findProject(decodeURIComponent(match[1]));
    const repo = await repoFor(project);
    const fetchError = await fetchIfStale(repo);
    // A project added by SSH URL whose key was registered after the clone
    // failed: its setup starts once the mirror exists.
    if (project.previewSetup?.status === 'queued') setup.enqueue(project.slug);
    const [refs, open] = await Promise.all([repo.refs(), repo.openWorkspaces()]);
    const openRefs = new Set(open.map((item) => item.ref));
    const decorate = async (ref) => {
      const shot = previews.available ? await previews.lookup(project.slug, ref.sha) : null;
      return {
        ...ref,
        open: openRefs.has(ref.name),
        workspaceId: git.workspaceId(project.slug, ref.name),
        previewUrl: shot ? previewUrl(project, ref.sha) : null,
        previewExact: Boolean(shot?.exact)
      };
    };
    previews.prune(project.slug, [...refs.branches, ...refs.tags].map((ref) => ref.sha)).catch(() => {});
    sendJson(res, 200, {
      project: await withPreview(project),
      branches: await Promise.all(refs.branches.map(decorate)),
      tags: await Promise.all(refs.tags.map(decorate)),
      ...(fetchError ? { fetchError } : {})
    });
    return true;
  }

  // Screenshot of one commit, or the latest main image while that commit
  // has none (such fallbacks must not be cached).
  match = /^\/api\/projects\/([^/]+)\/preview\/([0-9a-f]{40})\.png$/.exec(pathname);
  if (req.method === 'GET' && match) {
    const project = await findProject(decodeURIComponent(match[1]));
    const shot = await previews.lookup(project.slug, match[2]);
    if (!shot) throw new HttpError(404, 'No preview available.');
    const stat = await fsp.stat(shot.file);
    streamFile(res, shot.file, stat, { 'Cache-Control': shot.exact ? 'public, max-age=31536000, immutable' : 'no-cache' });
    return true;
  }

  match = /^\/api\/projects\/([^/]+)\/setup\/(retry|log|fix)$/.exec(pathname);
  if (match) {
    const project = await findProject(decodeURIComponent(match[1]));
    if (req.method === 'POST' && match[2] === 'retry') {
      if (project.catalogRole === 'build') throw new HttpError(409, 'Resume preparation from this build’s import plan.');
      if (project.previewSetup?.status === 'running') throw new HttpError(409, 'Preview setup is already running.');
      if ([...requests.active.keys(),...requests.saving.keys()].some(id=>id.startsWith(project.slug+'/'))) throw new HttpError(409,'Wait for active project requests or saves before retrying setup.');
      await projects.setPreviewSetup(project.slug, { status: 'queued', attempt: 0, error: null, finishedAt: null, requestedBy: identityContext.getStore().user.id });
      setup.enqueue(project.slug);
      sendJson(res, 202, { previewSetup: (await findProject(project.slug)).previewSetup });
      return true;
    }
    if (req.method === 'GET' && match[2] === 'log') {
      const text = await fsp.readFile(setup.logFile(project.slug), 'utf8').catch(() => '');
      sendText(res, 200, text || 'No setup log yet.');
      return true;
    }
    // "Fix with agent": open the default branch; its page hands the failure
    // to the agent once the terminal is up (POST …/fix-preview).
    if (req.method === 'POST' && match[2] === 'fix') {
      // Opening main may start its preview and clear the error; keep it.
      if (project.previewSetup?.error) fixFailures.set(project.slug, project.previewSetup.error);
      const repo = await repoFor(project);
      const workspace = await repo.ensureWorkspace(await repo.defaultBranchName());
      sendJson(res, 201, { viewerUrl: `workspace.html?id=${encodeURIComponent(workspace.id)}&fix=1` });
      return true;
    }
  }

  match = /^\/api\/projects\/([^/]+)\/workspaces$/.exec(pathname);
  if (req.method === 'POST' && match) {
    const project = await findProject(decodeURIComponent(match[1]));
    await requireBuildIdle(project.slug);
    const body = await readJsonBody(req);
    const ref = typeof body.ref === 'string' ? body.ref.trim() : '';
    if (!git.isValidRefName(ref)) throw new HttpError(400, 'Choose a valid branch, tag or commit.');
    const repo = await repoFor(project);
    await fetchIfStale(repo);
    let workspace;
    try {
      workspace = await repo.ensureWorkspace(ref);
    } catch (error) {
      if (error instanceof git.GitError && /Unknown ref/.test(error.message)) throw new HttpError(404, `${ref} does not exist in ${project.repo.url}.`);
      throw error;
    }
    sendJson(res, 201, { workspace: await publicWorkspace(project, repo, workspace, req.headers) });
    return true;
  }

  match = /^\/api\/workspaces\/([^/]+\/[^/]+)$/.exec(pathname);
  if (match && req.method === 'GET') {
    const { project, repo, workspace } = await resolveWorkspace(match[1]);
    sendJson(res, 200, { workspace: await publicWorkspace(project, repo, workspace, req.headers) });
    return true;
  }

  match = /^\/api\/workspaces\/([^/]+\/[^/]+)\/activity$/.exec(pathname);
  if (match && req.method === 'GET') {
    const { repo, workspace } = await resolveWorkspace(match[1]);
    if (workspace.kind !== 'branch') throw new HttpError(409, 'Only branches have activity.');
    const { draft, versions } = await repo.versionState(workspace);
    const records = requests.list(workspace.id);
    await Promise.all(records.filter((record) => record.status === 'running').map(async (record) => {
      const detail = await readActivity(path.join(requests.activityRoot, `${record.id}.json`));
      if (detail?.state === 'working' && detail.text) record.workingDetail = detail.text;
    }));
    const attributedVersions = await repo.attributeVersions(versions, records);
    const attributedDraft = await repo.attributeDraft(draft, versions, records, workspace);
    sendJson(res, 200, { draft: attributedDraft, edits: requests.edits(workspace.id), versions: attributedVersions, requests: records.map(publicRequest),
      terminalActivity: await readActivity(activityPath(ACTIVITY_ROOT, workspace.id)) });
    return true;
  }

  // Short-lived, capability-scoped file inspection and configured asset export.
  match = figmaRoute.exec(pathname);
  if (req.method === 'GET' && match) {
    let id;
    try {
      id = match[1].includes('/') ? match[1] : decodeURIComponent(match[1]);
    } catch {
      throw new HttpError(404, 'Figma access is not available.');
    }
    if (match[3]) {
      const asset = await requests.exportFigma(id, match[2], url.searchParams.get('access'),
        url.searchParams.get('node-id'), url.searchParams.get('setting'));
      res.writeHead(200, {
        'Content-Type': asset.contentType,
        'Content-Disposition': `attachment; filename="${asset.filename}"`,
        'Content-Length': asset.bytes.length,
        'Cache-Control': 'no-store',
        'Referrer-Policy': 'no-referrer',
        'X-Content-Type-Options': 'nosniff'
      });
      res.end(asset.bytes);
    } else {
      const result = await requests.inspectFigma(id, match[2], url.searchParams.get('access'), url.searchParams.get('node-id'));
      sendJson(res, 200, result);
    }
    return true;
  }

  match = /^\/api\/workspaces\/([^/]+(?:\/[^/]+)?)\/requests\/([0-9a-f-]{36})\/attachments\/(\d)$/.exec(pathname);
  if (req.method === 'GET' && match) {
    const id = match[1].includes('/') ? match[1] : decodeURIComponent(match[1]);
    await resolveWorkspace(id);
    const file = await requests.attachment(id, match[2], Number(match[3]));
    res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Disposition': `attachment; filename="${file.name}"`, 'Content-Length': file.bytes.length, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
    res.end(file.bytes); return true;
  }

  match = /^\/api\/workspaces\/(.+)\/requests\/stop$/.exec(pathname);
  if (req.method === 'POST' && match) {
    const id = match[1].includes('/') ? match[1] : decodeURIComponent(match[1]);
    await resolveWorkspace(id);
    await requests.stop(id, 'Stopped at your request. File changes made so far are kept.');
    sendJson(res, 200, { stopped: true }); return true;
  }

  match = /^\/api\/workspaces\/([^/]+(?:\/[^/]+)?)\/requests$/.exec(pathname);
  // The ref portion of a workspace id is encoded already; callers may also
  // URL-encode the whole id, including its separator, once more.
  let requestId = null;
  if (match) {
    try {
      requestId = match[1].includes('/') ? match[1] : decodeURIComponent(match[1]);
    } catch {
      throw new HttpError(404, 'Workspace not found.');
    }
  }
  if (match && req.method === 'GET') {
    await resolveWorkspace(requestId);
    sendJson(res, 200, { requests: requests.list(requestId).map(publicRequest) });
    return true;
  }
  if (match && req.method === 'POST') {
    const { project, repo, workspace } = await resolveWorkspace(requestId);
    if (['queued','running'].includes(project.previewSetup?.status) && workspace.ref === await repo.defaultBranchName()) throw new HttpError(409,'Wait for setup to finish using this working copy.');
    const body = await readJsonBody(req, 6 * 1024 * 1024);
    try {
      sendJson(res, 201, { request: await requests.start(workspace, repo, body, identityContext.getStore().user) });
    } catch (error) {
      if (error instanceof RequestError || error instanceof FigmaError) throw new HttpError(error.status, error.message);
      throw error;
    }
    return true;
  }
  match = /^\/api\/workspaces\/([^/]+\/[^/]+)$/.exec(pathname);
  if (match && req.method === 'DELETE') {
    const id = match[1];
    const { repo, workspace } = await resolveWorkspace(id);
    try {
      await requests.remove(id);
      terminals.stop(id);
      watchers.drop(id);
      await live.close(id);
      await repo.removeWorkspace(workspace.ref);
      await fsp.rm(activityPath(ACTIVITY_ROOT, id), { force: true });
    } finally {
      requests.unblock(id);
    }
    sendJson(res, 200, { removed: id });
    return true;
  }

  match = /^\/api\/workspaces\/([^/]+\/[^/]+)\/preview\/restart$/.exec(pathname);
  if (req.method === 'POST' && match) {
    await resolveWorkspace(match[1]);
    await live.restart(match[1]);
    sendJson(res, 202, { accepted: true });
    return true;
  }

  match = /^\/api\/workspaces\/([^/]+\/[^/]+)\/fix-preview$/.exec(pathname);
  if (req.method === 'POST' && match) {
    const { project, repo, workspace } = await resolveWorkspace(match[1]);
    if (workspace.kind !== 'branch') throw new HttpError(409, 'Only branches have an agent.');
    if (['queued','running'].includes(project.previewSetup?.status)) throw new HttpError(409,'Wait for the current setup before starting a repair.');
    const failure = fixFailures.get(project.slug) || project.previewSetup?.error || 'The preview did not start.';
    fixFailures.delete(project.slug);
    const prompt = (await fsp.readFile(FIX_PROMPT_PATH, 'utf8'))
      .replaceAll('{{failure}}', failure)
      .replaceAll('{{logPath}}', setup.logFile(project.slug))
      .replaceAll('{{setupPromptPath}}', SETUP_PROMPT_PATH)
      .replace(/\s+/g, ' ')
      .trim();
    await requests.start(workspace, repo, { feedback: `${prompt}\nThis build's recipe is ${repo.recipePath}; preserve other builds' recipes.` }, identityContext.getStore().user);
    sendJson(res, 202, { accepted: true });
    return true;
  }

  match = /^\/api\/workspaces\/([^/]+\/[^/]+)\/events$/.exec(pathname);
  if (req.method === 'GET' && match) {
    await serveEvents(req, res, match[1]);
    return true;
  }

  // Save the current Draft without invoking a model or terminal. Private edit
  // refs are deliberately absent from the explicit atomic push refspecs.
  match = /^\/api\/workspaces\/([^/]+\/[^/]+)\/versions$/.exec(pathname);
  if (req.method === 'POST' && match) {
    const { project, repo, workspace } = await resolveWorkspace(match[1]);
    if (workspace.kind !== 'branch') throw new HttpError(409, 'Only branches can save Versions.');
    const check = await repo.checkPush();
    if (!check.ok) {
      if (check.reason === 'key' && repo.publicKey) {
        sendJson(res, 409, {
          error: 'Dialogue is not connected to this repository yet.',
          setup: setupFor(project, repo, check.message)
        });
        return true;
      }
      throw new HttpError(502, `Could not reach the repository to push: ${check.message}`);
    }
    await readJsonBody(req);
    try {
      sendJson(res, 201, { version: await requests.saveVersion(workspace, repo) });
    } catch (error) {
      if (error instanceof RequestError) throw new HttpError(error.status, error.message);
      if (error instanceof git.GitError && /Nothing new in the Draft/.test(error.message)) throw new HttpError(409, error.message);
      if (error instanceof git.GitError) throw new HttpError(502, `Could not save Version: ${error.message}`);
      throw error;
    }
    return true;
  }

  return false;
}

async function requestHandler(req, res) {
  // Preview origins (<token>.preview.localhost) never reach Dialogue's routes.
  try {
    res.setHeader('Referrer-Policy', 'no-referrer');
    if (proxy.handleRequest(req, res)) return;
    const url = new URL(req.url, `http://${HOST}:${PORT}`);
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    if (url.pathname === '/api/health' && req.method === 'GET') {
      if (launchId) res.setHeader('X-Dialogue-Instance', launchId);
      sendJson(res, 200, { ok: true }); return;
    }
    if (req.headers.host !== new URL(accountsConfig.origin).host) {
      if (req.method === 'GET' && !url.pathname.startsWith('/api/')) { res.writeHead(302, { Location: `${accountsConfig.origin}${url.pathname}${url.search}` }); res.end(); return; }
      throw new AccountError(403, 'Use the configured Dialogue address.');
    }
    if (url.pathname === '/js/local-experience.js' && req.method === 'GET') {
      res.writeHead(200, {'Content-Type':'text/javascript','Cache-Control':'no-store'});
      res.end(design ? "document.documentElement.dataset.localDesign='true';const sheet=document.createElement('link');sheet.rel='stylesheet';sheet.href='/css/design-v2.css';document.head.append(sheet);document.addEventListener('DOMContentLoaded',()=>document.head.append(sheet),{once:true});" : '');
      return;
    }
    if (design && (/^\/api\/auth\/email\//.test(url.pathname) || /^\/api\/account\/editing/.test(url.pathname) || (req.method !== 'GET' && /^\/api\/account\/members/.test(url.pathname)))) throw new AccountError(404,'This workspace action is unavailable in local V2.');
    if (nativeVersion && url.pathname.startsWith('/api/auth/') && url.pathname !== '/api/auth/session') throw new AccountError(404,'Use the local application to open this workspace.');
    if (await handleAccounts(req, res, url)) return;

    // Agent Figma URLs are existing short-lived capabilities scoped to one
    // running request. Their own verifier checks the secret and request state.
    const internalFigma = req.method === 'GET' && figmaRoute.test(url.pathname) && url.searchParams.has('access');
    const identity = accounts.identity(req);
    if (url.pathname.startsWith('/api/') && !internalFigma) {
      if (!identity) throw new AccountError(401, 'Sign in to Dialogue to continue.');
      if (req.headers.origin && req.headers.origin !== accountsConfig.origin) throw new AccountError(403, 'This request must come from Dialogue.');
      if (!['GET', 'HEAD'].includes(req.method)) accounts.checkOrigin(req);
      if (req.method === 'GET' && /\/(?:events)$/.test(url.pathname)) trackConnection(identity, res);
    }

    if (url.pathname.startsWith('/api/')) {
      const handled = await identityContext.run(identity, () => handleApi(req, res, url));
      if (!handled) throw new HttpError(404, 'API route not found.');
      return;
    }

    if (req.method !== 'GET' && req.method !== 'HEAD') throw new HttpError(405, 'Method not allowed.');
    if ((url.pathname === '/' || url.pathname === '/index.html') && identity && url.searchParams.get('reauth') !== '1') { res.writeHead(302, { Location: '/projects.html' }); res.end(); return; }
    if (!/^\/(?:assets|css|js)\//.test(url.pathname) && !['/', '/index.html'].includes(url.pathname) && !identity) { res.writeHead(302, { Location: `/?next=${encodeURIComponent(url.pathname + url.search)}` }); res.end(); return; }
    const designPages = {
      '/projects.html':'/design-projects.html',
      '/design-systems.html':'/design-systems-v2.html'
    };
    await serveAppFile(res, (design && designPages[url.pathname]) || url.pathname, identity);
  } catch (error) {
    const known = error instanceof HttpError || error instanceof FigmaError || error instanceof RequestError || error instanceof AccountError || error instanceof WorkerError || error instanceof CatalogError || error instanceof ProjectError;
    const status = known ? error.status : 500;
    const message = known ? error.message : 'Unexpected local server error.';
    if (!res.headersSent) {
      if ((req.url || '').startsWith('/api/')) sendJson(res, status, { error: message, ...(error.reason ? { reason: error.reason } : {}), ...(error.setup ? { setup: error.setup } : {}) });
      else sendText(res, status, message);
    } else {
      res.destroy();
    }
    if (!known) console.error(error);
  }
}

// --- websocket proxy to ttyd ------------------------------------------------------

const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

function rejectUpgrade(socket, req, code, reason) {
  // Complete the handshake ourselves so the browser receives a close reason.
  const key = req.headers['sec-websocket-key'];
  if (!key) {
    socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
    return;
  }
  const accept = createHash('sha1').update(key + WS_GUID).digest('base64');
  const protocol = req.headers['sec-websocket-protocol'] ? `Sec-WebSocket-Protocol: ${req.headers['sec-websocket-protocol'].split(',')[0].trim()}\r\n` : '';
  socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n${protocol}\r\n`);
  const text = Buffer.from(String(reason).slice(0, 120), 'utf8');
  const payload = Buffer.alloc(2 + text.length);
  payload.writeUInt16BE(code, 0);
  text.copy(payload, 2);
  socket.end(Buffer.concat([Buffer.from([0x88, payload.length]), payload]));
}

async function upgradeHandler(req, socket, head) {
  if (design) { socket.end('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n'); return; }
  const match = /^\/ws\/terminal\/([^/]+\/[^/]+)\/ws$/.exec(req.url || '');
  if (!match) {
    socket.end('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
    return;
  }
  const id = match[1];
  socket.on('error', () => {});

  let socketPath;
  try {
    const identity = accounts.requireIdentity(req);
    accounts.checkOrigin(req);
    if (req.headers.host !== new URL(accountsConfig.origin).host) throw new AccountError(403, 'Invalid Dialogue address.');
    if (accounts.editor(id)?.id !== identity.user.id) throw new AccountError(409, 'Editing was released or belongs to another person. Reopen the working copy to start editing.');
    const { workspace } = await resolveWorkspace(id);
    if (workspace.kind !== 'branch') throw new HttpError(403, 'Read-only workspace: terminals are only available on branches.');
    ({ socketPath } = await identityContext.run(identity, () => terminals.ensure(workspace)));
    trackConnection(identity, socket);
  } catch (error) {
    const message = error instanceof HttpError || error instanceof TerminalError || error instanceof AccountError || error instanceof WorkerError ? error.message : 'Terminal could not be started.';
    if (!(error instanceof HttpError) && !(error instanceof TerminalError) && !(error instanceof AccountError) && !(error instanceof WorkerError)) console.error(error);
    rejectUpgrade(socket, req, 1011, message);
    return;
  }

  const upstream = net.connect({ path: socketPath });
  upstream.on('error', () => socket.destroy());
  socket.on('close', () => upstream.destroy());
  upstream.on('close', () => socket.destroy());
  upstream.once('connect', () => {
    const lines = [`${req.method} ${req.url} HTTP/1.1`];
    for (let i = 0; i < req.rawHeaders.length; i += 2) lines.push(`${req.rawHeaders[i]}: ${req.rawHeaders[i + 1]}`);
    upstream.write(`${lines.join('\r\n')}\r\n\r\n`);
    if (head.length) upstream.write(head);
    socket.pipe(upstream);
    upstream.pipe(socket);
  });
}

// --- startup ---------------------------------------------------------------------------

const server = http.createServer(requestHandler);
server.on('upgrade', (req, socket, head) => {
  if (proxy.handleUpgrade(req, socket, head)) return;
  upgradeHandler(req, socket, head).catch((error) => {
    console.error(error);
    socket.destroy();
  });
});

let shuttingDown = false;
async function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  agentAuth.shutdown();
  terminals.shutdown();
  server.close();
  await guided.shutdown().catch(error => console.error(error));
  await requests.shutdown().catch((error) => console.error(error));
  // Preview servers run in their own process groups: stop them explicitly.
  await live.shutdown().catch(() => {});
  await workers.shutdown();
  accounts.close();
  process.exit(0);
}
if (nativeVersion) {
  // Only the AppKit parent owns this pipe. The web app receives status only.
  const commands = require('node:readline').createInterface({ input: process.stdin });
  commands.on('line', line => {
    if (line.length > 4096) return;
    try {
      const {figmaToken: token} = JSON.parse(line);
      if (typeof token === 'string' && /^[!-~]{0,2048}$/.test(token)) requests.figmaToken = token;
    } catch { /* Ignore an incomplete native message. */ }
  });
  process.stdin.once('end', shutdown);
}
if (launchId) {
  process.once('disconnect', shutdown);
  if (!process.connected) void shutdown();
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

const initialize = async () => {
  if (workers.mac) await workers.assertReady();
  await ensureData();
  if (!workers.mac) await workers.assertReady();
};
initialize()
  .then(() => {
    server.listen(PORT, HOST, () => {
      if (nativeVersion) {
        accounts.db.prepare('DELETE FROM sessions').run();
        const cookie = accounts.developmentSession(accounts.config.ownerEmail);
        process.stdout.write(JSON.stringify({origin:accountsConfig.origin,cookie,version:nativeVersion})+'\n');
      }
      console.log(`Dialogue local server running at http://${HOST}:${PORT}`);
      console.log(`Data directory: ${DATA_ROOT}`);
    });
    // A Mac can reopen a verified design offline. A provider probe shares the
    // heavy worker slot with dependency setup. Check on connect, request or an
    // explicit Settings check so an offline provider cannot block that preview.
    if (!nativeVersion) agentAuth.check().then((status) => {
      if (!status.ready) console.log(`AI model not ready (${status.reason}): ${status.detail.split('\n')[0]}`);
    }).catch((error) => console.error(error));
    // Setups interrupted by a restart, or still waiting, start again.
    projects.list().then((list) => {
      for (const project of list) {
        if (['queued', 'running', 'waiting-for-agent'].includes(project.previewSetup?.status)) setup.enqueue(project.slug);
      }
    }).catch((error) => console.error(error));
  })
  .catch((error) => {
    console.error(error);
    process.exit(1);
  });
