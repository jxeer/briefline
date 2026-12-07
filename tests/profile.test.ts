import test from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { createApp } from '../server.ts';
import { installTestRateLimiter } from './helpers.ts';
import { __resetRateLimiterForTesting } from '../server/ratelimit.ts';
import { closeDb, openDatabase, setDatabase } from '../server/db.ts';

// ---------------------------------------------------------------------------
// Harness: ephemeral Express app + in-memory DB + rate-limiter reset.
// ---------------------------------------------------------------------------

let baseUrl = '';
let server: Server | null = null;

test.before(async () => {
  process.env.NODE_ENV = 'production';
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

test.beforeEach(() => __resetRateLimiterForTesting());

async function jsonRequest(
  path: string,
  init?: { method?: string; body?: unknown; token?: string; rawQuery?: string }
): Promise<{ status: number; body: Record<string, unknown> }> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (init?.token) headers.Authorization = `Bearer ${init.token}`;
  const url = `${baseUrl}${path}${init?.rawQuery ? `?${init.rawQuery}` : ''}`;
  const method = init?.method ?? (init?.body ? 'POST' : 'GET');
  const res = await fetch(url, {
    method,
    headers,
    body: init?.body ? JSON.stringify(init.body) : undefined,
  });
  const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  return { status: res.status, body };
}

const uniqueEmail = () =>
  `t-${Date.now()}-${Math.random().toString(36).slice(2, 8)}@briefline.test`;

async function signUp(
  name: string,
  password = 'hunter2pw'
): Promise<{ token: string; email: string; workspaceId: string }> {
  const email = uniqueEmail();
  const r = await jsonRequest('/api/auth/signup', {
    body: { name, email, password, workspaceName: `${name} WS` },
  });
  assert.equal(r.status, 201);
  const list = await jsonRequest('/api/workspaces', { token: r.body.token as string });
  assert.equal(list.status, 200);
  return {
    token: r.body.token as string,
    email,
    workspaceId: (list.body.workspaces as Array<{ id: string }>)[0].id,
  };
}

// ---------------------------------------------------------------------------
// B.1 — PATCH /api/auth/me
// ---------------------------------------------------------------------------

test('PATCH /api/auth/me updates the user\'s name', async () => {
  const su = await signUp('Original Name');
  const r = await jsonRequest('/api/auth/me', {
    method: 'PATCH',
    token: su.token,
    body: { name: 'Renamed Person' },
  });
  assert.equal(r.status, 200);
  assert.equal((r.body.user as { name: string }).name, 'Renamed Person');
});

test('PATCH /api/auth/me updates email when current password is provided', async () => {
  const su = await signUp('Alice');
  const newEmail = uniqueEmail();
  const r = await jsonRequest('/api/auth/me', {
    method: 'PATCH',
    token: su.token,
    body: { email: newEmail, currentPassword: 'hunter2pw' },
  });
  assert.equal(r.status, 200);
  assert.equal((r.body.user as { email: string }).email, newEmail);
});

test('PATCH /api/auth/me rejects email change without current password', async () => {
  const su = await signUp('Bob');
  const r = await jsonRequest('/api/auth/me', {
    method: 'PATCH',
    token: su.token,
    body: { email: uniqueEmail() },
  });
  assert.equal(r.status, 400);
  assert.match(r.body.error as string, /Current password is required/i);
});

test('PATCH /api/auth/me rejects email change with wrong password', async () => {
  const su = await signUp('Carol');
  const r = await jsonRequest('/api/auth/me', {
    method: 'PATCH',
    token: su.token,
    body: { email: uniqueEmail(), currentPassword: 'wrong-password' },
  });
  assert.equal(r.status, 400);
  assert.match(r.body.error as string, /Current password is required/i);
});

// ---------------------------------------------------------------------------
// B.2 — POST /api/auth/change-password
// ---------------------------------------------------------------------------

test('POST /api/auth/change-password succeeds with correct current password', async () => {
  const su = await signUp('Dave');
  const r = await jsonRequest('/api/auth/change-password', {
    token: su.token,
    body: { currentPassword: 'hunter2pw', newPassword: 'newSecret1' },
  });
  assert.equal(r.status, 200);
  // Old password no longer logs in.
  const bad = await jsonRequest('/api/auth/login', {
    body: { email: su.email, password: 'hunter2pw' },
  });
  assert.equal(bad.status, 401);
  // New password works.
  const good = await jsonRequest('/api/auth/login', {
    body: { email: su.email, password: 'newSecret1' },
  });
  assert.equal(good.status, 200);
});

test('POST /api/auth/change-password rejects wrong current password', async () => {
  const su = await signUp('Eve');
  const r = await jsonRequest('/api/auth/change-password', {
    token: su.token,
    body: { currentPassword: 'wrong-password', newPassword: 'whatever6' },
  });
  assert.equal(r.status, 400);
  assert.match(r.body.error as string, /incorrect/i);
});

test('POST /api/auth/change-password rejects short new password', async () => {
  const su = await signUp('Frank');
  const r = await jsonRequest('/api/auth/change-password', {
    token: su.token,
    body: { currentPassword: 'hunter2pw', newPassword: 'short' },
  });
  assert.equal(r.status, 400);
  assert.match(r.body.error as string, /at least 6 characters/i);
});

// ---------------------------------------------------------------------------
// B.3 — DELETE /api/auth/me
// ---------------------------------------------------------------------------

test('DELETE /api/auth/me requires confirm=DELETE', async () => {
  const su = await signUp('Grace');
  const r = await jsonRequest('/api/auth/me', {
    method: 'DELETE',
    token: su.token,
  });
  assert.equal(r.status, 400);
  // User still exists.
  const me = await jsonRequest('/api/auth/me', { token: su.token });
  assert.equal(me.status, 200);
});

test('DELETE /api/auth/me deletes user and their sole-Owner workspace', async () => {
  const su = await signUp('Heidi');
  const r = await jsonRequest('/api/auth/me', {
    method: 'DELETE',
    token: su.token,
    body: { confirm: 'DELETE' },
  });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.deletedWorkspaces, [su.workspaceId]);
  // Token no longer valid (user deleted -> findUserById returns undefined -> 401).
  const me = await jsonRequest('/api/auth/me', { token: su.token });
  assert.equal(me.status, 401);
});

// ---------------------------------------------------------------------------
// B.4 — PATCH /api/workspaces/:id
// ---------------------------------------------------------------------------

test('PATCH /api/workspaces/:id renames a workspace the user owns', async () => {
  const su = await signUp('Ivan');
  const r = await jsonRequest(`/api/workspaces/${su.workspaceId}`, {
    method: 'PATCH',
    token: su.token,
    body: { name: 'Renamed Workspace' },
  });
  assert.equal(r.status, 200);
  assert.equal(r.body.name, 'Renamed Workspace');
  // /api/workspaces reflects the new name.
  const list = await jsonRequest('/api/workspaces', { token: su.token });
  const found = (list.body.workspaces as Array<{ id: string; name: string }>).find(
    (w) => w.id === su.workspaceId
  );
  assert.ok(found && found.name === 'Renamed Workspace');
});

test('PATCH /api/workspaces/:id returns 404 for a non-member workspace', async () => {
  const owner = await signUp('Judy');
  const other = await signUp('Karen');
  const r = await jsonRequest(`/api/workspaces/${owner.workspaceId}`, {
    method: 'PATCH',
    token: other.token,
    body: { name: 'Hijacked' },
  });
  assert.equal(r.status, 404);
});

// ---------------------------------------------------------------------------
// B.5 — DELETE /api/workspaces/:id
// ---------------------------------------------------------------------------

test('DELETE /api/workspaces/:id removes the workspace and its data', async () => {
  const su = await signUp('Liam');
  // Save a meeting so we can confirm cascade.
  const saved = await jsonRequest('/api/meetings', {
    token: su.token,
    body: {
      title: 'Soon To Be Deleted',
      meetingDate: '2026-12-07',
      rawNotes: 'gone soon',
      summary: '',
      parserMode: 'rules',
      status: 'draft',
      actionItems: [],
    },
  });
  assert.equal(saved.status, 200);

  const del = await jsonRequest(`/api/workspaces/${su.workspaceId}`, {
    method: 'DELETE',
    token: su.token,
    body: { confirm: 'DELETE' },
  });
  assert.equal(del.status, 200);

  // /api/workspaces no longer includes it.
  const list = await jsonRequest('/api/workspaces', { token: su.token });
  const ids = (list.body.workspaces as Array<{ id: string }>).map((w) => w.id);
  assert.ok(!ids.includes(su.workspaceId));

  // /api/meetings with the deleted workspace via ?workspace= returns 403 (no membership).
  const getGone = await jsonRequest('/api/meetings', {
    token: su.token,
    rawQuery: `workspace=${su.workspaceId}`,
  });
  assert.equal(getGone.status, 403);
});

test('DELETE /api/workspaces/:id returns 403 if confirm is missing', async () => {
  const su = await signUp('Mia');
  const r = await jsonRequest(`/api/workspaces/${su.workspaceId}`, {
    method: 'DELETE',
    token: su.token,
  });
  assert.equal(r.status, 400);
});

// ---------------------------------------------------------------------------
// Bonus — POST /api/workspaces creates a new workspace for the caller.
// ---------------------------------------------------------------------------

test('POST /api/workspaces creates a new workspace with role=owner', async () => {
  const su = await signUp('Noah');
  const r = await jsonRequest('/api/workspaces', {
    token: su.token,
    body: { name: 'Brand New WS' },
  });
  assert.equal(r.status, 201);
  assert.equal((r.body.workspace as { name: string }).name, 'Brand New WS');
  assert.equal((r.body.workspace as { role: string }).role, 'owner');

  // The new workspace shows up in /api/workspaces.
  const list = await jsonRequest('/api/workspaces', { token: su.token });
  const names = (list.body.workspaces as Array<{ name: string }>).map((w) => w.name);
  assert.ok(names.includes('Brand New WS'));
});
