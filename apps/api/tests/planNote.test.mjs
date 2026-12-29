// What the agent says about the plan once onboarding is done (GET-1871): the Team trial and its days,
// or Free and the way to Team. Nothing on a paid plan.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { planNote } from '../src/routes/v2/workspaceStatus.mjs';

const NOW = Date.parse('2026-12-09T12:00:00Z');
const DAY = 86_400_000;

test('a running Team trial: the days left and the Connect your data link', () => {
  const n = planNote({ kind: 'trial', trial: { endsAt: new Date(NOW + 13.2 * DAY).toISOString(), ended: false } }, 'https://app.example', NOW);
  assert.equal(n.kind, 'team_trial');
  assert.equal(n.days_left, 14);
  assert.equal(n.link, 'https://app.example/settings?section=integrations');
  assert.match(n.say, /14 more days/);
  assert.match(planNote({ kind: 'trial', trial: { endsAt: new Date(NOW + 0.3 * DAY).toISOString() } }, '', NOW).say, /1 more day\./);
});

test('Free after the trial: says it ended, keeps the Brain, offers Team at $149', () => {
  const n = planNote({ kind: 'free', trial: { endsAt: new Date(NOW - DAY).toISOString(), ended: true } }, 'https://app.example', NOW);
  assert.equal(n.kind, 'free');
  assert.match(n.say, /trial has ended/);
  assert.match(n.say, /\$149/);
  assert.equal(n.link, 'https://app.example/settings?section=billing&change=1');
});

test('a paid plan, or no plan answer: nothing to say', () => {
  assert.equal(planNote({ kind: 'level', trial: null }, '', NOW), null);
  assert.equal(planNote(null, '', NOW), null);
});
