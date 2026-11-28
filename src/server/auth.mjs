import {timingSafeEqual} from 'node:crypto';
import {newId, sha256, hashPassword, verifyPassword} from './crypto.mjs';
import {fail} from './http.mjs';

const SESSION_MS = 7 * 24 * 3600 * 1000;
const COOKIE = 'sf';

export function createAuth(db, config) {
  const attempts = new Map();

  function owner() {
    return db.prepare("SELECT id, name, pass FROM users WHERE role='owner' AND disabled=0").get();
  }

  function bootstrapOwner() {
    if (owner()) return false;
    if (config.adminPassword.length < 12) throw Error('First start: set ADMIN_PASSWORD (12+ characters)');
    if (!/^[a-zA-Z0-9_.-]{3,48}$/.test(config.adminUser)) throw Error('ADMIN_USER: 3-48 characters a-z, 0-9, _ . -');
    if (db.prepare('SELECT 1 FROM users WHERE name=?').get(config.adminUser)) throw Error('ADMIN_USER name is used by an archived account');
    db.prepare("INSERT INTO users(id,name,pass,role) VALUES(?,?,?,'owner')").run(newId(), config.adminUser, hashPassword(config.adminPassword));
    return true;
  }

  function clientIp(req) {
    const remote = String(req.socket.remoteAddress || '').replace(/^::ffff:/, '');
    const forwarded = req.headers['x-forwarded-for'];
    if (forwarded && config.trustedProxies.includes(remote)) {
      return String(forwarded).split(',').map(x => x.trim()).filter(Boolean).at(-1) || remote;
    }
    return remote;
  }

  function rateLimit(req) {
    const ip = clientIp(req);
    const now = Date.now();
    const entry = attempts.get(ip) || {count: 0, since: now};
    if (now - entry.since > 60000) {
      entry.count = 0;
      entry.since = now;
    }
    entry.count++;
    attempts.set(ip, entry);
    if (entry.count > 20) throw fail(429, 'Too many requests');
  }

  function cleanup() {
    db.prepare('DELETE FROM sessions WHERE expires<?').run(Date.now());
    for (const [ip, entry] of attempts) if (Date.now() - entry.since > 60000) attempts.delete(ip);
  }

  function token(req) {
    return (req.headers.cookie || '').match(/(?:^|;\s*)sf=([a-f0-9]+)/)?.[1] || null;
  }

  function setCookie(res, value, maxAge) {
    res.setHeader('Set-Cookie', `${COOKIE}=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${config.secureCookie ? '; Secure' : ''}`);
  }

  function session(req) {
    const t = token(req);
    if (!t) return null;
    return db.prepare(`SELECT u.id, u.name, s.csrf, s.token FROM sessions s JOIN users u ON u.id=s.uid
      WHERE s.token=? AND s.expires>? AND u.role='owner' AND u.disabled=0`).get(sha256(t), Date.now()) || null;
  }

  function login(req, res, name, password) {
    rateLimit(req);
    if (typeof name !== 'string' || typeof password !== 'string' || password.length > 256) throw fail(400, 'Invalid credentials');
    const user = owner();
    if (!user || user.name !== name || !verifyPassword(password, user.pass)) throw fail(401, 'Invalid credentials');
    const t = newId() + newId();
    const csrf = newId();
    db.prepare('INSERT INTO sessions(token,uid,expires,csrf) VALUES(?,?,?,?)').run(sha256(t), user.id, Date.now() + SESSION_MS, csrf);
    setCookie(res, t, SESSION_MS / 1000);
    return {name: user.name, csrf};
  }

  function logout(req, res) {
    const t = token(req);
    if (t) db.prepare('DELETE FROM sessions WHERE token=?').run(sha256(t));
    setCookie(res, '', 0);
  }

  function changePassword(req, current, next) {
    rateLimit(req);
    const s = session(req);
    const user = owner();
    if (!s || !user || typeof current !== 'string' || typeof next !== 'string') throw fail(400, 'Invalid request');
    if (!verifyPassword(current, user.pass)) throw fail(403, 'Current password is incorrect');
    if (next.length < 12 || next.length > 256) throw fail(400, 'Password: min. 12 characters');
    db.prepare('UPDATE users SET pass=? WHERE id=?').run(hashPassword(next), user.id);
    db.prepare('DELETE FROM sessions WHERE uid=? AND token<>?').run(user.id, s.token);
  }

  function checkCsrf(req, s) {
    const sent = String(req.headers['x-csrf-token'] || '');
    const ok = sent.length === s.csrf.length && timingSafeEqual(Buffer.from(sent), Buffer.from(s.csrf));
    if (!ok) throw fail(403, 'Invalid CSRF token');
  }

  return {owner, bootstrapOwner, session, login, logout, changePassword, checkCsrf, cleanup, clientIp};
}
