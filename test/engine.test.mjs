import {test} from 'node:test';
import assert from 'node:assert/strict';
import {parse, rebuild, verifyRebuilt} from '../src/server/subtitles.mjs';
import {translateUnits, planBatches, StopError} from '../src/server/engine.mjs';
import {ProviderError} from '../src/server/providers.mjs';

const ENGINE = {batchSize: 4, batchChars: 6000, context: 2, concurrency: 1, retries: 2};

function srt(n, extra = '') {
  let s = '';
  for (let i = 1; i <= n; i++) s += `${i}\n00:00:${String(i).padStart(2, '0')},000 --> 00:00:${String(i).padStart(2, '0')},500\nLine ${i}${extra}\n\n`;
  return s;
}

const translateAll = items => new Map(items.map(i => [i.id, 'PL ' + i.text]));
const ok = items => ({translations: translateAll(items), usage: {chars: 1, input: 10, output: 10}, truncated: false});

async function run(units, call, extra = {}) {
  const calls = [];
  const sleeps = [];
  const usage = [];
  const result = await translateUnits({
    units,
    plan: planBatches(units, extra.engine || ENGINE),
    engine: extra.engine || ENGINE,
    call: async req => {
      calls.push(req);
      return call(req, calls.length);
    },
    onCall: e => usage.push(e),
    sleep: async ms => { sleeps.push(ms); },
    random: () => 0.5,
    ...extra,
  });
  return {result, calls, sleeps, usage};
}

test('Partie i kontekst: kontekst z poprzednich dialogów, nie tłumaczony ponownie', async () => {
  const {units} = parse(srt(10), 'srt');
  const {result, calls} = await run(units, req => ok(req.items));
  assert.deepEqual(calls.map(c => c.items.length), [4, 4, 2]);
  assert.deepEqual(calls[0].context, []);
  assert.deepEqual(calls[1].context.map(c => c.id), ['c003', 'c004']);
  assert.equal(calls[1].context[1].translation, 'PL Line 4');
  assert.ok(!calls[1].items.some(i => i.id === 'c004'), 'context is not sent for translation');
  assert.equal(result.size, 10);
});

test('Limit znaków partii', () => {
  const {units} = parse(srt(6, ' ' + 'x'.repeat(40)), 'srt');
  const plan = planBatches(units, {...ENGINE, batchSize: 80, batchChars: 100});
  assert.deepEqual(plan.map(b => b.length), [2, 2, 2]);
});

test('Brakujące, zduplikowane i obce ID: ponowienie tylko błędnych pozycji', async () => {
  const {units} = parse(srt(4), 'srt');
  const {calls, result} = await run(units, (req, n) => {
    if (n === 1) {
      const t = translateAll(req.items);
      t.delete('c002');
      t.set('c999', 'obcy');
      t.set('c003', '');
      return {translations: t, usage: {}, truncated: false};
    }
    return ok(req.items);
  });
  assert.deepEqual(calls[1].items.map(i => i.id), ['c002', 'c003']);
  assert.equal(result.get('c003'), 'PL Line 3');
  assert.ok(!result.has('c999'));
});

test('Ucięta odpowiedź: partia jest dzielona', async () => {
  const {units} = parse(srt(4), 'srt');
  const {calls} = await run(units, req => {
    if (req.items.length > 2) {
      const t = translateAll(req.items.slice(0, 1));
      return {translations: t, usage: {}, truncated: true};
    }
    return ok(req.items);
  });
  assert.deepEqual(calls.map(c => c.items.length), [4, 2, 1]);
});

test('429 i 5xx: ponowienie z czekaniem (Retry-After i backoff)', async () => {
  const {units} = parse(srt(2), 'srt');
  const {calls, sleeps, usage} = await run(units, (req, n) => {
    if (n === 1) throw new ProviderError('rate_limit', 'Provider HTTP 429', 429, 7);
    if (n === 2) throw new ProviderError('server', 'Provider HTTP 503', 503);
    return ok(req.items);
  });
  assert.equal(calls.length, 3);
  assert.deepEqual(sleeps, [7000, 2000]);
  assert.deepEqual(usage.map(u => u.ok), [false, false, true]);
});

test('401 i 404: błąd od razu, bez ponawiania', async () => {
  const {units} = parse(srt(2), 'srt');
  let n = 0;
  await assert.rejects(run(units, () => { n++; throw new ProviderError('auth', 'Provider HTTP 401', 401); }), /401/);
  assert.equal(n, 1);
});

test('Wyczerpane ponowienia przy timeout: błąd', async () => {
  const {units} = parse(srt(1), 'srt');
  let n = 0;
  await assert.rejects(run(units, () => { n++; throw new ProviderError('timeout', 'Provider timeout'); }), /timeout/);
  assert.equal(n, ENGINE.retries + 1);
});

test('Niepoprawny JSON: ponowienie, potem podział partii', async () => {
  const {units} = parse(srt(4), 'srt');
  const {calls, result} = await run(units, req => {
    if (req.items.length > 2) throw new ProviderError('invalid', 'Model returned invalid JSON');
    return ok(req.items);
  });
  assert.deepEqual(calls.map(c => c.items.length), [4, 4, 4, 2, 2]);
  assert.equal(result.size, 4);
});

test('Placeholdery: zgubiony znacznik -> ponowienie, uparcie zły -> tłumaczenie fragmentów', async () => {
  const src = '1\n00:00:01,000 --> 00:00:02,000\nI <i>really</i> mean it\n';
  const parsed = parse(src, 'srt');
  const {calls, result} = await run(parsed.units, req => {
    if (req.items[0].id === 'c001') return {translations: new Map([['c001', 'Naprawdę tak myślę']]), usage: {}, truncated: false};
    return ok(req.items);
  });
  assert.equal(calls.length, ENGINE.retries + 2);
  assert.deepEqual(calls.at(-1).items.map(i => i.text), ['I', 'really', 'mean it']);
  const out = rebuild(parsed, result);
  assert.equal(out, '1\n00:00:01,000 --> 00:00:02,000\nPL I <i>PL really</i> PL mean it\n');
  verifyRebuilt(src, out, 'srt');
});

test('Model, który zawsze się myli: zadanie kończy się błędem, nie pętlą', async () => {
  const {units} = parse(srt(8), 'srt');
  let n = 0;
  await assert.rejects(run(units, () => { n++; return {translations: new Map(), usage: {}, truncated: false}; }), /Invalid provider response|Too many/);
  assert.ok(n < 60, `calls: ${n}`);
});

test('Checkpoint: po przerwie zapisane partie nie są tłumaczone ponownie', async () => {
  const {units} = parse(srt(10), 'srt');
  const saved = new Map();
  const common = {
    loadBatch: idx => saved.get(idx) || null,
    saveBatch: (idx, result) => saved.set(idx, result),
  };
  await assert.rejects(run(units, (req, n) => {
    if (n === 2) throw Error('crash');
    return ok(req.items);
  }, common), /crash/);
  assert.deepEqual([...saved.keys()], [0]);
  const second = await run(units, req => ok(req.items), common);
  assert.deepEqual(second.calls.map(c => c.items[0].id), ['c005', 'c009']);
  assert.equal(second.calls[0].context.at(-1).translation, 'PL Line 4', 'context restored from checkpoint');
  assert.equal(second.result.size, 10);
});

test('Pauza: zatrzymanie przed kolejną partią', async () => {
  const {units} = parse(srt(10), 'srt');
  let paused = false;
  await assert.rejects(run(units, (req, n) => {
    if (n === 1) paused = true;
    return ok(req.items);
  }, {shouldStop: () => (paused ? 'paused' : null)}), e => e instanceof StopError && e.reason === 'paused');
});

test('ASS: tagi, \\N i rysunki wracają bez zmian po pełnym przebiegu', async () => {
  const src = '[Script Info]\nTitle: x\n\n[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n' +
    'Dialogue: 0,0:00:01.00,0:00:02.00,Default,,0,0,0,,{\\an8}Well,\\Nyes {\\i1}no{\\i0}\n' +
    'Dialogue: 0,0:00:03.00,0:00:04.00,Sign,,0,0,0,,{\\p1}m 0 0 l 10 0{\\p0}\n';
  const parsed = parse(src, 'ass');
  const {result} = await run(parsed.units, req => ok(req.items));
  const out = rebuild(parsed, result);
  verifyRebuilt(src, out, 'ass');
  assert.match(out, /,,\{\\an8\}PL Well,\\Nyes \{\\i1\}no\{\\i0\}\n/);
  assert.match(out, /\{\\p1\}m 0 0 l 10 0\{\\p0\}\n$/);
});

test('Znaczniki przesunięte na brzeg, w innej kolejności lub z literalnym \\N: ponowienie zamiast błędu całego pliku', async () => {
  const src = '1\n00:00:01,000 --> 00:00:02,000\nI <i>really</i> mean\nit, OK?\n\n2\n00:00:03,000 --> 00:00:04,000\nShe said <b>no</b> to him\n';
  const {units} = parse(src, 'srt');
  const bad = {c001: '<x1/>Naprawdę<x2/> tak myślę<x3/>OK?', c002: 'Powiedziała mu <x2/>nie<x1/>'};
  const good = {c001: 'Ja <x1/>naprawdę<x2/> tak<x3/>myślę, OK?', c002: 'Powiedziała mu <x1/>nie<x2/> stanowczo'};
  const {result, calls} = await run(units, (req, n) => ({
    translations: new Map(req.items.map(i => [i.id, (n === 1 ? bad : good)[i.id]])), usage: {}, truncated: false,
  }));
  assert.equal(calls.length, 2, 'only the broken items are sent again');
  const out = rebuild(parse(src, 'srt'), result);
  verifyRebuilt(src, out, 'srt');
  assert.match(out, /Ja <i>naprawdę<\/i> tak\nmyślę, OK\?/);

  const ass = '[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\nDialogue: 0,0:00:01.00,0:00:02.00,Default,,0,0,0,,{\\an8}Well, {\\i1}yes{\\i0}\\Nno\n';
  const a = parse(ass, 'ass');
  const r2 = await run(a.units, (req, n) => ({
    translations: new Map(req.items.map(i => [i.id, n === 1 ? 'Cóż, <x1/>tak<x2/>\\N nie<x3/>' : 'Cóż, <x1/>tak<x2/><x3/>nie'])), usage: {}, truncated: false,
  }));
  verifyRebuilt(ass, rebuild(a, r2.result), 'ass');
  assert.equal(r2.calls.length, 2);
});

test('Wznowienie: zapisana partia z błędnymi znacznikami jest tłumaczona ponownie tylko w błędnej części', async () => {
  const src = '1\n00:00:01,000 --> 00:00:02,000\nA <i>b</i> c\n\n2\n00:00:03,000 --> 00:00:04,000\nPlain line\n';
  const {units} = parse(src, 'srt');
  const saved = new Map([[0, {c001: '<x1/>B<x2/> c a', c002: 'Zwykła linia'}]]);
  const {result, calls} = await run(units, req => ({translations: new Map(req.items.map(i => [i.id, 'A <x1/>b<x2/> c PL'])), usage: {}, truncated: false}), {
    loadBatch: idx => saved.get(idx) || null,
    saveBatch: (idx, r) => saved.set(idx, r),
  });
  assert.deepEqual(calls.map(c => c.items.map(i => i.id)), [['c001']]);
  assert.equal(result.get('c002'), 'Zwykła linia');
  verifyRebuilt(src, rebuild(parse(src, 'srt'), result), 'srt');
  assert.equal(saved.get(0).c001, 'A <x1/>b<x2/> c PL', 'the repaired batch is saved');
});
