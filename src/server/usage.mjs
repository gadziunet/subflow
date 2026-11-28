import {newId} from './crypto.mjs';
import {fail} from './http.mjs';
import {providerTypes} from './providers.mjs';

const today = () => new Date().toISOString().slice(0, 10);
const month = () => new Date().toISOString().slice(0, 7);

export function createUsage(db, settings) {
  function priceFor(provider, model) {
    return db.prepare('SELECT * FROM model_prices WHERE provider=? AND model=?').get(provider, model || '')
      || db.prepare("SELECT * FROM model_prices WHERE provider=? AND model=''").get(provider)
      || null;
  }

  function costOf(price, u) {
    if (!price) return null;
    if (price.unit === 'char') return (u.chars || 0) * price.input / 1e6;
    if (u.input === null || u.input === undefined || u.output === null || u.output === undefined) return null;
    return (u.input * price.input + u.output * price.output) / 1e6;
  }

  function record({uid, job = null, provider, model = null, kind = 'translate', ok = true, chars = 0, usage = {}, estimate = null}) {
    const u = usage || {};
    const price = priceFor(provider, model);
    const billable = {...u, chars: u.chars ?? chars};
    let cost = costOf(price, billable);
    // No usage reported by the provider: keep the reserved maximum as an estimate, so the budget still counts the call.
    const estimated = cost === null && estimate !== null && price ? 1 : 0;
    if (estimated) cost = estimate;
    db.prepare(`INSERT INTO usage_events(created, day, uid, job, provider, model, chars, input_tokens, output_tokens, reasoning_tokens, cached_tokens, cost, currency, ok, kind, source, cost_estimated)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,'app',?)`).run(
      Date.now(), today(), uid, job, provider, model, chars,
      u.input ?? null, u.output ?? null, u.reasoning ?? null, u.cached ?? null,
      cost, cost === null ? null : price.currency, ok ? 1 : 0, kind, estimated);
  }

  function pendingChars(uid) {
    return db.prepare(`SELECT coalesce(sum(CASE WHEN f.units_total > 0 THEN coalesce(f.chars, 0) * (f.units_total - f.units_done) / f.units_total
        ELSE coalesce(f.chars, length(f.original)) END), 0) AS n
      FROM job_files f JOIN jobs j ON j.id=f.job WHERE j.uid=? AND f.state IN ('queued','running')`).get(uid).n;
  }

  function charsToday(uid) {
    return db.prepare('SELECT coalesce(sum(chars),0) AS n FROM usage_events WHERE uid=? AND day=?').get(uid, today()).n;
  }

  function summary(uid, period) {
    const where = period === 'month' ? "substr(day,1,7)=?" : 'day=?';
    const key = period === 'month' ? month() : today();
    const rows = db.prepare(`WITH priced AS (
        SELECT e.*, coalesce(pm.unit, pa.unit) AS p_unit, coalesce(pm.input, pa.input) AS p_in,
          coalesce(pm.output, pa.output) AS p_out, coalesce(pm.currency, pa.currency) AS p_cur
        FROM usage_events e
        LEFT JOIN model_prices pm ON pm.provider=e.provider AND pm.model=coalesce(e.model,'')
        LEFT JOIN model_prices pa ON pa.provider=e.provider AND pa.model=''
        WHERE e.uid=? AND ${where.replace('day', 'e.day')}
      ), costed AS (
        SELECT *, coalesce(cost, CASE
          WHEN p_unit='char' THEN chars * p_in / 1e6
          WHEN p_unit='token' AND input_tokens IS NOT NULL AND output_tokens IS NOT NULL THEN (input_tokens * p_in + output_tokens * p_out) / 1e6
        END) AS final_cost, coalesce(currency, p_cur) AS final_currency FROM priced
      )
      SELECT provider, model,
        count(*) AS calls, sum(1-ok) AS failed, sum(chars) AS chars,
        sum(input_tokens) AS input, sum(output_tokens) AS output, sum(reasoning_tokens) AS reasoning, sum(cached_tokens) AS cached,
        sum(final_cost) AS cost, max(final_currency) AS currency, sum(CASE WHEN final_cost IS NULL THEN 1 ELSE 0 END) AS unpriced, sum(cost_estimated) AS estimated
      FROM costed GROUP BY provider, model ORDER BY provider, model`).all(uid, key);
    return rows.map(r => ({
      ...r,
      tokensReported: providerTypes[r.provider]?.usage === true,
    }));
  }

  function stats(uid) {
    const used = charsToday(uid);
    return {today: used, pending: Math.round(pendingChars(uid)), limit: settings.get('limits').dailyChars};
  }

  function listPrices() {
    return db.prepare('SELECT * FROM model_prices ORDER BY provider, model').all();
  }

  function savePrice(input) {
    const p = input || {};
    if (!providerTypes[p.provider]) throw fail(400, 'Unknown provider type');
    const model = typeof p.model === 'string' ? p.model.trim().slice(0, 200) : '';
    const unit = providerTypes[p.provider].kind === 'llm' ? 'token' : 'char';
    const inputPrice = Number(p.input);
    const outputPrice = unit === 'token' ? Number(p.output) : 0;
    if (!Number.isFinite(inputPrice) || inputPrice < 0 || !Number.isFinite(outputPrice) || outputPrice < 0) throw fail(400, 'Invalid price');
    if (typeof p.currency !== 'string' || !/^[A-Z]{3}$/.test(p.currency)) throw fail(400, 'Invalid currency');
    db.prepare(`INSERT INTO model_prices(id, provider, model, unit, input, output, currency, updated) VALUES(?,?,?,?,?,?,?,?)
      ON CONFLICT(provider, model) DO UPDATE SET unit=excluded.unit, input=excluded.input, output=excluded.output, currency=excluded.currency, updated=excluded.updated`)
      .run(newId(), p.provider, model, unit, inputPrice, outputPrice, p.currency, Date.now());
    return listPrices();
  }

  function deletePrice(id) {
    db.prepare('DELETE FROM model_prices WHERE id=?').run(id);
    return listPrices();
  }

  return {record, stats, summary, charsToday, pendingChars, listPrices, savePrice, deletePrice, priceFor};
}
