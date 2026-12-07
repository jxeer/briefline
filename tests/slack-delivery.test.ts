import test from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { createApp } from '../server.ts';
import { __resetRateLimiterForTesting, createInMemoryLimiter, setRateLimiterBackend } from '../server/ratelimit.ts';
import { buildSlackBlocks, validateSlackWebhookUrl } from '../server/delivery.ts';
import { closeDb, openDatabase, setDatabase } from '../server/db.ts';
import type { ActionItem } from '../src/types.ts';

// ---------------------------------------------------------------------------
// Slack delivery
//
// Slack is a headline feature of Briefline and had no automated coverage at
// all: the Block Kit builder, the webhook URL allowlist, the channel CRUD and
// the dispatch route were all untested.
//
// The allowlist deliberately restricts webhooks to hooks.slack.com over
// HTTPS, so a real Slack server cannot be pointed at in a test. The
// dispatch therefore stubs global fetch and asserts on the request that
// would have gone out — which is the part that actually matters: that the
// app only ever posts to the allowlisted host, and that the Block Kit body
// is what we expect.
// ---------------------------------------------------------------------------

let baseUrl = '';
let server: Server | null = null;
let token = '';

test.before(async () => {
  process.env.NODE_ENV = 'production';
  await setDatabase(openDatabase(':memory:'));
  // Deterministic limiter with a high cap: the limiter stays exercised but
  // never blocks the suite.
  setRateLimiterBackend((cfg) => createInMemoryLimiter({ ...cfg, max: 10_000 }));
  __resetRateLimiterForTesting();
  const app = await createApp();
  await new Promise<void>((resolve) => {
    server = app.listen(0, '127.0.0.1', () => resolve());
  });
  const addr = server!.address() as AddressInfo;
  baseUrl = `http://127.0.0.1:${addr.port}`;

  const signup = await jsonRequest('/api/auth/signup', {
    body: {
      name: 'Jordan Avery',
      email: 'slack.test@briefline.test',
      password: 'hunter2pw',
      workspaceName: 'Slack Test',
    },
  });
  token = signup.body.token as string;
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

// A syntactically valid incoming-webhook URL. It is not a real credential —
// the secret segment is deliberately short and obviously fake so that GitHub's
// secret scanning does not flag this file as a leaked Slack webhook.
const VALID_WEBHOOK = 'https://hooks.slack.com/services/T00000000/B00000000/notarealsecret';

function item(overrides: Partial<ActionItem> = {}): ActionItem {
  return {
    id: 'act_1',
    task: 'Ship the deck',
    assigneeName: 'Sarah Chen',
    assigneeEmail: 'sarah@example.com',
    slackHandle: '@sarah',
    dueDate: 'Friday',
    priority: 'medium',
    context: '',
    selected: true,
    completed: false,
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// 1. The webhook URL allowlist
// ---------------------------------------------------------------------------

test('the webhook allowlist accepts a real-looking hooks.slack.com URL', () => {
  const parsed = validateSlackWebhookUrl(VALID_WEBHOOK);
  assert.equal(parsed.hostname, 'hooks.slack.com');
  assert.equal(parsed.protocol, 'https:');
});

test('the webhook allowlist also accepts the gov Slack host', () => {
  const parsed = validateSlackWebhookUrl('https://hooks.slack-gov.com/services/A/B/C');
  assert.equal(parsed.hostname, 'hooks.slack-gov.com');
});

test('the webhook allowlist rejects a non-HTTPS URL', () => {
  assert.throws(() => validateSlackWebhookUrl('http://hooks.slack.com/services/A/B/C'), /HTTPS/i);
});

test('the webhook allowlist rejects any other host', () => {
  // This is the important one: it stops the app being used as an open
  // request relay to arbitrary hosts.
  assert.throws(
    () => validateSlackWebhookUrl('https://evil.example.com/services/A/B/C'),
    /hooks\.slack\.com/i
  );
  assert.throws(
    () => validateSlackWebhookUrl('https://hooks.slack.com.evil.com/services/A/B/C'),
    /hooks\.slack\.com/i
  );
});

test('the webhook allowlist rejects a path that is not an incoming webhook', () => {
  assert.throws(() => validateSlackWebhookUrl('https://hooks.slack.com/other/A/B/C'), /services/i);
});

test('the webhook allowlist rejects garbage', () => {
  assert.throws(() => validateSlackWebhookUrl('not a url'), /Invalid Slack webhook URL format/i);
});

// ---------------------------------------------------------------------------
// 2. The Block Kit builder
// ---------------------------------------------------------------------------

test('the Block Kit payload groups items by assignee', () => {
  // No summary here, so every "section" block is an owner block.
  const payload = buildSlackBlocks({
    webhookUrl: VALID_WEBHOOK,
    meetingTitle: 'Weekly Sync',
    meetingDate: '2026-12-07',
    summary: '',
    items: [
      item({ id: 'a', assigneeName: 'Sarah Chen', slackHandle: '@sarah', task: 'Ship the deck' }),
      item({ id: 'b', assigneeName: 'Sarah Chen', slackHandle: '@sarah', task: 'Write the brief' }),
      item({ id: 'c', assigneeName: 'David Park', slackHandle: '', task: 'Review the budget' }),
    ],
    senderName: 'Jordan Avery',
  });

  assert.match(payload.text, /Weekly Sync/);
  assert.match(payload.text, /3 action items/);

  const sections = payload.blocks.filter(
    (b) => (b as { type?: string }).type === 'section'
  ) as Array<{ text: { text: string } }>;
  const text = sections.map((s) => s.text.text).join('\n');

  assert.match(text, /Sarah Chen \(@sarah\)/);
  assert.match(text, /David Park/);
  assert.match(text, /Ship the deck/);
  assert.match(text, /Write the brief/);
  assert.match(text, /Review the budget/);
  // Two sections for two owners, not one per item.
  assert.equal(sections.length, 2);
  // Both of Sarah's items land in her one section.
  const sarah = sections.find((s) => s.text.text.includes('Sarah Chen'));
  assert.ok(sarah, 'expected a section for Sarah');
  assert.match(sarah.text.text, /Ship the deck/);
  assert.match(sarah.text.text, /Write the brief/);
});

test('the Block Kit payload includes the summary and marks high priority items', () => {
  const payload = buildSlackBlocks({
    webhookUrl: VALID_WEBHOOK,
    meetingTitle: 'Weekly Sync',
    meetingDate: '2026-12-07',
    summary: 'We agreed on the launch date.',
    items: [item({ priority: 'high' })],
    senderName: 'Jordan Avery',
  });

  const raw = JSON.stringify(payload);
  assert.match(raw, /We agreed on the launch date/);
  assert.match(raw, /\[High Priority\]/);
});

test('the Block Kit payload handles an unassigned item', () => {
  const payload = buildSlackBlocks({
    webhookUrl: VALID_WEBHOOK,
    meetingTitle: 'Weekly Sync',
    meetingDate: '2026-12-07',
    summary: '',
    items: [item({ assigneeName: '', slackHandle: '' })],
    senderName: 'Jordan Avery',
  });
  assert.match(JSON.stringify(payload), /Unassigned/);
});

// ---------------------------------------------------------------------------
// 3. Channel CRUD
// ---------------------------------------------------------------------------

test('a Slack destination can be saved, listed and removed', async () => {
  const created = await jsonRequest('/api/slack-channels', {
    token,
    body: { label: 'Team Slack', channelName: 'general', webhookUrl: VALID_WEBHOOK },
  });
  assert.equal(created.status, 201);
  const channel = created.body.channel as { id: string; channelName: string };
  assert.equal(channel.channelName, '#general', 'the channel name should be normalised');

  const listed = await jsonRequest('/api/slack-channels', { token });
  const channels = listed.body.channels as Array<{ id: string; label: string }>;
  assert.ok(channels.some((c) => c.id === channel.id), 'the saved destination should be listed');

  const removed = await jsonRequest(`/api/slack-channels/${channel.id}`, {
    method: 'DELETE',
    token,
  });
  assert.equal(removed.status, 200);

  const after = await jsonRequest('/api/slack-channels', { token });
  assert.equal(
    (after.body.channels as Array<{ id: string }>).some((c) => c.id === channel.id),
    false,
    'the destination should be gone'
  );
});

test('a Slack destination on a non-allowlisted host is rejected', async () => {
  const res = await jsonRequest('/api/slack-channels', {
    token,
    body: { label: 'Evil', channelName: 'general', webhookUrl: 'https://evil.example.com/services/A/B/C' },
  });
  assert.equal(res.status, 400);
  assert.match(res.body.error as string, /hooks\.slack\.com/i);
});

test('a Slack destination without a label is rejected', async () => {
  const res = await jsonRequest('/api/slack-channels', {
    token,
    body: { label: '   ', channelName: 'general', webhookUrl: VALID_WEBHOOK },
  });
  assert.equal(res.status, 400);
  assert.match(res.body.error as string, /label/i);
});

// ---------------------------------------------------------------------------
// 4. Preview and dispatch
// ---------------------------------------------------------------------------

test('the preview builds a Block Kit payload without sending anything', async () => {
  const originalFetch = globalThis.fetch;
  let called = false;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input).includes('hooks.slack.com')) {
      called = true;
    }
    return originalFetch(input as RequestInfo, init);
  }) as typeof fetch;

  try {
    const res = await jsonRequest('/api/deliver/slack-preview', {
      token,
      body: { meetingTitle: 'Preview Meeting', items: [item()] },
    });
    assert.equal(res.status, 200);
    const payload = res.body.payload as { text: string };
    assert.match(payload.text, /Preview Meeting/);
    assert.equal(called, false, 'the preview must not post to Slack');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('dispatching posts the Block Kit payload to the allowlisted webhook', async () => {
  const originalFetch = globalThis.fetch;
  let capturedUrl = '';
  let capturedInit: RequestInit | undefined;

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input).includes('hooks.slack.com')) {
      capturedUrl = String(input);
      capturedInit = init;
      return new Response('ok', { status: 200 });
    }
    return originalFetch(input as RequestInfo, init);
  }) as typeof fetch;

  try {
    const res = await jsonRequest('/api/deliver/slack', {
      token,
      body: {
        webhookUrl: VALID_WEBHOOK,
        channelLabel: 'Team Slack',
        meetingTitle: 'Dispatch Meeting',
        meetingDate: '2026-12-07',
        summary: 'A summary',
        items: [item()],
      },
    });
    assert.equal(res.status, 200);
    assert.equal(res.body.ok, true, 'the dispatch should report success');

    assert.equal(capturedUrl, VALID_WEBHOOK, 'it should post to the webhook verbatim');
    assert.equal(capturedInit?.method, 'POST');
    const body = JSON.parse(String(capturedInit?.body)) as { text: string; blocks: unknown[] };
    assert.match(body.text, /Dispatch Meeting/);
    assert.ok(Array.isArray(body.blocks) && body.blocks.length > 0, 'expected Block Kit blocks');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('a failing Slack response is reported and logged as failed', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input).includes('hooks.slack.com')) {
      return new Response('no_service', { status: 404 });
    }
    return originalFetch(input as RequestInfo, init);
  }) as typeof fetch;

  try {
    const res = await jsonRequest('/api/deliver/slack', {
      token,
      body: {
        webhookUrl: VALID_WEBHOOK,
        channelLabel: 'Team Slack',
        meetingTitle: 'Failing Meeting',
        items: [item()],
      },
    });
    assert.equal(res.status, 502);
    // A failed dispatch answers with { error, log }.
    assert.match(res.body.error as string, /404/);

    // The failure is recorded in the delivery log.
    const logs = await jsonRequest('/api/delivery-logs', { token });
    const entries = logs.body.logs as Array<{ channel: string; status: string; detail: string }>;
    const failure = entries.find((l) => l.channel === 'slack' && l.status === 'failed');
    assert.ok(failure, 'expected a failed Slack delivery in the log');
    assert.match(failure.detail, /404/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('dispatching to a non-allowlisted host is refused before any request goes out', async () => {
  const originalFetch = globalThis.fetch;
  let called = false;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    // Anything that is not a call to this app's own API is an outbound
    // request, which must not happen.
    if (!String(input).includes('/api/')) {
      called = true;
    }
    return originalFetch(input as RequestInfo, init);
  }) as typeof fetch;

  try {
    const res = await jsonRequest('/api/deliver/slack', {
      token,
      body: {
        webhookUrl: 'https://evil.example.com/services/A/B/C',
        items: [item()],
      },
    });
    assert.equal(res.status, 400);
    assert.equal(called, false, 'no outbound request should be made');
  } finally {
    globalThis.fetch = originalFetch;
  }
});
