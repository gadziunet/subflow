import {api, state} from '../api.mjs';
import {h, fill, field, select, formatDate, formatNumber} from '../dom.mjs';
import {t, errorText, language, languageName, LANGUAGE_CODES} from '../i18n.mjs';
import {watch} from '../live.mjs';
import {namingControls} from '../naming.mjs';
import {stepper, stepNav} from '../wizard.mjs';

// Step-by-step flow: 0 pick folders, 1 scan, 2 episodes, 3 settings, 4 summary (dry run), 5 added to the queue.
const STEPS = ['media.stepPick', 'media.stepScan', 'media.stepItems', 'media.stepSettings', 'media.stepSummary'];
const view = {
  step: 0, rootId: null, path: '', pickFilter: 'all', dirFilter: null, checked: new Set(), scanned: false, recursive: true, filter: 'all',
  picks: new Map(), touched: new Set(), suffix: null, target: null, connectionId: null, profileId: '', glossaryId: '', naming: null,
  plan: null, budget: null, queued: 0,
};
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

function resetFlow() {
  view.step = 0;
  view.checked.clear();
  view.scanned = false;
  view.picks.clear();
  view.touched.clear();
  view.plan = null;
}

export function render(container) {
  const status = h('p', {class: 'status', role: 'status', 'aria-live': 'polite'});
  const bar = h('div', {class: 'wizard-bar'});
  const panel = h('section', {class: 'panel', 'aria-labelledby': 'm-step'});
  let roots = [];
  let items = [];
  let unscanned = [];
  let connections = [];
  let profiles = [];
  let glossaries = [];
  let emby = null;
  let stopScanWatch = null;
  let stopped = false;

  const fail = e => { status.textContent = errorText(e.message); };
  const heading = (key, lead) => [h('h2', {id: 'm-step', tabindex: '-1'}, t(key)), lead ? h('p', {class: 'muted step-lead'}, t(lead)) : null];

  function goStep(n) {
    view.step = n;
    status.textContent = '';
    show().then(() => panel.querySelector('h2')?.focus()).catch(fail);
  }

  async function show() {
    fill(bar, stepper(STEPS.map(k => t(k)), view.step));
    if (view.step === 0) return showPick();
    if (view.step === 1) return showScan();
    if (view.step === 2) return showItems();
    if (view.step === 3) return showSettings();
    if (view.step === 4) return showSummary();
    return showDone();
  }

  // Step 1: browse and tick folders (or single films). Clicking a folder opens it; filters narrow the videos.
  async function showPick() {
    const data = await api('GET', `/api/media/browse?root=${encodeURIComponent(view.rootId)}&path=${encodeURIComponent(view.path)}`);
    const go = rel => { view.path = rel; showPick().catch(fail); };
    const crumbs = [h('button', {type: 'button', class: 'link', onclick: () => go('')}, data.root.name)];
    let acc = '';
    for (const part of data.rel ? data.rel.split('/') : []) {
      acc = acc ? acc + '/' + part : part;
      const target = acc;
      crumbs.push(' / ', h('button', {type: 'button', class: 'link', onclick: () => go(target)}, part));
    }
    // Filters for the videos in this folder (status from the last scan). With a filter on,
    // only matching videos are listed, so "Select all" ticks exactly those.
    const counts = Object.fromEntries(FILTERS.map(f => [f, data.videos.filter(v => matches(v, f)).length]));
    const dirs = view.pickFilter === 'all' ? data.dirs : [];
    const videos = data.videos.filter(v => matches(v, view.pickFilter));
    const here = [...dirs, ...videos].map(x => x.rel);
    const chips = data.videos.length ? h('div', {class: 'chips', role: 'group', 'aria-label': t('media.filter')}, FILTERS.map(f =>
      h('button', {type: 'button', class: f === view.pickFilter ? 'chip active' : 'chip', 'aria-pressed': f === view.pickFilter ? 'true' : 'false', onclick: () => { view.pickFilter = f; showPick().catch(fail); }},
        `${t('media.filter.' + f)} (${counts[f]})`))) : null;
    const tick = rel => e => {
      if (e.target.checked) view.checked.add(rel);
      else view.checked.delete(rel);
      view.scanned = false;
      showPick().catch(fail);
    };
    const rows = [];
    for (const d of dirs) {
      rows.push(h('tr', {class: 'browse-row'},
        h('td', {}, h('input', {type: 'checkbox', checked: view.checked.has(d.rel), 'aria-label': t('media.select', {name: d.name}), onchange: tick(d.rel)})),
        h('td', {}, h('button', {type: 'button', class: 'folder-pick', onclick: () => go(d.rel)},
          h('span', {}, '📁 ' + d.name), h('small', {}, summaryText(d.summary)))),
        h('td', {})));
    }
    for (const v of videos) {
      rows.push(h('tr', {class: 'browse-row'},
        h('td', {}, h('input', {type: 'checkbox', checked: view.checked.has(v.rel), 'aria-label': t('media.select', {name: v.name}), onchange: tick(v.rel)})),
        h('td', {}, v.name, v.changed ? h('small', {class: 'block warn'}, t('media.changed')) : null),
        h('td', {}, badge(v.status, v.processing))));
    }
    const next = h('button', {type: 'button', class: 'primary', id: 'to-scan', disabled: !view.checked.size, onclick: () => goStep(1)}, t('media.toScan'));
    // "Select all" and "Clear selection" sit on the left, above and below the list.
    const selectAll = () => { here.forEach(rel => view.checked.add(rel)); view.scanned = false; showPick().catch(fail); };
    const clearAll = () => { view.checked.clear(); view.scanned = false; showPick().catch(fail); };
    const selectionButtons = place => h('div', {class: 'actions selection-actions'},
      h('button', {type: 'button', id: place === 'top' ? 'select-all' : 'select-all-bottom', disabled: !here.length || here.every(rel => view.checked.has(rel)), onclick: selectAll}, t('media.selectAll')),
      h('button', {type: 'button', id: place === 'top' ? 'clear-selection' : 'clear-selection-bottom', disabled: !view.checked.size, onclick: clearAll}, t('media.clearSelection')));
    fill(panel,
      heading('media.pickTitle', 'media.pickLead'),
      roots.length > 1 ? h('div', {class: 'grid'}, field(t('media.root'), select(roots.map(r => [r.id, r.name]), view.rootId, {onchange: e => { view.rootId = e.target.value; view.checked.clear(); view.scanned = false; go(''); }}))) : null,
      h('nav', {class: 'crumbs', 'aria-label': t('media.path')}, crumbs),
      h('p', {class: 'muted'}, summaryText(data.summary)),
      chips,
      rows.length ? selectionButtons('top') : null,
      rows.length ? h('div', {class: 'table-wrap'}, h('table', {class: 'media-table browse-table'}, h('tbody', {}, rows)))
        : h('p', {class: 'muted'}, t(view.pickFilter === 'all' ? 'media.empty' : 'media.noMatch')),
      stepNav(rows.length ? selectionButtons('bottom') : null,
        h('span', {class: 'muted'}, view.checked.size ? t('media.selection', {n: view.checked.size}) : t('media.nothingChecked')),
        emby?.enabled ? h('button', {type: 'button', id: 'emby-refresh', onclick: async () => {
          try {
            const r = await api('POST', '/api/emby/refresh', {root: view.rootId, paths: [view.path || '.']});
            status.textContent = r.ok ? t('emby.refreshed', {mode: t(r.mode === 'path' ? 'emby.modePath' : 'emby.modeFull')}) : t('emby.refreshFailed') + ' ' + (r.message || '');
          } catch (e) {
            fail(e);
          }
        }}, t('emby.refreshFolder')) : null,
        next));
  }

  // Step 2: scan only the ticked entries. Reads files, sends nothing to providers.
  function showScan() {
    const recursive = h('input', {type: 'checkbox', id: 'm-recursive', checked: view.recursive, onchange: e => { view.recursive = e.target.checked; view.scanned = false; showScan(); }});
    const scanButton = h('button', {type: 'button', class: 'primary', id: 'scan', onclick: () => startScan(scanButton).catch(fail)}, t('media.scanSelected', {n: view.checked.size}));
    fill(panel,
      heading('media.scanTitle', 'media.scanHint'),
      h('ul', {class: 'picked'}, [...view.checked].map(rel => h('li', {}, rel))),
      h('label', {class: 'check'}, recursive, t('media.recursive')),
      view.scanned ? h('p', {class: 'done-box', role: 'status'}, view.scanned) : null,
      stepNav(() => goStep(0),
        view.scanned ? h('button', {type: 'button', onclick: () => startScan(scanButton).catch(fail)}, t('media.rescan')) : scanButton,
        view.scanned ? h('button', {type: 'button', class: 'primary', id: 'to-items', onclick: () => goStep(2)}, t('media.toItems')) : null));
  }

  async function startScan(button) {
    status.textContent = '';
    const paths = [...view.checked];
    const {id} = await api('POST', '/api/media/scans', {root: view.rootId, paths, recursive: view.recursive});
    button.disabled = true;
    const poll = async () => {
      if (stopped) return;
      const s = await api('GET', '/api/media/scans/' + id);
      if (s.state === 'running') {
        status.textContent = t('media.scanning', {done: s.done, total: s.total || '…'});
        return;
      }
      stopScanWatch?.();
      stopScanWatch = null;
      button.disabled = false;
      if (s.state === 'failed') {
        status.textContent = errorText(s.error);
        return;
      }
      status.textContent = '';
      view.scanned = t('media.scanDone', {n: s.done}) + (s.warnings.length ? ' ' + s.warnings.join(' ') : '');
      if (view.step === 1) showScan();
    };
    stopScanWatch?.();
    stopScanWatch = watch('scan', () => poll().catch(fail), {active: () => true});
  }

  async function loadItems() {
    const paths = [...view.checked];
    items = await api('POST', '/api/media/items', {root: view.rootId, paths, recursive: view.recursive});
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
  }

  function matches(it, filter) {
    const map = {all: null, missing: ['MISSING_TARGET'], has: ['HAS_TARGET'], forced: ['TARGET_FORCED_ONLY'], unknown: ['UNKNOWN', 'INVALID'], nosource: ['NO_SOURCE']};
    return !map[filter] || map[filter].includes(it.status);
  }

  const canTranslate = it => it.sourceCandidates.length && it.status !== 'HAS_TARGET' && !it.processing;
  const selectedItems = () => items.filter(it => canTranslate(it) && view.picks.get(it.id + ':on') && view.picks.get(it.id));

  // Step 3: pick episodes and their source track.
  async function showItems() {
    fill(panel, heading('media.itemsTitle'), h('p', {class: 'muted'}, t('media.loading')));
    await loadItems();
    renderItems();
  }

  function renderItems() {
    const next = h('button', {type: 'button', class: 'primary', id: 'to-settings', onclick: () => goStep(3)}, t('media.toSettings'));
    const count = h('span', {class: 'muted'});
    const refresh = () => {
      const picked = selectedItems();
      const n = picked.length;
      count.textContent = view.dirFilter === null ? t('media.pickedCount', {n})
        : t('media.pickedCountDir', {n, here: picked.filter(it => it.dir === view.dirFilter).length});
      next.disabled = !n;
    };
    // Subfolder filter: one button per folder that holds episodes, named relative to the
    // folder all of them share (e.g. "2025", "2026"). Ticked episodes in other subfolders stay ticked.
    const dirs = [...new Set(items.map(it => it.dir))].sort((a, b) => a.localeCompare(b));
    const split = d => d ? d.split('/') : [];
    let common = dirs.length ? split(dirs[0]) : [];
    for (const d of dirs) {
      const parts = split(d);
      let i = 0;
      while (i < common.length && i < parts.length && common[i] === parts[i]) i++;
      common = common.slice(0, i);
    }
    const dirLabel = d => split(d).slice(common.length).join('/') || split(d).pop() || '/';
    if (!dirs.includes(view.dirFilter)) view.dirFilter = null;
    const inDir = items.filter(it => view.dirFilter === null || it.dir === view.dirFilter);
    const dirChip = (d, label) => {
      const list = d === null ? items : items.filter(it => it.dir === d);
      const active = view.dirFilter === d;
      return h('button', {type: 'button', class: active ? 'chip active' : 'chip', 'aria-pressed': active ? 'true' : 'false', onclick: () => { view.dirFilter = d; renderItems(); }},
        t('media.dirCount', {name: label, with: list.filter(it => it.status === 'HAS_TARGET').length, total: list.length}));
    };
    const dirChips = dirs.length > 1 ? h('div', {class: 'chips', role: 'group', 'aria-label': t('media.dirFilter')},
      dirChip(null, t('media.dirAll')), dirs.map(d => dirChip(d, dirLabel(d)))) : null;
    const counts = Object.fromEntries(FILTERS.map(f => [f, inDir.filter(it => matches(it, f)).length]));
    if (view.dirFilter === null) counts.all += unscanned.length;
    const total = items.length + unscanned.length;
    const chips = h('div', {class: 'chips', role: 'group', 'aria-label': t('media.filter')}, FILTERS.map(f =>
      h('button', {type: 'button', class: f === view.filter ? 'chip active' : 'chip', 'aria-pressed': f === view.filter ? 'true' : 'false', onclick: () => { view.filter = f; renderItems(); }},
        `${t('media.filter.' + f)} (${counts[f]})`)));
    const rows = inDir.filter(it => matches(it, view.filter)).map(it => {
      const candidates = it.tracks.filter(tr => it.sourceCandidates.includes(tr.id));
      const can = canTranslate(it);
      const on = h('input', {type: 'checkbox', disabled: !can, checked: !!(can && view.picks.get(it.id + ':on')), 'aria-label': t('media.select', {name: it.name}), onchange: e => {
        view.touched.add(it.id);
        view.picks.set(it.id + ':on', e.target.checked);
        refresh();
      }});
      const source = candidates.length > 1 ? select(candidates.map(tr => [tr.id, trackLabel(tr)]), view.picks.get(it.id), {'aria-label': t('media.source'), onchange: e => view.picks.set(it.id, e.target.value)})
        : candidates.length ? h('span', {}, trackLabel(candidates[0])) : h('span', {class: 'muted'}, t('media.noSource'));
      return h('tr', {},
        h('td', {}, on),
        h('td', {}, h('strong', {}, it.name), h('small', {class: 'block muted'}, it.dir || '/'), it.changed ? h('small', {class: 'block warn'}, t('media.changed')) : null),
        h('td', {}, badge(it.status, it.processing)),
        h('td', {}, it.tracks.length ? h('ul', {class: 'tracks'}, it.tracks.map(tr => h('li', {}, trackLabel(tr)))) : h('span', {class: 'muted'}, t('media.noTracks')),
          it.probeError ? h('small', {class: 'block warn'}, t('media.probeError')) : null),
        h('td', {}, source));
    });
    if (view.filter === 'all' && view.dirFilter === null) {
      for (const rel of unscanned) {
        rows.push(h('tr', {}, h('td', {}), h('td', {}, h('strong', {}, rel.split('/').pop())), h('td', {}, badge('NOT_SCANNED')), h('td', {}), h('td', {})));
      }
    }
    const last = items.reduce((m, it) => Math.max(m, it.scanned || 0), 0);
    fill(panel,
      heading('media.itemsTitle', 'media.itemsLead'),
      items.length ? h('p', {class: 'muted'}, t('media.stale', {date: formatDate(last, language())})) : null,
      dirChips,
      total ? chips : null,
      total ? h('div', {class: 'table-wrap'}, h('table', {class: 'media-table'},
        h('thead', {}, h('tr', {}, ['', 'media.col.name', 'media.col.status', 'media.col.tracks', 'media.col.source'].map(k => h('th', {scope: 'col'}, k ? t(k) : h('span', {class: 'visually-hidden'}, t('media.col.pick')))))),
        h('tbody', {}, rows))) : h('p', {class: 'muted'}, t('media.noItems')),
      stepNav(() => goStep(1), count, next));
    refresh();
  }

  // Step 4: profile or engine, language, file name.
  function showSettings() {
    view.target ??= state.settings.target === 'auto' ? 'pl' : state.settings.target;
    view.suffix ??= '.' + view.target;
    view.naming ??= {template: state.settings.template || '', format: state.settings.format || 'keep', bilingual: !!state.settings.bilingual};
    const next = h('button', {type: 'button', class: 'primary', id: 'dry-run', onclick: () => runPlan(next).catch(fail)}, t('media.toSummary'));
    const updateNext = () => { next.disabled = !selectedItems().length || (!view.connectionId && !view.profileId); };
    const provider = connections.length ? select(connections.map(c => [c.id, c.model ? `${c.name} · ${c.model}` : c.name]), view.connectionId, {id: 'm-provider', onchange: e => { view.connectionId = e.target.value; updateNext(); }})
      : h('p', {class: 'notice'}, t('translate.noProviders'), ' ', h('a', {href: '#/settings/providers'}, t('translate.addProvider')));
    const target = select(LANGUAGE_CODES.filter(c => c !== 'auto').map(c => [c, languageName(c)]), view.target, {id: 'm-target', onchange: e => { view.target = e.target.value; naming.refresh(); }});
    const naming = namingControls(view.naming, () => ({
      files: [...new Set(selectedItems().map(it => it.name.replace(/\.[^.]+$/, '') + '.srt'))].slice(0, 20), suffix: view.suffix, source: 'en', target: view.target,
      engine: connections.find(c => c.id === view.connectionId)?.type || '',
    }), v => { view.naming = v; });
    const suffix = h('input', {id: 'm-suffix', value: view.suffix, maxlength: 80, oninput: e => { view.suffix = e.target.value; naming.refresh(); }});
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
      showSettings();
    }});
    const glossary = select([['', t('profiles.noGlossary')], ...glossaries.map(g => [g.id, g.name])], view.glossaryId, {id: 'm-glossary', onchange: e => { view.glossaryId = e.target.value; }});
    fill(panel,
      heading('media.settingsTitle', 'media.settingsLead'),
      h('div', {class: 'grid'},
        profiles.length ? field(t('profiles.profile'), profile) : null,
        glossaries.length ? field(t('nav.glossaries'), glossary) : null,
        providerField, field(t('translate.target'), target), field(t('translate.suffix'), suffix)),
      naming.element,
      h('p', {class: 'muted'}, t('media.dryRunHint')),
      stepNav(() => goStep(2), next));
    updateNext();
  }

  async function runPlan(button) {
    status.textContent = '';
    button.disabled = true;
    button.textContent = t('media.preparing');
    try {
      const budgetState = api('GET', '/api/budget').catch(() => null);
      view.plan = await api('POST', '/api/media/plans', {
        connectionId: view.connectionId, profileId: view.profileId || undefined, glossaryId: view.glossaryId || undefined, source: 'en', target: view.target, suffix: view.suffix, naming: view.naming,
        items: selectedItems().map(it => ({itemId: it.id, trackId: view.picks.get(it.id)})),
      });
      view.budget = await budgetState;
      goStep(4);
    } catch (e) {
      fail(e);
      button.disabled = false;
      button.textContent = t('media.toSummary');
    }
  }

  // Step 5: dry run result, then the only button that starts paid requests.
  function showSummary() {
    const p = view.plan;
    if (!p) return goStep(3);
    const budget = view.budget;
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
    const confirmButton = h('button', {type: 'button', class: 'primary', id: 'confirm-plan', disabled: !p.files || !p.dailyLimit.fits, onclick: async () => {
      confirmButton.disabled = true;
      try {
        const r = await api('POST', `/api/media/plans/${p.id}/confirm`, {});
        const later = r.skipped.length > p.skipped.length;
        view.queued = p.files - Math.max(0, r.skipped.length - p.skipped.length);
        resetFlow();
        view.step = 5;
        await show();
        if (later) status.textContent = t('media.skippedLater');
      } catch (err) {
        fail(err);
        confirmButton.disabled = false;
      }
    }}, t('media.confirm', {n: p.files}));
    fill(panel,
      heading('media.planTitle', 'media.summaryLead'),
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
      stepNav(() => goStep(3), confirmButton));
  }

  function showDone() {
    fill(panel,
      heading('wizard.queuedTitle'),
      h('p', {}, t('wizard.queuedText', {n: view.queued})),
      stepNav(null,
        h('button', {type: 'button', onclick: () => { resetFlow(); goStep(0); }}, t('wizard.again')),
        h('a', {class: 'button primary', href: '#/queue'}, t('wizard.toQueue'))));
  }

  fill(container, h('h1', {}, t('media.title')), bar, status, panel);

  (async () => {
    roots = await api('GET', '/api/media/roots');
    if (!roots.length) {
      fill(panel, h('h2', {id: 'm-step'}, t('media.noRootsTitle')), h('p', {}, t('media.noRoots')),
        h('pre', {class: 'changelog'}, '# docker-compose.yml\nvolumes:\n  - /srv/multimedia:/media\n\n# Unraid: pole „Folder z filmami” = /mnt/user/multimedia'));
      return;
    }
    if (!roots.some(r => r.id === view.rootId)) {
      view.rootId = roots[0].id;
      view.path = '';
      resetFlow();
    }
    const [prov, pr, gl, em] = await Promise.all([api('GET', '/api/providers'), api('GET', '/api/profiles'), api('GET', '/api/glossaries'), api('GET', '/api/emby')]);
    connections = prov.connections.filter(c => c.active);
    profiles = pr.profiles;
    glossaries = gl;
    emby = em;
    if (!profiles.some(p => p.id === view.profileId)) view.profileId = '';
    if (!glossaries.some(g => g.id === view.glossaryId)) view.glossaryId = '';
    if (!connections.some(c => c.id === view.connectionId)) view.connectionId = connections[0]?.id || null;
    if (view.step === 5) resetFlow();
    if (view.step === 1 && view.scanned) view.scanned = false;
    await show();
  })().catch(fail);

  return () => {
    stopped = true;
    stopScanWatch?.();
  };
}
