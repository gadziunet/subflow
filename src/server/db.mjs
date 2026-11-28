import {mkdirSync} from 'node:fs';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {migrations} from './migrations.mjs';

function tableExists(db, name) {
  return !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name);
}

export function schemaVersion(db) {
  if (!tableExists(db, 'schema_migrations')) return 0;
  return db.prepare('SELECT coalesce(max(version),0) AS v FROM schema_migrations').get().v;
}

function stamp() {
  return new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
}

export function backupDatabase(db, dataDir, label) {
  const dir = join(dataDir, 'backup');
  mkdirSync(dir, {recursive: true});
  const file = join(dir, `subflow-${label}-${stamp()}.sqlite`);
  db.exec(`VACUUM INTO '${file.replaceAll("'", "''")}'`);
  const copy = new DatabaseSync(file, {readOnly: true});
  try {
    const check = copy.prepare('PRAGMA integrity_check').get();
    if (check.integrity_check !== 'ok') throw Error('Backup integrity check failed: ' + file);
  } finally {
    copy.close();
  }
  return file;
}

export function migrate(db, dataDir, log = console.log) {
  const current = schemaVersion(db);
  const pending = migrations.filter(m => m.version > current);
  if (!pending.length) return {from: current, to: current, backup: null};

  const hasData = tableExists(db, 'users');
  let backup = null;
  if (hasData) {
    backup = backupDatabase(db, dataDir, current === 0 ? 'v1' : 'schema' + current);
    log(`Database backup before migration: ${backup}`);
  }

  db.exec('PRAGMA foreign_keys=OFF');
  db.exec('BEGIN IMMEDIATE');
  try {
    db.exec('CREATE TABLE IF NOT EXISTS schema_migrations(version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at INTEGER NOT NULL)');
    for (const m of pending) {
      m.up(db);
      db.prepare('INSERT INTO schema_migrations(version,name,applied_at) VALUES(?,?,?)').run(m.version, m.name, Date.now());
      log(`Migration ${m.version} applied: ${m.name}`);
    }
    const broken = db.prepare('PRAGMA foreign_key_check').all();
    if (broken.length) throw Error(`Foreign key check failed (${broken.length} rows)`);
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  } finally {
    db.exec('PRAGMA foreign_keys=ON');
  }
  return {from: current, to: pending.at(-1).version, backup};
}

export function openDatabase(dataDir, log) {
  mkdirSync(dataDir, {recursive: true});
  const db = new DatabaseSync(join(dataDir, 'subflow.sqlite'));
  db.exec('PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000');
  const result = migrate(db, dataDir, log);
  db.exec('PRAGMA foreign_keys=ON');
  return {db, migration: result};
}

export function transaction(db, fn) {
  db.exec('BEGIN');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}
