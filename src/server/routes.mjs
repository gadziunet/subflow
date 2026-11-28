import {readFileSync} from 'node:fs';
import {Router, readJson, fail} from './http.mjs';
import {parse, checkTranslation, rebuild} from './subtitles.mjs';
import {providerTypes, testConnection, translateBatch, ProviderError, PARAMS, DEFAULT_PROMPT} from './providers.mjs';

export function createRoutes({config, auth, settings, connections, queue, archive, usage, media}) {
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
  r.add('PUT', '/api/jobs/:id/files/:fileId', async ({req, session, params}) => {
    const b = await readJson(req);
    queue.editFile(session.id, params.id, params.fileId, b.text);
    return {ok: true};
  });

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
  r.add('POST', '/api/media/scans', async ({req, res}) => {
    const b = await readJson(req, 65536);
    res.statusCode = 201;
    return media.scan(b.root, b.paths, !!b.recursive);
  });
  r.add('GET', '/api/media/scans/:id', ({params}) => media.scanStatus(params.id));
  r.add('POST', '/api/media/plans', async ({req, session}) => media.plan(session.id, await readJson(req, 1024 * 1024)));
  r.add('POST', '/api/media/plans/:id/confirm', async ({res, session, params}) => {
    res.statusCode = 201;
    return media.confirm(session.id, params.id);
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
