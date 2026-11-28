import {api} from '../api.mjs';
import {h, fill, formatDate, formatNumber} from '../dom.mjs';
import {t, errorText, language} from '../i18n.mjs';
import {watch, isLive} from '../live.mjs';

const fmt = n => formatNumber(n ?? 0, language());

function stat(label, value, hint, href) {
  const body = [h('span', {class: 'stat-value'}, value), h('span', {class: 'stat-label'}, label), hint ? h('small', {class: 'muted'}, hint) : null];
  return href ? h('a', {class: 'stat', href}, body) : h('div', {class: 'stat'}, body);
}

function budgetLine(b, period) {
  const x = b[period];
  if (!x.limit) return t('overview.noBudget.' + period);
  return t('overview.budget', {spent: x.spent.toFixed(4), limit: x.limit, cur: b.currency, pct: Math.min(100, Math.round((x.spent / x.limit) * 100))});
}

export function render(container) {
  const status = h('p', {class: 'status', role: 'status', 'aria-live': 'polite'});
  const body = h('div');
  let stopped = false;
  let active = false;

  async function refresh() {
    let o;
    try {
      o = await api('GET', '/api/overview');
    } catch (e) {
      status.textContent = errorText(e.message);
      return;
    }
    if (stopped) return;
    status.textContent = '';
    active = o.files.queued + o.files.running > 0;
    const u = o.usage;
    const media = o.media.filter(r => r.summary?.scanned);
    fill(body,
      h('section', {class: 'stats', 'aria-label': t('overview.queue')},
        stat(t('overview.running'), fmt(o.files.running), t('overview.queued', {n: fmt(o.files.queued)}), '#/queue'),
        stat(t('overview.paused'), fmt(o.jobs.paused), null, '#/queue'),
        stat(t('overview.completed'), fmt(o.files.completed), t('overview.failed', {n: fmt(o.files.failed)}), '#/history'),
        stat(t('overview.chars'), fmt(u.limits.today), t('overview.charsLimit', {limit: fmt(u.limits.limit)}), '#/usage'),
        stat(t('overview.cost'), u.currency ? `${u.cost.toFixed(4)} ${u.currency}` : '—', u.unpriced ? t('overview.unpriced', {n: u.unpriced}) : t('overview.calls', {n: fmt(u.calls)}), '#/usage')),
      h('section', {class: 'panel'},
        h('h2', {}, t('overview.budgetTitle')),
        h('ul', {}, h('li', {}, budgetLine(o.budget, 'day')), h('li', {}, budgetLine(o.budget, 'month')),
          h('li', {}, o.budget.job.limit ? t('overview.jobBudget', {limit: o.budget.job.limit, cur: o.budget.currency}) : t('overview.noBudget.job')),
          o.budget.strict ? h('li', {}, t('overview.strict')) : null),
        h('p', {class: 'muted'}, t('overview.budgetNote'), ' ', h('a', {href: '#/settings/budget'}, t('budget.open')))),
      h('section', {class: 'panel'},
        h('h2', {}, t('overview.recent')),
        o.recent.length ? h('div', {class: 'table-wrap'}, h('table', {},
          h('thead', {}, h('tr', {}, ['overview.col.date', 'overview.col.engine', 'overview.col.files', 'overview.col.state'].map(k => h('th', {scope: 'col'}, t(k))))),
          h('tbody', {}, o.recent.map(j => h('tr', {},
            h('td', {}, formatDate(j.created, language())),
            h('td', {}, j.profile || j.provider || '—'),
            h('td', {}, `${j.completed}/${j.files}`),
            h('td', {}, j.paused ? (j.pauseReason ? t('budget.paused.' + j.pauseReason) : t('state.paused')) : j.failed ? t('overview.withErrors', {n: j.failed}) : j.completed === j.files ? t('state.completed') : t('state.running'))))))) :
          h('p', {class: 'muted'}, t('history.empty'), ' ', h('a', {href: '#/translate'}, t('history.start')))),
      h('section', {class: 'panel'},
        h('h2', {}, t('overview.media')),
        !o.media.length ? h('p', {class: 'muted'}, t('overview.noMedia')) : h('ul', {}, o.media.map(r => h('li', {},
          h('a', {href: '#/media'}, r.name), ': ',
          r.summary?.scanned ? t('overview.mediaLine', {with: r.summary.withTarget, total: r.summary.scanned, missing: r.summary.missing, uncertain: r.summary.uncertain, date: formatDate(r.summary.lastScan, language())}) : t('media.notScanned')))),
        media.length ? h('p', {class: 'muted'}, t('overview.mediaNote')) : null),
      h('section', {class: 'panel'},
        h('h2', {}, t('overview.diagnostics')),
        h('dl', {class: 'facts'},
          h('dt', {}, t('overview.version')), h('dd', {}, o.diagnostics.version),
          h('dt', {}, 'Node.js'), h('dd', {}, o.diagnostics.node),
          h('dt', {}, t('overview.schema')), h('dd', {}, String(o.diagnostics.schema)),
          h('dt', {}, 'FFmpeg / FFprobe'), h('dd', {class: o.diagnostics.ffmpeg ? 'ok' : 'warn'}, o.diagnostics.ffmpeg ? t('overview.available') : t('overview.missing')),
          h('dt', {}, t('overview.roots')), h('dd', {}, String(o.diagnostics.mediaRoots ?? 0)),
          h('dt', {}, t('overview.privateHosts')), h('dd', {}, String(o.diagnostics.privateHosts ?? 0)),
          h('dt', {}, t('overview.live')), h('dd', {}, o.diagnostics.sse || isLive() ? t('overview.liveOn') : t('overview.liveOff')))));
  }

  fill(container, h('h1', {}, t('nav.overview')), status, body);
  const stop = watch('jobs', refresh, {active: () => active});
  return () => {
    stopped = true;
    stop();
  };
}
