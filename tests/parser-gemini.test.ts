import test from 'node:test';
import assert from 'node:assert/strict';
import { parseNotesWithGemini } from '../server/parser.ts';

// This test only runs when a real GEMINI_API_KEY is available. CI invokes
// it conditionally; locally you can `GEMINI_API_KEY=... npm test` to
// exercise it. Without the key the test is a no-op (skipped).
const key = process.env.GEMINI_API_KEY?.trim();
const live = Boolean(key && key !== 'MY_GEMINI_API_KEY');

test('live Gemini parser extracts action items from sample notes', { skip: !live && 'GEMINI_API_KEY not set' }, async () => {
  const notes = `Attendees: Maya Lin, David Park, Elena Rostova

- [ ] @Maya Lin finalize onboarding copy and pricing tiers by Friday
- [ ] @David Park deploy staging webhook queue and verify retry limits by Dec 12
- Elena Rostova will send the SOC2 vendor checklist to legal before next Tuesday
- Decision: Keep self-serve trial at 14 days for initial rollout.`;

  const result = await parseNotesWithGemini(notes, 'Q1 Launch Readiness Sync', []);
  assert.ok(result.actionItems.length >= 3, `expected >= 3 items, got ${result.actionItems.length}`);
  const names = result.actionItems.map((it) => it.assigneeName);
  // AI sometimes resolves to "Maya Lin" / "David Park" / "Elena Rostova"
  // and sometimes to "Maya" / "David" / "Elena" — accept either.
  const hasMaya = names.some((n) => /maya/i.test(n));
  const hasDavid = names.some((n) => /david/i.test(n));
  const hasElena = names.some((n) => /elena/i.test(n));
  assert.ok(hasMaya && hasDavid && hasElena, `unexpected assignees: ${JSON.stringify(names)}`);
  assert.ok(typeof result.summary === 'string' && result.summary.length > 0);
});
