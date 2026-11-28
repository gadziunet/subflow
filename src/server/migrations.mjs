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
  {
    version: 3,
    name: 'SubFlow 2.0 engine: batches with checkpoints, model options, token usage, prices, pause',
    up(db) {
      db.exec(`
        ALTER TABLE provider_connections ADD COLUMN options TEXT;
        UPDATE provider_connections SET options = CASE WHEN type IN ('scaleway','openai-compatible','gemini') THEN '{"temperature":0.2}' ELSE '{}' END;

        ALTER TABLE jobs ADD COLUMN paused INTEGER NOT NULL DEFAULT 0;

        ALTER TABLE job_files ADD COLUMN plan TEXT;
        ALTER TABLE job_files ADD COLUMN units_total INTEGER;
        ALTER TABLE job_files ADD COLUMN units_done INTEGER NOT NULL DEFAULT 0;

        CREATE TABLE job_batches(
          file_id TEXT NOT NULL REFERENCES job_files(id) ON DELETE CASCADE,
          idx INTEGER NOT NULL,
          result TEXT NOT NULL,
          calls INTEGER NOT NULL DEFAULT 1,
          updated INTEGER NOT NULL,
          PRIMARY KEY(file_id, idx)
        );

        ALTER TABLE usage_events ADD COLUMN reasoning_tokens INTEGER;
        ALTER TABLE usage_events ADD COLUMN cached_tokens INTEGER;
        ALTER TABLE usage_events ADD COLUMN cost REAL;
        ALTER TABLE usage_events ADD COLUMN currency TEXT;
        ALTER TABLE usage_events ADD COLUMN ok INTEGER NOT NULL DEFAULT 1;
        ALTER TABLE usage_events ADD COLUMN kind TEXT NOT NULL DEFAULT 'translate';

        CREATE TABLE model_prices(
          id TEXT PRIMARY KEY,
          provider TEXT NOT NULL,
          model TEXT NOT NULL DEFAULT '',
          unit TEXT NOT NULL,
          input REAL NOT NULL,
          output REAL NOT NULL DEFAULT 0,
          currency TEXT NOT NULL,
          updated INTEGER NOT NULL,
          UNIQUE(provider, model)
        );

        CREATE INDEX idx_usage_events_job ON usage_events(job);
      `);
    },
  },
  {
    version: 4,
    name: 'SubFlow 2.0 media: scans, media items, subtitle tracks, plans, sidecar output',
    up(db) {
      db.exec(`
        CREATE TABLE scan_runs(
          id TEXT PRIMARY KEY,
          root_id TEXT NOT NULL,
          paths TEXT NOT NULL,
          recursive INTEGER NOT NULL DEFAULT 0,
          state TEXT NOT NULL,
          total INTEGER NOT NULL DEFAULT 0,
          done INTEGER NOT NULL DEFAULT 0,
          started INTEGER NOT NULL,
          finished INTEGER,
          error TEXT,
          warnings TEXT
        );
        CREATE TABLE media_items(
          id TEXT PRIMARY KEY,
          root_id TEXT NOT NULL,
          rel_path TEXT NOT NULL,
          dir TEXT NOT NULL,
          size INTEGER,
          mtime INTEGER,
          status TEXT NOT NULL,
          probe_error TEXT,
          scanned INTEGER NOT NULL,
          scan_id TEXT,
          UNIQUE(root_id, rel_path)
        );
        CREATE TABLE subtitle_tracks(
          id TEXT PRIMARY KEY,
          item_id TEXT NOT NULL REFERENCES media_items(id) ON DELETE CASCADE,
          kind TEXT NOT NULL,
          stream_index INTEGER,
          rel_path TEXT,
          codec TEXT,
          format TEXT,
          text_based INTEGER NOT NULL,
          lang TEXT,
          lang_source TEXT,
          confidence REAL,
          uncertain INTEGER NOT NULL DEFAULT 0,
          title TEXT,
          forced INTEGER NOT NULL DEFAULT 0,
          sdh INTEGER NOT NULL DEFAULT 0,
          is_default INTEGER NOT NULL DEFAULT 0,
          encoding TEXT,
          valid INTEGER NOT NULL DEFAULT 1,
          error TEXT
        );
        CREATE TABLE media_plans(id TEXT PRIMARY KEY, uid TEXT NOT NULL, created INTEGER NOT NULL, data TEXT NOT NULL);

        ALTER TABLE job_files ADD COLUMN media_item_id TEXT;
        ALTER TABLE job_files ADD COLUMN target_root TEXT;
        ALTER TABLE job_files ADD COLUMN target_rel TEXT;
        ALTER TABLE job_files ADD COLUMN write_state TEXT;
        ALTER TABLE job_files ADD COLUMN write_error TEXT;

        CREATE INDEX idx_media_items_dir ON media_items(root_id, dir);
        CREATE INDEX idx_media_items_status ON media_items(status);
        CREATE INDEX idx_subtitle_tracks_item ON subtitle_tracks(item_id);
        CREATE INDEX idx_job_files_media ON job_files(media_item_id);
      `);
    },
  },
  {
    version: 5,
    name: 'SubFlow 2.0 tools: glossaries, translation profiles, translation memory, file versions',
    up(db) {
      db.exec(`
        CREATE TABLE glossaries(id TEXT PRIMARY KEY, name TEXT NOT NULL, notes TEXT, created INTEGER NOT NULL, updated INTEGER NOT NULL);
        CREATE TABLE glossary_entries(
          id TEXT PRIMARY KEY,
          glossary_id TEXT NOT NULL REFERENCES glossaries(id) ON DELETE CASCADE,
          kind TEXT NOT NULL DEFAULT 'term',
          term TEXT NOT NULL,
          translation TEXT,
          gender TEXT,
          notes TEXT,
          created INTEGER NOT NULL
        );
        CREATE TABLE translation_profiles(
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          connection_id TEXT,
          model TEXT,
          source TEXT NOT NULL DEFAULT 'en',
          target TEXT NOT NULL DEFAULT 'pl',
          suffix TEXT NOT NULL DEFAULT '.pl',
          options TEXT,
          engine TEXT,
          glossary_id TEXT,
          created INTEGER NOT NULL,
          updated INTEGER NOT NULL
        );
        CREATE TABLE translation_memory(
          key TEXT PRIMARY KEY,
          source TEXT NOT NULL,
          translation TEXT NOT NULL,
          created INTEGER NOT NULL,
          used INTEGER NOT NULL DEFAULT 0
        );
        CREATE TABLE file_versions(
          id TEXT PRIMARY KEY,
          file_id TEXT NOT NULL REFERENCES job_files(id) ON DELETE CASCADE,
          created INTEGER NOT NULL,
          note TEXT,
          text TEXT NOT NULL
        );
        CREATE INDEX idx_glossary_entries_glossary ON glossary_entries(glossary_id);
        CREATE INDEX idx_file_versions_file ON file_versions(file_id, created);
      `);
    },
  },
  {
    version: 6,
    name: 'SubFlow 2.0 beta: naming in profiles, budget pause reason, estimated costs',
    up(db) {
      db.exec(`
        ALTER TABLE translation_profiles ADD COLUMN naming TEXT;
        ALTER TABLE jobs ADD COLUMN pause_reason TEXT;
        ALTER TABLE usage_events ADD COLUMN cost_estimated INTEGER NOT NULL DEFAULT 0;
        CREATE INDEX IF NOT EXISTS idx_usage_events_job ON usage_events(job);
      `);
    },
  },
];
