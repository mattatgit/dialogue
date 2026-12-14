// Register the shared canvas and conversation listeners before announcing the workspace.
import { loadDesignPrompt, setDesignViewport, availableCanvasViewport } from './prototype-review.mjs';
import { navigationItems } from './design-navigation.mjs';
import { $, node, api, menu, duplicate, confirmAction, message } from './design-shell.mjs';
if (document.readyState === 'loading')
  await new Promise((resolve) => document.addEventListener('DOMContentLoaded', resolve, { once: true }));
const params = new URLSearchParams(location.search),
  id = params.get('id'),
  base = '/api/design/projects/' + encodeURIComponent(id);
const rail = $('.conversation-sidebar'),
  canvas = $('.review-canvas'),
  frame = $('[data-review-frame]'),
  host = $('[data-prototype-frame-shell]'),
  state = $('[data-load-state]'),
  empty = $('[data-prototype-empty]');
let project,
  inspecting = null,
  shown = '',
  channel = '',
  timer,
  checking = false,
  previewSequence = 0,
  inHistory = false,
  renewAt = 0;
const fire = (name, detail) => dispatchEvent(new CustomEvent('dialogue:' + name, { detail }));
const sidebar = node('nav', { className: 'design-nav compact', ariaLabel: 'Navigation' });
document.body.append(sidebar);
sidebar.innerHTML = navigationItems('projects', true);
const title = node('strong'),
  history = node('button', {
    type: 'button',
    title: 'History',
    ariaLabel: 'Project history',
    className: 'design-history-button'
  });
for (let i = 0; i < 3; i++)
  history.append(node('img', { src: '/assets/design-v2/history-row.svg', alt: '' }));
const back = node('button', {type:'button', className:'design-history-back', textContent:'Back to conversation', hidden:true});
const historyTitle = node('strong', {textContent:'History', hidden:true});
const historyPane = node('section', {className:'design-history', ariaLabel:'Project checkpoints', hidden:true});
rail.prepend(node('header', { className: 'design-chat-head' }, title, historyTitle, history, back),historyPane);
const info = node('div', { className: 'design-editor-notice', role: 'status' });
rail.insertBefore(info, rail.querySelector('.conversation-messages'));
for (const icon of document.querySelectorAll('.composer-enter-icon')) {
  icon.replaceChildren(
    node('img', {className:'enter-icon-default', src:'/assets/design-v2/send.svg', alt:''}),
    node('img', {className:'enter-icon-active', src:'/assets/design-v2/send-enabled.svg', alt:''})
  );
}
const switcher = $('.review-mode-switch');
switcher.hidden = true;
switcher.querySelector('[data-mode-button=comment]').lastChild.textContent = 'Build';
const zoom = node('select', { ariaLabel: 'Preview zoom' });
for (const z of [50, 75, 100, 125, 150]) zoom.add(new Option(z + '%', String(z / 100), z === 100, z === 100));
zoom.onchange = () => {
  document.body.dataset.zoom = zoom.value;
  fire('zoom');
};
canvas.prepend(
  node(
    'div',
    { className: 'design-canvas-head' },
    switcher,
    node('div', { className: 'design-canvas-controls' }, $('[data-reload]'), $('[data-grid-toggle]'), zoom)
  )
);
const shareLabel = node('span', {textContent:'Share'});
const shareChevron = node('img', {src:'/assets/design-v2/share-chevron.svg', alt:''});
const share = node('button', {
  type: 'button',
  className: 'design-primary',
  ariaLabel: 'Project actions',
  disabled: true,
},shareLabel,shareChevron);
share.setAttribute('aria-haspopup', 'menu');
$('.review-header').append(share);
function initMode() {
  const editable = project.owner && project.trusted && !inHistory && !inspecting;
  $('[data-comment-form]').hidden = !editable;
  switcher.hidden = !project.owner || !project.trusted || inHistory || !!inspecting;
  history.hidden = !project.owner || inHistory;
  shareLabel.textContent = project.owner ? 'Share' : 'Duplicate';
  shareChevron.hidden = !project.owner;
  share.disabled = !project.owner && !project.canDuplicate;
  share.onclick = () =>
    project.owner
      ? menu(share, [
          ['Share · unavailable', null],
          ['Export · unavailable', null],
          ['Duplicate', project.canDuplicate ? () => duplicate(project) : null]
        ])
      : duplicate(project).catch((e) => message(e.message));
  fire('workspace', {
    id: id + '/main',
    kind: 'branch',
    terminal: editable,
    ref: 'main',
    project: { name: project.name }
  });
}
function reload() {
  if (!shown) return;
  channel = Array.from(crypto.getRandomValues(new Uint8Array(16)), (v) =>
    v.toString(16).padStart(2, '0')
  ).join('');
  const url = new URL(shown);
  url.searchParams.set('reviewChannel', channel);
  url.searchParams.set('reviewOrigin', location.origin);
  fire('channel', channel);
  frame.src = url.href;
}
window.DialogueWorkspace = {
  reload,
  get channel() {
    return channel;
  },
  get ready() {
    return !!shown;
  },
  get previewUrl() {
    return shown;
  }
};
function showPrototypeEmpty(visible) {
  empty.hidden = !visible;
  document.body.toggleAttribute('data-empty-prototype', visible);
}
async function preview(force = false) {
  const sequence = ++previewSequence;
  const result = await api(base + '/preview' + (inspecting ? '/' + inspecting : ''));
  if (sequence !== previewSequence) return;
  const showEmpty = project.owner && project.trusted && !inspecting && !project.latest &&
    !project.history?.length && !result.url && !result.hold;
  showPrototypeEmpty(showEmpty);
  if (result.hold && shown && frame.dataset.revision === result.hold) {
    renewAt = Date.now() + 1500;
    return;
  }
  if (result.url) {
    setDesignViewport(result.fixedViewport, project.type === 'Website');
    frame.dataset.revision = result.revision;
    frame.dataset.managed = String(!!result.managed);
    if (!host.hasAttribute('data-awaiting-layout')) state.hidden = true;
    host.hidden = false;
    if (shown !== result.url || force) {
      shown = result.url;
      reload();
    }
    renewAt = result.managed ? Date.now() + 15000 : 0;
  } else {
    shown = '';
    renewAt = 0;
    host.hidden = true;
    frame.removeAttribute('src');
    state.textContent = showEmpty ? '' : result.message;
    state.hidden = showEmpty;
  }
}
function notices() {
  info.replaceChildren();
  if (project.owner && !project.trusted) {
    info.append(
      'This copy needs your trust to run on this Mac. ',
      node('button', {
        textContent: 'Review trust',
        onclick: async () => {
          if (
            await confirmAction(
              'Trust this project on this Mac?',
              'Its installs, model edits and preview commands can run with your Mac account’s file permissions.',
              'Trust project'
            )
          ) {
            await api(base + '/admit', {});
            await refresh(true);
          }
        }
      })
    );
    return;
  }
  const last = project.history?.at(-1);
  if (last && ['failed', 'interrupted'].includes(last.state))
    info.textContent =
      'Draft saved. ' + (project.latest ? 'Showing the last working preview. ' : '') + (last.error || '');
  else if (last?.state === 'checking') info.textContent = 'Draft saved. Checking the preview…';
}
let historyKey = '', previousMode = 'comment';
function toggleHistory(open) {
  if (open) previousMode = document.body.dataset.mode;
  inHistory = open;
  rail.dataset.pane = open ? 'history' : 'conversation';
  title.hidden = open;
  historyTitle.hidden = !open;
  back.hidden = !open;
  historyPane.hidden = !open;
  if (!open) inspecting = null;
  initMode();
  renderCheckpoints();
  if (open) back.focus();
  else {
    if (previousMode === 'test') $('[data-mode-button=test]').click();
    history.focus();
  }
}
async function returnToConversation() {
  const previous = inspecting;
  inspecting = null;
  try {
    await preview();
  } catch (error) {
    inspecting = previous;
    renderCheckpoints();
    throw error;
  }
  if (inspecting === null) {
    toggleHistory(false);
    notices();
  }
}
back.onclick = () => returnToConversation().catch(e => message(e.message));
history.onclick = () => toggleHistory(true);
function renderCheckpoints() {
  if (!inHistory) return;
  const rows = [...project.history].reverse();
  const key = JSON.stringify([inspecting, project.latest, rows.map(r => [r.id,r.state,r.browserOutput,r.label])]);
  if (key === historyKey) return;
  historyKey = key;
  const focused = document.activeElement?.closest('[data-checkpoint]')?.dataset.checkpoint;
  const action = document.activeElement?.dataset.action;
  const list = document.createDocumentFragment();
  if (rows.length) list.append(node('small',{textContent:'Newest first'}));
  for (const r of rows) {
    const current = project.latest === r.id;
    const viewing = inspecting === r.id;
    const inspect = node('button', {type:'button', textContent:viewing ? 'Viewing' : 'View', disabled:!r.browserOutput || viewing,
      onclick:async () => {
        inspecting = r.id;
        renderCheckpoints();
        try { await preview(); }
        catch (e) { message(e.message); }
      }
    });
    inspect.dataset.action = 'view';
    const restore = node('button', {type:'button', textContent:'Restore', onclick:async () => {
      if (!await confirmAction('Restore this checkpoint?', 'Your later checkpoints will stay in History.', 'Restore')) return;
      restore.disabled = true;
      try {
        await api(base + '/restore/' + r.id, {canvasViewport: availableCanvasViewport()});
        await returnToConversation();
        await refresh(true);
      } catch (e) {message(e.message); restore.disabled = false;}
    }});
    restore.dataset.action = 'restore';
    const row = node('section', {tabIndex:-1}, node('strong',{textContent:r.label}),
      node('small',{textContent:[new Date(r.at).toLocaleString(),r.state,current && 'Current preview',viewing && 'Viewing'].filter(Boolean).join(' · ')}),
      node('div',{className:'design-checkpoint-actions'},inspect,restore));
    row.dataset.checkpoint = r.id;
    if (viewing) row.setAttribute('aria-current','true');
    list.append(row);
  }
  if (!rows.length) list.append('Checkpoints appear here after your first change.');
  historyPane.replaceChildren(list);
  if (focused) {
    const row = [...historyPane.querySelectorAll('[data-checkpoint]')].find(el => el.dataset.checkpoint === focused);
    (row?.querySelector('[data-action="'+action+'"]:not(:disabled)') || row)?.focus({preventScroll:true});
  }
}
async function refresh(force = false) {
  if (checking) return;
  checking = true;
  try {
    const previous = project;
    project = (await api(base)).project;
    title.textContent = project.name;
    document.title = project.name + ' · Dialogue';
    if (!previous || previous.trusted !== project.trusted || force) initMode();
    const initialStateChanged = !project.latest &&
      previous?.history?.at(-1)?.state !== project.history?.at(-1)?.state;
    if (!previous || previous.latest !== project.latest || previous.trusted !== project.trusted ||
        initialStateChanged || force || (renewAt && Date.now() >= renewAt))
      await preview();
    notices();
    renderCheckpoints();
    fire('design-refresh');
  } finally {
    checking = false;
  }
}
try {
  await refresh(true);
  if (params.has('start') && project.prompt && project.owner) {
    window.history.replaceState({}, '', location.pathname + '?id=' + encodeURIComponent(id));
    const ready = loadDesignPrompt(project.prompt);
    const data = await api(base + '/conversation');
    if (ready && !data.requests.length) {
      // Projects opens by animating the canvas width. Capture its settled size for the first request.
      await Promise.allSettled(canvas.getAnimations().filter(a => a.animationName === 'open-project').map(a => a.finished));
      $('[data-comment-form]').requestSubmit();
    }
  }
  // A settled request can expose a new verified revision. Refresh the open
  // editor immediately, including when WebKit throttles its visibility poll.
  addEventListener('dialogue:request-completed', () => refresh().catch(e => message(e.message)));
  timer = setInterval(() => {
    if (!document.hidden) refresh().catch((e) => message(e.message));
  }, 2500);
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) refresh().catch((e) => message(e.message));
  });
  window.addEventListener('pagehide', () => clearInterval(timer), { once: true });
} catch (e) {
  showPrototypeEmpty(false);
  state.hidden = false;
  state.textContent = e.message;
}
