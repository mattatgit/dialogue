const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const http = require('node:http');
const { Runner } = require('../server/runner.js');
const { PreviewProxy } = require('../server/preview-proxy.js');
const { outputSpec, copyBrowserOutput } = require('../server/browser-output.js');
const { parseRecipe } = require('../server/recipe.js');

async function fixture(t) {
  const tmp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'dialogue-output-')));
  t.after(() => fs.rm(tmp, { recursive: true, force: true }));
  const make = async (name, raw) => {
    const dir = path.join(tmp, name);
    await fs.mkdir(dir, { recursive: true });
    const parsed = parseRecipe(JSON.stringify({ version: 1, ...raw }));
    assert.equal(parsed.ok, true, parsed.error);
    const runner = new Runner({
      dir,
      stampDir: path.join(tmp, name + '-state'),
      recipe: parsed.recipe,
      localV2: true
    });
    t.after(() => runner.stop());
    return runner;
  };
  const proxy = new PreviewProxy();
  const server = http.createServer((req, res) => {
    if (!proxy.handleRequest(req, res)) res.writeHead(404).end();
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const view = (id, target) => {
    const host = proxy.register(id, target) + '.preview.localhost';
    return (route, options = {}) =>
      new Promise((resolve, reject) => {
        const req = http.request(
          {
            hostname: '127.0.0.1',
            port: server.address().port,
            path: route,
            ...options,
            headers: { host, ...options.headers }
          },
          (res) => {
            const chunks = [];
            res.on('data', (chunk) => chunks.push(chunk));
            res.on('end', () => resolve(new Response(Buffer.concat(chunks), { status: res.statusCode })));
          }
        );
        req.on('error', reject);
        req.end();
      });
  };
  return { tmp, make, view };
}
test('static previews publish declared output and keep private configuration outside the browser, including after a revision changes', async (t) => {
  const { tmp, make, view } = await fixture(t);
  const runner = await make('design', {
    kind: 'static',
    browserOutput: { files: ['index.html', 'style.css'] }
  });
  for (const [file, text] of Object.entries({
    'index.html': 'Revision one',
    'style.css': 'body{color:red}',
    'private.json': 'SYNTHETIC_PRIVATE_CONFIG',
    'notes.js': 'SYNTHETIC_PRIVATE_SOURCE'
  }))
    await fs.writeFile(path.join(runner.dir, file), text);
  await runner.start();
  const live = view('owner', () => runner.target);
  assert.equal(await (await live('/')).text(), 'Revision one');
  assert.match(await (await live('/style.css')).text(), /red/);
  for (const file of ['private.json', 'notes.js']) assert.equal((await live('/' + file)).status, 404);
  const revision = path.join(tmp, 'revision-one');
  await copyBrowserOutput(runner.target, revision);
  const old = view('history', () => ({
    kind: 'static',
    root: revision,
    boundary: revision,
    published: true
  }));
  await fs.writeFile(path.join(runner.dir, 'index.html'), 'Revision two');
  assert.equal(await (await live('/')).text(), 'Revision two');
  assert.equal(await (await old('/')).text(), 'Revision one');
  await fs.rename(path.join(runner.dir, 'style.css'), path.join(runner.dir, 'old.css'));
  await fs.symlink('private.json', path.join(runner.dir, 'style.css'));
  assert.equal((await live('/style.css')).status, 404);
  assert.match(await (await old('/style.css')).text(), /red/);
  await assert.rejects(copyBrowserOutput(runner.target, path.join(tmp, 'incomplete')));
  await assert.rejects(fs.stat(path.join(tmp, 'incomplete')), { code: 'ENOENT' });
  assert.throws(() => outputSpec({ files: ['../outside.js'] }));
  assert.throws(() => outputSpec({ directory: '.' }));
});
test('a bundle publishes its declared browser directory with no development listener', async (t) => {
  const { make, view } = await fixture(t);
  const run = await make('site', {
    kind: 'bundle',
    start: 'mkdir -p dist && cp page.html dist/index.html',
    browserOutput: { directory: 'dist' }
  });
  await fs.writeFile(path.join(run.dir, 'page.html'), 'Built page');
  await fs.writeFile(path.join(run.dir, 'private.json'), 'SYNTHETIC_PRIVATE_CONFIG');
  await run.start();
  const get = view('bundle', () => run.target);
  assert.equal(await (await get('/')).text(), 'Built page');
  assert.equal((await get('/page.html')).status, 404);
  assert.equal((await get('/private.json')).status, 404);
  assert.equal(run.child, null);
});
test('managed local preview and install share a private project home, publish exact routes and omit provider and host credentials', async (t) => {
  const { tmp, make, view } = await fixture(t);
  const key = 'DIALOGUE_SYNTHETIC_PROVIDER_TOKEN';
  process.env[key] = 'FIXTURE_ONLY';
  t.after(() => delete process.env[key]);
  const raw = {
    kind: 'server',
    transport: 'socket',
    browserRoutes: ['/'],
    start: 'node serve.cjs',
    install: 'node check.cjs'
  };
  async function start(name) {
    const r = await make(name, raw);
    r.env.OPENAI_API_KEY = 'DISPOSABLE_TEST_MARKER';
    await fs.writeFile(
      path.join(r.dir, 'check.cjs'),
      "require('fs').writeFileSync('install-report',JSON.stringify({home:process.env.HOME,private:process.env.DIALOGUE_SYNTHETIC_PROVIDER_TOKEN,provider:process.env.OPENAI_API_KEY}))"
    );
    await fs.writeFile(
      path.join(r.dir, 'serve.cjs'),
      "require('http').createServer((req,res)=>res.end(JSON.stringify({home:process.env.HOME,private:process.env.DIALOGUE_SYNTHETIC_PROVIDER_TOKEN,provider:process.env.OPENAI_API_KEY,url:req.url,cookie:req.headers.cookie}))).listen(process.env.DIALOGUE_PREVIEW_SOCKET)"
    );
    await r.start();
    return r;
  }
  const one = await start('one'),
    two = await start('two');
  const get = view('managed', () => one.target);
  const response = await (await get('/?ignored=1', { headers: { cookie: 'fixture-cookie' } })).json();
  const report = JSON.parse(await fs.readFile(path.join(one.dir, 'install-report')));
  assert.deepEqual(report, { home: response.home });
  assert.deepEqual(response, { home: report.home, url: '/' });
  assert.ok(report.home.startsWith(tmp + '/one-state/'));
  assert.notEqual(report.home, JSON.parse(await fs.readFile(path.join(two.dir, 'install-report'))).home);
  assert.equal((await get('/private.json')).status, 404);
  assert.equal((await get('/', { method: 'POST' })).status, 404);
  assert.equal(one.target.port, undefined);
  const socket = one.target.socketPath;
  await one.stop();
  await assert.rejects(fs.stat(socket), { code: 'ENOENT' });
  const tcp = await make('legacy', { kind: 'server', start: 'exit 1' });
  await assert.rejects(tcp.start(), /local preview recipe/);
});
