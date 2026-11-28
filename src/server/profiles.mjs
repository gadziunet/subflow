import {newId} from './crypto.mjs';
import {fail} from './http.mjs';
import {outputName} from './subtitles.mjs';
import {validateOptions} from './providers.mjs';
import {ENGINE_LIMITS} from './engine.mjs';

const LANG = /^(auto|[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})?)$/;

export const PRESETS = [
  {key: 'economy', engine: {batchSize: 120, batchChars: 9000, context: 5, retries: 2}, options: {temperature: 0.2}},
  {key: 'standard', engine: {batchSize: 80, batchChars: 6000, context: 10, retries: 3}, options: {temperature: 0.2}},
  {key: 'quality', engine: {batchSize: 40, batchChars: 4000, context: 20, retries: 4}, options: {temperature: 0.1}},
];

export function createProfiles(db, {connections, glossaries}) {
  function view(p) {
    return {
      id: p.id, name: p.name, connectionId: p.connection_id, model: p.model || '', source: p.source, target: p.target, suffix: p.suffix,
      options: p.options ? JSON.parse(p.options) : {}, engine: p.engine ? JSON.parse(p.engine) : {}, glossaryId: p.glossary_id || null, updated: p.updated,
    };
  }

  function row(id) {
    const p = db.prepare('SELECT * FROM translation_profiles WHERE id=?').get(id);
    if (!p) throw fail(404, 'Not found');
    return p;
  }

  function clean(input, current) {
    const b = {...(current || {}), ...(input || {})};
    if (typeof b.name !== 'string' || !b.name.trim() || b.name.length > 60) throw fail(400, 'Name: 1-60 characters');
    let conn;
    try {
      conn = connections.resolve(b.connectionId);
    } catch {
      throw fail(400, 'Choose a provider');
    }
    if (typeof b.model !== 'string' || b.model.length > 200) throw fail(400, 'Invalid model');
    if (!LANG.test(b.source || '') || !LANG.test(b.target || '') || b.target === 'auto') throw fail(400, 'Invalid language');
    try {
      outputName('a.srt', b.suffix || '');
    } catch {
      throw fail(400, 'Invalid suffix');
    }
    let options;
    try {
      options = validateOptions(conn.type, b.options || {});
    } catch (e) {
      throw fail(400, e.message);
    }
    const engine = {};
    for (const [key, [min, max]] of Object.entries(ENGINE_LIMITS)) {
      const v = b.engine?.[key];
      if (v === undefined || v === null || v === '') continue;
      const n = Number(v);
      if (!Number.isInteger(n) || n < min || n > max) throw fail(400, `Invalid ${key}`);
      engine[key] = n;
    }
    if (b.glossaryId) glossaries.get(b.glossaryId);
    return {name: b.name.trim(), connectionId: conn.id, model: b.model.trim(), source: b.source, target: b.target, suffix: b.suffix, options, engine, glossaryId: b.glossaryId || null};
  }

  function list() {
    return db.prepare('SELECT * FROM translation_profiles ORDER BY name COLLATE NOCASE').all().map(view);
  }

  function get(id) {
    return view(row(id));
  }

  function create(input) {
    const p = clean(input);
    const id = newId();
    db.prepare(`INSERT INTO translation_profiles(id, name, connection_id, model, source, target, suffix, options, engine, glossary_id, created, updated)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`).run(id, p.name, p.connectionId, p.model, p.source, p.target, p.suffix, JSON.stringify(p.options), JSON.stringify(p.engine), p.glossaryId, Date.now(), Date.now());
    return get(id);
  }

  function update(id, input) {
    const current = get(id);
    const p = clean(input, current);
    db.prepare(`UPDATE translation_profiles SET name=?, connection_id=?, model=?, source=?, target=?, suffix=?, options=?, engine=?, glossary_id=?, updated=? WHERE id=?`)
      .run(p.name, p.connectionId, p.model, p.source, p.target, p.suffix, JSON.stringify(p.options), JSON.stringify(p.engine), p.glossaryId, Date.now(), id);
    return get(id);
  }

  function remove(id) {
    row(id);
    db.prepare('DELETE FROM translation_profiles WHERE id=?').run(id);
  }

  return {list, get, create, update, remove, presets: () => PRESETS};
}
