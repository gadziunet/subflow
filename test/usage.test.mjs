import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {migrate} from '../src/server/db.mjs';
import {createUsage} from '../src/server/usage.mjs';

test('Koszty: cena zapisana w chwili zapytania, a dla starszych zapytań liczona z aktualnego cennika', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'subflow-usage-'));
  const db = new DatabaseSync(join(dir, 'subflow.sqlite'));
  migrate(db, dir, () => {});
  const usage = createUsage(db, {get: () => ({dailyChars: 100})});

  usage.record({uid: 'u', provider: 'scaleway', model: 'm', chars: 100, usage: {input: 1000, output: 500}});
  usage.record({uid: 'u', provider: 'deepl', chars: 2000, usage: {chars: 2000}});
  usage.record({uid: 'u', provider: 'scaleway', model: 'm', ok: false, usage: {}});
  let rows = usage.summary('u', 'day');
  assert.equal(rows.find(r => r.provider === 'scaleway').cost, null);
  assert.equal(rows.find(r => r.provider === 'scaleway').unpriced, 2);

  usage.savePrice({provider: 'scaleway', model: 'm', input: 2, output: 4, currency: 'EUR'});
  usage.savePrice({provider: 'deepl', input: 20, currency: 'EUR'});
  rows = usage.summary('u', 'day');
  const scw = rows.find(r => r.provider === 'scaleway');
  assert.equal(scw.cost, (1000 * 2 + 500 * 4) / 1e6);
  assert.equal(scw.unpriced, 1, 'request without token data stays unpriced');
  assert.equal(scw.failed, 1);
  assert.equal(rows.find(r => r.provider === 'deepl').cost, 2000 * 20 / 1e6);

  usage.record({uid: 'u', provider: 'scaleway', model: 'm', chars: 10, usage: {input: 100, output: 100}});
  assert.equal(db.prepare('SELECT cost FROM usage_events ORDER BY id DESC LIMIT 1').get().cost, (100 * 2 + 100 * 4) / 1e6, 'cost stored at request time');
  assert.throws(() => usage.savePrice({provider: 'scaleway', input: -1, output: 0, currency: 'EUR'}), /Invalid price/);
  assert.throws(() => usage.savePrice({provider: 'scaleway', input: 1, output: 1, currency: 'euro'}), /Invalid currency/);
  db.close();
  await rm(dir, {recursive: true, force: true});
});
