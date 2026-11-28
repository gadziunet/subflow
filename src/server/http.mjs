import {readFile} from 'node:fs/promises';
import {resolve, extname, sep} from 'node:path';
import {fileURLToPath} from 'node:url';

export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export const fail = (status, message) => new HttpError(status, message);

export function sendJson(res, status, data) {
  res.writeHead(status, {'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store'});
  res.end(JSON.stringify(data));
}

export async function readJson(req, limit = 32 * 1024 * 1024) {
  if (!/^application\/json(?:;|$)/i.test(req.headers['content-type'] || '')) throw fail(415, 'JSON required');
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw fail(413, 'Request too large');
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString() || '{}');
  } catch {
    throw fail(400, 'Invalid JSON');
  }
}

export function securityHeaders(res) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Content-Security-Policy',
    "default-src 'self'; style-src 'self'; script-src 'self'; connect-src 'self'; img-src 'self' data:; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
}

const webRoot = resolve(fileURLToPath(new URL('../web', import.meta.url)));
const types = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
};

export async function serveStatic(res, urlPath) {
  const relative = urlPath === '/' ? 'index.html' : decodeURIComponent(urlPath).replace(/^\/+/, '');
  const file = resolve(webRoot, relative);
  const type = types[extname(file)];
  if (!type || !(file === webRoot || file.startsWith(webRoot + sep))) return false;
  let content;
  try {
    content = await readFile(file);
  } catch {
    return false;
  }
  res.writeHead(200, {'Content-Type': type + '; charset=utf-8', 'Cache-Control': 'no-cache'});
  res.end(content);
  return true;
}

export class Router {
  constructor() {
    this.routes = [];
  }
  add(method, pattern, handler, options = {}) {
    const keys = [];
    const regex = new RegExp('^' + pattern.replace(/:(\w+)/g, (_, key) => {
      keys.push(key);
      return '([a-f0-9]+)';
    }) + '$');
    this.routes.push({method, regex, keys, handler, options});
  }
  match(method, path) {
    for (const route of this.routes) {
      if (route.method !== method) continue;
      const m = path.match(route.regex);
      if (m) return {route, params: Object.fromEntries(route.keys.map((k, i) => [k, m[i + 1]]))};
    }
    return null;
  }
}
