// Pure helpers shared by the UI and dependency-free regression tests.
export const GRID_DEFAULTS = Object.freeze({ enabled: false, size: 8, color: '#BAE6FF', opacity: 50 });
export const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, Number(n) || 0));
// All rectangles are measured in the displayed window, after canvas scrolling and zoom.
export function placeComment(target, bounds, width, height, toolbar) {
  const gap = 8;
  const left = bounds.left + gap, right = bounds.right - width - gap;
  const top = bounds.top + gap, bottom = bounds.bottom - height - gap;
  if (left > right || top > bottom) return null;
  const x = clamp(target.left, left, right), y = clamp(target.top, top, bottom);
  const xs = [x, left, right], ys = [y, top, bottom];
  const candidates = [
    ...xs.map(x => ({x, y:Math.max(top, target.bottom + gap)})),
    ...xs.map(x => ({x, y:Math.min(bottom, target.top - height - gap)})),
    ...ys.map(y => ({x:Math.max(left, target.right + gap), y})),
    ...ys.map(y => ({x:Math.min(right, target.left - width - gap), y}))
  ];
  return candidates.find(({x,y}) => x >= left && x <= right && y >= top && y <= bottom &&
    (!toolbar || x + width + gap <= toolbar.left || x >= toolbar.right + gap ||
     y + height + gap <= toolbar.top || y >= toolbar.bottom + gap)) || null;
}

export function gridSettings(value = {}) {
  const colour = value => /^#[0-9a-f]{6}$/i.test(value || '') ? value.toUpperCase() : GRID_DEFAULTS.color;
  const opacity = value => Math.round(clamp(value != null && Number.isFinite(Number(value)) ? value : 50, 0, 100));
  const oldDots = !value.dots && value.style === 'dots';
  const dots = oldDots ? value : value.dots || {};
  return {
    enabled: !oldDots && value.enabled === true,
    style: 'lines', // The legacy renderer retains the alignment grid on rollback.
    size: Math.round(clamp(value.size != null && Number.isFinite(Number(value.size)) ? value.size : 8, 2, 64)),
    color: colour(value.color),
    opacity: opacity(value.opacity),
    dots: { enabled: dots.enabled === true, color: colour(dots.color), opacity: opacity(dots.opacity) }
  };
}
export function chronological(items) {
  return [...items].sort((a, b) => (Date.parse(b.createdAt) || 0) - (Date.parse(a.createdAt) || 0));
}
function snapRenderedGrid(value, scale, minimum, base = 8) {
  const step = base * scale;
  const min = Math.ceil(minimum / step) * step;
  return Math.max(min, Math.round(value / step) * step);
}
export function stageGeometry(width, height, viewport, origin = { x: 0, y: 0 }) {
  const scale = Math.min(1, Math.max(0.25, (width - 48) / viewport.width), Math.max(0.25, (height - 128) / viewport.height));
  const rootWidth = origin.width > 0 ? origin.width : viewport.width;
  const rootHeight = origin.height > 0 ? origin.height : viewport.height;
  // Centre the visible UI root, then snap that root—not the hidden iframe
  // gutter—to the rendered 8pt design grid. This avoids half/sub-grid
  // placement on viewport sizes that do not divide evenly, which is
  // particularly visible in Safari.
  const rawGridX = Math.max(24, (width - rootWidth * scale) / 2);
  const rawGridY = Math.max(40, (height - rootHeight * scale) / 2 - 36);
  const gridX = snapRenderedGrid(rawGridX, scale, 24);
  const gridY = snapRenderedGrid(rawGridY, scale, 40);
  return {
    x: gridX - origin.x * scale,
    y: gridY - origin.y * scale,
    scale, gridX, gridY
  };
}
export function rootClipPath(viewport, origin, radius = {}) {
  if (!validRect(origin) || origin.width <= 0 || origin.height <= 0) return 'none';
  const left = clamp(origin.x, 0, viewport.width);
  const top = clamp(origin.y, 0, viewport.height);
  const right = clamp(viewport.width - (origin.x + origin.width), 0, viewport.width);
  const bottom = clamp(viewport.height - (origin.y + origin.height), 0, viewport.height);
  const maxRadius = Math.max(0, Math.min(origin.width, origin.height) / 2);
  const corner = key => clamp(Number.isFinite(Number(radius?.[key])) ? Number(radius[key]) : 0, 0, maxRadius);
  return `inset(${top}px ${right}px ${bottom}px ${left}px round ${corner('topLeft')}px ${corner('topRight')}px ${corner('bottomRight')}px ${corner('bottomLeft')}px)`;
}
export function rectFromPoints(a, b) {
  return { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), width: Math.abs(a.x - b.x), height: Math.abs(a.y - b.y) };
}
export function validRect(rect) {
  return !!rect && ['x', 'y', 'width', 'height'].every(k => Number.isFinite(rect[k]) && Math.abs(rect[k]) < 100000)
    && rect.width >= 0 && rect.height >= 0;
}
export function safeSelection(value) {
  if (!value || !validRect(value.rect)) return null;
  return {
    type: 'selection', rect: value.rect,
    selector: String(value.selector || '').slice(0, 1000),
    tag: String(value.tag || '').slice(0, 40),
    text: String(value.text || '').slice(0, 240),
    scroll: { x: clamp(value.scroll?.x, 0, 100000), y: clamp(value.scroll?.y, 0, 100000) }
  };
}
export function nextVersionLabel(revisions = []) {
  const latest = chronological(revisions.filter(r => r && (r.savedVersion || r.version)))
    .find(r => /^V\d+(?:\.\d+)?$/.test(String(r.savedVersion || r.version || '')));
  const label = String(latest?.savedVersion || latest?.version || '');
  let match = label.match(/^V(\d+)\.(\d+)$/);
  if (match) return `V${match[1]}.${Number(match[2]) + 1}`;
  match = label.match(/^V(\d+)$/);
  if (match) return `V${Number(match[1]) + 1}`;
  return 'V1';
}
export function reloadTarget(revisions, activeId) {
  const latest = chronological(revisions)[0];
  return latest && latest.id !== activeId ? latest : null;
}
