const test = require('node:test'),
  assert = require('node:assert/strict'),
  path = require('node:path'),
  fs = require('node:fs/promises');
const { designServer } = require('./helpers/design-server.js');
const { Workers, workerConfig } = require('../server/workers.js');
const { previewBrowser, until } = require('../server/browser-driver.js');

test('project navigation keeps legacy controls out of the first frames and honours reduced motion', {
  skip: process.platform !== 'darwin' || process.env.DIALOGUE_TEST_MAC_LAUNCHD !== '1'
}, async (t) => {
  const s = await designServer(t);
  await s.call('/api/design/projects', {name:'Navigation fixture'});
  const png = require('./helpers/settings-fixture.js').PNG;
  const upload = await fetch(s.origin+'/api/account/avatar', {method:'PUT', headers:s.owner.headers, body:JSON.stringify({png})});
  assert.equal(upload.status,200);
  for (const page of ['projects', 'settings']) {
    const response = await fetch(s.origin+'/'+page+'.html',{headers:s.owner.headers});
    const html = await response.text();
    assert.equal(response.headers.get('cache-control'),'no-store');
    assert.ok(html.includes('src="data:image/png;base64,'+png+'"'));
    assert.ok(html.includes('class="design-account"'));
    if (page==='settings') {
      assert.match(html, /<header class="page-head" hidden>/);
      assert.match(html, /<aside class="sidebar" hidden>/);
      assert.ok(html.includes('class="design-settings '));
    }
    const other = await fetch(s.origin+'/'+page+'.html',{headers:s.viewer.headers});
    assert.ok(!(await other.text()).includes(png));
  }
  const runtime = new Workers({dataRoot:path.join(s.root,'navigation-browser'), appRoot:path.resolve(__dirname,'..'),
    config:workerConfig({...s.owner.env,DIALOGUE_WORKER_MODE:'direct'})});
  const browser = await previewBrowser(runtime, await runtime.directory('browser'));
  s.after(async () => { await browser.close(); await runtime.shutdown(); });
  await browser.call('Network.setCookie', {name:'dialogue-session',value:s.owner.headers.Cookie.slice('dialogue-session='.length),url:s.origin});
  await browser.call('Page.addScriptToEvaluateOnNewDocument', {source:`
    if(window===top && location.pathname==='/workspace.html') {
      window.firstFrames={legacy:[],left:[],duration:0};
      addEventListener('animationend',e=>{if(e.animationName==='open-project') firstFrames.duration=e.elapsedTime*1000});
      function sample(){
        const canvas=document.querySelector('.review-canvas');
        if(canvas) {
          firstFrames.left.push(canvas.getBoundingClientRect().left);
          for(const n of document.querySelectorAll('.review-header .review-mode-switch,.review-crumb,.review-home,.review-top-actions,.review-canvas > .grid-toggle')){
            if(n.getClientRects().length) firstFrames.legacy.push(n.className);
          }
        }
        if(firstFrames.left.length<24) requestAnimationFrame(sample);
      }
      requestAnimationFrame(sample);
    }`});
  for(const reduced of [false,true]) {
    await browser.call('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:reduced?'reduce':'no-preference'}]});
    await browser.navigate(s.origin+'/projects.html');
    await until(()=>browser.evaluate("!!document.querySelector('.design-tile a')"));
    // Even a missing editor module must never reveal the hosted toolbar.
    await browser.call('Network.setBlockedURLs',{urls:reduced?['*design-editor.mjs']:[]});
    await browser.evaluate("document.querySelector('.design-tile a').click()");
    await until(()=>browser.evaluate('window.firstFrames?.left.length>=24'));
    const {legacy,left,duration}=await browser.evaluate('firstFrames');
    assert.deepEqual(legacy,[]);
    if(reduced) {
      assert.equal(duration,0);
      assert.equal(new Set(left).size,1);
      assert.match(await browser.evaluate("document.querySelector('[data-load-state]').textContent"),/editor could not open/);
    } else {
      assert.equal(duration,100);
      assert.ok(Math.min(...left)<left.at(-1),'Opening surface moved across rendered frames');
    }
  }
});

test(
  'local V2 buttons, annotation, recovery, retry and both duplication entry points',
  { skip: process.platform !== 'darwin' || process.env.DIALOGUE_TEST_MAC_LAUNCHD !== '1', timeout: 180000 },
  async (t) => {
    const s = await designServer(t),
      runtime = new Workers({
        dataRoot: path.join(s.root, 'test-browser'),
        appRoot: path.resolve(__dirname, '..'),
        config: workerConfig({ ...s.owner.env, DIALOGUE_WORKER_MODE: 'direct' })
      });
    const c = await previewBrowser(runtime, await runtime.directory('browser'));
    s.after(async () => {
      await c.close();
      await runtime.shutdown();
    });
    const evaluate = (code) => c.evaluate(code);
    const visible = (selector) =>
      evaluate('!!document.querySelector(' + JSON.stringify(selector) + ')?.getClientRects().length');
    const wait = async (fn, label) => {
      try {
        await until(fn, 15000);
      } catch (error) {
        throw Error(
          label +
            ': ' +
            (await evaluate('document.body.innerText.slice(-1000)')) +
            ' ' +
            JSON.stringify(c.events.slice(-5))
        );
      }
    };
    const click = async (selector) => {
      await wait(() => visible(selector), selector);
      await evaluate('document.querySelector(' + JSON.stringify(selector) + ').click()');
    };
    const set = async (selector, value) =>
      evaluate(
        '(()=>{const n=document.querySelector(' +
          JSON.stringify(selector) +
          ');n.value=' +
          JSON.stringify(value) +
          ';n.dispatchEvent(new Event("input",{bubbles:true}));})()'
      );
    const menuItem = async (label) => {
      await evaluate(
        '[...document.querySelectorAll(".design-menu button")].find(b=>b.textContent===' +
          JSON.stringify(label) +
          ').click()'
      );
    };
    const logIn = (account) =>
      c.call('Network.setCookie', {
        name: 'dialogue-session',
        value: account.headers.Cookie.slice('dialogue-session='.length),
        url: s.origin,
        httpOnly: true,
        sameSite: 'Lax'
      });
    async function interactWithDock() {
      // The app cannot inspect its cross-origin frame. Drive a browser pointer
      // and read Chromium's captured DOM independently of the application.
      const snapshot = async () =>
        (await c.call('Page.captureSnapshot')).data.replace(/=\r?\n/g, '').replace(/=3D/g, '=');
      await wait(
        async () => (await snapshot()).includes('>Choose an app from the dock.</p>'),
        'interactive dock loaded'
      );
      const point = await evaluate(
        '(()=>{const r=document.querySelector("[data-prototype-frame]").getBoundingClientRect();return {x:r.x+r.width*.20,y:r.y+r.height*.78};})()'
      );
      for (const type of ['mousePressed', 'mouseReleased'])
        await c.call('Input.dispatchMouseEvent', { type, ...point, button: 'left', clickCount: 1 });
      await wait(
        async () => (await snapshot()).includes('>Notes selected</p>'),
        'click reached the embedded Notes button'
      );
    }
    const shot = async (name) => {
      const out = process.env.DIALOGUE_DESIGN_EVIDENCE;
      if (out && path.resolve(out).startsWith('/private/tmp/')) {
        await fs.mkdir(out, { recursive: true });
        await c.screenshot(path.join(out, name + '.png'));
      }
    };
    await logIn(s.owner);
    await c.navigate(s.origin + '/projects.html');
    await wait(() => visible('.design-empty img'), 'empty projects');
    await shot('projects-empty');
    await click('#create');
    await set('[name=name]', 'Dock study');
    await set('[name=prompt]', 'Create a prototype');
    await shot('create-project');
    await click('form .design-primary');
    await wait(() => evaluate('!!window.DialogueWorkspace?.ready'), 'first verified prototype');
    const id = await evaluate('new URL(location.href).searchParams.get("id")'),
      base = '/api/design/projects/' + id;
    const get = async () => (await s.call(base)).project;
    const first = (await get()).latest;
    assert.ok(first);
    const canvasSize = () => evaluate("(()=>{const s=document.querySelector('.review-scroll');return [s.offsetWidth,s.offsetHeight]})()");
    const frameSize = () => evaluate("(()=>{const f=document.querySelector('[data-review-frame]');return [f.offsetWidth,f.offsetHeight]})()");
    const sizeAtSubmit = await canvasSize();
    assert.deepEqual(await frameSize(), sizeAtSubmit);
    const image = await fetch(s.origin + base + '/thumbnail/' + first, {headers:s.owner.headers});
    const png = Buffer.from(await image.arrayBuffer());
    assert.deepEqual([png.readUInt32BE(16),png.readUInt32BE(20)], sizeAtSubmit);
    for (const z of [.5, 1.5, 1]) {
      await evaluate("(()=>{const s=document.querySelector('[aria-label=\"Preview zoom\"]');s.value='"+z+"';s.dispatchEvent(new Event('change'))})()");
      assert.deepEqual(await frameSize(), sizeAtSubmit);
      const displayed = await evaluate("document.querySelector('[data-review-frame]').getBoundingClientRect().width");
      assert.ok(Math.abs(displayed - sizeAtSubmit[0]*z) < 1);
    }
    await click('[data-mode-button=test]');
    assert.equal(await visible('.review-tools'), false);
    await click('[data-mode-button=comment]');
    await wait(() => visible('[data-tool=area]'), 'Build tools');
    await click('[data-tool=selection]');
    const canvasPoint = (x, y) => evaluate(`(()=>{const f=document.querySelector('[data-review-frame]'),r=f.getBoundingClientRect();return {x:r.x+${x},y:r.y+${y}}})()`);
    const selectAt = async (x, y) => {
      const point = await canvasPoint(x,y);
      await c.call('Input.dispatchMouseEvent',{type:'mouseMoved', ...point});
      await c.call('Input.dispatchMouseEvent',{type:'mousePressed', ...point, button:'left', buttons:1,clickCount:1});
      await c.call('Input.dispatchMouseEvent',{type:'mouseReleased', ...point, button:'left', buttons:0,clickCount:1});
    };
    await selectAt(60, 80);
    await wait(() => visible('[data-annotation-form]'), 'heading selection');
    await click('[data-close-comment]');
    const noTarget = await evaluate(`(()=>{
      window.blankSelection = false;
      addEventListener('message', ({data}) => {
        if (data?.scope === 'dialogue-review' && data.type === 'selection' && data.action === 'select' && data.selection === null)
          window.blankSelection = true;
      });
      return true;
    })()`);
    assert.equal(noTarget, true);
    await selectAt(4, 180);
    await wait(() => evaluate('window.blankSelection'), 'blank viewport reports no selection');
    assert.equal(await visible('[data-annotation-form]'), false);
    assert.equal(await visible('[data-selection-rect]'), false);
    await click('[data-tool=arrow]');
    await evaluate("(()=>{const z=document.querySelector('[aria-label=\"Preview zoom\"]');z.value='0.75';z.dispatchEvent(new Event('change'))})()");
    // The fixture's heading occupies y=60–100 CSS px. Resolve the pointer
    // in the canvas, then assert it came back as a CSS-pixel annotation.
    const arrowPoint=await evaluate(`(()=>{const f=document.querySelector('[data-review-frame]'),r=f.getBoundingClientRect();const scale=r.width/f.offsetWidth;return {x:r.x+60*scale,y:r.y+80*scale}})()`);
    await c.call('Input.dispatchMouseEvent',{type:'mousePressed',x:arrowPoint.x+70,y:arrowPoint.y+35,button:'left',buttons:1,clickCount:1});
    await c.call('Input.dispatchMouseEvent',{type:'mouseReleased',...arrowPoint,button:'left',buttons:0,clickCount:1});
    await wait(() => visible('[data-annotation-form]'), 'attached Arrow comment');
    await evaluate(`(()=>{const send=window.fetch;window.fetch=(url,options)=>{if(String(url).endsWith('/requests') && options?.method==='POST'){window.arrowCheck=JSON.parse(options.body).anchor;return Promise.resolve(new Response('{}',{status:400}));}return send(url,options)};window.restoreArrowFetch=()=>window.fetch=send;})()`);
    await set('#annotation-comment', 'Change this to have the title Mariusz');
    await click('[data-annotation-form] .composer-send');
    await wait(() => evaluate('!!window.arrowCheck'), 'captured Arrow payload');
    const arrow = await evaluate('window.arrowCheck');
    assert.equal(arrow.type,'arrow');
    assert.equal(arrow.target?.tag,'h1',JSON.stringify(arrow));
    assert.equal(arrow.target?.text, 'First study');
    assert.ok(Math.abs(arrow.end.x-60)<1 && Math.abs(arrow.end.y-80)<1,JSON.stringify(arrow.end));
    assert.notDeepEqual(arrow.start,arrow.end,'pointer release sets the tip even without a final move');
    await evaluate('window.restoreArrowFetch()');
    await evaluate("(()=>{const z=document.querySelector('[aria-label=\"Preview zoom\"]');z.value='1';z.dispatchEvent(new Event('change'))})()");

    await click('[data-tool=area]');
    const rect = await evaluate(
      '(()=>{const r=document.querySelector("[data-prototype-frame]").getBoundingClientRect();return {x:r.x+40,y:r.y+70};})()'
    );
    for (const [type, dx, dy] of [
      ['mousePressed', 0, 0],
      ['mouseMoved', 50, 40],
      ['mouseReleased', 50, 40]
    ])
      await c.call('Input.dispatchMouseEvent', {
        type,
        x: rect.x + dx,
        y: rect.y + dy,
        button: 'left',
        buttons: type === 'mouseReleased' ? 0 : 1,
        clickCount: 1
      });
    await wait(() => visible('[data-annotation-form]'), 'attached Area comment');
    assert.ok(await evaluate("document.querySelector('[data-annotation-form] .composer-send').disabled"));
    await set('#annotation-comment', 'Use blue');
    const sendPoint=await evaluate("(()=>{const button=document.querySelector('[data-annotation-form] .composer-send');const r=button.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()");
    await c.call('Input.dispatchMouseEvent',{type:'mouseMoved',...sendPoint});
    await wait(() => evaluate("getComputedStyle(document.querySelector('[data-annotation-form] .composer-send')).backgroundColor==='rgb(217, 217, 217)'"),'send hover');
    await evaluate("document.querySelector('[data-annotation-form] .composer-send').focus()");
    assert.ok(await evaluate("document.activeElement.matches('[data-annotation-form] .composer-send')"));
    await evaluate("document.querySelector('#annotation-comment').focus()");
    for (const type of ['keyDown','keyUp'])
      await c.call('Input.dispatchKeyEvent',{type,key:'Enter',code:'Enter',windowsVirtualKeyCode:13});
    await wait(async () => (await get()).latest !== first, 'saved visual edit');
    await wait(() => evaluate('document.body.innerText.includes("Use blue")'), 'visual comment in chat');
    await wait(
      () =>
        evaluate(
          '!document.querySelector(".conversation-message.is-working") && document.querySelector("[data-stop-request]").hidden'
        ),
      'completed blue edit'
    );
    const edited = (await s.call(base + '/preview')).url;
    await wait(
      () => evaluate('window.DialogueWorkspace.previewUrl===' + JSON.stringify(edited)),
      'canvas switched to verified blue revision'
    );
    await shot('build');
    await click('[data-mode-button=test]');
    await interactWithDock();
    await shot('interact');
    await c.navigate(edited);
    await wait(
      () => evaluate('document.querySelector("h1")?.textContent==="Blue study"'),
      'visible updated browser output'
    );
    await click('section button');
    assert.equal(await evaluate('document.querySelector("#selection").textContent'), 'Notes selected');
    await c.navigate(s.origin + '/workspace.html?id=' + id);
    await wait(() => evaluate('!!window.DialogueWorkspace?.ready'), 'return to editing');
    await click('[data-mode-button=comment]');
    await click('[data-add-attachment]');
    await click('[data-add-figma]');
    await set('#figma-link', 'https://www.figma.com/design/Example123/Test?node-id=1-2');
    await click('[data-confirm-figma]');
    assert.ok(await visible('[data-comment-figma-chip]'));
    await click('[data-comment-figma-remove]');
    async function pasteDesign(text) {
      await evaluate('(()=>{const d=new DataTransfer();d.setData("text/plain",'+JSON.stringify(text)+');document.querySelector("#review-comment").dispatchEvent(new ClipboardEvent("paste",{bubbles:true,cancelable:true,clipboardData:d}));})()');
    }
    await pasteDesign('https://www.figma.com/design/Test123/Modal?node-id=invalid');
    assert.equal(await visible('[data-comment-figma-chip]'),false);
    assert.match(await evaluate('document.querySelector(".review-toast").textContent'),/Figma/);
    await pasteDesign('Use https://www.figma.com/proto/Test123/Modal?node-id=1-2 here');
    assert.ok(await visible('[data-comment-figma-chip]'));
    assert.equal(await evaluate('document.querySelector("#review-comment").value'),'Use  here');
    await click('[data-comment-figma-remove]');
    await set('#review-comment','');
    const file = path.join(s.root, 'reference.png');
    await c.screenshot(file);
    const doc = await c.call('DOM.getDocument');
    const input = await c.call('DOM.querySelector', {
      nodeId: doc.root.nodeId,
      selector: '[data-file-input]'
    });
    await c.call('DOM.setFileInputFiles', { nodeId: input.nodeId, files: [file] });
    await wait(
      () => evaluate('document.querySelector("[data-composer-files]").textContent.includes("reference.png")'),
      'staged attachment'
    );
    await wait(() => evaluate(`(() => {
      const preview = document.querySelector('.composer-file-preview');
      return preview?.naturalWidth > 0 && getComputedStyle(preview).objectFit === 'contain'
        && !!document.querySelector('[aria-label="Remove reference.png"]');
    })()`), 'decoded staged image');
    await set('#review-comment', 'Wait for cancellation');
    await click('[data-comment-form] button[type=submit]');
    await wait(() => visible('[data-stop-request]'), 'ongoing activity');
    await wait(
      () =>
        fs.stat(path.join(s.data, 'workspaces', id, 'main', 'retry-marker')).then(
          () => true,
          () => false
        ),
      'running worker'
    );
    await evaluate("window.currentWorkingAvatar = document.querySelector('.is-working .message-dialogue-avatar'); true");
    for (const phase of ['Reading project files','Editing project files'])
      await wait(() => evaluate('document.querySelector(".conversation-messages").innerText.includes('+JSON.stringify(phase)+')'),phase);
    assert.equal(await evaluate("!!window.currentWorkingAvatar && window.currentWorkingAvatar === document.querySelector('.is-working .message-dialogue-avatar')"), true);
    assert.deepEqual(await evaluate(`['.is-user', '.is-working'].map(s =>
      getComputedStyle(document.querySelector('.conversation-message'+s)).backgroundColor)`),
      ['rgb(250, 250, 250)', 'rgb(238, 248, 252)']);
    await click('[data-stop-request]');
    await wait(() => visible('.design-retry'), 'cancelled request');
    const stopped = await evaluate(`(() => {
      const retry = document.querySelector('button.design-retry');
      const body = retry.closest('article').querySelector('.message-body');
      return { text: body.textContent.trim(), error: body.classList.contains('activity-error'),
        align: getComputedStyle(retry.parentElement).justifyContent, background: getComputedStyle(retry).backgroundColor };
    })()`);
    assert.deepEqual(stopped, {text:'Stopped by the project owner', error:false, align:'flex-end', background:'rgba(0, 0, 0, 0)'});
    await click('button.design-retry');
    await wait(async () => {
      const records = (await s.call(base + '/conversation')).requests;
      return records.at(-1).status === 'completed' && records.length === 4;
    }, 'retry acknowledged with image');
    const records = (await s.call(base + '/conversation')).requests;
    assert.equal(records.at(-1).attachments[0].name, 'reference.png');
    assert.equal(records[1].anchor.type, 'area');
    await click('.design-history-button');
    await shot('history');
    assert.equal(await visible('.conversation-messages'), false);
    assert.equal(await visible('dialog[open]'), false);
    assert.equal(await visible('.design-history [data-action="view"]'), true);
    await click('.design-history-back');
    await wait(() => visible('.conversation-messages'), 'return from History');
    await click('.review-header .design-primary');
    await menuItem('Duplicate');
    await wait(() => visible('.design-editor-notice button'), 'editor duplicate trust');
    await c.navigate(s.origin + '/projects.html');
    await wait(() => visible('.design-tile'), 'projects gallery');
    await shot('projects');
    await logIn(s.viewer);
    await c.navigate(s.origin + '/workspace.html?id=' + id);
    await wait(() => evaluate('!!window.DialogueWorkspace?.ready'), 'teammate preview');
    assert.equal(await visible('[data-comment-form]'), false);
    assert.equal(await visible('.review-mode-switch'), false);
    assert.equal(await visible('.review-tools'), false);
    await interactWithDock();
    await shot('viewer');
    await c.navigate(s.origin + '/projects.html');
    await wait(() => visible('.design-more'), 'teammate projects');
    // The painted tile grows while its grid track keeps the same dimensions.
    const tile = "document.querySelector('.design-tile')";
    const point = await evaluate(`(() => {const r=${tile}.getBoundingClientRect();return {x:r.x+24,y:r.y+24}})()`);
    await c.call('Input.dispatchMouseEvent', {type:'mouseMoved', ...point});
    const trackWidth = await evaluate(`${tile}.offsetWidth`);
    await c.call('Emulation.setEmulatedMedia', {features:[{name:'prefers-reduced-motion',value:'no-preference'}]});
    await wait(() => evaluate(`new DOMMatrixReadOnly(getComputedStyle(${tile}).transform).a > 1.02`), 'project tile hover');
    assert.equal(await evaluate(`getComputedStyle(${tile}).boxShadow !== 'none' && ${tile}.offsetWidth===${trackWidth}`),true);
    await c.call('Emulation.setEmulatedMedia', {features:[{name:'prefers-reduced-motion',value:'reduce'}]});
    await wait(() => evaluate(`getComputedStyle(${tile}).transform === 'none' && getComputedStyle(${tile}).boxShadow !== 'none'`),'reduced motion tile');
    await c.call('Emulation.setEmulatedMedia', {features:[]});
    await click('[aria-label="Actions for Dock study"]');
    await menuItem('Duplicate');
    await wait(() => visible('.design-editor-notice button'), 'tile duplicate trust');
    await c.navigate(s.origin + '/settings.html');
    await wait(() => visible('.design-settings .design-nav'), 'V2 Settings');
    await shot('settings');
    assert.equal(await visible('#account-email'), false);
    await c.call('Emulation.setDeviceMetricsOverride',{width:900,height:560,deviceScaleFactor:1,mobile:false});
    await c.call('Input.dispatchMouseEvent',{type:'mouseWheel',x:500,y:300,deltaX:0,deltaY:4000});
    await wait(() => evaluate("(()=>{const r=document.querySelector('[name=gridOpacity]').getBoundingClientRect();return r.top>=0 && r.bottom<=innerHeight})()"), 'wheel reaches Grid opacity at laptop size');
  }
);
