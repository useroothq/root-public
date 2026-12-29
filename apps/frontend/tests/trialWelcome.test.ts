// The Team trial's pop-ups (GET-1871): the welcome once onboarding is done, the paywall once it ends.
//
// Run: npx tsx --test apps/frontend/tests/trialWelcome.test.ts

import { test } from "node:test";
import assert from "node:assert/strict";
import { welcomeView, paywallView, welcomeSeenKey, paywallSeenKey } from "../src/lib/trialWelcome.ts";

const NOW = new Date(2026, 11, 2, 12, 0).getTime();
const DAY = 86_400_000;
const onTrial = (daysLeft: number, active = true) => ({
  level: null, trial: { active, endsAt: new Date(NOW + daysLeft * DAY).toISOString(), usageUsd: 10, credits: 1000 },
});
const done = new Date(NOW - DAY).toISOString();
const base = { onboardingDoneAt: done, dismissed: false, selfHosted: false, now: NOW };

test("onboarding done on a running Team trial: shows, with the days left from the real end date", () => {
  assert.deepEqual(welcomeView({ ...base, billing: onTrial(13.5) }), { daysLeft: 14 });
  assert.equal(welcomeView({ ...base, billing: onTrial(0.2) })?.daysLeft, 1);
});

test("never before onboarding is done, while it loads, or once dismissed", () => {
  assert.equal(welcomeView({ ...base, onboardingDoneAt: null, billing: onTrial(7) }), null);
  assert.equal(welcomeView({ ...base, onboardingDoneAt: undefined, billing: onTrial(7) }), null);
  assert.equal(welcomeView({ ...base, dismissed: true, billing: onTrial(7) }), null);
  assert.equal(welcomeView({ ...base, billing: undefined }), null);
});

test("no running trial (Team, billing off, ended, self-host): no welcome", () => {
  assert.equal(welcomeView({ ...base, billing: { level: { id: "team" }, trial: null } as never }), null);
  assert.equal(welcomeView({ ...base, billing: { ...onTrial(7), billing_disabled: true } }), null);
  assert.equal(welcomeView({ ...base, billing: onTrial(-1, false) }), null);
  assert.equal(welcomeView({ ...base, selfHosted: true, billing: onTrial(7) }), null);
});

test("the paywall: an ended trial on Free, once a session; never on Team, a running trial, billing off or self-host", () => {
  const p = { selfHosted: false, closedThisSession: false, now: NOW };
  assert.ok(paywallView({ ...p, billing: { ...onTrial(-1, false), free: true } }));
  assert.equal(paywallView({ ...p, closedThisSession: true, billing: onTrial(-1, false) }), null);
  assert.equal(paywallView({ ...p, billing: onTrial(5) }), null);
  assert.equal(paywallView({ ...p, billing: { level: { id: "team" }, trial: null } as never }), null);
  assert.equal(paywallView({ ...p, billing: { ...onTrial(-1, false), billing_disabled: true } }), null);
  assert.equal(paywallView({ ...p, selfHosted: true, billing: onTrial(-1, false) }), null);
  assert.equal(paywallView({ ...p, billing: null }), null);
});

test("the flags are per person", () => {
  assert.notEqual(welcomeSeenKey("a"), welcomeSeenKey("b"));
  assert.notEqual(paywallSeenKey("a"), welcomeSeenKey("a"));
});
