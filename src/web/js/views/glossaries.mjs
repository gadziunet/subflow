import {api} from '../api.mjs';
import {h, fill, field, select} from '../dom.mjs';
import {t, errorText} from '../i18n.mjs';
import {decode} from '../files.mjs';

const GENDERS = ['', 'm', 'f', 'n', 'x'];

export function render(container, ctx) {
  const status = h('p', {class: 'status', role: 'status', 'aria-live': 'polite'});
  const listBox = h('section', {class: 'panel', 'aria-labelledby': 'gl-list'});
  const detail = h('section', {class: 'panel', 'aria-labelledby': 'gl-detail'});
  let selected = ctx.rest[0] || null;

  const run = fn => async () => {
    status.textContent = '';
    try {
      await fn();
    } catch (e) {
      status.textContent = errorText(e.message);
    }
  };

  async function loadList() {
    const list = await api('GET', '/api/glossaries');
    const name = h('input', {id: 'gl-new', maxlength: 80, placeholder: t('glossary.newPlaceholder')});
    fill(listBox,
      h('h2', {id: 'gl-list'}, t('glossary.list')),
      h('p', {class: 'muted'}, t('glossary.intro')),
      list.length ? h('ul', {class: 'file-list'}, list.map(g => h('li', {class: 'file' + (g.id === selected ? ' selected' : '')},
        h('div', {class: 'file-info'}, h('a', {href: '#/glossaries/' + g.id}, g.name), h('small', {class: 'muted'}, t('glossary.count', {n: g.entries})))))) : h('p', {class: 'muted'}, t('glossary.none')),
      h('div', {class: 'actions'}, name, h('button', {class: 'primary', id: 'gl-create', onclick: run(async () => {
        const g = await api('POST', '/api/glossaries', {name: name.value});
        location.hash = '#/glossaries/' + g.id;
      })}, t('glossary.create'))));
  }

  function entryRow(g, e) {
    const kind = select([['character', t('glossary.kind.character')], ['term', t('glossary.kind.term')]], e?.kind || 'character', {'aria-label': t('glossary.kindLabel')});
    const term = h('input', {value: e?.term || '', maxlength: 100, 'aria-label': t('glossary.term'), placeholder: t('glossary.term')});
    const translation = h('input', {value: e?.translation || '', maxlength: 100, 'aria-label': t('glossary.translation'), placeholder: t('glossary.translation')});
    const gender = select(GENDERS.map(x => [x, t('glossary.gender.' + (x || 'none'))]), e?.gender || '', {'aria-label': t('glossary.genderLabel')});
    const notes = h('input', {value: e?.notes || '', maxlength: 300, 'aria-label': t('glossary.notes'), placeholder: t('glossary.notes')});
    const body = () => ({kind: kind.value, term: term.value, translation: translation.value, gender: kind.value === 'character' ? gender.value : '', notes: notes.value});
    const sync = () => { gender.disabled = kind.value !== 'character'; };
    kind.addEventListener('change', sync);
    sync();
    return h('tr', {},
      h('td', {}, kind), h('td', {}, term), h('td', {}, translation), h('td', {}, gender), h('td', {}, notes),
      h('td', {class: 'actions'}, e
        ? [h('button', {onclick: run(async () => { await api('PATCH', `/api/glossaries/${g.id}/entries/${e.id}`, body()); await loadDetail(); status.textContent = t('common.saved'); })}, t('common.save')),
          h('button', {class: 'danger', onclick: run(async () => { await api('DELETE', `/api/glossaries/${g.id}/entries/${e.id}`); await loadDetail(); })}, t('common.delete'))]
        : h('button', {class: 'primary', id: 'gl-add', onclick: run(async () => { await api('POST', `/api/glossaries/${g.id}/entries`, body()); await loadDetail(); await loadList(); })}, t('glossary.add'))));
  }

  async function loadDetail() {
    if (!selected) {
      fill(detail, h('p', {class: 'muted'}, t('glossary.pick')));
      return;
    }
    const g = await api('GET', '/api/glossaries/' + selected);
    const name = h('input', {id: 'gl-name', value: g.name, maxlength: 80});
    const notes = h('textarea', {id: 'gl-notes', rows: 2, maxlength: 1000});
    notes.value = g.notes;
    fill(detail,
      h('h2', {id: 'gl-detail'}, g.name),
      h('div', {class: 'grid'}, field(t('glossary.name'), name), field(t('glossary.seriesNotes'), notes, t('glossary.seriesNotesHint'))),
      h('div', {class: 'actions'},
        h('button', {onclick: run(async () => { await api('PATCH', '/api/glossaries/' + g.id, {name: name.value, notes: notes.value}); await loadList(); await loadDetail(); status.textContent = t('common.saved'); })}, t('common.save')),
        h('button', {class: 'danger', onclick: run(async () => {
          if (!confirm(t('glossary.confirmDelete', {name: g.name}))) return;
          await api('DELETE', '/api/glossaries/' + g.id);
          location.hash = '#/glossaries';
        })}, t('glossary.delete'))),
      h('h3', {}, t('glossary.entries')),
      h('div', {class: 'table-wrap'}, h('table', {class: 'glossary-table'},
        h('thead', {}, h('tr', {}, ['glossary.kindLabel', 'glossary.term', 'glossary.translation', 'glossary.genderLabel', 'glossary.notes', 'glossary.actions'].map(k => h('th', {scope: 'col'}, t(k))))),
        h('tbody', {}, g.entries.map(e => entryRow(g, e)), entryRow(g, null)))),
      h('p', {class: 'muted'}, t('glossary.usage')),
      csvBox(g));
  }

  function csvBox(g) {
    const file = h('input', {type: 'file', id: 'gl-csv', accept: '.csv,text/csv'});
    const replace = h('input', {type: 'checkbox', id: 'gl-csv-replace'});
    const result = h('p', {class: 'status', role: 'status', 'aria-live': 'polite'});
    return h('details', {class: 'advanced'},
      h('summary', {}, t('glossary.csv')),
      h('p', {class: 'muted'}, t('glossary.csvHint')),
      h('pre', {class: 'changelog'}, 'kind,term,translation,gender,notes\ncharacter,Kai,Kai,m,\nterm,Sunset Bay,Zatoka Zachodu,,'),
      h('div', {class: 'actions'},
        h('a', {class: 'button', href: `/api/glossaries/${g.id}/csv`, download: ''}, t('glossary.csvExport'))),
      h('div', {class: 'grid'}, field(t('glossary.csvFile'), file)),
      h('label', {class: 'check'}, replace, t('glossary.csvReplace')),
      h('div', {class: 'actions'}, h('button', {class: 'primary', id: 'gl-csv-import', onclick: async () => {
        result.textContent = '';
        result.classList.remove('error');
        const f = file.files[0];
        if (!f) return;
        try {
          if (replace.checked && !confirm(t('glossary.csvReplaceConfirm', {name: g.name}))) return;
          const text = decode(new Uint8Array(await f.arrayBuffer()), 'windows-1250');
          const r = await api('POST', `/api/glossaries/${g.id}/csv`, {text, replace: replace.checked});
          await loadList();
          await loadDetail();
          status.textContent = t('glossary.csvDone', {added: r.added, updated: r.updated});
        } catch (e) {
          result.classList.add('error');
          result.textContent = errorText(e.message);
        }
      }}, t('glossary.csvImport'))),
      result);
  }

  fill(container, h('h1', {}, t('glossary.title')), status, h('div', {class: 'two-col'}, listBox, detail));
  Promise.all([loadList(), loadDetail()]).catch(e => { status.textContent = errorText(e.message); });
}
