import {readFileSync} from 'node:fs';

const env = process.env;

function int(name, fallback, min, max) {
  const raw = env[name];
  if (raw === undefined || raw === '') return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < min || value > max) {
    throw Error(`${name} must be an integer between ${min} and ${max}`);
  }
  return value;
}

export function loadConfig() {
  const secret = env.APP_SECRET || '';
  if (secret.length < 32) throw Error('Set APP_SECRET (32+ characters)');
  if (env.APP_MODE === 'public') {
    console.warn('APP_MODE=public is not supported in SubFlow 2.0 and is ignored');
  }
  const pkg = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8'));
  return {
    version: pkg.version,
    secret,
    dataDir: env.DATA_DIR || '/data',
    port: int('PORT', 8080, 1, 65535),
    secureCookie: env.SECURE_COOKIE === 'true',
    trustedProxies: (env.TRUSTED_PROXY || '').split(',').map(x => x.trim()).filter(Boolean),
    adminUser: env.ADMIN_USER || 'admin',
    adminPassword: env.ADMIN_PASSWORD || '',
    maxFiles: int('MAX_FILES', 50, 1, 100),
    maxFileBytes: 500000,
    defaults: {
      dailyChars: int('DAILY_CHARS', 1000000, 1, 1e12),
      retentionHours: int('RETENTION_HOURS', 24, 1, 24 * 365),
    },
  };
}
