// Which commitments close on a meeting (GET-1174): only a promise about a meeting. "Invited Bennet to
// his workspace" closed itself on the next call with him.
import { test } from 'node:test';
import assert from 'node:assert/strict';

const { closeRuleFor } = await import('../dist/services/actionItemClosure.mjs');

test('a booking closes on a meeting', () => {
  for (const t of ['Schedule a follow-up with the CFO', 'Book a demo for next week', 'Set up the onboarding call',
    'Invite Rafi to the pricing call']) assert.equal(closeRuleFor(t), 'scheduling', t);
  assert.equal(closeRuleFor('Join the Thursday call with their team'), 'meeting');
});

test('a promise that only mentions inviting or joining does not close on a meeting', () => {
  for (const t of ['Invited Bennet to his workspace as member; Bennet will check and fix setup', 'Book the flights to Lisbon',
    'Ask Dominic to join the Slack community', 'Check the calendar export bug']) {
    assert.notEqual(closeRuleFor(t), 'scheduling', t);
    assert.notEqual(closeRuleFor(t), 'meeting', t);
  }
});
