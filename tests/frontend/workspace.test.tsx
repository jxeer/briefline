import { resetFetchStubs, stubFetch } from './setup.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Workspace } from '../../src/components/Workspace.tsx';
import type { User, WorkspaceMembership } from '../../src/types';

// ---------------------------------------------------------------------------
// Workspace tabs
//
// PLAN.md's Phase B.8 entry claims "a UI sanity test that proves the
// Settings tab renders". No such test existed — src/components/Workspace.tsx
// had zero coverage across its 3,517 lines. This suite is that test, plus
// coverage of every other tab and of the role-based tab gating.
//
// The component is a big stateful client: it fetches the team directory,
// meetings, channels, delivery logs, members, the audit log and the API
// tokens on mount. Every one of those calls is stubbed here so the test
// exercises the rendering and navigation logic without a server.
// ---------------------------------------------------------------------------

const USER: User = {
  id: 'usr_owner',
  name: 'Jordan Avery',
  email: 'jordan@example.com',
  workspaceName: "Jordan's Workspace",
  createdAt: '2026-01-01T00:00:00.000Z',
};

function membership(role: 'owner' | 'admin' | 'member'): WorkspaceMembership {
  return { id: 'wrk_1', name: "Jordan's Workspace", role, joinedAt: '2026-01-01T00:00:00.000Z' };
}

/** Stub every endpoint the workspace calls on mount. */
function stubWorkspaceApi(role: 'owner' | 'admin' | 'member' = 'owner') {
  stubFetch((url) => {
    const body = (payload: unknown) =>
      new Response(JSON.stringify(payload), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });

    if (url.startsWith('/api/attendees')) return body({ attendees: [] });
    if (url.startsWith('/api/meetings')) return body({ meetings: [] });
    if (url.startsWith('/api/slack-channels')) return body({ channels: [] });
    if (url.startsWith('/api/delivery-logs')) return body({ logs: [] });
    if (url.startsWith('/api/workspaces/') && url.includes('/members')) {
      return body({ members: [{ userId: 'usr_owner', name: 'Jordan Avery', email: 'jordan@example.com', role, joinedAt: '2026-01-01T00:00:00.000Z' }] });
    }
    if (url.startsWith('/api/workspaces/') && url.includes('/audit-log')) {
      return body({ events: [] });
    }
    if (url.startsWith('/api/workspaces/') && url.includes('/api-tokens')) {
      return body({ tokens: [] });
    }
    if (url.startsWith('/api/workspaces')) {
      return body({ workspaces: [membership(role)] });
    }
    if (url.startsWith('/api/auth/me')) {
      return body({ user: USER, emailConfig: { configured: false, provider: 'none' } });
    }
    return undefined;
  });
}

function renderWorkspace(role: 'owner' | 'admin' | 'member' = 'owner') {
  return render(
    <Workspace
      user={USER}
      token="tok_test"
      workspaces={[membership(role)]}
      activeWorkspaceId="wrk_1"
      onBackToWebsite={() => {}}
      onSignOut={() => {}}
      onWorkspacesChanged={() => {}}
      onActiveWorkspaceChanged={() => {}}
      onUserUpdated={() => {}}
    />
  );
}

test.afterEach(() => {
  cleanup();
  resetFetchStubs();
});

test('every tab is present in the sidebar', async () => {
  stubWorkspaceApi('owner');
  renderWorkspace('owner');

  for (const label of [
    'Follow-Up Builder',
    'Meeting History',
    'Team Directory',
    'Channels & Logs',
    'Members',
    'Activity',
    'API Tokens',
    'Settings',
  ]) {
    assert.ok(
      await screen.findByRole('button', { name: new RegExp(label, 'i') }),
      `expected a "${label}" tab`
    );
  }
});

test('the builder tab renders the notes input by default', async () => {
  stubWorkspaceApi('owner');
  renderWorkspace('owner');
  assert.ok(
    await screen.findByRole('heading', { name: /paste meeting notes & parse/i }),
    'expected the builder panel'
  );
});

test('clicking through the tabs renders each panel', async () => {
  const user = userEvent.setup();
  stubWorkspaceApi('owner');
  renderWorkspace('owner');

  // The page heading (an h1) carries the active tab's title, which is a
  // more reliable assertion than the panel's own headings — several of them
  // repeat the tab title, and the sidebar button shares the same text.
  const heading = (name: RegExp) =>
    screen.findByRole('heading', { level: 1, name });

  // Builder is the default tab.
  assert.ok(await heading(/follow-up builder/i), 'expected the builder heading');

  await user.click(await screen.findByRole('button', { name: /meeting history/i }));
  assert.ok(await heading(/meeting history/i), 'expected the history heading');

  await user.click(screen.getByRole('button', { name: /team directory/i }));
  assert.ok(await heading(/team directory/i), 'expected the team heading');

  await user.click(screen.getByRole('button', { name: /channels & logs/i }));
  assert.ok(
    await heading(/delivery channels & logs/i),
    'expected the channels heading'
  );

  await user.click(screen.getByRole('button', { name: /^members/i }));
  assert.ok(await heading(/members & invites/i), 'expected the members heading');

  await user.click(screen.getByRole('button', { name: /^activity/i }));
  assert.ok(await heading(/workspace activity/i), 'expected the activity heading');

  await user.click(screen.getByRole('button', { name: /api tokens/i }));
  assert.ok(await heading(/^api tokens$/i), 'expected the API tokens heading');

  // Settings — the tab PLAN.md claimed was covered by a test that never
  // existed.
  await user.click(screen.getByRole('button', { name: /^settings/i }));
  assert.ok(
    await heading(/account & workspace settings/i),
    'expected the settings heading'
  );
  assert.ok(
    await screen.findByRole('button', { name: /^change password$/i }),
    'expected the change-password control in settings'
  );
  assert.ok(
    screen.getByRole('button', { name: /^delete account$/i }),
    'expected the delete-account control in settings'
  );
});

test('members do not see the Activity or API Tokens tabs', async () => {
  stubWorkspaceApi('member');
  renderWorkspace('member');

  // Wait for the sidebar to render before asserting the absence of a tab.
  await screen.findByRole('button', { name: /follow-up builder/i });

  assert.equal(
    screen.queryByRole('button', { name: /^activity/i }),
    null,
    'a member must not see the Activity tab'
  );
  assert.equal(
    screen.queryByRole('button', { name: /api tokens/i }),
    null,
    'a member must not see the API Tokens tab'
  );
  // ...but they do see the tabs they are entitled to.
  assert.ok(screen.getByRole('button', { name: /members/i }), 'expected the members tab');
  assert.ok(screen.getByRole('button', { name: /^settings/i }), 'expected the settings tab');
});

test('admins see the management tabs', async () => {
  stubWorkspaceApi('admin');
  renderWorkspace('admin');
  await screen.findByRole('button', { name: /follow-up builder/i });
  assert.ok(screen.getByRole('button', { name: /^activity/i }), 'expected the Activity tab');
  assert.ok(screen.getByRole('button', { name: /api tokens/i }), 'expected the API Tokens tab');
});
