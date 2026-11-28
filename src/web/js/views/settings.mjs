import {api, state} from '../api.mjs';
import {h, clear, field, select, formatNumber} from '../dom.mjs';
import {t, errorText, languageName, language, LANGUAGE_CODES} from '../i18n.mjs';
import {ENCODINGS} from '../files.mjs';

const TABS = ['general', 'providers', 'limits', 'security', 'archive', 'about'];

function statusLine() {
  return h('p', {class: 'status', role: 'status', 'aria-live': 'polite'});
}

async function save(status, fn, okText) {
  status.textContent = '';
  status.classList.remove('error');
  try {
    await fn();
    status.textContent = okText || t('common.saved');
  } catch (e) {
    status.classList.add('error');
    status.textContent = errorText(e.message);
  }
}

function generalTab(panel, ctx) {
  const s = {...state.settings};
  const status = statusLine();
  const lang = select([['pl', 'Polski'], ['en', 'English']], s.language, {id: 'set-language'});
  const theme = select([['system', t('settings.themeSystem')], ['light', t('settings.themeLight')], ['dark', t('settings.themeDark')]], s.theme, {id: 'set-theme'});
  const source = select(LANGUAGE_CODES.map(c => [c, languageName(c)]), s.source, {id: 'set-source'});
  const target = select(LANGUAGE_CODES.filter(c => c !== 'auto').map(c => [c, languageName(c)]), s.target, {id: 'set-target'});
  const suffix = h('input', {id: 'set-suffix', value: s.suffix, maxlength: 80});
  const encoding = select(ENCODINGS.map(e => [e, t('encoding.' + (e || 'utf8'))]), s.encoding, {id: 'set-encoding'});
  panel.append(
    h('div', {class: 'grid'},
      field(t('settings.language'), lang),
      field(t('settings.theme'), theme),
      field(t('settings.defaultSource'), source),
      field(t('settings.defaultTarget'), target),
      field(t('settings.defaultSuffix'), suffix),
      field(t('settings.defaultEncoding'), encoding)),
    h('div', {class: 'actions'}, h('button', {class: 'primary', id: 'save-general', onclick: () => save(status, async () => {
      const result = await api('PATCH', '/api/settings', {general: {
        language: lang.value, theme: theme.value, source: source.value, target: target.value, suffix: suffix.value, encoding: encoding.value,
      }});
      state.settings = result.general;
      ctx.refreshShell();
    })}, t('common.save'))),
    status);
}

function providerForm(types, conn, onDone) {
  const isNew = !conn;
  const status = statusLine();
  const testBox = h('div', {class: 'test-result', 'aria-live': 'polite'});
  const type = select(Object.entries(types).map(([k, v]) => [k, v.label]), conn?.type || 'scaleway', {disabled: !isNew, id: 'prov-type'});
  const name = h('input', {id: 'prov-name', value: conn?.name || '', maxlength: 60, required: true});
  const baseUrl = h('input', {id: 'prov-url', value: conn?.baseUrl || '', type: 'url', placeholder: 'https://'});
  const key = h('input', {id: 'prov-key', type: 'password', autocomplete: 'off', placeholder: conn?.hasKey ? t('providers.keyKeep', {hint: conn.keyHint}) : ''});
  const modelList = h('datalist', {id: 'model-list-' + (conn?.id || 'new')});
  const model = h('input', {id: 'prov-model', value: conn?.model || '', list: modelList.id, maxlength: 200});
  const active = h('input', {type: 'checkbox', id: 'prov-active', checked: conn ? conn.active : true});
  const modelField = field(t('providers.model'), model, t('providers.modelHint'));

  function syncType() {
    const info = types[type.value];
    if (isNew) {
      if (!name.value || Object.values(types).some(x => x.label === name.value)) name.value = info.label;
      baseUrl.value = info.baseUrl;
    }
    modelField.hidden = info.kind !== 'llm';
  }
  type.addEventListener('change', syncType);
  syncType();

  async function runTest(id) {
    clear(testBox).append(h('p', {class: 'muted'}, t('providers.testing')));
    const r = await api('POST', `/api/providers/${id}/test`, {});
    if (!r.ok) {
      clear(testBox).append(h('p', {class: 'error'}, `${t('providers.testFail.' + r.code)} — ${r.message}`));
      return;
    }
    const parts = [t('providers.testOk', {ms: r.latencyMs})];
    if (r.info) parts.push(r.info);
    if (r.models) parts.push(t('providers.modelsFound', {n: r.models.length}));
    if (r.modelFound === false) parts.push(t('providers.modelMissing'));
    clear(modelList).append(...(r.models || []).map(m => h('option', {value: m})));
    clear(testBox).append(h('p', {class: r.modelFound === false ? 'error' : 'ok'}, parts.join(' · ')),
      r.models?.length ? h('details', {}, h('summary', {}, t('providers.showModels')), h('ul', {class: 'models'}, r.models.map(m => h('li', {}, m)))) : null);
  }

  return h('form', {class: 'provider-form', onsubmit: e => {
    e.preventDefault();
    save(status, async () => {
      const body = {name: name.value, baseUrl: baseUrl.value, model: model.value, active: active.checked};
      if (key.value) body.key = key.value;
      if (isNew) await api('POST', '/api/providers', {...body, type: type.value});
      else await api('PATCH', '/api/providers/' + conn.id, body);
      key.value = '';
      await onDone();
    });
  }},
  h('div', {class: 'grid'},
    field(t('providers.type'), type),
    field(t('providers.name'), name),
    field(t('providers.baseUrl'), baseUrl),
    field(t('providers.key'), key, conn?.hasKey ? t('providers.keySaved') : null),
    modelField, modelList,
    h('label', {class: 'check'}, active, t('providers.active'))),
  h('div', {class: 'actions'},
    h('button', {class: 'primary', type: 'submit'}, isNew ? t('providers.add') : t('common.save')),
    conn ? h('button', {type: 'button', onclick: () => runTest(conn.id).catch(err => { testBox.textContent = errorText(err.message); })}, t('providers.test')) : null,
    conn ? h('button', {type: 'button', class: 'danger', onclick: () => {
      if (!confirm(t('providers.confirmDelete', {name: conn.name}))) return;
      save(status, async () => {
        await api('DELETE', '/api/providers/' + conn.id);
        await onDone();
      });
    }}, t('common.delete')) : null),
  testBox, status);
}

async function providersTab(panel) {
  const data = await api('GET', '/api/providers');
  const reload = async () => {
    clear(panel);
    await providersTab(panel);
  };
  panel.append(h('p', {class: 'muted'}, t('providers.intro')));
  for (const conn of data.connections) {
    panel.append(h('details', {class: 'provider', open: data.connections.length === 1},
      h('summary', {},
        h('strong', {}, conn.name), ' ',
        h('span', {class: 'muted'}, [data.types[conn.type]?.label !== conn.name ? data.types[conn.type]?.label : null, conn.model].filter(Boolean).join(' · ')), ' ',
        h('span', {class: 'badge ' + (conn.active ? 'state-completed' : 'state-cancelled')}, conn.active ? t('providers.on') : t('providers.off'))),
      providerForm(data.types, conn, reload)));
  }
  panel.append(h('details', {class: 'provider', open: !data.connections.length},
    h('summary', {}, h('strong', {}, t('providers.new'))),
    providerForm(data.types, null, reload)));
}

async function limitsTab(panel) {
  const [all, usage] = await Promise.all([api('GET', '/api/settings'), api('GET', '/api/usage')]);
  const status = statusLine();
  const daily = h('input', {id: 'set-daily', type: 'number', min: 1, value: all.limits.dailyChars});
  const retention = h('input', {id: 'set-retention', type: 'number', min: 1, value: all.limits.retentionHours});
  panel.append(
    h('p', {}, t('limits.today', {used: formatNumber(usage.today, language()), pending: formatNumber(usage.pending, language()), limit: formatNumber(usage.limit, language())})),
    h('div', {class: 'grid'},
      field(t('limits.daily'), daily, t('limits.dailyHint')),
      field(t('limits.retention'), retention, t('limits.retentionHint'))),
    h('div', {class: 'actions'}, h('button', {class: 'primary', onclick: () => save(status, () => api('PATCH', '/api/settings', {
      limits: {dailyChars: Number(daily.value), retentionHours: Number(retention.value)},
    }))}, t('common.save'))),
    status);
}

function securityTab(panel) {
  const status = statusLine();
  const current = h('input', {type: 'password', id: 'pw-current', autocomplete: 'current-password'});
  const next = h('input', {type: 'password', id: 'pw-next', autocomplete: 'new-password', minlength: 12});
  const repeat = h('input', {type: 'password', id: 'pw-repeat', autocomplete: 'new-password'});
  panel.append(
    h('h3', {}, t('security.password')),
    h('div', {class: 'grid'},
      field(t('security.current'), current),
      field(t('security.next'), next, t('security.nextHint')),
      field(t('security.repeat'), repeat)),
    h('div', {class: 'actions'}, h('button', {class: 'primary', onclick: () => save(status, async () => {
      if (next.value !== repeat.value) throw Error(t('security.mismatch'));
      await api('POST', '/api/auth/password', {current: current.value, next: next.value});
      current.value = next.value = repeat.value = '';
    }, t('security.changed'))}, t('security.change'))),
    status);
}

async function archiveTab(panel) {
  const users = await api('GET', '/api/archive');
  const status = statusLine();
  panel.append(h('p', {class: 'muted'}, t('archive.intro')));
  if (!users.length) {
    panel.append(h('p', {}, t('archive.empty')));
    return;
  }
  const reload = async () => {
    clear(panel);
    await archiveTab(panel);
  };
  panel.append(h('table', {},
    h('thead', {}, h('tr', {}, h('th', {}, t('archive.account')), h('th', {}, t('archive.jobs')), h('th', {}, t('archive.files')), h('th', {}, h('span', {class: 'visually-hidden'}, t('archive.actions'))))),
    h('tbody', {}, users.map(u => h('tr', {},
      h('td', {}, u.name), h('td', {}, u.jobs), h('td', {}, u.files),
      h('td', {class: 'actions'},
        h('button', {onclick: () => save(status, async () => {
          await api('POST', `/api/archive/${u.id}/import`, {});
          await reload();
        })}, t('archive.import')),
        h('button', {class: 'danger', onclick: () => {
          if (!confirm(t('archive.confirmDelete', {name: u.name}))) return;
          save(status, async () => {
            await api('DELETE', '/api/archive/' + u.id);
            await reload();
          });
        }}, t('common.delete'))))))),
  status);
}

async function aboutTab(panel) {
  const data = await api('GET', '/api/changelog');
  panel.append(h('p', {}, `SubFlow ${state.version}`), h('h3', {}, t('about.changelog')), h('pre', {class: 'changelog'}, data.text));
}

const renderers = {general: generalTab, providers: providersTab, limits: limitsTab, security: securityTab, archive: archiveTab, about: aboutTab};

export function render(container, ctx) {
  const tab = TABS.includes(ctx.rest[0]) ? ctx.rest[0] : 'general';
  const panel = h('section', {class: 'panel', id: 'tab-' + tab, role: 'tabpanel'});
  const tabs = h('nav', {class: 'tabs', 'aria-label': t('settings.title')},
    TABS.map(name => h('a', {href: '#/settings/' + name, class: name === tab ? 'active' : null, 'aria-current': name === tab ? 'page' : null}, t('settings.tab.' + name))));
  clear(container).append(h('h1', {}, t('settings.title')), tabs, panel);
  Promise.resolve(renderers[tab](panel, ctx)).catch(e => panel.append(h('p', {class: 'status error'}, errorText(e.message))));
}
