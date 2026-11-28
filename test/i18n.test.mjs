import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readdirSync, readFileSync} from 'node:fs';
import {join} from 'node:path';
import pl from '../src/web/i18n/pl.mjs';
import en from '../src/web/i18n/en.mjs';

const webJs = new URL('../src/web/js/', import.meta.url).pathname;

function sources(dir) {
  return readdirSync(dir, {withFileTypes: true}).flatMap(e =>
    e.isDirectory() ? sources(join(dir, e.name)) : e.name.endsWith('.mjs') ? [readFileSync(join(dir, e.name), 'utf8')] : []);
}

const dynamic = {
  'nav.': ['overview', 'queue', 'translate', 'media', 'history', 'editor', 'glossaries', 'usage', 'settings'],
  'glossary.gender.': ['none', 'm', 'f', 'n', 'x'],
  'editor.note.': ['edit', 'restore'],
  'profiles.preset.': ['economy', 'standard', 'quality'],
  'media.status.': ['NOT_SCANNED', 'HAS_TARGET', 'TARGET_FORCED_ONLY', 'MISSING_TARGET', 'NO_SOURCE', 'UNKNOWN', 'INVALID', 'PROCESSING'],
  'media.filter.': ['all', 'missing', 'has', 'forced', 'unknown', 'nosource'],
  'media.warn.': ['encoding_guessed', 'sdh_source', 'has_forced_target'],
  'media.skip.': ['not_found', 'has_target', 'processing', 'no_source', 'source_error', 'invalid_name', 'duplicate', 'exists'],
  'history.write.': ['written', 'conflict', 'error', 'pending'],
  'params.': ['temperature', 'top_p', 'max_tokens', 'presence_penalty', 'frequency_penalty', 'seed', 'timeout', 'reasoning_effort']
    .flatMap(k => [k, k + 'Hint']),
  'engine.': ['batchSize', 'batchChars', 'context', 'concurrency', 'retries'].flatMap(k => [k, k + 'Hint']),
  'usage.col.': ['provider', 'calls', 'chars', 'input', 'output', 'reasoning', 'cost'],
  'prices.col.': ['provider', 'model', 'price', 'updated', 'actions'],
  'state.': ['queued', 'running', 'completed', 'failed', 'cancelled'],
  'settings.tab.': ['general', 'providers', 'profiles', 'engine', 'emby', 'limits', 'budget', 'backup', 'security', 'archive', 'about'],
  'budget.left.': ['day', 'month'],
  'budget.paused.': ['job', 'day', 'month', 'unknown_price', 'currency'],
  'overview.noBudget.': ['day', 'month', 'job'],
  'providers.testFail.': ['auth', 'not_found', 'rate_limit', 'server', 'request', 'network', 'timeout', 'invalid'],
  'encoding.': ['utf8', 'windows-1250', 'iso-8859-2', 'windows-1252', 'windows-1251', 'windows-874', 'shift_jis', 'euc-kr', 'gbk', 'big5'],
};

test('PL i EN mają te same klucze', () => {
  const keys = d => Object.keys(d).filter(k => typeof d[k] === 'string').sort();
  assert.deepEqual(keys(en), keys(pl));
  assert.deepEqual(Object.keys(en.languages).sort(), Object.keys(pl.languages).sort());
  assert.deepEqual(Object.keys(en.errors).sort(), Object.keys(pl.errors).sort());
});

test('Każdy klucz użyty w interfejsie istnieje w słowniku', () => {
  const used = new Set();
  for (const code of sources(webJs)) {
    for (const m of code.matchAll(/\bt\('([a-zA-Z0-9_.-]+)'\s*([,)+])/g)) {
      if (m[2] === '+') (dynamic[m[1]] || assert.fail('Unknown dynamic key ' + m[1])).forEach(s => used.add(m[1] + s));
      else used.add(m[1]);
    }
  }
  for (const k of ['glossary.kindLabel', 'glossary.term', 'glossary.translation', 'glossary.genderLabel', 'glossary.notes', 'glossary.actions', 'media.col.name', 'media.col.status', 'media.col.tracks', 'media.col.source', 'media.col.pick', 'media.col.output', 'media.col.chars', 'overview.col.date', 'overview.col.engine', 'overview.col.files', 'overview.col.state', 'queue.title', 'queue.empty', 'queue.toHistory', 'history.toQueue']) used.add(k);
  const missing = [...used].filter(k => !(k in pl) || !(k in en));
  assert.deepEqual(missing, []);
});
