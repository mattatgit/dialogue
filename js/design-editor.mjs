import { $, node, api, nav, menu, duplicate, confirmAction, message } from './design-shell.mjs';
if (document.readyState === 'loading')
  await new Promise((resolve) => document.addEventListener('DOMContentLoaded', resolve, { once: true }));
const params = new URLSearchParams(location.search),
  id = params.get('id'),
  base = '/api/design/projects/' + encodeURIComponent(id);
const rail = $('.conversation-sidebar'),
  canvas = $('.review-canvas'),
  frame = $('[data-review-frame]'),
  host = $('[data-prototype-frame-shell]'),
  state = $('[data-load-state]');
let project,
  inspecting = null,
  shown = '',
  channel = '',
  timer,
  checking = false,
  renewAt = 0;
const fire = (name, detail) => dispatchEvent(new CustomEvent('dialogue:' + name, { detail }));
document.body.classList.add('design-editor');
const sidebar = node('nav', { className: 'design-nav compact', ariaLabel: 'Navigation' });
document.body.append(sidebar);
await nav(sidebar, 'projects', true);
const title = node('strong'),
  history = node('button', {
    type: 'button',
    title: 'History',
    ariaLabel: 'Project history',
    className: 'design-history-button'
  });
for (let i = 0; i < 3; i++)
  history.append(node('img', { src: '/assets/design-v2/history-row.svg', alt: '' }));
rail.prepend(node('header', { className: 'design-chat-head' }, title, history));
const info = node('div', { className: 'design-editor-notice', role: 'status' });
rail.insertBefore(info, rail.querySelector('.conversation-messages'));
const sendIcon = $('[data-comment-form] .composer-send img');
sendIcon.src = '/assets/design-v2/send.svg';
const switcher = $('.review-mode-switch');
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
const share = node('button', {
  type: 'button',
  className: 'design-primary',
  ariaLabel: 'Project actions',
  textContent: 'Share ﹀'
});
share.setAttribute('aria-haspopup', 'menu');
$('.review-header').append(share);
function initMode() {
  const editable = project.owner && project.trusted && !inspecting;
  $('[data-comment-form]').hidden = !editable;
  switcher.hidden = !project.owner || !project.trusted || !!inspecting;
  history.hidden = !project.owner;
  share.textContent = project.owner ? 'Share ﹀' : 'Duplicate';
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
async function preview(force = false) {
  const result = await api(base + '/preview' + (inspecting ? '/' + inspecting : ''));
  if (result.url) {
    frame.dataset.managed = String(!!result.managed);
    state.hidden = true;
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
    state.textContent = result.message;
    state.hidden = false;
  }
}
function notices() {
  info.replaceChildren();
  if (inspecting) {
    const close = node('button', {
      textContent: 'Return to current',
      onclick: async () => {
        inspecting = null;
        initMode();
        await preview();
        notices();
      }
    });
    info.append('Viewing a checkpoint ', close);
    return;
  }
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
history.onclick = () => {
  const dialog = node('dialog', { className: 'design-dialog design-history' }),
    list = node('div');
  dialog.append(
    node('h1', { textContent: 'History' }),
    list,
    node('footer', {}, node('button', { textContent: 'Done', onclick: () => dialog.close() }))
  );
  for (const r of [...project.history].reverse()) {
    const inspect = node('button', {
      textContent: 'View',
      disabled: !r.browserOutput,
      onclick: async () => {
        dialog.close();
        inspecting = r.id;
        initMode();
        await preview(true);
        notices();
      }
    });
    const restore = node('button', {
      textContent: 'Restore',
      onclick: async () => {
        if (
          !(await confirmAction(
            'Restore this checkpoint?',
            'Your later checkpoints will stay in History.',
            'Restore'
          ))
        )
          return;
        restore.disabled = true;
        try {
          await api(base + '/restore/' + r.id, {});
          dialog.close();
          inspecting = null;
          await refresh(true);
        } catch (e) {
          message(e.message);
          restore.disabled = false;
        }
      }
    });
    list.append(
      node(
        'section',
        {},
        node('strong', { textContent: r.label }),
        node('small', { textContent: new Date(r.at).toLocaleString() + ' · ' + r.state }),
        inspect,
        restore
      )
    );
  }
  if (!project.history.length) list.textContent = 'Checkpoints appear here after your first change.';
  dialog.onclose = () => dialog.remove();
  document.body.append(dialog);
  dialog.showModal();
};
async function refresh(force = false) {
  if (checking) return;
  checking = true;
  try {
    const previous = project;
    project = (await api(base)).project;
    title.textContent = project.name;
    document.title = project.name + ' · Dialogue';
    if (!previous || previous.trusted !== project.trusted || force) initMode();
    if (!previous || previous.latest !== project.latest || force || (renewAt && Date.now() >= renewAt))
      await preview();
    notices();
    fire('design-refresh');
  } finally {
    checking = false;
  }
}
try {
  await refresh(true);
  const input = $('#review-comment');
  if (params.has('start') && project.prompt && project.owner) {
    window.history.replaceState({}, '', location.pathname + '?id=' + encodeURIComponent(id));
    input.value = project.prompt;
    input.dispatchEvent(new Event('input'));
    const data = await api(base + '/conversation');
    if (!data.requests.length) $('[data-comment-form]').requestSubmit();
  }
  timer = setInterval(() => {
    if (!document.hidden) refresh().catch((e) => message(e.message));
  }, 2500);
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) refresh().catch((e) => message(e.message));
  });
  window.addEventListener('pagehide', () => clearInterval(timer), { once: true });
} catch (e) {
  state.hidden = false;
  state.textContent = e.message;
}
