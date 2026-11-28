import {realpathSync, statSync, readdirSync} from 'node:fs';
import {realpath, readdir, stat, open, link, unlink, copyFile, constants} from 'node:fs/promises';
import {join, sep, isAbsolute, dirname, basename} from 'node:path';
import {randomBytes, createHash} from 'node:crypto';
import {fail} from '../http.mjs';

export const VIDEO_EXT = /\.(mkv|mp4|m4v)$/i;
export const SUB_EXT = /\.(srt|ass|ssa|vtt)$/i;

const IGNORED = new Set(['cdrom', 'floppy', 'usb', 'lost+found']);

// Without MEDIA_ROOTS a folder mounted at MEDIA_DEFAULT_DIR (set to /media in the image) is shared as "Multimedia".
// An empty folder is ignored, so a container without a media mount shows no folders.
export function defaultRoots(dir) {
  if (!dir || !isAbsolute(dir)) return '';
  try {
    return readdirSync(dir).some(n => !IGNORED.has(n)) ? `Multimedia=${dir}` : '';
  } catch {
    return '';
  }
}

export function parseRoots(value, log = console.log) {
  const roots = [];
  for (const entry of String(value || '').split(',').map(x => x.trim()).filter(Boolean)) {
    const eq = entry.indexOf('=');
    const name = eq > 0 ? entry.slice(0, eq).trim() : basename(entry);
    const path = eq > 0 ? entry.slice(eq + 1).trim() : entry;
    if (!isAbsolute(path)) {
      log(`MEDIA_ROOTS: skipped "${name}" (path must be absolute)`);
      continue;
    }
    let real;
    try {
      real = realpathSync(path);
      if (!statSync(real).isDirectory()) throw Error('not a directory');
    } catch {
      log(`MEDIA_ROOTS: skipped "${name}" (folder not found)`);
      continue;
    }
    if (real === '/') {
      log(`MEDIA_ROOTS: skipped "${name}" (the whole filesystem cannot be shared)`);
      continue;
    }
    const id = createHash('sha256').update(real).digest('hex').slice(0, 12);
    if (!roots.some(r => r.id === id)) roots.push({id, name, real});
  }
  return roots;
}

export function cleanRel(rel) {
  if (rel === undefined || rel === null || rel === '') return '';
  if (typeof rel !== 'string' || rel.length > 2048 || rel.includes('\0') || rel.includes('\\') || isAbsolute(rel)) throw fail(400, 'Invalid path');
  const parts = rel.split('/').filter(p => p && p !== '.');
  if (parts.some(p => p === '..')) throw fail(400, 'Invalid path');
  return parts.join('/');
}

export function inside(root, real) {
  return real === root.real || real.startsWith(root.real + sep);
}

export async function resolveSafe(root, rel) {
  const clean = cleanRel(rel);
  const full = clean ? join(root.real, clean) : root.real;
  let real;
  try {
    real = await realpath(full);
  } catch {
    throw fail(404, 'Path not found');
  }
  if (!inside(root, real)) throw fail(403, 'Path outside media root');
  return {rel: clean, real};
}

export async function listDir(root, rel) {
  const dir = await resolveSafe(root, rel);
  const st = await stat(dir.real);
  if (!st.isDirectory()) throw fail(400, 'Not a folder');
  const entries = await readdir(dir.real, {withFileTypes: true});
  const dirs = [];
  const files = [];
  for (const e of entries) {
    if (e.name.startsWith('.')) continue;
    const full = join(dir.real, e.name);
    let real = full;
    if (e.isSymbolicLink()) {
      try {
        real = await realpath(full);
      } catch {
        continue;
      }
      if (!inside(root, real)) continue;
    }
    let s;
    try {
      s = await stat(real);
    } catch {
      continue;
    }
    const childRel = dir.rel ? dir.rel + '/' + e.name : e.name;
    if (s.isDirectory()) dirs.push({name: e.name, rel: childRel});
    else if (s.isFile()) files.push({name: e.name, rel: childRel, size: s.size, mtime: Math.floor(s.mtimeMs)});
  }
  const byName = (a, b) => a.name.localeCompare(b.name, undefined, {numeric: true, sensitivity: 'base'});
  return {rel: dir.rel, dirs: dirs.sort(byName), files: files.sort(byName)};
}

export async function readFileSafe(root, rel, maxBytes) {
  const file = await resolveSafe(root, rel);
  const fh = await open(file.real, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const s = await fh.stat();
    if (!s.isFile()) throw fail(400, 'Not a file');
    if (s.size > maxBytes) throw fail(413, 'Subtitle file too large');
    return await fh.readFile();
  } finally {
    await fh.close();
  }
}

export function validTargetName(name) {
  return typeof name === 'string' && name.length > 0 && Buffer.byteLength(name) <= 255 && !name.startsWith('.') &&
    !/[\\/\x00-\x1f]/.test(name) && SUB_EXT.test(name);
}

export async function writeNoOverwrite(root, targetRel, content) {
  const clean = cleanRel(targetRel);
  const name = basename(clean);
  if (!validTargetName(name)) return {state: 'error', error: 'Invalid target name'};
  let dir;
  try {
    dir = await resolveSafe(root, dirname(clean) === '.' ? '' : dirname(clean));
  } catch (e) {
    return {state: 'error', error: e.message};
  }
  const final = join(dir.real, name);
  const tmp = join(dir.real, `.${name}.subflow-${randomBytes(6).toString('hex')}.tmp`);
  let fh;
  try {
    fh = await open(tmp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o644);
    await fh.writeFile(content);
    await fh.sync();
  } catch (e) {
    await fh?.close().catch(() => {});
    await unlink(tmp).catch(() => {});
    return {state: 'error', error: e.code || e.message};
  }
  await fh.close();
  try {
    try {
      await link(tmp, final);
    } catch (e) {
      if (e.code === 'EEXIST') return {state: 'conflict', error: 'Target file exists'};
      if (!['EPERM', 'ENOTSUP', 'EOPNOTSUPP', 'ENOSYS', 'EXDEV'].includes(e.code)) throw e;
      await copyFile(tmp, final, constants.COPYFILE_EXCL);
    }
  } catch (e) {
    if (e.code === 'EEXIST') return {state: 'conflict', error: 'Target file exists'};
    return {state: 'error', error: e.code || e.message};
  } finally {
    await unlink(tmp).catch(() => {});
  }
  const real = await realpath(final).catch(() => null);
  if (!real || !inside(root, real)) return {state: 'error', error: 'Path outside media root'};
  return {state: 'written'};
}
