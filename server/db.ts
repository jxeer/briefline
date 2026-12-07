import Database from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';

// ---------------------------------------------------------------------------
// SQLite connection + schema migration.
//
// On first boot, `briefline.sqlite` is created (or opened) and every DDL
// statement in `MIGRATIONS` runs inside a single transaction. The schema is
// intentionally versioned so future migrations can extend it without losing
// data — append a new `MIGRATIONS` entry rather than editing an existing one.
//
// The same module is used by the production server, the dev server, and the
// test harness. Tests that need an isolated DB call `openDatabase(':memory:')`
// directly; the rest of the app uses the exported `db` singleton.
// ---------------------------------------------------------------------------

export type Role = 'owner' | 'admin' | 'member';

export const DATA_DIR = path.resolve(process.cwd(), 'data');
const DB_PATH = path.resolve(DATA_DIR, 'briefline.sqlite');

const MIGRATIONS: string[] = [
  // v1 — initial schema.
  `
  CREATE TABLE IF NOT EXISTS users (
    id            TEXT PRIMARY KEY,
    email         TEXT NOT NULL UNIQUE,
    name          TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    created_at    TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS workspaces (
    id         TEXT PRIMARY KEY,
    name       TEXT NOT NULL,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS workspace_members (
    workspace_id TEXT NOT NULL,
    user_id      TEXT NOT NULL,
    role         TEXT NOT NULL CHECK (role IN ('owner','admin','member')),
    joined_at    TEXT NOT NULL,
    PRIMARY KEY (workspace_id, user_id),
    FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE,
    FOREIGN KEY (user_id)      REFERENCES users(id)      ON DELETE CASCADE
  );
  CREATE INDEX IF NOT EXISTS idx_workspace_members_user_id
    ON workspace_members(user_id);

  CREATE TABLE IF NOT EXISTS attendees (
    id            TEXT PRIMARY KEY,
    workspace_id  TEXT NOT NULL,
    name          TEXT NOT NULL,
    email         TEXT NOT NULL DEFAULT '',
    slack_handle  TEXT NOT NULL DEFAULT '',
    role          TEXT NOT NULL DEFAULT '',
    created_at    TEXT NOT NULL,
    FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE
  );
  CREATE INDEX IF NOT EXISTS idx_attendees_workspace_id
    ON attendees(workspace_id);

  CREATE TABLE IF NOT EXISTS meetings (
    id                TEXT PRIMARY KEY,
    workspace_id      TEXT NOT NULL,
    title             TEXT NOT NULL,
    meeting_date      TEXT NOT NULL,
    raw_notes         TEXT NOT NULL DEFAULT '',
    summary           TEXT NOT NULL DEFAULT '',
    parser_mode       TEXT NOT NULL DEFAULT 'rules' CHECK (parser_mode IN ('ai','rules')),
    status            TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','dispatched')),
    action_items_json TEXT NOT NULL DEFAULT '[]',
    created_at        TEXT NOT NULL,
    updated_at        TEXT NOT NULL,
    FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE
  );
  CREATE INDEX IF NOT EXISTS idx_meetings_workspace_id
    ON meetings(workspace_id);

  CREATE TABLE IF NOT EXISTS slack_channels (
    id            TEXT PRIMARY KEY,
    workspace_id  TEXT NOT NULL,
    label         TEXT NOT NULL,
    channel_name  TEXT NOT NULL DEFAULT '#general',
    webhook_url   TEXT NOT NULL,
    created_at    TEXT NOT NULL,
    FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE
  );
  CREATE INDEX IF NOT EXISTS idx_slack_channels_workspace_id
    ON slack_channels(workspace_id);

  CREATE TABLE IF NOT EXISTS delivery_logs (
    id              TEXT PRIMARY KEY,
    workspace_id    TEXT NOT NULL,
    meeting_id      TEXT NOT NULL DEFAULT '',
    meeting_title   TEXT NOT NULL,
    channel         TEXT NOT NULL CHECK (channel IN ('slack','email')),
    target          TEXT NOT NULL DEFAULT '',
    recipient_count INTEGER NOT NULL DEFAULT 0,
    item_count      INTEGER NOT NULL DEFAULT 0,
    status          TEXT NOT NULL CHECK (status IN ('sent','prepared','failed')),
    detail          TEXT NOT NULL DEFAULT '',
    created_at      TEXT NOT NULL,
    FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE
  );
  CREATE INDEX IF NOT EXISTS idx_delivery_logs_workspace_id
    ON delivery_logs(workspace_id);
  `,
  // v2 — audit log (used by Phase D). Reserved now so the schema version is
  // monotonic and migrations from v1 -> v2 are a single ALTER-like step.
  `
  CREATE TABLE IF NOT EXISTS audit_log (
    id             TEXT PRIMARY KEY,
    workspace_id   TEXT,
    actor_user_id  TEXT,
    action         TEXT NOT NULL,
    target_type    TEXT NOT NULL DEFAULT '',
    target_id      TEXT NOT NULL DEFAULT '',
    detail_json    TEXT NOT NULL DEFAULT '{}',
    ip             TEXT NOT NULL DEFAULT '',
    created_at     TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_audit_log_workspace_created
    ON audit_log(workspace_id, created_at);
  `,
  // v3 — workspace invites (Phase C). One row per invite token; consumed
  // tokens stay in place for audit/history but their `consumed_at` is set.
  `
  CREATE TABLE IF NOT EXISTS invites (
    token          TEXT PRIMARY KEY,
    workspace_id   TEXT NOT NULL,
    invited_role   TEXT NOT NULL DEFAULT 'member'
                     CHECK (invited_role IN ('admin','member')),
    created_by     TEXT NOT NULL,
    created_at     TEXT NOT NULL,
    expires_at     TEXT NOT NULL,
    consumed_at    TEXT,
    consumed_by    TEXT,
    FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE,
    FOREIGN KEY (created_by)   REFERENCES users(id)      ON DELETE CASCADE,
    FOREIGN KEY (consumed_by)  REFERENCES users(id)      ON DELETE SET NULL
  );
  CREATE INDEX IF NOT EXISTS idx_invites_workspace_created
    ON invites(workspace_id, created_at);
  `,
  // v4 — avatar + API tokens (Phase D).
  //   - users.avatar_ext: file extension for the uploaded avatar image
  //     (NULL = use initials fallback)
  //   - api_tokens: long-lived workspace-scoped bearer tokens for the CLI /
  //     integrations story. The raw token is never stored — only its HMAC.
  `
  ALTER TABLE users ADD COLUMN avatar_ext TEXT;

  CREATE TABLE IF NOT EXISTS api_tokens (
    id            TEXT PRIMARY KEY,
    workspace_id  TEXT NOT NULL,
    created_by    TEXT NOT NULL,
    label         TEXT NOT NULL,
    scopes        TEXT NOT NULL DEFAULT 'read,write,dispatch',
    token_hash    TEXT NOT NULL UNIQUE,
    last_four     TEXT NOT NULL,
    expires_at    TEXT,
    last_used_at  TEXT,
    created_at    TEXT NOT NULL,
    FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE,
    FOREIGN KEY (created_by)   REFERENCES users(id)      ON DELETE CASCADE
  );
  CREATE INDEX IF NOT EXISTS idx_api_tokens_workspace_created
    ON api_tokens(workspace_id, created_at);
  `,
];

let _db: Database.Database | null = null;

function applyMigrations(database: Database.Database): void {
  // Create a tiny meta table to track which migration sets have run.
  database.exec(
    `CREATE TABLE IF NOT EXISTS schema_version (
       version     INTEGER PRIMARY KEY,
       applied_at  TEXT NOT NULL
     )`
  );

  const currentVersion = (
    database
      .prepare('SELECT COALESCE(MAX(version), 0) AS v FROM schema_version')
      .get() as { v: number }
  ).v;

  for (let i = currentVersion; i < MIGRATIONS.length; i++) {
    const sql = MIGRATIONS[i];
    database.exec('BEGIN');
    try {
      database.exec(sql);
      database
        .prepare('INSERT INTO schema_version (version, applied_at) VALUES (?, ?)')
        .run(i + 1, new Date().toISOString());
      database.exec('COMMIT');
    } catch (err) {
      database.exec('ROLLBACK');
      throw err;
    }
  }

  // Enforce foreign keys on every connection. better-sqlite3 leaves them
  // off by default; we want ON DELETE CASCADE to actually fire.
  database.pragma('foreign_keys = ON');
}

export function openDatabase(filePath: string = DB_PATH): Database.Database {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const database = new Database(filePath);
  database.pragma('journal_mode = WAL');
  database.pragma('foreign_keys = ON');
  applyMigrations(database);
  return database;
}

/**
 * Lazy singleton. The first call opens the on-disk database and runs
 * migrations. Tests should call `setDatabase()` with a `:memory:` instance
 * in their `before()` hook before any store call lands.
 */
export function getDb(): Database.Database {
  if (!_db) _db = openDatabase();
  return _db;
}

/** Override the singleton — used by tests. */
export function setDatabase(database: Database.Database | null): void {
  _db = database;
}

/** Close the singleton — used by tests for clean teardown. */
export function closeDb(): void {
  if (_db) {
    _db.close();
    _db = null;
  }
}
