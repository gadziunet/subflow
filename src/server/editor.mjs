import {newId} from './crypto.mjs';
import {fail} from './http.mjs';
import {transaction} from './db.mjs';
import {parse, unitRaw, unitTiming, applyRawEdits, checkStructure} from './subtitles.mjs';

const MAX_VERSIONS = 20;
const extOf = name => name.split('.').at(-1).toLowerCase();

export function createEditor(db, {queue, config}) {
  function file(uid, jobId, fileId) {
    queue.own(uid, jobId);
    const f = db.prepare('SELECT * FROM job_files WHERE job=? AND id=?').get(jobId, fileId);
    if (!f) throw fail(404, 'Not found');
    if (f.state !== 'completed' || typeof f.result !== 'string') throw fail(400, 'File is not translated yet');
    return f;
  }

  function units(uid, jobId, fileId) {
    const f = file(uid, jobId, fileId);
    const ext = extOf(f.name);
    const a = parse(f.original, ext);
    let b;
    try {
      b = parse(f.result, ext);
    } catch {
      b = null;
    }
    const base = {name: f.output, ext, versions: versionCount(f.id)};
    if (!b || b.units.length !== a.units.length) return {...base, mode: 'raw', text: f.result, original: f.original};
    const check = checkStructure(f.original, f.result, ext);
    return {
      ...base,
      mode: 'units',
      tagWarnings: check.tagWarnings,
      units: a.units.map((u, i) => ({id: u.id, time: unitTiming(a, u), original: unitRaw(a, u), translation: unitRaw(b, b.units[i])})),
    };
  }

  function versionCount(fileId) {
    return db.prepare('SELECT count(*) AS n FROM file_versions WHERE file_id=?').get(fileId).n;
  }

  function saveVersion(f, note) {
    db.prepare('INSERT INTO file_versions(id, file_id, created, note, text) VALUES(?,?,?,?,?)').run(newId(), f.id, Date.now(), note || null, f.result);
    const old = db.prepare('SELECT id FROM file_versions WHERE file_id=? ORDER BY created DESC, rowid DESC LIMIT -1 OFFSET ?').all(f.id, MAX_VERSIONS);
    for (const v of old) db.prepare('DELETE FROM file_versions WHERE id=?').run(v.id);
  }

  function store(f, text, note) {
    const ext = extOf(f.name);
    if (typeof text !== 'string' || text.length > Math.max(config.maxFileBytes, 2 * 1024 * 1024)) throw fail(400, 'Invalid edit');
    const check = checkStructure(f.original, text, ext);
    if (!check.ok) throw fail(400, check.error);
    if (text === f.result) return {ok: true, unchanged: true, tagWarnings: check.tagWarnings};
    transaction(db, () => {
      saveVersion(f, note);
      db.prepare('UPDATE job_files SET result=? WHERE id=?').run(text, f.id);
    });
    return {ok: true, tagWarnings: check.tagWarnings};
  }

  function saveUnits(uid, jobId, fileId, changes) {
    const f = file(uid, jobId, fileId);
    if (!changes || typeof changes !== 'object' || Array.isArray(changes)) throw fail(400, 'Invalid edit');
    const parsed = parse(f.result, extOf(f.name));
    const originalIds = parse(f.original, extOf(f.name)).units.map(u => u.id);
    if (originalIds.length !== parsed.units.length) throw fail(400, 'Use the full text editor for this file');
    let text;
    try {
      text = applyRawEdits(parsed, changes);
    } catch (e) {
      throw fail(400, e.message);
    }
    return store(f, text, 'edit');
  }

  function saveRaw(uid, jobId, fileId, text) {
    return store(file(uid, jobId, fileId), text, 'edit');
  }

  function versions(uid, jobId, fileId) {
    const f = file(uid, jobId, fileId);
    return db.prepare('SELECT id, created, note, length(text) AS size FROM file_versions WHERE file_id=? ORDER BY created DESC, rowid DESC').all(f.id);
  }

  function restore(uid, jobId, fileId, versionId) {
    const f = file(uid, jobId, fileId);
    const v = db.prepare('SELECT * FROM file_versions WHERE id=? AND file_id=?').get(versionId, f.id);
    if (!v) throw fail(404, 'Not found');
    return store(f, v.text, 'restore');
  }

  return {units, saveUnits, saveRaw, versions, restore};
}
