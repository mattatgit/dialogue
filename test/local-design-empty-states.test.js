const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs/promises');
const { designServer } = require('./helpers/design-server.js');
const { Workers, workerConfig } = require('../server/workers.js');
const { previewBrowser, until } = require('../server/browser-driver.js');

test('V2 empty states use the Figma layout and the first verified prototype replaces the placeholder', {
  skip: process.platform !== 'darwin' || process.env.DIALOGUE_TEST_MAC_LAUNCHD !== '1',
  timeout: 90000
}, async t => {
  const s = await designServer(t);
  const workers = new Workers({
    dataRoot: path.join(s.root, 'empty-states-browser'),
    appRoot: path.resolve(__dirname, '..'),
    config: workerConfig({ ...s.owner.env, DIALOGUE_WORKER_MODE:'direct' })
  });
  const browser = await previewBrowser(workers, await workers.directory('browser'));
  s.after(async () => { await browser.close(); await workers.shutdown(); });
  const evalPage = source => browser.evaluate(source);
  const logIn = account => browser.call('Network.setCookie', {
    name:'dialogue-session', value:account.headers.Cookie.slice('dialogue-session='.length), url:s.origin
  });
  const click = selector => evalPage(`document.querySelector(${JSON.stringify(selector)}).click()`);
  const inspect = async (asset, text, size, gap, offset) => {
    await until(() => evalPage("!!document.querySelector('.design-empty:not([hidden]) img')?.naturalWidth"));
    const layout = await evalPage(`(() => {
      const panel = document.querySelector('.design-empty:not([hidden])');
      const art = panel.querySelector('img'), copy = panel.querySelector('p');
      const image = art.getBoundingClientRect(), caption = copy.getBoundingClientRect(), surface = panel.getBoundingClientRect();
      return {
        asset: new URL(art.src).pathname, naturalWidth: art.naturalWidth, copy: copy.textContent.trim(),
        width: image.width, height: image.height, gap: caption.top - image.bottom,
        offset: (image.left + image.width / 2) - (surface.left + surface.width / 2),
        font: getComputedStyle(copy).fontSize, colour: getComputedStyle(copy).color
      };
    })()`);
    assert.equal(layout.asset, '/assets/empty-states/' + asset + '.png');
    assert.equal(layout.naturalWidth, 1254);
    assert.equal(layout.copy, text);
    assert.equal(layout.width, size);
    assert.equal(layout.height, size);
    assert.ok(Math.abs(layout.gap - gap) < 1);
    assert.ok(Math.abs(layout.offset - offset) < 1);
    assert.equal(layout.font, '16px');
    assert.equal(layout.colour, 'rgb(158, 163, 158)');
    const directory = process.env.DIALOGUE_DESIGN_EVIDENCE;
    if (directory?.startsWith('/private/tmp/')) {
      await fs.mkdir(directory, { recursive:true });
      await browser.screenshot(path.join(directory, asset + '-empty.png'));
    }
  };

  await logIn(s.owner);
  await browser.navigate(s.origin + '/projects.html');
  await inspect('projects', 'Click Create to start a new Dialogue project', 176, 31, -16);
  await click('.design-nav [href="/design-systems.html"]');
  await inspect('design-systems', 'Design system import is unavailable in this build', 176, 31, -16);
  assert.equal(await evalPage("document.querySelector('.design-titlebar button').disabled"), true);
  assert.equal(await evalPage("document.querySelector('.design-nav [aria-current=page]').getAttribute('href')"), '/design-systems.html');

  const { project } = await s.call('/api/design/projects', { name:'Empty canvas fixture' });
  const editor = s.origin + '/workspace.html?id=' + project.id;
  await browser.navigate(editor);
  await inspect('builds', 'Ask Dialogue to build something great', 180, 32, 4);
  assert.equal(await evalPage("document.body.dataset.mode"), 'comment');
  assert.equal(await evalPage("document.querySelector('[data-comment-form]').hidden"), false);
  assert.equal(await evalPage("document.querySelector('.review-hit-layer').getClientRects().length"), 0);
  assert.equal(await evalPage("document.querySelector('.conversation-empty').getClientRects().length"), 0);
  await click('[data-mode-button=test]');
  assert.equal(await evalPage("document.body.dataset.mode"), 'test');
  assert.equal(await evalPage("document.querySelector('[data-prototype-empty]').hidden"), false);

  // A read-only teammate receives the existing status instead of an invitation to build.
  await logIn(s.viewer);
  await browser.call('Page.reload');
  await until(() => evalPage("document.querySelector('[data-load-state]')?.textContent.includes('first verified change')"));
  assert.equal(await evalPage("document.querySelector('[data-prototype-empty]').hidden"), true);

  await logIn(s.owner);
  await browser.call('Page.reload');
  await until(() => evalPage("document.querySelector('[data-prototype-empty]')?.hidden === false"));
  const send = async message => {
    await evalPage(`(() => {
      const feedback = document.querySelector('[data-comment-form] textarea');
      feedback.value = ${JSON.stringify(message)};
      feedback.dispatchEvent(new Event('input', {bubbles:true}));
    })()`);
    // The checkpoint notice can arrive before the conversation poll settles the request.
    await until(() => evalPage("!!document.querySelector('[data-comment-form] .composer-send:not(:disabled):not([hidden])')"), 15000);
    await click('[data-comment-form] .composer-send');
  };
  await send('Create a failed build');
  await until(() => evalPage(`document.querySelector('[data-prototype-empty]').hidden &&
    document.querySelector('.design-editor-notice').textContent.includes('Draft saved')`));
  assert.equal(await evalPage("document.querySelector('[data-load-state]').hidden"), false);

  await send('Create a prototype');
  await until(() => evalPage("window.DialogueWorkspace?.ready && !document.querySelector('[data-prototype-frame-shell]').hasAttribute('data-awaiting-layout')"));
  assert.equal(await evalPage("document.querySelector('[data-prototype-empty]').hidden"), true);
  assert.equal(await evalPage("document.body.hasAttribute('data-empty-prototype')"), false);
});
