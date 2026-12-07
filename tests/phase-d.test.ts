import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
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
  userId: string;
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
    userId: (r.body.user as { id: string }).id,
    workspaceId: (list.body.workspaces as Array<{ id: string }>)[0].id,
  };
}

// Minimal 1x1 transparent PNG (68 bytes), used as an avatar payload.
const TINY_PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';
const PNG_DATA_URL = `data:image/png;base64,${TINY_PNG}`;

// ---------------------------------------------------------------------------
// D.1 — avatar upload + retrieval
// ---------------------------------------------------------------------------

test('POST /api/auth/avatar accepts a data: PNG and updates the user', async () => {
  const su = await signUp('Avatar Owner');
  const r = await jsonRequest('/api/auth/avatar', {
    method: 'POST',
    token: su.token,
    body: { avatar: PNG_DATA_URL },
  });
  assert.equal(r.status, 200);
  assert.equal(r.body.url, `/api/auth/avatar/${su.userId}`);
});

test('GET /api/auth/avatar/:userId serves the uploaded image bytes', async () => {
  const su = await signUp('Avatar Fetch');
  const up = await jsonRequest('/api/auth/avatar', {
    method: 'POST',
    token: su.token,
    body: { avatar: PNG_DATA_URL },
  });
  assert.equal(up.status, 200);
  const url = up.body.url as string;
  // Direct fetch (no auth) - avatars are publicly readable.
  const res = await fetch(`${baseUrl}${url}`);
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type') ?? '', /^image\//);
  const buf = Buffer.from(await res.arrayBuffer());
  // The base64-decoded PNG is exactly 68 bytes.
  assert.equal(buf.length, 68);
});

test('GET /api/auth/avatar/:userId returns 404 for users without an avatar', async () => {
  const su = await signUp('No Avatar');
  const r = await fetch(`${baseUrl}/api/auth/avatar/${su.userId}`);
  assert.equal(r.status, 404);
});

test('POST /api/auth/avatar rejects non-data URLs', async () => {
  const su = await signUp('Bad Avatar');
  const r = await jsonRequest('/api/auth/avatar', {
    method: 'POST',
    token: su.token,
    body: { avatar: 'not-a-data-url' },
  });
  assert.equal(r.status, 400);
});

test('DELETE /api/auth/avatar removes the user\'s avatar', async () => {
  const su = await signUp('Avatar Remove');
  await jsonRequest('/api/auth/avatar', {
    method: 'POST',
    token: su.token,
    body: { avatar: PNG_DATA_URL },
  });
  const del = await jsonRequest('/api/auth/avatar', {
    method: 'DELETE',
    token: su.token,
  });
  assert.equal(del.status, 200);
  const after = await fetch(`${baseUrl}/api/auth/avatar/${su.userId}`);
  assert.equal(after.status, 404);
});

// ---------------------------------------------------------------------------
// D.4 — audit log listing
// ---------------------------------------------------------------------------

test('GET /api/workspaces/:id/audit-log returns events the workspace has produced', async () => {
  const su = await signUp('Audit Owner');
  // Generate a few events: workspace.create fires on signup; let's also
  // rename and create an invite.
  const rename = await jsonRequest(`/api/workspaces/${su.workspaceId}`, {
    method: 'PATCH',
    token: su.token,
    body: { name: 'Audit Renamed' },
  });
  assert.equal(rename.status, 200);

  const invite = await jsonRequest(`/api/workspaces/${su.workspaceId}/invites`, {
    method: 'POST',
    token: su.token,
  });
  assert.equal(invite.status, 201);

  const log = await jsonRequest(`/api/workspaces/${su.workspaceId}/audit-log`, {
    token: su.token,
  });
  assert.equal(log.status, 200);
  const events = log.body.events as Array<{ action: string }>;
  // We expect at least: workspace.create, workspace.rename, member.invite_create.
  const actions = events.map((e) => e.action);
  assert.ok(actions.includes('workspace.rename'));
  assert.ok(actions.includes('member.invite_create'));
  // Newest first.
  const renameIdx = actions.indexOf('workspace.rename');
  const inviteIdx = actions.indexOf('member.invite_create');
  assert.ok(inviteIdx < renameIdx);
});

test('audit log rejects non-Owner/Admin viewers', async () => {
  // Sign up an Owner and an invitee (Member).
  const owner = await signUp('Audit Owner');
  const inviteRes = await jsonRequest(`/api/workspaces/${owner.workspaceId}/invites`, {
    method: 'POST',
    token: owner.token,
  });
  const inviteToken = (inviteRes.body.invite as { token: string }).token;
  const member = await signUp('Audit Member');
  await jsonRequest(`/api/invites/${inviteToken}/redeem`, { method: 'POST', token: member.token });

  const log = await jsonRequest(`/api/workspaces/${owner.workspaceId}/audit-log`, {
    token: member.token,
  });
  assert.equal(log.status, 403);
});

// ---------------------------------------------------------------------------
// D.5–D.7 — API tokens
// ---------------------------------------------------------------------------

test('POST /api/workspaces/:id/api-tokens returns a brfline_tk_ token + a one-time plaintext', async () => {
  const su = await signUp('Token Owner');
  const r = await jsonRequest(`/api/workspaces/${su.workspaceId}/api-tokens`, {
    method: 'POST',
    token: su.token,
    body: { label: 'CI Bot', scopes: ['read', 'write'] },
  });
  assert.equal(r.status, 201);
  const token = r.body.token as {
    id: string;
    label: string;
    scopes: string[];
    token: string;
    lastFour: string;
  };
  assert.match(token.token, /^brfline_tk_[A-Za-z0-9_-]{43}$/);
  assert.equal(token.label, 'CI Bot');
  assert.deepEqual(token.scopes, ['read', 'write']);
  assert.equal(token.token.length - 'brfline_tk_'.length, 43);
  assert.equal(token.lastFour, token.token.slice(-4));
});

test('GET /api/workspaces/:id/api-tokens lists tokens but never the plaintext', async () => {
  const su = await signUp('Token Lister');
  await jsonRequest(`/api/workspaces/${su.workspaceId}/api-tokens`, {
    method: 'POST',
    token: su.token,
    body: { label: 'linter' },
  });
  const list = await jsonRequest(`/api/workspaces/${su.workspaceId}/api-tokens`, {
    token: su.token,
  });
  assert.equal(list.status, 200);
  const tokens = list.body.tokens as Array<{ label: string }>;
  assert.equal(tokens.length, 1);
  assert.equal(tokens[0].label, 'linter');
  // The plaintext field should NOT be in the listing.
  assert.equal((tokens[0] as Record<string, unknown>).token, undefined);
});

test('API token authenticates against /api/workspaces and is workspace-scoped', async () => {
  const owner = await signUp('Token Bind');
  const create = await jsonRequest(`/api/workspaces/${owner.workspaceId}/api-tokens`, {
    method: 'POST',
    token: owner.token,
    body: { label: 'bound' },
  });
  const apiToken = (create.body.token as { token: string }).token;

  // The token works for the owning workspace.
  const me = await jsonRequest('/api/auth/me', { token: apiToken });
  assert.equal(me.status, 200);

  const ws = await jsonRequest('/api/workspaces', { token: apiToken });
  assert.equal(ws.status, 200);
  const ids = (ws.body.workspaces as Array<{ id: string }>).map((w) => w.id);
  // The token's user is bound to one workspace; the API returns it.
  assert.ok(ids.includes(owner.workspaceId));
});

test('A foreign workspace rejects the API token via /api/workspaces/:id/members', async () => {
  const owner = await signUp('Token Foreign');
  const other = await signUp('Token Foreign Other');
  const create = await jsonRequest(`/api/workspaces/${owner.workspaceId}/api-tokens`, {
    method: 'POST',
    token: owner.token,
    body: { label: 'cross-ws' },
  });
  const apiToken = (create.body.token as { token: string }).token;

  // The token cannot read members of a workspace it isn't bound to. From the
  // caller's perspective the foreign workspace is inaccessible (404).
  const r = await jsonRequest(`/api/workspaces/${other.workspaceId}/members`, {
    token: apiToken,
  });
  assert.equal(r.status, 404);
});

test('DELETE /api/workspaces/:id/api-tokens/:tokenId revokes the token', async () => {
  const su = await signUp('Token Revoker');
  const create = await jsonRequest(`/api/workspaces/${su.workspaceId}/api-tokens`, {
    method: 'POST',
    token: su.token,
    body: { label: 'doomed' },
  });
  const tokenId = (create.body.token as { id: string }).id;
  const apiToken = (create.body.token as { token: string }).token;

  const del = await jsonRequest(
    `/api/workspaces/${su.workspaceId}/api-tokens/${tokenId}`,
    { method: 'DELETE', token: su.token }
  );
  assert.equal(del.status, 200);

  // The same plaintext now fails to authenticate.
  const me = await jsonRequest('/api/auth/me', { token: apiToken });
  assert.equal(me.status, 401);
});

test('Revoking an unknown token id returns 404', async () => {
  const su = await signUp('Token Miss');
  const r = await jsonRequest(`/api/workspaces/${su.workspaceId}/api-tokens/atk_nope`, {
    method: 'DELETE',
    token: su.token,
  });
  assert.equal(r.status, 404);
});

test('Members cannot create or list API tokens', async () => {
  const owner = await signUp('Token Perm Owner');
  const inviteRes = await jsonRequest(`/api/workspaces/${owner.workspaceId}/invites`, {
    method: 'POST',
    token: owner.token,
  });
  const member = await signUp('Token Perm Member');
  await jsonRequest(`/api/invites/${(inviteRes.body.invite as { token: string }).token}/redeem`, {
    method: 'POST',
    token: member.token,
  });

  const create = await jsonRequest(`/api/workspaces/${owner.workspaceId}/api-tokens`, {
    method: 'POST',
    token: member.token,
    body: { label: 'forbidden' },
  });
  assert.equal(create.status, 400);

  const list = await jsonRequest(`/api/workspaces/${owner.workspaceId}/api-tokens`, {
    token: member.token,
  });
  assert.equal(list.status, 403);
});

// ---------------------------------------------------------------------------
// F.5 — API token scope enforcement
// ---------------------------------------------------------------------------

async function createScopedToken(
  su: SignedUp,
  label: string,
  scopes: string[]
): Promise<string> {
  const r = await jsonRequest(`/api/workspaces/${su.workspaceId}/api-tokens`, {
    method: 'POST',
    token: su.token,
    body: { label, scopes },
  });
  assert.equal(r.status, 201);
  return (r.body.token as { token: string }).token;
}

test('read-only token can list but cannot save meetings', async () => {
  const su = await signUp('Scope Read');
  const readToken = await createScopedToken(su, 'ro', ['read']);
  // GET /api/meetings -> 200 with read scope.
  const list = await jsonRequest('/api/meetings', { token: readToken });
  assert.equal(list.status, 200);
  // POST /api/meetings -> 403 (needs write).
  const save = await jsonRequest('/api/meetings', {
    method: 'POST',
    token: readToken,
    body: {
      title: 'Read-only attempt',
      meetingDate: '2026-12-07',
      rawNotes: 'nope',
      summary: '',
      parserMode: 'rules',
      status: 'draft',
      actionItems: [],
    },
  });
  assert.equal(save.status, 403);
  assert.match(save.body.error as string, /missing required scope.*write/i);
});

test('write token can save but cannot dispatch Slack/email', async () => {
  const su = await signUp('Scope Write');
  const writeToken = await createScopedToken(su, 'rw', ['read', 'write']);

  // Save a meeting — should work.
  const save = await jsonRequest('/api/meetings', {
    method: 'POST',
    token: writeToken,
    body: {
      title: 'Write-only meeting',
      meetingDate: '2026-12-07',
      rawNotes: 'x',
      summary: '',
      parserMode: 'rules',
      status: 'draft',
      actionItems: [
        {
          id: 'a',
          task: 'send email',
          assigneeName: 'Maya',
          assigneeEmail: 'maya@example.com',
          slackHandle: '',
          dueDate: 'Friday',
          priority: 'medium',
          context: '',
          selected: true,
          completed: false,
        },
      ],
    },
  });
  assert.equal(save.status, 200);

  // Dispatch email — should fail because dispatch scope is missing.
  const email = await jsonRequest('/api/deliver/email', {
    method: 'POST',
    token: writeToken,
    body: {
      meetingTitle: 'Write-only meeting',
      meetingDate: '2026-12-07',
      summary: '',
      items: [
        {
          id: 'a',
          task: 'send email',
          assigneeName: 'Maya',
          assigneeEmail: 'maya@example.com',
          slackHandle: '',
          dueDate: 'Friday',
          priority: 'medium',
          context: '',
          selected: true,
          completed: false,
        },
      ],
    },
  });
  assert.equal(email.status, 403);
  assert.match(email.body.error as string, /missing required scope.*dispatch/i);
});

test('session tokens bypass scope checks', async () => {
  const su = await signUp('Scope Session');
  // No scope required; session tokens can do anything the role allows.
  const save = await jsonRequest('/api/meetings', {
    method: 'POST',
    token: su.token,
    body: {
      title: 'Session save',
      meetingDate: '2026-12-07',
      rawNotes: 'x',
      summary: '',
      parserMode: 'rules',
      status: 'draft',
      actionItems: [],
    },
  });
  assert.equal(save.status, 200);
});

// Cleanup helper: tests should not leave avatars in the avatar dir, but
// since we use the DB-backed path under DATA_DIR/avatars, we wipe it after.
test.after(() => {
  const dir = path.resolve(process.cwd(), 'data', 'avatars');
  if (fs.existsSync(dir)) {
    for (const f of fs.readdirSync(dir)) {
      try {
        fs.unlinkSync(path.join(dir, f));
      } catch {
        // ignore
      }
    }
  }
});
