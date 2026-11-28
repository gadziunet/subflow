import {test} from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {once} from 'node:events';
import {translateBatch, validateOptions, testConnection, ProviderError} from '../src/server/providers.mjs';

// Mock servers run on loopback; real installs list local hosts explicitly.
process.env.ALLOW_PRIVATE_HOSTS = '127.0.0.1,localhost,emby.example.com';

async function mock(handler) {
  const seen = [];
  const server = http.createServer(async (req, res) => {
    let body = '';
    for await (const c of req) body += c;
    const entry = {method: req.method, url: req.url, headers: req.headers, body: body ? JSON.parse(body) : null};
    seen.push(entry);
    const out = await handler(entry);
    res.writeHead(out.status || 200, {'Content-Type': 'application/json', ...(out.headers || {})});
    res.end(typeof out.body === 'string' ? out.body : JSON.stringify(out.body));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return {url: `http://127.0.0.1:${server.address().port}`, seen, close: () => server.close()};
}

const req = {items: [{id: 'c001', text: 'Hello <x1/>world'}], context: [{id: 'c000', source: 'Hi', translation: 'Cześć'}], source: 'en', target: 'pl'};
const chat = (content, extra = {}) => ({body: {choices: [{message: {content}, finish_reason: 'stop'}], usage: {prompt_tokens: 120, completion_tokens: 30, completion_tokens_details: {reasoning_tokens: 5}, prompt_tokens_details: {cached_tokens: 100}}, ...extra}});

test('Scaleway: json_schema, tylko ustawione parametry, max_tokens, odczyt tokenów', async () => {
  const m = await mock(() => chat('{"translations":[{"id":"c001","text":"Witaj <x1/>świecie"}]}'));
  try {
    const opts = validateOptions('scaleway', {temperature: 0.2, max_tokens: 4096, prompt: 'Mój styl'});
    const r = await translateBatch({type: 'scaleway', baseUrl: m.url + '/v1/', key: 'k', model: 'm1'}, opts, req);
    const b = m.seen[0].body;
    assert.equal(m.seen[0].url, '/v1/chat/completions');
    assert.equal(m.seen[0].headers.authorization, 'Bearer k');
    assert.equal(b.response_format.type, 'json_schema');
    assert.equal(b.max_tokens, 4096);
    assert.equal(b.temperature, 0.2);
    assert.ok(!('top_p' in b) && !('frequency_penalty' in b) && !('max_completion_tokens' in b), 'unset params are not sent');
    assert.match(b.messages[0].content, /^Mój styl/);
    assert.match(b.messages[0].content, /Technical rules/);
    const payload = JSON.parse(b.messages[1].content);
    assert.deepEqual(payload.items, req.items);
    assert.deepEqual(payload.context, req.context);
    assert.equal(r.translations.get('c001'), 'Witaj <x1/>świecie');
    assert.deepEqual(r.usage, {chars: 11, input: 120, output: 30, reasoning: 5, cached: 100});
  } finally {
    m.close();
  }
});

test('OpenAI: max_completion_tokens i reasoning_effort; Scaleway nie przyjmuje frequency_penalty', async () => {
  const m = await mock(() => chat('{"translations":[{"id":"c001","text":"x <x1/>y"}]}'));
  try {
    await translateBatch({type: 'openai', baseUrl: m.url, key: 'k', model: 'm'}, validateOptions('openai', {max_tokens: 100, reasoning_effort: 'low'}), req);
    const b = m.seen[0].body;
    assert.equal(b.max_completion_tokens, 100);
    assert.equal(b.reasoning_effort, 'low');
    assert.ok(!('temperature' in b) && !('max_tokens' in b));
    assert.deepEqual(validateOptions('scaleway', {frequency_penalty: 1, reasoning_effort: 'low'}), {}, 'unsupported params dropped');
  } finally {
    m.close();
  }
});

test('Walidacja parametrów i zakazane klucze w dodatkowym JSON', () => {
  assert.throws(() => validateOptions('scaleway', {temperature: 5}), /temperature/);
  assert.throws(() => validateOptions('openai', {extra: '{"model":"other"}'}), /not allowed: model/);
  assert.throws(() => validateOptions('openai', {extra: {messages: []}}), /not allowed/);
  assert.deepEqual(validateOptions('openai', {extra: '{"service_tier":"flex"}'}), {extra: {service_tier: 'flex'}});
  assert.deepEqual(validateOptions('deepl', {temperature: 0.5, prompt: 'x', timeout: 30}), {timeout: 30}, 'classic MT has no prompt/temperature');
});

test('Odpowiedź z <think> i ```json, ucięta odpowiedź, zduplikowane ID', async () => {
  const m = await mock(() => chat('<think>hmm</think>```json\n{"translations":[{"id":"c001","text":"a <x1/>b"},{"id":"c001","text":"dup"}]}\n```', {choices: [{message: {content: '<think>hmm</think>```json\n{"translations":[{"id":"c001","text":"a <x1/>b"},{"id":"c001","text":"dup"}]}\n```'}, finish_reason: 'length'}]}));
  try {
    const r = await translateBatch({type: 'scaleway', baseUrl: m.url, key: 'k', model: 'm'}, {}, req);
    assert.equal(r.truncated, true);
    assert.equal(r.translations.has('c001'), false, 'duplicated id is rejected');
  } finally {
    m.close();
  }
});

test('Błędy HTTP: kody, Retry-After, 416 od Scaleway, niepoprawny JSON', async () => {
  const responses = [
    {status: 401, body: {message: 'bad key'}},
    {status: 429, body: {}, headers: {'Retry-After': '9'}},
    {status: 503, body: 'down'},
    {status: 416, body: {detail: 'max_completion_tokens is limited for this model'}},
    {body: {choices: [{message: {content: 'not json'}}]}},
  ];
  let i = 0;
  const m = await mock(() => responses[i++]);
  try {
    const conn = {type: 'scaleway', baseUrl: m.url, key: 'secret-key-xyz', model: 'm'};
    const codes = [];
    for (let k = 0; k < responses.length; k++) {
      try {
        await translateBatch(conn, {}, req);
      } catch (e) {
        assert.ok(e instanceof ProviderError);
        assert.ok(!e.message.includes('secret-key-xyz'));
        codes.push([e.code, e.status, e.retryAfter, e.transient]);
      }
    }
    assert.deepEqual(codes, [['auth', 401, 0, false], ['rate_limit', 429, 9, true], ['server', 503, 0, true], ['request', 416, 0, false], ['invalid', 0, 0, false]]);
  } finally {
    m.close();
  }
});

test('Gemini: systemInstruction, generationConfig, usageMetadata, MAX_TOKENS', async () => {
  const m = await mock(() => ({body: {candidates: [{content: {parts: [{text: '{"translations":[{"id":"c001","text":"a <x1/>b"}]}'}]}, finishReason: 'MAX_TOKENS'}], usageMetadata: {promptTokenCount: 50, candidatesTokenCount: 9, thoughtsTokenCount: 3}}}));
  try {
    const r = await translateBatch({type: 'gemini', baseUrl: m.url, key: 'g', model: 'gm'}, validateOptions('gemini', {temperature: 0.1, max_tokens: 500}), req);
    const b = m.seen[0].body;
    assert.equal(m.seen[0].url, '/models/gm:generateContent');
    assert.equal(m.seen[0].headers['x-goog-api-key'], 'g');
    assert.deepEqual(b.generationConfig, {responseMimeType: 'application/json', temperature: 0.1, maxOutputTokens: 500});
    assert.ok(b.systemInstruction.parts[0].text.includes('Technical rules'));
    assert.equal(r.truncated, true);
    assert.deepEqual([r.usage.input, r.usage.output, r.usage.reasoning], [50, 9, 3]);
  } finally {
    m.close();
  }
});

test('DeepL i Google: znaczniki jako XML/HTML, encje dekodowane', async () => {
  const m = await mock(e => (e.url.startsWith('/v2/translate')
    ? {body: {translations: [{text: 'Witaj <x1/>świecie'}]}}
    : {body: {data: {translations: [{translatedText: 'Witaj <x1></x1>&quot;świecie&quot;'}]}}}));
  try {
    const d = await translateBatch({type: 'deepl', baseUrl: m.url, key: 'd'}, {}, req);
    assert.equal(m.seen[0].body.tag_handling, 'xml');
    assert.equal(m.seen[0].body.target_lang, 'PL');
    assert.equal(d.translations.get('c001'), 'Witaj <x1/>świecie');
    const g = await translateBatch({type: 'google', baseUrl: m.url, key: 'g'}, {}, req);
    assert.equal(m.seen[1].body.format, 'html');
    assert.equal(g.translations.get('c001'), 'Witaj <x1></x1>"świecie"');
    assert.equal(g.usage.input, null);
    assert.equal(g.usage.chars, 11);
  } finally {
    m.close();
  }
});

test('Test połączenia: lista modeli, brak wybranego modelu', async () => {
  const m = await mock(() => ({body: {data: [{id: 'qwen'}, {id: 'mistral'}]}}));
  try {
    const r = await testConnection({type: 'scaleway', baseUrl: m.url + '/v1', key: 'k', model: 'gemma'});
    assert.deepEqual(r.models, ['mistral', 'qwen']);
    assert.equal(r.modelFound, false);
  } finally {
    m.close();
  }
});
