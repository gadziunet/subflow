import {join, extname, basename} from 'node:path';
import {stat} from 'node:fs/promises';
import {fail} from '../http.mjs';
import {newId} from '../crypto.mjs';
import {transaction} from '../db.mjs';
import {parse} from '../subtitles.mjs';
import {listDir, resolveSafe, readFileSafe, VIDEO_EXT, SUB_EXT} from './safe-fs.mjs';
import {tokensInfo, detectLanguage} from './lang.mjs';

export const MAX_SELECTED = 2000;
export const STATUSES = ['NOT_SCANNED', 'HAS_TARGET', 'TARGET_FORCED_ONLY', 'MISSING_TARGET', 'NO_SOURCE', 'UNKNOWN', 'INVALID'];

export function decodeSubtitle(bytes, fallback) {
  if (bytes[0] === 0xFF && bytes[1] === 0xFE) return {text: new TextDecoder('utf-16le').decode(bytes), encoding: 'utf-16le', guessed: false};
  if (bytes[0] === 0xFE && bytes[1] === 0xFF) return {text: new TextDecoder('utf-16be').decode(bytes), encoding: 'utf-16be', guessed: false};
  try {
    return {text: new TextDecoder('utf-8', {fatal: true}).decode(bytes), encoding: 'utf-8', guessed: false};
  } catch {
    if (fallback) return {text: new TextDecoder(fallback).decode(bytes), encoding: fallback, guessed: false};
    const cp1250 = new TextDecoder('windows-1250').decode(bytes);
    const cp1252 = new TextDecoder('windows-1252').decode(bytes);
    const polish = t => (t.match(/[ąćęłńśźżĄĆĘŁŃŚŹŻ]/g) || []).length;
    return polish(cp1250) >= polish(cp1252)
      ? {text: cp1250, encoding: 'windows-1250', guessed: true}
      : {text: cp1252, encoding: 'windows-1252', guessed: true};
  }
}

export function sidecarTokens(videoBase, subName) {
  const stem = subName.slice(0, -extname(subName).length);
  if (stem === videoBase) return [];
  if (!stem.startsWith(videoBase)) return null;
  const rest = stem.slice(videoBase.length);
  if (!/^[.\s_[-]/.test(rest)) return null;
  return rest.split(/[.\s_-]+|(?=\[)/).filter(Boolean);
}

export function matchSidecars(files) {
  const videos = files.filter(f => VIDEO_EXT.test(f.name));
  const subs = files.filter(f => SUB_EXT.test(f.name));
  const result = new Map(videos.map(v => [v.rel, []]));
  for (const sub of subs) {
    let best = null;
    for (const v of videos) {
      const base = v.name.slice(0, -extname(v.name).length);
      const tokens = sidecarTokens(base, sub.name);
      if (tokens && (!best || base.length > best.base.length)) best = {video: v, base, tokens};
    }
    if (best) result.get(best.video.rel).push({...sub, tokens: best.tokens});
  }
  return result;
}

export function analyzeSidecar(sub, text, ext) {
  const info = tokensInfo(sub.tokens);
  const track = {
    kind: 'external', relPath: sub.rel, codec: ext, format: ext === 'ssa' ? 'ass' : ext, textBased: true,
    lang: info.lang, langSource: info.lang ? 'name' : null, confidence: null, uncertain: false,
    title: '', forced: info.forced, sdh: info.sdh, isDefault: false, valid: true, error: null,
  };
  let plain = '';
  try {
    plain = parse(text, ext).units.map(u => u.plain).join('\n');
  } catch (e) {
    return {...track, valid: false, error: e.message, uncertain: !info.lang};
  }
  const detected = detectLanguage(plain.slice(0, 20000));
  track.confidence = detected.confidence || null;
  if (info.conflict) track.uncertain = true;
  if (track.lang && detected.lang && detected.lang !== track.lang && ['pl', 'en'].includes(track.lang)) {
    track.uncertain = true;
    track.langSource = 'conflict';
  } else if (track.lang && detected.lang === track.lang) {
    track.langSource = 'name+text';
  } else if (!track.lang && detected.lang) {
    track.lang = detected.lang;
    track.langSource = 'text';
  } else if (!track.lang) {
    track.uncertain = true;
  }
  return track;
}

export function computeStatus(tracks, probeError) {
  const usable = tracks.filter(t => t.valid !== false);
  const sure = t => !t.uncertain;
  const fullPl = usable.some(t => t.lang === 'pl' && !t.forced && sure(t));
  if (fullPl) return 'HAS_TARGET';
  if (usable.some(t => t.uncertain)) return 'UNKNOWN';
  if (usable.some(t => t.lang === 'pl' && t.forced)) return 'TARGET_FORCED_ONLY';
  if (usable.some(t => t.lang === 'en' && t.textBased && !t.forced)) return 'MISSING_TARGET';
  if ((probeError && !usable.length) || tracks.some(t => t.valid === false)) return 'INVALID';
  return 'NO_SOURCE';
}

export function bestSource(tracks) {
  const candidates = tracks.filter(t => t.valid !== false && !t.uncertain && t.lang === 'en' && t.textBased && !t.forced);
  candidates.sort((a, b) => (a.sdh - b.sdh) || ((a.kind === 'external' ? 0 : 1) - (b.kind === 'external' ? 0 : 1)));
  return candidates[0] || null;
}

export function createScanner(db, {roots, probe, ffmpegReady, settings, maxFiles = 10000, maxSubBytes = 2 * 1024 * 1024, log = console.log, onChange = () => {}}) {
  let current = null;

  function root(id) {
    const r = roots.find(x => x.id === id);
    if (!r) throw fail(404, 'Unknown media root');
    return r;
  }

  async function collect(r, paths, recursive, warnings) {
    const dirs = new Map();
    const addFile = (dirRel, file) => {
      if (!dirs.has(dirRel)) dirs.set(dirRel, {files: [], onlyVideos: null});
      dirs.get(dirRel).files.push(file);
    };
    let count = 0;
    async function walk(rel, depth) {
      const listing = await listDir(r, rel);
      if (!dirs.has(listing.rel)) dirs.set(listing.rel, {files: listing.files, onlyVideos: null});
      else dirs.get(listing.rel).files = listing.files;
      count += listing.files.filter(f => VIDEO_EXT.test(f.name)).length;
      if (count > maxFiles) throw fail(413, `Too many video files (limit ${maxFiles})`);
      if (recursive && depth < 20) for (const d of listing.dirs) await walk(d.rel, depth + 1);
    }
    for (const p of paths) {
      const target = await resolveSafe(r, p);
      const st = await stat(target.real);
      if (st.isDirectory()) {
        await walk(target.rel, 0);
      } else if (VIDEO_EXT.test(target.rel)) {
        const dirRel = target.rel.includes('/') ? target.rel.slice(0, target.rel.lastIndexOf('/')) : '';
        const listing = await listDir(r, dirRel);
        const entry = dirs.get(dirRel) || {files: listing.files, onlyVideos: new Set()};
        entry.files = listing.files;
        if (entry.onlyVideos) entry.onlyVideos.add(target.rel);
        dirs.set(dirRel, entry);
        count++;
      } else {
        warnings.push(`Skipped ${basename(target.rel)}: not a folder or video`);
      }
    }
    return dirs;
  }

  async function analyzeItem(r, video, sidecars, useProbe) {
    const tracks = [];
    let probeError = null;
    if (useProbe) {
      try {
        tracks.push(...(await probe(join(r.real, video.rel))));
      } catch (e) {
        probeError = (e.stderr || e.message || 'ffprobe failed').slice(0, 200);
      }
    } else {
      probeError = 'ffprobe not available';
    }
    const fallback = settings.get('general').encoding || null;
    for (const sub of sidecars) {
      const ext = extname(sub.name).slice(1).toLowerCase();
      try {
        const bytes = await readFileSafe(r, sub.rel, maxSubBytes);
        const decoded = decodeSubtitle(bytes, fallback);
        const t = analyzeSidecar(sub, decoded.text, ext);
        t.encoding = decoded.encoding + (decoded.guessed ? '?' : '');
        tracks.push(t);
      } catch (e) {
        tracks.push({kind: 'external', relPath: sub.rel, codec: ext, format: ext, textBased: true, lang: tokensInfo(sub.tokens).lang,
          langSource: 'name', uncertain: false, forced: false, sdh: false, isDefault: false, valid: false, error: e.message});
      }
    }
    return {tracks, probeError, status: computeStatus(tracks, probeError)};
  }

  function saveItem(r, video, dirRel, analysis, scanId) {
    return transaction(db, () => {
      const existing = db.prepare('SELECT id FROM media_items WHERE root_id=? AND rel_path=?').get(r.id, video.rel);
      const id = existing?.id || newId();
      db.prepare(`INSERT INTO media_items(id, root_id, rel_path, dir, size, mtime, status, probe_error, scanned, scan_id)
        VALUES(?,?,?,?,?,?,?,?,?,?)
        ON CONFLICT(root_id, rel_path) DO UPDATE SET size=excluded.size, mtime=excluded.mtime, status=excluded.status,
          probe_error=excluded.probe_error, scanned=excluded.scanned, scan_id=excluded.scan_id`)
        .run(id, r.id, video.rel, dirRel, video.size, video.mtime, analysis.status, analysis.probeError, Date.now(), scanId);
      db.prepare('DELETE FROM subtitle_tracks WHERE item_id=?').run(id);
      const insert = db.prepare(`INSERT INTO subtitle_tracks(id, item_id, kind, stream_index, rel_path, codec, format, text_based, lang, lang_source,
        confidence, uncertain, title, forced, sdh, is_default, encoding, valid, error) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
      for (const t of analysis.tracks) {
        insert.run(newId(), id, t.kind, t.streamIndex ?? null, t.relPath ?? null, t.codec ?? null, t.format ?? null, t.textBased ? 1 : 0,
          t.lang ?? null, t.langSource ?? null, t.confidence ?? null, t.uncertain ? 1 : 0, t.title || null, t.forced ? 1 : 0, t.sdh ? 1 : 0,
          t.isDefault ? 1 : 0, t.encoding ?? null, t.valid === false ? 0 : 1, t.error ?? null);
      }
      return id;
    });
  }

  async function runScan(scanId, r, paths, recursive) {
    const warnings = [];
    try {
      const useProbe = await ffmpegReady();
      if (!useProbe) warnings.push('ffprobe is not available: embedded subtitles were not checked');
      const dirs = await collect(r, paths, recursive, warnings);
      const work = [];
      for (const [dirRel, entry] of dirs) {
        const matched = matchSidecars(entry.files);
        for (const video of entry.files.filter(f => VIDEO_EXT.test(f.name))) {
          if (entry.onlyVideos && !entry.onlyVideos.has(video.rel)) continue;
          work.push({dirRel, video, sidecars: matched.get(video.rel) || []});
        }
      }
      db.prepare('UPDATE scan_runs SET total=? WHERE id=?').run(work.length, scanId);
      onChange(scanId);
      const seen = new Set();
      for (const w of work) {
        const analysis = await analyzeItem(r, w.video, w.sidecars, useProbe);
        saveItem(r, w.video, w.dirRel, analysis, scanId);
        seen.add(w.video.rel);
        db.prepare('UPDATE scan_runs SET done=done+1 WHERE id=?').run(scanId);
        onChange(scanId);
      }
      for (const [dirRel, entry] of dirs) {
        if (entry.onlyVideos) continue;
        const stale = db.prepare('SELECT id, rel_path FROM media_items WHERE root_id=? AND dir=?').all(r.id, dirRel).filter(i => !seen.has(i.rel_path));
        for (const item of stale) db.prepare('DELETE FROM media_items WHERE id=?').run(item.id);
      }
      db.prepare("UPDATE scan_runs SET state='completed', finished=?, warnings=? WHERE id=?").run(Date.now(), JSON.stringify(warnings), scanId);
      onChange(scanId);
    } catch (e) {
      db.prepare("UPDATE scan_runs SET state='failed', finished=?, error=?, warnings=? WHERE id=?").run(Date.now(), String(e.message).slice(0, 200), JSON.stringify(warnings), scanId);
      onChange(scanId);
    }
  }

  function start(rootId, paths, recursive) {
    const r = root(rootId);
    if (!Array.isArray(paths) || !paths.length || paths.length > MAX_SELECTED) throw fail(400, 'Choose folders to scan');
    const clean = paths.map(p => (typeof p === 'string' ? p : '')).map(p => p.replace(/^\/+/, ''));
    if (current) throw fail(409, 'A scan is already running');
    const id = newId();
    db.prepare("INSERT INTO scan_runs(id, root_id, paths, recursive, state, started) VALUES(?,?,?,?,'running',?)")
      .run(id, r.id, JSON.stringify(clean), recursive ? 1 : 0, Date.now());
    current = runScan(id, r, clean, !!recursive).finally(() => { current = null; });
    return {id};
  }

  function scanStatus(id) {
    const s = db.prepare('SELECT * FROM scan_runs WHERE id=?').get(id);
    if (!s) throw fail(404, 'Not found');
    return {id: s.id, rootId: s.root_id, state: s.state, total: s.total, done: s.done, started: s.started, finished: s.finished,
      error: s.error, warnings: s.warnings ? JSON.parse(s.warnings) : [], recursive: !!s.recursive, paths: JSON.parse(s.paths)};
  }

  async function refreshItem(itemId) {
    const item = db.prepare('SELECT * FROM media_items WHERE id=?').get(itemId);
    if (!item) return null;
    const r = roots.find(x => x.id === item.root_id);
    if (!r) return null;
    const listing = await listDir(r, item.dir);
    const video = listing.files.find(f => f.rel === item.rel_path);
    if (!video) return null;
    const sidecars = matchSidecars(listing.files).get(video.rel) || [];
    const embedded = db.prepare("SELECT * FROM subtitle_tracks WHERE item_id=? AND kind='embedded'").all(itemId).map(trackFromRow);
    const external = (await analyzeItem(r, video, sidecars, false)).tracks;
    const tracks = [...embedded, ...external];
    const analysis = {tracks, probeError: item.probe_error, status: computeStatus(tracks, item.probe_error && !embedded.length ? item.probe_error : null)};
    saveItem(r, video, item.dir, analysis, item.scan_id);
    return analysis.status;
  }

  function running() {
    return !!current;
  }

  function idle() {
    return current || Promise.resolve();
  }

  return {start, scanStatus, refreshItem, running, idle, root};
}

export function trackFromRow(t) {
  return {
    id: t.id, kind: t.kind, streamIndex: t.stream_index, relPath: t.rel_path, codec: t.codec, format: t.format, textBased: !!t.text_based,
    bitmap: !t.text_based, lang: t.lang, langSource: t.lang_source, confidence: t.confidence, uncertain: !!t.uncertain, title: t.title,
    forced: !!t.forced, sdh: !!t.sdh, isDefault: !!t.is_default, encoding: t.encoding, valid: !!t.valid, error: t.error,
  };
}
