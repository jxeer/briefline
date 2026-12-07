import { createClient, type Client, type InStatement } from '@libsql/client';

// ---------------------------------------------------------------------------
// Database connection + schema migration.
//
// Uses @libsql/client under the hood. Two modes are supported:
//   - Remote (production / Vercel): set TURSO_DATABASE_URL to a
//     libsql:// URL and TURSO_AUTH_TOKEN to the Turso write token.
//     The client opens an HTTPS connection on every call (cheap; Turso is
//     a libSQL server optimized for this).
//   - Local (dev / tests): omit the env vars and pass `url: ':memory:'`
//     for tests, or `url: 'file:./data/briefline.sqlite'` for a local
//     SQLite file (used by the Docker / Fly.io / Railway recipes where
//     a persistent volume is mounted).
//
// All migrations run on boot in a single batch; the `schema_version`
// meta-table tracks which sets have been applied. Each migration is
// appended as a new entry below — never edit an existing one.
// ---------------------------------------------------------------------------

export type Role = 'owner' | 'admin' | 'member';

export const DATA_DIR = (() => {
  // Only relevant for the local file mode; kept exported for symmetry
  // with the legacy better-sqlite3 layout.
  try {
    // Use require to avoid an import cycle in this module.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    return require('node:path').resolve(process.cwd(), 'data');
  } catch {
    return '';
  }
})();

export function resolveDatabaseUrl(): string {
  const url = process.env.TURSO_DATABASE_URL?.trim();
  if (url) return url;
  // Default to in-memory. Callers (mainly tests) override via openDatabase().
  return ':memory:';
}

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
  // v4 — avatar (pathname into object storage) + API tokens.
  //   - users.avatar_pathname: storage key for the uploaded avatar
  //     image (e.g. "avatars/usr_abc.png" in Vercel Blob). NULL = use
  //     initials fallback.
  //   - api_tokens: long-lived workspace-scoped bearer tokens. The raw
  //     token is never stored — only its HMAC.
  `
  ALTER TABLE users ADD COLUMN avatar_pathname TEXT;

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
  // v5 — avatar_url (public URL for remote-storage avatars).
  //   NULL on local-disk uploads (we serve via /api/auth/avatar/:userId).
  //   Set on Vercel Blob uploads (already a public URL; the route
  //   redirects to it).
  `
  ALTER TABLE users ADD COLUMN avatar_url TEXT;
  `,
];

let _db: Client | null = null;

async function applyMigrations(database: Client): Promise<void> {
  // Meta table for tracking applied migrations.
  await database.execute(
    `CREATE TABLE IF NOT EXISTS schema_version (
       version     INTEGER PRIMARY KEY,
       applied_at  TEXT NOT NULL
     )`
  );

  const row = await database.execute(
    'SELECT COALESCE(MAX(version), 0) AS v FROM schema_version'
  );
  const currentVersion = Number((row.rows[0]?.v as number | null) ?? 0);
  const now = new Date().toISOString();

  for (let i = currentVersion; i < MIGRATIONS.length; i++) {
    const sql = MIGRATIONS[i];
    // Use batch + 'write' mode so the DDL plus the meta-table insert
    // commit atomically. Migrations are split on `;` so each statement
    // lands in its own batch element.
    //
    // Every element MUST carry an `args` array. The HTTP transport in
    // @libsql/client calls Object.entries(stmt.args) on any statement that
    // is not a bare string, so a missing `args` throws
    // "Cannot convert undefined or null to object" against a remote
    // database. The local sqlite3 transport tolerates the omission,
    // which is why this only surfaced once Turso was wired up.
    const statements: InStatement[] = sql
      .split(/;\s*\n/)
      .map((s) => s.trim())
      .filter((s) => s.length > 0)
      .map((s) => ({ sql: s, args: [] }));
    statements.push({
      sql: 'INSERT INTO schema_version (version, applied_at) VALUES (?, ?)',
      args: [i + 1, now],
    });
    await database.batch(statements, 'write');
  }
}

/** Open a database client. Pass `:memory:` for tests. */
export async function openDatabase(url: string = resolveDatabaseUrl()): Promise<Client> {
  const authToken = process.env.TURSO_AUTH_TOKEN?.trim();
  const database = createClient(
    authToken ? { url, authToken } : { url }
  );
  // Run migrations up front. openDatabase is async on purpose so the
  // serverless entry point can `await openDatabase()` before serving
  // any request — preventing the race where the first request hits the
  // database before the schema exists.
  await applyMigrations(database);
  return database;
}

/**
 * Lazy singleton. First call opens the database client (no migrations).
 * Returns the underlying client synchronously for fast access in
 * already-initialised processes. Call `ready()` once on cold start to
 * apply the migrations before any request is served.
 */
export function getDb(): Client {
  if (!_db) {
    const authToken = process.env.TURSO_AUTH_TOKEN?.trim();
    _db = createClient(
      authToken ? { url: resolveDatabaseUrl(), authToken } : { url: resolveDatabaseUrl() }
    );
  }
  return _db;
}

/**
 * Returns a promise that resolves once the singleton's migrations
 * have finished. On first call, this is when the schema is fully
 * ready; on subsequent calls it resolves immediately. Call this from
 * the serverless entry point so the first request always lands on a
 * migrated database.
 */
let _ready: Promise<void> | null = null;

export function ready(): Promise<void> {
  if (!_ready) {
    _ready = (async () => {
      const database = getDb();
      await applyMigrations(database);
    })();
  }
  return _ready;
}

/** Override the singleton — used by tests. Accepts a sync Client, a
 *  Promise<Client>, or null. The promise form lets tests await
 *  openDatabase() (which is now async to support serverless migrations). */
export async function setDatabase(
  database: Client | Promise<Client> | null
): Promise<void> {
  _db = database instanceof Promise ? await database : database;
  _ready = null;
}

/** Close the singleton — used by tests for clean teardown. */
export async function closeDb(): Promise<void> {
  if (_db) {
    try {
      _db.close();
    } catch {
      // ignore — close() may not exist on HTTP client
    }
    _db = null;
  }
  _ready = null;
}

/** Awaits pending migrations on the singleton. Useful in tests. */
export async function ensureMigrations(): Promise<void> {
  await ready();
}
