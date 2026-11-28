import {checkUrl} from './net.mjs';
import {newId} from './crypto.mjs';
import {fail} from './http.mjs';
import {providerTypes, envConnections, validateOptions} from './providers.mjs';

export function createConnections(db, sealer, settings) {
  function toPublic(row) {
    let keyHint = '';
    if (row.secret) {
      const key = sealer.unseal(row.secret);
      keyHint = key.length > 8 ? '••••' + key.slice(-4) : '••••';
    }
    return {
      id: row.id,
      name: row.name,
      type: row.type,
      kind: providerTypes[row.type]?.kind || 'mt',
      baseUrl: row.base_url || '',
      model: row.model || '',
      active: !!row.active,
      hasKey: !!row.secret,
      keyHint,
      source: row.source,
      options: row.options ? JSON.parse(row.options) : {},
      updated: row.updated,
    };
  }

  function validate(c) {
    const type = providerTypes[c.type];
    if (!type) throw fail(400, 'Unknown provider type');
    if (typeof c.name !== 'string' || !c.name.trim() || c.name.length > 60) throw fail(400, 'Name: 1-60 characters');
    let url;
    try {
      url = new URL(c.baseUrl);
    } catch {
      throw fail(400, 'Invalid base URL');
    }
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) throw fail(400, 'Invalid base URL');
    try {
      checkUrl(c.baseUrl);
    } catch (e) {
      throw fail(400, e.message);
    }
    if (type.kind === 'llm' && (typeof c.model !== 'string' || !c.model.trim() || c.model.length > 200)) throw fail(400, 'Model is required');
    if (typeof c.model === 'string' && c.model.length > 200) throw fail(400, 'Invalid model');
    if (type.keyRequired && !c.hasKey) throw fail(400, 'API key is required');
  }

  function options(type, input, fallback) {
    if (input === undefined) return fallback;
    try {
      return validateOptions(type, input);
    } catch (e) {
      throw fail(400, e.message);
    }
  }

  function list() {
    return db.prepare('SELECT * FROM provider_connections ORDER BY created').all().map(toPublic);
  }

  function row(id) {
    const r = db.prepare('SELECT * FROM provider_connections WHERE id=?').get(id);
    if (!r) throw fail(404, 'Not found');
    return r;
  }

  function create(input, source = 'ui') {
    const type = providerTypes[input?.type];
    const key = typeof input?.key === 'string' ? input.key.trim() : '';
    if (key.length > 4096) throw fail(400, 'API key too long');
    const c = {
      type: input?.type,
      name: typeof input?.name === 'string' ? input.name.trim() : type?.label,
      baseUrl: String(input?.baseUrl || type?.baseUrl || '').trim(),
      model: typeof input?.model === 'string' ? input.model.trim() : '',
      hasKey: !!key,
    };
    validate(c);
    const opts = options(c.type, input?.options, {...type.defaults});
    const id = newId();
    const now = Date.now();
    db.prepare(`INSERT INTO provider_connections(id,name,type,base_url,secret,model,active,source,created,updated,options)
      VALUES(?,?,?,?,?,?,?,?,?,?,?)`).run(id, c.name, c.type, c.baseUrl, key ? sealer.seal(key) : null, c.model, input?.active === false ? 0 : 1, source, now, now, JSON.stringify(opts));
    return toPublic(row(id));
  }

  function update(id, input) {
    const current = row(id);
    if (!input || typeof input !== 'object') throw fail(400, 'Invalid request');
    const key = typeof input.key === 'string' ? input.key.trim() : '';
    if (key.length > 4096) throw fail(400, 'API key too long');
    const secret = key ? sealer.seal(key) : input.clearKey === true ? null : current.secret;
    const c = {
      type: current.type,
      name: typeof input.name === 'string' ? input.name.trim() : current.name,
      baseUrl: typeof input.baseUrl === 'string' ? input.baseUrl.trim() : current.base_url,
      model: typeof input.model === 'string' ? input.model.trim() : current.model,
      hasKey: !!secret,
    };
    validate(c);
    const opts = options(c.type, input.options, current.options ? JSON.parse(current.options) : {});
    const active = typeof input.active === 'boolean' ? +input.active : current.active;
    db.prepare('UPDATE provider_connections SET name=?, base_url=?, secret=?, model=?, active=?, options=?, updated=? WHERE id=?')
      .run(c.name, c.baseUrl, secret, c.model, active, JSON.stringify(opts), Date.now(), id);
    return toPublic(row(id));
  }

  function remove(id) {
    row(id);
    const busy = db.prepare(`SELECT 1 FROM jobs j JOIN job_files f ON f.job=j.id
      WHERE j.connection_id=? AND f.state IN ('queued','running')`).get(id);
    if (busy) throw fail(409, 'Connection is used by queued jobs');
    db.prepare('DELETE FROM provider_connections WHERE id=?').run(id);
  }

  function resolve(id) {
    const r = row(id);
    return {
      id: r.id, name: r.name, type: r.type, baseUrl: r.base_url, model: r.model, active: !!r.active,
      options: r.options ? JSON.parse(r.options) : {}, key: r.secret ? sealer.unseal(r.secret) : '',
    };
  }

  function seedFromEnv(log = console.log) {
    if (settings.read('env_seeded')) return 0;
    let count = 0;
    for (const c of envConnections()) {
      try {
        create({...c, active: true}, 'env');
        count++;
      } catch (e) {
        log(`Skipped ${c.name} from env: ${e.message}`);
      }
    }
    settings.write('env_seeded', true);
    return count;
  }

  return {list, create, update, remove, resolve, seedFromEnv, toPublic};
}
