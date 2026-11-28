export const migrations = [
  {
    version: 1,
    name: 'SubFlow 1.x schema',
    up(db) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS users(id TEXT PRIMARY KEY, name TEXT UNIQUE, pass TEXT, role TEXT, disabled INTEGER DEFAULT 0);
        CREATE TABLE IF NOT EXISTS sessions(token TEXT PRIMARY KEY, uid TEXT REFERENCES users(id), expires INTEGER);
        CREATE TABLE IF NOT EXISTS jobs(id TEXT PRIMARY KEY, uid TEXT REFERENCES users(id), created INTEGER, settings TEXT, secret TEXT, cancelled INTEGER DEFAULT 0);
        CREATE TABLE IF NOT EXISTS files(id TEXT PRIMARY KEY, job TEXT REFERENCES jobs(id) ON DELETE CASCADE, name TEXT, original TEXT, result TEXT, output TEXT, state TEXT DEFAULT 'queued', progress REAL DEFAULT 0, error TEXT);
        CREATE TABLE IF NOT EXISTS usage(uid TEXT, day TEXT, chars INTEGER, PRIMARY KEY(uid, day));
      `);
    },
  },
  {
    version: 2,
    name: 'SubFlow 2.0: single owner, settings, provider connections, usage events',
    up(db) {
      db.exec(`
        DELETE FROM sessions;
        ALTER TABLE sessions ADD COLUMN csrf TEXT;

        UPDATE users SET role='owner' WHERE role='admin';
        UPDATE users SET role='archived' WHERE role<>'owner';

        ALTER TABLE files RENAME TO job_files;
        UPDATE job_files SET state='completed' WHERE state='done';
        UPDATE job_files SET state='failed' WHERE state='error';
        UPDATE job_files SET state='queued', progress=0 WHERE state='running';
        ALTER TABLE job_files ADD COLUMN chars INTEGER;

        ALTER TABLE jobs ADD COLUMN connection_id TEXT;

        CREATE TABLE usage_events(
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          created INTEGER NOT NULL,
          day TEXT NOT NULL,
          uid TEXT,
          job TEXT,
          provider TEXT,
          model TEXT,
          chars INTEGER NOT NULL DEFAULT 0,
          input_tokens INTEGER,
          output_tokens INTEGER,
          source TEXT NOT NULL DEFAULT 'app'
        );
        INSERT INTO usage_events(created, day, uid, chars, source)
          SELECT CAST(strftime('%s', day) AS INTEGER) * 1000, day, uid, chars, 'v1' FROM usage;
        DROP TABLE usage;

        CREATE TABLE settings(key TEXT PRIMARY KEY, value TEXT NOT NULL, updated INTEGER NOT NULL);

        CREATE TABLE provider_connections(
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          type TEXT NOT NULL,
          base_url TEXT,
          secret TEXT,
          model TEXT,
          active INTEGER NOT NULL DEFAULT 1,
          source TEXT NOT NULL DEFAULT 'ui',
          created INTEGER NOT NULL,
          updated INTEGER NOT NULL
        );

        CREATE INDEX idx_jobs_uid_created ON jobs(uid, created);
        CREATE INDEX idx_job_files_job ON job_files(job);
        CREATE INDEX idx_job_files_state ON job_files(state);
        CREATE INDEX idx_usage_events_day ON usage_events(day);
        CREATE INDEX idx_sessions_uid ON sessions(uid);
      `);
      const owners = db.prepare("SELECT count(*) AS n FROM users WHERE role='owner'").get().n;
      if (owners > 1) throw Error('More than one admin account found; cannot choose the owner automatically');
    },
  },
];
