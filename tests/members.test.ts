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
  `t-${Date.now()}-${Math.random().toString(36).slice(2, 8)}@briefline.test`;

interface SignedUp {
  token: string;
  email: string;
  workspaceId: string;
}

async function signUp(name: string, workspaceName?: string): Promise<SignedUp> {
  const email = uniqueEmail();
  const r = await jsonRequest('/api/auth/signup', {
    body: { name, email, password: 'hunter2pw', workspaceName: workspaceName ?? `${name} WS` },
  });
  assert.equal(r.status, 201);
  const list = await jsonRequest('/api/workspaces', { token: r.body.token as string });
  return {
    token: r.body.token as string,
    email,
    workspaceId: (list.body.workspaces as Array<{ id: string }>)[0].id,
  };
}

// ---------------------------------------------------------------------------
// C.1 — list members
// ---------------------------------------------------------------------------

test('GET /api/workspaces/:id/members returns the Owner after signup', async () => {
  const su = await signUp('Owner Alice');
  const r = await jsonRequest(`/api/workspaces/${su.workspaceId}/members`, {
    token: su.token,
  });
  assert.equal(r.status, 200);
  const members = r.body.members as Array<{ role: string; name: string }>;
  assert.equal(members.length, 1);
  assert.equal(members[0].role, 'owner');
  assert.equal(members[0].name, 'Owner Alice');
});

test('GET /api/workspaces/:id/members returns 404 for a non-member', async () => {
  const owner = await signUp('Owner');
  const stranger = await signUp('Stranger');
  const r = await jsonRequest(`/api/workspaces/${owner.workspaceId}/members`, {
    token: stranger.token,
  });
  assert.equal(r.status, 404);
});

// ---------------------------------------------------------------------------
// C.2 — create invite
// ---------------------------------------------------------------------------

test('POST /api/workspaces/:id/invites returns a 43-char base64url token', async () => {
  const owner = await signUp('Invite Maker');
  const r = await jsonRequest(`/api/workspaces/${owner.workspaceId}/invites`, {
    method: "POST",
    token: owner.token,
  });
  assert.equal(r.status, 201);
  const invite = r.body.invite as {
    token: string;
    workspaceName: string;
    invitedRole: string;
    inviterName: string;
    expiresAt: string;
  };
  assert.equal(typeof invite.token, 'string');
  // 32 random bytes -> 43 base64url characters (no padding).
  assert.equal(invite.token.length, 43);
  assert.match(invite.token, /^[A-Za-z0-9_-]+$/);
  assert.equal(invite.workspaceName, 'Invite Maker WS');
  assert.equal(invite.invitedRole, 'member');
  assert.equal(invite.inviterName, 'Invite Maker');
  // expiresAt is roughly 7 days from now.
  const ttl = new Date(invite.expiresAt).getTime() - Date.now();
  assert.ok(ttl > 6.9 * 24 * 60 * 60 * 1000 && ttl < 7.1 * 24 * 60 * 60 * 1000);
});

test('POST /api/workspaces/:id/invites rejects non-Owner/Admin callers with 400', async () => {
  // A Member (not Owner/Admin) of a workspace should be blocked. To set up
  // this we use the Owner to create an invite and the invitee redeems it.
  const owner = await signUp('Owner');
  const inviteRes = await jsonRequest(`/api/workspaces/${owner.workspaceId}/invites`, {
    method: "POST",
    token: owner.token,
  });
  const token = (inviteRes.body.invite as { token: string }).token;
  const invitee = await signUp('Fresh User');
  await jsonRequest(`/api/invites/${token}/redeem`, {
    method: "POST", token: invitee.token });

  // Now the invitee is a Member — try to create another invite.
  const r = await jsonRequest(`/api/workspaces/${owner.workspaceId}/invites`, {
    method: "POST",
    token: invitee.token,
  });
  assert.equal(r.status, 400);
  assert.match(r.body.error as string, /Owners or Admins/i);
});

// ---------------------------------------------------------------------------
// C.3 — public preview
// ---------------------------------------------------------------------------

test('GET /api/invites/:token works without auth', async () => {
  const owner = await signUp('Public Preview');
  const inviteRes = await jsonRequest(`/api/workspaces/${owner.workspaceId}/invites`, {
    method: "POST",
    token: owner.token,
  });
  const token = (inviteRes.body.invite as { token: string }).token;

  // No Authorization header.
  const r = await jsonRequest(`/api/invites/${token}`);
  assert.equal(r.status, 200);
  const invite = r.body.invite as {
    workspaceName: string;
    inviterName: string;
    invitedRole: string;
    status: string;
  };
  assert.equal(invite.workspaceName, 'Public Preview WS');
  assert.equal(invite.inviterName, 'Public Preview');
  assert.equal(invite.invitedRole, 'member');
  assert.equal(invite.status, 'active');
});

test('GET /api/invites/:token returns 404 for unknown tokens', async () => {
  const r = await jsonRequest('/api/invites/not-a-real-token');
  assert.equal(r.status, 404);
});

// ---------------------------------------------------------------------------
// C.4 — redeem
// ---------------------------------------------------------------------------

test('POST /api/invites/:token/redeem makes the redeemer a member', async () => {
  const owner = await signUp('Redeemer Owner');
  const inviteRes = await jsonRequest(`/api/workspaces/${owner.workspaceId}/invites`, {
    method: "POST",
    token: owner.token,
  });
  const token = (inviteRes.body.invite as { token: string }).token;

  const invitee = await signUp('Redeemer Person');
  const redeem = await jsonRequest(`/api/invites/${token}/redeem`, {
    method: "POST",
    token: invitee.token,
  });
  assert.equal(redeem.status, 200);
  assert.equal(redeem.body.workspaceId, owner.workspaceId);
  assert.equal(redeem.body.role, 'member');

  // Owner now sees two members.
  const list = await jsonRequest(`/api/workspaces/${owner.workspaceId}/members`, {
    token: owner.token,
  });
  const members = list.body.members as Array<{ name: string; role: string }>;
  assert.equal(members.length, 2);
  const found = members.find((m) => m.name === 'Redeemer Person');
  assert.ok(found && found.role === 'member');

  // The workspace now shows up in the invitee's /api/workspaces.
  const wsList = await jsonRequest('/api/workspaces', { token: invitee.token });
  const ids = (wsList.body.workspaces as Array<{ id: string }>).map((w) => w.id);
  assert.ok(ids.includes(owner.workspaceId));
});

test('Redeeming the same token twice returns 410', async () => {
  const owner = await signUp('Consumed Owner');
  const inviteRes = await jsonRequest(`/api/workspaces/${owner.workspaceId}/invites`, {
    method: "POST",
    token: owner.token,
  });
  const token = (inviteRes.body.invite as { token: string }).token;

  const invitee1 = await signUp('First Invitee');
  const first = await jsonRequest(`/api/invites/${token}/redeem`, {
    method: "POST", token: invitee1.token });
  assert.equal(first.status, 200);

  const invitee2 = await signUp('Second Invitee');
  const second = await jsonRequest(`/api/invites/${token}/redeem`, {
    method: "POST", token: invitee2.token });
  assert.equal(second.status, 410);
  assert.match(second.body.error as string, /already used/i);
});

test('Redeeming while already a member returns 409', async () => {
  const owner = await signUp('Owner Dup');
  const inviteRes = await jsonRequest(`/api/workspaces/${owner.workspaceId}/invites`, {
    method: "POST",
    token: owner.token,
  });
  const token = (inviteRes.body.invite as { token: string }).token;

  const invitee = await signUp('Invitee Dup');
  const first = await jsonRequest(`/api/invites/${token}/redeem`, {
    method: "POST", token: invitee.token });
  assert.equal(first.status, 200);

  // Issue a new invite, then have the same user redeem again.
  const invite2 = await jsonRequest(`/api/workspaces/${owner.workspaceId}/invites`, {
    method: "POST",
    token: owner.token,
  });
  const token2 = (invite2.body.invite as { token: string }).token;
  const second = await jsonRequest(`/api/invites/${token2}/redeem`, {
    method: "POST", token: invitee.token });
  assert.equal(second.status, 409);
  assert.match(second.body.error as string, /already a member/i);
});

// ---------------------------------------------------------------------------
// C.5 — change member role + last-Owner guard
// ---------------------------------------------------------------------------

test('PATCH /api/workspaces/:id/members/:userId promotes a member to admin', async () => {
  const owner = await signUp('Promoter');
  const inviteRes = await jsonRequest(`/api/workspaces/${owner.workspaceId}/invites`, {
    method: "POST",
    token: owner.token,
  });
  const token = (inviteRes.body.invite as { token: string }).token;
  const member = await signUp('New Member');
  await jsonRequest(`/api/invites/${token}/redeem`, {
    method: "POST", token: member.token });

  const r = await jsonRequest(
    `/api/workspaces/${owner.workspaceId}/members/${(await getUserId(member.token))}`,
    {
      method: 'PATCH',
      token: owner.token,
      body: { role: 'admin' },
    }
  );
  assert.equal(r.status, 200);

  // Verify by listing members.
  const list = await jsonRequest(`/api/workspaces/${owner.workspaceId}/members`, {
    token: owner.token,
  });
  const updated = (list.body.members as Array<{ name: string; role: string }>).find(
    (m) => m.name === 'New Member'
  );
  assert.ok(updated && updated.role === 'admin');
});

test('Last-Owner guard prevents the Owner from demoting themselves', async () => {
  const owner = await signUp('Lone Owner');
  const userId = await getUserId(owner.token);
  const r = await jsonRequest(
    `/api/workspaces/${owner.workspaceId}/members/${userId}`,
    {
      method: 'PATCH',
      token: owner.token,
      body: { role: 'member' },
    }
  );
  assert.equal(r.status, 400);
  assert.match(r.body.error as string, /last Owner/i);
});

test('Owner role change requires Owner (Member gets 403)', async () => {
  const owner = await signUp('Two Owner One');
  const inviteRes = await jsonRequest(`/api/workspaces/${owner.workspaceId}/invites`, {
    method: "POST",
    token: owner.token,
  });
  const token = (inviteRes.body.invite as { token: string }).token;
  const member = await signUp('Plain Member');
  await jsonRequest(`/api/invites/${token}/redeem`, {
    method: "POST", token: member.token });
  const targetUserId = await getUserId(member.token);

  const r = await jsonRequest(
    `/api/workspaces/${owner.workspaceId}/members/${targetUserId}`,
    {
      method: 'PATCH',
      token: member.token,
      body: { role: 'admin' },
    }
  );
  assert.equal(r.status, 403);
});

// ---------------------------------------------------------------------------
// C.6 — remove member + last-Owner guard
// ---------------------------------------------------------------------------

test('DELETE /api/workspaces/:id/members/:userId removes the target', async () => {
  const owner = await signUp('Remover');
  const inviteRes = await jsonRequest(`/api/workspaces/${owner.workspaceId}/invites`, {
    method: "POST",
    token: owner.token,
  });
  const token = (inviteRes.body.invite as { token: string }).token;
  const member = await signUp('Removable');
  await jsonRequest(`/api/invites/${token}/redeem`, {
    method: "POST", token: member.token });
  const memberUserId = await getUserId(member.token);

  const del = await jsonRequest(
    `/api/workspaces/${owner.workspaceId}/members/${memberUserId}`,
    { method: 'DELETE', token: owner.token }
  );
  assert.equal(del.status, 200);

  // Member no longer sees the workspace in /api/workspaces.
  const wsList = await jsonRequest('/api/workspaces', { token: member.token });
  const ids = (wsList.body.workspaces as Array<{ id: string }>).map((w) => w.id);
  assert.ok(!ids.includes(owner.workspaceId));
});

test('Last-Owner guard prevents self-removal', async () => {
  const owner = await signUp('Last Owner Alone');
  const userId = await getUserId(owner.token);
  const r = await jsonRequest(`/api/workspaces/${owner.workspaceId}/members/${userId}`, {
    method: 'DELETE',
    token: owner.token,
  });
  assert.equal(r.status, 400);
  assert.match(r.body.error as string, /last Owner/i);
});

// ---------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------

async function getUserId(token: string): Promise<string> {
  const me = await jsonRequest('/api/auth/me', { token });
  return (me.body.user as { id: string }).id;
}
