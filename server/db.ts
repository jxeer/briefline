import { createClient, type Client, type InStatement } from '@libsql/client';
import fs from 'node:fs';
import path from 'node:path';

// ---------------------------------------------------------------------------
// Database connection + schema migration.
//
// Uses @libsql/client under the hood. Two modes are supported:
//   - Remote (production / Vercel): set TURSO_DATABASE_URL to a
//     libsql:// URL and TURSO_AUTH_TOKEN to the Turso write token.
//     The client opens an HTTPS connection on every call (cheap; Turso is
//     a libSQL server optimized for this).
//   - Local (dev / self-hosted): omit the env vars and the app opens a
//     SQLite file at ./data/briefline.sqlite. That file lives on the
//     mounted volume in the Docker / Fly.io / Railway recipes, so it
//     survives restarts.
//
// All migrations run on boot in a single batch; the `schema_version`
// meta-table tracks which sets have been applied. Each migration is
// appended as a new entry below — never edit an existing one, because
// databases in the wild have already applied the version numbers.
// See `COLUMN_REPAIRS` below for how we cope with databases that were
// created against an older revision of this file.
// ---------------------------------------------------------------------------

export type Role = 'owner' | 'admin' | 'member';

/**
 * Absolute path to the runtime data directory (`<cwd>/data`).
 *
 * Holds the local SQLite database file and, for the local-disk avatar
 * backend, uploaded avatars. On self-hosted deployments this is the
 * directory you mount as a volume (`/app/data` in Docker / Fly.io).
 */
export const DATA_DIR = path.resolve(process.cwd(), 'data');

/** Absolute path of the local SQLite database file. */
export const LOCAL_DB_PATH = path.join(DATA_DIR, 'briefline.sqlite');

/**
 * True when the process runs on a runtime whose filesystem is ephemeral
 * — Vercel functions and AWS Lambda recycle their container between idle
 * periods, and the container's disk is discarded with it.
 *
 * On those platforms a local SQLite file is not a database: it is a
 * cache that empties itself on the next cold start. A remote libSQL
 * database (Turso) is mandatory there.
 */
export function isEphemeralRuntime(): boolean {
  // Explicit override, so the check can be exercised in tests and
  // forced on in environments we do not know about.
  if (process.env.BRIEFLINE_REQUIRE_DB_URL === 'true') return true;
  if (process.env.VERCEL) return true;
  if (process.env.AWS_LAMBDA_FUNCTION_NAME || process.env.AWS_EXECUTION_ENV) return true;
  return false;
}

/**
 * Resolve the libSQL connection URL.
 *
 * Order of precedence:
 *   1. `BRIEFLINE_DB_URL` — explicit override for any libSQL-compatible
 *      URL. Used by the test suite so a stray database call can never
 *      touch a developer's real data, and by operators who want to pin
 *      the app to a specific database regardless of the other variables.
 *   2. `TURSO_DATABASE_URL` — any libSQL-compatible URL (Turso, a local
 *      libsql server, `file:...`). Required on serverless runtimes.
 *   3. A local SQLite file at `./data/briefline.sqlite` — the
 *      self-hosted default (Docker / Fly.io / Railway / bare Node). The
 *      file sits on the mounted volume, so it survives restarts.
 *
 * Throws on ephemeral runtimes without a remote URL: serving an app
 * whose database is wiped on the next cold start is far worse than
 * failing loudly at boot, because every sign-up is silently discarded.
 */
export function resolveDatabaseUrl(): string {
  const explicit = process.env.BRIEFLINE_DB_URL?.trim();
  if (explicit) return explicit;

  const url = process.env.TURSO_DATABASE_URL?.trim();
  if (url) return url;

  if (isEphemeralRuntime()) {
    throw new Error(
      'TURSO_DATABASE_URL is not set. This runtime has an ephemeral filesystem, so a ' +
        'local SQLite file would be lost on every cold start. Point Briefline at a remote ' +
        'libSQL database (`turso db create briefline` then `turso db tokens create briefline`) ' +
        'and set TURSO_DATABASE_URL + TURSO_AUTH_TOKEN.'
    );
  }

  // Self-hosted default. Create the directory up front so the very first
  // write does not fail because the folder does not exist yet.
  fs.mkdirSync(DATA_DIR, { recursive: true });
  return `file:${LOCAL_DB_PATH}`;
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
  // v6 — user_avatars: database-backed avatar storage.
  //   The default avatar backend writes the image bytes straight into the
  //   database instead of onto the local disk. That matters on serverless
  //   runtimes, where local disk is wiped on every cold start, and it
  //   removes the need for a separate Vercel Blob store.
  //   One row per user; the image is capped at 2 MB by the upload route.
  `
  CREATE TABLE IF NOT EXISTS user_avatars (
    user_id    TEXT PRIMARY KEY,
    mime_type  TEXT NOT NULL,
    ext        TEXT NOT NULL,
    bytes      BLOB NOT NULL,
    updated_at TEXT NOT NULL,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  );
  `,
  // v7 — rate_limit_buckets: shared rate-limit counters.
  //   Used by the database-backed limiter that runs when Upstash Redis is
  //   not configured. Serverless instances do not share memory, so the
  //   counters have to live somewhere durable to be worth anything.
  `
  CREATE TABLE IF NOT EXISTS rate_limit_buckets (
    bucket_key TEXT PRIMARY KEY,
    count      INTEGER NOT NULL,
    reset_at   INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_rate_limit_buckets_reset_at
    ON rate_limit_buckets(reset_at);
  `,
];

let _db: Client | null = null;

/**
 * Column-level repairs.
 *
 * The migration runner tracks a single integer version, which is only
 * safe as long as the DDL behind a given version never changes. The
 * Turso rewrite of this file changed the DDL of v1/v4 without bumping
 * the version numbers, so databases created before that rewrite claim to
 * be at version 4 while actually carrying the legacy
 * `users.avatar_ext` column and *no* `users.avatar_pathname`. The
 * version runner skips v4 forever, so the column never appears and
 * every avatar query fails with "no such column".
 *
 * These repairs close that gap. They are idempotent: SQLite has no
 * `ADD COLUMN IF NOT EXISTS`, so each entry checks `PRAGMA table_info`
 * first and only issues the DDL when the column is genuinely missing.
 */
const COLUMN_REPAIRS: ReadonlyArray<{ table: string; column: string; ddl: string }> = [
  {
    table: 'users',
    column: 'avatar_pathname',
    ddl: 'ALTER TABLE users ADD COLUMN avatar_pathname TEXT',
  },
  {
    table: 'users',
    column: 'avatar_url',
    ddl: 'ALTER TABLE users ADD COLUMN avatar_url TEXT',
  },
];

/**
 * Add any columns that the version-numbered migrations failed to add.
 *
 * Runs after the migration loop so that a column introduced by a *newer*
 * migration (e.g. v5's `avatar_url`) is added by the migration itself,
 * and the repair only fills in the gaps left by drifted older versions.
 */
async function applyColumnRepairs(database: Client): Promise<void> {
  for (const repair of COLUMN_REPAIRS) {
    const info = await database.execute(`PRAGMA table_info(${repair.table})`);
    // No rows means the table does not exist yet — the version loop
    // above creates it, so there is nothing to repair.
    if (info.rows.length === 0) continue;
    const alreadyPresent = info.rows.some((row) => String(row.name) === repair.column);
    if (alreadyPresent) continue;
    await database.execute(repair.ddl);
  }
}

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

  // Fix up columns that the versioned migrations skipped because the
  // database was created against an older revision of this file.
  await applyColumnRepairs(database);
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
