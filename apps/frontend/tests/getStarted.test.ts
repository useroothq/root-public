// The Get started stepper's steps (GET-622), pinned.
//
// Run: node --test apps/frontend/tests/getStarted.test.ts

import { test } from "node:test";
import assert from "node:assert/strict";
import { BACKFILL_COMMAND, backfillCommand, backfillCount, planFitLine, setupDone, syncHeadline, setupLocked, setupSteps, stepStatus, syncDoneDue, syncDoneMayOpen, topButton, runnerCommand, syncShare, syncPercent, keepMax, syncCountLine, readingQueuePercent } from "../src/lib/getStarted.ts";

type C = Parameters<typeof setupSteps>[0];
const base: C = {
  crm: { done: true, provider: "hubspot", imported: true, accounts: 5200 },
  mail: { done: true, providers: ["gmail"] },
  notes: { done: true, providers: ["fireflies"] },
  backfill: { state: "running", started: true },
  seat: "founder",
  api_key: { created: true, used: false },
};

test("a founder has four steps; done comes from the checklist", () => {
  const s = setupSteps(base);
  assert.deepEqual(s.map((x) => x.key), ["crm", "tools", "backfill", "agent"]);
  assert.deepEqual(s.map((x) => x.done), [true, true, true, false]);
});

test("an invited member has no CRM step", () => {
  const s = setupSteps({ ...base, seat: "member", crm: { done: false, provider: null, imported: false, accounts: 0 } });
  assert.deepEqual(s.map((x) => x.key), ["tools", "backfill", "agent"]);
});

test("tools are done only when both mail and notes are", () => {
  const s = setupSteps({ ...base, notes: { done: false, providers: [] } });
  assert.equal(s.find((x) => x.key === "tools")!.done, false);
});

test("the agent step is done on the key's first call, not on creating it", () => {
  assert.equal(setupSteps(base).at(-1)!.done, false);
  assert.equal(setupSteps({ ...base, api_key: { created: true, used: true } }).at(-1)!.done, true);
});

test("rail status lines say only what the data says", () => {
  assert.equal(stepStatus("crm", base, null), "HubSpot · 5,200 accounts");
  assert.equal(stepStatus("crm", { ...base, crm: { ...base.crm, imported: false } }, null), "HubSpot · importing");
  assert.equal(stepStatus("tools", base, null), "Gmail, Fireflies");
  assert.equal(stepStatus("tools", { ...base, mail: { done: true, providers: ["gmail", "gmail_oauth"] }, notes: { done: false } }, null), "Gmail");
  assert.equal(stepStatus("backfill", base, { state: "running", progress: { pct: 71, read: 2140, to_read: 3000 } }), "2,140 of 3,000");
  assert.equal(stepStatus("backfill", base, { state: "running", progress: { pct: 40, read: 12 } }), "40%");
  assert.equal(stepStatus("backfill", { ...base, backfill: { state: "done", started: true } }, null), "Done");
  assert.equal(stepStatus("backfill", { ...base, backfill: { state: "none", started: false } }, null), "Not started");
  assert.equal(stepStatus("agent", base, null), "Claude Code, MCP or API");
  assert.equal(stepStatus("agent", { ...base, api_key: { created: true, used: true } }, null), "Connected");
});

test("backfill count: read of to_read when known, 100% when done", () => {
  assert.deepEqual(backfillCount({ state: "running", progress: { pct: 71, read: 2140, to_read: 3000 } }), { read: 2140, of: 3000, pct: 71 });
  assert.deepEqual(backfillCount({ state: "running", progress: { pct: 5, read: null } }), { read: 0, of: null, pct: 5 });
  assert.deepEqual(backfillCount({ state: "done", progress: { pct: 98, read: 900, to_read: 900 } }), { read: 900, of: 900, pct: 100 });
});

test("starting free settles the backfill step until the upgrade (GET-682)", () => {
  const free = { ...base, plan: { live: false, free: true }, backfill: { state: "waiting" as const, started: false, start_on_payment: true } };
  assert.equal(setupSteps(free).find((x) => x.key === "backfill")?.done, true);
  assert.equal(stepStatus("backfill", free, null), "Runs when you upgrade");
  // Not on Free, or never chose: still waiting on a decision.
  const undecided = { ...free, backfill: { state: "waiting" as const, started: false } };
  assert.equal(setupSteps(undecided).find((x) => x.key === "backfill")?.done, false);
  const paidButWaiting = { ...free, plan: { live: true, free: false } };
  assert.equal(setupSteps(paidButWaiting).find((x) => x.key === "backfill")?.done, false);
});

test("the dialog locks only for an unpaid founder who has not started reading", () => {
  const none = { ...base, backfill: { state: "none" as const, started: false } };
  assert.equal(setupLocked(none), true);
  assert.equal(setupLocked(base), false);
  // An invited member with no backfill of their own joins a workspace that has records.
  assert.equal(setupLocked({ ...none, seat: "member" }), false);
  // A paid workspace is never trapped on a step it may not be able to finish.
  assert.equal(setupLocked({ ...none, plan: { live: true } }), false);
});

test("the plan is checked against a month like their last one (GET-682)", async () => {
  const { planFit } = await import("../src/lib/getStarted.ts");
  const tiers = [{ credits: 960, priceUsd: 49 }, { credits: 2000, priceUsd: 99 }, { credits: 4000, priceUsd: 199 }];
  assert.deepEqual(planFit(1600, 960, tiers), { monthly: 1600, plan: 960, rec: { credits: 2000, priceUsd: 99 } });
  assert.equal(planFit(800, 960, tiers), null, "covered");
  assert.equal(planFit(1600, null, tiers), null, "Free or unpaid: the picker says it instead");
  assert.equal(planFit(null, 960, tiers), null, "nothing counted");
  assert.equal(planFit(9000, 4000, tiers), null, "already on the largest bundle: nothing to move to");
});

import { notInCrmLine, toolName } from "../src/lib/getStarted.ts";

test("the backfill step names the people the meeting notes add that are not in the CRM (GET-788)", () => {
  assert.equal(notInCrmLine({ people: 12, accounts: 4 }), "12 people and 4 companies from your meeting notes aren't in your CRM. They're added too, tagged Not in CRM.");
  assert.equal(notInCrmLine({ people: 1, accounts: 0 }), "1 person from your meeting notes isn't in your CRM. They're added too, tagged Not in CRM.");
  assert.equal(notInCrmLine({ people: 0, accounts: 0 }), null);
  assert.equal(notInCrmLine(null), null);
});

// ── The sync flow (GET-1087) ─────────────────────────────────────────────────

const syncFlow: C = {
  ...base, flow: "sync", plan: { live: false },
  crm: { done: false, provider: null, imported: false, accounts: 0 },
  mail: { done: false }, notes: { done: false }, backfill: { state: "none", started: false },
};

test("the sync flow is email, notetaker, CRM, agent, and no backfill step", () => {
  assert.deepEqual(setupSteps(syncFlow).map((s) => s.key), ["email", "notes", "crm", "agent"]);
});

test("an invited member never sees the CRM step", () => {
  assert.deepEqual(setupSteps({ ...syncFlow, seat: "member" }).map((s) => s.key), ["email", "notes", "agent"]);
});

test("the unpaid lock is gone on the sync flow and stays on the old one", () => {
  assert.equal(setupLocked(syncFlow), false);
  assert.equal(setupLocked({ ...syncFlow, flow: "backfill" }), true);
});

test("skipping settles a step, the agent's included: it can wait", () => {
  assert.equal(setupDone(syncFlow, new Set(["email", "notes", "crm"] as const)), false);
  assert.equal(setupDone(syncFlow, new Set(["email", "notes", "crm", "agent"] as const)), true);
  assert.equal(setupDone({ ...syncFlow, api_key: { created: true, used: true } }, new Set(["email", "notes", "crm"] as const)), true);
});

test("the top bar's one button: Syncing…, then Sync done until the history is read, then gone (GET-1205)", () => {
  const running = { ...syncFlow, sync: { state: "running", counts: null, seen: false, finished_at: null } } as C;
  const done = { ...running, sync: { ...running.sync!, state: "done" } } as C;
  assert.equal(topButton(running), "syncing");
  assert.equal(topButton({ ...running, history_read: { state: "done" } }), "syncing", "a new sync shows over an old read");
  assert.equal(topButton(syncFlow), "none", "no sync, no button: no Get started any more");
  assert.equal(topButton({ ...syncFlow, api_key: { created: false, used: false } }), "none");
  assert.equal(topButton(done), "none", "no Sync done button (GET-1464)");
  assert.equal(topButton({ ...done, history_read: { state: "none" } }), "none");
  assert.equal(topButton({ ...done, history_read: { state: "paused" } }), "none", "a read nobody answers: no button either");
  assert.equal(topButton({ ...done, history_read: { state: "running" } }), "reading");
  assert.equal(topButton({ ...done, history_read: { state: "done" } }), "none");
  for (const state of ["failed", "stopped", "none"] as const) assert.equal(topButton({ ...done, sync: { ...done.sync!, state } }), "none", state);
});

test("Sync done does not wait on the agent step, only on a data step someone is on", () => {
  const done = { ...syncFlow, mail: { done: true, providers: ["gmail_oauth"] }, notes: { done: true }, crm: { ...syncFlow.crm, done: true }, sync: { state: "done", counts: { accounts: 1, people: 2, conversations: 3 }, seen: false, finished_at: null } } as C;
  assert.equal(syncDoneMayOpen(done, { panelOpen: false, connecting: false }), true);
  assert.equal(syncDoneMayOpen(done, { panelOpen: true, connecting: false }), true, "sat on the agent step");
  assert.equal(syncDoneMayOpen(done, { panelOpen: false, connecting: true }), false);
  const notesOpen = { ...done, notes: { done: false } } as C;
  assert.equal(syncDoneMayOpen(notesOpen, { panelOpen: true, connecting: false }), false);
  assert.equal(syncDoneMayOpen(notesOpen, { panelOpen: false, connecting: false }), true);
  assert.equal(syncDoneMayOpen({ ...done, sync: { ...done.sync!, seen: true } }, { panelOpen: false, connecting: false }), false);
});

test("the pop-up is due once, when the sync is done", () => {
  const done = (seen: boolean) => ({ ...syncFlow, sync: { state: "done", counts: { accounts: 1, people: 2, conversations: 3 }, seen, finished_at: null } }) as C;
  assert.equal(syncDoneDue(done(false)), true);
  assert.equal(syncDoneDue(done(true)), false);
  assert.equal(syncDoneDue(syncFlow), false);
});

test("plan fit is one line in conversations, names the plan, and above Team it's Managed (GET-1799)", () => {
  const sizes = [{ id: "level_1", name: "Starter", conversations: 500 }, { id: "level_2", name: "Team", conversations: 2000 }];
  assert.deepEqual(planFitLine({ monthly_conversations: 320, sizes, recommended: "level_1" }),
    { lead: "About 320 conversations a month.", rec: "Starter fits.", level: "level_1" });
  assert.deepEqual(planFitLine({ monthly_conversations: 1600, sizes, recommended: "level_2" }),
    { lead: "About 1,600 conversations a month.", rec: "Team fits.", level: "level_2" });
  assert.deepEqual(planFitLine({ monthly_conversations: 12000, sizes, recommended: "white_glove" }),
    { lead: "About 12,000 conversations a month.", rec: "Managed fits. Talk to us.", level: null });
  // Never a price or credits.
  assert.doesNotMatch(JSON.stringify(planFitLine({ monthly_conversations: 1600, sizes, recommended: "level_2" })), /\$|credit/i);
  assert.equal(planFitLine(null), null);
  assert.equal(planFitLine({ monthly_conversations: 0, sizes, recommended: "level_1" }), null);
});

test("A's command works from nothing, and a later tool gets its own line (GET-1087)", () => {
  assert.equal(BACKFILL_COMMAND, "npx @useroothq/cli@latest backfill");
  const sync = { state: "done", counts: null, seen: false, finished_at: null } as const;
  assert.equal(syncHeadline({ ...sync, latest: { tools: ["fireflies"], new_conversations: 12 } }), "Fireflies synced: 12 new conversations");
  assert.equal(syncHeadline({ ...sync, latest: { tools: ["gmail_oauth", "fathom"], new_conversations: 1 } }), "Gmail and Fathom synced: 1 new conversation");
  assert.equal(syncHeadline({ ...sync, latest: null }), null, "the first sync is the whole Sync done");
  assert.equal(syncHeadline(null), null);
});

test("the app's backfill command names its workspace", () => {
  assert.equal(backfillCommand("ws-1"), "npx @useroothq/cli@latest backfill --workspace ws-1");
  assert.equal(backfillCommand(""), BACKFILL_COMMAND);
});

test("tool names read as words, and the sync bar is only real numbers", () => {
  assert.equal(toolName("google_calendar"), "Google Calendar");
  assert.equal(toolName("cal_com"), "Cal.com");
  assert.equal(toolName("some_new_tool"), "Some New Tool");
  assert.equal(syncShare({ done: 1, total: 4 }), 25);
  assert.equal(syncShare({ done: 0, total: 0 }), null);
  assert.equal(syncShare(null), null);
});

test("the bar is the API's percent out of 100, capped below done, or an older API's finished sources (GET-1196)", () => {
  assert.equal(syncPercent({ percent: 34 }), 34);
  assert.equal(syncPercent({ percent: 100 }), 99, "100 is the Sync done pop-up's");
  assert.equal(syncPercent({ queued: true, percent: 10 }), null, "waiting: the sliding bar");
  assert.equal(syncPercent({ percent: null, finished: { done: 1, total: 4 } }), 25);
  assert.equal(syncPercent({ percent: null }), null);
  assert.equal(syncPercent(null), null);
});

test("the bar never goes back within a run, and a new run starts over (GET-1196)", () => {
  let s = keepMax(null, "r1", 2);
  s = keepMax(s, "r1", 3);
  assert.equal(s.pct, 3);
  s = keepMax(s, "r1", 1);
  assert.equal(s.pct, 3, "a lower poll keeps the most seen");
  s = keepMax(s, "r1", null);
  assert.equal(s.pct, 3, "a poll with no number keeps the last");
  s = keepMax(s, "r2", 0);
  assert.deepEqual(s, { run: "r2", pct: 0 });
});

test("under the bar: what the running source filed of what it listed (GET-1196)", () => {
  assert.equal(syncCountLine({ done: 120, total: 480, unit: "emails" }), "120 of 480 emails");
  assert.equal(syncCountLine({ done: 3, total: 1, unit: "meetings" }), "1 of 1 meeting");
  assert.equal(syncCountLine({ done: 0, total: 12, unit: "events" }), "0 of 12 calendar events");
  assert.equal(syncCountLine({ done: 5, total: 0, unit: "emails" }), null);
  assert.equal(syncCountLine({ queued: true, done: 1, total: 2 }), null);
  assert.equal(syncCountLine({ percent: 40 }), null);
});

// ── GET-1208: Backfilling 34% with its time left; nothing once it is done (GET-1766) ──
import { backfillPercent, backfillCountLine, backfillNote, backfillSources, backfillStats, etaLabel } from "../src/lib/getStarted.ts";

test("the top bar: Backfilling while the read runs, nothing once it is done", () => {
  const sync = { state: "done", counts: { accounts: 1, people: 1, conversations: 1 }, seen: true, finished_at: null } as const;
  const c = { ...base, sync } as C;
  const progress = { percent: 34, done: 1240, total: 3600, unit: "conversations", eta_seconds: 21600 };
  assert.equal(topButton({ ...c, history_read: { state: "running", progress } }), "reading");
  assert.equal(topButton({ ...c, history_read: { state: "done", report: { job_id: "j", seen: false } } }), "none", "the app hosts no report to open");
  assert.equal(topButton({ ...c, history_read: { state: "done", report: null } }), "none", "a read we ran has no report");
  assert.equal(topButton({ ...c, sync: { ...sync, state: "running" }, history_read: { state: "done", report: { job_id: "j", seen: false } } }), "syncing", "a new sync shows over it");
  assert.equal(topButton({ ...c, sync: null, history_read: { state: "running", progress } }), "reading", "a backfill with no sync behind it shows too");
  assert.equal(topButton({ ...c, history_read: { state: "paused", progress } }), "none", "paused: no button");
});

test("Backfilling's bar and percent: 0 to 99, and no number until there is one", () => {
  assert.equal(backfillPercent({ percent: 34.7, done: 1, total: 3, unit: "conversations", eta_seconds: null }), 34);
  assert.equal(backfillPercent({ percent: 100, done: 3, total: 3, unit: "conversations", eta_seconds: null }), 99);
  assert.equal(backfillPercent({ percent: null, done: 3, total: null, unit: "conversations", eta_seconds: null }), null);
  assert.equal(backfillPercent(null), null);
});

// ── GET-1211: the Backfilling pop-up is Syncing's, with three counts of what it has filed ──────
test("Facts, Signals, Commitments, in Syncing's row, or no row when the API cannot say", () => {
  assert.deepEqual(backfillStats({ facts: 42, signals: 7, commitments: 5 }), [["Facts", 42], ["Signals", 7], ["Commitments", 5]]);
  assert.equal(backfillStats(null), null);
  assert.equal(backfillStats(undefined), null, "an older API");
});

test("what the backfill reads: each inbox by address, then each notetaker once", () => {
  const c = { mail: { done: true, providers: ["gmail_oauth"], accounts: ["ana@harborline.example", "ana.r@harborline.example"] }, notes: { done: true, providers: ["granola", "fireflies"] } };
  assert.deepEqual(backfillSources(c), [
    { tool: "gmail_oauth", account: "ana@harborline.example" }, { tool: "gmail_oauth", account: "ana.r@harborline.example" },
    { tool: "granola", account: null }, { tool: "fireflies", account: null },
  ]);
  assert.deepEqual(backfillSources({ mail: { done: true, providers: ["gmail"] }, notes: { done: false } }), [{ tool: "gmail", account: null }], "no address yet: the tool");
  assert.deepEqual(backfillSources({ mail: { done: false }, notes: { done: false } }), []);
});

test("the time left is its own sentence, then when the report comes", () => {
  assert.deepEqual(backfillNote(5 * 3600), ["About 5 hours left.", "Your report is ready when it's done."]);
  assert.deepEqual(backfillNote(null), ["Working out the time left from how fast it reads.", "Your report is ready when it's done."]);
});

test("conversations read of the total", () => {
  assert.equal(backfillCountLine({ percent: 34, done: 1240, total: 3600, unit: "conversations", eta_seconds: null }), "1,240 of 3,600 conversations");
  assert.equal(backfillCountLine({ percent: null, done: 12, total: null, unit: "conversations", eta_seconds: null }), "12 conversations");
  assert.equal(backfillCountLine({ percent: null, done: 0, total: null, unit: "conversations", eta_seconds: null }), null);
});

test("time left, rounded the way a person says it", () => {
  assert.equal(etaLabel(null), null);
  assert.equal(etaLabel(30), "Less than a minute left");
  assert.equal(etaLabel(7 * 60), "About 7 minutes left");
  assert.equal(etaLabel(41 * 60), "About 40 minutes left");
  assert.equal(etaLabel(70 * 60), "About an hour left");
  assert.equal(etaLabel(6 * 3600 + 900), "About 6 hours left");
  assert.equal(etaLabel(50 * 3600), "About 2 days left");
});

test("the runner command names the agent when one is picked (GET-1464)", () => {
  assert.equal(runnerCommand("ws1", "codex"), "npx @useroothq/cli@latest runner install --agent codex --workspace ws1");
  assert.equal(runnerCommand("ws1"), "npx @useroothq/cli@latest runner install --workspace ws1");
});

test("Reading shows while calls and threads wait to be read, below Syncing and Backfilling (GET-1752)", () => {
  const done = { ...syncFlow, sync: { state: "done", counts: null, seen: false, finished_at: null } } as C;
  const q = { read: 30, waiting: 10, failed: 0, on_runner: true };
  assert.equal(topButton({ ...done, reading_queue: q }), "queue");
  assert.equal(topButton({ ...done, reading_queue: { ...q, waiting: 0 } }), "none", "nothing waits: no button");
  assert.equal(topButton({ ...done, reading_queue: null }), "none");
  assert.equal(topButton({ ...done, sync: { ...done.sync!, state: "running" }, reading_queue: q }), "syncing");
  assert.equal(topButton({ ...done, history_read: { state: "running" }, reading_queue: q }), "reading");
  assert.equal(readingQueuePercent(q), 75);
  assert.equal(readingQueuePercent({ read: 0, waiting: 0, failed: 0, on_runner: false }), null);
});
