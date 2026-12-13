// Runs INSIDE the existing opaque sandbox. Reports metadata only; never edits files,
// starts an LLM, reads form values, or gains access to the parent application DOM.
(() => {
  'use strict';
  const rect = el => {
    const r = el.getBoundingClientRect();
    return { x: r.x, y: r.y, width: r.width, height: r.height };
  };
  const cornerRadius = el => {
    const style = getComputedStyle(el);
    const px = value => {
      const parts = String(value || '').trim().split(/\s+/);
      if (!parts.length || parts.some(part => !/^-?\d+(?:\.\d+)?px$/.test(part))) return 0;
      return Math.max(0, Math.min(...parts.map(part => Number.parseFloat(part))));
    };
    return {
      topLeft: px(style.borderTopLeftRadius),
      topRight: px(style.borderTopRightRadius),
      bottomRight: px(style.borderBottomRightRadius),
      bottomLeft: px(style.borderBottomLeftRadius)
    };
  };
  const usable = el => el instanceof Element && !['SCRIPT', 'STYLE', 'LINK', 'META'].includes(el.tagName)
    && el.getBoundingClientRect().width > 0 && el.getBoundingClientRect().height > 0;
  function root(usableElement = usable) {
    // Explicit annotation wins. Known prototype/device roots come before generic
    // app/page wrappers so a full-viewport stage/backdrop is not mistaken for the
    // reviewable prototype UI. Landline uses .stage > .landline, with the stage
    // intentionally carrying the dark presentation background.
    // Otherwise use a visible app root, then the sole meaningful body child.
    // Multiple-root documents use their viewport origin.
    for (const selector of ['[data-dialogue-root]', '.landline-device', '.landline', '#app', '#root', '.app', 'main']) {
      const named = document.querySelector(selector); if (usableElement(named)) return named;
    }
    const children = [...(document.body?.children || [])].filter(usableElement);
    return children.length === 1 ? children[0] : null;
  }
  function isolatedComponent(el, usableElement = usable) {
    if (!el) return false;
    if (el.matches('[data-dialogue-root], .landline-device, .landline')) return true;
    if (document.documentElement.scrollHeight > innerHeight + 1 || document.documentElement.scrollWidth > innerWidth + 1) return false;
    // A page landmark can have siblings such as a header or footer. Never clip those away.
    for (let node = el; node && node !== document.body; node = node.parentElement) {
      if ([...node.parentElement.children].some(sibling => sibling !== node && usableElement(sibling))) return false;
    }
    return true;
  }
  // Capture a centred prototype (including a small shadow gutter) while
  // leaving a full page at its normal viewport. Return only inert metadata.
  function thumbnail(findRoot, isIsolated, isUsable) {
    const background = [document.body, document.documentElement].map(el => getComputedStyle(el).backgroundColor)
      .find(color => /^rgb\(\d{1,3}, \d{1,3}, \d{1,3}\)$/.test(color));
    const rgb = background?.match(/\d+/g);
    const cover = rgb ? '#' + rgb.map(n => Number(n).toString(16).padStart(2, '0')).join('') : null;
    const el = findRoot(isUsable);
    const r = el?.getBoundingClientRect();
    if (!r || !isIsolated(el, isUsable) ||
        r.width >= innerWidth - 2 && r.height >= innerHeight - 2) return { cover };
    if (r.top < -1 || r.left < -1 || r.bottom > innerHeight + 1 || r.right > innerWidth + 1)
      return { cover };
    const gap = getComputedStyle(el).boxShadow === 'none' ? 0 : 12;
    const x = Math.max(0, Math.floor(r.left - gap)), y = Math.max(0, Math.floor(r.top - gap));
    const width = Math.min(innerWidth, Math.ceil(r.right + gap)) - x;
    const height = Math.min(innerHeight, Math.ceil(r.bottom + gap)) - y;
    return { cover, clip: { x: x + scrollX, y: y + scrollY, width, height, scale: 1 } };
  }
  if (typeof module === 'object' && module.exports) {
    module.exports = { thumbnail, root, isolatedComponent, usable };
    return;
  }
  const script = document.currentScript;
  const channel = script?.dataset.reviewChannel;
  if (!/^[a-f0-9]{32}$/.test(channel || '') || window.parent === window) return;
  const parentOrigin = new URL(script.src).origin;
  const send = (type, detail = {}) => window.parent.postMessage({ scope: 'dialogue-review', channel, type, ...detail }, parentOrigin);
  function layout() {
    const el = root();
    send('layout', {
      isolatedComponent: isolatedComponent(el),
      hasShadow: !!el && getComputedStyle(el).boxShadow !== 'none',
      origin: el ? rect(el) : { x: 0, y: 0, width: innerWidth, height: innerHeight },
      radius: el ? cornerRadius(el) : { topLeft: 0, topRight: 0, bottomRight: 0, bottomLeft: 0 },
      viewport: { width: innerWidth, height: innerHeight },
      scroll: { x: scrollX, y: scrollY }
    });
  }
  function selectorFor(el) {
    const parts = [];
    for (let n = el; n && n !== document.documentElement && parts.length < 10; n = n.parentElement) {
      if (n.id) { parts.unshift('#' + CSS.escape(n.id)); break; }
      let part = n.localName;
      if (n.parentElement) {
        const siblings = [...n.parentElement.children].filter(s => s.localName === n.localName);
        if (siblings.length > 1) part += `:nth-of-type(${siblings.indexOf(n) + 1})`;
      }
      parts.unshift(part);
    }
    return (parts.join(' > ') || el.localName).slice(0, 1000);
  }
  function hasPaint(style) {
    return (style.backgroundColor !== 'transparent' &&
      !/^rgba\([^)]*,\s*0(?:\.0+)?\)$/.test(style.backgroundColor)) ||
      style.backgroundImage !== 'none' || style.boxShadow !== 'none' ||
      ['Top', 'Right', 'Bottom', 'Left'].some(side =>
        parseFloat(style['border' + side + 'Width']) > 0 &&
        !['none','hidden'].includes(style['border' + side + 'Style']));
  }
  function selectionTarget(hit) {
    const surface = root();
    for (let el = hit; usable(el); el = el.parentElement) {
      if (el.matches('button,a[href],input,select,textarea,label,summary,img,svg,video,canvas,[role=button],[role=link]'))
        return el;
      const style = getComputedStyle(el);
      if (hasPaint(style)) return el;
      if (el === document.body || el === document.documentElement) continue;
      const r = el.getBoundingClientRect();
      const wrapsSurface = surface && el.contains(surface);
      const pageSized = r.left <= 1 && r.right >= innerWidth - 1 &&
        r.top <= 1 && r.bottom >= innerHeight - 1;
      const structure = el.matches('main, section, article, header, footer, nav, aside, div, [role=main]');
      const ownText = [...el.childNodes].some(node => node.nodeType === Node.TEXT_NODE && node.textContent.trim());
      if (!wrapsSurface && !pageSized && (!structure || ownText)) return el;
    }
    return null;
  }
  addEventListener('message', event => {
    const m = event.data;
    if (event.source !== parent || event.origin !== parentOrigin || m?.scope !== 'dialogue-review' || m.channel !== channel) return;
    if (m.type === 'measure') { layout(); return; }
    if (m.type !== 'probe' || !Number.isFinite(m.x) || !Number.isFinite(m.y) || !['hover', 'select', 'arrow'].includes(m.action)) return;
    if (m.x < 0 || m.y < 0 || m.x >= innerWidth || m.y >= innerHeight) return;
    const hit = document.elementFromPoint(m.x, m.y);
    const semantic = m.action === 'arrow' && hit?.closest('h1,h2,h3,h4,h5,h6,button,a,label,input,textarea,[role=button],[role=heading]');
    const el = m.action === 'arrow' ? semantic || hit : selectionTarget(hit);
    if (!usable(el)) {
      send('selection', { action: m.action, requestId: m.requestId, selection: null });
      return;
    }
    // No input values, HTML source, cookies, or storage are included in a selection.
    send('selection', { action: m.action, requestId: m.requestId, selection: {
      rect: rect(el), selector: selectorFor(el), tag: el.localName,
      text: ['INPUT', 'TEXTAREA'].includes(el.tagName) ? '' : (el.textContent || '').trim().slice(0, 240),
      scroll: { x: scrollX, y: scrollY }
    }});
  });
  let pending = false;
  const schedule = () => { if (!pending) { pending = true; requestAnimationFrame(() => { pending = false; layout(); }); } };
  addEventListener('load', layout);
  addEventListener('resize', schedule);
  addEventListener('scroll', schedule, true);
  addEventListener('keydown', event => {
    if (event.key.toLowerCase() !== 'r' || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
    if (event.target.closest?.('input, textarea, select, [contenteditable]')) return;
    event.preventDefault(); send('restart-shortcut');
  }, true);
  document.addEventListener('DOMContentLoaded', () => {
    layout(); const el = root(); if (el) new ResizeObserver(schedule).observe(el);
  });
})();
