const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { dialogueStyle } = require('../server/dialogue-style.js');

test('Dialogue styling is opt-in and stages a bounded set of reusable assets', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'dialogue-style-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  assert.equal(await dialogueStyle('Make a prototype about natural dialogue.', directory), '');
  assert.deepEqual(await fs.readdir(directory), []);
  const reference = await dialogueStyle('Use buttons in the same style as the Dialogue app.', directory);
  assert.match(reference, /Inter Tight/);
  assert.match(reference, /32px high, 8px radius/);
  assert.match(reference, /figma\.com\/design/);
  assert.deepEqual((await fs.readdir(path.join(directory, 'dialogue-style'))).sort(),
    ['InterTight-Latin.woff2','InterTight-OFL.txt','controls.html','more.svg','projects.svg','send.svg','settings.svg','share-chevron.svg']);
});
