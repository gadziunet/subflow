import {api, state} from '../api.mjs';
import {h, clear, fill, field, select, formatDate, formatNumber} from '../dom.mjs';
import {t, errorText, language, languageName, LANGUAGE_CODES} from '../i18n.mjs';
import {watch} from '../live.mjs';
import {namingControls} from '../naming.mjs';

const view = {rootId: null, path: '', recursive: true, filter: 'all', checked: new Set(), picks: new Map(), touched: new Set(), suffix: null, target: null, connectionId: null, profileId: '', glossaryId: '', naming: null};
const FILTERS = ['all', 'missing', 'has', 'forced', 'unknown', 'nosource'];
const fmt = n => formatNumber(n ?? 0, language());

function badge(status, processing) {
  const s = processing ? 'PROCESSING' : status;
  return h('span', {class: 'badge media-' + s.toLowerCase()}, t('media.status.' + s));
}

function summaryText(s) {
  if (!s || !s.scanned) return t('media.notScanned');
  const pct = Math.round((s.withTarget / s.scanned) * 100);
  return t('media.summary', {with: s.withTarget, total: s.scanned, pct, date: formatDate(s.lastScan, language())});
}

function trackLabel(tr) {
  const parts = [tr.lang ? tr.lang.toUpperCase() : '?', t(tr.kind === 'external' ? 'media.external' : 'media.embedded'), (tr.format || tr.codec || '').toUpperCase()];
  if (tr.forced) parts.push('forced');
  if (tr.sdh) parts.push('SDH');
  if (tr.bitmap && tr.kind === 'embedded') parts.push(t('media.bitmap'));
  if (tr.uncertain) parts.push(t('media.uncertain'));
  if (tr.valid === false) parts.push(t('media.broken'));
  if (tr.encoding && tr.encoding.endsWith('?')) parts.push(t('media.encodingGuess', {enc: tr.encoding.slice(0, -1)}));
  return parts.join(' · ');
}

export function render(container) {
  const status = h('p', {class: 'status', role: 'status', 'aria-live': 'polite'});
  const browser = h('section', {class: 'panel', 'aria-labelledby': 'm-browse'});
  const results = h('section', {class: 'panel', 'aria-labelledby': 'm-items'});
  const planBox = h('section', {class: 'panel', 'aria-labelledby': 'm-plan'});
  let roots = [];
  let items = [];
  let unscanned = [];
  let itemsRequest = 0;
  let stopScanWatch = null;
  let stopped = false;

  const fail = e => { status.textContent = errorText(e.message); };

  function selectionChanged() {
    Promise.all([loadBrowser(), loadItems()]).catch(fail);
  }

  async function loadBrowser() {
    const data = await api('GET', `/api/media/browse?root=${encodeURIComponent(view.rootId)}&path=${encodeURIComponent(view.path)}`);
    const crumbs = [h('button', {class: 'link', onclick: () => go('')}, data.root.name)];
    let acc = '';
    for (const part of data.rel ? data.rel.split('/') : []) {
      acc = acc ? acc + '/' + part : part;
      const target = acc;
      crumbs.push(' / ', h('button', {class: 'link', onclick: () => go(target)}, part));
    }
    const here = [...data.dirs, ...data.videos].map(x => x.rel);
    const rows = [];
    for (const d of data.dirs) {
      const box = h('input', {type: 'checkbox', checked: view.checked.has(d.rel), 'aria-label': t('media.select', {name: d.name}), onchange: e => {
        e.target.checked ? view.checked.add(d.rel) : view.checked.delete(d.rel);
        selectionChanged();
      }});
      rows.push(h('tr', {}, h('td', {}, box), h('td', {}, h('button', {class: 'link folder', onclick: () => go(d.rel)}, '📁 ' + d.name)), h('td', {class: 'muted'}, summaryText(d.summary))));
    }
    for (const v of data.videos) {
      const box = h('input', {type: 'checkbox', checked: view.checked.has(v.rel), 'aria-label': t('media.select', {name: v.name}), onchange: e => {
        e.target.checked ? view.checked.add(v.rel) : view.checked.delete(v.rel);
        selectionChanged();
      }});
      rows.push(h('tr', {}, h('td', {}, box), h('td', {}, v.name, v.changed ? h('small', {class: 'block warn'}, t('media.changed')) : null), h('td', {}, badge(v.status, v.processing))));
    }
    const recursive = h('input', {type: 'checkbox', id: 'm-recursive', checked: view.recursive, onchange: e => {
      view.recursive = e.target.checked;
      loadItems().catch(fail);
    }});
    fill(browser,
      h('h2', {id: 'm-browse'}, t('media.folders')),
      roots.length > 1 ? field(t('media.root'), select(roots.map(r => [r.id, r.name]), view.rootId, {onchange: e => { view.rootId = e.target.value; view.checked.clear(); go(''); }})) : null,
      h('nav', {class: 'crumbs', 'aria-label': t('media.path')}, crumbs),
      h('p', {class: 'muted'}, summaryText(data.summary)),
      rows.length ? h('div', {class: 'actions'},
        h('button', {id: 'select-all', disabled: here.every(rel => view.checked.has(rel)), onclick: () => { here.forEach(rel => view.checked.add(rel)); selectionChanged(); }}, t('media.selectAll')),
        view.checked.size ? h('span', {class: 'muted'}, t('media.selection', {n: view.checked.size})) : null) : null,
      rows.length ? h('div', {class: 'table-wrap'}, h('table', {class: 'media-table browse-table'}, h('tbody', {}, rows))) : h('p', {class: 'muted'}, t('media.empty')),
      h('div', {class: 'actions'},
        h('label', {class: 'check'}, recursive, t('media.recursive')),
        scanButton,
        view.checked.size ? h('button', {onclick: () => { view.checked.clear(); selectionChanged(); }}, t('media.clearSelection')) : null,
        emby?.enabled ? h('button', {id: 'emby-refresh', onclick: async () => {
          try {
            const r = await api('POST', '/api/emby/refresh', {root: view.rootId, paths: [view.path || '.']});
            status.textContent = r.ok ? t('emby.refreshed', {mode: t(r.mode === 'path' ? 'emby.modePath' : 'emby.modeFull')}) : t('emby.refreshFailed') + ' ' + (r.message || '');
          } catch (e) {
            fail(e);
          }
        }}, t('emby.refreshFolder')) : null),
      h('p', {class: 'muted'}, t('media.scanHint')));
    updateScanButton();
  }

  const scanButton = h('button', {class: 'primary', id: 'scan', onclick: () => startScan().catch(fail)});
  function updateScanButton() {
    scanButton.textContent = view.checked.size ? t('media.scanSelected', {n: view.checked.size}) : t('media.scanFolder');
  }

  async function startScan() {
    status.textContent = '';
    const paths = view.checked.size ? [...view.checked] : [view.path];
    const {id} = await api('POST', '/api/media/scans', {root: view.rootId, paths, recursive: view.recursive});
    scanButton.disabled = true;
    const poll = async () => {
      if (stopped) return;
      const s = await api('GET', '/api/media/scans/' + id);
      status.textContent = s.state === 'running' ? t('media.scanning', {done: s.done, total: s.total || '…'}) :
        s.state === 'failed' ? errorText(s.error) : t('media.scanDone', {n: s.done}) + (s.warnings.length ? ' ' + s.warnings.join(' ') : '');
      if (s.state === 'running') return;
      stopScanWatch?.();
      stopScanWatch = null;
      scanButton.disabled = false;
      await loadBrowser();
      await loadItems();
    };
    stopScanWatch?.();
    stopScanWatch = watch('scan', () => poll().catch(fail), {active: () => true});
  }

  async function loadItems() {
    const request = ++itemsRequest;
    const paths = [...view.checked];
    const loaded = paths.length ? await api('POST', '/api/media/items', {root: view.rootId, paths, recursive: view.recursive})
      : await api('GET', `/api/media/items?root=${encodeURIComponent(view.rootId)}&path=${encodeURIComponent(view.path)}&recursive=${view.recursive ? 1 : 0}&filter=all`);
    if (request !== itemsRequest) return;
    items = loaded;
    const known = new Set();
    for (const it of items) {
      known.add(it.rel);
      for (let dir = it.dir; dir; dir = dir.includes('/') ? dir.slice(0, dir.lastIndexOf('/')) : '') known.add(dir);
    }
    unscanned = items.length < 2000 ? paths.filter(p => !known.has(p)).sort() : [];
    for (const it of items) {
      if (!it.sourceCandidates.includes(view.picks.get(it.id))) {
        if (it.sourceId) view.picks.set(it.id, it.sourceId);
        else view.picks.delete(it.id);
      }
      if (!view.touched.has(it.id) && it.status === 'MISSING_TARGET' && it.sourceId && !it.processing) view.picks.set(it.id + ':on', true);
    }
    renderItems();
  }

  function matches(it, filter) {
    const map = {all: null, missing: ['MISSING_TARGET'], has: ['HAS_TARGET'], forced: ['TARGET_FORCED_ONLY'], unknown: ['UNKNOWN', 'INVALID'], nosource: ['NO_SOURCE']};
    return !map[filter] || map[filter].includes(it.status);
  }

  function selectedItems() {
    return items.filter(it => view.picks.get(it.id + ':on') && view.picks.get(it.id));
  }

  function renderItems() {
    const counts = Object.fromEntries(FILTERS.map(f => [f, items.filter(it => matches(it, f)).length]));
    counts.all += unscanned.length;
    const total = counts.all;
    const chips = h('div', {class: 'chips', role: 'group', 'aria-label': t('media.filter')}, FILTERS.map(f =>
      h('button', {class: f === view.filter ? 'chip active' : 'chip', 'aria-pressed': f === view.filter ? 'true' : 'false', onclick: () => { view.filter = f; renderItems(); }},
        `${t('media.filter.' + f)} (${counts[f]})`)));
    const visible = items.filter(it => matches(it, view.filter));
    const rows = visible.map(it => {
      const candidates = it.tracks.filter(tr => it.sourceCandidates.includes(tr.id));
      const canTranslate = candidates.length && it.status !== 'HAS_TARGET' && !it.processing;
      const on = h('input', {type: 'checkbox', disabled: !canTranslate, checked: !!(canTranslate && view.picks.get(it.id + ':on')), 'aria-label': t('media.select', {name: it.name}), onchange: e => {
        view.touched.add(it.id);
        view.picks.set(it.id + ':on', e.target.checked);
        updatePlanButton();
      }});
      const source = candidates.length > 1 ? select(candidates.map(tr => [tr.id, trackLabel(tr)]), view.picks.get(it.id), {'aria-label': t('media.source'), onchange: e => view.picks.set(it.id, e.target.value)})
        : candidates.length ? h('span', {}, trackLabel(candidates[0])) : h('span', {class: 'muted'}, t('media.noSource'));
      return h('tr', {},
        h('td', {}, on),
        h('td', {}, h('strong', {}, it.name), it.dir !== view.path ? h('small', {class: 'block muted'}, it.dir) : null, it.changed ? h('small', {class: 'block warn'}, t('media.changed')) : null),
        h('td', {}, badge(it.status, it.processing)),
        h('td', {}, it.tracks.length ? h('ul', {class: 'tracks'}, it.tracks.map(tr => h('li', {}, trackLabel(tr)))) : h('span', {class: 'muted'}, t('media.noTracks')),
          it.probeError ? h('small', {class: 'block warn'}, t('media.probeError')) : null),
        h('td', {}, source));
    });
    if (view.filter === 'all') {
      for (const rel of unscanned) {
        rows.push(h('tr', {}, h('td', {}), h('td', {}, h('strong', {}, rel.split('/').pop())), h('td', {}, badge('NOT_SCANNED')), h('td', {}), h('td', {})));
      }
    }
    const last = items.reduce((m, it) => Math.max(m, it.scanned || 0), 0);
    fill(results,
      h('h2', {id: 'm-items'}, t('media.items')),
      view.checked.size ? h('p', {class: 'muted'}, t('media.onlySelected')) : null,
      items.length ? h('p', {class: 'muted'}, t('media.stale', {date: formatDate(last, language())})) : null,
      total ? chips : null,
      total ? h('div', {class: 'table-wrap'}, h('table', {class: 'media-table'},
        h('thead', {}, h('tr', {}, ['', 'media.col.name', 'media.col.status', 'media.col.tracks', 'media.col.source'].map(k => h('th', {scope: 'col'}, k ? t(k) : h('span', {class: 'visually-hidden'}, t('media.col.pick')))))),
        h('tbody', {}, rows))) : h('p', {class: 'muted'}, t('media.noItems')));
    renderPlanForm();
  }

  const planButton = h('button', {class: 'primary', id: 'dry-run'});
  function updatePlanButton() {
    const n = selectedItems().length;
    planButton.textContent = t('media.dryRun', {n});
    namingCtl?.refresh();
    planButton.disabled = !n || (!view.connectionId && !view.profileId);
  }

  let namingCtl = null;
  let connections = [];
  let profiles = [];
  let glossaries = [];
  let emby = null;
  function renderPlanForm() {
    view.target ??= state.settings.target === 'auto' ? 'pl' : state.settings.target;
    view.suffix ??= '.' + view.target;
    view.naming ??= {template: state.settings.template || '', format: state.settings.format || 'keep', bilingual: !!state.settings.bilingual};
    const provider = connections.length ? select(connections.map(c => [c.id, c.model ? `${c.name} · ${c.model}` : c.name]), view.connectionId, {id: 'm-provider', onchange: e => { view.connectionId = e.target.value; updatePlanButton(); }})
      : h('p', {class: 'notice'}, t('translate.noProviders'), ' ', h('a', {href: '#/settings/providers'}, t('translate.addProvider')));
    const target = select(LANGUAGE_CODES.filter(c => c !== 'auto').map(c => [c, languageName(c)]), view.target, {id: 'm-target', onchange: e => { view.target = e.target.value; }});
    const naming = namingControls(view.naming, () => ({
      files: selectedItems().slice(0, 20).map(it => it.name.replace(/\.[^.]+$/, '') + '.srt'), suffix: view.suffix, source: 'en', target: view.target,
      engine: connections.find(c => c.id === view.connectionId)?.type || '',
    }), v => { view.naming = v; });
    namingCtl = naming;
    const suffix = h('input', {id: 'm-suffix', value: view.suffix, maxlength: 80, oninput: e => { view.suffix = e.target.value; naming.refresh(); }});
    planButton.onclick = () => runPlan().catch(fail);
    updatePlanButton();
    const providerField = field(t('translate.provider'), provider);
    providerField.hidden = !!view.profileId;
    const profile = select([['', t('profiles.none')], ...profiles.map(p => [p.id, p.name])], view.profileId, {id: 'm-profile', onchange: e => {
      view.profileId = e.target.value;
      const p = profiles.find(x => x.id === view.profileId);
      if (p) {
        view.target = p.target;
        view.suffix = p.suffix;
        view.naming = p.naming;
        if (p.glossaryId) view.glossaryId = p.glossaryId;
      }
      renderPlanForm();
    }});
    const glossary = select([['', t('profiles.noGlossary')], ...glossaries.map(g => [g.id, g.name])], view.glossaryId, {id: 'm-glossary', onchange: e => { view.glossaryId = e.target.value; }});
    fill(planBox,
      h('h2', {id: 'm-plan'}, t('media.translate')),
      h('div', {class: 'grid'},
        profiles.length ? field(t('profiles.profile'), profile) : null,
        glossaries.length ? field(t('nav.glossaries'), glossary) : null,
        providerField, field(t('translate.target'), target), field(t('translate.suffix'), suffix)),
      naming.element,
      h('p', {class: 'muted'}, t('media.dryRunHint')),
      h('div', {class: 'actions'}, planButton),
      h('div', {id: 'plan-result'}));
  }

  async function runPlan() {
    status.textContent = '';
    planButton.disabled = true;
    const box = planBox.querySelector('#plan-result');
    fill(box, h('p', {class: 'muted'}, t('media.preparing')));
    try {
      const budgetState = api('GET', '/api/budget').catch(() => null);
      const p = await api('POST', '/api/media/plans', {
        connectionId: view.connectionId, profileId: view.profileId || undefined, glossaryId: view.glossaryId || undefined, source: 'en', target: view.target, suffix: view.suffix, naming: view.naming,
        items: selectedItems().map(it => ({itemId: it.id, trackId: view.picks.get(it.id)})),
      });
      renderPlan(box, p, await budgetState);
    } catch (e) {
      fill(box, h('p', {class: 'error'}, errorText(e.message)));
    } finally {
      updatePlanButton();
    }
  }

  function renderPlan(box, p, budget) {
    const e = p.estimate;
    const lines = [t('media.planFiles', {n: p.files, chars: fmt(p.chars), units: fmt(p.units)})];
    if (e.inputTokens) lines.push(t('media.planTokens', {inLo: fmt(e.inputTokens[0]), inHi: fmt(e.inputTokens[1]), outLo: fmt(e.outputTokens[0]), outHi: fmt(e.outputTokens[1])}));
    lines.push(e.cost ? t('media.planCost', {lo: e.cost[0].toFixed(4), hi: e.cost[1].toFixed(4), cur: e.currency}) : t('media.planNoPrice'));
    const over = [];
    if (budget && e.cost && e.currency === budget.currency) {
      for (const k of ['day', 'month']) {
        const b = budget[k];
        if (b.limit) {
          const left = b.limit - b.spent - b.reserved;
          lines.push(t('budget.left.' + k, {left: Math.max(0, left).toFixed(4), limit: b.limit, cur: budget.currency}));
          if (e.cost[1] > left) over.push(k);
        }
      }
      if (budget.job.limit && e.cost[1] > budget.job.limit) over.push('job');
    }
    if (budget?.strict && !e.cost) over.push('price');
    if (p.naming?.format && p.naming.format !== 'keep') lines.push(t('media.planFormat', {format: p.naming.format.toUpperCase()}));
    if (p.naming?.bilingual) lines.push(t('naming.bilingual'));
    const confirmButton = h('button', {class: 'primary', id: 'confirm-plan', disabled: !p.files || !p.dailyLimit.fits, onclick: async () => {
      confirmButton.disabled = true;
      try {
        const r = await api('POST', `/api/media/plans/${p.id}/confirm`, {});
        view.picks.clear();
        view.touched.clear();
        location.hash = '#/queue';
        if (r.skipped.length > p.skipped.length) status.textContent = t('media.skippedLater');
      } catch (err) {
        status.textContent = errorText(err.message);
        confirmButton.disabled = false;
      }
    }}, t('media.confirm', {n: p.files}));
    fill(box,
      h('h3', {}, t('media.planTitle')),
      h('ul', {}, lines.map(l => h('li', {}, l))),
      !p.dailyLimit.fits ? h('p', {class: 'error'}, t('media.overLimit')) : null,
      over.length ? h('p', {class: 'warn'}, t('budget.planWarn')) : null,
      p.entries.length ? h('div', {class: 'table-wrap'}, h('table', {},
        h('thead', {}, h('tr', {}, ['media.col.source', 'media.col.output', 'media.col.chars'].map(k => h('th', {scope: 'col'}, t(k))))),
        h('tbody', {}, p.entries.map(en => h('tr', {},
          h('td', {}, en.sourceLabel, en.warnings.map(w => h('small', {class: 'block warn'}, t('media.warn.' + w)))),
          h('td', {}, en.output, h('small', {class: 'block muted'}, en.targetRel)),
          h('td', {}, fmt(en.chars))))))) : null,
      p.skipped.length ? h('details', {open: true}, h('summary', {}, t('media.skipped', {n: p.skipped.length})),
        h('ul', {}, p.skipped.map(s => h('li', {}, `${s.name}: ${t('media.skip.' + s.reason)}${s.detail ? ' (' + s.detail + ')' : ''}`)))) : null,
      h('p', {class: 'muted'}, t('media.estimateNote')),
      h('div', {class: 'actions'}, confirmButton));
  }

  function go(rel) {
    view.path = rel;
    Promise.all([loadBrowser(), loadItems()]).catch(fail);
  }

  fill(container, h('h1', {}, t('media.title')), status, browser, results, planBox);

  (async () => {
    roots = await api('GET', '/api/media/roots');
    if (!roots.length) {
      fill(browser, h('h2', {}, t('media.noRootsTitle')), h('p', {}, t('media.noRoots')),
        h('pre', {class: 'changelog'}, '# docker-compose.yml\nvolumes:\n  - /srv/multimedia:/media\n\n# Unraid: pole „Folder z filmami” = /mnt/user/multimedia'));
      results.hidden = true;
      planBox.hidden = true;
      return;
    }
    if (!roots.some(r => r.id === view.rootId)) {
      view.rootId = roots[0].id;
      view.path = '';
    }
    const [prov, pr, gl, em] = await Promise.all([api('GET', '/api/providers'), api('GET', '/api/profiles'), api('GET', '/api/glossaries'), api('GET', '/api/emby')]);
    connections = prov.connections.filter(c => c.active);
    profiles = pr.profiles;
    glossaries = gl;
    emby = em;
    if (!profiles.some(p => p.id === view.profileId)) view.profileId = '';
    if (!glossaries.some(g => g.id === view.glossaryId)) view.glossaryId = '';
    if (!connections.some(c => c.id === view.connectionId)) view.connectionId = connections[0]?.id || null;
    await loadBrowser();
    await loadItems();
  })().catch(fail);

  return () => {
    stopped = true;
    stopScanWatch?.();
  };
}
