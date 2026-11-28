import {readdirSync, statSync, createReadStream} from 'node:fs';
import {join} from 'node:path';
import {randomBytes, scryptSync, createCipheriv, createDecipheriv} from 'node:crypto';
import {backupDatabase, schemaVersion, transaction} from './db.mjs';
import {fail} from './http.mjs';
import {newId} from './crypto.mjs';
import {providerTypes, validateOptions} from './providers.mjs';
import {checkUrl} from './net.mjs';

const FORMAT = 'subflow-config';
const SECTIONS = ['general', 'limits', 'engine', 'memory', 'budget'];
const NAME = /^subflow-[A-Za-z0-9._-]+\.sqlite$/;

// Secrets in a config export are encrypted with a passphrase chosen by the owner (scrypt + AES-256-GCM),
// never with APP_SECRET, so the file can be restored on another instance.
function lock(text, passphrase) {
  const salt = randomBytes(16);
  const iv = randomBytes(12);
  const key = scryptSync(passphrase, salt, 32, {N: 2 ** 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024});
  const c = createCipheriv('aes-256-gcm', key, iv);
  const data = Buffer.concat([c.update(text, 'utf8'), c.final()]);
  return {kdf: 'scrypt', salt: salt.toString('base64'), iv: iv.toString('base64'), tag: c.getAuthTag().toString('base64'), data: data.toString('base64')};
}

function unlock(box, passphrase) {
  const key = scryptSync(passphrase, Buffer.from(box.salt, 'base64'), 32, {N: 2 ** 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024});
  const d = createDecipheriv('aes-256-gcm', key, Buffer.from(box.iv, 'base64'));
  d.setAuthTag(Buffer.from(box.tag, 'base64'));
  return Buffer.concat([d.update(Buffer.from(box.data, 'base64')), d.final()]).toString('utf8');
}

export function createBackup(db, {config, settings, sealer, glossaries, log = console.log}) {
  const dir = join(config.dataDir, 'backup');

  function list() {
    let names = [];
    try {
      names = readdirSync(dir).filter(n => NAME.test(n));
    } catch {
      return [];
    }
    return names.map(name => {
      const s = statSync(join(dir, name));
      return {name, size: s.size, created: s.mtimeMs};
    }).sort((a, b) => b.created - a.created);
  }

  function create() {
    const file = backupDatabase(db, config.dataDir, 'manual');
    log('Manual database backup created');
    return list().find(b => file.endsWith(b.name));
  }

  function open(name) {
    if (typeof name !== 'string' || !NAME.test(name) || !list().some(b => b.name === name)) throw fail(404, 'Not found');
    const path = join(dir, name);
    return {name, size: statSync(path).size, stream: () => createReadStream(path)};
  }

  function exportConfig({includeSecrets = false, passphrase = ''} = {}) {
    if (includeSecrets && (typeof passphrase !== 'string' || passphrase.length < 12)) throw fail(400, 'Passphrase: at least 12 characters');
    const secret = sealed => (includeSecrets && sealed ? lock(sealer.unseal(sealed), passphrase) : null);
    const emby = settings.read('emby_config') || null;
    return {
      format: FORMAT, version: 1, schema: schemaVersion(db), app: config.version, created: new Date().toISOString(), secrets: includeSecrets,
      settings: Object.fromEntries(SECTIONS.map(s => [s, settings.get(s)])),
      connections: db.prepare('SELECT * FROM provider_connections ORDER BY created').all().map(c => ({
        id: c.id, name: c.name, type: c.type, baseUrl: c.base_url, model: c.model, active: !!c.active, options: c.options ? JSON.parse(c.options) : {},
        key: secret(c.secret),
      })),
      profiles: db.prepare('SELECT * FROM translation_profiles ORDER BY created').all().map(p => ({
        id: p.id, name: p.name, connectionId: p.connection_id, model: p.model, source: p.source, target: p.target, suffix: p.suffix,
        naming: p.naming ? JSON.parse(p.naming) : null, options: p.options ? JSON.parse(p.options) : {}, engine: p.engine ? JSON.parse(p.engine) : {}, glossaryId: p.glossary_id,
      })),
      glossaries: glossaries.list().map(g => {
        const full = glossaries.get(g.id);
        return {id: full.id, name: full.name, notes: full.notes, entries: full.entries.map(({id: _, ...e}) => e)};
      }),
      prices: db.prepare('SELECT provider, model, unit, input, output, currency, updated FROM model_prices ORDER BY provider, model').all(),
      emby: emby ? {...emby, key: secret(emby.key)} : null,
    };
  }

  function check(cond, message) {
    if (!cond) throw fail(400, 'Invalid config file: ' + message);
  }

  function importConfig(input, {passphrase = ''} = {}) {
    const d = input;
    check(d && d.format === FORMAT && d.version === 1, 'not a SubFlow config export');
    check(Number.isInteger(d.schema) && d.schema <= schemaVersion(db), 'made by a newer SubFlow version');
    for (const k of ['connections', 'profiles', 'glossaries', 'prices']) check(Array.isArray(d[k]) && d[k].length <= 500, k);
    const id = v => typeof v === 'string' && /^[a-f0-9]{8,64}$/.test(v);
    const open = box => {
      if (!box) return null;
      check(typeof passphrase === 'string' && passphrase.length >= 12, 'this file contains encrypted keys, enter the passphrase');
      try {
        return unlock(box, passphrase);
      } catch {
        throw fail(400, 'Wrong passphrase');
      }
    };
    // Validate and decrypt everything first; write only when the whole file is valid.
    const connections = d.connections.map(c => {
      check(id(c.id) && providerTypes[c.type] && typeof c.name === 'string' && c.name.trim() && c.name.length <= 60, 'connection');
      try {
        checkUrl(c.baseUrl);
      } catch (e) {
        throw fail(400, `${c.name}: ${e.message}`);
      }
      let options;
      try {
        options = validateOptions(c.type, c.options || {});
      } catch (e) {
        throw fail(400, `${c.name}: ${e.message}`);
      }
      return {...c, options, key: open(c.key)};
    });
    const connIds = new Set([...connections.map(c => c.id), ...db.prepare('SELECT id FROM provider_connections').all().map(r => r.id)]);
    const glossaryIds = new Set([...d.glossaries.map(g => g.id), ...glossaries.list().map(g => g.id)]);
    for (const g of d.glossaries) check(id(g.id) && typeof g.name === 'string' && g.name.trim() && Array.isArray(g.entries) && g.entries.length <= 500, 'glossary');
    for (const p of d.profiles) check(id(p.id) && typeof p.name === 'string' && connIds.has(p.connectionId) && (!p.glossaryId || glossaryIds.has(p.glossaryId)), 'profile');
    for (const p of d.prices) check(providerTypes[p.provider] && Number.isFinite(p.input) && Number.isFinite(p.output) && /^[A-Z]{3}$/.test(p.currency), 'price');
    if (d.emby) {
      check(typeof d.emby === 'object' && typeof (d.emby.url ?? '') === 'string', 'emby');
      if (d.emby.url) {
        try {
          checkUrl(d.emby.url);
        } catch (e) {
          throw fail(400, 'Emby: ' + e.message);
        }
      }
    }
    const embyKey = d.emby ? open(d.emby.key) : null;

    return transaction(db, () => {
      if (d.settings && typeof d.settings === 'object') {
        settings.update(Object.fromEntries(Object.entries(d.settings).filter(([k]) => SECTIONS.includes(k))));
      }
      const now = Date.now();
      for (const c of connections) {
        const current = db.prepare('SELECT secret FROM provider_connections WHERE id=?').get(c.id);
        const secret = c.key ? sealer.seal(c.key) : current?.secret ?? null;
        const active = c.active && (secret || !providerTypes[c.type].keyRequired) ? 1 : 0;
        db.prepare(`INSERT INTO provider_connections(id, name, type, base_url, secret, model, active, source, created, updated, options) VALUES(?,?,?,?,?,?,?,'import',?,?,?)
          ON CONFLICT(id) DO UPDATE SET name=excluded.name, type=excluded.type, base_url=excluded.base_url, secret=excluded.secret, model=excluded.model,
          active=excluded.active, updated=excluded.updated, options=excluded.options`)
          .run(c.id, c.name.trim(), c.type, c.baseUrl, secret, c.model || null, active, now, now, JSON.stringify(c.options));
      }
      for (const g of d.glossaries) {
        db.prepare(`INSERT INTO glossaries(id, name, notes, created, updated) VALUES(?,?,?,?,?)
          ON CONFLICT(id) DO UPDATE SET name=excluded.name, notes=excluded.notes, updated=excluded.updated`).run(g.id, g.name.trim().slice(0, 60), String(g.notes || '').slice(0, 500), now, now);
        db.prepare('DELETE FROM glossary_entries WHERE glossary_id=?').run(g.id);
        for (const e of g.entries) {
          glossaries.addEntry(g.id, e);
        }
      }
      for (const p of d.profiles) {
        db.prepare(`INSERT INTO translation_profiles(id, name, connection_id, model, source, target, suffix, naming, options, engine, glossary_id, created, updated)
          VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name, connection_id=excluded.connection_id, model=excluded.model,
          source=excluded.source, target=excluded.target, suffix=excluded.suffix, naming=excluded.naming, options=excluded.options, engine=excluded.engine,
          glossary_id=excluded.glossary_id, updated=excluded.updated`)
          .run(p.id, p.name.slice(0, 60), p.connectionId, p.model || '', p.source || 'en', p.target || 'pl', p.suffix || '.pl',
            JSON.stringify(p.naming || null), JSON.stringify(p.options || {}), JSON.stringify(p.engine || {}), p.glossaryId || null, now, now);
      }
      for (const p of d.prices) {
        db.prepare(`INSERT INTO model_prices(id, provider, model, unit, input, output, currency, updated) VALUES(?,?,?,?,?,?,?,?)
          ON CONFLICT(provider, model) DO UPDATE SET unit=excluded.unit, input=excluded.input, output=excluded.output, currency=excluded.currency, updated=excluded.updated`)
          .run(newId(), p.provider, p.model || '', p.unit === 'char' ? 'char' : 'token', p.input, p.output, p.currency, p.updated || now);
      }
      if (d.emby && typeof d.emby === 'object') {
        const current = settings.read('emby_config') || {};
        const map = d.emby.pathMap && typeof d.emby.pathMap === 'object' ? Object.fromEntries(Object.entries(d.emby.pathMap)
          .filter(([k, v]) => typeof k === 'string' && typeof v === 'string' && v.length <= 500).slice(0, 50)) : {};
        settings.write('emby_config', {
          url: String(d.emby.url || '').replace(/\/+$/, ''), mode: d.emby.mode === 'full' ? 'full' : 'path', refreshAfterSave: !!d.emby.refreshAfterSave, pathMap: map,
          key: embyKey ? sealer.seal(embyKey) : current.key || null, enabled: !!d.emby.enabled && !!(embyKey || current.key),
        });
      }
      return {connections: connections.length, profiles: d.profiles.length, glossaries: d.glossaries.length, prices: d.prices.length,
        keys: connections.filter(c => c.key).length + (embyKey ? 1 : 0)};
    });
  }

  return {list, create, open, exportConfig, importConfig};
}
