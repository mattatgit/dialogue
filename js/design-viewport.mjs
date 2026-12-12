// Layout dimensions are CSS pixels. Presentation zoom never enters this contract.
export const desktopViewport = Object.freeze({ width: 1280, height: 800 });
export const maxViewportDimension = 8192;

export function validViewport(size) {
  return size && [size.width, size.height].every(
    n => Number.isInteger(n) && n > 0 && n <= maxViewportDimension
  );
}

export function canvasViewport(width, height) {
  const dimension = n => Math.max(1, Math.min(maxViewportDimension, Math.round(n)));
  return {width: dimension(width), height: dimension(height)};
}

// A scroll plane owns the scaled drawing. Keep a large drawing's leading
// edge reachable and centre any smaller component inside the visible canvas.
export function canvasGeometry(width, height, viewport, root, scale) {
  const bounds = root.width > 0 && root.height > 0 ? root : {x:0, y:0, ...viewport};
  const planeWidth = Math.max(width, Math.ceil(bounds.width * scale));
  const planeHeight = Math.max(height, Math.ceil(bounds.height * scale));
  const gridX = (planeWidth - bounds.width * scale) / 2;
  const gridY = (planeHeight - bounds.height * scale) / 2;
  return {planeWidth, planeHeight, gridX, gridY, scale,
    x: gridX - bounds.x * scale, y: gridY - bounds.y * scale};
}
