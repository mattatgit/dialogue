const fs = require('node:fs/promises');
const { O_RDONLY, O_NOFOLLOW, O_NONBLOCK } = require('node:fs').constants;
const path = require('node:path');
const { createHash } = require('node:crypto');

function activityPath(root, workspaceId) {
  return path.join(root, `${createHash('sha256').update(workspaceId).digest('hex')}.json`);
}

async function readActivity(file) {
  try {
    const handle = await fs.open(file, O_RDONLY | O_NOFOLLOW | O_NONBLOCK);
    let raw;
    try {
      const stat = await handle.stat();
      if (!stat.isFile() || stat.size > 4096) return null;
      const buffer = Buffer.alloc(4097);
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
      if (bytesRead > 4096) return null;
      raw = buffer.subarray(0, bytesRead).toString('utf8');
    } finally { await handle.close(); }
    if (raw.length > 4096) return null;
    const value = JSON.parse(raw);
    if (!value || !['working', 'complete'].includes(value.state) ||
        typeof value.text !== 'string' || value.text.length > 180 || /[\r\n\u0000-\u001f\u007f]/.test(value.text) ||
        typeof value.updatedAt !== 'string' || !Number.isFinite(Date.parse(value.updatedAt))) return null;
    return { state: value.state, text: value.text, updatedAt: value.updatedAt };
  } catch (error) {
    if (['ENOENT','ELOOP','EACCES'].includes(error.code) || error instanceof SyntaxError) return null;
    throw error;
  }
}

module.exports = { activityPath, readActivity };
