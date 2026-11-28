import {api, state, loadSession, setUnauthorizedHandler} from './api.mjs';
import {h, clear, fill} from './dom.mjs';
import {t, setLanguage, errorText} from './i18n.mjs';
import * as translateView from './views/translate.mjs';
import * as historyView from './views/history.mjs';
import * as settingsView from './views/settings.mjs';
import * as usageView from './views/usage.mjs';
import * as mediaView from './views/media.mjs';
import * as editorView from './views/editor.mjs';
import * as glossariesView from './views/glossaries.mjs';
import * as overviewView from './views/overview.mjs';
import * as queueView from './views/queue.mjs';
import {disconnect} from './live.mjs';

const views = {overview: overviewView, translate: translateView, queue: queueView, media: mediaView, history: historyView, editor: editorView, glossaries: glossariesView, usage: usageView, settings: settingsView};
const root = document.getElementById('app');
let cleanup = null;

const darkQuery = window.matchMedia('(prefers-color-scheme: dark)');

export function applyPreferences() {
  const s = state.settings || {language: 'pl', theme: 'system'};
  setLanguage(s.language);
  const dark = s.theme === 'dark' || (s.theme === 'system' && darkQuery.matches);
  document.documentElement.classList.toggle('dark', dark);
}
darkQuery.addEventListener('change', applyPreferences);

function route() {
  const [name = 'overview', ...rest] = location.hash.replace(/^#\/?/, '').split('/');
  return {name: views[name] ? name : 'overview', rest};
}

function navLink(name, label, current) {
  return h('a', {href: '#/' + name, class: name === current ? 'active' : null, 'aria-current': name === current ? 'page' : null}, label);
}

function renderLogin() {
  if (cleanup) cleanup();
  cleanup = null;
  const status = h('p', {class: 'status', role: 'status'});
  const user = h('input', {id: 'username', autocomplete: 'username', required: true});
  const pass = h('input', {id: 'password', type: 'password', autocomplete: 'current-password', required: true});
  const form = h('form', {class: 'panel login', onsubmit: async e => {
    e.preventDefault();
    status.textContent = '';
    try {
      await api('POST', '/api/auth/login', {name: user.value, password: pass.value});
      await loadSession();
      applyPreferences();
      render();
    } catch (err) {
      status.textContent = errorText(err.message);
    }
  }},
  h('h1', {}, 'SubFlow'),
  h('label', {class: 'field'}, h('span', {class: 'field-label'}, t('login.user')), user),
  h('label', {class: 'field'}, h('span', {class: 'field-label'}, t('login.password')), pass),
  h('button', {class: 'primary', type: 'submit', id: 'login'}, t('login.submit')),
  status);
  fill(root, h('main', {class: 'center'}, form), footer());
  user.focus();
}

function footer() {
  return h('footer', {}, `SubFlow ${state.version} · `, h('a', {href: '#/settings/about'}, t('nav.changelog')));
}

function render() {
  if (!state.user) return renderLogin();
  if (cleanup) cleanup();
  const {name, rest} = route();
  const header = h('header', {},
    h('div', {class: 'brand'}, h('span', {class: 'logo', 'aria-hidden': 'true'}, 'S'), 'SubFlow'),
    h('nav', {'aria-label': t('nav.label')},
      navLink('overview', t('nav.overview'), name),
      navLink('translate', t('nav.translate'), name),
      navLink('media', t('nav.media'), name),
      navLink('queue', t('nav.queue'), name),
      navLink('history', t('nav.history'), name === 'editor' ? 'history' : name),
      navLink('glossaries', t('nav.glossaries'), name),
      navLink('usage', t('nav.usage'), name),
      navLink('settings', t('nav.settings'), name)),
    h('button', {class: 'link', id: 'logout', onclick: async () => {
      disconnect();
      await api('POST', '/api/auth/logout', {}).catch(() => {});
      state.user = null;
      state.csrf = null;
      render();
    }}, t('nav.logout')));
  const main = h('main', {id: 'view'});
  fill(root, header, main, footer());
  document.title = `${t('nav.' + name)} · SubFlow`;
  cleanup = views[name].render(main, {rest, refreshShell: () => { applyPreferences(); render(); }}) || null;
}

setUnauthorizedHandler(() => {
  disconnect();
  if (!state.user) return;
  state.user = null;
  state.csrf = null;
  render();
});

window.addEventListener('hashchange', render);

loadSession()
  .then(() => {
    applyPreferences();
    render();
  })
  .catch(err => {
    root.textContent = err.message;
  });
