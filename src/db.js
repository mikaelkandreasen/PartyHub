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
