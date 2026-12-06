import { gridSettings } from './review-model.mjs';
const KEY = 'dialogue.review.grid.v1';
const native = Boolean(globalThis.window?.dialogueAppVersion);
const endpoint = '/api/account/grid';
let nativeGrid, pending = Promise.resolve(), persisted = true;
if (native) {
  const result = await fetch(endpoint);
  if (!result.ok) throw Error('Could not load grid preferences.');
  nativeGrid = gridSettings(await result.json());
}
export const preferencesSaved = () => pending;
export const preferencesPersisted = () => persisted;
export function readGrid() {
  if (native) return nativeGrid;
  try { return gridSettings(JSON.parse(localStorage.getItem(KEY) || '{}')); }
  catch { return gridSettings(); }
}
export function writeGrid(value) {
  const settings = gridSettings(value);
  if (native) {
    nativeGrid = settings;
    pending = pending.then(async () => {
      try {
        persisted = (await fetch(endpoint,{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify(settings),keepalive:true})).ok;
      } catch { persisted = false; }
    });
  } else try { localStorage.setItem(KEY, JSON.stringify(settings)); persisted = true; }
  catch { persisted = false; }
  window.dispatchEvent(new CustomEvent('dialogue:grid', { detail: settings }));
  return settings;
}
