'use strict';

const fs = require('node:fs');
const { DatabaseSync } = require('node:sqlite');

// Append-only list. Never edit an applied migration; add a new one instead.
// The database is migrated automatically on startup, so updating the app is just
// "start the new version". A copy of the database is kept before any migration.
const MIGRATIONS = [
  {
    version: 1,
    sql: `
      CREATE TABLE drinks (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        emoji TEXT NOT NULL DEFAULT '',
        category TEXT NOT NULL DEFAULT '',
        glass TEXT NOT NULL DEFAULT '',
        garnish TEXT NOT NULL DEFAULT '',
        ingredients TEXT NOT NULL DEFAULT '[]',
        steps TEXT NOT NULL DEFAULT '[]',
        note TEXT NOT NULL DEFAULT '',
        active INTEGER NOT NULL DEFAULT 1,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE TABLE links (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        label TEXT NOT NULL,
        icon TEXT NOT NULL DEFAULT '',
        url TEXT NOT NULL,
        sort INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE audit_log (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        ts INTEGER NOT NULL,
        actor TEXT NOT NULL,
        ip TEXT,
        action TEXT NOT NULL,
        detail TEXT
      );
      CREATE TABLE admin_logins (
        id TEXT PRIMARY KEY,
        started_at INTEGER NOT NULL,
        last_seen_at INTEGER NOT NULL,
        ended_at INTEGER,
        end_reason TEXT,
        ip TEXT,
        method TEXT NOT NULL,
        country TEXT,
        city TEXT,
        user_agent TEXT
      );
      CREATE INDEX admin_logins_started ON admin_logins (started_at);
    `,
  },
  {
    version: 2,
    sql: `
      ALTER TABLE drinks ADD COLUMN image_v INTEGER NOT NULL DEFAULT 0;
      CREATE TABLE drink_images (
        drink_id TEXT PRIMARY KEY REFERENCES drinks(id) ON DELETE CASCADE,
        mime TEXT NOT NULL,
        data BLOB NOT NULL
      );
      CREATE TABLE stock_out (key TEXT PRIMARY KEY, since INTEGER NOT NULL);
      CREATE TABLE events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        event_date TEXT NOT NULL DEFAULT '',
        note TEXT NOT NULL DEFAULT '',
        drink_ids TEXT NOT NULL DEFAULT '[]',
        created_at INTEGER NOT NULL
      );
      CREATE TABLE pours (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        ts INTEGER NOT NULL,
        drink_id TEXT NOT NULL,
        drink_name TEXT NOT NULL,
        event_id INTEGER
      );
      CREATE INDEX pours_ts ON pours (ts);
      CREATE TABLE kegs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        volume_l REAL NOT NULL,
        glass_cl REAL NOT NULL,
        poured INTEGER NOT NULL DEFAULT 0,
        tapped_at INTEGER,
        rinsed_at INTEGER,
        active INTEGER NOT NULL DEFAULT 1,
        created_at INTEGER NOT NULL
      );
      CREATE TABLE scenes (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        emoji TEXT NOT NULL DEFAULT '',
        favorite TEXT NOT NULL DEFAULT '',
        volume INTEGER,
        sort INTEGER NOT NULL DEFAULT 0
      );
    `,
  },
  {
    version: 3,
    sql: `
      CREATE TABLE orders (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        token TEXT NOT NULL UNIQUE,
        name TEXT NOT NULL,
        tbl TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'new',
        items TEXT NOT NULL,
        event_id INTEGER,
        poured INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE INDEX orders_created ON orders (created_at);
      CREATE TABLE tables_list (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL UNIQUE,
        sort INTEGER NOT NULL DEFAULT 0
      );
    `,
  },
  {
    version: 4,
    sql: `
      CREATE TABLE bartenders (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL UNIQUE COLLATE NOCASE,
        pin_hash TEXT NOT NULL,
        active INTEGER NOT NULL DEFAULT 1,
        created_at INTEGER NOT NULL
      );
      ALTER TABLE pours ADD COLUMN bartender TEXT NOT NULL DEFAULT '';
      ALTER TABLE orders ADD COLUMN bartender TEXT NOT NULL DEFAULT '';
      CREATE TABLE alerts (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        key TEXT NOT NULL,
        severity TEXT NOT NULL,
        params TEXT NOT NULL DEFAULT '{}',
        first_at INTEGER NOT NULL,
        last_at INTEGER NOT NULL,
        resolved_at INTEGER,
        notified INTEGER NOT NULL DEFAULT 0
      );
      CREATE INDEX alerts_open ON alerts (resolved_at, key);
    `,
  },
  {
    version: 5,
    sql: `
      CREATE TABLE schedule (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        kind TEXT NOT NULL DEFAULT 'happy',
        title TEXT NOT NULL,
        note TEXT NOT NULL DEFAULT '',
        days TEXT NOT NULL DEFAULT '[]',
        start TEXT NOT NULL,
        end TEXT NOT NULL,
        date_from TEXT NOT NULL DEFAULT '',
        date_to TEXT NOT NULL DEFAULT '',
        drink_ids TEXT NOT NULL DEFAULT '[]',
        active INTEGER NOT NULL DEFAULT 1,
        created_at INTEGER NOT NULL
      );
    `,
  },
  {
    version: 6,
    sql: `
      CREATE TABLE auth_failures (ts INTEGER NOT NULL, scope TEXT NOT NULL, ip TEXT NOT NULL);
      CREATE INDEX auth_failures_scope ON auth_failures (scope, ts);
      ALTER TABLE bartenders ADD COLUMN pin_len INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE orders ADD COLUMN version INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE orders ADD COLUMN reject_reason TEXT NOT NULL DEFAULT '';
      CREATE TABLE order_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        order_id INTEGER NOT NULL,
        ts INTEGER NOT NULL,
        who TEXT NOT NULL DEFAULT '',
        from_status TEXT NOT NULL DEFAULT '',
        to_status TEXT NOT NULL,
        note TEXT NOT NULL DEFAULT ''
      );
      CREATE INDEX order_events_order ON order_events (order_id);
      CREATE TABLE pour_corrections (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        ts INTEGER NOT NULL,
        who TEXT NOT NULL DEFAULT '',
        drink_id TEXT NOT NULL,
        drink_name TEXT NOT NULL,
        pour_ts INTEGER NOT NULL,
        pour_by TEXT NOT NULL DEFAULT '',
        reason TEXT NOT NULL DEFAULT ''
      );
    `,
  },
  {
    version: 7,
    sql: `
      CREATE TABLE stock_levels (
        key TEXT PRIMARY KEY,
        ml REAL NOT NULL DEFAULT 0,
        low_ml REAL NOT NULL DEFAULT 0,
        updated INTEGER NOT NULL
      );
      ALTER TABLE pours ADD COLUMN used TEXT NOT NULL DEFAULT '';
      ALTER TABLE orders ADD COLUMN note TEXT NOT NULL DEFAULT '';
      ALTER TABLE orders ADD COLUMN claimed_by TEXT NOT NULL DEFAULT '';
    `,
  },
  {
    version: 8,
    sql: `
      CREATE TABLE song_requests (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        ts INTEGER NOT NULL,
        name TEXT NOT NULL,
        text TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'new',
        by TEXT NOT NULL DEFAULT ''
      );
    `,
  },
  {
    version: 9,
    sql: `
      ALTER TABLE pours ADD COLUMN nonce TEXT NOT NULL DEFAULT '';
      CREATE UNIQUE INDEX pours_nonce ON pours (nonce) WHERE nonce != '';
    `,
  },
];

function migrate(db, file) {
  db.exec('CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL)');
  const current = db.prepare('SELECT COALESCE(MAX(version), 0) AS v FROM schema_migrations').get().v;
  const pending = MIGRATIONS.filter((m) => m.version > current);
  if (!pending.length) return { from: current, to: current };

  if (current > 0 && file && file !== ':memory:') {
    db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    fs.copyFileSync(file, `${file}.bak-v${current}`);
  }
  for (const m of pending) {
    db.exec('BEGIN');
    try {
      db.exec(m.sql);
      db.prepare('INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)').run(m.version, Date.now());
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  }
  return { from: current, to: pending[pending.length - 1].version };
}

function openDb(file) {
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
  migrate(db, file);
  return db;
}

function audit(db, actor, ip, action, detail) {
  db.prepare('INSERT INTO audit_log (ts, actor, ip, action, detail) VALUES (?, ?, ?, ?, ?)').run(
    Date.now(), actor, ip || null, action, detail === undefined ? null : JSON.stringify(detail),
  );
}

module.exports = { openDb, audit, MIGRATIONS };
