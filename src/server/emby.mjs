import {request as netRequest, checkUrl} from './net.mjs';
import {posix} from 'node:path';
import {fail} from './http.mjs';

const KEY = 'emby_config';

const guardedFetch = (url, {method, headers, body}) => netRequest(url, {method, headers, body, timeout: 15000, maxBytes: 2 * 1024 * 1024});

export function createEmby({settings, sealer, roots = () => [], log = console.log, fetchImpl = guardedFetch}) {
  let last = null;

  function raw() {
    return settings.read(KEY) || {enabled: false, url: '', key: null, mode: 'path', refreshAfterSave: false, pathMap: {}};
  }

  function view() {
    const c = raw();
    let keyHint = '';
    if (c.key) {
      const k = sealer.unseal(c.key);
      keyHint = k.length > 8 ? '••••' + k.slice(-4) : '••••';
    }
    return {enabled: !!c.enabled, url: c.url || '', hasKey: !!c.key, keyHint, mode: c.mode || 'path', refreshAfterSave: !!c.refreshAfterSave,
      pathMap: c.pathMap || {}, roots: roots().map(r => ({id: r.id, name: r.name})), last};
  }

  function update(input) {
    const c = raw();
    const b = input || {};
    const next = {...c};
    if (b.url !== undefined) {
      const url = String(b.url).trim().replace(/\/+$/, '');
      if (url) {
        let u;
        try {
          u = new URL(url);
        } catch {
          throw fail(400, 'Invalid Emby URL');
        }
        if (!['http:', 'https:'].includes(u.protocol) || u.username || u.password) throw fail(400, 'Invalid Emby URL');
        try {
          checkUrl(url);
        } catch (e) {
          throw fail(400, e.message);
        }
      }
      next.url = url;
    }
    if (typeof b.key === 'string' && b.key.trim()) {
      if (b.key.length > 200) throw fail(400, 'Invalid Emby key');
      next.key = sealer.seal(b.key.trim());
    }
    if (b.clearKey === true) next.key = null;
    if (b.mode !== undefined) {
      if (!['path', 'full'].includes(b.mode)) throw fail(400, 'Invalid Emby mode');
      next.mode = b.mode;
    }
    if (b.refreshAfterSave !== undefined) next.refreshAfterSave = b.refreshAfterSave === true;
    if (b.pathMap !== undefined) {
      if (!b.pathMap || typeof b.pathMap !== 'object') throw fail(400, 'Invalid path mapping');
      const known = new Set(roots().map(r => r.id));
      const map = {};
      for (const [id, path] of Object.entries(b.pathMap)) {
        if (!known.has(id)) continue;
        const p = String(path || '').trim();
        if (!p) continue;
        if (p.length > 500 || p.includes('\0') || !(p.startsWith('/') || /^[A-Za-z]:[\\/]/.test(p) || p.startsWith('\\\\'))) throw fail(400, 'Invalid path mapping');
        map[id] = p.replace(/[\\/]+$/, '');
      }
      next.pathMap = map;
    }
    if (b.enabled !== undefined) next.enabled = b.enabled === true;
    if (next.enabled && (!next.url || !next.key)) throw fail(400, 'Emby needs a URL and an API key');
    settings.write(KEY, next);
    return view();
  }

  async function request(path, {method = 'GET', body} = {}) {
    const c = raw();
    if (!c.url || !c.key) throw fail(400, 'Emby needs a URL and an API key');
    let res;
    try {
      res = await fetchImpl(c.url + path, {
        method,
        headers: {'X-Emby-Token': sealer.unseal(c.key), ...(body ? {'Content-Type': 'application/json'} : {})},
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(15000),
        redirect: 'error',
      });
    } catch (e) {
      if (e.code === 'blocked' || e.code === 'url' || e.code === 'redirect') return {ok: false, code: 'request', message: e.message};
      return {ok: false, code: e.name === 'TimeoutError' ? 'timeout' : 'network', message: 'Emby unreachable'};
    }
    const text = await res.text().catch(() => '');
    if (!res.ok) {
      const code = res.status === 401 || res.status === 403 ? 'auth' : res.status === 404 ? 'not_found' : res.status >= 500 ? 'server' : 'request';
      return {ok: false, code, status: res.status, message: `Emby HTTP ${res.status}`};
    }
    let data = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = null;
    }
    return {ok: true, status: res.status, data};
  }

  async function test() {
    const r = await request('/System/Info');
    if (!r.ok) return r;
    return {ok: true, serverName: r.data?.ServerName || '', version: r.data?.Version || ''};
  }

  function embyPath(rootId, rel) {
    const base = raw().pathMap?.[rootId];
    if (!base) return null;
    const sep = base.includes('\\') && !base.includes('/') ? '\\' : '/';
    return base + sep + (sep === '/' ? posix.normalize(rel) : rel.split('/').join('\\'));
  }

  async function refresh(rootId, relPaths = []) {
    const c = raw();
    let r;
    let mode = c.mode;
    const paths = relPaths.map(p => embyPath(rootId, p)).filter(Boolean);
    if (mode === 'path' && paths.length) {
      r = await request('/Library/Media/Updated', {method: 'POST', body: {Updates: paths.map(Path => ({Path, UpdateType: 'Created'}))}});
    } else {
      mode = 'full';
      r = await request('/Library/Refresh', {method: 'POST'});
    }
    last = {time: Date.now(), ok: r.ok, mode, paths: paths.length, message: r.ok ? '' : r.message};
    if (!r.ok) log(`Emby refresh failed: ${r.message}`);
    return {...last, code: r.code};
  }

  async function afterWrite(rootId, relPath) {
    const c = raw();
    if (!c.enabled || !c.refreshAfterSave) return null;
    return refresh(rootId, [relPath]);
  }

  return {view, update, test, refresh, afterWrite, embyPath};
}
