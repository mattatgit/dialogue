const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { execFile } = require('node:child_process');
const exec = require('node:util').promisify(execFile);
const { Runner } = require('./runner.js');
const { parseRecipe, RECIPE_PATH } = require('./recipe.js');
const { outputTarget, copyBrowserOutput } = require('./browser-output.js');
const { readProjectFile } = require('./project-files.js');
const { previewBrowser, until } = require('./browser-driver.js');

const { thumbnail, root, isolatedComponent, usable } = require('../js/prototype-review-bridge.js');

const { desktopViewport } = require('../js/design-viewport.mjs');

async function git(dir, args, env = {}) {
  const result = await exec('git', ['-c', 'core.hooksPath=/dev/null', '-C', dir, ...args], {
    env: {
      PATH: process.env.PATH,
      HOME: dir,
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_AUTHOR_NAME: 'Dialogue',
      GIT_AUTHOR_EMAIL: 'local@dialogue.invalid',
      GIT_COMMITTER_NAME: 'Dialogue',
      GIT_COMMITTER_EMAIL: 'local@dialogue.invalid',
      ...env
    }
  });
  return result.stdout.trim();
}
async function createOrigin(data, id, source) {
  const origins = path.join(data, 'local-origins');
  await fs.mkdir(origins, { recursive: true, mode: 0o700 });
  const dest = path.join(origins, id + '.git');
  await fs.mkdir(dest, { mode: 0o700 });
  const tmp = await fs.mkdtemp(path.join(origins, 'seed-'));
  try {
    await git(dest, ['init', '--bare', '--template=', '-q', '-b', 'main']);
    if (source) {
      // Fetch the verified tree, without history, branches, hooks or config.
      const tree = await git(source.mirror, ['rev-parse', source.sha + '^{tree}']);
      await git(dest, ['fetch', '--no-tags', source.mirror, tree]);
      const commit = await git(dest, ['commit-tree', tree, '-m', 'Duplicate project']);
      await git(dest, ['update-ref', 'refs/heads/main', commit]);
    } else {
      await git(tmp, ['init', '--template=', '-q', '-b', 'main']);
      await fs.mkdir(path.join(tmp, 'site'));
      await fs.mkdir(path.join(tmp, '.dialogue'));
      await fs.writeFile(
        path.join(tmp, RECIPE_PATH),
        JSON.stringify({ version: 1, kind: 'static', root: '.', browserOutput: { directory: 'site' } })
      );
      await fs.writeFile(
        path.join(tmp, 'site', 'index.html'),
        '<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>New project</title><body></body></html>'
      );
      await fs.writeFile(path.join(tmp, '.gitignore'), 'node_modules/\ndist/\n.env\n.env.*\n');
      await git(tmp, ['add', '.']);
      await git(tmp, ['commit', '-qm', 'Create web project']);
      await git(dest, ['fetch', '--no-tags', tmp, 'refs/heads/main:refs/heads/main']);
    }
    return dest;
  } catch (error) {
    await fs.rm(dest, { recursive: true, force: true });
    throw error;
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
}
async function restoreTree(work, repo, sha) {
  const base = await repo.draftTree(work);
  const tmp = await fs.mkdtemp(path.join(require('node:os').tmpdir(), 'dialogue-restore-'));
  const env = { GIT_INDEX_FILE: path.join(tmp, 'index') };
  try {
    await git(work.dir, ['read-tree', base], env);
    await git(work.dir, ['update-index', '--refresh'], env);
    await git(work.dir, ['read-tree', '-m', '-u', base, sha], env);
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
}
function savedOutput(data, id, rev) {
  const root = path.join(data, 'browser-revisions', id, rev.id, 'site');
  return { kind: 'static', root, boundary: root, published: true };
}
async function verifyRevision(service, project, repo, rev, signal, phase) {
  const { data, workers, proxy, port } = service;
  const dir = path.join(data, 'setup', project.id, 'verify-' + rev.id);
  const destination = path.join(data, 'browser-revisions', project.id, rev.id);
  await fs.mkdir(destination, { recursive: true, mode: 0o700 });
  const registration = 'verify:' + rev.id;
  let runner, browser, browserDir;
  const cancelRunner = () => { runner?.stop().catch(() => {}); };
  try {
    await repo.checkoutSetupTree(dir, rev.sha);
    const parsed = parseRecipe(await readProjectFile(dir, path.join(dir, RECIPE_PATH)));
    if (!parsed.ok) throw Error(parsed.error);
    const recipe = parsed.recipe;
    runner = new Runner({
      dir,
      recipe,
      stampDir: path.join(destination, 'state'),
      runtime: workers,
      attribution: { project: project.id, phase: 'checkpoint' },
      localV2: true
    });
    signal?.throwIfAborted();
    signal?.addEventListener('abort', cancelRunner, { once: true });
    runner.on('state', state => {
      if (state === 'installing') phase?.('Installing dependencies…');
      if (state === 'starting') phase?.('Preparing the preview…');
    });
    await runner.start();
    phase?.('Testing changes…');
    let target = runner.target;
    const hasOutput = target.kind === 'static' || !!recipe.browserOutput;
    if (hasOutput) {
      const published =
        target.kind === 'static' ? target : await outputTarget(dir, path.resolve(dir, recipe.root), recipe);
      await copyBrowserOutput(published, path.join(destination, 'site'));
      // Verify the identical, sealed artifact the viewer will receive.
      target = savedOutput(data, project.id, rev);
    }
    const token = proxy.register(registration, () => target);
    browserDir = await workers.directory('design-verification');
    browser = await previewBrowser(workers, browserDir, { project: project.id, phase: 'checkpoint' }, signal);
    const url = 'http://' + token + '.preview.localhost:' + port + recipe.entry;
    const verificationViewport = recipe.viewport || rev.canvasViewport || desktopViewport;
    await browser.call('Emulation.setDeviceMetricsOverride', {
      ...verificationViewport,
      deviceScaleFactor: 1,
      mobile: false
    });
    await browser.navigate(url);
    await until(
      () =>
        browser.evaluate(
          'location.href === ' + JSON.stringify(url) + ' && document.readyState === "complete"'
        ),
      10000
    );
    const rendered = await browser.evaluate(
      'new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(Boolean(document.body?.innerText.trim() || document.querySelector("canvas,svg,img,video,iframe,input"))))))'
    );
    if (
      !rendered ||
      browser.events.some(
        (e) =>
          e.event === 'Runtime.exceptionThrown' ||
          (e.status >= 400 && !e.url?.endsWith('/favicon.ico')) ||
          (e.event === 'Network.loadingFailed' && e.type !== 'Image')
      )
    )
      throw Error('This checkpoint did not render successfully.');
    const previewTitle = String(await browser.evaluate("String(document.querySelector('h1')?.innerText || document.title || '').trim().slice(0,80)")).replace(/\s+/g, ' ').trim();
    const framing = await browser.evaluate(`(${thumbnail})(${root}, ${isolatedComponent}, ${usable})`);
    await browser.screenshot(path.join(destination, 'thumbnail.png'), framing.clip);
    let classification = null;
    try {
      const meta = JSON.parse(await readProjectFile(dir, path.join(dir, '.dialogue', 'project.json'), 4096));
      if (['Website', 'Prototype'].includes(meta.type)) classification = meta.type;
    } catch {}
    return { state: 'verified', previewTitle, browserOutput: hasOutput, entry: recipe.entry, classification,
      thumbnailBackground: framing.cover,
      verificationViewport, fixedViewport: recipe.viewport || null };
  } finally {
    signal?.removeEventListener('abort', cancelRunner);
    proxy.unregister(registration);
    try {
      await browser?.close();
    } finally {
      try {
        await runner?.stop();
      } finally {
        if (browserDir) await fs.rm(browserDir, { recursive: true, force: true });
        await repo.git(['worktree', 'remove', '--force', dir]).catch(async (error) => {
          if (
            await fs.stat(path.join(dir, '.git')).then(
              () => true,
              () => false
            )
          )
            throw error;
        });
      }
    }
  }
}
module.exports = { createOrigin, git, restoreTree, verifyRevision, savedOutput };
