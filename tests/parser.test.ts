import test from 'node:test';
import assert from 'node:assert/strict';
import { parseNotesRuleBased } from '../server/parser.ts';
import type { Attendee } from '../server/store.ts';

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const DIRECTORY: Attendee[] = [
  {
    id: 'att_1',
    workspaceId: 'w',
    name: 'Maya Lin',
    email: 'maya@example.com',
    slackHandle: '@maya.lin',
    role: 'Product',
    createdAt: '',
  },
  {
    id: 'att_2',
    workspaceId: 'w',
    name: 'David Park',
    email: 'david@example.com',
    slackHandle: '@david.park',
    role: 'Eng',
    createdAt: '',
  },
];

// ---------------------------------------------------------------------------
// Basic extraction shapes
// ---------------------------------------------------------------------------

test('extracts a single @mention as an action item', () => {
  const r = parseNotesRuleBased('- [ ] @Maya Lin finalize onboarding copy by Friday', DIRECTORY);
  assert.equal(r.actionItems.length, 1);
  const item = r.actionItems[0];
  assert.equal(item.assigneeName, 'Maya Lin');
  assert.equal(item.assigneeEmail, 'maya@example.com');
  assert.equal(item.slackHandle, '@maya.lin');
  assert.equal(item.dueDate, 'Friday');
  assert.match(item.task, /finalize onboarding copy/i);
});

test('handles - [ ] bullet prefix without @mention', () => {
  const r = parseNotesRuleBased('- [ ] Review security questionnaire before tomorrow (urgent)', []);
  assert.equal(r.actionItems.length, 1);
  const item = r.actionItems[0];
  assert.equal(item.assigneeName, 'Unassigned');
  assert.equal(item.dueDate, 'tomorrow');
  assert.equal(item.priority, 'high');
});

test('parses "Name will..." commitments as an action item', () => {
  const r = parseNotesRuleBased(
    'David Park will deploy staging webhook queue by Dec 12',
    DIRECTORY
  );
  assert.equal(r.actionItems.length, 1);
  const item = r.actionItems[0];
  assert.equal(item.assigneeName, 'David Park');
  assert.equal(item.assigneeEmail, 'david@example.com');
  assert.equal(item.dueDate, 'Dec 12');
});

test('parses "TODO: Name..." prefix as an action item', () => {
  const r = parseNotesRuleBased(
    'TODO: Sarah Chen to share brand guidelines and SSO metadata by Wednesday (urgent)',
    []
  );
  assert.equal(r.actionItems.length, 1);
  const item = r.actionItems[0];
  assert.equal(item.assigneeName, 'Sarah Chen');
  assert.equal(item.dueDate, 'Wednesday');
  assert.equal(item.priority, 'high');
});

test('parses "Name: task" colon-prefix form', () => {
  const r = parseNotesRuleBased(
    'Maya Lin: confirm the launch copy tone in #marketing by EOD',
    DIRECTORY
  );
  assert.equal(r.actionItems.length, 1);
  const item = r.actionItems[0];
  assert.equal(item.assigneeName, 'Maya Lin');
  assert.equal(item.dueDate, 'EOD');
});

test('extracts "(owner: Name)" parenthetical assignee tag', () => {
  const r = parseNotesRuleBased(
    '- [ ] Send SOC2 vendor checklist to legal (owner: Elena Rostova) before next Tuesday',
    []
  );
  assert.equal(r.actionItems.length, 1);
  assert.equal(r.actionItems[0].assigneeName, 'Elena Rostova');
  assert.equal(r.actionItems[0].dueDate, 'next Tuesday');
});

// ---------------------------------------------------------------------------
// Attendees header
// ---------------------------------------------------------------------------

test('"Attendees:" header populates detectedAttendees without creating action items', () => {
  const r = parseNotesRuleBased(
    'Attendees: Maya Lin, David Park, Elena Rostova\n\nDecision: ship 14-day trial.',
    DIRECTORY
  );
  assert.deepEqual(r.detectedAttendees.sort(), [
    'David Park',
    'Elena Rostova',
    'Maya Lin',
  ]);
  // "Decision:" line should be summary context, not an action item.
  assert.equal(r.actionItems.length, 0);
});

test('"Participants:" header is also recognized', () => {
  const r = parseNotesRuleBased('Participants: Maya Lin, David Park', []);
  assert.deepEqual(r.detectedAttendees.sort(), ['David Park', 'Maya Lin']);
});

// ---------------------------------------------------------------------------
// Due date patterns
// ---------------------------------------------------------------------------

test('due date "(due Monday)" parenthetical is recognized', () => {
  const r = parseNotesRuleBased('- [ ] @Maya Lin finalize spec (due Monday)', DIRECTORY);
  assert.equal(r.actionItems[0].dueDate, 'Monday');
});

test('due date "by Friday" natural-language form', () => {
  const r = parseNotesRuleBased('- [ ] @David Park deploy queue by Friday', DIRECTORY);
  assert.equal(r.actionItems[0].dueDate, 'Friday');
});

test('due date "before next Tuesday" is recognized', () => {
  const r = parseNotesRuleBased(
    '- [ ] @Elena Rostova send SOC2 checklist before next Tuesday',
    []
  );
  assert.equal(r.actionItems[0].dueDate, 'next Tuesday');
});

// ---------------------------------------------------------------------------
// Priority normalization
// ---------------------------------------------------------------------------

test('priority "high" from "(high priority)" parenthetical', () => {
  const r = parseNotesRuleBased(
    '- [ ] @Maya Lin finalize copy by Friday (high priority)',
    DIRECTORY
  );
  assert.equal(r.actionItems[0].priority, 'high');
});

test('priority "high" from "urgent" keyword', () => {
  const r = parseNotesRuleBased('TODO: @David Park patch outage (urgent)', DIRECTORY);
  assert.equal(r.actionItems[0].priority, 'high');
});

test('priority "low" from "low priority" tag', () => {
  const r = parseNotesRuleBased('- [ ] @Maya Lin polish changelog (low priority)', DIRECTORY);
  assert.equal(r.actionItems[0].priority, 'low');
});

test('priority defaults to medium when no signal is present', () => {
  const r = parseNotesRuleBased('- [ ] @Maya Lin draft doc', DIRECTORY);
  assert.equal(r.actionItems[0].priority, 'medium');
});

// ---------------------------------------------------------------------------
// Directory matching
// ---------------------------------------------------------------------------

test('directory alias matches Slack handle "@maya.lin" to "Maya Lin"', () => {
  const r = parseNotesRuleBased('- [ ] @maya.lin finalize pricing page', DIRECTORY);
  assert.equal(r.actionItems.length, 1);
  assert.equal(r.actionItems[0].assigneeName, 'Maya Lin');
  assert.equal(r.actionItems[0].assigneeEmail, 'maya@example.com');
});

test('first-name-only reference resolves to full directory entry', () => {
  const r = parseNotesRuleBased('- [ ] Maya to draft release changelog by Thursday', DIRECTORY);
  assert.equal(r.actionItems[0].assigneeName, 'Maya Lin');
});

// ---------------------------------------------------------------------------
// Summary behavior
// ---------------------------------------------------------------------------

test('summary uses extracted context when non-action lines exist', () => {
  const r = parseNotesRuleBased(
    'Decision: Keep self-serve trial at 14 days.\n- [ ] @Maya Lin finalize copy by Friday',
    DIRECTORY
  );
  assert.match(r.summary, /self-serve trial/i);
});

test('summary falls back to extraction stats when no context lines', () => {
  const r = parseNotesRuleBased(
    '- [ ] @Maya Lin ship by Friday\n- [ ] @David Park deploy by Monday',
    DIRECTORY
  );
  assert.match(r.summary, /2 action items/i);
  assert.match(r.summary, /2 participants/i);
});

test('summary reports zero items when notes are empty of actions', () => {
  const r = parseNotesRuleBased('Random prose with no actionable items.', []);
  assert.equal(r.actionItems.length, 0);
  assert.match(r.summary, /No actionable items/i);
});
