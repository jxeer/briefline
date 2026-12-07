import test from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { createApp } from '../server.ts';
import { installTestRateLimiter } from './helpers.ts';
import { __resetRateLimiterForTesting } from '../server/ratelimit.ts';
import { closeDb, openDatabase, setDatabase } from '../server/db.ts';

// ---------------------------------------------------------------------------
// Same harness as auth.test.ts: ephemeral Express app, in-memory DB,
// rate-limiter reset between tests.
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
  const res = await fetch(url, {
    method: init?.method ?? (init?.body ? 'POST' : 'GET'),
    headers,
    body: init?.body ? JSON.stringify(init.body) : undefined,
  });
  const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  return { status: res.status, body };
}

const uniqueEmail = () =>
  `test-${Date.now()}-${Math.random().toString(36).slice(2, 8)}@briefline.test`;

interface SignedUp {
  token: string;
  userId: string;
  workspaceId: string;
}

async function signUp(name: string): Promise<SignedUp> {
  const r = await jsonRequest('/api/auth/signup', {
    body: {
      name,
      email: uniqueEmail(),
      password: 'hunter2pw',
      workspaceName: `${name} Workspace`,
    },
  });
  assert.equal(r.status, 201, JSON.stringify(r));
  return {
    token: r.body.token as string,
    userId: (r.body.user as { id: string }).id,
    workspaceId: '', // resolved via /api/workspaces below
  };
}

async function getWorkspaces(token: string): Promise<Array<{ id: string; name: string; role: string }>> {
  const r = await jsonRequest('/api/workspaces', { token });
  assert.equal(r.status, 200);
  return r.body.workspaces as Array<{ id: string; name: string; role: string }>;
}

// ---------------------------------------------------------------------------
// Workspace discovery
// ---------------------------------------------------------------------------

test('signup creates exactly one workspace with role=owner', async () => {
  const su = await signUp('Alice');
  const workspaces = await getWorkspaces(su.token);
  assert.equal(workspaces.length, 1);
  assert.equal(workspaces[0].role, 'owner');
  assert.equal(workspaces[0].name, 'Alice Workspace');
});

// ---------------------------------------------------------------------------
// Default-workspace fallback
// ---------------------------------------------------------------------------

test('workspace-scoped routes fall back to the user\'s default workspace', async () => {
  const su = await signUp('Bob');
  const attendees = await jsonRequest('/api/attendees', { token: su.token });
  assert.equal(attendees.status, 200);
  // Seeded workspace has 4 attendees (the user + 3 sample contacts).
  const seeded = attendees.body.attendees as Array<{ name: string }>;
  assert.equal(seeded.length, 4);
});

// ---------------------------------------------------------------------------
// Cross-workspace isolation
// ---------------------------------------------------------------------------

test('user A cannot read user B\'s attendees via ?workspace= override', async () => {
  const a = await signUp('Carol');
  const b = await signUp('Dave');
  const aWorkspaces = await getWorkspaces(a.token);
  const bWorkspaces = await getWorkspaces(b.token);
  const aWorkspaceId = aWorkspaces[0].id;
  const bWorkspaceId = bWorkspaces[0].id;

  // Add a unique attendee to A's workspace.
  const added = await jsonRequest('/api/attendees', {
    token: a.token,
    body: { name: 'Carol Exclusive', email: 'c-exclusive@example.com', slackHandle: '', role: 'Test' },
  });
  assert.equal(added.status, 201);

  // A can see it via their default workspace.
  const aList = await jsonRequest('/api/attendees', { token: a.token });
  const aNames = (aList.body.attendees as Array<{ name: string }>).map((x) => x.name);
  assert.ok(aNames.includes('Carol Exclusive'));

  // B trying to access A's workspace via ?workspace= gets 403.
  const stolen = await jsonRequest('/api/attendees', {
    token: b.token,
    rawQuery: `workspace=${aWorkspaceId}`,
  });
  assert.equal(stolen.status, 403);

  // And B's own list does NOT include Carol Exclusive.
  const bList = await jsonRequest('/api/attendees', { token: b.token });
  const bNames = (bList.body.attendees as Array<{ name: string }>).map((x) => x.name);
  assert.ok(!bNames.includes('Carol Exclusive'));

  // Sanity: A trying to access B's workspace also gets 403.
  const reverse = await jsonRequest('/api/attendees', {
    token: a.token,
    rawQuery: `workspace=${bWorkspaceId}`,
  });
  assert.equal(reverse.status, 403);
});

test('meetings are scoped to the active workspace', async () => {
  const a = await signUp('Eve');
  const b = await signUp('Frank');
  // A creates a meeting.
  const m = await jsonRequest('/api/meetings', {
    token: a.token,
    body: {
      title: 'Eve Private Sync',
      meetingDate: '2026-12-07',
      rawNotes: 'private',
      summary: 'private',
      parserMode: 'rules',
      status: 'draft',
      actionItems: [],
    },
  });
  assert.equal(m.status, 200);

  // B's meetings list is empty (only the seeded one from signup).
  const bList = await jsonRequest('/api/meetings', { token: b.token });
  const titles = (bList.body.meetings as Array<{ title: string }>).map((x) => x.title);
  assert.ok(!titles.includes('Eve Private Sync'));
});

// ---------------------------------------------------------------------------
// Members endpoint (Phase A.9)
// ---------------------------------------------------------------------------

test('GET /api/workspaces lists id, name, and role for each membership', async () => {
  const su = await signUp('Grace');
  const workspaces = await getWorkspaces(su.token);
  for (const w of workspaces) {
    assert.ok(typeof w.id === 'string' && w.id.length > 0);
    assert.ok(typeof w.name === 'string' && w.name.length > 0);
    assert.ok(['owner', 'admin', 'member'].includes(w.role));
  }
});
