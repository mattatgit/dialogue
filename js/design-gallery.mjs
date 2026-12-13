import {
  $,
  node,
  api,
  bindNavigationAccount,
  avatar,
  menu,
  confirmAction,
  duplicate,
  message,
  projectUrl
} from './design-shell.mjs';
const modal = $('#create-project');
$('#create').onclick = () => modal.showModal();
modal.querySelector('[data-close]').onclick = () => modal.close();
modal.querySelector('form').onsubmit = async (e) => {
  e.preventDefault();
  const form = e.currentTarget,
    submit = form.querySelector('.design-primary');
  submit.disabled = true;
  try {
    const { project } = await api('/api/design/projects', Object.fromEntries(new FormData(form)));
    location.assign(projectUrl(project) + (project.prompt ? '&start=1' : ''));
  } catch (error) {
    form.querySelector('[role=alert]').textContent = error.message;
    submit.disabled = false;
  }
};
async function load() {
  const { projects, workspace } = await api('/api/design/projects');
  const tiles = $('#tiles');
  tiles.replaceChildren();
  if (workspace) $('.design-empty p').textContent=workspace.shared
    ? 'Click Create to start a new '+workspace.name+' workspace project' : 'Click Create to start a new project';
  $('.design-empty').hidden = projects.length !== 0;
  for (const p of [...projects].sort((a, b) => b.editedAt.localeCompare(a.editedAt))) {
    const cover = node('div', { className: 'design-cover' });
    if (/^#[a-f0-9]{6}$/i.test(p.thumbnailBackground || '')) cover.style.backgroundColor = p.thumbnailBackground;
    if (p.thumbnail) {
      const image = node('img', { className: 'design-thumbnail', alt: '' });
      image.addEventListener('load', () => {
        if (image.naturalHeight > image.naturalWidth) {
          image.classList.add('is-tall');
          image.style.setProperty('--thumbnail-natural-width', image.naturalWidth + 'px');
        }
        image.classList.add('is-loaded');
      });
      image.src = p.thumbnail;
      cover.append(image);
    }
    if (p.type) cover.append(node('span', { className: 'design-type', textContent: p.type }));
    cover.append(node('span', { className: 'design-creator' }, avatar(p.creator)));
    const open = node(
      'a',
      { href: projectUrl(p) },
      cover,
      node(
        'div',
        { className: 'design-caption' },
        node('strong', { textContent: p.name }),
        node('time', {
          dateTime: p.editedAt,
          textContent:
            'Edited ' + new Date(p.editedAt).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })
        })
      )
    );
    const more = node(
      'button',
      {
        type: 'button',
        className: 'design-more',
        title: 'Project actions',
        ariaLabel: 'Actions for ' + p.name
      },
      node('img', { src: '/assets/design-v2/more.svg', alt: '' })
    );
    more.setAttribute('aria-haspopup', 'menu');
    const base = '/api/design/projects/' + p.id;
    more.onclick = () =>
      menu(more, [
        ...(p.owner
          ? [
              [
                'Rename',
                async () => {
                  const name = await confirmAction('Rename project', '', 'Rename', p.name);
                  if (name) {
                    await api(base + '/rename', { name });
                    await load();
                  }
                }
              ]
            ]
          : []),
        ['Duplicate', p.canDuplicate ? () => duplicate(p) : null],
        ['Export · unavailable', null],
        ...(p.owner
          ? [
              [
                'Delete',
                async () => {
                  if (
                    await confirmAction(
                      'Delete project',
                      'Remove ' + p.name + ' from this workspace?',
                      'Delete'
                    )
                  ) {
                    await api(base + '/delete', {});
                    await load();
                  }
                }
              ]
            ]
          : [])
      ]);
    tiles.append(node('article', { className: 'design-tile' }, open, more));
  }
}
bindNavigationAccount();
await load().catch((e) => message(e.message));
