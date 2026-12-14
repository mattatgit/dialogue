const entries = [
  ['projects', 'Projects', 'design-v2/projects.svg', '/projects.html'],
  ['systems', 'Design systems', 'settings-v2/design-systems.svg', '/design-systems.html'],
  ['settings', 'Settings', 'design-v2/settings.svg', '/settings.html'],
];

const escape = text => String(text).replace(/[&<>"']/g, c => ({
  '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'
})[c]);

export function navigationItems(current, compact = false) {
  return entries.map(([key, label, icon, url]) => {
    const active = current === key ? ' aria-current="page"' : '';
    return `<a class="design-nav-item" href="${url}" title="${label}" aria-label="${label}"${active}><span class="design-nav-icon"><img src="/assets/${icon}" alt=""></span>${compact ? '' : `<span>${label}</span>`}</a>`;
  }).join('');
}

// Delivered with the authenticated document so both pages paint the same chrome
// even when WebKit is still waiting for the profile or model catalogue.
export function pageNavigation(current, user, nativeVersion, image) {
  const name = escape(user.name);
  const picture = image
    ? `<img width="40" height="40" src="data:image/png;base64,${image}" alt="">`
    : `<span class="design-initials">${escape((user.name || 'D').slice(0, 1).toUpperCase())}</span>`;
  const version = nativeVersion ? 'V' + escape(nativeVersion) : 'V2.0.0-dev';
  const chip = `<small>${version}</small>`;
  const copy = nativeVersion
    ? `<span><a href="/settings.html" aria-label="Profile settings"><strong>${name}</strong></a><a href="/settings.html#app" aria-label="Application updates">${chip}</a></span>`
    : `<span><strong>${name}</strong>${chip}</span>`;
  const tag = nativeVersion ? 'div' : 'a';
  const href = nativeVersion ? '' : ' href="/settings.html"';
  return `<nav class="design-nav" aria-label="Main navigation">${navigationItems(current)}<${tag} class="design-account"${href} data-avatar-url="${escape(user.avatarUrl || '')}">${picture}${copy}</${tag}></nav>`;
}
