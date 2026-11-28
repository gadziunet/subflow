import http from 'node:http';
import https from 'node:https';
import {lookup as dnsLookup} from 'node:dns';
import {isIP, BlockList} from 'node:net';

// Outbound requests to providers and Emby. Every resolved address is checked at connection time
// (also after DNS changes), redirects are never followed, the response size is capped.

const blocked = new BlockList();
for (const [net, prefix] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12],
  ['192.0.0.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['224.0.0.0', 4], ['240.0.0.0', 4]]) blocked.addSubnet(net, prefix, 'ipv4');
for (const [net, prefix] of [['::', 128], ['::1', 128], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8], ['64:ff9b::', 96], ['2001:db8::', 32]]) blocked.addSubnet(net, prefix, 'ipv6');

export class NetError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

function allowList(env = process.env) {
  return (env.ALLOW_PRIVATE_HOSTS || '').split(',').map(x => x.trim().toLowerCase()).filter(Boolean);
}

export function isPrivateAddress(address) {
  let a = address;
  const mapped = a.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/i);
  if (mapped) a = mapped[1];
  const family = isIP(a);
  if (!family) return true;
  return blocked.check(a, family === 4 ? 'ipv4' : 'ipv6');
}

function hostAllowed(host, allow) {
  const h = host.toLowerCase().replace(/^\[|\]$/g, '');
  return allow.includes(h);
}

// Validates the URL itself. Returns the parsed URL and whether a private target is permitted.
export function checkUrl(raw, env = process.env) {
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw new NetError('url', 'Invalid URL');
  }
  if (!['http:', 'https:'].includes(url.protocol)) throw new NetError('url', 'Only http and https URLs are allowed');
  if (url.username || url.password) throw new NetError('url', 'Credentials in the URL are not allowed');
  const allow = allowList(env);
  const host = url.hostname.replace(/^\[|\]$/g, '');
  const listed = hostAllowed(host, allow);
  if (!listed && url.protocol !== 'https:') throw new NetError('blocked', 'Plain http is allowed only for hosts listed in ALLOW_PRIVATE_HOSTS');
  if (!listed && (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.internal') || (isIP(host) && isPrivateAddress(host)))) {
    throw new NetError('blocked', 'Private address: add the host to ALLOW_PRIVATE_HOSTS to allow it');
  }
  return {url, listed};
}

export function guardedLookup(listed, lookupFn = dnsLookup) {
  return (hostname, options, callback) => {
    lookupFn(hostname, {...options, all: true}, (err, addresses) => {
      if (err) return callback(err);
      if (!listed && addresses.some(a => isPrivateAddress(a.address))) {
        return callback(new NetError('blocked', 'Host resolves to a private address'));
      }
      if (options.all) return callback(null, addresses);
      callback(null, addresses[0].address, addresses[0].family);
    });
  };
}

export async function request(raw, {method = 'GET', headers = {}, body, timeout = 60000, maxBytes = 5 * 1024 * 1024, env = process.env} = {}) {
  const {url, listed} = checkUrl(raw, env);
  const lib = url.protocol === 'https:' ? https : http;
  const payload = body === undefined ? undefined : Buffer.from(body);
  return new Promise((resolve, reject) => {
    const req = lib.request(url, {
      method,
      headers: {...headers, ...(payload ? {'Content-Length': payload.length} : {})},
      lookup: guardedLookup(listed),
      timeout,
      agent: false,
    }, res => {
      const chunks = [];
      let size = 0;
      let tooLarge = false;
      res.on('data', chunk => {
        size += chunk.length;
        if (size > maxBytes) {
          tooLarge = true;
          res.destroy();
          reject(new NetError('too_large', 'Response too large'));
          return;
        }
        chunks.push(chunk);
      });
      res.on('end', () => {
        if (tooLarge) return;
        const status = res.statusCode;
        if (status >= 300 && status < 400) return reject(new NetError('redirect', `Redirect refused (HTTP ${status})`));
        resolve({
          status,
          ok: status >= 200 && status < 300,
          headers: {get: name => res.headers[name.toLowerCase()] ?? null},
          text: async () => Buffer.concat(chunks).toString('utf8'),
        });
      });
      res.on('error', reject);
    });
    req.on('timeout', () => req.destroy(Object.assign(new NetError('timeout', 'Timeout'), {name: 'TimeoutError'})));
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}
