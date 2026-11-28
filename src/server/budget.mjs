import {StopError} from './engine.mjs';

export class BudgetError extends StopError {
  constructor(code, detail = {}) {
    super('budget');
    this.message = 'Budget limit: ' + code;
    this.code = code;
    this.detail = detail;
  }
}

const today = () => new Date().toISOString().slice(0, 10);
const month = () => new Date().toISOString().slice(0, 7);

// Max cost of one request, rounded up on purpose: the reservation must not be lower than the real bill.
export function maxCallCost(price, {chars, contextChars = 0, units = 1, kind}) {
  if (!price) return null;
  if (price.unit === 'char') return chars * price.input / 1e6;
  if (kind !== 'llm') return null;
  const input = 900 + (chars + contextChars) / 2.5 + units * 12;
  const output = chars / 2 + units * 14;
  return (input * price.input + output * price.output) / 1e6;
}

export function createBudget(db, {settings, usage}) {
  const held = new Map();
  let seq = 0;

  const costSql = `coalesce(e.cost, CASE
      WHEN coalesce(pm.unit, pa.unit)='char' THEN e.chars * coalesce(pm.input, pa.input) / 1e6
      WHEN coalesce(pm.unit, pa.unit)='token' AND e.input_tokens IS NOT NULL AND e.output_tokens IS NOT NULL
        THEN (e.input_tokens * coalesce(pm.input, pa.input) + e.output_tokens * coalesce(pm.output, pa.output)) / 1e6 END)`;

  function spent(where, args, currency) {
    const r = db.prepare(`SELECT coalesce(sum(${costSql}), 0) AS cost,
        sum(CASE WHEN ${costSql} IS NULL THEN 1 ELSE 0 END) AS unpriced
      FROM usage_events e
      LEFT JOIN model_prices pm ON pm.provider=e.provider AND pm.model=coalesce(e.model,'')
      LEFT JOIN model_prices pa ON pa.provider=e.provider AND pa.model=''
      WHERE ${where} AND coalesce(e.currency, pm.currency, pa.currency, ?) = ?`).get(...args, currency, currency);
    return {cost: r.cost || 0, unpriced: r.unpriced || 0};
  }

  function reserved(filter) {
    let n = 0;
    for (const r of held.values()) if (filter(r)) n += r.amount;
    return n;
  }

  function status(uid) {
    const b = settings.get('budget');
    const day = spent('e.uid=? AND e.day=?', [uid, today()], b.currency);
    const mon = spent('e.uid=? AND substr(e.day,1,7)=?', [uid, month()], b.currency);
    const pending = reserved(r => r.uid === uid);
    return {
      currency: b.currency, strict: b.strict,
      day: {limit: b.day || null, spent: day.cost, reserved: pending, unpriced: day.unpriced},
      month: {limit: b.month || null, spent: mon.cost, reserved: pending, unpriced: mon.unpriced},
      job: {limit: b.job || null},
    };
  }

  function jobSpent(job, currency) {
    return spent('e.job=?', [job], currency).cost;
  }

  // Synchronous on purpose: the check and the reservation happen in one step, so concurrent
  // workers in this single process cannot both pass the same remaining budget.
  function reserve({uid, job, provider, model, kind, chars, contextChars, units}) {
    const b = settings.get('budget');
    const limited = b.job > 0 || b.day > 0 || b.month > 0;
    const price = usage.priceFor(provider, model);
    const known = price && price.currency === b.currency;
    const amount = known ? maxCallCost(price, {chars, contextChars, units, kind}) : null;
    if (amount === null) {
      if (b.strict) throw new BudgetError(price ? 'currency' : 'unknown_price', {provider, model});
      return null;
    }
    if (limited) {
      const extra = reserved(() => true);
      if (b.job > 0 && jobSpent(job, b.currency) + reserved(r => r.job === job) + amount > b.job) throw new BudgetError('job', {limit: b.job});
      const s = status(uid);
      if (b.day > 0 && s.day.spent + extra + amount > b.day) throw new BudgetError('day', {limit: b.day});
      if (b.month > 0 && s.month.spent + extra + amount > b.month) throw new BudgetError('month', {limit: b.month});
    }
    const id = ++seq;
    held.set(id, {uid, job, amount});
    return {id, amount, price};
  }

  function release(token) {
    if (token) held.delete(token.id);
  }

  return {status, reserve, release, jobSpent, held};
}
