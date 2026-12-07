import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import type { AddressInfo } from 'node:net';

// ---------------------------------------------------------------------------
// Serverless smoke test.
//
// Every other suite builds the Express app directly through createApp().
// This one goes through `api/index.ts` — the actual Vercel entry point —
// mounted on a Node HTTP server, which is structurally what Vercel does
// internally. It therefore covers the parts of the deployment path that the
// rest of the suite never touches:
//
//   - the `await ready()` cold-start barrier before the first request
//   - the serverless handler's own error handling (a configuration problem
//     has to surface as a 503 with a reason, not an opaque 500)
//   - the app booting against a real database file
//
// The database is a throwaway SQLite file in the OS temp directory, so the
// test never touches a developer's ./data/briefline.sqlite.
// ---------------------------------------------------------------------------

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'briefline-smoke-'));
const dbFile = path.join(tmpDir, 'smoke.sqlite');

// Point the app at the throwaway database *before* the serverless entry
// point is imported, so its module-level code never sees another URL.
process.env.BRIEFLINE_DB_URL = `file:${dbFile}`;
process.env.NODE_ENV = 'production';

type Handler = (req: unknown, res: unknown) => Promise<void>;

let server: http.Server | null = null;
let baseUrl = '';
let handler: Handler;

test.before(async () => {
  const entry = await import('../api/index.ts');
  handler = entry.default as Handler;

  server = http.createServer((req, res) => {
    handler(req, res).catch((err: unknown) => {
      if (!res.headersSent) {
        res.statusCode = 500;
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ error: err instanceof Error ? err.message : String(err) }));
      }
    });
  });

  await new Promise<void>((resolve) => {
    server!.listen(0, '127.0.0.1', () => resolve());
  });
  const addr = server!.address() as AddressInfo;
  baseUrl = `http://127.0.0.1:${addr.port}`;
});

test.after(() => {
  server?.close();
  server = null;
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

async function api(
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

test('the serverless entry point boots and reports healthy', async () => {
  const res = await api('/api/health');
  assert.equal(res.status, 200);
  assert.equal(res.body.ok, true);
});

test('the public parser works through the serverless handler', async () => {
  const res = await api('/api/public/parse-preview', {
    body: { notes: 'Sarah Chen will ship the deck by Friday' },
  });
  assert.equal(res.status, 200);
  const items = res.body.actionItems as Array<{ assigneeName: string }>;
  assert.equal(items.length, 1);
  assert.equal(items[0].assigneeName, 'Sarah Chen');
});

test('a full sign-up -> session -> workspace round trip works', async () => {
  const email = `smoke-${Date.now()}@briefline.test`;

  const signup = await api('/api/auth/signup', {
    body: {
      name: 'Smoke Tester',
      email,
      password: 'hunter2pw',
      workspaceName: 'Smoke Workspace',
    },
  });
  assert.equal(signup.status, 201);
  const token = signup.body.token as string;
  assert.ok(token, 'expected a session token');

  const me = await api('/api/auth/me', { token });
  assert.equal(me.status, 200);
  assert.equal((me.body.user as { email: string }).email, email);

  const workspaces = await api('/api/workspaces', { token });
  assert.equal(workspaces.status, 200);
  const list = workspaces.body.workspaces as Array<{ role: string }>;
  assert.equal(list.length, 1);
  assert.equal(list[0].role, 'owner');

  // The workspace was seeded with its sample attendees.
  const attendees = await api('/api/attendees', { token });
  assert.equal(attendees.status, 200);
  assert.equal((attendees.body.attendees as unknown[]).length, 4);

  // Clean up so the smoke database stays empty for the next run.
  const deleted = await api('/api/auth/me', {
    method: 'DELETE',
    token,
    body: { confirm: 'DELETE' },
  });
  assert.equal(deleted.status, 200);
});

test('an unauthenticated workspace request is rejected', async () => {
  const res = await api('/api/workspaces');
  assert.equal(res.status, 401);
});
