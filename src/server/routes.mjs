import {readFileSync} from 'node:fs';
import {Router, readJson, fail} from './http.mjs';
import {providerTypes, testConnection, ProviderError} from './providers.mjs';

export function createRoutes({config, auth, settings, connections, queue, archive}) {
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

  r.add('GET', '/api/providers', () => ({types: providerTypes, connections: connections.list()}));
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

  r.add('GET', '/api/jobs', ({session}) => queue.list(session.id));
  r.add('POST', '/api/jobs', async ({req, res, session}) => {
    res.statusCode = 201;
    return queue.create(session.id, await readJson(req));
  });
  r.add('GET', '/api/jobs/:id', ({session, params}) => queue.view(queue.own(session.id, params.id)));
  r.add('POST', '/api/jobs/:id/cancel', ({session, params}) => (queue.cancel(session.id, params.id), {ok: true}));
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

  r.add('GET', '/api/usage', ({session}) => queue.stats(session.id));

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
