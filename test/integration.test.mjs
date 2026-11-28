import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import http from 'node:http';
import {once} from 'node:events';

// Mock servers run on loopback; real installs list local hosts explicitly.
process.env.ALLOW_PRIVATE_HOSTS = '127.0.0.1,localhost,emby.example.com';

const PASSWORD = 'owner-password-123';
const SECRET_KEY = 'sk-test-0000-abcd';

async function listen(server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return server.address().port;
}

function mockProvider() {
  const seen = {auth: []};
  const server = http.createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    seen.auth.push(req.headers.authorization);
    res.setHeader('Content-Type', 'application/json');
    if (req.method === 'GET' && req.url === '/v1/models') {
      return res.end(JSON.stringify({data: [{id: 'model-a'}, {id: 'model-b'}]}));
    }
    if (req.method === 'POST' && req.url === '/v1/chat/completions') {
      const b = JSON.parse(body);
      seen.bodies = (seen.bodies || []).concat([b]);
      const {items} = JSON.parse(b.messages[1].content);
      if (seen.delay) await new Promise(r => setTimeout(r, seen.delay));
      const translations = items.map(x => ({id: x.id, text: 'PL ' + x.text}));
      return res.end(JSON.stringify({
        choices: [{message: {content: JSON.stringify({translations})}, finish_reason: 'stop'}],
        usage: {prompt_tokens: 1000, completion_tokens: 200},
      }));
    }
    res.statusCode = 404;
    res.end(JSON.stringify({error: {message: 'not here'}}));
  });
  return {server, seen};
}

async function startApp(dir, port, extraEnv) {
  const child = spawn(process.execPath, ['src/server/index.mjs'], {
    cwd: new URL('..', import.meta.url).pathname,
    env: {...process.env, APP_SECRET: 'x'.repeat(40), ADMIN_PASSWORD: PASSWORD, DATA_DIR: dir, PORT: String(port), ...extraEnv},
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  child.stdout.on('data', d => { log += d; });
  child.stderr.on('data', d => { log += d; });
  for (let i = 0; i < 100; i++) {
    try {
      if ((await fetch(`http://127.0.0.1:${port}/api/health`)).ok) return {child, log: () => log};
    } catch {}
    await new Promise(r => setTimeout(r, 100));
  }
  child.kill();
  throw Error('Server did not start: ' + log);
}

function client(port) {
  let cookie = '';
  let csrf = '';
  async function call(method, path, body, {noCsrf = false} = {}) {
    const headers = {};
    if (cookie) headers.cookie = cookie;
    if (body !== undefined) headers['content-type'] = 'application/json';
    if (method !== 'GET' && csrf && !noCsrf) headers['x-csrf-token'] = csrf;
    const r = await fetch(`http://127.0.0.1:${port}${path}`, {method, headers, body: body === undefined ? undefined : JSON.stringify(body)});
    const setCookie = r.headers.get('set-cookie');
    if (setCookie) cookie = setCookie.split(';')[0];
    const text = await r.text();
    let data;
    try {
      data = JSON.parse(text);
    } catch {
      data = text;
    }
    return {status: r.status, body: data};
  }
  return {
    call,
    async login(password = PASSWORD) {
      const r = await call('POST', '/api/auth/login', {name: 'admin', password});
      if (r.status === 200) csrf = r.body.csrf;
      return r;
    },
  };
}

const freePort = async () => {
  const s = http.createServer();
  const port = await listen(s);
  s.close();
  return port;
};

test('SubFlow 2.0: logowanie, CSRF, dostawcy, zadania, edycja, hasło, restart', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'subflow-'));
  const {server: mock, seen} = mockProvider();
  const mockPort = await listen(mock);
  const port = await freePort();
  const env = {SCALEWAY_API_KEY: SECRET_KEY, SCALEWAY_BASE_URL: `http://127.0.0.1:${mockPort}/v1`, SCALEWAY_MODEL: 'model-a'};
  let app = await startApp(dir, port, env);
  try {
    const c = client(port);
    assert.equal((await c.call('GET', '/api/jobs')).status, 401);
    assert.deepEqual((await c.call('GET', '/api/session')).body.user, null);
    assert.equal((await c.login('wrong-password-1')).status, 401);
    assert.equal((await c.login()).status, 200);
    assert.equal((await c.call('GET', '/api/session')).body.user.name, 'admin');

    assert.equal((await c.call('PATCH', '/api/settings', {general: {theme: 'dark'}}, {noCsrf: true})).status, 403);
    const settings = await c.call('PATCH', '/api/settings', {general: {theme: 'dark', language: 'en'}});
    assert.equal(settings.status, 200);
    assert.equal(settings.body.general.theme, 'dark');
    assert.equal((await c.call('PATCH', '/api/settings', {general: {suffix: 'a/b'}})).status, 400);

    const providers = await c.call('GET', '/api/providers');
    assert.equal(providers.body.connections.length, 1);
    const scw = providers.body.connections[0];
    assert.equal(scw.type, 'scaleway');
    assert.equal(scw.source, 'env');
    assert.equal(scw.keyHint, '••••abcd');
    assert.ok(!JSON.stringify(providers.body).includes(SECRET_KEY), 'API key must not be returned');

    const tested = await c.call('POST', `/api/providers/${scw.id}/test`, {});
    assert.equal(tested.body.ok, true);
    assert.deepEqual(tested.body.models, ['model-a', 'model-b']);
    assert.equal(tested.body.modelFound, true);
    assert.ok(seen.auth.includes('Bearer ' + SECRET_KEY));

    const custom = await c.call('POST', '/api/providers', {type: 'openai-compatible', name: 'Lokalny', baseUrl: `http://127.0.0.1:${mockPort}/v1`, model: 'model-b'});
    assert.equal(custom.status, 200);
    assert.equal(custom.body.hasKey, false);
    const broken = await c.call('PATCH', `/api/providers/${custom.body.id}`, {baseUrl: `http://127.0.0.1:${mockPort}/zle`});
    assert.equal(broken.status, 200);
    const failedTest = await c.call('POST', `/api/providers/${custom.body.id}/test`, {});
    assert.equal(failedTest.body.ok, false);
    assert.equal(failedTest.body.code, 'not_found');
    assert.equal((await c.call('POST', '/api/providers', {type: 'scaleway', name: 'Bez klucza', baseUrl: 'https://api.example.com/v1', model: 'x'})).status, 400);
    assert.equal((await c.call('POST', '/api/providers', {type: 'openai', name: 'Zły URL', baseUrl: 'ftp://example.com', key: 'k', model: 'x'})).status, 400);

    const srt = '1\n00:00:01,000 --> 00:00:02,000\nHello\n\n2\n00:00:03,000 --> 00:00:04,000\nZażółć\n';
    const job = await c.call('POST', '/api/jobs', {connectionId: scw.id, source: 'en', target: 'pl', suffix: '.PL', files: [{name: 'ep01.srt', text: srt}]});
    assert.equal(job.status, 201);
    let view;
    for (let i = 0; i < 100; i++) {
      view = (await c.call('GET', '/api/jobs/' + job.body.id)).body;
      if (view.files.every(f => f.state === 'completed' || f.state === 'failed')) break;
      await new Promise(r => setTimeout(r, 100));
    }
    assert.equal(view.files[0].state, 'completed', JSON.stringify(view));
    assert.equal(view.settings.model, 'model-a');
    const fileUrl = `/api/jobs/${job.body.id}/files/${view.files[0].id}`;
    const result = await c.call('GET', fileUrl);
    assert.equal(result.body.name, 'ep01.PL.srt');
    assert.match(result.body.text, /PL Hello/);
    assert.match(result.body.text, /PL Zażółć/);
    assert.match(result.body.text, /00:00:03,000 --> 00:00:04,000/);

    assert.equal((await c.call('PUT', fileUrl, {text: result.body.text.replace('PL Hello', 'Cześć')})).status, 200);
    assert.match((await c.call('GET', fileUrl)).body.text, /Cześć/);
    assert.equal((await c.call('PUT', fileUrl, {text: 'no dialogue'})).status, 400);

    const usage = await c.call('GET', '/api/usage');
    assert.equal(usage.body.limits.today, 'HelloZażółć'.length);
    await c.call('PATCH', '/api/settings', {limits: {dailyChars: 12}});
    assert.equal((await c.call('POST', '/api/jobs', {connectionId: scw.id, source: 'en', target: 'pl', suffix: '.PL', files: [{name: 'b.srt', text: srt}]})).status, 429);

    assert.equal((await c.call('DELETE', `/api/providers/${custom.body.id}`)).status, 200);
    assert.equal((await c.call('GET', '/%2e%2e/package.json')).status, 404);
    assert.equal((await c.call('GET', '/../src/server/config.mjs')).status, 404);
    assert.equal((await c.call('GET', '/js/app.mjs')).status, 200);

    const other = client(port);
    await other.login();
    assert.equal((await c.call('POST', '/api/auth/password', {current: 'bad-password-00', next: 'new-password-456'})).status, 403);
    assert.equal((await c.call('POST', '/api/auth/password', {current: PASSWORD, next: 'new-password-456'})).status, 200);
    assert.equal((await other.call('GET', '/api/jobs')).status, 401, 'other sessions are logged out');
    assert.equal((await c.call('GET', '/api/jobs')).status, 200, 'current session stays');

    app.child.kill();
    await once(app.child, 'exit');
    app = await startApp(dir, port, {...env, SCALEWAY_MODEL: 'changed-in-env'});
    const d = client(port);
    assert.equal((await d.login()).status, 401, 'old password no longer works');
    assert.equal((await d.login('new-password-456')).status, 200);
    const after = await d.call('GET', '/api/providers');
    assert.equal(after.body.connections.length, 1, 'env is not imported twice');
    assert.equal(after.body.connections[0].model, 'model-a', 'env does not overwrite panel settings');
    assert.equal((await d.call('GET', '/api/jobs')).body.length, 1);
    assert.equal((await d.call('GET', '/api/settings')).body.general.language, 'en');
    assert.ok(!app.log().includes(SECRET_KEY), 'API key must not be logged');
  } finally {
    app.child.kill();
    mock.close();
    await rm(dir, {recursive: true, force: true});
  }
});

test('Pierwszy start bez ADMIN_PASSWORD zatrzymuje się z komunikatem', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'subflow-'));
  const child = spawn(process.execPath, ['src/server/index.mjs'], {
    cwd: new URL('..', import.meta.url).pathname,
    env: {...process.env, APP_SECRET: 'x'.repeat(40), ADMIN_PASSWORD: '', DATA_DIR: dir, PORT: String(await freePort())},
  });
  let err = '';
  child.stderr.on('data', d => { err += d; });
  const [code] = await once(child, 'exit');
  assert.notEqual(code, 0);
  assert.match(err, /ADMIN_PASSWORD/);
  await rm(dir, {recursive: true, force: true});
});

test('Etap 2: pauza, restart w trakcie, wznowienie z checkpointu, tokeny, koszty, próbka', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'subflow-'));
  const {server: mock, seen} = mockProvider();
  const mockPort = await listen(mock);
  const port = await freePort();
  const env = {SCALEWAY_API_KEY: SECRET_KEY, SCALEWAY_BASE_URL: `http://127.0.0.1:${mockPort}/v1`, SCALEWAY_MODEL: 'model-a'};
  let app = await startApp(dir, port, env);
  try {
    const c = client(port);
    await c.login();
    const scw = (await c.call('GET', '/api/providers')).body.connections[0];
    assert.equal((await c.call('PATCH', '/api/providers/' + scw.id, {options: {temperature: 9}})).status, 400);
    assert.equal((await c.call('PATCH', '/api/providers/' + scw.id, {options: {extra: '{"model":"x"}'}})).status, 400);
    const upd = await c.call('PATCH', '/api/providers/' + scw.id, {options: {temperature: 0.3, max_tokens: 2048, prompt: 'Styl testowy'}});
    assert.deepEqual(upd.body.options, {temperature: 0.3, max_tokens: 2048, prompt: 'Styl testowy'});
    assert.equal((await c.call('PATCH', '/api/settings', {engine: {batchSize: 0}})).status, 400);
    assert.equal((await c.call('PATCH', '/api/settings', {engine: {batchSize: 10, context: 3, concurrency: 1}})).status, 200);
    assert.equal((await c.call('POST', '/api/prices', {provider: 'scaleway', model: 'model-a', input: 0.5, output: 1.5, currency: 'EUR'})).status, 200);

    let srt = '';
    for (let i = 1; i <= 60; i++) srt += `${i}\n00:00:${String(i % 60).padStart(2, '0')},000 --> 00:00:${String(i % 60).padStart(2, '0')},900\nLine ${i}\nsecond <i>part</i>\n\n`;
    seen.bodies = [];
    seen.delay = 150;
    const job = await c.call('POST', '/api/jobs', {connectionId: scw.id, source: 'en', target: 'pl', suffix: '.PL', files: [{name: 'long.srt', text: srt}]});
    assert.equal(job.status, 201);
    let view;
    for (let i = 0; i < 100; i++) {
      view = (await c.call('GET', '/api/jobs/' + job.body.id)).body;
      if (view.files[0].unitsDone >= 20) break;
      await new Promise(r => setTimeout(r, 50));
    }
    assert.equal((await c.call('POST', `/api/jobs/${job.body.id}/pause`, {})).status, 200);
    for (let i = 0; i < 50; i++) {
      view = (await c.call('GET', '/api/jobs/' + job.body.id)).body;
      if (view.files[0].state === 'queued') break;
      await new Promise(r => setTimeout(r, 50));
    }
    assert.equal(view.paused, true);
    assert.equal(view.files[0].state, 'queued');
    const doneBefore = view.files[0].unitsDone;
    assert.ok(doneBefore > 0 && doneBefore < 60, 'paused in the middle: ' + doneBefore);
    assert.equal(view.settings.options.prompt, 'Styl testowy', 'job keeps a snapshot of options');
    assert.equal(view.settings.engine.batchSize, 10);

    app.child.kill();
    await once(app.child, 'exit');
    app = await startApp(dir, port, env);
    const d = client(port);
    await d.login();
    await d.call('PATCH', '/api/providers/' + scw.id, {options: {temperature: 1.5, prompt: 'Zmieniony'}});
    assert.equal((await d.call('POST', `/api/jobs/${job.body.id}/resume`, {})).status, 200);
    for (let i = 0; i < 200; i++) {
      view = (await d.call('GET', '/api/jobs/' + job.body.id)).body;
      if (view.files[0].state === 'completed' || view.files[0].state === 'failed') break;
      await new Promise(r => setTimeout(r, 50));
    }
    assert.equal(view.files[0].state, 'completed', JSON.stringify(view.files[0]));
    const translatedIds = seen.bodies.flatMap(b => JSON.parse(b.messages[1].content).items.map(i => i.id));
    assert.equal(translatedIds.length, 60, 'every dialogue sent exactly once');
    assert.equal(new Set(translatedIds).size, 60);
    assert.equal(seen.bodies.at(-1).temperature, 0.3, 'snapshot options used after restart');
    assert.match(seen.bodies.at(-1).messages[0].content, /^Styl testowy/);
    assert.ok(JSON.parse(seen.bodies.at(-1).messages[1].content).context.length > 0, 'context is sent');
    const result = (await d.call('GET', `/api/jobs/${job.body.id}/files/${view.files[0].id}`)).body.text;
    assert.match(result, /^1\n00:00:01,000 --> 00:00:01,900\nPL Line 1\nsecond <i>part<\/i>\n/);

    const usage = (await d.call('GET', '/api/usage')).body;
    const row = usage.day.find(r => r.provider === 'scaleway' && r.model === 'model-a');
    assert.equal(row.calls, 6);
    assert.equal(row.input, 6000);
    assert.equal(row.output, 1200);
    assert.equal(row.currency, 'EUR');
    assert.ok(Math.abs(row.cost - 6 * (1000 * 0.5 + 200 * 1.5) / 1e6) < 1e-12);
    assert.ok(Math.abs(view.cost.cost - row.cost) < 1e-12, 'cost per job');

    const sample = await d.call('POST', `/api/providers/${scw.id}/sample`, {text: 'Good morning', source: 'en', target: 'pl'});
    assert.equal(sample.body.ok, true);
    assert.equal(sample.body.text, 'PL Good morning');
    assert.equal(sample.body.usage.input, 1000);
  } finally {
    app.child.kill();
    mock.close();
    await rm(dir, {recursive: true, force: true});
  }
});
