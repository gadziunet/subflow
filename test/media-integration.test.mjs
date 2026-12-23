import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdtemp, rm, readFile, writeFile, readdir} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import http from 'node:http';
import {once} from 'node:events';
import {hasFfmpeg, makeLibrary} from './helpers/media-fixtures.mjs';

// Mock servers run on loopback; real installs list local hosts explicitly.
process.env.ALLOW_PRIVATE_HOSTS = '127.0.0.1,localhost,emby.example.com';

const PASSWORD = 'owner-password-123';

async function listen(server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return server.address().port;
}

function mockProvider() {
  const state = {calls: 0, delay: 0};
  const server = http.createServer(async (req, res) => {
    let body = '';
    for await (const c of req) body += c;
    res.setHeader('Content-Type', 'application/json');
    if (req.url === '/v1/chat/completions') {
      state.calls++;
      const {items} = JSON.parse(JSON.parse(body).messages[1].content);
      if (state.delay) await new Promise(r => setTimeout(r, state.delay));
      return res.end(JSON.stringify({choices: [{message: {content: JSON.stringify({translations: items.map(i => ({id: i.id, text: 'Nie wiem, czy to jest dobry pomysł, ale już tu jestem i czekam na ciebie. ' + i.text.replace(/(<x\d+\/>)|[A-Za-z']+/g, (m, ph) => ph || 'tak')}))})}, finish_reason: 'stop'}], usage: {prompt_tokens: 500, completion_tokens: 100}}));
    }
    res.statusCode = 404;
    res.end('{}');
  });
  return {server, state};
}

async function hashTree(dir, filter) {
  const out = {};
  for (const e of await readdir(dir, {withFileTypes: true, recursive: true})) {
    if (!e.isFile() || !filter(e.name)) continue;
    const p = join(e.parentPath || e.path, e.name);
    out[p] = createHash('sha256').update(await readFile(p)).digest('hex');
  }
  return out;
}

test('Foldery: dwa foldery -> skan -> filtr bez PL -> dry run -> tłumaczenie -> zapis obok filmu -> status PL', {skip: !hasFfmpeg() && 'ffmpeg not installed'}, async () => {
  const lib = makeLibrary();
  const dir = await mkdtemp(join(tmpdir(), 'subflow-'));
  const {server: mock, state} = mockProvider();
  const mockPort = await listen(mock);
  const probe = http.createServer();
  const port = await listen(probe);
  probe.close();
  const child = spawn(process.execPath, ['src/server/index.mjs'], {
    cwd: new URL('..', import.meta.url).pathname,
    env: {...process.env, APP_SECRET: 'x'.repeat(40), ADMIN_PASSWORD: PASSWORD, DATA_DIR: dir, PORT: String(port),
      SCALEWAY_API_KEY: 'k-test', SCALEWAY_BASE_URL: `http://127.0.0.1:${mockPort}/v1`, SCALEWAY_MODEL: 'm', MEDIA_ROOTS: `Seriale=${lib.root}`},
    stdio: 'ignore',
  });
  const base = `http://127.0.0.1:${port}`;
  let cookie = '';
  let csrf = '';
  const call = async (method, path, body) => {
    const r = await fetch(base + path, {method, headers: {cookie, ...(body ? {'content-type': 'application/json'} : {}), ...(method !== 'GET' ? {'x-csrf-token': csrf} : {})}, body: body ? JSON.stringify(body) : undefined});
    if (r.headers.get('set-cookie')) cookie = r.headers.get('set-cookie').split(';')[0];
    return {status: r.status, body: await r.json()};
  };
  try {
    for (let i = 0; i < 100; i++) {
      try { if ((await fetch(base + '/api/health')).ok) break; } catch {}
      await new Promise(r => setTimeout(r, 100));
    }
    csrf = (await call('POST', '/api/auth/login', {name: 'admin', password: PASSWORD})).body.csrf;
    const videosBefore = await hashTree(lib.base, n => /\.(mkv|mp4)$/.test(n));
    const subsBefore = await hashTree(lib.root, n => /\.srt$/.test(n));

    const roots = (await call('GET', '/api/media/roots')).body;
    assert.deepEqual(roots.map(r => r.name), ['Seriale']);
    const rootId = roots[0].id;
    for (const bad of ['../outside', '/etc', 'Show B/link-outside', '%2e%2e']) {
      const r = await call('GET', `/api/media/browse?root=${rootId}&path=${encodeURIComponent(bad)}`);
      assert.ok([400, 403, 404].includes(r.status), `${bad} -> ${r.status}`);
    }
    assert.equal((await call('POST', '/api/media/scans', {root: rootId, paths: ['../outside']})).status, 201, 'scan is created, then fails safely');
    for (let i = 0; i < 50; i++) {
      const runs = await call('GET', '/api/media/browse?root=' + rootId);
      if (runs.status === 200) break;
    }
    await new Promise(r => setTimeout(r, 300));

    const scan = await call('POST', '/api/media/scans', {root: rootId, paths: [lib.showA, lib.showB], recursive: false});
    assert.equal(scan.status, 201);
    let s;
    for (let i = 0; i < 200; i++) {
      s = (await call('GET', '/api/media/scans/' + scan.body.id)).body;
      if (s.state !== 'running') break;
      await new Promise(r => setTimeout(r, 100));
    }
    assert.equal(s.state, 'completed', JSON.stringify(s));
    assert.equal(s.done, 12, 'only selected folders, symlinked video outside root skipped');

    const all = (await call('GET', `/api/media/items?root=${rootId}&path=&recursive=1&filter=all`)).body;
    const status = Object.fromEntries(all.map(i => [i.name, i.status]));
    assert.deepEqual(status, {
      'Show.S01E01.mkv': 'MISSING_TARGET', 'Show.S01E02.mkv': 'HAS_TARGET', 'Show.S01E03.mkv': 'HAS_TARGET',
      'Show.S01E04.mkv': 'TARGET_FORCED_ONLY', 'Show.S01E05.mkv': 'UNKNOWN', 'Show.S01E06.mkv': 'NO_SOURCE',
      'Show.S01E07.mp4': 'MISSING_TARGET', 'Show.S01E08.mkv': 'UNKNOWN', 'Show.S01E09.mkv': 'HAS_TARGET', 'Show.S01E10.mkv': 'NO_SOURCE',
      'Other.E01.mkv': 'MISSING_TARGET', 'Other.E02.mkv': 'MISSING_TARGET',
    });
    const missing = (await call('GET', `/api/media/items?root=${rootId}&path=&recursive=1&filter=missing`)).body;
    assert.deepEqual(missing.map(i => i.name).sort(), ['Other.E01.mkv', 'Other.E02.mkv', 'Show.S01E01.mkv', 'Show.S01E07.mp4']);
    const chosen = (paths, recursive) => call('POST', '/api/media/items', {root: rootId, paths, recursive});
    assert.deepEqual((await chosen([lib.showA + '/Show.S01E02.mkv', lib.showB], false)).body.map(i => i.name), ['Show.S01E02.mkv', 'Other.E01.mkv', 'Other.E02.mkv']);
    assert.equal((await chosen(['Show A'], false)).body.length, 0);
    assert.equal((await chosen(['Show A', lib.showA], true)).body.length, 10, 'overlapping selection has no duplicates');
    assert.equal((await chosen(['../outside'], true)).status, 400);
    const folder = (await call('GET', `/api/media/browse?root=${rootId}&path=Show%20A`)).body;
    assert.deepEqual([folder.dirs[0].summary.scanned, folder.dirs[0].summary.withTarget], [10, 3]);

    const conn = (await call('GET', '/api/providers')).body.connections[0];
    await writeFile(join(lib.root, 'Show B', 'Other.E02.pl.srt'), 'existing');
    const has = all.find(i => i.name === 'Show.S01E02.mkv');
    const pick = [...missing, has].map(i => ({itemId: i.id, trackId: i.sourceId || i.tracks[0].id}));
    const plan = await call('POST', '/api/media/plans', {connectionId: conn.id, source: 'en', target: 'pl', suffix: '.pl', items: pick});
    assert.equal(plan.status, 200, JSON.stringify(plan.body));
    assert.equal(state.calls, 0, 'dry run does not call the provider');
    assert.deepEqual(plan.body.entries.map(e => e.output).sort(), ['Other.E01.pl.srt', 'Show.S01E01.pl.srt', 'Show.S01E07.pl.srt']);
    assert.deepEqual(plan.body.skipped.map(x => [x.name, x.reason]).sort(), [['Other.E02.mkv', 'exists'], ['Show.S01E02.mkv', 'has_target']]);
    assert.ok(plan.body.chars > 0 && plan.body.estimate.inputTokens[1] > plan.body.estimate.inputTokens[0]);

    await writeFile(join(lib.root, 'Show B', 'Other.E01.pl.srt'), 'appeared after dry run');
    state.delay = 400;
    const job = await call('POST', `/api/media/plans/${plan.body.id}/confirm`, {});
    assert.equal(job.status, 201);
    assert.deepEqual(job.body.skipped.map(x => x.name).sort(), ['Other.E01.mkv', 'Other.E02.mkv', 'Show.S01E02.mkv']);
    assert.equal(job.body.files, 2);
    await writeFile(join(lib.root, lib.showA, 'Show.S01E07.pl.srt'), 'race: written by someone else');

    let view;
    for (let i = 0; i < 200; i++) {
      view = (await call('GET', '/api/jobs/' + job.body.id)).body;
      if (view.files.every(f => f.state === 'completed' && f.writeState)) break;
      await new Promise(r => setTimeout(r, 100));
    }
    const ws = Object.fromEntries(view.files.map(f => [f.output, f.writeState]));
    assert.deepEqual(ws, {'Show.S01E01.pl.srt': 'written', 'Show.S01E07.pl.srt': 'conflict'});
    const written = await readFile(join(lib.root, lib.showA, 'Show.S01E01.pl.srt'), 'utf8');
    assert.ok(written.startsWith('\uFEFF1\n00:00:00,100 --> 00:00:00,900\nNie wiem, czy to jest dobry pomysł'), written.slice(0, 80));
    assert.equal(await readFile(join(lib.root, lib.showA, 'Show.S01E07.pl.srt'), 'utf8'), 'race: written by someone else');
    assert.equal(await readFile(join(lib.root, 'Show B', 'Other.E01.pl.srt'), 'utf8'), 'appeared after dry run');

    const after = (await call('GET', `/api/media/items?root=${rootId}&path=${encodeURIComponent(lib.showA)}&recursive=0&filter=all`)).body;
    assert.equal(after.find(i => i.name === 'Show.S01E01.mkv').status, 'HAS_TARGET', 'status refreshed after save');

    assert.deepEqual(await hashTree(lib.base, n => /\.(mkv|mp4)$/.test(n)), videosBefore, 'videos unchanged');
    const subsAfter = await hashTree(lib.root, n => /\.srt$/.test(n));
    for (const [p, h] of Object.entries(subsBefore)) assert.equal(subsAfter[p], h, 'source subtitles unchanged: ' + p);
    const leftovers = (await readdir(lib.root, {recursive: true})).filter(n => n.includes('.subflow-'));
    assert.deepEqual(leftovers, []);
  } finally {
    child.kill();
    mock.close();
    await rm(dir, {recursive: true, force: true});
    await rm(lib.base, {recursive: true, force: true});
  }
});
