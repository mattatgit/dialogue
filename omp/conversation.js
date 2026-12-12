import { promises as fs } from 'node:fs';
const LIMIT = 32768;
// Complete user-facing final prose only. Tool results, arguments and thinking
// never enter this channel, even if printed to stdout by another extension.
export function finalReply(message) {
  if (message?.role !== 'assistant' || message.stopReason !== 'stop' || !Array.isArray(message.content)) return null;
  const text = message.content.filter(p => p?.type === 'text' && typeof p.text === 'string').map(p => p.text).join('\n\n');
  if (!text.trim()) return null;
  return { state: 'complete', text: text.slice(0, LIMIT), truncated: text.length > LIMIT };
}
export default function(pi) {
  const file = process.env.DIALOGUE_REPLY_FILE;
  if (!file) return;
  let pending = Promise.resolve(), lastWrite = 0;
  const save = value => {
    pending = pending.catch(() => {}).then(() => fs.writeFile(file, JSON.stringify(value), {mode:0o600}));
    return pending;
  };
  const errorCode = message => {
    const detail = String(message?.errorMessage || '');
    if (/\b(?:402|429)\b|rate.?limit|usage.?limit|quota|out of credit/i.test(detail)) return 'limit';
    if (/\b(?:401|403)\b|unauthori[sz]ed|authentication|invalid.api.key/i.test(detail)) return 'connection';
    if (/overloaded|network|fetch failed|timed? ?out|\b50[0234]\b/i.test(detail)) return 'unavailable';
    return 'provider';
  };
  if (process.env.DIALOGUE_STREAM_DISCUSSION === '1') {
    pi.on('tool_execution_start', () => save({}));
    pi.on('turn_start', () => { lastWrite = 0; return save({}); });
    pi.on('message_update', event => {
      const delta = event.assistantMessageEvent;
      if (delta?.type === 'toolcall_start') return save({});
      if (delta?.type !== 'text_delta' || event.message?.role !== 'assistant') return;
      if (Date.now()-lastWrite < 100) return;
      const parts = event.message.content || [];
      if (parts.some(p => p.type === 'toolCall')) return;
      // Publish only complete words of assistant prose. A credential crossing
      // two deltas must be complete before the server applies redaction.
      const text = parts.filter(p=>p.type==='text').map(p=>p.text).join('\n\n').replace(/\S+$/, '').slice(0,LIMIT);
      lastWrite = Date.now();
      if (text) return save({state:'partial',text});
    });
  }
  pi.on('turn_end', async event => {
    if (event.message?.stopReason === 'error') return save({state:'failed',code:errorCode(event.message)});
    if (event.toolResults?.length) return;
    const reply = finalReply(event.message);
    if (reply) await save(reply);
  });
}
