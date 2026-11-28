import {api} from '../api.mjs';
import {h, fill, field, formatDate} from '../dom.mjs';
import {t, errorText, language} from '../i18n.mjs';
import {download} from '../files.mjs';

function escapeRegExp(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function render(container, ctx) {
  const [jobId, fileId] = ctx.rest;
  const base = `/api/jobs/${jobId}/files/${fileId}`;
  const status = h('p', {class: 'status', role: 'status', 'aria-live': 'polite'});
  const body = h('div');
  const versionsBox = h('section', {class: 'panel', 'aria-labelledby': 'ed-versions'});
  let data = null;
  let inputs = new Map();
  let warnings = new Set();
  let onlyMatches = false;

  const find = h('input', {id: 'ed-find', type: 'search', placeholder: t('editor.find'), 'aria-label': t('editor.find'), oninput: () => applyFilter()});
  const replace = h('input', {id: 'ed-replace', placeholder: t('editor.replace'), 'aria-label': t('editor.replace')});
  const caseBox = h('input', {type: 'checkbox', id: 'ed-case', onchange: () => applyFilter()});
  const matchInfo = h('span', {class: 'muted', 'aria-live': 'polite'});

  function pattern() {
    if (!find.value) return null;
    return new RegExp(escapeRegExp(find.value), caseBox.checked ? 'g' : 'gi');
  }

  function applyFilter() {
    const re = pattern();
    let count = 0;
    for (const [id, input] of inputs) {
      const row = input.closest('tr');
      const n = re ? (input.value.match(re) || []).length : 0;
      count += n;
      row.classList.toggle('match', n > 0);
      row.hidden = onlyMatches && re && n === 0;
    }
    matchInfo.textContent = re ? t('editor.matches', {n: count}) : '';
  }

  function replaceAll() {
    const re = pattern();
    if (!re) return;
    let changed = 0;
    for (const input of inputs.values()) {
      const next = input.value.replace(re, () => replace.value);
      if (next !== input.value) {
        input.value = next;
        input.dispatchEvent(new Event('input'));
        changed++;
      }
    }
    status.textContent = t('editor.replaced', {n: changed});
    applyFilter();
  }

  function changes() {
    const out = {};
    for (const u of data.units) {
      const v = inputs.get(u.id).value;
      if (v !== u.translation.replace(/\r\n|\r/g, '\n')) out[u.id] = v;
    }
    return out;
  }

  async function save() {
    status.textContent = '';
    status.classList.remove('error');
    try {
      const r = data.mode === 'units'
        ? await api('PUT', base + '/units', {changes: changes()})
        : await api('PUT', base, {text: body.querySelector('#ed-raw').value});
      warnings = new Set(r.tagWarnings || []);
      await load();
      status.textContent = r.unchanged ? t('editor.unchanged') : t('editor.saved') + (warnings.size ? ' ' + t('editor.tagWarnings', {n: warnings.size}) : '');
    } catch (e) {
      status.classList.add('error');
      status.textContent = errorText(e.message);
    }
  }

  function renderUnits() {
    inputs = new Map();
    const rows = data.units.map((u, i) => {
      const area = h('textarea', {rows: Math.max(2, u.translation.split(/\r\n|\n/).length), 'aria-label': t('editor.translationOf', {n: i + 1})});
      area.value = u.translation.replace(/\r\n|\r/g, '\n');
      const original = area.value;
      area.addEventListener('input', () => area.closest('tr').classList.toggle('changed', area.value !== original));
      inputs.set(u.id, area);
      return h('tr', {class: warnings.has(u.id) || data.tagWarnings?.includes(u.id) ? 'tag-warning' : null},
        h('td', {class: 'muted num'}, String(i + 1)),
        h('td', {class: 'time'}, u.time),
        h('td', {class: 'orig'}, u.original.replace(/\r\n|\r/g, '\n')),
        h('td', {}, area, data.tagWarnings?.includes(u.id) ? h('small', {class: 'block warn'}, t('editor.tagWarning')) : null));
    });
    fill(body,
      h('div', {class: 'panel editor-tools'},
        h('div', {class: 'actions'}, find, replace,
          h('label', {class: 'check'}, caseBox, t('editor.caseSensitive')),
          h('button', {onclick: replaceAll}, t('editor.replaceAll')),
          h('label', {class: 'check'}, h('input', {type: 'checkbox', onchange: e => { onlyMatches = e.target.checked; applyFilter(); }}), t('editor.onlyMatches')),
          matchInfo)),
      h('div', {class: 'table-wrap panel'}, h('table', {class: 'editor-table'},
        h('thead', {}, h('tr', {}, ['#', t('editor.time'), t('editor.original'), t('editor.translated')].map(c => h('th', {scope: 'col'}, c)))),
        h('tbody', {}, rows))));
    applyFilter();
  }

  function renderRaw() {
    const area = h('textarea', {id: 'ed-raw', class: 'raw', 'aria-label': t('editor.translated')});
    area.value = data.text;
    fill(body, h('section', {class: 'panel'}, h('p', {class: 'notice'}, t('editor.rawMode')),
      h('div', {class: 'grid'},
        h('label', {class: 'field'}, h('span', {class: 'field-label'}, t('editor.original')), (() => { const o = h('textarea', {readOnly: true, class: 'raw'}); o.value = data.original; return o; })()),
        h('label', {class: 'field'}, h('span', {class: 'field-label'}, t('editor.translated')), area))));
  }

  async function loadVersions() {
    const list = await api('GET', base + '/versions');
    fill(versionsBox, h('h2', {id: 'ed-versions'}, t('editor.versions')),
      list.length ? h('ul', {class: 'file-list'}, list.map(v => h('li', {class: 'file'},
        h('div', {class: 'file-info'}, h('strong', {}, formatDate(v.created, language())), h('small', {class: 'muted'}, t('editor.note.' + (v.note || 'edit')) + ` · ${Math.ceil(v.size / 1024)} KB`)),
        h('button', {onclick: async () => {
          if (!confirm(t('editor.confirmRestore'))) return;
          try {
            await api('POST', `${base}/versions/${v.id}/restore`, {});
            await load();
            status.textContent = t('editor.restored');
          } catch (e) {
            status.textContent = errorText(e.message);
          }
        }}, t('editor.restore'))))) : h('p', {class: 'muted'}, t('editor.noVersions')));
  }

  async function load() {
    data = await api('GET', base + '/units');
    titleEl.textContent = t('editor.title', {name: data.name});
    if (data.mode === 'units') renderUnits();
    else renderRaw();
    await loadVersions();
  }

  const titleEl = h('h1', {}, t('editor.loading'));
  fill(container,
    h('p', {}, h('a', {href: '#/history'}, '← ' + t('nav.history'))),
    titleEl,
    h('div', {class: 'actions sticky-actions'},
      h('button', {class: 'primary', id: 'save', onclick: save}, t('editor.save')),
      h('button', {onclick: async () => {
        const x = await api('GET', base);
        download(x.name, x.text);
      }}, t('common.download')),
      status),
    body,
    versionsBox);
  load().catch(e => { status.textContent = errorText(e.message); });
}
