import {fail} from './http.mjs';
import {makeName, normalizeNaming} from './naming.mjs';
import {ENGINE_DEFAULTS, ENGINE_LIMITS} from './engine.mjs';

const LANG = /^(auto|[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})?)$/;
const ENCODINGS = ['', 'windows-1250', 'iso-8859-2', 'windows-1252', 'windows-1251', 'windows-874', 'shift_jis', 'euc-kr', 'gbk', 'big5'];

export function createSettings(db, config) {
  const defaults = {
    general: {language: 'pl', theme: 'system', source: 'en', target: 'pl', suffix: '.PL', encoding: '', template: '', format: 'keep', bilingual: false},
    budget: {currency: 'EUR', job: 0, day: 0, month: 0, strict: false},
    limits: {dailyChars: config.defaults.dailyChars, retentionHours: config.defaults.retentionHours},
    engine: {...ENGINE_DEFAULTS},
    memory: {enabled: false},
  };

  const validators = {
    general(v) {
      if (!['pl', 'en'].includes(v.language)) throw fail(400, 'Invalid language');
      if (!['system', 'light', 'dark'].includes(v.theme)) throw fail(400, 'Invalid theme');
      if (!LANG.test(v.source) || !LANG.test(v.target) || v.target === 'auto') throw fail(400, 'Invalid language code');
      if (typeof v.suffix !== 'string') throw fail(400, 'Invalid suffix');
      try {
        const n = normalizeNaming(v);
        makeName({file: 'a.srt', suffix: v.suffix, template: n.template, format: n.format, lang: v.target});
      } catch (e) {
        throw fail(400, /template|format/.test(e.message) ? e.message : 'Invalid suffix');
      }
      if (typeof v.bilingual !== 'boolean') throw fail(400, 'Invalid bilingual setting');
      if (!ENCODINGS.includes(v.encoding)) throw fail(400, 'Invalid encoding');
    },
    limits(v) {
      if (!Number.isInteger(v.dailyChars) || v.dailyChars < 1 || v.dailyChars > 1e12) throw fail(400, 'Invalid daily limit');
      if (!Number.isInteger(v.retentionHours) || v.retentionHours < 1 || v.retentionHours > 24 * 365) throw fail(400, 'Invalid retention');
    },
    budget(v) {
      if (typeof v.currency !== 'string' || !/^[A-Z]{3}$/.test(v.currency)) throw fail(400, 'Invalid currency');
      for (const k of ['job', 'day', 'month']) if (typeof v[k] !== 'number' || !Number.isFinite(v[k]) || v[k] < 0 || v[k] > 1e6) throw fail(400, `Invalid ${k} budget`);
      if (typeof v.strict !== 'boolean') throw fail(400, 'Invalid strict setting');
    },
    memory(v) {
      if (typeof v.enabled !== 'boolean') throw fail(400, 'Invalid memory setting');
    },
    engine(v) {
      for (const [key, [min, max]] of Object.entries(ENGINE_LIMITS)) {
        if (!Number.isInteger(v[key]) || v[key] < min || v[key] > max) throw fail(400, `Invalid ${key}`);
      }
    },
  };

  function read(key) {
    const row = db.prepare('SELECT value FROM settings WHERE key=?').get(key);
    return row ? JSON.parse(row.value) : undefined;
  }

  function write(key, value) {
    db.prepare(`INSERT INTO settings(key,value,updated) VALUES(?,?,?)
      ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated=excluded.updated`).run(key, JSON.stringify(value), Date.now());
  }

  function get(section) {
    return {...defaults[section], ...(read(section) || {})};
  }

  function all() {
    return Object.fromEntries(Object.keys(defaults).map(k => [k, get(k)]));
  }

  function update(patch) {
    if (!patch || typeof patch !== 'object') throw fail(400, 'Invalid settings');
    const next = {};
    for (const [section, value] of Object.entries(patch)) {
      if (!defaults[section] || !value || typeof value !== 'object') throw fail(400, 'Unknown settings section');
      const merged = {...get(section)};
      for (const key of Object.keys(defaults[section])) if (key in value) merged[key] = value[key];
      validators[section](merged);
      next[section] = merged;
    }
    for (const [section, value] of Object.entries(next)) write(section, value);
    return all();
  }

  return {get, all, update, read, write};
}
