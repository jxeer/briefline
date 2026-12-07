import { resetFetchStubs, stubFetch } from './setup.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { LandingWebsite } from '../../src/components/LandingWebsite.tsx';
import type { User } from '../../src/types';

// ---------------------------------------------------------------------------
// Landing page
//
// The landing page is the whole top of the funnel, and its sandbox parser is
// the only part of Briefline a visitor can use without an account. Two things
// matter: that a signed-out visitor is pushed towards sign-up, and that the
// sandbox actually parses notes and shows the result.
// ---------------------------------------------------------------------------

const USER: User = {
  id: 'usr_1',
  name: 'Jordan Avery',
  email: 'jordan@example.com',
  workspaceName: "Jordan's Workspace",
  createdAt: '2026-01-01T00:00:00.000Z',
};

function renderLanding(currentUser: User | null = null) {
  return render(
    <LandingWebsite
      currentUser={currentUser}
      onOpenAuth={() => {}}
      onEnterWorkspace={() => {}}
    />
  );
}

test.afterEach(() => {
  cleanup();
  resetFetchStubs();
});

test('a signed-out visitor is offered sign-up and sign-in', () => {
  renderLanding(null);
  assert.ok(screen.getByRole('button', { name: /get started/i }), 'expected a Get Started button');
  assert.ok(screen.getByRole('button', { name: /sign in/i }), 'expected a Sign In button');
});

test('a signed-in visitor is offered the workspace directly', () => {
  renderLanding(USER);
  // The header and the hero both offer the workspace, so there is more
  // than one match.
  assert.ok(
    screen.getAllByRole('button', { name: /open workspace/i }).length >= 1,
    'expected an Open Workspace button'
  );
  assert.equal(
    screen.queryByRole('button', { name: /get started/i }),
    null,
    'a signed-in visitor should not be asked to sign up'
  );
});

test('the sandbox parses notes and shows the extracted action items', async () => {
  const user = userEvent.setup();
  stubFetch((url, init) => {
    if (url === '/api/public/parse-preview' && init?.method === 'POST') {
      return new Response(
        JSON.stringify({
          summary: 'Parsed from the visitor sandbox.',
          detectedAttendees: ['Sarah Chen', 'David Park'],
          actionItems: [
            {
              id: 'act_1',
              task: 'Publish the launch deck',
              assigneeName: 'Sarah Chen',
              assigneeEmail: '',
              slackHandle: '',
              dueDate: 'Friday',
              priority: 'medium',
              context: '',
              selected: true,
              completed: false,
            },
            {
              id: 'act_2',
              task: 'Audit the vendor list',
              assigneeName: 'David Park',
              assigneeEmail: '',
              slackHandle: '',
              dueDate: 'TBD',
              priority: 'medium',
              context: '',
              selected: true,
              completed: false,
            },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    }
    return undefined;
  });

  renderLanding(null);

  const notes = screen.getByPlaceholderText(/paste meeting notes/i);
  await user.clear(notes);
  await user.type(notes, 'Sarah Chen will ship the deck by Friday');

  const runButton = screen.getByRole('button', { name: /parse|extract|try/i });
  await user.click(runButton);

  // The sandbox starts with three demo items, so the assertion uses text
  // that only the parser response can have produced.
  assert.ok(
    await screen.findByText(/publish the launch deck/i),
    'expected the extracted task to be shown'
  );
  assert.ok(screen.getByText(/audit the vendor list/i), 'expected the second task');
  assert.ok(
    screen.getByText(/parsed from the visitor sandbox/i),
    'expected the parser summary to be shown'
  );
});

test('a sandbox failure is reported to the visitor', async () => {
  const user = userEvent.setup();
  stubFetch((url, init) => {
    if (url === '/api/public/parse-preview' && init?.method === 'POST') {
      return new Response(JSON.stringify({ error: 'Could not parse notes.' }), {
        status: 400,
        headers: { 'content-type': 'application/json' },
      });
    }
    return undefined;
  });

  renderLanding(null);
  const notes = screen.getByPlaceholderText(/paste meeting notes/i);
  await user.clear(notes);
  await user.type(notes, 'some notes');
  await user.click(screen.getByRole('button', { name: /parse|extract|try/i }));

  assert.ok(await screen.findByText(/could not parse notes/i), 'expected an error message');
});
