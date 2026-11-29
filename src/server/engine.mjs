import {ProviderError} from './providers.mjs';
import {checkTranslation, fragmentsOf, joinFragments} from './subtitles.mjs';

export const ENGINE_DEFAULTS = {batchSize: 80, batchChars: 6000, context: 10, concurrency: 3, retries: 3};

export const ENGINE_LIMITS = {
  batchSize: [1, 200],
  batchChars: [500, 20000],
  context: [0, 30],
  concurrency: [1, 5],
  retries: [0, 5],
};

export class StopError extends Error {
  constructor(reason) {
    super(reason === 'paused' ? 'Paused' : 'Cancelled');
    this.reason = reason;
  }
}

export function planBatches(units, engine) {
  const plan = [];
  let current = [];
  let chars = 0;
  for (const unit of units) {
    const size = unit.text.length;
    if (current.length && (current.length >= engine.batchSize || chars + size > engine.batchChars)) {
      plan.push(current);
      current = [];
      chars = 0;
    }
    current.push(unit.id);
    chars += size;
  }
  if (current.length) plan.push(current);
  return plan;
}

const defaultSleep = ms => new Promise(resolve => setTimeout(resolve, ms));

export async function translateUnits({units, plan, engine, call, onCall = () => {}, loadBatch = () => null, saveBatch = () => {},
  shouldStop = () => null, onProgress = () => {}, sleep = defaultSleep, random = Math.random, memory = null, onMemoryHit = () => {}}) {
  const byId = new Map(units.map(u => [u.id, u]));
  const order = new Map(units.map((u, i) => [u.id, i]));
  const done = new Map();
  let doneUnits = 0;

  const backoff = (attempt, retryAfter) =>
    retryAfter ? retryAfter * 1000 : Math.min(30000, 1000 * 2 ** (attempt - 1)) * (0.5 + random());

  function checkStop() {
    const reason = shouldStop();
    if (reason) throw new StopError(reason);
  }

  function contextFor(firstId) {
    if (!engine.context) return [];
    const start = order.get(firstId);
    const out = [];
    for (let i = start - 1; i >= 0 && out.length < engine.context; i--) {
      const u = units[i];
      if (done.has(u.id)) out.unshift({id: u.id, source: u.text, translation: done.get(u.id)});
    }
    return out;
  }

  async function solveBatch(batchUnits, context, budget) {
    const result = new Map();

    async function request(items, attempt) {
      budget.calls++;
      if (budget.calls > budget.max) throw Error('Too many provider requests for one batch');
      checkStop();
      try {
        const res = await call({items: items.map(u => ({id: u.id, text: u.text})), context});
        return {res};
      } catch (e) {
        if (!(e instanceof ProviderError)) throw e;
        onCall({usage: e.usage, ok: false, acceptedChars: 0, error: e.code});
        if (e.transient && attempt <= engine.retries) {
          await sleep(backoff(attempt, e.retryAfter));
          return {retry: true};
        }
        if (e.code === 'invalid') return {invalid: true, truncated: !!e.truncated};
        throw e;
      }
    }

    async function fallbackFragments(unit) {
      const parts = fragmentsOf(unit);
      const items = parts
        .map((text, k) => ({id: `${unit.id}_f${k + 1}`, text: text.trim(), k}))
        .filter(item => item.text);
      for (let attempt = 1; attempt <= engine.retries + 1; attempt++) {
        const r = await request(items.map(i => ({id: i.id, text: i.text, placeholders: []})), attempt);
        if (r.retry || r.invalid) continue;
        const map = r.res.translations;
        const translated = [...parts];
        let ok = true;
        for (const item of items) {
          const t = map.get(item.id);
          if (typeof t !== 'string' || !t.trim() || /<\/?[a-z][^>]*>|<x\d+\/>/i.test(t)) {
            ok = false;
            break;
          }
          const lead = parts[item.k].match(/^\s*/)[0];
          const trail = parts[item.k].match(/\s*$/)[0];
          translated[item.k] = lead + t.trim().replace(/\s*[\r\n]+\s*/g, ' ') + trail;
        }
        onCall({usage: r.res.usage, ok, acceptedChars: ok ? unit.plain.length : 0});
        if (!ok) continue;
        const joined = checkTranslation(unit, joinFragments(unit, translated));
        if (joined !== null) return joined;
      }
      return null;
    }

    async function solve(items) {
      let pending = items;
      for (let attempt = 1; pending.length; attempt++) {
        if (attempt > engine.retries + 1) {
          if (pending.length > 1) {
            const half = Math.ceil(pending.length / 2);
            await solve(pending.slice(0, half));
            await solve(pending.slice(half));
            return;
          }
          const unit = pending[0];
          const fixed = unit.placeholders.length ? await fallbackFragments(unit) : null;
          if (fixed === null) throw Error('Invalid provider response');
          result.set(unit.id, fixed);
          return;
        }
        const r = await request(pending, attempt);
        if (r.retry) continue;
        if (r.invalid) {
          if (r.truncated && pending.length > 1) attempt = engine.retries + 1;
          continue;
        }
        const {translations, usage, truncated} = r.res;
        const next = [];
        let accepted = 0;
        for (const unit of pending) {
          const t = checkTranslation(unit, translations.get(unit.id));
          if (t === null) next.push(unit);
          else {
            result.set(unit.id, t);
            accepted += unit.plain.length;
          }
        }
        onCall({usage, ok: next.length === 0, acceptedChars: accepted});
        pending = next;
        if (pending.length > 1 && truncated) attempt = engine.retries + 1;
      }
    }

    await solve(batchUnits);
    return result;
  }

  for (let idx = 0; idx < plan.length; idx++) {
    const ids = plan[idx];
    const saved = loadBatch(idx);
    const batchUnits = ids.map(id => byId.get(id));
    // Saved batches are checked again: translations accepted by an older, weaker check are sent again,
    // the valid ones are kept without a new request.
    const kept = new Map();
    if (saved) for (const unit of batchUnits) {
      const ok = typeof saved[unit.id] === 'string' ? checkTranslation(unit, saved[unit.id]) : null;
      if (ok !== null) kept.set(unit.id, ok);
    }
    if (saved && kept.size === ids.length) {
      for (const id of ids) done.set(id, kept.get(id));
      doneUnits += ids.length;
      onProgress(doneUnits, units.length);
      continue;
    }
    checkStop();
    const remembered = new Map(kept);
    if (memory) {
      for (const unit of batchUnits) {
        if (remembered.has(unit.id)) continue;
        const hit = memory.lookup(unit);
        const ok = hit === null ? null : checkTranslation(unit, hit);
        if (ok !== null) remembered.set(unit.id, ok);
      }
      if (remembered.size > kept.size) onMemoryHit(remembered.size - kept.size);
    }
    const pending = batchUnits.filter(u => !remembered.has(u.id));
    const budget = {calls: 0, max: 10 + batchUnits.length * 3 + engine.retries * 4};
    const result = pending.length ? await solveBatch(pending, contextFor(ids[0]), budget) : new Map();
    for (const [id, text] of remembered) result.set(id, text);
    const plain = Object.fromEntries(ids.map(id => [id, result.get(id)]));
    saveBatch(idx, plain, {calls: budget.calls});
    if (memory) for (const unit of pending) memory.store(unit, plain[unit.id]);
    for (const id of ids) done.set(id, plain[id]);
    doneUnits += ids.length;
    onProgress(doneUnits, units.length);
  }
  return done;
}
