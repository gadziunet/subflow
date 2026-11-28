import {newId} from './crypto.mjs';
import {fail} from './http.mjs';
import {transaction} from './db.mjs';
import {translate, providerTypes} from './providers.mjs';
import {translateFile, outputName, countChars} from './subtitles.mjs';

const LANG = /^(auto|[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})?)$/;
const LEGACY_TYPES = {Google: 'google', DeepL: 'deepl', OpenAI: 'openai', Gemini: 'gemini', Scaleway: 'scaleway', LibreTranslate: 'libretranslate'};

const today = () => new Date().toISOString().slice(0, 10);
const extOf = name => name.split('.').at(-1).toLowerCase();

export function createQueue(db, {config, sealer, settings, connections, log = console.log}) {
  let working = false;

  function legacyConnection(job, settingsJson) {
    const type = LEGACY_TYPES[settingsJson.provider];
    if (!type) throw Error('Unknown provider in 1.x job');
    const env = process.env;
    const models = {openai: env.OPENAI_MODEL || 'gpt-4o-mini', gemini: env.GEMINI_MODEL || 'gemini-3.5-flash-lite', scaleway: env.SCALEWAY_MODEL || 'qwen3.8-27b'};
    const baseUrl = type === 'libretranslate' ? env.LIBRETRANSLATE_URL
      : type === 'scaleway' ? env.SCALEWAY_BASE_URL || providerTypes.scaleway.baseUrl
      : type === 'deepl' && env.DEEPL_FREE === 'false' ? 'https://api.deepl.com'
      : providerTypes[type].baseUrl;
    return {type, baseUrl, model: models[type] || '', key: job.secret ? sealer.unseal(job.secret) : ''};
  }

  function connectionFor(job) {
    const s = JSON.parse(job.settings);
    if (job.connection_id) {
      let conn;
      try {
        conn = connections.resolve(job.connection_id);
      } catch {
        throw Error('Provider connection was deleted');
      }
      return {...conn, model: s.model || conn.model};
    }
    return legacyConnection(job, s);
  }

  async function work() {
    if (working) return;
    working = true;
    try {
      const file = db.prepare(`SELECT f.*, j.settings, j.secret, j.uid, j.connection_id FROM job_files f JOIN jobs j ON j.id=f.job
        WHERE f.state='queued' AND j.cancelled=0 ORDER BY j.created, f.rowid LIMIT 1`).get();
      if (!file) return;
      db.prepare("UPDATE job_files SET state='running', error=NULL WHERE id=?").run(file.id);
      try {
        const s = JSON.parse(file.settings);
        const conn = connectionFor(file);
        const result = await translateFile(file.original, extOf(file.name), async texts => {
          if (db.prepare('SELECT cancelled FROM jobs WHERE id=?').get(file.job)?.cancelled) throw Error('Cancelled');
          return translate(conn, texts, s.source, s.target);
        }, p => db.prepare('UPDATE job_files SET progress=? WHERE id=?').run(p, file.id));
        transaction(db, () => {
          db.prepare("UPDATE job_files SET state='completed', result=?, progress=1 WHERE id=?").run(result, file.id);
          db.prepare(`INSERT INTO usage_events(created,day,uid,job,provider,model,chars,source) VALUES(?,?,?,?,?,?,?,'app')`)
            .run(Date.now(), today(), file.uid, file.job, conn.type, conn.model || null, file.chars ?? countChars(file.original, extOf(file.name)));
        });
      } catch (e) {
        const state = e.message === 'Cancelled' ? 'cancelled' : 'failed';
        db.prepare('UPDATE job_files SET state=?, error=? WHERE id=?').run(state, String(e.message).slice(0, 200), file.id);
      }
    } finally {
      working = false;
    }
  }

  function recover() {
    db.prepare(`UPDATE job_files SET state='cancelled' WHERE state IN ('queued','running') AND job IN (SELECT id FROM jobs WHERE cancelled=1)`).run();
    return db.prepare("UPDATE job_files SET state='queued', progress=0 WHERE state='running'").run().changes;
  }

  function cleanup(ownerId) {
    const hours = settings.get('limits').retentionHours;
    db.prepare(`DELETE FROM jobs WHERE uid=? AND created<? AND NOT EXISTS
      (SELECT 1 FROM job_files WHERE job=jobs.id AND state IN ('queued','running'))`).run(ownerId, Date.now() - hours * 3600000);
  }

  function start(ownerId) {
    recover();
    const timers = [
      setInterval(() => work().catch(e => log('Worker failure: ' + e.message)), 350),
      setInterval(() => {
        try {
          const owner = ownerId();
          if (owner) cleanup(owner);
        } catch (e) {
          log('Cleanup failure: ' + e.message);
        }
      }, 60000),
    ];
    timers.forEach(t => t.unref());
  }

  function usedToday(uid) {
    const used = db.prepare('SELECT coalesce(sum(chars),0) AS n FROM usage_events WHERE uid=? AND day=?').get(uid, today()).n;
    const pending = db.prepare(`SELECT coalesce(sum(coalesce(f.chars, length(f.original))),0) AS n FROM job_files f JOIN jobs j ON j.id=f.job
      WHERE j.uid=? AND f.state IN ('queued','running')`).get(uid).n;
    return used + pending;
  }

  function view(job) {
    return {
      id: job.id,
      created: job.created,
      settings: JSON.parse(job.settings),
      cancelled: !!job.cancelled,
      files: db.prepare('SELECT id, name, output, state, progress, error FROM job_files WHERE job=? ORDER BY rowid').all(job.id),
    };
  }

  function own(uid, id) {
    const job = db.prepare('SELECT * FROM jobs WHERE id=? AND uid=?').get(id, uid);
    if (!job) throw fail(404, 'Not found');
    return job;
  }

  function list(uid) {
    return db.prepare('SELECT * FROM jobs WHERE uid=? ORDER BY created DESC LIMIT 100').all(uid).map(view);
  }

  function create(uid, body) {
    const b = body || {};
    if (typeof b.connectionId !== 'string') throw fail(400, 'Choose a provider');
    let conn;
    try {
      conn = connections.resolve(b.connectionId);
    } catch {
      throw fail(400, 'Choose a provider');
    }
    if (!conn.active) throw fail(400, 'Provider is disabled');
    if (!LANG.test(b.source || '') || !LANG.test(b.target || '') || b.target === 'auto') throw fail(400, 'Invalid language');
    if (typeof b.suffix !== 'string') throw fail(400, 'Invalid suffix');
    if (!Array.isArray(b.files) || !b.files.length || b.files.length > config.maxFiles) throw fail(400, `1-${config.maxFiles} files`);
    if (db.prepare('SELECT count(*) AS n FROM jobs WHERE uid=?').get(uid).n >= 100) throw fail(400, 'Delete old jobs first');

    let total = 0;
    const items = b.files.map(f => {
      if (typeof f?.name !== 'string' || typeof f?.text !== 'string' || Buffer.byteLength(f.text) > config.maxFileBytes) throw fail(400, 'Invalid file');
      let output;
      let chars;
      try {
        output = outputName(f.name, b.suffix);
        chars = countChars(f.text, extOf(f.name));
      } catch (e) {
        throw fail(400, `${f.name}: ${e.message}`);
      }
      total += chars;
      return {name: f.name, text: f.text, output, chars};
    });
    const limit = settings.get('limits').dailyChars;
    if (usedToday(uid) + total > limit) throw fail(429, 'Daily character limit exceeded');

    const id = newId();
    const snapshot = {connectionId: conn.id, provider: conn.type, providerName: conn.name, model: conn.model, source: b.source, target: b.target, suffix: b.suffix};
    transaction(db, () => {
      db.prepare('INSERT INTO jobs(id,uid,created,settings,connection_id) VALUES(?,?,?,?,?)').run(id, uid, Date.now(), JSON.stringify(snapshot), conn.id);
      const insert = db.prepare('INSERT INTO job_files(id,job,name,original,output,chars) VALUES(?,?,?,?,?,?)');
      for (const f of items) insert.run(newId(), id, f.name, f.text, f.output, f.chars);
    });
    return {id};
  }

  function cancel(uid, id) {
    own(uid, id);
    db.prepare('UPDATE jobs SET cancelled=1 WHERE id=?').run(id);
    db.prepare("UPDATE job_files SET state='cancelled' WHERE job=? AND state='queued'").run(id);
  }

  function retry(uid, id) {
    own(uid, id);
    const pending = db.prepare(`SELECT coalesce(sum(coalesce(chars, length(original))),0) AS n FROM job_files
      WHERE job=? AND state IN ('failed','cancelled')`).get(id).n;
    if (usedToday(uid) + pending > settings.get('limits').dailyChars) throw fail(429, 'Daily character limit exceeded');
    db.prepare('UPDATE jobs SET cancelled=0 WHERE id=?').run(id);
    db.prepare("UPDATE job_files SET state='queued', error=NULL, progress=0 WHERE job=? AND state IN ('failed','cancelled')").run(id);
  }

  function remove(uid, id) {
    own(uid, id);
    if (db.prepare("SELECT 1 FROM job_files WHERE job=? AND state='running'").get(id)) throw fail(409, 'Cancel and wait for active file');
    db.prepare('DELETE FROM jobs WHERE id=?').run(id);
  }

  function getFile(uid, id, fileId) {
    own(uid, id);
    const f = db.prepare('SELECT * FROM job_files WHERE job=? AND id=?').get(id, fileId);
    if (!f) throw fail(404, 'Not found');
    return f;
  }

  function readFileResult(uid, id, fileId) {
    const f = getFile(uid, id, fileId);
    return {name: f.output, original: f.original, text: f.result, state: f.state};
  }

  function editFile(uid, id, fileId, text) {
    const f = getFile(uid, id, fileId);
    if (f.state !== 'completed' || typeof text !== 'string' || text.length > config.maxFileBytes) throw fail(400, 'Invalid edit');
    try {
      countChars(text, extOf(f.name));
    } catch (e) {
      throw fail(400, e.message);
    }
    db.prepare('UPDATE job_files SET result=? WHERE id=?').run(text, fileId);
  }

  function stats(uid) {
    return {
      today: db.prepare('SELECT coalesce(sum(chars),0) AS n FROM usage_events WHERE uid=? AND day=?').get(uid, today()).n,
      pending: usedToday(uid) - db.prepare('SELECT coalesce(sum(chars),0) AS n FROM usage_events WHERE uid=? AND day=?').get(uid, today()).n,
      limit: settings.get('limits').dailyChars,
    };
  }

  return {start, work, recover, cleanup, list, view, own, create, cancel, retry, remove, readFileResult, editFile, stats};
}
