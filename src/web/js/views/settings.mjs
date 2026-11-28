import {api, state} from '../api.mjs';
import {h, clear, fill, field, select, formatNumber} from '../dom.mjs';
import {t, errorText, languageName, language, LANGUAGE_CODES} from '../i18n.mjs';
import {ENCODINGS, download, decode} from '../files.mjs';
import {namingControls} from '../naming.mjs';

const TABS = ['general', 'providers', 'profiles', 'engine', 'emby', 'limits', 'budget', 'backup', 'security', 'archive', 'about'];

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
  const naming = namingControls({template: s.template, format: s.format, bilingual: s.bilingual},
    () => ({files: ['Episode_01.en.srt', 'Movie.ass'], suffix: suffix.value, source: source.value, target: target.value}));
  suffix.addEventListener('input', () => naming.refresh());
  panel.append(
    h('div', {class: 'grid'},
      field(t('settings.language'), lang),
      field(t('settings.theme'), theme),
      field(t('settings.defaultSource'), source),
      field(t('settings.defaultTarget'), target),
      field(t('settings.defaultSuffix'), suffix),
      field(t('settings.defaultEncoding'), encoding)),
    h('h3', {}, t('naming.title')),
    naming.element,
    h('div', {class: 'actions'}, h('button', {class: 'primary', id: 'save-general', onclick: () => save(status, async () => {
      const result = await api('PATCH', '/api/settings', {general: {
        language: lang.value, theme: theme.value, source: source.value, target: target.value, suffix: suffix.value, encoding: encoding.value, ...naming.get(),
      }});
      state.settings = result.general;
      ctx.refreshShell();
    })}, t('common.save'))),
    status);
}

function paramFields(info, params, options) {
  const inputs = {};
  const rows = info.params.map(name => {
    const rule = params[name];
    let control;
    if (rule.values) {
      control = select([['', t('params.unset')], ...rule.values.map(v => [v, v])], options[name] ?? '', {});
    } else {
      control = h('input', {type: 'number', step: rule.integer ? 1 : 0.05, min: rule.min, max: rule.max, value: options[name] ?? '', placeholder: t('params.unset')});
    }
    inputs[name] = control;
    return field(t('params.' + name), control, t('params.' + name + 'Hint'));
  });
  return {inputs, rows};
}

function providerForm(types, conn, onDone, meta) {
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
  const options = conn?.options || {};
  const advanced = h('details', {class: 'advanced'});
  let paramInputs = {};
  const prompt = h('textarea', {class: 'prompt', rows: 6, id: 'prov-prompt', placeholder: meta.defaultPrompt});
  prompt.value = options.prompt || '';
  const extra = h('textarea', {class: 'extra', rows: 3, id: 'prov-extra', placeholder: '{"service_tier": "flex"}'});
  extra.value = options.extra ? JSON.stringify(options.extra, null, 2) : '';
  function renderAdvanced() {
    const info = types[type.value];
    const {inputs, rows} = paramFields(info, meta.params, conn ? options : info.defaults);
    paramInputs = inputs;
    const llm = info.kind === 'llm';
    fill(advanced,
      h('summary', {}, llm ? t('params.titleLlm') : t('params.titleMt')),
      h('div', {class: 'grid'}, rows),
      llm ? field(t('params.prompt'), prompt, t('params.promptHint')) : null,
      llm ? field(t('params.extra'), extra, t('params.extraHint')) : null);
  }
  function collectOptions() {
    const out = {};
    for (const [name, input] of Object.entries(paramInputs)) if (input.value !== '') out[name] = input.value;
    if (types[type.value].kind === 'llm') {
      out.prompt = prompt.value;
      if (extra.value.trim()) {
        try {
          out.extra = JSON.parse(extra.value);
        } catch {
          throw Error(t('params.extraInvalid'));
        }
      }
    }
    return out;
  }

  function syncType() {
    const info = types[type.value];
    if (isNew) {
      if (!name.value || Object.values(types).some(x => x.label === name.value)) name.value = info.label;
      baseUrl.value = info.baseUrl;
    }
    modelField.hidden = info.kind !== 'llm';
    renderAdvanced();
  }
  type.addEventListener('change', syncType);
  syncType();

  async function runTest(id) {
    fill(testBox, h('p', {class: 'muted'}, t('providers.testing')));
    const r = await api('POST', `/api/providers/${id}/test`, {});
    if (!r.ok) {
      fill(testBox, h('p', {class: 'error'}, `${t('providers.testFail.' + r.code)} — ${r.message}`));
      return;
    }
    const parts = [t('providers.testOk', {ms: r.latencyMs})];
    if (r.info) parts.push(r.info);
    if (r.models) parts.push(t('providers.modelsFound', {n: r.models.length}));
    if (r.modelFound === false) parts.push(t('providers.modelMissing'));
    fill(modelList, ...(r.models || []).map(m => h('option', {value: m})));
    fill(testBox, h('p', {class: r.modelFound === false ? 'error' : 'ok'}, parts.join(' · ')),
      r.models?.length ? h('details', {}, h('summary', {}, t('providers.showModels')), h('ul', {class: 'models'}, r.models.map(m => h('li', {}, m)))) : null);
  }

  const sampleText = h('input', {id: 'sample-text', value: 'Are you sure about this? I <i>really</i> think we should go.', maxlength: 500});
  const sampleBox = h('div', {class: 'test-result', 'aria-live': 'polite'});
  async function runSample(id) {
    if (!confirm(t('sample.confirm'))) return;
    fill(sampleBox, h('p', {class: 'muted'}, t('providers.testing')));
    const r = await api('POST', `/api/providers/${id}/sample`, {text: sampleText.value, source: state.settings.source === 'auto' ? 'en' : state.settings.source, target: state.settings.target});
    if (!r.ok) {
      fill(sampleBox, h('p', {class: 'error'}, `${r.code ? t('providers.testFail.' + r.code) : t('sample.invalid')} — ${r.message || ''}`));
      return;
    }
    const u = r.usage || {};
    const tokens = u.input !== null && u.input !== undefined ? t('sample.tokens', {input: u.input, output: u.output ?? '?'}) : t('sample.noTokens');
    fill(sampleBox, h('p', {class: 'ok'}, t('sample.ok', {ms: r.latencyMs}) + ' · ' + tokens), h('p', {class: 'sample-out'}, r.text));
  }
  const sampleSection = conn ? h('details', {class: 'advanced'},
    h('summary', {}, t('sample.title')),
    h('p', {class: 'muted'}, t('sample.hint')),
    field(t('sample.text'), sampleText),
    h('div', {class: 'actions'}, h('button', {type: 'button', onclick: () => runSample(conn.id).catch(err => { sampleBox.textContent = errorText(err.message); })}, t('sample.run'))),
    sampleBox) : null;

  return h('form', {class: 'provider-form', onsubmit: e => {
    e.preventDefault();
    save(status, async () => {
      const body = {name: name.value, baseUrl: baseUrl.value, model: model.value, active: active.checked, options: collectOptions()};
      if (key.value) body.key = key.value;
      const saved = isNew ? await api('POST', '/api/providers', {...body, type: type.value}) : await api('PATCH', '/api/providers/' + conn.id, body);
      key.value = '';
      await onDone(saved.id, t('common.saved'));
    });
  }},
  h('div', {class: 'grid'},
    field(t('providers.type'), type),
    field(t('providers.name'), name),
    field(t('providers.baseUrl'), baseUrl),
    field(t('providers.key'), key, conn?.hasKey ? t('providers.keySaved') : null),
    modelField, modelList,
    h('label', {class: 'check'}, active, t('providers.active'))),
  advanced,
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
  testBox, status, sampleSection);
}

async function providersTab(panel, ctx, keep = {}) {
  const data = await api('GET', '/api/providers');
  const reload = async (openId, message) => {
    clear(panel);
    await providersTab(panel, ctx, {openId, message});
  };
  panel.append(h('p', {class: 'muted'}, t('providers.intro')));
  for (const conn of data.connections) {
    const form = providerForm(data.types, conn, reload, data);
    if (keep.openId === conn.id && keep.message) form.querySelector('.status').textContent = keep.message;
    panel.append(h('details', {class: 'provider', open: data.connections.length === 1 || keep.openId === conn.id},
      h('summary', {},
        h('strong', {}, conn.name), ' ',
        h('span', {class: 'muted'}, [data.types[conn.type]?.label !== conn.name ? data.types[conn.type]?.label : null, conn.model].filter(Boolean).join(' · ')), ' ',
        h('span', {class: 'badge ' + (conn.active ? 'state-completed' : 'state-cancelled')}, conn.active ? t('providers.on') : t('providers.off'))),
      form));
  }
  panel.append(h('details', {class: 'provider', open: !data.connections.length},
    h('summary', {}, h('strong', {}, t('providers.new'))),
    providerForm(data.types, null, reload, data)));
}

async function engineTab(panel) {
  const all = await api('GET', '/api/settings');
  const status = statusLine();
  const e = all.engine;
  const num = (id, value, min, max) => h('input', {id, type: 'number', min, max, step: 1, value});
  const inputs = {
    batchSize: num('eng-batch', e.batchSize, 1, 200),
    batchChars: num('eng-chars', e.batchChars, 500, 20000),
    context: num('eng-context', e.context, 0, 30),
    concurrency: num('eng-concurrency', e.concurrency, 1, 5),
    retries: num('eng-retries', e.retries, 0, 5),
  };
  panel.append(
    h('p', {class: 'muted'}, t('engine.intro')),
    h('div', {class: 'grid'}, Object.entries(inputs).map(([k, input]) => field(t('engine.' + k), input, t('engine.' + k + 'Hint')))),
    h('div', {class: 'actions'}, h('button', {class: 'primary', id: 'save-engine', onclick: () => save(status, () => api('PATCH', '/api/settings', {
      engine: Object.fromEntries(Object.entries(inputs).map(([k, input]) => [k, Number(input.value)])),
    }))}, t('common.save'))),
    status);
  const mem = await api('GET', '/api/memory');
  const memStatus = statusLine();
  const memBox = h('input', {type: 'checkbox', id: 'mem-enabled', checked: mem.enabled});
  panel.append(
    h('h3', {}, t('memory.title')),
    h('p', {class: 'muted'}, t('memory.intro')),
    h('label', {class: 'check'}, memBox, t('memory.enable')),
    h('p', {}, t('memory.stats', {entries: formatNumber(mem.entries, language()), hits: formatNumber(mem.hits, language())})),
    h('div', {class: 'actions'},
      h('button', {class: 'primary', id: 'save-memory', onclick: () => save(memStatus, () => api('PATCH', '/api/settings', {memory: {enabled: memBox.checked}}))}, t('common.save')),
      h('button', {class: 'danger', onclick: () => {
        if (!confirm(t('memory.confirmClear'))) return;
        save(memStatus, () => api('DELETE', '/api/memory'), t('memory.cleared'));
      }}, t('memory.clear'))),
    memStatus);
}

async function profilesTab(panel) {
  const [data, prov, gl] = await Promise.all([api('GET', '/api/profiles'), api('GET', '/api/providers'), api('GET', '/api/glossaries')]);
  const reload = async () => {
    clear(panel);
    await profilesTab(panel);
  };
  panel.append(h('p', {class: 'muted'}, t('profiles.intro')));
  if (!prov.connections.length) {
    panel.append(h('p', {class: 'notice'}, t('translate.noProviders'), ' ', h('a', {href: '#/settings/providers'}, t('translate.addProvider'))));
    return;
  }
  const form = p => {
    const status = statusLine();
    const name = h('input', {value: p?.name || '', maxlength: 60, class: 'pf-name'});
    const conn = select(prov.connections.map(c => [c.id, c.model ? `${c.name} · ${c.model}` : c.name]), p?.connectionId || prov.connections[0].id, {class: 'pf-conn'});
    const model = h('input', {value: p?.model || '', maxlength: 200, placeholder: t('profiles.modelFromProvider')});
    const langs = LANGUAGE_CODES.map(c => [c, languageName(c)]);
    const source = select(langs, p?.source || 'en');
    const target = select(langs.filter(([c]) => c !== 'auto'), p?.target || 'pl');
    const suffix = h('input', {value: p?.suffix || '.pl', maxlength: 80});
    const naming = namingControls(p?.naming, () => ({files: ['Episode_01.en.srt'], suffix: suffix.value, source: source.value, target: target.value,
      engine: prov.connections.find(c => c.id === conn.value)?.type || ''}));
    suffix.addEventListener('input', () => naming.refresh());
    const glossary = select([['', t('profiles.noGlossary')], ...gl.map(g => [g.id, g.name])], p?.glossaryId || '');
    const temperature = h('input', {type: 'number', step: 0.05, min: 0, max: 2, value: p?.options?.temperature ?? '', placeholder: t('params.unset')});
    const prompt = h('textarea', {rows: 3, class: 'prompt', placeholder: t('profiles.promptFromProvider')});
    prompt.value = p?.options?.prompt || '';
    const eng = {};
    for (const k of ['batchSize', 'context', 'retries']) eng[k] = h('input', {type: 'number', step: 1, value: p?.engine?.[k] ?? '', placeholder: t('profiles.engineDefault')});
    const presetButtons = data.presets.map(pr => h('button', {type: 'button', class: 'chip', onclick: () => {
      for (const k of Object.keys(eng)) eng[k].value = pr.engine[k] ?? '';
      temperature.value = pr.options.temperature ?? '';
      if (!name.value) name.value = t('profiles.preset.' + pr.key);
    }}, t('profiles.preset.' + pr.key)));
    return h('form', {class: 'provider-form', onsubmit: e => {
      e.preventDefault();
      save(status, async () => {
        const body = {
          name: name.value, connectionId: conn.value, model: model.value, source: source.value, target: target.value, suffix: suffix.value,
          naming: naming.get(), glossaryId: glossary.value || null,
          options: {...(temperature.value !== '' ? {temperature: Number(temperature.value)} : {}), prompt: prompt.value},
          engine: Object.fromEntries(Object.entries(eng).filter(([, i]) => i.value !== '').map(([k, i]) => [k, Number(i.value)])),
        };
        if (p) await api('PATCH', '/api/profiles/' + p.id, body);
        else await api('POST', '/api/profiles', body);
        await reload();
      });
    }},
    p ? null : h('div', {class: 'chips'}, h('span', {class: 'muted'}, t('profiles.presets')), presetButtons),
    h('div', {class: 'grid'},
      field(t('profiles.name'), name), field(t('translate.provider'), conn), field(t('providers.model'), model, t('profiles.modelHint')),
      field(t('nav.glossaries'), glossary), field(t('translate.source'), source), field(t('translate.target'), target),
      field(t('translate.suffix'), suffix), field(t('params.temperature'), temperature),
      field(t('engine.batchSize'), eng.batchSize), field(t('engine.context'), eng.context), field(t('engine.retries'), eng.retries)),
    field(t('params.prompt'), prompt),
    h('h4', {}, t('naming.title')),
    naming.element,
    h('p', {class: 'muted'}, t('profiles.presetNote')),
    h('div', {class: 'actions'},
      h('button', {class: 'primary', type: 'submit'}, p ? t('common.save') : t('profiles.add')),
      p ? h('button', {type: 'button', class: 'danger', onclick: () => {
        if (!confirm(t('profiles.confirmDelete', {name: p.name}))) return;
        save(status, async () => { await api('DELETE', '/api/profiles/' + p.id); await reload(); });
      }}, t('common.delete')) : null),
    status);
  };
  for (const p of data.profiles) panel.append(h('details', {class: 'provider'}, h('summary', {}, h('strong', {}, p.name)), form(p)));
  panel.append(h('details', {class: 'provider', open: !data.profiles.length}, h('summary', {}, h('strong', {}, t('profiles.new'))), form(null)));
}

async function embyTab(panel) {
  const e = await api('GET', '/api/emby');
  const status = statusLine();
  const testBox = h('div', {class: 'test-result', 'aria-live': 'polite'});
  const enabled = h('input', {type: 'checkbox', id: 'emby-enabled', checked: e.enabled});
  const url = h('input', {id: 'emby-url', type: 'url', value: e.url, placeholder: 'http://192.168.1.10:8096'});
  const key = h('input', {id: 'emby-key', type: 'password', autocomplete: 'off', placeholder: e.hasKey ? t('providers.keyKeep', {hint: e.keyHint}) : ''});
  const mode = select([['path', t('emby.modePath')], ['full', t('emby.modeFull')]], e.mode, {id: 'emby-mode'});
  const after = h('input', {type: 'checkbox', id: 'emby-after', checked: e.refreshAfterSave});
  const maps = Object.fromEntries(e.roots.map(r => [r.id, h('input', {value: e.pathMap[r.id] || '', placeholder: '/mnt/media/' + r.name.toLowerCase()})]));
  panel.append(
    h('p', {class: 'muted'}, t('emby.intro')),
    h('label', {class: 'check'}, enabled, t('emby.enable')),
    h('div', {class: 'grid'}, field(t('emby.url'), url, t('emby.urlHint')), field(t('emby.key'), key, t('emby.keyHint')), field(t('emby.mode'), mode, t('emby.modeHint'))),
    h('label', {class: 'check'}, after, t('emby.afterSave')),
    e.roots.length ? h('h3', {}, t('emby.pathMap')) : null,
    e.roots.length ? h('p', {class: 'muted'}, t('emby.pathMapHint')) : null,
    e.roots.length ? h('div', {class: 'grid'}, e.roots.map(r => field(r.name, maps[r.id]))) : null,
    e.last ? h('p', {class: e.last.ok ? 'ok' : 'error'}, t('emby.last', {date: new Date(e.last.time).toLocaleString(), result: e.last.ok ? 'OK' : e.last.message})) : null,
    h('div', {class: 'actions'},
      h('button', {class: 'primary', id: 'save-emby', onclick: () => save(status, async () => {
        const body = {enabled: enabled.checked, url: url.value, mode: mode.value, refreshAfterSave: after.checked, pathMap: Object.fromEntries(Object.entries(maps).map(([id, i]) => [id, i.value]))};
        if (key.value) body.key = key.value;
        await api('PATCH', '/api/emby', body);
        key.value = '';
      })}, t('common.save')),
      h('button', {id: 'test-emby', onclick: async () => {
        testBox.textContent = t('providers.testing');
        try {
          const r = await api('POST', '/api/emby/test', {});
          fill(testBox, h('p', {class: r.ok ? 'ok' : 'error'}, r.ok ? t('emby.testOk', {name: r.serverName, version: r.version}) : `${t('providers.testFail.' + r.code)} — ${r.message}`));
        } catch (err) {
          testBox.textContent = errorText(err.message);
        }
      }}, t('emby.test'))),
    testBox, status);
}

async function limitsTab(panel) {
  const [all, usageData] = await Promise.all([api('GET', '/api/settings'), api('GET', '/api/usage')]);
  const usage = usageData.limits;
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

async function budgetTab(panel) {
  const [all, state] = await Promise.all([api('GET', '/api/settings'), api('GET', '/api/budget')]);
  const b = all.budget;
  const status = statusLine();
  const currency = h('input', {id: 'bd-currency', value: b.currency, maxlength: 3, pattern: '[A-Z]{3}', class: 'short'});
  const input = (id, v) => h('input', {id, type: 'number', min: 0, step: 0.01, value: v || '', placeholder: t('budget.none')});
  const job = input('bd-job', b.job);
  const day = input('bd-day', b.day);
  const month = input('bd-month', b.month);
  const strict = h('input', {type: 'checkbox', id: 'bd-strict', checked: b.strict});
  const line = k => (state[k].limit ? t('budget.used', {spent: state[k].spent.toFixed(4), limit: state[k].limit, cur: state.currency}) : t('budget.unlimited'));
  panel.append(
    h('p', {class: 'muted'}, t('budget.intro')),
    h('ul', {}, h('li', {}, t('budget.today'), ': ', line('day')), h('li', {}, t('budget.thisMonth'), ': ', line('month')),
      state.day.unpriced ? h('li', {class: 'warn'}, t('budget.unpriced', {n: state.day.unpriced})) : null),
    h('div', {class: 'grid'},
      field(t('budget.currency'), currency, t('budget.currencyHint')),
      field(t('budget.job'), job), field(t('budget.day'), day), field(t('budget.month'), month)),
    h('label', {class: 'check'}, strict, t('budget.strict')),
    h('p', {class: 'muted'}, t('budget.note')),
    h('div', {class: 'actions'}, h('button', {class: 'primary', id: 'save-budget', onclick: () => save(status, () => api('PATCH', '/api/settings', {
      budget: {currency: currency.value.trim().toUpperCase(), job: Number(job.value) || 0, day: Number(day.value) || 0, month: Number(month.value) || 0, strict: strict.checked},
    }))}, t('common.save'))),
    h('p', {}, h('a', {href: '#/usage'}, t('budget.prices'))),
    status);
}

async function backupTab(panel) {
  const list = await api('GET', '/api/backup');
  const status = statusLine();
  const reload = async () => {
    clear(panel);
    await backupTab(panel);
  };
  const withKeys = h('input', {type: 'checkbox', id: 'bk-keys'});
  const pass = h('input', {type: 'password', id: 'bk-pass', autocomplete: 'new-password', minlength: 12});
  const file = h('input', {type: 'file', id: 'bk-file', accept: '.json,application/json'});
  const importPass = h('input', {type: 'password', id: 'bk-import-pass', autocomplete: 'off'});
  panel.append(
    h('h3', {}, t('backup.db')),
    h('p', {class: 'muted'}, t('backup.dbIntro')),
    h('div', {class: 'actions'}, h('button', {class: 'primary', id: 'bk-create', onclick: () => save(status, async () => { await api('POST', '/api/backup', {}); await reload(); }, t('backup.created'))}, t('backup.create'))),
    list.length ? h('div', {class: 'table-wrap'}, h('table', {},
      h('thead', {}, h('tr', {}, h('th', {scope: 'col'}, t('backup.file')), h('th', {scope: 'col'}, t('backup.date')), h('th', {scope: 'col'}, t('backup.size')), h('th', {scope: 'col'}, h('span', {class: 'visually-hidden'}, t('archive.actions'))))),
      h('tbody', {}, list.map(b => h('tr', {},
        h('td', {}, b.name), h('td', {}, new Date(b.created).toLocaleString(language() === 'en' ? 'en-GB' : 'pl-PL')), h('td', {}, `${formatNumber(Math.ceil(b.size / 1024), language())} KB`),
        h('td', {}, h('a', {class: 'button', href: '/api/backup/file?name=' + encodeURIComponent(b.name), download: b.name}, t('common.download')))))))) : h('p', {class: 'muted'}, t('backup.none')),
    h('p', {class: 'muted'}, t('backup.restoreDb')),
    h('pre', {class: 'changelog'}, 'docker compose stop subflow\ndocker compose cp ./subflow-backup.sqlite subflow:/data/subflow.sqlite\ndocker compose start subflow'),
    h('h3', {}, t('backup.config')),
    h('p', {class: 'muted'}, t('backup.configIntro')),
    h('label', {class: 'check'}, withKeys, t('backup.withKeys')),
    h('div', {class: 'grid'}, field(t('backup.passphrase'), pass, t('backup.passphraseHint'))),
    h('div', {class: 'actions'}, h('button', {id: 'bk-export', onclick: () => save(status, async () => {
      const data = await api('POST', '/api/backup/config/export', {includeSecrets: withKeys.checked, passphrase: pass.value});
      download(`subflow-config-${new Date().toISOString().slice(0, 10)}.json`, new Blob([JSON.stringify(data, null, 2)], {type: 'application/json'}));
      pass.value = '';
    }, t('backup.exported'))}, t('backup.export'))),
    h('h4', {}, t('backup.import')),
    h('p', {class: 'muted'}, t('backup.importIntro')),
    h('div', {class: 'grid'}, field(t('backup.importFile'), file), field(t('backup.passphrase'), importPass, t('backup.importPassHint'))),
    h('div', {class: 'actions'}, h('button', {class: 'primary', id: 'bk-import', onclick: () => save(status, async () => {
      const f = file.files[0];
      if (!f) throw Error(t('backup.chooseFile'));
      let config;
      try {
        config = JSON.parse(decode(new Uint8Array(await f.arrayBuffer())));
      } catch {
        throw Error(t('backup.notJson'));
      }
      if (!confirm(t('backup.importConfirm'))) return;
      const r = await api('POST', '/api/backup/config/import', {config, passphrase: importPass.value});
      importPass.value = '';
      status.dataset.result = JSON.stringify(r);
      const s2 = await api('GET', '/api/settings');
      state.settings = s2.general;
    }, t('backup.imported'))}, t('backup.importButton'))),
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
    status,
    h('h3', {}, t('security.outbound')),
    h('p', {class: 'muted'}, t('security.outboundHint')),
    h('pre', {class: 'changelog'}, 'ALLOW_PRIVATE_HOSTS=192.168.1.20,ollama'));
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

const renderers = {general: generalTab, providers: providersTab, profiles: profilesTab, engine: engineTab, emby: embyTab, limits: limitsTab, budget: budgetTab, backup: backupTab, security: securityTab, archive: archiveTab, about: aboutTab};

export function render(container, ctx) {
  const tab = TABS.includes(ctx.rest[0]) ? ctx.rest[0] : 'general';
  const panel = h('section', {class: 'panel', id: 'tab-' + tab, role: 'tabpanel'});
  const tabs = h('nav', {class: 'tabs', 'aria-label': t('settings.title')},
    TABS.map(name => h('a', {href: '#/settings/' + name, class: name === tab ? 'active' : null, 'aria-current': name === tab ? 'page' : null}, t('settings.tab.' + name))));
  fill(container, h('h1', {}, t('settings.title')), tabs, panel);
  Promise.resolve(renderers[tab](panel, ctx)).catch(e => panel.append(h('p', {class: 'status error'}, errorText(e.message))));
}
