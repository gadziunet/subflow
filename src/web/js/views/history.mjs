import {api} from '../api.mjs';
import {h, clear, fill, formatDate} from '../dom.mjs';
import {t, errorText, language, languageName} from '../i18n.mjs';
import {download, zip} from '../files.mjs';
import {watch} from '../live.mjs';

const ACTIVE = ['queued', 'running'];

export function renderJobs(container, mode) {
  const status = h('p', {class: 'status', role: 'status', 'aria-live': 'polite'});
  const list = h('div', {class: 'jobs'});
  let stopped = false;
  let anyActive = false;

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
            job.cost.cost !== null ? t('history.cost', {cost: Number(job.cost.cost).toFixed(4), currency: job.cost.currency || ''}) + (job.cost.estimated ? ' ' + t('history.costEstimated') : '') : null,
          ].filter(Boolean).join(' · ')) : null,
          s.naming && (s.naming.format !== 'keep' || s.naming.bilingual) ? h('small', {class: 'block muted'}, [
            s.naming.format !== 'keep' ? t('history.format', {format: s.naming.format.toUpperCase()}) : null, s.naming.bilingual ? t('naming.bilingual') : null,
          ].filter(Boolean).join(' · ')) : null,
          job.paused && job.pauseReason ? h('p', {class: 'warn', role: 'note'}, t('budget.paused.' + job.pauseReason), ' ', h('a', {href: '#/settings/budget'}, t('budget.open'))) : null),
        h('div', {class: 'actions'},
          active && !job.paused ? h('button', {onclick: run(async () => { await api('POST', base + '/pause', {}); await reload(); })}, t('history.pause')) : null,
          active && job.paused ? h('button', {class: 'primary', onclick: run(async () => { await api('POST', base + '/resume', {}); await reload(); })}, t('history.resume')) : null,
          active ? h('button', {onclick: run(async () => { await api('POST', base + '/cancel', {}); await reload(); })}, t('history.cancel')) : null,
          failed ? h('button', {onclick: run(async () => { await api('POST', base + '/retry', {}); await reload(); })}, t('history.retry')) : null,
          done.length ? h('button', {onclick: run(async () => {
            const entries = [];
            for (const f of done) entries.push(await api('GET', `${base}/files/${f.id}`));
            download('SubFlow.zip', zip(entries));
          })}, t('history.zip')) : null,
          h('button', {class: 'danger', disabled: job.files.some(f => f.state === 'running'), onclick: run(async () => {
            if (!confirm(t('history.confirmDelete'))) return;
            await api('DELETE', base);
            await reload();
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

  const isActive = job => job.files.some(f => ACTIVE.includes(f.state));

  async function refresh() {
    let jobs;
    try {
      jobs = await api('GET', '/api/jobs');
    } catch (e) {
      status.textContent = errorText(e.message);
      return;
    }
    if (stopped) return;
    anyActive = jobs.some(isActive);
    const shown = jobs.filter(j => (mode === 'queue' ? isActive(j) : !isActive(j)));
    const other = jobs.length - shown.length;
    clear(list);
    if (!shown.length) {
      list.append(h('p', {class: 'muted'}, t(mode === 'queue' ? 'queue.empty' : 'history.empty'), ' ',
        h('a', {href: '#/translate'}, t('history.start'))));
    }
    for (const job of shown) list.append(jobCard(job));
    if (other) list.append(h('p', {class: 'muted'}, h('a', {href: mode === 'queue' ? '#/history' : '#/queue'}, t(mode === 'queue' ? 'queue.toHistory' : 'history.toQueue', {n: other}))));
  }

  async function reload() {
    await refresh();
  }

  fill(container, h('h1', {}, t(mode === 'queue' ? 'queue.title' : 'history.title')), status, list);
  const stop = watch('jobs', refresh, {active: () => anyActive});

  return () => {
    stopped = true;
    stop();
  };
}

export function render(container) {
  return renderJobs(container, 'history');
}
