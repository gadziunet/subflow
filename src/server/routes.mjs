import {readFileSync} from 'node:fs';
import {Router, readJson, fail} from './http.mjs';
import {parse, checkTranslation, rebuild} from './subtitles.mjs';
import {providerTypes, testConnection, translateBatch, ProviderError, PARAMS, DEFAULT_PROMPT} from './providers.mjs';
import {makeName, normalizeNaming} from './naming.mjs';
import {schemaVersion} from './db.mjs';

export function createRoutes({db, config, auth, settings, connections, queue, archive, usage, media, glossaries, profiles, memory, editor, emby, budget, events, backup, diagnostics = async () => ({})}) {
  const r = new Router();
  const open = {public: true};

  r.add('GET', '/api/health', () => ({ok: true}), open);
  r.add('GET', '/health', () => ({ok: true}), open);

  r.add('GET', '/api/session', ({session}) => ({
    version: config.version,
    user: session ? {name: session.name} : null,
    csrf: session ? session.csrf : null,
    maxFiles: session ? config.maxFiles : null,
    settings: session ? settings.get('general') : null,
  }), {...open, optionalSession: true});

  r.add('POST', '/api/auth/login', async ({req, res}) => {
    const b = await readJson(req, 4096);
    return auth.login(req, res, b.name, b.password);
  }, {...open, noCsrf: true});

  r.add('POST', '/api/auth/logout', ({req, res}) => {
    auth.logout(req, res);
    return {ok: true};
  });

  r.add('POST', '/api/auth/password', async ({req}) => {
    const b = await readJson(req, 4096);
    auth.changePassword(req, b.current, b.next);
    return {ok: true};
  });

  r.add('GET', '/api/settings', () => settings.all());
  r.add('PATCH', '/api/settings', async ({req}) => settings.update(await readJson(req, 65536)));

  r.add('GET', '/api/providers', () => ({types: providerTypes, params: PARAMS, defaultPrompt: DEFAULT_PROMPT, connections: connections.list()}));
  r.add('POST', '/api/providers', async ({req}) => connections.create(await readJson(req, 65536)));
  r.add('PATCH', '/api/providers/:id', async ({req, params}) => connections.update(params.id, await readJson(req, 65536)));
  r.add('DELETE', '/api/providers/:id', ({params}) => {
    connections.remove(params.id);
    return {ok: true};
  });
  r.add('POST', '/api/providers/:id/test', async ({params}) => {
    const conn = connections.resolve(params.id);
    try {
      return await testConnection(conn);
    } catch (e) {
      if (e instanceof ProviderError) return {ok: false, code: e.code, status: e.status, message: e.message};
      throw e;
    }
  });

  r.add('POST', '/api/providers/:id/sample', async ({req, session, params}) => {
    const b = await readJson(req, 8192);
    const text = typeof b.text === 'string' ? b.text.trim() : '';
    if (!text || text.length > 500) throw fail(400, 'Sample: 1-500 characters');
    if (/[\r\n]/.test(text)) throw fail(400, 'Sample: 1-500 characters');
    const conn = connections.resolve(params.id);
    const started = Date.now();
    const head = '1\n00:00:01,000 --> 00:00:02,000\n';
    const parsed = parse(head + text + '\n', 'srt');
    const unit = parsed.units[0];
    try {
      const res = await translateBatch(conn, conn.options, {items: [{id: unit.id, text: unit.text}], context: [], source: b.source || 'en', target: b.target || 'pl'});
      const checked = checkTranslation(unit, res.translations.get(unit.id));
      const ok = checked !== null;
      usage.record({uid: session.id, provider: conn.type, model: conn.model || null, kind: 'sample', ok, chars: ok ? unit.plain.length : 0, usage: res.usage});
      const out = ok ? rebuild(parsed, new Map([[unit.id, checked]])).slice(head.length).replace(/\n$/, '') : null;
      return {ok, latencyMs: Date.now() - started, text: out, raw: ok ? undefined : String(res.translations.get(unit.id) ?? ''), usage: res.usage, truncated: res.truncated};
    } catch (e) {
      if (!(e instanceof ProviderError)) throw e;
      usage.record({uid: session.id, provider: conn.type, model: conn.model || null, kind: 'sample', ok: false, usage: e.usage});
      return {ok: false, latencyMs: Date.now() - started, code: e.code, status: e.status, message: e.message};
    }
  });

  r.add('GET', '/api/jobs', ({session}) => queue.list(session.id));
  r.add('POST', '/api/jobs', async ({req, res, session}) => {
    res.statusCode = 201;
    return queue.create(session.id, await readJson(req));
  });
  r.add('GET', '/api/jobs/:id', ({session, params}) => queue.view(queue.own(session.id, params.id)));
  r.add('POST', '/api/jobs/:id/cancel', ({session, params}) => (queue.cancel(session.id, params.id), {ok: true}));
  r.add('POST', '/api/jobs/:id/pause', ({session, params}) => (queue.pause(session.id, params.id), {ok: true}));
  r.add('POST', '/api/jobs/:id/resume', ({session, params}) => (queue.resume(session.id, params.id), {ok: true}));
  r.add('POST', '/api/jobs/:id/retry', ({session, params}) => (queue.retry(session.id, params.id), {ok: true}));
  r.add('DELETE', '/api/jobs/:id', ({session, params}) => (queue.remove(session.id, params.id), {ok: true}));
  r.add('GET', '/api/jobs/:id/files/:fileId', ({session, params}) => queue.readFileResult(session.id, params.id, params.fileId));
  r.add('PUT', '/api/jobs/:id/files/:fileId', async ({req, session, params}) => editor.saveRaw(session.id, params.id, params.fileId, (await readJson(req)).text));

  r.add('GET', '/api/changelog', () => {
    try {
      return {text: readFileSync(new URL('../../CHANGELOG.md', import.meta.url), 'utf8')};
    } catch {
      return {text: ''};
    }
  });

  r.add('GET', '/api/usage', ({session}) => ({
    limits: usage.stats(session.id),
    day: usage.summary(session.id, 'day'),
    month: usage.summary(session.id, 'month'),
  }));
  r.add('GET', '/api/prices', () => usage.listPrices());
  r.add('POST', '/api/prices', async ({req}) => usage.savePrice(await readJson(req, 4096)));
  r.add('DELETE', '/api/prices/:id', ({params}) => usage.deletePrice(params.id));

  r.add('GET', '/api/media/roots', () => media.roots());
  r.add('GET', '/api/media/browse', ({req}) => {
    const q = new URL(req.url, 'http://x').searchParams;
    return media.browse(q.get('root') || '', q.get('path') || '');
  });
  r.add('GET', '/api/media/items', ({req}) => {
    const q = new URL(req.url, 'http://x').searchParams;
    return media.items(q.get('root') || '', q.get('path') || '', q.get('recursive') === '1', q.get('filter') || 'all');
  });
  r.add('POST', '/api/media/items', async ({req}) => {
    const b = await readJson(req, 1024 * 1024);
    return media.selectedItems(b.root, b.paths, !!b.recursive);
  });
  r.add('POST', '/api/media/scans', async ({req, res}) => {
    const b = await readJson(req, 1024 * 1024);
    res.statusCode = 201;
    return media.scan(b.root, b.paths, !!b.recursive);
  });
  r.add('GET', '/api/media/scans/:id', ({params}) => media.scanStatus(params.id));
  r.add('POST', '/api/media/plans', async ({req, session}) => media.plan(session.id, await readJson(req, 1024 * 1024)));
  r.add('POST', '/api/media/plans/:id/confirm', async ({res, session, params}) => {
    res.statusCode = 201;
    return media.confirm(session.id, params.id);
  });

  r.add('GET', '/api/glossaries', () => glossaries.list());
  r.add('POST', '/api/glossaries', async ({req}) => glossaries.create(await readJson(req, 8192)));
  r.add('GET', '/api/glossaries/:id', ({params}) => glossaries.get(params.id));
  r.add('PATCH', '/api/glossaries/:id', async ({req, params}) => glossaries.update(params.id, await readJson(req, 8192)));
  r.add('DELETE', '/api/glossaries/:id', ({params}) => (glossaries.remove(params.id), {ok: true}));
  r.add('POST', '/api/glossaries/:id/entries', async ({req, params}) => glossaries.addEntry(params.id, await readJson(req, 8192)));
  r.add('PATCH', '/api/glossaries/:id/entries/:entryId', async ({req, params}) => glossaries.updateEntry(params.id, params.entryId, await readJson(req, 8192)));
  r.add('DELETE', '/api/glossaries/:id/entries/:entryId', ({params}) => glossaries.removeEntry(params.id, params.entryId));

  r.add('GET', '/api/profiles', () => ({profiles: profiles.list(), presets: profiles.presets()}));
  r.add('POST', '/api/profiles', async ({req}) => profiles.create(await readJson(req, 65536)));
  r.add('PATCH', '/api/profiles/:id', async ({req, params}) => profiles.update(params.id, await readJson(req, 65536)));
  r.add('DELETE', '/api/profiles/:id', ({params}) => (profiles.remove(params.id), {ok: true}));

  r.add('GET', '/api/memory', () => memory.stats());
  r.add('DELETE', '/api/memory', () => ({removed: memory.clear()}));

  r.add('GET', '/api/jobs/:id/files/:fileId/units', ({session, params}) => editor.units(session.id, params.id, params.fileId));
  r.add('PUT', '/api/jobs/:id/files/:fileId/units', async ({req, session, params}) => editor.saveUnits(session.id, params.id, params.fileId, (await readJson(req)).changes));
  r.add('GET', '/api/jobs/:id/files/:fileId/versions', ({session, params}) => editor.versions(session.id, params.id, params.fileId));
  r.add('POST', '/api/jobs/:id/files/:fileId/versions/:versionId/restore', ({session, params}) => editor.restore(session.id, params.id, params.fileId, params.versionId));

  r.add('GET', '/api/emby', () => emby.view());
  r.add('PATCH', '/api/emby', async ({req}) => emby.update(await readJson(req, 16384)));
  r.add('POST', '/api/emby/test', () => emby.test());
  r.add('POST', '/api/emby/refresh', async ({req}) => {
    const b = await readJson(req, 16384);
    return emby.refresh(b.root, Array.isArray(b.paths) ? b.paths.filter(p => typeof p === 'string').slice(0, 200) : []);
  });

  r.add('GET', '/api/events', ({req, res, session}) => {
    events.subscribe(session.id, res);
    return new Promise(resolve => req.on('close', resolve));
  });

  r.add('POST', '/api/naming/preview', async ({req}) => {
    const b = await readJson(req, 65536);
    let naming;
    try {
      naming = normalizeNaming(b.naming);
    } catch (e) {
      return {ok: false, error: e.message, names: []};
    }
    const files = Array.isArray(b.files) ? b.files.filter(f => typeof f === 'string').slice(0, 200) : [];
    const seen = new Map();
    const names = files.map(file => {
      try {
        const name = makeName({file, suffix: typeof b.suffix === 'string' ? b.suffix : '', template: naming.template, format: naming.format,
          lang: b.target || 'pl', source: b.source || 'en', engine: typeof b.engine === 'string' ? b.engine : ''});
        const key = name.toLowerCase();
        seen.set(key, (seen.get(key) || 0) + 1);
        return {file, name};
      } catch (e) {
        return {file, error: e.message};
      }
    }).map(x => (x.name && seen.get(x.name.toLowerCase()) > 1 ? {...x, error: 'Duplicate output name'} : x));
    const lossy = naming.format !== 'keep' && files.some(f => /\.(ass|ssa)$/i.test(f) && naming.format !== 'ass');
    return {ok: names.every(n => !n.error), names, lossy, naming};
  });

  r.add('GET', '/api/budget', ({session}) => budget.status(session.id));

  r.add('GET', '/api/overview', async ({session}) => {
    const jobs = queue.list(session.id);
    const files = jobs.flatMap(j => j.files.map(f => ({...f, paused: j.paused})));
    const count = state => files.filter(f => f.state === state).length;
    const day = usage.summary(session.id, 'day');
    return {
      jobs: {total: jobs.length, active: jobs.filter(j => j.files.some(f => ['queued', 'running'].includes(f.state))).length,
        paused: jobs.filter(j => j.paused && j.files.some(f => f.state === 'queued')).length},
      files: {queued: count('queued'), running: count('running'), completed: count('completed'), failed: count('failed'), cancelled: count('cancelled')},
      usage: {limits: usage.stats(session.id), calls: day.reduce((n, r) => n + r.calls, 0), cost: day.reduce((n, r) => n + (r.cost || 0), 0),
        currency: day.find(r => r.currency)?.currency || null, unpriced: day.reduce((n, r) => n + (r.unpriced || 0), 0)},
      budget: budget.status(session.id),
      media: media.roots(),
      recent: jobs.slice(0, 5).map(j => ({id: j.id, created: j.created, profile: j.settings.profileName, provider: j.settings.providerName,
        files: j.files.length, completed: j.files.filter(f => f.state === 'completed').length, failed: j.files.filter(f => f.state === 'failed').length, paused: j.paused, pauseReason: j.pauseReason})),
      diagnostics: {version: config.version, node: process.version, schema: schemaVersion(db), sse: events.size(), ...(await diagnostics())},
    };
  });

  r.add('GET', '/api/glossaries/:id/csv', ({res, params}) => {
    const {name, text} = glossaries.exportCsv(params.id);
    const file = (name.replace(/[^\p{L}\p{N} ._-]+/gu, '').trim() || 'glossary') + '.csv';
    res.writeHead(200, {'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="glossary.csv"; filename*=UTF-8''${encodeURIComponent(file)}`});
    res.end('\uFEFF' + text);
  });
  r.add('POST', '/api/glossaries/:id/csv', async ({req, params}) => {
    const b = await readJson(req, 600 * 1024);
    return glossaries.importCsv(params.id, b.text, {replace: b.replace === true});
  });

  r.add('GET', '/api/backup', () => backup.list());
  r.add('POST', '/api/backup', ({res}) => {
    res.statusCode = 201;
    return backup.create();
  });
  r.add('GET', '/api/backup/file', ({req, res}) => {
    const f = backup.open(new URL(req.url, 'http://x').searchParams.get('name'));
    res.writeHead(200, {'Content-Type': 'application/vnd.sqlite3', 'Content-Length': f.size, 'Content-Disposition': `attachment; filename="${f.name}"`});
    return new Promise((resolve, reject) => f.stream().on('error', reject).on('end', resolve).pipe(res));
  });
  r.add('POST', '/api/backup/config/export', async ({req}) => {
    const b = await readJson(req, 4096);
    return backup.exportConfig({includeSecrets: b.includeSecrets === true, passphrase: b.passphrase});
  });
  r.add('POST', '/api/backup/config/import', async ({req}) => {
    const b = await readJson(req, 5 * 1024 * 1024);
    return backup.importConfig(b.config, {passphrase: b.passphrase});
  });

  r.add('GET', '/api/archive', () => archive.list());
  r.add('POST', '/api/archive/:id/import', ({session, params}) => ({moved: archive.importJobs(session.id, params.id)}));
  r.add('DELETE', '/api/archive/:id', ({params}) => ({removed: archive.remove(params.id)}));

  return r;
}

export async function handleApi(router, auth, req, res, path) {
  const found = router.match(req.method, path);
  if (!found) {
    const any = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].some(m => m !== req.method && router.match(m, path));
    throw fail(any ? 405 : 404, any ? 'Method not allowed' : 'Not found');
  }
  const {route, params} = found;
  const mutating = req.method !== 'GET';
  if (mutating && req.headers['sec-fetch-site'] === 'cross-site') throw fail(403, 'Invalid request');
  const session = auth.session(req);
  if (!route.options.public && !session) throw fail(401, 'Login required');
  if (mutating && session && !route.options.noCsrf) auth.checkCsrf(req, session);
  if (mutating && !session && !route.options.noCsrf) throw fail(401, 'Login required');
  return route.handler({req, res, params, session});
}
