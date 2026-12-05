// Exercise the actual V2 shell inside the same disposable AppKit host as the preview gate.
const fs = require('node:fs/promises');
const path = require('node:path');
const assert = require('node:assert/strict');
const exec = require('node:util').promisify(require('node:child_process').execFile);
const { designServer } = require('../../test/helpers/design-server.js');

async function main() {
  const [out, binary] = process.argv.slice(2);
  let cleanup;
  try {
    const server = await designServer({
      after(fn) {
        cleanup = fn;
      }
    });
    const created = await server.call('/api/design/projects', {
      name: 'Dock study',
      prompt: 'Create a prototype'
    });
    const base = '/api/design/projects/' + created.project.id;
    const started = await server.call(base + '/requests', { feedback: 'Use blue' });
    assert.equal(started.status, 202);
    await server.wait(
      async () => (await server.call(base + '/conversation')).requests[0]?.status === 'completed'
    );
    const pages = [
      [
        'v2-projects',
        '/projects.html',
        'document.querySelector(".design-tile")?.innerText.includes("Dock study")'
      ],
      [
        'v2-build',
        '/workspace.html?id=' + created.project.id,
        'Boolean(window.DialogueWorkspace?.ready && document.querySelector("[data-prototype-frame]").contentDocument===null && document.querySelector(".design-history-button"))'
      ],
      [
        'v2-settings',
        '/settings.html',
        'Boolean(document.querySelector(".design-settings .design-nav") && !document.querySelector("#account-email")?.getClientRects().length)'
      ]
    ];
    const config = {
      origin: server.origin,
      cookie: server.owner.headers.Cookie.slice('dialogue-session='.length),
      pages: pages.map(([name, address, check]) => ({ name, url: server.origin + address, check }))
    };
    const input = path.join(out, 'input.json');
    try {
      await fs.writeFile(input, JSON.stringify(config), { mode: 0o600, flag: 'wx' });
      await exec(binary, [out], { timeout: 60000 });
    } finally {
      await fs.rm(input, { force: true });
    }
    const rows = JSON.parse(await fs.readFile(path.join(out, 'webkit.json'), 'utf8'));
    assert.equal(rows.length, pages.length);
    for (const result of rows) {
      assert.equal(result.navigation, 'loaded', result.name);
      assert.equal(result.check, true, JSON.stringify(result));
    }
    console.log('Verified V2 Projects, Build and Settings inside WKWebView.');
  } finally {
    await cleanup?.();
  }
}
main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
