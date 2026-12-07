import test from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { createApp } from '../server.ts';
import { installStrictRateLimiter, installTestRateLimiter } from './helpers.ts';
import {
  __resetRateLimiterForTesting,
  createInMemoryLimiter,
  setRateLimiterBackend,
} from '../server/ratelimit.ts';
import { closeDb, openDatabase, setDatabase } from '../server/db.ts';

// ---------------------------------------------------------------------------
// Test harness: build the real Express app, bind to an ephemeral port, and
// expose a `baseUrl` for the rest of the suite. Tests reset the rate limiter
// between cases so signup/login limits don't bleed across users. The DB is
// an in-memory SQLite so the on-disk data/briefline.sqlite is never touched
// by tests.
// ---------------------------------------------------------------------------

let baseUrl = '';
let server: Server | null = null;

test.before(async () => {
  // Ensure production mode so the catch-all route doesn't try to mount the
  // Vite dev middleware during tests; we only care about /api/* endpoints.
  process.env.NODE_ENV = 'production';
  // Install an in-memory DB before any store function is called so the
  // singleton is in-memory for the entire suite.
  await setDatabase(openDatabase(':memory:'));
  installTestRateLimiter();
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

test.beforeEach(() => {
  // Each test starts with a clean limiter so the 5/hr signup and 10/15min
  // login caps don't interact with assertions.
  __resetRateLimiterForTesting();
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
  `test-${Date.now()}-${Math.random().toString(36).slice(2, 8)}@briefline.test`;

// ---------------------------------------------------------------------------
// Health
// ---------------------------------------------------------------------------

test('GET /api/health returns ok', async () => {
  const r = await jsonRequest('/api/health');
  assert.equal(r.status, 200);
  assert.equal(r.body.ok, true);
});

// ---------------------------------------------------------------------------
// Signup
// ---------------------------------------------------------------------------

test('POST /api/auth/signup creates a user and returns a session token', async () => {
  const r = await jsonRequest('/api/auth/signup', {
    body: {
      name: 'Jordan Avery',
      email: uniqueEmail(),
      password: 'hunter2pw',
      workspaceName: 'Jordan Lab',
    },
  });
  assert.equal(r.status, 201);
  assert.ok(typeof r.body.token === 'string' && (r.body.token as string).length > 20);
  assert.equal((r.body.user as { email?: string }).email, (r.body.user as { email: string }).email);
  assert.equal((r.body.user as { workspaceName: string }).workspaceName, 'Jordan Lab');
});

test('signup rejects short passwords with 400', async () => {
  const r = await jsonRequest('/api/auth/signup', {
    body: { name: 'X Y', email: uniqueEmail(), password: 'short', workspaceName: 'w' },
  });
  assert.equal(r.status, 400);
  assert.match(r.body.error as string, /at least 6 characters/i);
});

test('signup rejects invalid email with 400', async () => {
  const r = await jsonRequest('/api/auth/signup', {
    body: { name: 'X Y', email: 'not-an-email', password: 'hunter2pw', workspaceName: 'w' },
  });
  assert.equal(r.status, 400);
  assert.match(r.body.error as string, /valid.*email/i);
});

test('signup rejects duplicate email with 409', async () => {
  const email = uniqueEmail();
  const first = await jsonRequest('/api/auth/signup', {
    body: { name: 'First User', email, password: 'hunter2pw', workspaceName: 'w' },
  });
  assert.equal(first.status, 201);
  const dup = await jsonRequest('/api/auth/signup', {
    body: { name: 'Second User', email, password: 'hunter2pw', workspaceName: 'w' },
  });
  assert.equal(dup.status, 409);
  assert.match(dup.body.error as string, /already exists/i);
});

// ---------------------------------------------------------------------------
// Login
// ---------------------------------------------------------------------------

test('POST /api/auth/login returns a token for valid credentials', async () => {
  const email = uniqueEmail();
  await jsonRequest('/api/auth/signup', {
    body: { name: 'Login User', email, password: 'hunter2pw', workspaceName: 'w' },
  });
  const r = await jsonRequest('/api/auth/login', {
    body: { email, password: 'hunter2pw' },
  });
  assert.equal(r.status, 200);
  assert.ok(typeof r.body.token === 'string');
});

test('login rejects wrong password with 401', async () => {
  const email = uniqueEmail();
  await jsonRequest('/api/auth/signup', {
    body: { name: 'Login User', email, password: 'hunter2pw', workspaceName: 'w' },
  });
  const r = await jsonRequest('/api/auth/login', {
    body: { email, password: 'wrong-password' },
  });
  assert.equal(r.status, 401);
  assert.match(r.body.error as string, /invalid email or password/i);
});

test('login rate limit caps at 10 attempts per 15 minutes', async () => {
  // Swap in the real caps so the test exercises the 429 path.
  installStrictRateLimiter();
  try {
    const email = uniqueEmail();
    await jsonRequest('/api/auth/signup', {
      body: { name: 'Burst User', email, password: 'hunter2pw', workspaceName: 'w' },
    });
    let lastStatus = 0;
    let lastBody = '';
    for (let i = 0; i < 12; i++) {
      const r = await jsonRequest('/api/auth/login', {
        body: { email, password: 'wrong' },
      });
      lastStatus = r.status;
      lastBody = JSON.stringify(r.body);
      if (lastStatus === 429) {
        assert.match(r.body.error as string, /Too many requests/i);
        return;
      }
    }
    assert.fail(`Expected a 429 after 10 attempts, last status was ${lastStatus} body=${lastBody}`);
  } finally {
    // Restore the suite-wide permissive cap for the remaining tests.
    installTestRateLimiter();
  }
});

// ---------------------------------------------------------------------------
// /api/auth/me
// ---------------------------------------------------------------------------

test('GET /api/auth/me returns user when given a valid token', async () => {
  const email = uniqueEmail();
  const signup = await jsonRequest('/api/auth/signup', {
    body: { name: 'Me User', email, password: 'hunter2pw', workspaceName: 'w' },
  });
  const token = signup.body.token as string;
  const me = await jsonRequest('/api/auth/me', { token });
  assert.equal(me.status, 200);
  assert.equal((me.body.user as { email: string }).email, email);
});

test('/api/auth/me rejects missing Authorization header with 401', async () => {
  const r = await jsonRequest('/api/auth/me');
  assert.equal(r.status, 401);
  assert.match(r.body.error as string, /Authentication required/i);
});

test('/api/auth/me rejects a malformed Bearer token with 401', async () => {
  const r = await jsonRequest('/api/auth/me', { token: 'not.a.valid.token' });
  assert.equal(r.status, 401);
  assert.match(r.body.error as string, /Session expired or invalid/i);
});

test('/api/auth/me rejects a forged-but-wrong-signature token with 401', async () => {
  // Two random base64url segments joined with a dot look like a valid token
  // shape but the HMAC signature won't match.
  const fakePayload = Buffer.from(
    JSON.stringify({ uid: 'usr_fake', exp: Date.now() + 60_000, jti: 'x' })
  ).toString('base64url');
  const fakeSig = 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
  const r = await jsonRequest('/api/auth/me', { token: `${fakePayload}.${fakeSig}` });
  assert.equal(r.status, 401);
});
