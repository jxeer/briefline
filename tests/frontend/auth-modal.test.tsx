import { resetFetchStubs, stubFetch } from './setup.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { AuthModal } from '../../src/components/AuthModal.tsx';
import type { User } from '../../src/types';

// ---------------------------------------------------------------------------
// Auth modal
//
// The modal is the front door to the product, so its two states (sign up /
// sign in), the fields each one asks for, and the way it surfaces server
// errors are worth locking down. None of this was covered before.
// ---------------------------------------------------------------------------

const TEST_USER: User = {
  id: 'usr_test',
  name: 'Jordan Avery',
  email: 'jordan@example.com',
  workspaceName: "Jordan's Workspace",
  createdAt: '2026-01-01T00:00:00.000Z',
};

function renderModal(initialMode: 'signup' | 'login' = 'signup') {
  return render(
    <AuthModal
      initialMode={initialMode}
      onClose={() => {}}
      onSuccess={() => {}}
    />
  );
}

test.afterEach(() => {
  cleanup();
  resetFetchStubs();
});

test('the sign-up form asks for a name, a workspace, an email and a password', () => {
  renderModal('signup');
  assert.ok(
    screen.getByRole('heading', { name: /create your briefline workspace/i }),
    'expected the sign-up heading'
  );
  assert.ok(screen.getByLabelText(/full name/i), 'expected a name field');
  assert.ok(screen.getByLabelText(/team or workspace name/i), 'expected a workspace field');
  assert.ok(screen.getByLabelText(/work email/i), 'expected an email field');
  assert.ok(screen.getByLabelText(/^password$/i), 'expected a password field');
  assert.ok(
    screen.getByRole('button', { name: /create free workspace/i }),
    'expected the submit button'
  );
});

test('the sign-in form only asks for an email and a password', () => {
  renderModal('login');
  assert.ok(
    screen.getByRole('heading', { name: /sign in to briefline/i }),
    'expected the sign-in heading'
  );
  assert.equal(
    screen.queryByLabelText(/full name/i),
    null,
    'the sign-in form should not ask for a name'
  );
  assert.equal(
    screen.queryByLabelText(/team or workspace name/i),
    null,
    'the sign-in form should not ask for a workspace name'
  );
  assert.ok(screen.getByLabelText(/work email/i), 'expected an email field');
  assert.ok(screen.getByLabelText(/^password$/i), 'expected a password field');
});

test('the modal switches between sign-up and sign-in', async () => {
  const user = userEvent.setup();
  renderModal('signup');

  await user.click(screen.getByRole('button', { name: /^sign in$/i }));
  assert.ok(
    screen.getByRole('heading', { name: /sign in to briefline/i }),
    'expected the sign-in heading after switching'
  );

  await user.click(screen.getByRole('button', { name: /^sign up$/i }));
  assert.ok(
    screen.getByRole('heading', { name: /create your briefline workspace/i }),
    'expected the sign-up heading after switching back'
  );
});

test('a failed sign-up surfaces the server error in an alert', async () => {
  const user = userEvent.setup();
  stubFetch((url) => {
    if (url === '/api/auth/signup') {
      return new Response(
        JSON.stringify({ error: 'An account with this email already exists.' }),
        { status: 409, headers: { 'content-type': 'application/json' } }
      );
    }
    return undefined;
  });
  renderModal('signup');

  await user.type(screen.getByLabelText(/full name/i), 'Jordan Avery');
  await user.type(screen.getByLabelText(/work email/i), 'jordan@example.com');
  await user.type(screen.getByLabelText(/^password$/i), 'hunter2pw');
  await user.click(screen.getByRole('button', { name: /create free workspace/i }));

  const alert = await screen.findByRole('alert');
  assert.match(alert.textContent ?? '', /already exists/i);
});

test('a successful sign-up hands the user and token back to the caller', async () => {
  const user = userEvent.setup();
  let received: { user: User | null; token: string | null } = { user: null, token: null };
  let payload: Record<string, unknown> = {};

  stubFetch((url, init) => {
    if (url === '/api/auth/signup') {
      payload = JSON.parse(String(init?.body ?? '{}'));
      return new Response(JSON.stringify({ user: TEST_USER, token: 'tok_abc' }), {
        status: 201,
        headers: { 'content-type': 'application/json' },
      });
    }
    return undefined;
  });

  render(
    <AuthModal
      initialMode="signup"
      onClose={() => {}}
      onSuccess={(u, t) => {
        received = { user: u, token: t };
      }}
    />
  );

  await user.type(screen.getByLabelText(/full name/i), 'Jordan Avery');
  await user.type(screen.getByLabelText(/team or workspace name/i), 'Northwind');
  await user.type(screen.getByLabelText(/work email/i), 'jordan@example.com');
  await user.type(screen.getByLabelText(/^password$/i), 'hunter2pw');
  await user.click(screen.getByRole('button', { name: /create free workspace/i }));

  await screen.findByText(/creating workspace/i).catch(() => undefined);
  assert.equal(received.user?.email, 'jordan@example.com');
  assert.equal(received.token, 'tok_abc');
  assert.equal(payload.name, 'Jordan Avery');
  assert.equal(payload.workspaceName, 'Northwind');
  assert.equal(payload.email, 'jordan@example.com');
});

test('the Continue with Google button only appears when Google is configured', async () => {
  // Default: the providers endpoint is unstubbed and answers 503, so the
  // button must stay hidden.
  renderModal('signup');
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(
    screen.queryByRole('button', { name: /continue with google/i }),
    null,
    'the Google button must not render when no provider is configured'
  );
  cleanup();

  // Now report Google as configured and confirm the button appears.
  stubFetch((url) => {
    if (url === '/api/auth/oauth/providers') {
      return new Response(JSON.stringify({ google: true }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    return undefined;
  });
  renderModal('signup');
  assert.ok(
    await screen.findByRole('button', { name: /continue with google/i }),
    'expected the Google button once the provider is reported as configured'
  );
});
