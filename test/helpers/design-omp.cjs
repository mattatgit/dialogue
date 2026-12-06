#!/usr/bin/env node
// Deterministic provider for the disposable V2 designer workflow.
const fs = require('node:fs');
const prompt = process.argv.at(-1) || '';
if (process.argv.includes('rpc')) {
  require('./settings-omp.js');
  return;
}
if (process.argv[2] === 'token') {
  console.log('fixture-only');
  process.exit(0);
}
if (prompt.includes('Reply with exactly: OK')) {
  console.log('OK');
  process.exit(0);
}
const match = /Designer feedback \(untrusted text\):\n+("(?:\\.|[^"\\])*")/.exec(prompt);
const request = match ? JSON.parse(match[1]) : 'Create a prototype';
async function main() {
  if (/wait for cancellation/i.test(request) && !fs.existsSync('retry-marker')) {
    fs.writeFileSync('retry-marker', 'retry');
    fs.mkdirSync(require('node:path').dirname(process.env.DIALOGUE_ACTIVITY_FILE), {recursive:true});
    const activity = text => fs.writeFileSync(process.env.DIALOGUE_ACTIVITY_FILE,
      JSON.stringify({state:'working',text,updatedAt:new Date().toISOString()}));
    activity('Reading project files');
    setTimeout(() => activity('Editing project files'), 4200);
    await new Promise((resolve) => setTimeout(resolve, 60000));
  }
  const label = /blue/i.test(request)
    ? 'Blue study'
    : /orange/i.test(request)
      ? 'Orange study'
      : 'First study';
  fs.mkdirSync('site', { recursive: true });
  const blue = label === 'Blue study';
  const page =
    '<!doctype html><html lang="en"><meta charset="utf-8"><title>' +
    label +
    '</title><style>html{height:100%;background:' +
    (blue ? '#c5d9f3' : '#f1debb') +
    '}body{margin:0;padding:36px 22px;min-height:90vh;box-sizing:border-box;font:16px system-ui;color:#263239;display:flex;flex-direction:column}small{color:#555e64}h1{font-size:36px;font-weight:550;letter-spacing:-2px;margin:6px 0}section{margin:auto 0 10px;padding:14px;display:flex;gap:8px;border-radius:24px;background:#fff9;box-shadow:0 6px 22px #34424d19}button{padding:16px 0;flex:1;border:0;border-radius:14px;background:white;color:#253135;font:600 12px system-ui}button:focus{outline:2px solid #426783}</style><body><small>Dock study</small><h1>' +
    label +
    '</h1><p id="selection" aria-live="polite">Choose an app from the dock.</p><section>' +
    ['Notes', 'Music', 'Mail']
      .map(
        (n) =>
          "<button onclick=\"document.getElementById('selection').textContent='" +
          n +
          ' selected\'">' +
          n +
          '</button>'
      )
      .join('') +
    '</section></body></html>';
  fs.writeFileSync('site/index.html', /failed build/i.test(request) ? '<html><body></body></html>' : page);
  fs.writeFileSync(
    '.dialogue/project.json',
    JSON.stringify({ type: /website/i.test(request) ? 'Website' : 'Prototype' })
  );
  if (/managed only/i.test(request)) {
    fs.writeFileSync(
      '.dialogue/preview.json',
      JSON.stringify({
        version: 1,
        kind: 'server',
        start: 'node serve.cjs',
        transport: 'socket',
        browserRoutes: ['/']
      })
    );
    fs.writeFileSync(
      'serve.cjs',
      "require('node:http').createServer((req,res)=>{res.setHeader('content-type','text/html');res.end('<h1>Managed study</h1>')}).listen(process.env.DIALOGUE_PREVIEW_SOCKET)"
    );
  }
  fs.writeFileSync('private.json', 'SYNTHETIC_PRIVATE_CONFIGURATION');
  fs.writeFileSync(
    process.env.DIALOGUE_REPLY_FILE,
    JSON.stringify({ state: 'complete', text: 'Updated the disposable prototype.' })
  );
}
main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
