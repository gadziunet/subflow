import {newId} from './crypto.mjs';
import {fail} from './http.mjs';
import {transaction} from './db.mjs';
import {parseCsv, toCsv, unsafePrefix} from './csv.mjs';

const KINDS = ['character', 'term'];
const GENDERS = ['', 'm', 'f', 'n', 'x'];
const MAX_ENTRIES = 500;

const str = (v, max, name, required = false) => {
  if (v === undefined || v === null) v = '';
  if (typeof v !== 'string' || v.length > max) throw fail(400, `Invalid ${name}`);
  const t = v.trim();
  if (required && !t) throw fail(400, `Invalid ${name}`);
  return t;
};

export function relevantEntries(entries, texts) {
  if (!entries?.length) return [];
  const haystack = texts.join('\n').toLowerCase();
  return entries.filter(e => haystack.includes(e.term.toLowerCase()));
}

export function createGlossaries(db) {
  function entryView(e) {
    return {id: e.id, kind: e.kind, term: e.term, translation: e.translation || '', gender: e.gender || '', notes: e.notes || ''};
  }

  function list() {
    return db.prepare(`SELECT g.id, g.name, g.notes, g.updated, (SELECT count(*) FROM glossary_entries e WHERE e.glossary_id=g.id) AS entries
      FROM glossaries g ORDER BY g.name COLLATE NOCASE`).all();
  }

  function row(id) {
    const g = db.prepare('SELECT * FROM glossaries WHERE id=?').get(id);
    if (!g) throw fail(404, 'Not found');
    return g;
  }

  function get(id) {
    const g = row(id);
    return {id: g.id, name: g.name, notes: g.notes || '', updated: g.updated,
      entries: db.prepare('SELECT * FROM glossary_entries WHERE glossary_id=? ORDER BY kind, term COLLATE NOCASE').all(id).map(entryView)};
  }

  function create(input) {
    const name = str(input?.name, 80, 'name', true);
    const notes = str(input?.notes, 1000, 'notes');
    const id = newId();
    db.prepare('INSERT INTO glossaries(id, name, notes, created, updated) VALUES(?,?,?,?,?)').run(id, name, notes, Date.now(), Date.now());
    return get(id);
  }

  function update(id, input) {
    const g = row(id);
    const name = input?.name !== undefined ? str(input.name, 80, 'name', true) : g.name;
    const notes = input?.notes !== undefined ? str(input.notes, 1000, 'notes') : g.notes;
    db.prepare('UPDATE glossaries SET name=?, notes=?, updated=? WHERE id=?').run(name, notes, Date.now(), id);
    return get(id);
  }

  function remove(id) {
    row(id);
    transaction(db, () => {
      db.prepare('UPDATE translation_profiles SET glossary_id=NULL WHERE glossary_id=?').run(id);
      db.prepare('DELETE FROM glossaries WHERE id=?').run(id);
    });
  }

  function cleanEntry(input) {
    const kind = KINDS.includes(input?.kind) ? input.kind : 'term';
    const gender = input?.gender ?? '';
    if (!GENDERS.includes(gender)) throw fail(400, 'Invalid gender');
    return {
      kind,
      term: str(input?.term, 100, 'term', true),
      translation: str(input?.translation, 100, 'translation'),
      gender: kind === 'character' ? gender : '',
      notes: str(input?.notes, 300, 'notes'),
    };
  }

  function addEntry(id, input) {
    row(id);
    if (db.prepare('SELECT count(*) AS n FROM glossary_entries WHERE glossary_id=?').get(id).n >= MAX_ENTRIES) throw fail(400, 'Glossary is full');
    const e = cleanEntry(input);
    db.prepare('INSERT INTO glossary_entries(id, glossary_id, kind, term, translation, gender, notes, created) VALUES(?,?,?,?,?,?,?,?)')
      .run(newId(), id, e.kind, e.term, e.translation, e.gender, e.notes, Date.now());
    db.prepare('UPDATE glossaries SET updated=? WHERE id=?').run(Date.now(), id);
    return get(id);
  }

  function updateEntry(id, entryId, input) {
    row(id);
    if (!db.prepare('SELECT 1 FROM glossary_entries WHERE id=? AND glossary_id=?').get(entryId, id)) throw fail(404, 'Not found');
    const e = cleanEntry(input);
    db.prepare('UPDATE glossary_entries SET kind=?, term=?, translation=?, gender=?, notes=? WHERE id=?').run(e.kind, e.term, e.translation, e.gender, e.notes, entryId);
    db.prepare('UPDATE glossaries SET updated=? WHERE id=?').run(Date.now(), id);
    return get(id);
  }

  function removeEntry(id, entryId) {
    row(id);
    db.prepare('DELETE FROM glossary_entries WHERE id=? AND glossary_id=?').run(entryId, id);
    db.prepare('UPDATE glossaries SET updated=? WHERE id=?').run(Date.now(), id);
    return get(id);
  }

  function snapshot(id) {
    if (!id) return null;
    const g = get(id);
    return {id: g.id, name: g.name, notes: g.notes, entries: g.entries.map(({id: _, ...rest}) => rest)};
  }

  const COLUMNS = ['kind', 'term', 'translation', 'gender', 'notes'];
  const ALIASES = {rodzaj: 'kind', typ: 'kind', termin: 'term', 'oryginał': 'term', 'tłumaczenie': 'translation', 'płeć': 'gender', uwagi: 'notes'};

  function exportCsv(id) {
    const g = get(id);
    return {name: g.name, text: toCsv([COLUMNS, ...g.entries.map(e => COLUMNS.map(c => e[c]))])};
  }

  function importCsv(id, text, {replace = false} = {}) {
    row(id);
    if (typeof text !== 'string' || !text.trim() || text.length > 512 * 1024) throw fail(400, 'Invalid CSV');
    let rows;
    try {
      rows = parseCsv(text).rows;
    } catch (e) {
      throw fail(400, e.message);
    }
    const header = (rows.shift() || []).map(h => h.trim().toLowerCase()).map(h => ALIASES[h] || h);
    if (!header.includes('term')) throw fail(400, 'CSV header must contain a "term" column');
    const unknown = header.filter(h => h && !COLUMNS.includes(h));
    if (unknown.length) throw fail(400, 'Unknown CSV columns: ' + unknown.join(', '));
    const errors = [];
    const parsed = [];
    rows.forEach((cells, i) => {
      const input = Object.fromEntries(header.map((h, k) => [h, unsafePrefix((cells[k] ?? '').trim())]));
      if (input.kind) input.kind = {postać: 'character', postac: 'character', termin: 'term'}[input.kind.toLowerCase()] || input.kind.toLowerCase();
      if (input.gender) input.gender = input.gender.toLowerCase();
      try {
        parsed.push(cleanEntry(input));
      } catch (e) {
        errors.push({line: i + 2, error: e.message});
      }
    });
    if (errors.length) throw Object.assign(fail(400, `CSV has ${errors.length} invalid rows (first: line ${errors[0].line}, ${errors[0].error})`), {errors: errors.slice(0, 20)});
    return transaction(db, () => {
      if (replace) db.prepare('DELETE FROM glossary_entries WHERE glossary_id=?').run(id);
      let added = 0;
      let updated = 0;
      const find = db.prepare('SELECT id, translation, gender, notes FROM glossary_entries WHERE glossary_id=? AND kind=? AND lower(term)=lower(?)');
      for (const e of parsed) {
        const existing = find.get(id, e.kind, e.term);
        if (existing) {
          const keep = c => (header.includes(c) ? e[c] : existing[c]);
          db.prepare('UPDATE glossary_entries SET translation=?, gender=?, notes=? WHERE id=?').run(keep('translation'), keep('gender'), keep('notes'), existing.id);
          updated++;
        } else {
          db.prepare('INSERT INTO glossary_entries(id, glossary_id, kind, term, translation, gender, notes, created) VALUES(?,?,?,?,?,?,?,?)')
            .run(newId(), id, e.kind, e.term, e.translation, e.gender, e.notes, Date.now());
          added++;
        }
      }
      if (db.prepare('SELECT count(*) AS n FROM glossary_entries WHERE glossary_id=?').get(id).n > MAX_ENTRIES) throw fail(400, `Glossary is full (max ${MAX_ENTRIES})`);
      db.prepare('UPDATE glossaries SET updated=? WHERE id=?').run(Date.now(), id);
      return {added, updated, glossary: get(id)};
    });
  }

  return {list, get, create, update, remove, addEntry, updateEntry, removeEntry, snapshot, exportCsv, importCsv};
}
