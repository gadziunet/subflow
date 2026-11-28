import {api} from '../api.mjs';
import {h, clear, fill, field, select, formatNumber, formatDate} from '../dom.mjs';
import {t, errorText, language} from '../i18n.mjs';

const fmt = n => (n === null || n === undefined ? '—' : formatNumber(n, language()));

function money(value, currency) {
  if (value === null || value === undefined) return '—';
  return `${Number(value).toLocaleString(language() === 'en' ? 'en-GB' : 'pl-PL', {maximumFractionDigits: 4})} ${currency || ''}`.trim();
}

function table(rows, types) {
  if (!rows.length) return h('p', {class: 'muted'}, t('usage.none'));
  return h('div', {class: 'table-wrap'}, h('table', {},
    h('thead', {}, h('tr', {}, ['provider', 'calls', 'chars', 'input', 'output', 'reasoning', 'cost'].map(c => h('th', {scope: 'col'}, t('usage.col.' + c))))),
    h('tbody', {}, rows.map(r => h('tr', {},
      h('td', {}, h('strong', {}, types[r.provider]?.label || r.provider || t('usage.legacy')), r.model ? h('small', {class: 'block muted'}, r.model) : null),
      h('td', {}, fmt(r.calls), r.failed ? h('small', {class: 'block error'}, t('usage.failed', {n: r.failed})) : null),
      h('td', {}, fmt(r.chars)),
      h('td', {}, r.tokensReported ? fmt(r.input) : t('usage.notReported'), r.cached ? h('small', {class: 'block muted'}, t('usage.cached', {n: fmt(r.cached)})) : null),
      h('td', {}, r.tokensReported ? fmt(r.output) : '—'),
      h('td', {}, r.tokensReported ? fmt(r.reasoning) : '—'),
      h('td', {}, money(r.cost, r.currency), r.unpriced ? h('small', {class: 'block muted'}, t('usage.unpriced', {n: r.unpriced})) : null,
        r.estimated ? h('small', {class: 'block warn'}, t('usage.estimated', {n: r.estimated})) : null))))));
}

async function pricesSection(panel, types) {
  const prices = await api('GET', '/api/prices');
  const status = h('p', {class: 'status', role: 'status'});
  const provider = select(Object.entries(types).map(([k, v]) => [k, v.label]), 'scaleway', {id: 'price-provider'});
  const model = h('input', {id: 'price-model', placeholder: t('prices.anyModel'), maxlength: 200});
  const input = h('input', {id: 'price-input', type: 'number', min: 0, step: 0.01});
  const output = h('input', {id: 'price-output', type: 'number', min: 0, step: 0.01});
  const currency = h('input', {id: 'price-currency', value: 'EUR', maxlength: 3});
  const outputField = field(t('prices.output'), output);
  const inputField = field(t('prices.inputToken'), input);
  function sync() {
    const llm = types[provider.value].kind === 'llm';
    outputField.hidden = !llm;
    inputField.querySelector('.field-label').textContent = llm ? t('prices.inputToken') : t('prices.inputChar');
  }
  provider.addEventListener('change', sync);
  sync();

  const reload = async () => {
    clear(panel);
    await pricesSection(panel, types);
  };
  fill(panel,
    h('h2', {}, t('prices.title')),
    h('p', {class: 'muted'}, t('prices.intro')),
    prices.length ? h('div', {class: 'table-wrap'}, h('table', {},
      h('thead', {}, h('tr', {}, ['provider', 'model', 'price', 'updated', 'actions'].map(c => h('th', {scope: 'col'}, t('prices.col.' + c))))),
      h('tbody', {}, prices.map(p => h('tr', {},
        h('td', {}, types[p.provider]?.label || p.provider),
        h('td', {}, p.model || t('prices.anyModel')),
        h('td', {}, p.unit === 'token'
          ? t('prices.perToken', {input: p.input, output: p.output, currency: p.currency})
          : t('prices.perChar', {input: p.input, currency: p.currency})),
        h('td', {}, formatDate(p.updated, language())),
        h('td', {}, h('button', {class: 'danger', onclick: async () => {
          await api('DELETE', '/api/prices/' + p.id);
          await reload();
        }}, t('common.delete')))))))) : null,
    h('div', {class: 'grid'}, field(t('prices.provider'), provider), field(t('prices.model'), model), inputField, outputField, field(t('prices.currency'), currency)),
    h('div', {class: 'actions'}, h('button', {class: 'primary', id: 'save-price', onclick: async () => {
      status.textContent = '';
      try {
        await api('POST', '/api/prices', {provider: provider.value, model: model.value, input: Number(input.value), output: Number(output.value || 0), currency: currency.value.toUpperCase()});
        await reload();
      } catch (e) {
        status.textContent = errorText(e.message);
      }
    }}, t('prices.save'))),
    status);
}

export function render(container) {
  const status = h('p', {class: 'status', role: 'status'});
  const content = h('div');
  const prices = h('section', {class: 'panel'});
  fill(container, h('h1', {}, t('usage.title')), status, content, prices);

  (async () => {
    const [data, providers] = await Promise.all([api('GET', '/api/usage'), api('GET', '/api/providers')]);
    const types = providers.types;
    const l = data.limits;
    content.append(
      h('section', {class: 'panel'},
        h('h2', {}, t('usage.today')),
        h('p', {}, t('limits.today', {used: fmt(l.today), pending: fmt(l.pending), limit: fmt(l.limit)})),
        table(data.day, types)),
      h('section', {class: 'panel'}, h('h2', {}, t('usage.month')), table(data.month, types)),
      h('p', {class: 'muted'}, t('usage.disclaimer')));
    await pricesSection(prices, types);
  })().catch(e => { status.textContent = errorText(e.message); });
}
