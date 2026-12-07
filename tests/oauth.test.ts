import test from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { createApp } from '../server.ts';
import { installTestRateLimiter } from './helpers.ts';
import { __resetRateLimiterForTesting } from '../server/ratelimit.ts';
import { closeDb, openDatabase, setDatabase } from '../server/db.ts';
import {
  buildGoogleAuthUrl,
  consumeOAuthState,
  createOAuthState,
  exchangeGoogleCode,
  getGoogleOAuthConfig,
  isGoogleOAuthEnabled,
} from '../server/oauth.ts';

// ---------------------------------------------------------------------------
// Harness
// ---------------------------------------------------------------------------

let baseUrl = '';
let server: Server | null = null;

test.before(async () => {
  process.env.NODE_ENV = 'production';
  // Explicitly unset Google config so the "not configured" tests pass.
  delete process.env.GOOGLE_CLIENT_ID;
  delete process.env.GOOGLE_CLIENT_SECRET;
  delete process.env.GOOGLE_REDIRECT_URI;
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
  delete process.env.GOOGLE_CLIENT_ID;
  delete process.env.GOOGLE_CLIENT_SECRET;
});

test.beforeEach(() => __resetRateLimiterForTesting());

async function jsonRequest(
  path: string,
  init?: { method?: string; body?: unknown; token?: string; redirect?: 'manual' }
): Promise<{ status: number; body: Record<string, unknown>; location?: string }> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (init?.token) headers.Authorization = `Bearer ${init.token}`;
  const res = await fetch(`${baseUrl}${path}`, {
    method: init?.method ?? (init?.body ? 'POST' : 'GET'),
    headers,
    body: init?.body ? JSON.stringify(init.body) : undefined,
    redirect: init?.redirect ?? 'follow',
  });
  const location = res.headers.get('location') ?? undefined;
  const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  return { status: res.status, body, location };
}

// ---------------------------------------------------------------------------
// Config helpers
// ---------------------------------------------------------------------------

test('isGoogleOAuthEnabled is false when env vars are absent', () => {
  delete process.env.GOOGLE_CLIENT_ID;
  delete process.env.GOOGLE_CLIENT_SECRET;
  assert.equal(isGoogleOAuthEnabled(), false);
});

test('isGoogleOAuthEnabled is true when both env vars are set', () => {
  process.env.GOOGLE_CLIENT_ID = 'fake-client-id';
  process.env.GOOGLE_CLIENT_SECRET = 'fake-client-secret';
  assert.equal(isGoogleOAuthEnabled(), true);
  // Restore for downstream tests.
  delete process.env.GOOGLE_CLIENT_ID;
  delete process.env.GOOGLE_CLIENT_SECRET;
});

test('getGoogleOAuthConfig derives redirectUri from APP_URL', () => {
  process.env.GOOGLE_CLIENT_ID = 'cid';
  process.env.GOOGLE_CLIENT_SECRET = 'csecret';
  process.env.APP_URL = 'https://briefline.example.com';
  delete process.env.GOOGLE_REDIRECT_URI;
  const cfg = getGoogleOAuthConfig();
  assert.equal(cfg?.redirectUri, 'https://briefline.example.com/api/auth/oauth/google/callback');
  // Cleanup.
  delete process.env.GOOGLE_CLIENT_ID;
  delete process.env.GOOGLE_CLIENT_SECRET;
});

// ---------------------------------------------------------------------------
// State tokens
// ---------------------------------------------------------------------------

test('createOAuthState + consumeOAuthState round-trip', () => {
  // State tokens are stateless (HMAC-signed JWT-like payloads). The same
  // token verifies successfully until its 10-minute expiry — there is no
  // one-shot server-side tracking, which is intentional so the flow works
  // on serverless runtimes without shared state storage.
  const s = createOAuthState();
  assert.equal(typeof s, 'string');
  // Wire format: base64url(payload).base64url(hmac) — payload has nonce
  // (22 base64url chars) + JSON wrapping; hmac is 43 chars. Total > 60.
  assert.ok(s.length > 60, `unexpectedly short state: ${s.length} chars`);
  assert.match(s, /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
  assert.equal(consumeOAuthState(s), true);
  // Stateless tokens stay valid until expiry, not one-shot.
  assert.equal(consumeOAuthState(s), true);
});

test('consumeOAuthState rejects unknown / malformed tokens', () => {
  assert.equal(consumeOAuthState('not-a-real-state-token'), false);
  // Wrong signature: valid base64url payload, garbage signature.
  const payload = Buffer.from(
    JSON.stringify({ nonce: 'x', exp: Date.now() + 60_000 })
  ).toString('base64url');
  assert.equal(consumeOAuthState(`${payload}.AAAA`), false);
});

// ---------------------------------------------------------------------------
// Auth URL builder
// ---------------------------------------------------------------------------

test('buildGoogleAuthUrl embeds client_id, redirect_uri, scope, and state', () => {
  const url = buildGoogleAuthUrl(
    { clientId: 'cid', redirectUri: 'https://example.com/callback' },
    'state-xyz'
  );
  const parsed = new URL(url);
  assert.equal(parsed.origin, 'https://accounts.google.com');
  assert.equal(parsed.searchParams.get('client_id'), 'cid');
  assert.equal(parsed.searchParams.get('redirect_uri'), 'https://example.com/callback');
  // buildGoogleAuthUrl is a thin wrapper — it passes the state verbatim.
  assert.equal(parsed.searchParams.get('state'), 'state-xyz');
  assert.equal(parsed.searchParams.get('response_type'), 'code');
  assert.match(parsed.searchParams.get('scope') ?? '', /openid/);
});

// ---------------------------------------------------------------------------
// Routes — disabled config
// ---------------------------------------------------------------------------

test('GET /api/auth/oauth/google/start returns 503 when OAuth is not configured', async () => {
  delete process.env.GOOGLE_CLIENT_ID;
  delete process.env.GOOGLE_CLIENT_SECRET;
  const r = await jsonRequest('/api/auth/oauth/google/start');
  assert.equal(r.status, 503);
});

test('GET /api/auth/oauth/providers reports google=false when unconfigured', async () => {
  delete process.env.GOOGLE_CLIENT_ID;
  delete process.env.GOOGLE_CLIENT_SECRET;
  const r = await jsonRequest('/api/auth/oauth/providers');
  assert.equal(r.status, 200);
  assert.equal(r.body.google, false);
});

test('GET /api/auth/oauth/providers reports google=true when configured', async () => {
  process.env.GOOGLE_CLIENT_ID = 'cid';
  process.env.GOOGLE_CLIENT_SECRET = 'csecret';
  const r = await jsonRequest('/api/auth/oauth/providers');
  assert.equal(r.body.google, true);
  delete process.env.GOOGLE_CLIENT_ID;
  delete process.env.GOOGLE_CLIENT_SECRET;
});

// ---------------------------------------------------------------------------
// Routes — configured config
// ---------------------------------------------------------------------------

test('GET /api/auth/oauth/google/start redirects to accounts.google.com when configured', async () => {
  process.env.GOOGLE_CLIENT_ID = 'cid';
  process.env.GOOGLE_CLIENT_SECRET = 'csecret';
  process.env.APP_URL = 'http://localhost:3000';
  delete process.env.GOOGLE_REDIRECT_URI;

  const res = await fetch(`${baseUrl}/api/auth/oauth/google/start`, {
    redirect: 'manual',
  });
  assert.equal(res.status, 302);
  const location = res.headers.get('location') ?? '';
  assert.match(location, /^https:\/\/accounts\.google\.com\//);
  const parsed = new URL(location);
  assert.equal(parsed.searchParams.get('client_id'), 'cid');
  const stateParam = parsed.searchParams.get('state') ?? '';
  // Stateless HMAC-signed state is base64url(payload).base64url(hmac);
  // both parts are 43 base64url chars (the HMAC), the payload a bit less
  // since JSON serializes compactly. Total > 60.
  assert.match(stateParam, /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
  assert.ok(stateParam.length > 60);

  delete process.env.GOOGLE_CLIENT_ID;
  delete process.env.GOOGLE_CLIENT_SECRET;
});

test('GET /api/auth/oauth/google/callback with no state redirects with oauth_error', async () => {
  process.env.GOOGLE_CLIENT_ID = 'cid';
  process.env.GOOGLE_CLIENT_SECRET = 'csecret';
  const res = await fetch(
    `${baseUrl}/api/auth/oauth/google/callback?code=fake-code&state=invalid`,
    { redirect: 'manual' }
  );
  assert.equal(res.status, 302);
  const location = res.headers.get('location') ?? '';
  assert.match(location, /oauth_error=/);
  delete process.env.GOOGLE_CLIENT_ID;
  delete process.env.GOOGLE_CLIENT_SECRET;
});

test('GET /api/auth/oauth/google/callback with no params redirects with oauth_error', async () => {
  process.env.GOOGLE_CLIENT_ID = 'cid';
  process.env.GOOGLE_CLIENT_SECRET = 'csecret';
  const res = await fetch(`${baseUrl}/api/auth/oauth/google/callback`, {
    redirect: 'manual',
  });
  assert.equal(res.status, 302);
  const location = res.headers.get('location') ?? '';
  assert.match(location, /oauth_error=invalid_state/);
  delete process.env.GOOGLE_CLIENT_ID;
  delete process.env.GOOGLE_CLIENT_SECRET;
});

// ---------------------------------------------------------------------------
// exchangeGoogleCode
// ---------------------------------------------------------------------------

test('exchangeGoogleCode surfaces a clear error on HTTP failure', async () => {
  await assert.rejects(
    () =>
      exchangeGoogleCode('any-code', {
        clientId: 'cid',
        clientSecret: 'csecret',
        redirectUri: 'https://example.com/cb',
      }),
    (err: Error) => /Google token exchange failed/i.test(err.message)
  );
});

test('exchangeGoogleCode rejects when Google returns no email', async () => {
  // Stub fetch to return a fake token but empty userinfo.
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: unknown) => {
    const url = typeof input === 'string' ? input : (input as URL).toString();
    if (url.includes('/token')) {
      return new Response(JSON.stringify({ access_token: 'fake-token' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    if (url.includes('/userinfo')) {
      return new Response(JSON.stringify({}), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    return originalFetch(input as never);
  }) as typeof fetch;

  try {
    await assert.rejects(
      () =>
        exchangeGoogleCode('any-code', {
          clientId: 'cid',
          clientSecret: 'csecret',
          redirectUri: 'https://example.com/cb',
        }),
      (err: Error) => /no email/i.test(err.message)
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});
