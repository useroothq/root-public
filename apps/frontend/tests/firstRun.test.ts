import { test } from "node:test";
import assert from "node:assert/strict";
import { cleanDomain, currentStep, firstRunSteps, nameFromDomain, SETUP_MAX_MS, setupLines, setupStepMs } from "../src/lib/firstRun.ts";

const base = { creator: true, named: false, gmail: false, calendar: false, googleDone: false, notes: false, notesSkipped: false, notesDone: false, brainDone: true };

test("the person who made the workspace names it first; a teammate starts at Google", () => {
  assert.deepEqual(firstRunSteps({ creator: true }), ["workspace", "brain", "google", "notes", "agent", "setup"]);
  assert.deepEqual(firstRunSteps({ creator: false }), ["google", "notes", "agent", "setup"]);
  assert.equal(currentStep(base), "workspace");
  assert.equal(currentStep({ ...base, creator: false }), "google");
});

test("the maker sees the GTM Brain researched right after the website; a teammate never does (GET-1418)", () => {
  const named = { ...base, named: true, brainDone: false };
  assert.equal(currentStep({ ...named, named: false }), "workspace", "the website comes first");
  assert.equal(currentStep(named), "brain");
  assert.equal(currentStep({ ...named, brainDone: true }), "google");
  assert.equal(currentStep({ ...named, creator: false }), "google");
});

test("Google needs both Gmail and Calendar, and stays until Continue so another inbox can be added", () => {
  const named = { ...base, named: true };
  assert.equal(currentStep({ ...named, gmail: true }), "google");
  assert.equal(currentStep({ ...named, gmail: true, calendar: true }), "google");
  // Google is optional (GET-1504): Skip, or Continue with one of the two, moves on.
  assert.equal(currentStep({ ...named, googleDone: true }), "notes", "Skip moves on with nothing connected");
  assert.equal(currentStep({ ...named, calendar: true, googleDone: true }), "notes", "Continue with only one connected moves on");
  assert.equal(currentStep({ ...named, gmail: true, calendar: true, googleDone: true }), "notes");
});

test("notes stay put after a connection until Continue; Skip works with none", () => {
  const google = { ...base, named: true, gmail: true, calendar: true, googleDone: true };
  assert.equal(currentStep(google), "notes");
  assert.equal(currentStep({ ...google, notes: true }), "notes", "connecting one notetaker does not move on");
  assert.equal(currentStep({ ...google, notes: true, notesDone: true }), "agent", "after notes comes your agent (GET-1453)");
  assert.equal(currentStep({ ...google, notesDone: true }), "notes", "Continue needs a connected notetaker");
  assert.equal(currentStep({ ...google, notesSkipped: true }), "agent");
});

test("no AI subscription step: after notes, everyone connects their agent, then setup (GET-1453)", () => {
  const notes = { ...base, named: true, gmail: true, calendar: true, googleDone: true, notesSkipped: true };
  assert.equal(currentStep(notes), "agent");
  assert.equal(currentStep({ ...notes, creator: false }), "agent");
  assert.equal(currentStep({ ...notes, agentDone: true }), "setup");
});

test("a domain is read from a URL, an email or a bare name", () => {
  assert.equal(cleanDomain("https://www.Acme.com/about"), "acme.com");
  assert.equal(cleanDomain("ana@acme.io"), "acme.io");
  assert.equal(cleanDomain("acme"), null);
  assert.equal(cleanDomain(""), null);
  assert.equal(nameFromDomain("acme-labs.com"), "Acme Labs");
});

test("the setting-up checklist names the website only when there is one (GET-1428)", () => {
  assert.equal(setupLines("acme.com")[0].detail, "Saved from acme.com");
  assert.equal(setupLines(null).some((l) => l.detail.includes(".com")), false);
  assert.equal(setupLines("acme.com").length, 5);
});

test("each step shows 3 seconds, 15 at most in all", () => {
  assert.equal(SETUP_MAX_MS, 15_000);
  assert.equal(setupStepMs(5), 3_000);
  assert.equal(setupStepMs(4), 3_000);
  assert.equal(setupStepMs(6), 2_500);
  assert.equal(setupStepMs(10), 1_500);
  assert.equal(setupStepMs(1), 3_000);
  assert.equal(setupStepMs(setupLines("acme.com").length) * setupLines("acme.com").length, 15_000, "5 lines take the full 15 seconds");
  for (let n = 1; n <= 12; n++) assert.ok(setupStepMs(n) * n <= SETUP_MAX_MS);
});
