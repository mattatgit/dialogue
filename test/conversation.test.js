const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { conversationDir, sessionArgs, readReply, REPLY_LIMIT } = require('../server/conversation.js');

test('full replies preserve Markdown/code and never promote tools, thinking, interrupted or failed turns', async () => {
  const source = await fs.readFile(path.resolve(__dirname, '../omp/conversation.js'), 'utf8');
  const { finalReply } = await import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`);
  const text = '**A complete answer**\n\n' + 'Detailed context. '.repeat(100) + '\n```js\nconst x = 1;\n```';
  const content = [{ type: 'thinking', text: 'private reasoning' }, { type: 'toolCall', name: 'read', arguments: { path: 'secret' } }, { type: 'text', text }];
  assert.deepEqual(finalReply({ role: 'assistant', stopReason: 'stop', content }), { state: 'complete', text, truncated: false });
  for (const stopReason of ['aborted', 'error', 'toolUse']) assert.equal(finalReply({ role: 'assistant', stopReason, content }), null);
  assert.equal(finalReply({ role: 'toolResult', stopReason: 'stop', content }), null);
  assert.equal(finalReply({ role: 'assistant', stopReason: 'stop', content: [{ type: 'thinking', text: 'secret' }] }), null);
  const big = finalReply({ role: 'assistant', stopReason: 'stop', content: [{ type: 'text', text: 'x'.repeat(REPLY_LIMIT + 1) }] });
  assert.equal(big.text.length, REPLY_LIMIT); assert.equal(big.truncated, true);
});

test('native conversation state is branch-specific, resumes after restart and refuses silent history loss', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'dialogue-conversation-')); t.after(() => fs.rm(root, { recursive: true, force: true }));
  const dir = conversationDir(root, 'o-app/main');
  assert.notEqual(dir, conversationDir(root, 'o-app/experiment'));
  assert.ok(!(await sessionArgs(dir)).includes('--continue'));
  await fs.writeFile(path.join(dir, 'native.jsonl'), '{}\n');
  assert.ok((await sessionArgs(dir, true)).includes('--continue'));
  await fs.rm(path.join(dir, 'native.jsonl'));
  await assert.rejects(sessionArgs(dir, true), /conversation is missing/);
});

test('reply reader bounds generated files and refuses symlinks, malformed or unsettled content', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'dialogue-reply-')); t.after(() => fs.rm(root, { recursive: true, force: true }));
  const dir = path.join(root, 'replies'); await fs.mkdir(dir); const file = path.join(dir, 'reply.json');
  await fs.writeFile(file, JSON.stringify({ state: 'complete', text: 'Whole reply.' }));
  assert.deepEqual(await readReply(file), { text: 'Whole reply.', truncated: false });
  await fs.writeFile(file, JSON.stringify({ state: 'working', text: 'Not complete.' })); assert.equal(await readReply(file), null);
  await fs.writeFile(file, 'x'.repeat(256 * 1024 + 1)); await assert.rejects(readReply(file), /too large/);
  const outside = path.join(root, 'private.json'); await fs.writeFile(outside, '{"state":"complete","text":"private"}'); await fs.rm(file); await fs.symlink(outside, file);
  await assert.rejects(readReply(file), /leaves its working copy/);
});

test('resuming a discussion from an edit worker cannot redirect its writes', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'dialogue-session-mode-'));
  t.after(() => fs.rm(root, { recursive:true, force:true }));
  const dir = path.join(root, 'sessions');
  const readOnly = path.join(root, 'discussion');
  await fs.mkdir(readOnly);
  await sessionArgs(dir);
  const file = path.join(dir, '2026-native.jsonl');
  await fs.writeFile(file, '{}\n' + JSON.stringify({type:'session', cwd:readOnly}) + '\n');
  assert.ok((await sessionArgs(dir, true, readOnly)).includes(file));
  const args = await sessionArgs(dir, true, root);
  assert.ok(!args.includes('--continue') && !args.includes('--session'));
});

test('conversation intent keeps design exploration read-only and permits a requested follow-up edit', () => {
  const {designIntent} = require('../server/design-conversation.js');
  for (const message of ['What if we remove the border and add contrast?', 'Compare the two references.', 'Could you suggest a tighter layout?', 'Show the options without changing anything.'])
    assert.equal(designIntent(message), 'discuss', message);
  for (const message of ['Please build that.', 'What would you change? Apply your recommendation.', 'Compare these, then update the secondary button.'])
    assert.equal(designIntent(message), 'auto', message);
});

test('provider errors and streamed text expose only displayable content', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'dialogue-provider-reply-'));
  t.after(() => fs.rm(root, {recursive:true, force:true}));
  const file = path.join(root,'reply.json');
  await fs.writeFile(file, JSON.stringify({state:'failed', code:'limit', error:'private provider payload'}));
  assert.match((await readReply(file,'failure')).message, /usage limit/);
  assert.equal(await readReply(file),null);
  await fs.writeFile(file, JSON.stringify({state:'failed', code:'constructor'}));
  assert.equal((await readReply(file,'failure')).code, 'provider');
  const {publicReply} = require('../server/conversation.js');
  assert.equal(publicReply('Use figd_fixture or ?access=test-value or private-id', 'private-id'), 'Use [redacted] or ?access=[redacted] or [redacted]');
});
