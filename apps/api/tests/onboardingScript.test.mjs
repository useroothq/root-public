// How the agent opens and closes onboarding (GET-1891).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { onboardingOpening, onboardingClosing, TRUST_URL, FIRST_JOBS, USE_CASES } from '../src/lib/onboardingScript.mjs';

const fresh = { done: false, steps: [{ id: 'foundation', state: 'not_started' }, { id: 'audit', state: 'not_started' }, { id: 'roadmap', state: 'not_started' }] };
const started = { done: false, steps: [{ id: 'foundation', state: 'complete' }, { id: 'audit', state: 'not_started' }, { id: 'roadmap', state: 'not_started' }] };
const done = { done: true, steps: [{ id: 'foundation', state: 'complete' }, { id: 'audit', state: 'complete' }, { id: 'roadmap', state: 'complete' }] };

test('a fresh workspace opens with what they get, dictation and their own docs', () => {
  const o = onboardingOpening(fresh, { asksAboutYou: true });
  const text = o.say.join(' ');
  assert.match(text, /by the end of this chat/);
  assert.match(text, /GTM Brain/);
  assert.match(text, /audit/);
  assert.match(text, /report/);
  assert.match(text, /dictate/);
  assert.match(text, /Notion or Google Docs/);
  assert.match(text, /full name, the company name and its website/);
  assert.doesNotMatch(onboardingOpening(fresh).say.join(' '), /full name/);
});

test('no opening once a step has started, or with no onboarding read', () => {
  assert.equal(onboardingOpening(started), null);
  assert.equal(onboardingOpening(done), null);
  assert.equal(onboardingOpening(null), null);
});

test('a finished onboarding closes with the jobs, the connect link, the trust center and the plan', () => {
  const c = onboardingClosing(done, { email_connected: false }, { appUrl: 'https://app.example/', plan_note: { kind: 'team_trial', days_left: 13 } });
  const text = c.say.join(' ');
  assert.equal(c.connect, 'https://app.example/settings?section=integrations');
  assert.match(text, /app\.example\/settings\?section=integrations/);
  assert.ok(text.includes(TRUST_URL));
  assert.match(text, /13 days left of their Team trial/);
  assert.match(text, /own server/);
  for (const j of FIRST_JOBS) assert.ok(text.includes(j.name));
  assert.match(text, /Day-to-day sales execution: Before a call/);
  assert.match(text, /Operating rhythm: Weekly pipeline review/);
  assert.match(text, /in your own words/);
  assert.match(text, /better with every conversation and deal/);
});

test('no closing before onboarding is done, or once email and the note-taker are both connected', () => {
  assert.equal(onboardingClosing(started, {}), null);
  assert.equal(onboardingClosing(done, { email_connected: true, notetaker_connected: true }), null);
  assert.ok(onboardingClosing(done, { email_connected: true, notetaker_connected: false }));
});

test('no em dashes in what the agent is told to say', () => {
  const all = [...onboardingOpening(fresh, { asksAboutYou: true }).say, ...onboardingClosing(done, {}).say].join(' ');
  assert.doesNotMatch(all, /—/);
});

test('every use case names a skill Root has today (GET-1893)', async () => {
  const { loadSystemSkills } = await import('../src/lib/systemSkills.mjs');
  const ids = new Set(loadSystemSkills().map((x) => x.id));
  for (const u of [...USE_CASES.execution.items, ...USE_CASES.rhythm.items, ...FIRST_JOBS]) assert.ok(ids.has(u.skill), u.skill);
});
