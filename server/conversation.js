// Branch-owned OMP state is durable; only this branch's session directory is
// mounted in its worker. The public transcript remains in request records.
const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { readProjectFile } = require('./project-files.js');
const REPLY_LIMIT = 32768;
function conversationDir(root, id) { return path.join(root, '.sessions', createHash('sha256').update(id).digest('hex')); }
function attachmentDir(root, id) { return path.join(root, '.attachments', createHash('sha256').update(id).digest('hex')); }
async function sessionArgs(dir, required = false, workingDirectory) {
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  const files = (await fs.readdir(dir, { withFileTypes: true })).filter(f => f.isFile() && f.name.endsWith('.jsonl'));
  if (required && !files.length) throw new Error('The saved agent conversation is missing. Restore its session data before continuing.');
  let resume = files.length ? ['--continue'] : [];
  // OMP resumes with the cwd in its session header, even after the caller
  // changes directory. Never resume an inspection session inside an edit.
  if (workingDirectory && files.length) {
    const recent = files.sort((a,b) => b.name.localeCompare(a.name))[0];
    const filename = path.join(dir, recent.name);
    const file = await fs.open(filename, 'r');
    try {
      const buffer = Buffer.alloc(65536);
      const {bytesRead} = await file.read(buffer, 0, buffer.length, 0);
      let header;
      for (const line of buffer.toString('utf8', 0, bytesRead).split('\n')) {
        if (!line) continue;
        try { const row = JSON.parse(line); if (row.type === 'session') { header = row; break; } }
        catch { break; }
      }
      const previous = typeof header?.cwd === 'string' && await fs.realpath(header.cwd).catch(() => null);
      resume = previous === await fs.realpath(workingDirectory) ? ['--session', filename] : [];
    } finally { await file.close(); }
  }
  return ['--session-dir', dir, ...resume, '--no-title', '--no-pty'];
}
const providerErrors = {
  limit:'Your model provider reached a usage limit. Retry when your allowance is available.',
  connection:'Your model provider could not authorise this request. Check the connection in Settings, then retry.',
  unavailable:'The model provider could not be reached. You can retry this request.',
  provider:'The model provider could not finish this request. You can retry it.'
};
function publicReply(text, capability) {
  let safe = text.replace(/\b(?:sk-|figd_|gh[pousr]_)[A-Za-z0-9_-]+/g, '[redacted]')
    .replace(/(\bBearer\s+|[?&](?:access|token|key)=)[^\s&)`]+/gi,'$1[redacted]');
  if (capability) safe = safe.replaceAll(capability, '[redacted]');
  return safe;
}
async function readReply(file, state = 'complete') {
  try {
    const value = JSON.parse((await readProjectFile(path.dirname(file), file, 256 * 1024)).toString('utf8'));
    if (state === 'failure') {
      if (value.state !== 'failed') return null;
      const code = Object.hasOwn(providerErrors, value.code) ? value.code : 'provider';
      return { code, message: providerErrors[code] };
    }
    if (value.state !== state || typeof value.text !== 'string' || value.text.length > REPLY_LIMIT || /[\u0000-\u0008\u000b-\u001f]/.test(value.text)) return null;
    return { text: value.text, truncated: value.truncated === true };
  } catch (error) { if (error.code === 'ENOENT' || error instanceof SyntaxError) return null; throw error; }
}
module.exports = { conversationDir, attachmentDir, sessionArgs, readReply, publicReply, REPLY_LIMIT };
