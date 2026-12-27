import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import http from 'node:http';
import {once} from 'node:events';
import {DatabaseSync} from 'node:sqlite';
import {makeName, validateTemplate, normalizeNaming} from '../src/server/naming.mjs';
import {convert, bilingual, exportText} from '../src/server/convert.mjs';
import {parseCsv, toCsv} from '../src/server/csv.mjs';
import {checkUrl, isPrivateAddress, request, guardedLookup} from '../src/server/net.mjs';
import {createBudget, maxCallCost, BudgetError} from '../src/server/budget.mjs';
import {createEvents} from '../src/server/events.mjs';
import {migrate} from '../src/server/db.mjs';
import {createSettings} from '../src/server/settings.mjs';
import {createUsage} from '../src/server/usage.mjs';
import {parse, checkStructure} from '../src/server/subtitles.mjs';

const SRT = '1\n00:00:01,000 --> 00:00:02,500\nI <i>really</i>\nmean it\n\n2\n01:02:03,040 --> 01:02:04,000\n<font color="red">Bye</font>\n';
const ASS = '[Script Info]\nTitle: x\n\n[V4+ Styles]\nFormat: Name, Fontname\nStyle: Default,Arial\n\n[Events]\n' +
  'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\nDialogue: 0,0:00:01.00,0:00:02.50,Default,,0,0,0,,{\\an8}Well, {\\i1}yes{\\i0}\\Nno\n';

test('Nazwy: szablony, zmienne, zamiana kodu języka, konwersja rozszerzenia, walidacja', () => {
  assert.equal(makeName({file: 'EP01.srt', suffix: '.PL'}), 'EP01.PL.srt');
  assert.equal(makeName({file: 'EP01.en.srt', suffix: '.pl'}), 'EP01.pl.srt');
  assert.equal(makeName({file: 'EP01.ass', suffix: '_Polish'}), 'EP01_Polish.ass');
  assert.equal(makeName({file: 'EP01.en.srt', template: '{name}.{lang}', lang: 'pl'}), 'EP01.pl.srt');
  assert.equal(makeName({file: 'EP01.eng.srt', template: '{name}.{source}-{lang}.{engine}', lang: 'pl', source: 'en', engine: 'scaleway', format: 'vtt'}), 'EP01.en-pl.scaleway.vtt');
  assert.equal(makeName({file: 'EP01.srt', suffix: '.PL', format: 'ass'}), 'EP01.PL.ass');
  for (const bad of ['{nazwa}', 'x/{name}', '{name}\u0001', 'a'.repeat(130)]) assert.throws(() => validateTemplate(bad));
  assert.throws(() => makeName({file: 'con.srt', template: '{name}'}), /Invalid output name/);
  assert.throws(() => makeName({file: 'a.srt', suffix: '../x'}), /Invalid suffix/);
  assert.throws(() => makeName({file: '../a.srt', suffix: '.pl'}), /Invalid filename/);
  assert.throws(() => normalizeNaming({format: 'sub'}), /format/);
  assert.deepEqual(normalizeNaming(undefined), {template: '', format: 'keep', bilingual: false});
});

test('Konwersja SRT/VTT/ASS zachowuje czasy i podstawowe tagi, ostrzega o utracie stylów', () => {
  const vtt = convert(SRT, 'srt', 'vtt');
  assert.equal(vtt.lost, false);
  assert.match(vtt.text, /^WEBVTT\n\n00:00:01\.000 --> 00:00:02\.500\nI <i>really<\/i>\nmean it\n\n01:02:03\.040 --> 01:02:04\.000\nBye\n/);
  const back = convert(vtt.text, 'vtt', 'srt').text;
  assert.match(back, /^1\n00:00:01,000 --> 00:00:02,500\nI <i>really<\/i>\nmean it\n\n2\n01:02:03,040 --> 01:02:04,000\nBye\n$/);
  const ass = convert(SRT, 'srt', 'ass');
  assert.match(ass.text, /Dialogue: 0,0:00:01\.00,0:00:02\.50,Default,,0,0,0,,I \{\\i1\}really\{\\i0\}\\Nmean it/);
  assert.match(ass.text, /Dialogue: 0,1:02:03\.04,1:02:04\.00,/);
  assert.equal(parse(ass.text, 'ass').units.length, 2);
  const srt = convert(ASS, 'ass', 'srt');
  assert.equal(srt.lost, true, 'ASS → SRT drops styles and positioning');
  assert.equal(srt.text, '1\n00:00:01,000 --> 00:00:02,500\nWell, <i>yes</i>\nno\n');
  assert.equal(convert(SRT, 'srt', 'keep').text, SRT);
});

test('Tryb dwujęzyczny: tłumaczenie nad oryginałem, te same czasy, działa z konwersją', () => {
  const translated = SRT.replace('I <i>really</i>\nmean it', 'Ja <i>naprawdę</i>\ntak myślę').replace('>Bye<', '>Pa<');
  const both = bilingual(SRT, translated, 'srt');
  checkStructure(SRT, both, 'srt');
  assert.match(both, /^1\n00:00:01,000 --> 00:00:02,500\nJa <i>naprawdę<\/i>\ntak myślę\nI <i>really<\/i>\nmean it\n\n2\n/);
  const assBoth = bilingual(ASS, ASS.replace('Well, {\\i1}yes{\\i0}\\Nno', 'Cóż, {\\i1}tak{\\i0}\\Nnie'), 'ass');
  assert.match(assBoth, /,,\{\\an8\}Cóż, \{\\i1\}tak\{\\i0\}\\Nnie\\N\{\\an8\}Well, \{\\i1\}yes\{\\i0\}\\Nno\n$/);
  const out = exportText({name: 'a.srt', original: SRT, result: translated}, {naming: {format: 'vtt', bilingual: true}});
  assert.match(out, /^WEBVTT\n\n00:00:01\.000 --> 00:00:02\.500\nJa <i>naprawdę<\/i>\ntak myślę\nI <i>really<\/i>\nmean it\n/);
});

test('CSV: cudzysłowy, średnik z Excela, BOM, ochrona przed formułami', () => {
  const {rows, delimiter} = parseCsv('﻿kind;term;translation\r\ncharacter;"Kai; the ""boss""";Kai\r\n\r\nterm;Sunset Bay;"Zatoka\nZachodu"\r\n');
  assert.equal(delimiter, ';');
  assert.deepEqual(rows, [['kind', 'term', 'translation'], ['character', 'Kai; the "boss"', 'Kai'], ['term', 'Sunset Bay', 'Zatoka\nZachodu']]);
  assert.equal(toCsv([['=SUM(A1)', 'a,b', '-x']]), "'=SUM(A1),\"a,b\",'-x\r\n");
  assert.throws(() => parseCsv('a,"b'), /Unclosed/);
});

test('SSRF: prywatne adresy i http tylko z listy ALLOW_PRIVATE_HOSTS, sprawdzenie po DNS, bez przekierowań', async () => {
  const env = {ALLOW_PRIVATE_HOSTS: '192.168.1.20'};
  for (const ip of ['127.0.0.1', '10.0.0.5', '192.168.1.20', '169.254.169.254', '::1', 'fe80::1', '::ffff:127.0.0.1', '100.64.0.1']) assert.equal(isPrivateAddress(ip), true, ip);
  assert.equal(isPrivateAddress('8.8.8.8'), false);
  assert.throws(() => checkUrl('http://api.example.com/v1', {}), /Plain http/);
  assert.throws(() => checkUrl('https://169.254.169.254/latest', {}), /Private address/);
  assert.throws(() => checkUrl('https://localhost/', {}), /Private address/);
  assert.throws(() => checkUrl('https://user:pw@api.example.com', {}), /Credentials/);
  assert.throws(() => checkUrl('file:///etc/passwd', {}), /Only http/);
  assert.ok(checkUrl('https://api.scaleway.ai/v1', {}));
  assert.ok(checkUrl('http://192.168.1.20:11434', env).listed);
  assert.throws(() => checkUrl('http://192.168.1.21:11434', env), /Plain http|Private/);

  const server = http.createServer((req, res) => {
    if (req.url === '/redirect') {
      res.writeHead(302, {Location: 'http://169.254.169.254/'});
      return res.end();
    }
    res.end('x'.repeat(req.url === '/big' ? 5000 : 10));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    await assert.rejects(request(base + '/', {env: {}}), /Plain http/);
    const ok = await request(base + '/', {env: {ALLOW_PRIVATE_HOSTS: '127.0.0.1'}});
    assert.equal(await ok.text(), 'x'.repeat(10));
    await assert.rejects(request(base + '/redirect', {env: {ALLOW_PRIVATE_HOSTS: '127.0.0.1'}}), /Redirect refused/);
    await assert.rejects(request(base + '/big', {env: {ALLOW_PRIVATE_HOSTS: '127.0.0.1'}, maxBytes: 1000}), /too large/);
    // A public name that resolves (or later re-resolves) to a private address is refused at connection time.
    const fakeDns = address => (host, opts, cb) => cb(null, [{address, family: 4}]);
    const result = (fn, opts = {}) => new Promise(resolve => fn('api.example.com', opts, (err, ...rest) => resolve(err || rest)));
    assert.match(String(await result(guardedLookup(false, fakeDns('10.0.0.7')))), /private address/);
    assert.match(String(await result(guardedLookup(false, fakeDns('169.254.169.254')), {all: true})), /private address/);
    assert.deepEqual(await result(guardedLookup(false, fakeDns('203.0.113.9'))), ['203.0.113.9', 4]);
    assert.deepEqual(await result(guardedLookup(true, fakeDns('192.168.1.20'))), ['192.168.1.20', 4]);
  } finally {
    server.close();
  }
});

function memoryDb() {
  const db = new DatabaseSync(':memory:');
  migrate(db, tmpdir(), () => {});
  db.exec("INSERT INTO users(id,name,pass,role) VALUES('u1','admin','x','owner')");
  return db;
}

test('Budżet: rezerwacja przed zapytaniem, limity zadania/dnia/miesiąca, tryb ścisły, równoległe rezerwacje', () => {
  const db = memoryDb();
  const settings = createSettings(db, {defaults: {dailyChars: 1e9, retentionHours: 24}});
  const usage = createUsage(db, settings);
  const budget = createBudget(db, {settings, usage});
  const call = {uid: 'u1', job: 'j1', provider: 'scaleway', model: 'm', kind: 'llm', chars: 4000, contextChars: 0, units: 40};

  assert.equal(budget.reserve(call), null, 'no price and not strict: no reservation');
  settings.update({budget: {strict: true, day: 2}});
  assert.throws(() => budget.reserve(call), e => e instanceof BudgetError && e.code === 'unknown_price');

  usage.savePrice({provider: 'scaleway', model: 'm', input: 100, output: 300, currency: 'EUR'});
  const one = maxCallCost(usage.priceFor('scaleway', 'm'), call);
  assert.ok(one > 0.5, `max cost ${one} is above the real cost of such a call`);
  const a = budget.reserve(call);
  assert.equal(a.amount, one);
  assert.throws(() => budget.reserve(call), e => e.code === 'day', 'second concurrent reservation does not fit');
  budget.release(a);
  usage.record({uid: 'u1', job: 'j1', provider: 'scaleway', model: 'm', chars: 4000, usage: {input: 4000, output: 2000}});
  assert.equal(budget.status('u1').day.spent, 1);
  assert.throws(() => budget.reserve(call), e => e.code === 'day');

  settings.update({budget: {day: 0, month: 0, job: 0.6}});
  assert.throws(() => budget.reserve(call), e => e.code === 'job');
  assert.ok(budget.reserve({...call, job: 'j2', chars: 100, units: 1}), 'another job has its own limit');

  settings.update({budget: {currency: 'USD', job: 0}});
  assert.throws(() => budget.reserve(call), e => e.code === 'currency', 'price in another currency is unknown in strict mode');

  // No usage from the provider: the reserved maximum is stored as an estimated cost.
  settings.update({budget: {currency: 'EUR'}});
  usage.record({uid: 'u1', job: 'j3', provider: 'scaleway', model: 'm', chars: 10, usage: {}, estimate: 0.25});
  const row = db.prepare("SELECT cost, cost_estimated FROM usage_events WHERE job='j3'").get();
  assert.deepEqual({...row}, {cost: 0.25, cost_estimated: 1});
});

test('SSE: tylko zdarzenia właściciela, zgrupowane, z heartbeat', async () => {
  const events = createEvents({throttle: 20, heartbeat: 1000});
  const chunks = [];
  const res = {writeHead() {}, write: c => chunks.push(c), on() {}};
  events.subscribe('u1', res);
  events.emit('u1', 'jobs', {id: 'a'});
  events.emit('u1', 'jobs', {id: 'b'});
  events.emit('u2', 'jobs', {id: 'c'});
  events.emit(null, 'scan', {id: 's'});
  await new Promise(r => setTimeout(r, 50));
  const text = chunks.join('');
  assert.match(text, /event: jobs\ndata: \{"id":"b"\}/);
  assert.doesNotMatch(text, /"a"|"c"/);
  assert.match(text, /event: scan/);
});

async function listen(server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return server.address().port;
}

test('Beta: nazwy/format/dwujęzyczne w zadaniu, pauza budżetowa z powodem, SSE, CSV, kopia i przeniesienie konfiguracji', async () => {
  process.env.ALLOW_PRIVATE_HOSTS = '127.0.0.1,localhost';
  let calls = 0;
  const mock = http.createServer(async (req, res) => {
    let b = '';
    for await (const c of req) b += c;
    calls++;
    const {items} = JSON.parse(JSON.parse(b).messages[1].content);
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({choices: [{message: {content: JSON.stringify({translations: items.map(i => ({id: i.id, text: i.text.replace('really', 'naprawdę').replace('Bye', 'Pa')}))})}, finish_reason: 'stop'}],
      usage: {prompt_tokens: 1000, completion_tokens: 500}}));
  });
  const mockPort = await listen(mock);
  const free = http.createServer();
  const port = await listen(free);
  free.close();
  const dir = await mkdtemp(join(tmpdir(), 'subflow-'));
  const start = (dataDir, extra = {}) => spawn(process.execPath, ['src/server/index.mjs'], {
    cwd: new URL('..', import.meta.url).pathname,
    env: {...process.env, APP_SECRET: 'x'.repeat(40), ADMIN_PASSWORD: 'owner-password-123', DATA_DIR: dataDir, PORT: String(port),
      SCALEWAY_API_KEY: 'sk-test-key', SCALEWAY_BASE_URL: `http://127.0.0.1:${mockPort}/v1`, SCALEWAY_MODEL: 'm', ...extra},
    stdio: 'ignore',
  });
  let child = start(dir);
  let cookie = '';
  let csrf = '';
  const call = async (method, path, body) => {
    const r = await fetch(`http://127.0.0.1:${port}${path}`, {method, headers: {cookie, ...(body ? {'content-type': 'application/json'} : {}), ...(method !== 'GET' ? {'x-csrf-token': csrf} : {})}, body: body ? JSON.stringify(body) : undefined});
    if (r.headers.get('set-cookie')) cookie = r.headers.get('set-cookie').split(';')[0];
    const type = r.headers.get('content-type') || '';
    return {status: r.status, body: type.includes('json') ? await r.json() : await r.text(), headers: r.headers};
  };
  const ready = async () => {
    for (let i = 0; i < 100; i++) {
      try { if ((await fetch(`http://127.0.0.1:${port}/api/health`)).ok) return; } catch {}
      await new Promise(r => setTimeout(r, 100));
    }
    throw Error('server did not start');
  };
  const waitJob = async (id, done = v => v.files.every(f => ['completed', 'failed'].includes(f.state))) => {
    for (let i = 0; i < 100; i++) {
      const v = (await call('GET', '/api/jobs/' + id)).body;
      if (done(v)) return v;
      await new Promise(r => setTimeout(r, 100));
    }
    throw Error('timeout');
  };
  const dir2 = await mkdtemp(join(tmpdir(), 'subflow-'));
  try {
    await ready();
    csrf = (await call('POST', '/api/auth/login', {name: 'admin', password: 'owner-password-123'})).body.csrf;
    const conn = (await call('GET', '/api/providers')).body.connections[0];

    // SSE requires a session.
    assert.equal((await fetch(`http://127.0.0.1:${port}/api/events`)).status, 401);
    const ctrl = new AbortController();
    const sse = await fetch(`http://127.0.0.1:${port}/api/events`, {headers: {cookie}, signal: ctrl.signal});
    assert.equal(sse.headers.get('content-type'), 'text/event-stream; charset=utf-8');
    const reader = sse.body.getReader();
    let streamed = '';
    const pump = (async () => {
      try {
        for (;;) {
          const {value, done} = await reader.read();
          if (done) break;
          streamed += new TextDecoder().decode(value);
        }
      } catch {}
    })();

    const preview = (await call('POST', '/api/naming/preview', {files: ['EP01.en.srt', 'EP01.EN.srt', 'Movie.ass'], template: '', suffix: '.pl', naming: {format: 'srt'}, target: 'pl'})).body;
    assert.equal(preview.ok, false);
    assert.deepEqual(preview.names.map(n => n.error || n.name), ['Duplicate output name', 'Duplicate output name', 'Movie.pl.srt']);
    assert.equal(preview.lossy, true);

    assert.equal((await call('POST', '/api/jobs', {connectionId: conn.id, source: 'en', target: 'pl', suffix: '.pl',
      files: [{name: 'a.en.srt', text: SRT}, {name: 'A.srt', text: SRT}]})).status, 400, 'case-insensitive duplicate output names are refused');

    // Upload limits, unsafe names and request checks.
    const job1 = f => call('POST', '/api/jobs', {connectionId: conn.id, source: 'en', target: 'pl', suffix: '.pl', files: f});
    assert.equal((await job1([{name: 'big.srt', text: SRT + 'x'.repeat(500001)}])).status, 400, 'file over 500 KB');
    assert.equal((await job1(Array.from({length: 51}, (_, i) => ({name: `f${i}.srt`, text: SRT})))).status, 400, 'more files than MAX_FILES');
    assert.equal((await job1([{name: 'run.exe', text: SRT}])).status, 400, 'only subtitle extensions');
    assert.equal((await job1([{name: '<img src=x onerror=alert(1)>.srt', text: SRT}])).status, 400, 'markup in a name never becomes an output name');
    assert.equal((await job1([{name: '../../etc/x.srt', text: SRT}])).status, 400, 'path in a name');
    assert.equal((await job1([{name: 'a.srt', text: SRT, output: '../a.vtt'}])).status, 400, 'path in a custom output name');
    const raw = (path, init) => fetch(`http://127.0.0.1:${port}${path}`, init);
    assert.equal((await raw('/api/jobs', {method: 'POST', headers: {cookie, 'x-csrf-token': csrf, 'content-type': 'text/plain'}, body: '{}'})).status, 415);
    assert.equal((await raw('/api/jobs', {method: 'POST', headers: {cookie, 'content-type': 'application/json'}, body: '{}'})).status, 403, 'CSRF token required');
    assert.equal((await raw('/api/backup')).status, 401, 'backups need a session');
    assert.equal((await raw('/api/glossaries/abc/csv')).status, 401);
    const page = await raw('/');
    assert.match(page.headers.get('content-security-policy'), /script-src 'self'/);
    assert.doesNotMatch(page.headers.get('content-security-policy'), /unsafe-inline/);

    const job = (await call('POST', '/api/jobs', {connectionId: conn.id, source: 'en', target: 'pl', suffix: '.pl',
      naming: {template: '{name}.{source}-{lang}', format: 'vtt', bilingual: true},
      files: [{name: 'Show.S01E01.en.srt', text: SRT}, {name: 'b.srt', text: SRT, output: 'custom name.vtt'}]})).body;
    let view = await waitJob(job.id);
    assert.deepEqual(view.files.map(f => f.output), ['Show.S01E01.en-pl.vtt', 'custom name.vtt']);
    const file = (await call('GET', `/api/jobs/${job.id}/files/${view.files[0].id}`)).body;
    assert.match(file.text, /^WEBVTT\n\n00:00:01\.000 --> 00:00:02\.500\nI <i>naprawdę<\/i>\nmean it\nI <i>really<\/i>\nmean it\n/);
    assert.match(file.raw, /^1\n00:00:01,000/, 'stored result stays in the source format for the editor');
    await new Promise(r => setTimeout(r, 600));
    assert.match(streamed, /event: jobs\ndata: \{"id":"[a-f0-9]+"\}/);

    // Budget: one call costs (1000*2 + 500*4)/1e6 = 0.004 EUR; the second reservation exceeds 0.005.
    await call('POST', '/api/prices', {provider: 'scaleway', model: 'm', input: 2, output: 4, currency: 'EUR'});
    assert.equal((await call('PATCH', '/api/settings', {budget: {job: 0.0045, strict: true}})).status, 200);
    const many = Array.from({length: 4}, (_, i) => `${i + 1}\n00:00:0${i + 1},000 --> 00:00:0${i + 1},500\nLine ${i}\n`).join('\n');
    await call('PATCH', '/api/settings', {engine: {...(await call('GET', '/api/settings')).body.engine, batchSize: 1, batchChars: 1000, context: 0}});
    const before = calls;
    const paused = (await call('POST', '/api/jobs', {connectionId: conn.id, source: 'en', target: 'pl', suffix: '.pl', files: [{name: 'budget.srt', text: many}]})).body;
    view = await waitJob(paused.id, v => v.paused);
    assert.equal(view.pauseReason, 'job');
    assert.equal(view.files[0].state, 'queued');
    assert.equal(calls - before, 1, 'only the call that fitted the budget was sent');
    assert.ok(view.files[0].unitsDone >= 1);
    const overview = (await call('GET', '/api/overview')).body;
    assert.equal(overview.jobs.paused, 1);
    assert.equal(overview.budget.currency, 'EUR');
    assert.equal(overview.diagnostics.schema, 6);
    assert.equal(overview.recent[0].pauseReason, 'job');
    await call('PATCH', '/api/settings', {budget: {job: 0}});
    await call('POST', `/api/jobs/${paused.id}/resume`, {});
    view = await waitJob(paused.id);
    assert.equal(view.files[0].state, 'completed');
    assert.equal(view.pauseReason, null);

    // Glossary CSV.
    const gl = (await call('POST', '/api/glossaries', {name: 'Serial'})).body;
    const bad = await call('POST', `/api/glossaries/${gl.id}/csv`, {text: 'term;gender\nKai;zz\n'});
    assert.equal(bad.status, 400);
    assert.match(bad.body.error, /line 2/);
    const imported = (await call('POST', `/api/glossaries/${gl.id}/csv`, {text: 'rodzaj;termin;tłumaczenie;płeć;uwagi\npostać;Kai;Kai;m;\ntermin;Sunset Bay;Zatoka Zachodu;;"miejsce; plaża"\n'})).body;
    assert.deepEqual([imported.added, imported.updated], [2, 0]);
    const again = (await call('POST', `/api/glossaries/${gl.id}/csv`, {text: 'kind,term,translation\nterm,sunset bay,Zatoka Zachodnia\n'})).body;
    assert.deepEqual([again.added, again.updated], [0, 1]);
    const csv = await call('GET', `/api/glossaries/${gl.id}/csv`);
    assert.match(csv.headers.get('content-disposition'), /attachment/);
    assert.match(csv.body, /^﻿?kind,term,translation,gender,notes\r\ncharacter,Kai,Kai,m,\r\nterm,Sunset Bay,Zatoka Zachodnia,,"miejsce; plaża"\r\n$/);

    // Database backups.
    const made = await call('POST', '/api/backup', {});
    assert.equal(made.status, 201);
    assert.match(made.body.name, /^subflow-manual-.*\.sqlite$/);
    const list = (await call('GET', '/api/backup')).body;
    assert.ok(list.some(b => b.name === made.body.name));
    const dl = await fetch(`http://127.0.0.1:${port}/api/backup/file?name=${encodeURIComponent(made.body.name)}`, {headers: {cookie}});
    assert.equal(dl.status, 200);
    assert.equal(Buffer.from(await dl.arrayBuffer()).subarray(0, 15).toString(), 'SQLite format 3');
    assert.equal((await call('GET', '/api/backup/file?name=..%2F..%2Fetc%2Fpasswd')).status, 404);

    // Config export: without keys, with keys under a passphrase; never the raw key in the plain export.
    const plain = (await call('POST', '/api/backup/config/export', {})).body;
    assert.equal(plain.connections[0].key, null);
    assert.doesNotMatch(JSON.stringify(plain), /sk-test-key/);
    assert.equal((await call('POST', '/api/backup/config/export', {includeSecrets: true, passphrase: 'short'})).status, 400);
    const locked = (await call('POST', '/api/backup/config/export', {includeSecrets: true, passphrase: 'correct horse battery'})).body;
    assert.equal(locked.connections[0].key.kdf, 'scrypt');
    assert.doesNotMatch(JSON.stringify(locked), /sk-test-key/);
    assert.equal(locked.glossaries[0].entries.length, 2);

    // Restore on a fresh instance with a different APP_SECRET.
    child.kill();
    await once(child, 'exit');
    child = start(dir2, {APP_SECRET: 'y'.repeat(40), SCALEWAY_API_KEY: ''});
    await ready();
    cookie = '';
    csrf = (await call('POST', '/api/auth/login', {name: 'admin', password: 'owner-password-123'})).body.csrf;
    assert.equal((await call('POST', '/api/backup/config/import', {config: locked, passphrase: 'wrong passphrase!'})).status, 400);
    assert.equal((await call('POST', '/api/backup/config/import', {config: {...locked, format: 'x'}})).status, 400);
    const broken = structuredClone(locked);
    broken.profiles.push({id: 'abcdef0123', name: 'x', connectionId: 'ffffffffff'});
    assert.equal((await call('POST', '/api/backup/config/import', {config: broken, passphrase: 'correct horse battery'})).status, 400);
    assert.equal((await call('GET', '/api/glossaries')).body.length, 0, 'a rejected import changes nothing');
    const restored = await call('POST', '/api/backup/config/import', {config: locked, passphrase: 'correct horse battery'});
    assert.equal(restored.status, 200);
    assert.equal(restored.body.keys, 1);
    const conns = (await call('GET', '/api/providers')).body.connections;
    const again2 = conns.find(c => c.id === conn.id);
    assert.ok(again2.hasKey && again2.active);
    assert.equal((await call('GET', '/api/glossaries')).body.length, 1);
    assert.equal((await call('GET', '/api/settings')).body.budget.currency, 'EUR');
    const after = (await call('POST', '/api/jobs', {connectionId: conn.id, source: 'en', target: 'pl', suffix: '.pl', files: [{name: 'r.srt', text: SRT}]})).body;
    assert.equal((await waitJob(after.id)).files[0].state, 'completed', 'restored key works with the new APP_SECRET');

    ctrl.abort();
    await pump;
  } finally {
    child.kill();
    mock.close();
    await rm(dir, {recursive: true, force: true});
    await rm(dir2, {recursive: true, force: true});
  }
});

test('Interfejs nie wstawia HTML z danych (ochrona XSS)', async () => {
  const {readdirSync, readFileSync} = await import('node:fs');
  const dir = new URL('../src/web/js/', import.meta.url);
  const files = readdirSync(dir, {recursive: true}).filter(f => f.endsWith('.mjs'));
  const bad = files.filter(f => /\.innerHTML|\.outerHTML|insertAdjacentHTML|document\.write|\beval\(|new Function\(/.test(readFileSync(new URL(f, dir), 'utf8')));
  assert.deepEqual(bad, []);
  const html = readFileSync(new URL('../src/web/index.html', import.meta.url), 'utf8');
  assert.doesNotMatch(html, /<script(?![^>]*\bsrc=)[^>]*>/, 'no inline scripts');
});

test('OpenAPI opisuje każdą trasę API', async () => {
  const {readFileSync} = await import('node:fs');
  const routes = readFileSync(new URL('../src/server/routes.mjs', import.meta.url), 'utf8');
  const doc = readFileSync(new URL('../docs/api/openapi.yaml', import.meta.url), 'utf8');
  const documented = new Set();
  let path = null;
  for (const line of doc.split('\n')) {
    const p = line.match(/^ {2}(\/api\/\S+):$/);
    if (p) path = p[1];
    const m = line.match(/^ {4}(get|post|put|patch|delete):$/);
    if (m && path) documented.add(`${m[1].toUpperCase()} ${path}`);
  }
  const missing = [...routes.matchAll(/r\.add\('([A-Z]+)', '(\/api\/[^']+)'/g)]
    .map(m => `${m[1]} ${m[2].replace(/:(\w+)/g, '{$1}')}`)
    .filter(r => !documented.has(r));
  assert.deepEqual(missing, []);
});

test('Szablon Unraid: obraz, port, /data i tylko zmienne, które aplikacja czyta', async () => {
  const {readFileSync, readdirSync} = await import('node:fs');
  const xml = readFileSync(new URL('../unraid/subflow.xml', import.meta.url), 'utf8');
  assert.match(xml, /<Repository>ghcr\.io\/gadziunet\/subflow:latest<\/Repository>/);
  assert.match(xml, /Target="8080"[^>]*Type="Port"/);
  assert.match(xml, /Target="\/data"[^>]*Type="Path"/);
  assert.match(xml, /--user 0:0 --read-only --tmpfs \/tmp:size=256m --cap-drop=ALL --cap-add=CHOWN --cap-add=SETUID --cap-add=SETGID --cap-add=DAC_READ_SEARCH --security-opt=no-new-privileges:true/);
  assert.match(xml, /Target="PUID"[^>]*>99</);
  for (const secret of ['APP_SECRET', 'ADMIN_PASSWORD', 'SCALEWAY_API_KEY']) assert.match(xml, new RegExp(`Target="${secret}"[^>]*Mask="true"`));
  const src = readdirSync(new URL('../src/server/', import.meta.url), {recursive: true}).filter(f => f.endsWith('.mjs'))
    .map(f => readFileSync(new URL('../src/server/' + f, import.meta.url), 'utf8')).join('\n');
  const vars = [...xml.matchAll(/Target="([A-Z_]+)"[^>]*Type="Variable"/g)].map(m => m[1]);
  assert.ok(vars.length >= 10);
  const entry = readFileSync(new URL('../docker/entrypoint.sh', import.meta.url), 'utf8');
  assert.deepEqual(vars.filter(v => !src.includes('env.' + v) && !src.includes(`'${v}'`) && !entry.includes('${' + v)), [], 'every variable in the template is read by the server');
});
