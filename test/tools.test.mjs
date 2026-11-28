import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {migrate} from '../src/server/db.mjs';
import {parse} from '../src/server/subtitles.mjs';
import {translateUnits, planBatches} from '../src/server/engine.mjs';
import {createGlossaries, relevantEntries} from '../src/server/glossaries.mjs';
import {createMemory} from '../src/server/memory.mjs';
import {createEmby} from '../src/server/emby.mjs';
import {createSealer} from '../src/server/crypto.mjs';

// Mock servers run on loopback; real installs list local hosts explicitly.
process.env.ALLOW_PRIVATE_HOSTS = '127.0.0.1,localhost,emby.example.com';

function db() {
  const d = new DatabaseSync(':memory:');
  migrate(d, '/tmp', () => {});
  return d;
}

function settingsStub(initial = {}) {
  const store = {memory: {enabled: true}, ...initial};
  return {get: k => store[k], read: k => store[k], write: (k, v) => { store[k] = v; }};
}

const srt = n => Array.from({length: n}, (_, i) => `${i + 1}\n00:00:0${i % 10},000 --> 00:00:0${i % 10},500\nLine ${i < 2 ? 'same' : i}\n`).join('\n');

test('Słownik: hasła, walidacja, tylko pasujące hasła do zapytania', () => {
  const g = createGlossaries(db());
  const gl = g.create({name: 'Serial'});
  g.addEntry(gl.id, {kind: 'character', term: 'Kai', translation: 'Kai', gender: 'm', notes: 'starszy brat'});
  g.addEntry(gl.id, {kind: 'term', term: 'Sunset Bay', translation: 'Zatoka Zachodu', gender: 'f'});
  assert.throws(() => g.addEntry(gl.id, {term: ''}), /Invalid term/);
  assert.throws(() => g.addEntry(gl.id, {term: 'x', gender: 'q'}), /Invalid gender/);
  const snap = g.snapshot(gl.id);
  assert.equal(snap.entries.length, 2);
  assert.equal(snap.entries.find(e => e.term === 'Sunset Bay').gender, '', 'gender only for characters');
  assert.deepEqual(relevantEntries(snap.entries, ['We meet at sunset bay', 'ok']).map(e => e.term), ['Sunset Bay']);
  assert.deepEqual(relevantEntries(snap.entries, ['Nothing here']), []);
});

test('Pamięć tłumaczeń: drugi przebieg bez zapytań, klucz zależy od modelu, promptu i słownika', async () => {
  const d = db();
  const memory = createMemory(d, settingsStub());
  const {units} = parse(srt(6), 'srt');
  const engine = {batchSize: 3, batchChars: 6000, context: 2, concurrency: 1, retries: 1};
  const snapshot = {source: 'en', target: 'pl', provider: 'scaleway', model: 'm1', options: {}, glossary: null};
  let calls = 0;
  const run = snap => translateUnits({
    units, plan: planBatches(units, engine), engine, sleep: async () => {},
    memory: memory.binder(snap, units, engine),
    call: async req => {
      calls++;
      return {translations: new Map(req.items.map(i => [i.id, 'PL ' + i.text])), usage: {}, truncated: false};
    },
  });
  await run(snapshot);
  assert.equal(calls, 2);
  const again = await run(snapshot);
  assert.equal(calls, 2, 'everything served from memory');
  assert.equal(again.get('c004'), 'PL Line 3');
  await run({...snapshot, model: 'm2'});
  assert.equal(calls, 4, 'other model -> no memory hits');
  await run({...snapshot, options: {prompt: 'inny styl'}});
  assert.equal(calls, 6, 'other prompt -> no memory hits');
  assert.ok(memory.stats().hits >= 6);
  assert.ok(memory.clear() > 0);
  const off = createMemory(d, settingsStub({memory: {enabled: false}}));
  assert.equal(off.binder(snapshot, units, engine), null);
});

test('Emby: klucz zaszyfrowany i niewidoczny, test, odświeżenie ścieżek lub całej biblioteki, tylko gdy włączone', async () => {
  const seen = [];
  const fetchImpl = async (url, opts) => {
    seen.push({url, method: opts.method, token: opts.headers['X-Emby-Token'], body: opts.body ? JSON.parse(opts.body) : null});
    if (url.endsWith('/System/Info')) return new Response(JSON.stringify({ServerName: 'Domowy', Version: '4.9.1'}), {status: 200});
    return new Response('', {status: 204});
  };
  const store = {};
  const settings = {read: k => store[k], write: (k, v) => { store[k] = v; }};
  const emby = createEmby({settings, sealer: createSealer('x'.repeat(40)), roots: () => [{id: 'r1', name: 'Seriale'}], fetchImpl, log: () => {}});
  assert.throws(() => emby.update({enabled: true, url: 'http://emby.example.com:8096'}), /URL and an API key/);
  assert.throws(() => emby.update({url: 'ftp://x'}), /Invalid Emby URL/);
  const view = emby.update({url: 'http://emby.example.com:8096/', key: 'emby-secret-key-123', enabled: true, refreshAfterSave: true, pathMap: {r1: '/mnt/media/seriale/', unknown: '/x'}});
  assert.ok(!JSON.stringify(view).includes('emby-secret-key-123'));
  assert.ok(!JSON.stringify(store).includes('emby-secret-key-123'), 'key is stored encrypted');
  assert.deepEqual(view.pathMap, {r1: '/mnt/media/seriale'});
  assert.deepEqual(await emby.test(), {ok: true, serverName: 'Domowy', version: '4.9.1'});
  assert.equal(seen[0].url, 'http://emby.example.com:8096/System/Info');
  assert.equal(seen[0].token, 'emby-secret-key-123');

  await emby.afterWrite('r1', 'Show A/Ep01.pl.srt');
  assert.deepEqual(seen.at(-1), {url: 'http://emby.example.com:8096/Library/Media/Updated', method: 'POST', token: 'emby-secret-key-123',
    body: {Updates: [{Path: '/mnt/media/seriale/Show A/Ep01.pl.srt', UpdateType: 'Created'}]}});
  const full = await emby.refresh('r2', ['x']);
  assert.equal(full.mode, 'full');
  assert.equal(seen.at(-1).url, 'http://emby.example.com:8096/Library/Refresh');
  emby.update({refreshAfterSave: false});
  const before = seen.length;
  assert.equal(await emby.afterWrite('r1', 'a.srt'), null);
  assert.equal(seen.length, before, 'no call when automatic refresh is off');
});
