import { resetFetchStubs, stubFetch } from './setup.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { InviteRedeem } from '../../src/components/InviteRedeem.tsx';
import type { User } from '../../src/types';

// ---------------------------------------------------------------------------
// Invite redemption
//
// The /invite/:token page is how a member joins someone else's workspace.
// It has a lot of states — loading, invalid, expired, already consumed,
// ready, redeeming, redeemed, error — and each one is a different message
// the user has to be able to act on. None of it was covered before.
// ---------------------------------------------------------------------------

const PREVIEW = {
  token: 'tok_invite',
  workspaceName: 'Northwind Product',
  invitedRole: 'member' as const,
  inviterName: 'Jordan Avery',
  expiresAt: '2027-01-01T00:00:00.000Z',
  status: 'active' as 'active' | 'expired' | 'consumed',
};

function renderInvite(currentUser: User | null = null) {
  return render(
    <InviteRedeem
      token="tok_invite"
      currentUser={currentUser}
      sessionToken={currentUser ? 'tok_session' : ''}
      onAuthSuccess={() => {}}
      onRedeemed={() => {}}
      onBackToWebsite={() => {}}
    />
  );
}

/** The preview endpoint answers `{ invite: {...} }`. */
function previewResponse(overrides: Partial<typeof PREVIEW> = {}, status = 200) {
  return new Response(JSON.stringify({ invite: { ...PREVIEW, ...overrides } }), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

test.afterEach(() => {
  cleanup();
  resetFetchStubs();
});

test('a valid invite offers an Accept button to a signed-in user', async () => {
  stubFetch((url) => (url === '/api/invites/tok_invite' ? previewResponse() : undefined));
  renderInvite({ id: 'usr_1', name: 'Sam', email: 'sam@example.com', workspaceName: 'Sam', createdAt: '2026-01-01T00:00:00.000Z' });

  assert.ok(await screen.findByRole('button', { name: /accept invite/i }), 'expected an Accept button');
  assert.ok(screen.getByText(/northwind product/i), 'expected the workspace name');
  assert.ok(screen.getByText(/jordan avery/i), 'expected the inviter name');
});

test('a signed-out visitor is asked to sign in before accepting', async () => {
  stubFetch((url) => (url === '/api/invites/tok_invite' ? previewResponse() : undefined));
  renderInvite(null);

  assert.ok(
    await screen.findByRole('button', { name: /sign in to accept/i }),
    'expected a sign-in prompt'
  );
  assert.equal(
    screen.queryByRole('button', { name: /accept invite/i }),
    null,
    'a signed-out visitor must not see the Accept button'
  );
});

test('an expired invite explains that it expired', async () => {
  stubFetch((url) =>
    url === '/api/invites/tok_invite' ? previewResponse({ status: 'expired' }) : undefined
  );
  renderInvite({ id: 'usr_1', name: 'Sam', email: 'sam@example.com', workspaceName: 'Sam', createdAt: '2026-01-01T00:00:00.000Z' });

  assert.ok(await screen.findByText(/invite expired/i), 'expected an expired message');
  assert.equal(
    screen.queryByRole('button', { name: /accept invite/i }),
    null,
    'an expired invite must not be acceptable'
  );
});

test('an unknown invite token reports an invalid link', async () => {
  stubFetch((url) =>
    url === '/api/invites/tok_invite'
      ? new Response(JSON.stringify({ error: 'Not found' }), {
          status: 404,
          headers: { 'content-type': 'application/json' },
        })
      : undefined
  );
  renderInvite({ id: 'usr_1', name: 'Sam', email: 'sam@example.com', workspaceName: 'Sam', createdAt: '2026-01-01T00:00:00.000Z' });

  assert.ok(
    await screen.findByText(/invalid or has been removed/i),
    'expected an invalid-link message'
  );
});

test('accepting an invite reports the workspace and role back to the caller', async () => {
  const user = userEvent.setup();
  let redeemed: { workspaceId: string; role: string } | null = null;

  stubFetch((url, init) => {
    if (url === '/api/invites/tok_invite' && (!init || init.method !== 'POST')) {
      return previewResponse();
    }
    if (url === '/api/invites/tok_invite/redeem') {
      return new Response(JSON.stringify({ workspaceId: 'wrk_9', role: 'member' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    return undefined;
  });

  render(
    <InviteRedeem
      token="tok_invite"
      currentUser={{ id: 'usr_1', name: 'Sam', email: 'sam@example.com', workspaceName: 'Sam', createdAt: '2026-01-01T00:00:00.000Z' }}
      sessionToken="tok_session"
      onAuthSuccess={() => {}}
      onRedeemed={(workspaceId, role) => {
        redeemed = { workspaceId, role };
      }}
      onBackToWebsite={() => {}}
    />
  );

  await user.click(await screen.findByRole('button', { name: /accept invite/i }));
  await screen.findByText(/joined|welcome|success/i).catch(() => undefined);
  assert.deepEqual(redeemed, { workspaceId: 'wrk_9', role: 'member' });
});
