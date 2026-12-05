// A recipe may publish a directory of built assets or explicitly name files.
// Paths are relative to the recipe root. The application never lists a source
// directory to infer which of its files might be safe to publish.
const fs = require('node:fs/promises');
const path = require('node:path');
const { openProjectFile, readOpenedFile, inside } = require('./project-files.js');

const types = new Set(
  'html htm css js mjs svg png jpg jpeg gif webp avif ico woff woff2 ttf otf wasm webmanifest json mp3 wav ogg mp4 webm txt'.split(
    ' '
  )
);
function publicPath(name) {
  if (typeof name !== 'string' || name.length > 1024 || /[\\%?#:\x00-\x1f\x7f]/.test(name)) return false;
  return name
    .split('/')
    .every(
      (part) =>
        part &&
        !part.startsWith('.') &&
        !/^(?:node_modules|package(?:-lock)?\.json|npm-shrinkwrap\.json|tsconfig(?:\..*)?\.json|jsconfig\.json)$/i.test(
          part
        ) &&
        !/(?:^|\.)(?:config|secret|credentials?)(?:\.|$)/i.test(part)
    );
}
function asset(name) {
  return publicPath(name) && types.has(path.posix.extname(name).slice(1).toLowerCase());
}
function outputSpec(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || Object.keys(raw).length !== 1)
    throw Error('browserOutput must declare either a directory or an exact list of files.');
  if (typeof raw.directory === 'string' && publicPath(raw.directory)) return { directory: raw.directory };
  if (Array.isArray(raw.files) && raw.files.length > 0 && raw.files.length <= 8192 && raw.files.every(asset))
    return { files: [...new Set(raw.files)] };
  throw Error(
    'browserOutput requires a dedicated relative output directory or a list of public asset paths.'
  );
}
function entryFile(entry) {
  const name = entry.endsWith('/') ? entry + 'index.html' : entry;
  if (!asset(name.slice(1)) || !/\.html?$/i.test(name))
    throw Error('A static browser entry must name an HTML page.');
  return name.slice(1);
}
// Old static recipes explicitly identify only an HTML entry. Follow the
// browser's local markup and stylesheet references; dynamic assets can be
// declared in browserOutput.files. Unknown files are never published by suffix.
async function linkedAssets(target, entry) {
  const files = new Set([entry]);
  const textTypes = /\.(?:html?|css|m?js)$/i;
  for (const name of files) {
    if (!textTypes.test(name)) continue;
    const opened = await openAsset({ ...target, browserFiles: null }, name).catch(() => null);
    if (!opened) continue;
    let source;
    try {
      source = (await readOpenedFile(opened, 4 * 1024 * 1024)).toString('utf8');
    } finally {
      await opened.handle.close();
    }
    const urls = /\.(?:html?|css)$/i.test(name)
      ? source.matchAll(
          /(?:\b(?:src|href)\s*=\s*["']([^"'<>]+)["']|\burl\(\s*["']?([^)'"\s]+)|@import\s+["']([^"']+))/gi
        )
      : source.matchAll(/(?:\bfrom\s*|\bimport\s*\(?\s*)["'](\.{1,2}\/[^"'\\]+)["']/g);
    for (const match of urls) {
      const ref = match[1] || match[2] || match[3];
      if (!ref || /^(?:[#?]|\/\/|[a-z]+:)/i.test(ref)) continue;
      const relative = ref.split(/[?#]/)[0];
      const resolved = path.posix.normalize(
        relative.startsWith('/') ? relative.slice(1) : path.posix.join(path.posix.dirname(name), relative)
      );
      if (asset(resolved) && !/\.(?:json|txt)$/i.test(resolved)) files.add(resolved);
      if (files.size > 8192) throw Error('Too many linked browser assets.');
    }
  }
  return files;
}
async function outputTarget(workspace, root, recipe, strict = false) {
  const boundary = await fs.realpath(workspace);
  const canonical = await fs.realpath(root);
  if (!inside(canonical, boundary) || canonical !== root)
    throw Error('The browser output root must be inside its working copy and cannot be a symlink.');
  const spec = recipe.browserOutput && outputSpec(recipe.browserOutput);
  const directory = spec?.directory ? path.join(root, spec.directory) : root;
  if ((await fs.realpath(directory)) !== directory)
    throw Error('The browser output directory cannot be a symlink.');
  const entry = entryFile(recipe.entry);
  const files = spec?.directory
    ? null
    : spec?.files
      ? new Set(spec.files)
      : strict
        ? new Set([entry])
        : await linkedAssets({ root: directory, boundary }, entry);
  if (files && !files.has(entry)) throw Error('The browser output must include the preview entry.');
  return { kind: 'static', root: directory, boundary, browserFiles: files, published: true };
}
async function openAsset(target, name) {
  if (!asset(name) || (target.browserFiles && !target.browserFiles.has(name))) return null;
  const file = path.join(target.root, name);
  const opened = await openProjectFile(target.boundary, file);
  // Compare the opened file's canonical path with the original expected path.
  // This also rejects links within the project and a replaced output root.
  if (opened.file !== file) {
    await opened.handle.close();
    return null;
  }
  return opened;
}
// Materialise a closed copy. Callers only publish it after verification and
// pass a checkout pinned to the revision whose identity they record.
async function copyBrowserOutput(target, destination) {
  await fs.mkdir(destination, { mode: 0o700 });
  let total = 0,
    count = 0;
  async function copy(name) {
    const opened = await openAsset(target, name);
    if (!opened) throw Error('A declared browser asset is unavailable.');
    try {
      if (++count > 8192 || (total += opened.size) > 256 * 1024 * 1024)
        throw Error('Browser output exceeds the local preview limit.');
      const dest = path.join(destination, name);
      await fs.mkdir(path.dirname(dest), { recursive: true, mode: 0o700 });
      if (opened.size === 0) {
        await fs.writeFile(dest, Buffer.alloc(0), { flag: 'wx', mode: 0o600 });
      } else {
        const input = opened.handle.createReadStream({ end: opened.size - 1 });
        await require('node:stream/promises').pipeline(
          input,
          require('node:fs').createWriteStream(dest, { flags: 'wx', mode: 0o600 })
        );
        if ((await fs.stat(dest)).size !== opened.size)
          throw Error('A browser asset changed during verification.');
      }
    } finally {
      await opened.handle.close();
    }
  }
  async function walk(relative) {
    for (const item of await fs.readdir(path.join(target.root, relative), { withFileTypes: true })) {
      const name = path.posix.join(relative, item.name);
      if (item.isDirectory() && publicPath(name)) {
        if ((await fs.realpath(path.join(target.root, name))) !== path.join(target.root, name))
          throw Error('A browser output directory changed during verification.');
        await walk(name);
      } else if (asset(name)) await copy(name);
    }
  }
  try {
    if (target.browserFiles) {
      for (const name of target.browserFiles) await copy(name);
    } else await walk('');
  } catch (error) {
    await fs.rm(destination, { recursive: true, force: true });
    throw error;
  }
}
module.exports = { asset, outputSpec, entryFile, outputTarget, openAsset, copyBrowserOutput };
