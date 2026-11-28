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

async function listen(server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return server.address().port;
}

test('Etap 4: profil ze słownikiem, edytor z wersjami, pamięć tłumaczeń', async () => {
  const bodies = [];
  const mock = http.createServer(async (req, res) => {
    let b = '';
    for await (const c of req) b += c;
    const body = JSON.parse(b);
    bodies.push(body);
    const {items} = JSON.parse(body.messages[1].content);
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({choices: [{message: {content: JSON.stringify({translations: items.map(i => ({id: i.id, text: 'PL ' + i.text}))})}, finish_reason: 'stop'}], usage: {prompt_tokens: 10, completion_tokens: 5}}));
  });
  const mockPort = await listen(mock);
  const free = http.createServer();
  const port = await listen(free);
  free.close();
  const dir = await mkdtemp(join(tmpdir(), 'subflow-'));
  const child = spawn(process.execPath, ['src/server/index.mjs'], {
    cwd: new URL('..', import.meta.url).pathname,
    env: {...process.env, APP_SECRET: 'x'.repeat(40), ADMIN_PASSWORD: 'owner-password-123', DATA_DIR: dir, PORT: String(port),
      SCALEWAY_API_KEY: 'k', SCALEWAY_BASE_URL: `http://127.0.0.1:${mockPort}/v1`, SCALEWAY_MODEL: 'm-default'},
    stdio: 'ignore',
  });
  let cookie = '';
  let csrf = '';
  const call = async (method, path, body) => {
    const r = await fetch(`http://127.0.0.1:${port}${path}`, {method, headers: {cookie, ...(body ? {'content-type': 'application/json'} : {}), ...(method !== 'GET' ? {'x-csrf-token': csrf} : {})}, body: body ? JSON.stringify(body) : undefined});
    if (r.headers.get('set-cookie')) cookie = r.headers.get('set-cookie').split(';')[0];
    return {status: r.status, body: await r.json()};
  };
  const waitJob = async id => {
    for (let i = 0; i < 100; i++) {
      const v = (await call('GET', '/api/jobs/' + id)).body;
      if (v.files.every(f => ['completed', 'failed'].includes(f.state))) return v;
      await new Promise(r => setTimeout(r, 100));
    }
    throw Error('timeout');
  };
  try {
    for (let i = 0; i < 100; i++) {
      try { if ((await fetch(`http://127.0.0.1:${port}/api/health`)).ok) break; } catch {}
      await new Promise(r => setTimeout(r, 100));
    }
    csrf = (await call('POST', '/api/auth/login', {name: 'admin', password: 'owner-password-123'})).body.csrf;
    const conn = (await call('GET', '/api/providers')).body.connections[0];

    const gl = (await call('POST', '/api/glossaries', {name: 'Mój serial'})).body;
    await call('POST', `/api/glossaries/${gl.id}/entries`, {kind: 'character', term: 'Kai', translation: 'Kai', gender: 'm'});
    await call('POST', `/api/glossaries/${gl.id}/entries`, {kind: 'term', term: 'Sunset Bay', translation: 'Zatoka Zachodu'});
    await call('POST', `/api/glossaries/${gl.id}/entries`, {kind: 'character', term: 'Mira', translation: 'Mira', gender: 'f'});
    const presets = (await call('GET', '/api/profiles')).body.presets;
    const quality = presets.find(p => p.key === 'quality');
    assert.equal((await call('POST', '/api/profiles', {name: 'Zły', connectionId: conn.id, model: '', source: 'en', target: 'pl', suffix: '', options: {}})).status, 400);
    const profile = (await call('POST', '/api/profiles', {name: 'Jakość', connectionId: conn.id, model: 'm-profile', source: 'en', target: 'pl', suffix: '.pl',
      glossaryId: gl.id, options: {...quality.options, prompt: 'Styl profilu'}, engine: quality.engine})).body;
    assert.equal(profile.glossaryId, gl.id);

    const srt = '1\n00:00:01,000 --> 00:00:02,000\nKai, wait for me at <i>Sunset Bay</i>.\n\n2\n00:00:03,000 --> 00:00:04,000\nOkay.\n';
    const job = (await call('POST', '/api/jobs', {profileId: profile.id, files: [{name: 'ep.en.srt', text: srt}]})).body;
    let view = await waitJob(job.id);
    assert.equal(view.files[0].state, 'completed');
    assert.equal(view.files[0].output, 'ep.pl.srt', 'profile suffix replaces the language code');
    assert.equal(view.settings.profileName, 'Jakość');
    assert.equal(view.settings.model, 'm-profile');
    assert.equal(view.settings.engine.batchSize, 40);
    assert.equal(view.settings.glossary.entries.length, 3);
    const sent = bodies.at(-1);
    assert.equal(sent.model, 'm-profile');
    assert.equal(sent.temperature, 0.1);
    assert.match(sent.messages[0].content, /^Styl profilu/);
    const payload = JSON.parse(sent.messages[1].content);
    assert.deepEqual(payload.glossary, [{term: 'Kai', translation: 'Kai', gender: 'm'}, {term: 'Sunset Bay', translation: 'Zatoka Zachodu'}], 'only relevant entries, gender only for characters');

    await call('POST', `/api/glossaries/${gl.id}/entries`, {kind: 'term', term: 'Okay', translation: 'Dobra'});
    assert.equal((await call('GET', '/api/jobs/' + job.id)).body.settings.glossary.entries.length, 3, 'job keeps its glossary snapshot');

    const fileBase = `/api/jobs/${job.id}/files/${view.files[0].id}`;
    const units = (await call('GET', fileBase + '/units')).body;
    assert.equal(units.mode, 'units');
    assert.deepEqual(units.units.map(u => u.time), ['00:00:01,000 --> 00:00:02,000', '00:00:03,000 --> 00:00:04,000']);
    assert.equal(units.units[0].translation, 'PL Kai, wait for me at <i>Sunset Bay</i>.');
    const saved = await call('PUT', fileBase + '/units', {changes: {c001: 'Kai, czekaj na mnie w\nZatoce Zachodu.'}});
    assert.equal(saved.status, 200);
    assert.deepEqual(saved.body.tagWarnings, ['c001'], 'removed <i> tag is reported');
    assert.equal((await call('PUT', fileBase + '/units', {changes: {c002: '   '}})).status, 400);
    assert.equal((await call('PUT', fileBase, {text: srt.replace('00:00:03,000', '00:00:09,000')})).status, 400, 'timings cannot change');
    let text = (await call('GET', fileBase)).body.text;
    assert.match(text, /^1\n00:00:01,000 --> 00:00:02,000\nKai, czekaj na mnie w\nZatoce Zachodu\.\n\n2\n/);
    await call('PUT', fileBase + '/units', {changes: {c002: 'Dobra.'}});
    const versions = (await call('GET', fileBase + '/versions')).body;
    assert.equal(versions.length, 2);
    const restored = await call('POST', `${fileBase}/versions/${versions[1].id}/restore`, {});
    assert.equal(restored.status, 200);
    text = (await call('GET', fileBase)).body.text;
    assert.match(text, /PL Kai, wait for me at <i>Sunset Bay<\/i>\./, 'first version restored');
    assert.equal((await call('GET', fileBase + '/versions')).body.length, 3);

    assert.equal((await call('PATCH', '/api/settings', {memory: {enabled: true}})).status, 200);
    const first = (await call('POST', '/api/jobs', {connectionId: conn.id, source: 'en', target: 'pl', suffix: '.PL', files: [{name: 'm.srt', text: srt}]})).body;
    await waitJob(first.id);
    const callsBefore = bodies.length;
    const second = (await call('POST', '/api/jobs', {connectionId: conn.id, source: 'en', target: 'pl', suffix: '.PL', files: [{name: 'm.srt', text: srt}]})).body;
    view = await waitJob(second.id);
    assert.equal(view.files[0].state, 'completed');
    assert.equal(bodies.length, callsBefore, 'second identical file served from memory');
    assert.ok((await call('GET', '/api/memory')).body.hits >= 2);
  } finally {
    child.kill();
    mock.close();
    await rm(dir, {recursive: true, force: true});
  }
});
