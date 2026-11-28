import {createHash} from 'node:crypto';
import {PARSER_VERSION} from './subtitles.mjs';

const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');

export function createMemory(db, settings) {
  const enabled = () => settings.get('memory').enabled === true;

  function binder(snapshot, units, engine) {
    if (!enabled()) return null;
    const meta = hash({
      parser: PARSER_VERSION,
      source: snapshot.source,
      target: snapshot.target,
      provider: snapshot.provider,
      model: snapshot.model || '',
      prompt: snapshot.options?.prompt || '',
      options: snapshot.options || {},
      glossary: snapshot.glossary?.entries || [],
    });
    const index = new Map(units.map((u, i) => [u.id, i]));
    const keyFor = unit => {
      const i = index.get(unit.id);
      const context = units.slice(Math.max(0, i - engine.context), i).map(u => u.text);
      return hash({meta, context, text: unit.text});
    };
    return {
      lookup(unit) {
        const row = db.prepare('SELECT translation FROM translation_memory WHERE key=?').get(keyFor(unit));
        if (!row) return null;
        db.prepare('UPDATE translation_memory SET used=used+1 WHERE key=?').run(keyFor(unit));
        return row.translation;
      },
      store(unit, translation) {
        db.prepare('INSERT OR IGNORE INTO translation_memory(key, source, translation, created) VALUES(?,?,?,?)').run(keyFor(unit), unit.text, translation, Date.now());
      },
    };
  }

  function stats() {
    return {enabled: enabled(), ...db.prepare('SELECT count(*) AS entries, coalesce(sum(used),0) AS hits FROM translation_memory').get()};
  }

  function clear() {
    return db.prepare('DELETE FROM translation_memory').run().changes;
  }

  return {binder, stats, clear, enabled};
}
