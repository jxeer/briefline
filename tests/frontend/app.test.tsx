import { resetFetchStubs, stubFetch } from './setup.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import App from '../../src/App.tsx';

// ---------------------------------------------------------------------------
// App shell
//
// App owns the session lifecycle: it restores a session from localStorage,
// re-validates it against /api/auth/me, drops it when the token has expired,
// and consumes the OAuth callback query string. All of that was implemented
// in Phase 1 and covered by no test at all — a regression here would log
// every user out on refresh, or worse, leave a stale session in place.
// ---------------------------------------------------------------------------

const STORAGE_KEY = 'briefline.session.v1';

const USER = {
  id: 'usr_1',
  name: 'Jordan Avery',
  email: 'jordan@example.com',
  workspaceName: "Jordan's Workspace",
  createdAt: '2026-01-01T00:00:00.000Z',
};

function stubMe(status: number, body: unknown) {
  stubFetch((url) => {
    if (url === '/api/auth/me') {
      return new Response(JSON.stringify(body), {
        status,
        headers: { 'content-type': 'application/json' },
      });
    }
    if (url === '/api/workspaces') {
      return new Response(JSON.stringify({ workspaces: [] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    return undefined;
  });
}

test.beforeEach(() => {
  window.localStorage.clear();
  // Start every test from a clean URL so an OAuth query string left behind
  // by a previous test cannot leak into the next one.
  window.history.replaceState({}, '', '/');
});

test.afterEach(() => {
  cleanup();
  resetFetchStubs();
});

test('with no stored session the landing page is shown', async () => {
  render(<App />);
  assert.ok(
    await screen.findByRole('button', { name: /get started/i }),
    'expected the landing page'
  );
});

test('a stored session is restored and the workspace is opened', async () => {
  window.localStorage.setItem(
    STORAGE_KEY,
    JSON.stringify({ user: USER, token: 'tok_valid' })
  );
  stubMe(200, { user: USER, emailConfig: { configured: false, provider: 'none' } });

  render(<App />);

  // The workspace header, not the landing page.
  await waitFor(() => {
    assert.ok(
      screen.getByRole('button', { name: /follow-up builder/i }),
      'expected the workspace shell'
    );
  });
  assert.equal(
    screen.queryByRole('button', { name: /get started/i }),
    null,
    'the landing page should not be shown for a restored session'
  );
});

test('a stored session whose token has expired is discarded', async () => {
  window.localStorage.setItem(
    STORAGE_KEY,
    JSON.stringify({ user: USER, token: 'tok_expired' })
  );
  stubMe(401, { error: 'Session expired or invalid.' });

  render(<App />);

  // The app falls back to the landing page...
  assert.ok(
    await screen.findByRole('button', { name: /get started/i }),
    'expected the landing page after the session was rejected'
  );
  // ...and the stale session is gone from storage.
  await waitFor(() => {
    assert.equal(
      window.localStorage.getItem(STORAGE_KEY),
      null,
      'the rejected session should be removed from localStorage'
    );
  });
});

test('the OAuth callback signs the user in and stores the session', async () => {
  window.history.replaceState({}, '', '/?oauth_token=tok_from_google');
  stubFetch((url) => {
    if (url === '/api/auth/me') {
      return new Response(
        JSON.stringify({ user: USER, emailConfig: { configured: false, provider: 'none' } }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    }
    if (url === '/api/workspaces') {
      return new Response(JSON.stringify({ workspaces: [] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    return undefined;
  });

  render(<App />);

  await waitFor(() => {
    assert.ok(
      screen.getByRole('button', { name: /follow-up builder/i }),
      'expected the workspace after the OAuth callback'
    );
  });
  await waitFor(() => {
    const stored = window.localStorage.getItem(STORAGE_KEY);
    assert.ok(stored, 'the OAuth session should be persisted');
    assert.equal(JSON.parse(stored).token, 'tok_from_google');
  });
});

test('an OAuth error is reported instead of silently failing', async () => {
  window.history.replaceState({}, '', '/?oauth_error=access_denied');

  render(<App />);

  assert.ok(
    await screen.findByText(/oauth sign-in failed/i),
    'expected the OAuth error to be shown'
  );
});
