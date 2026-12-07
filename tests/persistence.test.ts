import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { createApp } from '../server.ts';
import { installTestRateLimiter } from './helpers.ts';
import { __resetRateLimiterForTesting } from '../server/ratelimit.ts';
import {
  closeDb,
  isEphemeralRuntime,
  openDatabase,
  resolveDatabaseUrl,
  setDatabase,
} from '../server/db.ts';

// ---------------------------------------------------------------------------
// Persistence regression tests.
//
// These cover the failure mode that silently broke production: the
// database URL resolver fell back to ':memory:' whenever TURSO_DATABASE_URL
// was unset, so every deployment — Vercel *and* self-hosted — ran on an
// empty in-memory database that was wiped on the next cold start.
//
// The suite asserts three things:
//   1. resolveDatabaseUrl() picks the right URL for each environment.
//   2. Data written through the HTTP API survives closing and reopening
//      the database file (and survives a full app restart).
//   3. The database-backed rate limiter and the database-backed avatar
//      store work without any third-party service.
// ---------------------------------------------------------------------------

let baseUrl = '';
let server: Server | null = null;

test.before(async () => {
  process.env.NODE_ENV = 'production';
  // Deterministic rate limiting: active, but with a cap high enough that
  // the suite never trips it. The database limiter has its own test below.
  installTestRateLimiter();
  __resetRateLimiterForTesting();
  const app = await createApp();
  await new Promise<void>((resolve) => {
    server = app.listen(0, '127.0.0.1', () => resolve());
  });
  const addr = server!.address() as AddressInfo;
  baseUrl = `http://127.0.0.1:${addr.port}`;
});

test.after(() => {
  server?.close();
  server = null;
  closeDb();
});

async function jsonRequest(
  path: string,
  init?: { method?: string; body?: unknown; token?: string }
): Promise<{ status: number; body: Record<string, unknown> }> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (init?.token) headers.Authorization = `Bearer ${init.token}`;
  const res = await fetch(`${baseUrl}${path}`, {
    method: init?.method ?? (init?.body ? 'POST' : 'GET'),
    headers,
    body: init?.body ? JSON.stringify(init.body) : undefined,
  });
  const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  return { status: res.status, body };
}

const uniqueEmail = () =>
  `persist-${Date.now()}-${Math.random().toString(36).slice(2, 8)}@briefline.test`;

// ---------------------------------------------------------------------------
// 1. URL resolution
// ---------------------------------------------------------------------------

test('resolveDatabaseUrl prefers TURSO_DATABASE_URL when it is set', () => {
  const previous = process.env.TURSO_DATABASE_URL;
  const previousOverride = process.env.BRIEFLINE_DB_URL;
  delete process.env.BRIEFLINE_DB_URL;
  process.env.TURSO_DATABASE_URL = 'libsql://example.turso.io';
  try {
    assert.equal(resolveDatabaseUrl(), 'libsql://example.turso.io');
  } finally {
    if (previous === undefined) delete process.env.TURSO_DATABASE_URL;
    else process.env.TURSO_DATABASE_URL = previous;
    if (previousOverride === undefined) delete process.env.BRIEFLINE_DB_URL;
    else process.env.BRIEFLINE_DB_URL = previousOverride;
  }
});

test('resolveDatabaseUrl falls back to a local SQLite file for self-hosted runs', () => {
  const previousUrl = process.env.TURSO_DATABASE_URL;
  const previousOverride = process.env.BRIEFLINE_DB_URL;
  const previousVercel = process.env.VERCEL;
  delete process.env.TURSO_DATABASE_URL;
  delete process.env.BRIEFLINE_DB_URL;
  delete process.env.VERCEL;
  try {
    const url = resolveDatabaseUrl();
    assert.match(url, /^file:/, 'expected a file: URL, got ' + url);
    assert.match(url, /briefline\.sqlite$/, 'expected the app database file, got ' + url);
  } finally {
    if (previousUrl === undefined) delete process.env.TURSO_DATABASE_URL;
    else process.env.TURSO_DATABASE_URL = previousUrl;
    if (previousOverride === undefined) delete process.env.BRIEFLINE_DB_URL;
    else process.env.BRIEFLINE_DB_URL = previousOverride;
    if (previousVercel !== undefined) process.env.VERCEL = previousVercel;
  }
});

test('resolveDatabaseUrl refuses to guess on an ephemeral runtime', () => {
  const previousUrl = process.env.TURSO_DATABASE_URL;
  const previousOverride = process.env.BRIEFLINE_DB_URL;
  const previousRequire = process.env.BRIEFLINE_REQUIRE_DB_URL;
  delete process.env.TURSO_DATABASE_URL;
  delete process.env.BRIEFLINE_DB_URL;
  process.env.BRIEFLINE_REQUIRE_DB_URL = 'true';
  try {
    assert.equal(isEphemeralRuntime(), true);
    assert.throws(
      () => resolveDatabaseUrl(),
      /TURSO_DATABASE_URL is not set/,
      'a serverless runtime without a remote database must fail loudly'
    );
  } finally {
    if (previousUrl === undefined) delete process.env.TURSO_DATABASE_URL;
    else process.env.TURSO_DATABASE_URL = previousUrl;
    if (previousOverride === undefined) delete process.env.BRIEFLINE_DB_URL;
    else process.env.BRIEFLINE_DB_URL = previousOverride;
    if (previousRequire === undefined) delete process.env.BRIEFLINE_REQUIRE_DB_URL;
    else process.env.BRIEFLINE_REQUIRE_DB_URL = previousRequire;
  }
});

// ---------------------------------------------------------------------------
// 2. Data survives a restart
// ---------------------------------------------------------------------------

test('accounts created over HTTP survive closing and reopening the database file', async () => {
  // A real file on disk — the same thing the Docker / Fly.io recipes
  // mount as a volume.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'briefline-persist-'));
  const dbFile = path.join(dir, 'briefline.sqlite');
  const url = `file:${dbFile}`;

  const previousUrl = process.env.TURSO_DATABASE_URL;
  const previousVercel = process.env.VERCEL;
  delete process.env.TURSO_DATABASE_URL;
  delete process.env.VERCEL;

  try {
    // --- First "process": create an account ---------------------------
    await setDatabase(openDatabase(url));
    const app = await createApp();
    const local = await new Promise<Server>((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    const localUrl = `http://127.0.0.1:${(local.address() as AddressInfo).port}`;

    const email = uniqueEmail();
    const signup = await fetch(`${localUrl}/api/auth/signup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Persist User',
        email,
        password: 'persist-pass-123',
        workspaceName: 'Persist WS',
      }),
    });
    assert.equal(signup.status, 201);
    const signupBody = (await signup.json()) as { token: string };

    await new Promise<void>((resolve) => local.close(() => resolve()));
    await closeDb();

    // --- Second "process": the account must still be there ------------
    await setDatabase(openDatabase(url));
    const app2 = await createApp();
    const local2 = await new Promise<Server>((resolve) => {
      const s = app2.listen(0, '127.0.0.1', () => resolve(s));
    });
    const localUrl2 = `http://127.0.0.1:${(local2.address() as AddressInfo).port}`;

    const login = await fetch(`${localUrl2}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password: 'persist-pass-123' }),
    });
    assert.equal(login.status, 200, 'the account did not survive the restart');

    const me = await fetch(`${localUrl2}/api/auth/me`, {
      headers: { Authorization: `Bearer ${signupBody.token}` },
    });
    assert.equal(me.status, 200, 'the session token did not survive the restart');

    await new Promise<void>((resolve) => local2.close(() => resolve()));
  } finally {
    await closeDb();
    // Restore the suite's in-memory database so later tests never touch
    // a file on disk.
    await setDatabase(openDatabase(':memory:'));
    fs.rmSync(dir, { recursive: true, force: true });
    if (previousUrl === undefined) delete process.env.TURSO_DATABASE_URL;
    else process.env.TURSO_DATABASE_URL = previousUrl;
    if (previousVercel !== undefined) process.env.VERCEL = previousVercel;
  }
});

// ---------------------------------------------------------------------------
// 3. Database-backed rate limiter
// ---------------------------------------------------------------------------

test('the database-backed rate limiter blocks once the cap is reached', async () => {
  const { createDatabaseLimiter } = await import('../server/ratelimit.ts');
  const limiter = createDatabaseLimiter({ windowMs: 60_000, max: 3, label: 'test' });

  // A unique client address per run, so the shared counter in the
  // database starts from zero every time.
  const client = `10.0.0.${Math.floor(Math.random() * 200) + 1}`;
  const key = `${client}|/api/auth/login`;

  for (let i = 0; i < 3; i++) {
    const result = await limiter.check(key);
    assert.equal(result.allowed, true, `request ${i + 1} should have been allowed`);
  }
  const blocked = await limiter.check(key);
  assert.equal(blocked.allowed, false, 'the fourth request should be blocked');
  if (!blocked.allowed) {
    assert.ok(blocked.retryAfterSeconds > 0);
    assert.ok(blocked.retryAfterSeconds <= 60);
  }

  // A different client gets its own bucket.
  const other = await limiter.check(`${client}.9|/api/auth/login`);
  assert.equal(other.allowed, true, 'a different client must not be affected');
});

// ---------------------------------------------------------------------------
// 4. Database-backed avatars
// ---------------------------------------------------------------------------

test('avatars round-trip through the database without any blob store', async () => {
  const email = uniqueEmail();
  const signup = await jsonRequest('/api/auth/signup', {
    body: { name: 'Avatar User', email, password: 'avatar-pass-123', workspaceName: 'Avatar WS' },
  });
  assert.equal(signup.status, 201);
  const token = signup.body.token as string;
  const userId = (signup.body.user as { id: string }).id;

  // 1x1 transparent PNG.
  const png =
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
  const upload = await jsonRequest('/api/auth/avatar', {
    body: { avatar: `data:image/png;base64,${png}` },
    token,
  });
  assert.equal(upload.status, 200);

  const fetched = await fetch(`${baseUrl}/api/auth/avatar/${userId}`);
  assert.equal(fetched.status, 200, 'the avatar should be served back');
  assert.equal(fetched.headers.get('content-type'), 'image/png');
  const bytes = Buffer.from(await fetched.arrayBuffer());
  assert.ok(bytes.length > 0, 'the avatar should not be empty');

  // The bytes live in the database, not on disk.
  const row = await (
    await import('../server/db.ts')
  ).getDb().execute({
    sql: 'SELECT mime_type FROM user_avatars WHERE user_id = ?',
    args: [userId],
  });
  assert.equal(row.rows.length, 1, 'the avatar should be stored in user_avatars');
  assert.equal(row.rows[0].mime_type, 'image/png');
});
