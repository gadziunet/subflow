import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, rm, readdir, copyFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {migrate, schemaVersion} from '../src/server/db.mjs';
import {createArchive} from '../src/server/archive.mjs';
import {migrations as ALL} from '../src/server/migrations.mjs';

const LATEST = ALL.at(-1).version;

const V1_SCHEMA = `
  CREATE TABLE users(id TEXT PRIMARY KEY, name TEXT UNIQUE, pass TEXT, role TEXT, disabled INTEGER DEFAULT 0);
  CREATE TABLE sessions(token TEXT PRIMARY KEY, uid TEXT REFERENCES users(id), expires INTEGER);
  CREATE TABLE jobs(id TEXT PRIMARY KEY, uid TEXT REFERENCES users(id), created INTEGER, settings TEXT, secret TEXT, cancelled INTEGER DEFAULT 0);
  CREATE TABLE files(id TEXT PRIMARY KEY, job TEXT REFERENCES jobs(id) ON DELETE CASCADE, name TEXT, original TEXT, result TEXT, output TEXT, state TEXT DEFAULT 'queued', progress REAL DEFAULT 0, error TEXT);
  CREATE TABLE usage(uid TEXT, day TEXT, chars INTEGER, PRIMARY KEY(uid,day));
`;

function v1Database(file, {secondAdmin = false} = {}) {
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode=WAL');
  db.exec(V1_SCHEMA);
  db.exec(`
    INSERT INTO users VALUES('a1','admin','salt:hash','admin',0);
    INSERT INTO users VALUES('b1','bob','salt:hash','user',0);
    INSERT INTO sessions VALUES('t1','a1',9999999999999);
    INSERT INTO jobs VALUES('j1','a1',1000,'{"provider":"Gemini","source":"en","target":"pl","suffix":".PL"}','sealed',0);
    INSERT INTO jobs VALUES('j2','b1',2000,'{"provider":"DeepL","source":"en","target":"pl","suffix":".PL"}','sealed',0);
    INSERT INTO files VALUES('f1','j1','a.srt','orig','res','a.PL.srt','done',1,NULL);
    INSERT INTO files VALUES('f2','j1','b.srt','orig',NULL,'b.PL.srt','error',0,'Provider HTTP 404');
    INSERT INTO files VALUES('f3','j2','c.srt','orig',NULL,'c.PL.srt','running',0.5,NULL);
    INSERT INTO usage VALUES('a1','2026-11-27',1234);
    INSERT INTO usage VALUES('b1','2026-11-27',99);
  `);
  if (secondAdmin) db.exec("INSERT INTO users VALUES('c1','carol','salt:hash','admin',0)");
  return db;
}

test('Migracja 1.x -> 2.0: kopia, właściciel, archiwum, stany, zużycie', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'subflow-mig-'));
  const db = v1Database(join(dir, 'subflow.sqlite'));
  const logs = [];
  const result = migrate(db, dir, m => logs.push(m));

  assert.equal(result.from, 0);
  assert.equal(result.to, LATEST);
  assert.equal(schemaVersion(db), LATEST);
  assert.ok(result.backup && result.backup.includes('subflow-v1-'));

  const users = Object.fromEntries(db.prepare('SELECT name, role FROM users').all().map(u => [u.name, u.role]));
  assert.deepEqual(users, {admin: 'owner', bob: 'archived'});
  assert.equal(db.prepare('SELECT count(*) AS n FROM sessions').get().n, 0);
  const states = Object.fromEntries(db.prepare('SELECT id, state FROM job_files').all().map(f => [f.id, f.state]));
  assert.deepEqual(states, {f1: 'completed', f2: 'failed', f3: 'queued'});
  assert.equal(db.prepare("SELECT 1 FROM sqlite_master WHERE name='files'").get(), undefined);
  assert.equal(db.prepare("SELECT 1 FROM sqlite_master WHERE name='usage'").get(), undefined);
  const usage = db.prepare("SELECT uid, chars, source FROM usage_events ORDER BY uid").all().map(x => ({...x}));
  assert.deepEqual(usage, [{uid: 'a1', chars: 1234, source: 'v1'}, {uid: 'b1', chars: 99, source: 'v1'}]);
  assert.equal(db.prepare('PRAGMA foreign_key_check').all().length, 0);

  const again = migrate(db, dir, () => {});
  assert.equal(again.backup, null, 'second start does nothing');

  const archive = createArchive(db);
  assert.deepEqual(archive.list().map(x => ({...x})), [{id: 'b1', name: 'bob', jobs: 1, files: 1}]);
  assert.equal(archive.importJobs('a1', 'b1'), 1);
  assert.equal(db.prepare("SELECT uid FROM jobs WHERE id='j2'").get().uid, 'a1');
  assert.equal(archive.list().length, 0);
  db.close();

  const backups = await readdir(join(dir, 'backup'));
  assert.equal(backups.length, 1);
  const copy = new DatabaseSync(join(dir, 'backup', backups[0]), {readOnly: true});
  assert.equal(copy.prepare("SELECT role FROM users WHERE name='admin'").get().role, 'admin');
  assert.equal(copy.prepare('SELECT count(*) AS n FROM files').get().n, 3);
  assert.equal(copy.prepare("SELECT state FROM files WHERE id='f1'").get().state, 'done');
  copy.close();
  await rm(dir, {recursive: true, force: true});
});

test('Rollback: kopia z katalogu backup przywraca bazę 1.x', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'subflow-mig-'));
  const live = join(dir, 'subflow.sqlite');
  const db = v1Database(live);
  const {backup} = migrate(db, dir, () => {});
  db.close();
  await rm(live + '-wal', {force: true});
  await rm(live + '-shm', {force: true});
  await copyFile(backup, live);
  const restored = new DatabaseSync(live);
  assert.equal(schemaVersion(restored), 0);
  assert.ok(restored.prepare("SELECT 1 FROM sqlite_master WHERE name='files'").get());
  assert.equal(restored.prepare('SELECT count(*) AS n FROM usage').get().n, 2);
  restored.close();
  await rm(dir, {recursive: true, force: true});
});

test('Nieudana migracja jest w całości wycofana', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'subflow-mig-'));
  const db = v1Database(join(dir, 'subflow.sqlite'), {secondAdmin: true});
  assert.throws(() => migrate(db, dir, () => {}), /More than one admin/);
  assert.equal(schemaVersion(db), 0);
  assert.ok(db.prepare("SELECT 1 FROM sqlite_master WHERE name='files'").get(), 'v1 tables untouched');
  assert.equal(db.prepare("SELECT role FROM users WHERE name='admin'").get().role, 'admin');
  assert.equal(db.prepare('SELECT count(*) AS n FROM sessions').get().n, 1);
  db.close();
  await rm(dir, {recursive: true, force: true});
});

test('Nowa instalacja: schemat tworzony od zera, bez kopii', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'subflow-mig-'));
  const db = new DatabaseSync(join(dir, 'subflow.sqlite'));
  const result = migrate(db, dir, () => {});
  assert.equal(result.to, LATEST);
  assert.equal(result.backup, null);
  for (const t of ['provider_connections', 'job_batches', 'media_items', 'subtitle_tracks', 'scan_runs', 'media_plans']) {
    assert.ok(db.prepare('SELECT 1 FROM sqlite_master WHERE name=?').get(t), t);
  }
  db.close();
  await rm(dir, {recursive: true, force: true});
});

test('Migracja 2 -> 3: kopia, opcje dostawców, tabele partii i cen', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'subflow-mig-'));
  const db = new DatabaseSync(join(dir, 'subflow.sqlite'));
  const {migrations} = await import('../src/server/migrations.mjs');
  db.exec('CREATE TABLE schema_migrations(version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at INTEGER NOT NULL)');
  for (const m of migrations.filter(m => m.version <= 2)) {
    m.up(db);
    db.prepare('INSERT INTO schema_migrations VALUES(?,?,?)').run(m.version, m.name, 1);
  }
  db.exec(`INSERT INTO users VALUES('a1','admin','x','owner',0);
    INSERT INTO provider_connections(id,name,type,base_url,model,active,source,created,updated) VALUES('p1','S','scaleway','https://api.example.com/v1','m',1,'ui',1,1);
    INSERT INTO provider_connections(id,name,type,base_url,model,active,source,created,updated) VALUES('p2','D','deepl','https://api.example.com','',1,'ui',1,1);`);
  const result = migrate(db, dir, () => {});
  assert.equal(result.from, 2);
  assert.equal(result.to, LATEST);
  assert.ok(result.backup.includes('subflow-schema2-'));
  assert.equal(db.prepare("SELECT options FROM provider_connections WHERE id='p1'").get().options, '{"temperature":0.2}');
  assert.equal(db.prepare("SELECT options FROM provider_connections WHERE id='p2'").get().options, '{}');
  for (const t of ['job_batches', 'model_prices']) assert.ok(db.prepare('SELECT 1 FROM sqlite_master WHERE name=?').get(t), t);
  db.close();
  await rm(dir, {recursive: true, force: true});
});
