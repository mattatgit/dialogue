export const version = window.dialogueAppVersion ? 'V'+window.dialogueAppVersion : 'V2.0.0-dev';
export const $ = (selector) => document.querySelector(selector);
export function node(tag, props = {}, ...children) {
  const e = Object.assign(document.createElement(tag), props);
  e.append(...children);
  return e;
}
export async function api(url, body) {
  const response = await fetch(url, {
    cache: 'no-store',
    ...(body === undefined
      ? {}
      : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
  });
  if (response.status === 401)
    location.replace('/?next=' + encodeURIComponent(location.pathname + location.search));
  const data = await response.json();
  if (!response.ok) throw Error(data.error || 'Dialogue could not complete this action.');
  return data;
}
export function avatar(person) {
  return person?.avatar
    ? node('img', { src: person.avatar, alt: person.name })
    : node('span', {
        className: 'design-initials',
        title: person?.name || 'Member',
        textContent: (person?.name || 'D').slice(0, 1).toUpperCase()
      });
}
export function bindNavigationAccount() {
  const box = $('.design-account');
  if (!box) return;
  const chip = box.querySelector('small');
  const updateChip = () => chip.classList.toggle('mac-update-available',window.dialogueUpdate?.phase==='available');
  window.addEventListener('dialogue:update', updateChip);
  updateChip();
  window.addEventListener('dialogue:profile', ({detail: user}) => {
    const name = box.querySelector('strong');
    const url = user.avatarUrl || '';
    if (box.dataset.avatarUrl !== url || (!url && name.textContent !== user.name)) {
      box.firstElementChild.replaceWith(avatar({name:user.name,avatar:url}));
      box.dataset.avatarUrl = url;
    }
    name.textContent = user.name;
  });
}
export function closeMenus() {
  document.querySelectorAll('.design-menu').forEach((m) => m.remove());
}
export function menu(trigger, entries) {
  closeMenus();
  const box = node('div', { className: 'design-menu', role: 'menu' });
  for (const [label, run] of entries) {
    const b = node('button', { type: 'button', role: 'menuitem', textContent: label, disabled: !run });
    if (run)
      b.onclick = () => {
        closeMenus();
        Promise.resolve()
          .then(run)
          .catch((e) => message(e.message));
      };
    box.append(b);
  }
  document.body.append(box);
  const rect = trigger.getBoundingClientRect();
  box.style.top = Math.max(8, Math.min(innerHeight - box.offsetHeight - 8, rect.bottom + 4)) + 'px';
  box.style.left =
    Math.max(8, Math.min(innerWidth - box.offsetWidth - 8, rect.right - box.offsetWidth)) + 'px';
  box.querySelector('button:not(:disabled)')?.focus();
}
export function message(text) {
  const target = $('.design-status') || $('.review-toast');
  if (target) {
    target.hidden = false;
    target.textContent = text;
  }
}
export function confirmAction(title, detail, label, input = null) {
  return new Promise((resolve) => {
    const dialog = node('dialog', { className: 'design-dialog' }),
      form = node('form');
    form.append(node('h1', { textContent: title }), node('p', { textContent: detail }));
    const field =
      input === null
        ? null
        : node('input', { value: input, required: true, maxLength: 160, ariaLabel: 'Project name' });
    if (field) form.append(field);
    let result = null;
    form.append(
      node(
        'footer',
        {},
        node('button', { type: 'button', textContent: 'Cancel', onclick: () => dialog.close() }),
        node('button', { className: 'design-primary', textContent: label })
      )
    );
    form.onsubmit = (e) => {
      e.preventDefault();
      result = field ? field.value : true;
      dialog.close();
    };
    dialog.onclose = () => {
      dialog.remove();
      resolve(result);
    };
    dialog.append(form);
    document.body.append(dialog);
    dialog.showModal();
    field?.select();
  });
}
export function projectUrl(p) {
  return '/workspace.html?id=' + encodeURIComponent(p.id);
}
export async function duplicate(project) {
  const { project: copy } = await api('/api/design/projects/' + project.id + '/duplicate', {});
  location.assign(projectUrl(copy));
}
document.addEventListener('pointerdown', (e) => {
  if (!e.target.closest('.design-menu,[aria-haspopup="menu"]')) closeMenus();
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') closeMenus();
});
