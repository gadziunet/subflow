import {newId} from './crypto.mjs';
import {fail} from './http.mjs';
import {transaction} from './db.mjs';
import {translateBatch, providerTypes} from './providers.mjs';
import {parse, rebuild, verifyRebuilt, countChars} from './subtitles.mjs';
import {makeName, normalizeNaming, validateFileName} from './naming.mjs';
import {exportText} from './convert.mjs';
import {translateUnits, planBatches, StopError} from './engine.mjs';
import {relevantEntries} from './glossaries.mjs';

const LANG = /^(auto|[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})?)$/;
const LEGACY_TYPES = {Google: 'google', DeepL: 'deepl', OpenAI: 'openai', Gemini: 'gemini', Scaleway: 'scaleway', LibreTranslate: 'libretranslate'};
const extOf = name => name.split('.').at(-1).toLowerCase();

export function createQueue(db, {config, sealer, settings, connections, usage, log = console.log, sleep, afterComplete = async () => {}, profiles = null, glossaries = null, memory = null, budget = null, events = null}) {
  const running = new Set();
  const hooks = {afterComplete};

  function legacyConnection(job, snapshot) {
    const type = LEGACY_TYPES[snapshot.provider];
    if (!type) throw Error('Unknown provider in 1.x job');
    const env = process.env;
    const models = {openai: env.OPENAI_MODEL || 'gpt-4o-mini', gemini: env.GEMINI_MODEL || 'gemini-3.5-flash-lite', scaleway: env.SCALEWAY_MODEL || 'qwen3.8-27b'};
    const baseUrl = type === 'libretranslate' ? env.LIBRETRANSLATE_URL
      : type === 'scaleway' ? env.SCALEWAY_BASE_URL || providerTypes.scaleway.baseUrl
      : type === 'deepl' && env.DEEPL_FREE === 'false' ? 'https://api.deepl.com'
      : providerTypes[type].baseUrl;
    return {type, baseUrl, model: models[type] || '', key: job.secret ? sealer.unseal(job.secret) : '', options: {...providerTypes[type].defaults}};
  }

  function connectionFor(job, snapshot) {
    if (!job.connection_id) return legacyConnection(job, snapshot);
    let conn;
    try {
      conn = connections.resolve(job.connection_id);
    } catch {
      throw Error('Provider connection was deleted');
    }
    return {...conn, model: snapshot.model ?? conn.model, options: snapshot.options ?? conn.options};
  }

  function stopReason(jobId) {
    const job = db.prepare('SELECT cancelled, paused FROM jobs WHERE id=?').get(jobId);
    if (!job || job.cancelled) return 'cancelled';
    if (job.paused) return 'paused';
    return null;
  }

  async function processFile(file) {
    const snapshot = JSON.parse(file.settings);
    const ext = extOf(file.name);
    let slot = null;
    try {
      const conn = connectionFor(file, snapshot);
      const kind = providerTypes[conn.type]?.kind;
      const engine = {...settings.get('engine'), ...(snapshot.engine || {})};
      const parsed = parse(file.original, ext);
      let plan = file.plan ? JSON.parse(file.plan) : null;
      if (!plan) {
        plan = planBatches(parsed.units, engine);
        db.prepare('UPDATE job_files SET plan=?, units_total=? WHERE id=?').run(JSON.stringify(plan), parsed.units.length, file.id);
      }
      const translations = await translateUnits({
        units: parsed.units,
        plan,
        engine,
        sleep,
        memory: memory?.binder(snapshot, parsed.units, engine) || null,
        call: req => {
          slot = budget?.reserve({
            uid: file.uid, job: file.job, provider: conn.type, model: conn.model || null, kind, units: req.items.length,
            chars: req.items.reduce((n, i) => n + i.text.length, 0),
            contextChars: req.context.reduce((n, c) => n + c.source.length + (c.translation || '').length, 0),
          }) || null;
          const glossary = kind === 'llm'
            ? relevantEntries(snapshot.glossary?.entries, [...req.items.map(i => i.text), ...req.context.map(c => c.source)])
              .map(({kind, term, translation, gender, notes}) => ({term, translation, ...(kind === 'character' && gender ? {gender} : {}), ...(notes ? {notes} : {})}))
            : [];
          return translateBatch(conn, conn.options, {...req, glossary, source: snapshot.source, target: snapshot.target});
        },
        onCall: ({usage: u, ok, acceptedChars}) => {
          usage.record({uid: file.uid, job: file.job, provider: conn.type, model: conn.model || null, ok, chars: acceptedChars, usage: u, estimate: slot?.amount ?? null});
          budget?.release(slot);
          slot = null;
        },
        loadBatch: idx => {
          const row = db.prepare('SELECT result FROM job_batches WHERE file_id=? AND idx=?').get(file.id, idx);
          return row ? JSON.parse(row.result) : null;
        },
        saveBatch: (idx, result, meta) => {
          db.prepare('INSERT OR REPLACE INTO job_batches(file_id, idx, result, calls, updated) VALUES(?,?,?,?,?)')
            .run(file.id, idx, JSON.stringify(result), meta.calls, Date.now());
        },
        shouldStop: () => stopReason(file.job),
        onProgress: (done, total) => {
          db.prepare('UPDATE job_files SET units_done=?, progress=? WHERE id=?').run(done, done / total, file.id);
          events?.emit(file.uid, 'jobs', {id: file.job});
        },
      });
      const result = rebuild(parsed, translations);
      verifyRebuilt(file.original, result, ext);
      db.prepare("UPDATE job_files SET state='completed', result=?, progress=1, error=NULL WHERE id=?").run(result, file.id);
      try {
        await hooks.afterComplete(file, exportText({name: file.name, original: file.original, result}, snapshot));
      } catch (e) {
        db.prepare("UPDATE job_files SET write_state='error', write_error=? WHERE id=?").run(String(e.message).slice(0, 200), file.id);
      }
    } catch (e) {
      if (e instanceof StopError && e.reason === 'budget') {
        db.prepare("UPDATE job_files SET state='queued' WHERE id=?").run(file.id);
        db.prepare('UPDATE jobs SET paused=1, pause_reason=? WHERE id=? AND cancelled=0').run(e.code, file.job);
      } else if (e instanceof StopError) {
        db.prepare('UPDATE job_files SET state=? WHERE id=?').run(e.reason === 'paused' ? 'queued' : 'cancelled', file.id);
      } else {
        db.prepare("UPDATE job_files SET state='failed', error=? WHERE id=?").run(String(e.message).slice(0, 200), file.id);
      }
    } finally {
      budget?.release(slot);
      events?.emit(file.uid, 'jobs', {id: file.job});
    }
  }

  function tick() {
    const max = settings.get('engine').concurrency;
    if (running.size >= max) return;
    const candidates = db.prepare(`SELECT f.*, j.settings, j.secret, j.uid, j.connection_id FROM job_files f JOIN jobs j ON j.id=f.job
      WHERE f.state='queued' AND j.cancelled=0 AND j.paused=0 ORDER BY j.created, f.rowid LIMIT ?`).all(max + running.size);
    for (const file of candidates) {
      if (running.size >= max) break;
      if (running.has(file.id)) continue;
      running.add(file.id);
      db.prepare("UPDATE job_files SET state='running', error=NULL WHERE id=?").run(file.id);
      events?.emit(file.uid, 'jobs', {id: file.job});
      processFile(file)
        .catch(e => log('Worker failure: ' + e.message))
        .finally(() => running.delete(file.id));
    }
  }

  function recover() {
    db.prepare(`UPDATE job_files SET state='cancelled' WHERE state IN ('queued','running') AND job IN (SELECT id FROM jobs WHERE cancelled=1)`).run();
    return db.prepare("UPDATE job_files SET state='queued' WHERE state='running'").run().changes;
  }

  function cleanup(ownerId) {
    const hours = settings.get('limits').retentionHours;
    db.prepare(`DELETE FROM jobs WHERE uid=? AND created<? AND NOT EXISTS
      (SELECT 1 FROM job_files WHERE job=jobs.id AND state IN ('queued','running'))`).run(ownerId, Date.now() - hours * 3600000);
  }

  function start(ownerId) {
    recover();
    const timers = [
      setInterval(() => {
        try {
          tick();
        } catch (e) {
          log('Worker failure: ' + e.message);
        }
      }, 300),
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

  function view(job) {
    return {
      id: job.id,
      created: job.created,
      settings: JSON.parse(job.settings),
      cancelled: !!job.cancelled,
      paused: !!job.paused,
      pauseReason: job.pause_reason || null,
      files: db.prepare(`SELECT id, name, output, state, progress, error, units_done AS unitsDone, units_total AS unitsTotal,
        target_rel AS targetRel, write_state AS writeState, write_error AS writeError FROM job_files WHERE job=? ORDER BY rowid`).all(job.id),
      cost: db.prepare('SELECT sum(cost) AS cost, max(currency) AS currency, sum(input_tokens) AS input, sum(output_tokens) AS output, sum(cost_estimated) AS estimated FROM usage_events WHERE job=?').get(job.id),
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

  function createJob(uid, body, {maxBytes = config.maxFileBytes} = {}) {
    let b = {...(body || {})};
    let profile = null;
    if (typeof b.profileId === 'string' && b.profileId && profiles) {
      try {
        profile = profiles.get(b.profileId);
      } catch {
        throw fail(400, 'Unknown profile');
      }
      b = {...b, connectionId: profile.connectionId, source: b.source || profile.source, target: b.target || profile.target,
        suffix: typeof b.suffix === 'string' ? b.suffix : profile.suffix, glossaryId: b.glossaryId ?? profile.glossaryId,
        naming: b.naming ?? profile.naming};
    }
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
    let naming;
    try {
      naming = normalizeNaming(b.naming);
    } catch (e) {
      throw fail(400, e.message);
    }
    if (!Array.isArray(b.files) || !b.files.length || b.files.length > config.maxFiles) throw fail(400, `1-${config.maxFiles} files`);
    if (db.prepare('SELECT count(*) AS n FROM jobs WHERE uid=?').get(uid).n >= 100) throw fail(400, 'Delete old jobs first');

    let total = 0;
    const seen = new Set();
    const items = b.files.map(f => {
      if (typeof f?.name !== 'string' || typeof f?.text !== 'string' || Buffer.byteLength(f.text) > maxBytes) throw fail(400, 'Invalid file');
      let output;
      let chars;
      try {
        if (!/\.(srt|ass|ssa|vtt)$/i.test(f.name) || /[\\/\x00-\x1f]/.test(f.name)) throw Error('Invalid filename');
        if (f.media) output = f.output;
        else if (typeof f.output === 'string' && f.output) {
          output = validateFileName(f.output.trim());
          const want = naming.format === 'keep' ? extOf(f.name) : naming.format;
          if (extOf(output) !== want) throw Error(`Output name must end with .${want}`);
        } else output = makeName({file: f.name, suffix: b.suffix, template: naming.template, format: naming.format, lang: b.target, source: b.source, engine: conn.type});
        chars = countChars(f.text, extOf(f.name));
      } catch (e) {
        throw fail(400, `${f.name}: ${e.message}`);
      }
      const key = (f.media ? `${f.media.rootId}/${f.media.targetRel}` : output).toLowerCase();
      if (seen.has(key)) throw fail(400, `${f.name}: Duplicate output name ${output}`);
      seen.add(key);
      total += chars;
      return {name: f.name, text: f.text, output, chars, media: f.media || null};
    });
    const limit = settings.get('limits').dailyChars;
    if (usage.charsToday(uid) + usage.pendingChars(uid) + total > limit) throw fail(429, 'Daily character limit exceeded');

    const id = newId();
    let glossary = null;
    if (typeof b.glossaryId === 'string' && b.glossaryId && glossaries) {
      try {
        glossary = glossaries.snapshot(b.glossaryId);
      } catch {
        throw fail(400, 'Unknown glossary');
      }
    }
    const hasOptions = profile && Object.keys(profile.options || {}).length;
    const snapshot = {
      connectionId: conn.id, provider: conn.type, providerName: conn.name, model: profile?.model || conn.model,
      options: hasOptions ? profile.options : conn.options, engine: {...settings.get('engine'), ...(profile?.engine || {})},
      source: b.source, target: b.target, suffix: b.suffix, naming, media: items.some(i => i.media),
      profileId: profile?.id || null, profileName: profile?.name || null, glossary,
    };
    transaction(db, () => {
      db.prepare('INSERT INTO jobs(id,uid,created,settings,connection_id) VALUES(?,?,?,?,?)').run(id, uid, Date.now(), JSON.stringify(snapshot), conn.id);
      const insert = db.prepare('INSERT INTO job_files(id,job,name,original,output,chars,media_item_id,target_root,target_rel) VALUES(?,?,?,?,?,?,?,?,?)');
      for (const f of items) insert.run(newId(), id, f.name, f.text, f.output, f.chars, f.media?.itemId ?? null, f.media?.rootId ?? null, f.media?.targetRel ?? null);
    });
    events?.emit(uid, 'jobs', {id});
    return {id};
  }

  function create(uid, body) {
    const files = Array.isArray(body?.files) ? body.files.map(f => ({name: f?.name, text: f?.text, ...(typeof f?.output === 'string' ? {output: f.output} : {})})) : body?.files;
    return createJob(uid, {...body, files});
  }

  function cancel(uid, id) {
    own(uid, id);
    db.prepare('UPDATE jobs SET cancelled=1, paused=0 WHERE id=?').run(id);
    db.prepare("UPDATE job_files SET state='cancelled' WHERE job=? AND state='queued'").run(id);

    events?.emit(uid, 'jobs', {id});
  }

  function pause(uid, id) {
    own(uid, id);
    db.prepare('UPDATE jobs SET paused=1 WHERE id=? AND cancelled=0').run(id);

    events?.emit(uid, 'jobs', {id});
  }

  function resume(uid, id) {
    own(uid, id);
    db.prepare('UPDATE jobs SET paused=0, pause_reason=NULL WHERE id=?').run(id);
    events?.emit(uid, 'jobs', {id});
  }

  function retry(uid, id) {
    own(uid, id);
    const pending = db.prepare(`SELECT coalesce(sum(coalesce(chars, length(original))),0) AS n FROM job_files
      WHERE job=? AND state IN ('failed','cancelled')`).get(id).n;
    if (usage.charsToday(uid) + usage.pendingChars(uid) + pending > settings.get('limits').dailyChars) throw fail(429, 'Daily character limit exceeded');
    db.prepare('UPDATE jobs SET cancelled=0, paused=0, pause_reason=NULL WHERE id=?').run(id);
    db.prepare("UPDATE job_files SET state='queued', error=NULL WHERE job=? AND state IN ('failed','cancelled')").run(id);

    events?.emit(uid, 'jobs', {id});
  }

  function remove(uid, id) {
    own(uid, id);
    if (db.prepare("SELECT 1 FROM job_files WHERE job=? AND state='running'").get(id)) throw fail(409, 'Cancel and wait for active file');
    db.prepare('DELETE FROM jobs WHERE id=?').run(id);

    events?.emit(uid, 'jobs', {id});
  }

  function getFile(uid, id, fileId) {
    own(uid, id);
    const f = db.prepare('SELECT * FROM job_files WHERE job=? AND id=?').get(id, fileId);
    if (!f) throw fail(404, 'Not found');
    return f;
  }

  function readFileResult(uid, id, fileId) {
    const f = getFile(uid, id, fileId);
    const snapshot = JSON.parse(db.prepare('SELECT settings FROM jobs WHERE id=?').get(id).settings);
    let text = f.result;
    if (f.state === 'completed' && text) {
      try {
        text = exportText({name: f.name, original: f.original, result: f.result}, snapshot);
      } catch (e) {
        throw fail(422, e.message);
      }
    }
    return {name: f.output, original: f.original, text, raw: f.result, state: f.state, naming: snapshot.naming || null};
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

  return {start, tick, recover, cleanup, list, view, own, create, createJob, hooks, cancel, pause, resume, retry, remove, readFileResult, editFile, running};
}
