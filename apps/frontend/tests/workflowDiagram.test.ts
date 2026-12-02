// The workflow diagram (GET-1375, shortened in GET-1381): short titles with real logos, the trigger in
// exact words, memory steps folded into the AI step they feed, a step and what it makes as one card,
// AI steps with Root's mark (never a model vendor's), and the run as a live table.
//
// Run: node --test apps/frontend/tests/workflowDiagram.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  aiTitle, clockWords, diagramEdges, diagramNodes, edgeLabel, runTable, triggerTitle, triggerWords, zoneName, AI_SUB, LOGOS, WIN_LOSS_COLUMNS,
  type LoggedStep, type WfRow, type WfStep,
} from "../src/lib/workflowView.ts";

const eachDeal: WfRow = {
  name: "Win/loss: each closed deal", when: "deal_closed_won",
  trigger_config: { also: [{ kind: "deal_closed_lost" }] },
  steps: [
    { id: "m", type: "memory", config: {} },
    { id: "w", type: "agent", config: { mode: "pick", job: "win_loss_reason", model: "sonnet" } },
    { id: "r", type: "save_rows", config: { table: "Win/loss" } },
  ],
};
const quarterlySteps: WfStep[] = [
  { id: "m", type: "memory", config: { deals: { since: "quarter" } } },
  { id: "w", type: "agent", config: { mode: "pick", job: "win_loss_reason" } },
  { id: "r", type: "save_rows", config: { table: "Win/loss" } },
  { id: "m2", type: "memory", config: { table: { name: "Win/loss" } } },
  { id: "p", type: "agent", config: { mode: "pick", job: "win_loss_report" } },
  { id: "d", type: "save_dashboard", config: { template: "win_loss" } },
];
const quarterly: WfRow = { name: "Q", when: "clock", trigger_config: { frequency: "quarterly", at: "08:00", day_of_month: 1, timezone: "Europe/Berlin" }, steps: quarterlySteps };

// ── Trigger text ─────────────────────────────────────────────────────────────

test("trigger text: exactly when, from frequency, day, time and zone", () => {
  assert.equal(clockWords(quarterly), "1st of each quarter, 08:00 (Berlin)");
  assert.equal(clockWords({ name: "x", when: "clock", trigger_config: { frequency: "weekly", at: "08:00", day_of_week: "monday" } }), "Mondays, 08:00");
  assert.equal(clockWords({ name: "x", when: "clock", trigger_config: { frequency: "weekly", day_of_week: 5, at: "16:30", timezone: "America/New_York" } }), "Fridays, 16:30 (New York)");
  assert.equal(clockWords({ name: "x", when: "clock", trigger_config: { frequency: "monthly", day_of_month: 15 } }), "15th of each month, 08:00");
  assert.equal(clockWords({ name: "x", when: "clock", trigger_config: { frequency: "daily", at: "07:30", weekdays_only: true } }), "Weekdays, 07:30");
  assert.equal(clockWords({ name: "x", when: "clock", trigger_config: { frequency: "daily" } }), "Every day, 08:00");
  // The row's own columns when the trigger config leaves them out.
  assert.equal(clockWords({ name: "x", when: "clock", frequency: "quarterly", at_time: "09:00:00", day_of_month: 3, timezone: "Europe/London" }), "3rd of each quarter, 09:00 (London)");
  assert.equal(zoneName("UTC"), "UTC");
  assert.equal(zoneName(null), "");
  // The workflows list and the diagram's start card say the same.
  assert.equal(triggerWords(quarterly), "1st of each quarter, 08:00 (Berlin)");
  assert.equal(triggerTitle(quarterly), "1st of each quarter, 08:00 (Berlin)");
  assert.equal(triggerTitle({ name: "x", when: "manual" }), "Run once");
});

// ── Folding ──────────────────────────────────────────────────────────────────

test("win/loss quarterly: trigger, Closed deals, Find the reasons, Win/loss table, Write the report, dashboard", () => {
  const nodes = diagramNodes(quarterly);
  assert.deepEqual(nodes.map(n => n.title), ["1st of each quarter, 08:00 (Berlin)", "Closed deals", "Find the reasons", "Win/loss table", "Write the report", "Win/loss dashboard"]);
  assert.deepEqual(nodes.map(n => n.kind), ["trigger", "source", "step", "step", "step", "step"]);
  assert.equal(nodes[1].logo, LOGOS.hubspot, "the deals come from HubSpot");
  assert.equal(nodes[1].step, 0, "the memory step is the Closed deals card: its counts on its edge");
  assert.equal(nodes[3].table, "Win/loss", "the table card opens the table");
  assert.equal(nodes[4].feed, 3, "the table read folds into the report");
  assert.equal(nodes[4].page, true);
});

test("each closed deal: the run's memory folds into the AI step, its counts on the edge into it", () => {
  const nodes = diagramNodes(eachDeal);
  assert.deepEqual(nodes.map(n => n.title), ["Deal closed", "HubSpot deal", "Find the reasons", "Win/loss table"]);
  assert.equal(nodes[2].feed, 0);
  const edges = diagramEdges(nodes, eachDeal.steps!, [{ step: 1, status: "ok", detail: "1 deal, 6 calls, 14 emails" }], { current: 1, started: true });
  assert.equal(edges[1].label?.text, "✓ 1 deal, 6 calls, 14 emails", "the folded memory step speaks on the line into Find the reasons");
  assert.equal(edges[2].label?.spin, true, "Find the reasons is running");
  const before = diagramEdges(nodes, eachDeal.steps!, [], { current: 0, started: true });
  assert.equal(before[1].label?.spin, true, "while memory reads, the line into the AI step spins");
  const failed = diagramEdges(nodes, eachDeal.steps!, [{ step: 1, status: "failed", detail: "x" }], { started: true });
  assert.equal(failed[1].tone, "failed");
});

test("a memory step that feeds nothing stays a card; one past an AI step is not folded into it", () => {
  const nodes = diagramNodes({ name: "x", when: "manual", steps: [
    { id: "a", type: "agent", config: { mode: "write", prompt: "Summarise" } }, { id: "m", type: "memory", config: {} },
  ] });
  assert.deepEqual(nodes.map(n => n.title), ["Run once", "Summarise", "Root memory"]);
});

// ── No vendor logos on AI steps ──────────────────────────────────────────────

test("AI steps carry Root's mark and 'On your plan', never Claude's or Codex's", () => {
  const nodes = [...diagramNodes(quarterly), ...diagramNodes(eachDeal)].filter(n => n.glyph === "ai");
  assert.ok(nodes.length);
  for (const n of nodes) {
    assert.equal(n.logo, LOGOS.root);
    assert.equal(n.sub, AI_SUB);
  }
  assert.equal(AI_SUB, "On your plan");
  assert.equal("claude" in LOGOS, false);
  assert.equal("codex" in LOGOS, false);
  assert.equal(aiTitle({ mode: "write", prompt: "Tell me something nice." }), "Root analysis");
  assert.equal(aiTitle({ mode: "write", prompt: "Write the quarterly win/loss report for the leadership team." }), "Write the report");
  assert.equal(aiTitle({ label: "Read closed deals" }), "Read closed deals");
});

test("the edge says what the step did, short", () => {
  assert.deepEqual(edgeLabel("memory", { step: 1, status: "ok", detail: "14 deals, 38 calls, 112 emails, 6 objections" }), { tone: "ok", text: "✓ 14 deals, 38 calls, 112 emails" });
  assert.equal(edgeLabel("save_rows", { step: 3, status: "ok", detail: "Saved 14 rows to Win/loss" })!.text, "✓ 14 rows");
  assert.equal(edgeLabel("save_rows", { step: 3, status: "ok", detail: "Saved to Win/loss: 4 new, 2 updated, kept your edits on 1" })!.text, "✓ 4 new, 2 updated");
  assert.equal(edgeLabel("save_rows", { step: 3, status: "ok", detail: "Saved to Win/loss: no change" })!.text, "✓ no change");
  assert.equal(edgeLabel("agent", { step: 2, status: "ok", detail: "Found the reason for 1 deal" })!.text, "✓ 1 deal");
  assert.equal(edgeLabel("agent", { step: 2, status: "running" })!.spin, true);
  assert.equal(edgeLabel("save_rows", { step: 3, status: "failed", detail: "x" })!.tone, "failed");
  assert.equal(edgeLabel("agent", null), null);
});

// ── The run table ────────────────────────────────────────────────────────────

const ITEMS = [
  { key: "d1", name: "Harborline renewal", deal_id: "d1", account_id: "c1", outcome: "lost", amount: 24000, closed: "2026-10-20", url: "https://app.hubspot.com/contacts/42/record/0-3/1", evidence: "6 calls, 14 emails", crm_reason: "Price" },
  { key: "d2", name: "Fernpoint pilot", deal_id: "d2", account_id: "c2", outcome: "won", amount: 9000, closed: "2026-10-22", evidence: "2 calls", crm_reason: null },
  { key: "d3", name: "Lumen expansion", deal_id: "d3", account_id: "c3", outcome: "lost", amount: 40000, closed: "2026-10-28", evidence: "Nothing on file", history: "reading" as const },
];

test("run table: the deals found, then the reason cells spin while the reason step runs", () => {
  const log: LoggedStep[] = [{ step: 1, status: "ok", type: "memory", detail: "2 deals", items: ITEMS }];
  const t = runTable(quarterlySteps, log, { current: 1 })!;
  assert.deepEqual(t.columns, WIN_LOSS_COLUMNS, "the Win/loss table's own columns");
  assert.deepEqual(t.rows.map(r => r.state), ["running", "running", "reading"]);
  assert.deepEqual(t.rows[0].cells.amount, { text: "$24,000" });
  assert.deepEqual(t.rows[0].cells.closed, { text: "20 Oct 2026" });
  assert.deepEqual(t.rows[0].cells.evidence, { text: "6 calls, 14 emails" });
  assert.deepEqual(t.rows[0].cells.main_reason, { text: "", spin: true });
  assert.deepEqual(t.rows[2].cells.main_reason, { text: "Reading history" }, "never 'Not enough evidence' while its history is read");
  assert.equal(t.rows[0].url, "https://app.hubspot.com/contacts/42/record/0-3/1");
  assert.equal(t.table, "Win/loss");
});

test("run table: rows appear while the memory step reads, before it is done", () => {
  const t = runTable(quarterlySteps, [{ step: 1, status: "running", type: "memory", items: ITEMS.slice(0, 1) }], { current: 0 })!;
  assert.equal(t.finding, true);
  assert.deepEqual(t.rows.map(r => r.name), ["Harborline renewal"]);
  assert.equal(runTable(quarterlySteps, [], { current: 0 })!.rows.length, 0, "before the first deal, an empty table that says it is looking");
  assert.equal(runTable(quarterlySteps, [], { current: -1 }), null, "a run that found nothing has no table");
});

test("run table: reasons fill in, saved rows check, a row with hand edits says Edited, a failure says why", () => {
  const log: LoggedStep[] = [
    { step: 1, status: "ok", type: "memory", items: ITEMS },
    { step: 2, status: "ok", type: "agent", item_results: [
      { key: "d1", name: "Harborline renewal", main_reason: "Lost to a competitor: Lumen Desk", confidence: "Proven", agrees_with_crm: "Differs", status: "ok" },
      { key: "d2", name: "Fernpoint pilot", status: "failed", why: "No answer for this deal" },
    ] },
    { step: 3, status: "ok", type: "save_rows", saved: [{ id: "rec1", name: "Harborline renewal", key: "d1", state: "updated", edited: ["competitor"] }] },
  ];
  const t = runTable(quarterlySteps, log, { current: 4 })!;
  const [a, b, c] = t.rows;
  assert.equal(a.state, "edited");
  assert.match(a.note!, /Kept your edits: competitor/);
  assert.deepEqual(a.cells.main_reason, { text: "Lost to a competitor: Lumen Desk" });
  assert.deepEqual(a.cells.confidence, { text: "Proven" });
  assert.equal(a.recordId, "rec1");
  assert.equal(b.state, "failed");
  assert.deepEqual(b.cells.main_reason, { text: "No answer for this deal" });
  assert.equal(c.state, "reading");
});

test("run table: a workflow with no table output shows the deals as its progress", () => {
  const steps: WfStep[] = [{ id: "m", type: "memory", config: { deals: { since: "quarter" } } }, { id: "a", type: "agent", config: { mode: "write", prompt: "Review the pipeline" } }];
  const t = runTable(steps, [{ step: 1, status: "ok", type: "memory", items: [{ key: "d1", name: "Harborline renewal", stage: "Negotiation", amount: 5000 }] }], { current: 1 })!;
  assert.equal(t.table, null);
  assert.deepEqual(t.columns.map(c => c.label), ["Stage", "Amount"]);
});

// GET-1556: a data step's line says what it found, the ICP check how many of how many fit.
test("data steps say what they found on their line", () => {
  assert.equal(edgeLabel("linkedin_posts", { step: 1, status: "ok", detail: "Found 2 posts" })!.text, "✓ 2 posts");
  assert.equal(edgeLabel("linkedin_engagers", { step: 2, status: "ok", detail: "Found 58 people, 41 with their company looked up" })!.text, "✓ 58 people");
  assert.equal(edgeLabel("find_companies", { step: 1, status: "ok", detail: "Found 5 companies: 2 New funding, 1 competitor left out" })!.text, "✓ 5 companies");
  assert.equal(edgeLabel("icp_check", { step: 3, status: "ok", detail: "7 fit the ICP (4 Founder-led), 51 didn't" })!.text, "✓ 7 of 58 fit");
  assert.equal(edgeLabel("icp_check", { step: 3, status: "ok", detail: "0 fit the ICP, 58 didn't" })!.text, "✓ 0 of 58 fit");
  assert.equal(edgeLabel("find_email", { step: 4, status: "ok", detail: "No posts to read" })!.text, "✓ Done");
});
