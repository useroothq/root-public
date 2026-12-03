// The welcome after onboarding (GET-1735): when it shows, and when it carries the trial lines.
//
// Run: node --test apps/frontend/tests/trialWelcome.test.ts

import { test } from "node:test";
import assert from "node:assert/strict";
import { welcomeView, welcomeArmedKey, welcomeSeenKey } from "../src/lib/trialWelcome.ts";
import { TRIAL } from "../../../packages/core/src/planLevels.mjs";

const NOW = new Date(2026, 11, 2, 12, 0).getTime();
const DAY = 86_400_000;
const included = { usageUsd: TRIAL.usageUsd, credits: TRIAL.credits };
const onTrial = (daysLeft: number, active = true) => ({
  level: null, trial: { active, endsAt: new Date(NOW + daysLeft * DAY).toISOString(), usageUsd: 99, credits: 99 },
});
const base = { onboardingCompleted: true, armed: true, dismissed: false, selfHosted: false, included, now: NOW };

test("a new workspace on its trial: shows, with days left from the real end date and the catalogue's allowance", () => {
  const v = welcomeView({ ...base, billing: onTrial(6.5) });
  assert.deepEqual(v, { trial: { daysLeft: 7, usageUsd: TRIAL.usageUsd, credits: TRIAL.credits } });
  assert.equal(welcomeView({ ...base, billing: onTrial(0.2) })?.trial?.daysLeft, 1);
});

test("never shows before onboarding is done, when not armed by the first run, or once dismissed", () => {
  assert.equal(welcomeView({ ...base, onboardingCompleted: false, billing: onTrial(7) }), null);
  assert.equal(welcomeView({ ...base, armed: false, billing: onTrial(7) }), null);
  assert.equal(welcomeView({ ...base, dismissed: true, billing: onTrial(7) }), null);
});

test("waits for the billing state on a hosted build, so the trial lines never pop in late", () => {
  assert.equal(welcomeView({ ...base, billing: undefined }), null);
});

test("no trial (a level, billing off, an unreadable state, an ended trial): shows without the trial lines", () => {
  const level = { level: { id: "level_1" }, trial: null } as never;
  assert.deepEqual(welcomeView({ ...base, billing: level }), { trial: null });
  assert.deepEqual(welcomeView({ ...base, billing: { level: null, trial: null } }), { trial: null });
  assert.deepEqual(welcomeView({ ...base, billing: null }), { trial: null });
  assert.deepEqual(welcomeView({ ...base, billing: { ...onTrial(7), billing_disabled: true } }), { trial: null });
  assert.deepEqual(welcomeView({ ...base, billing: onTrial(-1, false) }), { trial: null });
});

test("self-host: shows without the trial lines and without waiting for billing", () => {
  assert.deepEqual(welcomeView({ ...base, selfHosted: true, billing: undefined }), { trial: null });
  assert.deepEqual(welcomeView({ ...base, selfHosted: true, billing: onTrial(7) }), { trial: null });
});

test("self-host has no /welcome to arm it: a new account (under 7 days old) counts as armed, an old one never", () => {
  const sh = { ...base, selfHosted: true, armed: false, billing: undefined };
  assert.deepEqual(welcomeView({ ...sh, accountCreatedAt: new Date(NOW - 2 * DAY).toISOString() }), { trial: null });
  assert.equal(welcomeView({ ...sh, accountCreatedAt: new Date(NOW - 30 * DAY).toISOString() }), null);
  assert.equal(welcomeView({ ...sh, accountCreatedAt: null }), null);
  assert.equal(welcomeView({ ...sh, accountCreatedAt: new Date(NOW - DAY).toISOString(), dismissed: true }), null);
});

test("the flags are per person", () => {
  assert.notEqual(welcomeArmedKey("a"), welcomeArmedKey("b"));
  assert.notEqual(welcomeArmedKey("a"), welcomeSeenKey("a"));
});

test("someone who set up in a chat never passes /welcome: a new account counts as armed on Cloud too (GET-1739)", () => {
  const chat = { ...base, armed: false, billing: onTrial(6) };
  assert.deepEqual(welcomeView({ ...chat, accountCreatedAt: new Date(NOW - DAY).toISOString() })?.trial?.daysLeft, 6);
  assert.equal(welcomeView({ ...chat, accountCreatedAt: new Date(NOW - 30 * DAY).toISOString() }), null);
  assert.equal(welcomeView({ ...chat, accountCreatedAt: new Date(NOW - DAY).toISOString(), dismissed: true }), null);
});
