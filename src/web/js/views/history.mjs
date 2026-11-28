import {api} from '../api.mjs';
import {h, clear, fill, formatDate} from '../dom.mjs';
import {t, errorText, language, languageName} from '../i18n.mjs';
import {download, zip} from '../files.mjs';

const ACTIVE = ['queued', 'running'];

export function render(container) {
  const status = h('p', {class: 'status', role: 'status', 'aria-live': 'polite'});
  const list = h('div', {class: 'jobs'});
  const editor = h('section', {class: 'panel editor', hidden: true, 'aria-labelledby': 'editor-title'});
  let timer = null;
  let stopped = false;

  const run = fn => async () => {
    status.textContent = '';
    try {
      await fn();
    } catch (e) {
      status.textContent = errorText(e.message);
    }
  };

  function stateBadge(file, job) {
    const pct = Math.round(file.progress * 100);
    const paused = job.paused && file.state === 'queued';
    const label = paused ? t('state.paused') : t('state.' + file.state) + (file.state === 'running' ? ` ${pct}%` : '');
    const units = file.unitsTotal && file.state !== 'completed' ? h('small', {class: 'block muted'}, t('history.units', {done: file.unitsDone, total: file.unitsTotal})) : null;
    return h('div', {class: 'state'}, h('span', {class: 'badge state-' + (paused ? 'paused' : file.state)}, label), units);
  }

  function openEditor(job, file, data) {
    const original = h('textarea', {readOnly: true, id: 'original', 'aria-label': t('editor.original')});
    original.value = data.original;
    const translated = h('textarea', {id: 'translated', 'aria-label': t('editor.translated')});
    translated.value = data.text;
    const note = h('p', {class: 'status', role: 'status'});
    fill(editor,
      h('h2', {id: 'editor-title'}, t('editor.title', {name: data.name})),
      h('div', {class: 'grid'},
        h('label', {class: 'field'}, h('span', {class: 'field-label'}, t('editor.original')), original),
        h('label', {class: 'field'}, h('span', {class: 'field-label'}, t('editor.translated')), translated)),
      h('div', {class: 'actions'},
        h('button', {class: 'primary', id: 'save', onclick: async () => {
          note.textContent = '';
          try {
            await api('PUT', `/api/jobs/${job.id}/files/${file.id}`, {text: translated.value});
            note.textContent = t('editor.saved');
          } catch (e) {
            note.textContent = errorText(e.message);
          }
        }}, t('editor.save')),
        h('button', {onclick: () => download(data.name, translated.value)}, t('common.download')),
        h('button', {onclick: () => { editor.hidden = true; }}, t('common.close'))),
      note);
    editor.hidden = false;
    editor.scrollIntoView({behavior: 'smooth'});
    translated.focus();
  }

  function jobCard(job) {
    const base = '/api/jobs/' + job.id;
    const s = job.settings;
    const done = job.files.filter(f => f.state === 'completed');
    const active = job.files.some(f => ACTIVE.includes(f.state));
    const failed = job.files.some(f => ['failed', 'cancelled'].includes(f.state));
    const engine = (s.profileName ? s.profileName + ': ' : '') + (s.providerName ? `${s.providerName}${s.model ? ' · ' + s.model : ''}` : s.provider) + (s.glossary ? ` · ${t('history.glossary', {name: s.glossary.name})}` : '');
    return h('article', {class: 'panel job'},
      h('header', {class: 'job-head'},
        h('div', {},
          h('h2', {}, formatDate(job.created, language())),
          h('small', {class: 'muted'}, `${engine} · ${languageName(s.source)} → ${languageName(s.target)} · ${t('history.files', {done: done.length, total: job.files.length})}`),
          job.cost?.input || job.cost?.cost ? h('small', {class: 'block muted'}, [
            job.cost.input ? t('history.tokens', {input: job.cost.input, output: job.cost.output ?? 0}) : null,
            job.cost.cost !== null ? t('history.cost', {cost: Number(job.cost.cost).toFixed(4), currency: job.cost.currency || ''}) : null,
          ].filter(Boolean).join(' · ')) : null),
        h('div', {class: 'actions'},
          active && !job.paused ? h('button', {onclick: run(async () => { await api('POST', base + '/pause', {}); await refresh(); })}, t('history.pause')) : null,
          active && job.paused ? h('button', {class: 'primary', onclick: run(async () => { await api('POST', base + '/resume', {}); await refresh(); })}, t('history.resume')) : null,
          active ? h('button', {onclick: run(async () => { await api('POST', base + '/cancel', {}); await refresh(); })}, t('history.cancel')) : null,
          failed ? h('button', {onclick: run(async () => { await api('POST', base + '/retry', {}); await refresh(); })}, t('history.retry')) : null,
          done.length ? h('button', {onclick: run(async () => {
            const entries = [];
            for (const f of done) entries.push(await api('GET', `${base}/files/${f.id}`));
            download('SubFlow.zip', zip(entries));
          })}, t('history.zip')) : null,
          h('button', {class: 'danger', disabled: job.files.some(f => f.state === 'running'), onclick: run(async () => {
            if (!confirm(t('history.confirmDelete'))) return;
            await api('DELETE', base);
            await refresh();
          })}, t('common.delete')))),
      h('ul', {class: 'file-list'}, job.files.map(f => h('li', {class: 'file'},
        h('div', {class: 'file-info'}, h('strong', {}, f.output), h('small', {class: 'muted'}, f.name), f.error ? h('small', {class: 'error'}, errorText(f.error)) : null,
          f.targetRel && f.state === 'completed' ? h('small', {class: f.writeState === 'written' ? 'ok' : f.writeState ? 'warn' : 'muted'},
            f.writeState ? t('history.write.' + f.writeState, {path: f.targetRel}) + (f.writeError && f.writeState === 'error' ? ` (${f.writeError})` : '') : t('history.write.pending', {path: f.targetRel})) : null),
        stateBadge(f, job),
        f.state === 'completed' ? h('div', {class: 'actions'},
          h('button', {onclick: run(async () => {
            const x = await api('GET', `${base}/files/${f.id}`);
            download(x.name, x.text);
          })}, t('common.download')),
          h('a', {class: 'button', href: `#/editor/${job.id}/${f.id}`}, t('history.edit'))) : null))));
  }

  async function refresh() {
    const jobs = await api('GET', '/api/jobs');
    if (stopped) return;
    clear(list);
    if (!jobs.length) list.append(h('p', {class: 'muted'}, t('history.empty'), ' ', h('a', {href: '#/translate'}, t('history.start'))));
    for (const job of jobs) list.append(jobCard(job));
    clearTimeout(timer);
    const active = jobs.some(j => j.files.some(f => ACTIVE.includes(f.state)));
    timer = setTimeout(() => refresh().catch(() => {}), active ? 2000 : 15000);
  }

  fill(container, h('h1', {}, t('history.title')), status, list, editor);
  refresh().catch(e => { status.textContent = errorText(e.message); });

  return () => {
    stopped = true;
    clearTimeout(timer);
  };
}
