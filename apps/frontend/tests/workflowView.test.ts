// Workflows, read-only (GET-1371): the trigger in words, plain step titles, health from the last
// three runs, and the definition rendered as code.
//
// Run: node --test apps/frontend/tests/workflowView.test.ts

import { test } from "node:test";
import assert from "node:assert/strict";
import { runOutputs, codeTokens, duration, healthOf, runWord, stepResult, stepTitle, triggerShort, triggerWords, workflowCode, isDataOnly, type WfRow } from "../src/lib/workflowView.ts";

const winLoss: WfRow = {
  name: "Quarterly win/loss", description: "Why we won and lost, by theme", when: "clock",
  trigger_config: { frequency: "quarterly", at: "08:00" },
  steps: [
    { id: "s1", type: "agent", config: { mode: "write", label: "Read closed deals", prompt: "Read every deal closed this quarter.", model: "root" } },
    { id: "s2", type: "agent", config: { mode: "write", prompt: "Group why we won and lost into themes.\nCounts and quotes." } },
    { id: "s3", type: "document", config: { title: "Win/loss report" } },
    { id: "s4", type: "save_rows", config: { table: "Target accounts" } },
    { id: "s5", type: "slack", config: { channel: "#sales", text: "" } },
  ],
};

test("the trigger reads in words", () => {
  assert.equal(triggerWords(winLoss), "1st of each quarter, 08:00");
  assert.equal(triggerShort(winLoss), "1st of each quarter, 08:00");
  assert.equal(triggerWords({ name: "x", when: "clock", frequency: "weekly", at_time: "09:30:00" }), "Mondays, 09:30");
  assert.equal(triggerWords({ name: "x", when: "clock", trigger_config: { frequency: "monthly", day_of_month: 2 } }), "2nd of each month, 08:00");
  assert.equal(triggerWords({ name: "x", when: "deal_closed_won", trigger_config: { also: [{ kind: "deal_closed_lost" }] } }), "After a deal closes");
  assert.equal(triggerWords({ name: "x", when: "deal_closed_won" }), "After a deal is won");
  assert.equal(triggerWords({ name: "x", when: "before_meeting", offset_minutes: 60 }), "1 hour before a meeting");
  assert.equal(triggerWords({ name: "x", when: "health_changed" }, () => "When account health changes"), "When account health changes");
});

test("steps get plain titles; a title the agent gave wins", () => {
  const s = winLoss.steps!;
  assert.equal(stepTitle(s[0]), "Read closed deals");
  assert.equal(stepTitle(s[1]), "Find the reasons", "a short title, never the prompt");
  assert.equal(stepTitle(s[2]), "Save to Pages");
  assert.equal(stepTitle(s[3]), "Save to Target accounts");
  assert.equal(stepTitle(s[4]), "Post to #sales");
  assert.equal(stepTitle({ id: "x", type: "agent", config: { mode: "pick", job: "follow_up" } }), "Draft a follow-up");
});

test("health is the last three runs: none, ok, or failing with the reason", () => {
  assert.equal(healthOf([]).state, "none");
  assert.deepEqual(healthOf([{ status: "ok", started_at: "" }, { status: "ok", started_at: "" }, { status: "ok", started_at: "" }, { status: "error", started_at: "", error: "old" }]),
    { state: "ok", text: "Last 3 ok", reason: null });
  const bad = healthOf([{ status: "ok", started_at: "" }, { status: "error", started_at: "", error: "Error: HubSpot token expired\n at x" }]);
  assert.equal(bad.state, "failing");
  assert.equal(bad.reason, "HubSpot token expired");
});

test("a run waiting on the owner's Claude or Codex says so, with how to start it (GET-1374)", () => {
  const h = healthOf([{ status: "waiting", waiting_for: "runner", started_at: "" }, { status: "ok", started_at: "" }]);
  assert.deepEqual(h, { state: "running", text: "Waiting for your Claude or Codex", reason: "Start it: root runner install" });
  assert.equal(runWord({ status: "waiting", waiting_for: "runner" }), "Waiting for your Claude or Codex");
  // A Wait step's run is still just waiting.
  assert.equal(runWord({ status: "waiting" }), "Waiting");
  assert.equal(healthOf([{ status: "waiting", started_at: "" }]).text, "Last run ok");
});

test("duration and step results", () => {
  assert.equal(duration("2026-11-16T08:00:00Z", "2026-11-16T08:00:42Z"), "42s");
  assert.equal(duration("2026-11-16T08:00:00Z", "2026-11-16T08:03:10Z"), "3m 10s");
  assert.equal(duration("2026-11-16T08:00:00Z", null), "");
  assert.deepEqual(stepResult({ step: 1, status: "ok", detail: "500 found" }), { tone: "ok", text: "✓ 500 found" });
  assert.equal(stepResult({ step: 2, status: "failed", detail: "No access" })?.text, "Failed: No access");
  assert.equal(stepResult(null), null);
});

test("the definition renders as code: config, then one call per step", () => {
  const code = workflowCode(winLoss);
  assert.match(code, /^export const config = \{\n  name: 'Quarterly win\/loss',/);
  assert.match(code, /trigger: \{ kind: 'clock', frequency: 'quarterly', at: '08:00' \}/);
  assert.match(code, /export default async function \(\) \{/);
  assert.match(code, /await steps\.document\(\{ title: 'Win\/loss report' \}\);/);
  assert.match(code, /await steps\.save_rows\(\{ table: 'Target accounts' \}\);/);
  // Multi-line prompts are template literals; the default model and empty settings are left out.
  assert.match(code, /prompt: `Group why we won and lost into themes\.\nCounts and quotes\.`/);
  assert.doesNotMatch(code, /root/);
  assert.doesNotMatch(code, /text: ''/);
  assert.equal((code.match(/await steps\./g) ?? []).length, 5);
  // Quotes inside a string are escaped.
  assert.match(workflowCode({ name: "Bob's", when: "manual", steps: [] }), /name: 'Bob\\'s'/);
});

test("code tokens rebuild the code and colour what matters", () => {
  const code = workflowCode(winLoss);
  const toks = codeTokens(code);
  assert.equal(toks.map(t => t.text).join(""), code);
  assert.ok(toks.some(t => t.kind === "kw" && t.text === "export"));
  assert.ok(toks.some(t => t.kind === "fn" && t.text === "steps.document"));
  assert.ok(toks.some(t => t.kind === "key" && t.text === "trigger"));
  assert.ok(toks.some(t => t.kind === "str" && t.text === "'Win/loss report'"));
});

test("a run's pages and rows come from its step log, and a log without them is empty", () => {
  const out = runOutputs([
    { step: 1, status: "ok", type: "agent", detail: "Wrote it" },
    { step: 3, status: "ok", type: "document", file_id: "f1", file_title: "Win/loss report" },
    { step: 4, status: "ok", type: "save_rows", table: "win_loss_themes", table_label: "Win/loss themes", count: 6 },
    { step: 5, status: "ok", type: "save_rows", table: "targets", count: 2, held: true },
    { step: 6, status: "ok", type: "save_dashboard", dashboard_id: "d1", dashboard_title: "Win/loss" },
  ]);
  assert.deepEqual(out.dashboards, [{ step: 6, id: "d1", title: "Win/loss" }]);
  assert.deepEqual(out.pages, [{ step: 3, id: "f1", title: "Win/loss report" }]);
  assert.deepEqual(out.rows, [
    { step: 4, table: "win_loss_themes", label: "Win/loss themes", count: 6, held: false, recordIds: [] },
    { step: 5, table: "targets", label: "targets", count: 2, held: true, recordIds: [] },
  ]);
  assert.deepEqual(runOutputs(null), { pages: [], rows: [], dashboards: [] });
});

// GET-1379: a run's outputs, every one, grouped by type and newest first, each linking to itself.
test("a run's outputs: tables, pages and dashboards, newest first, each with its own address", async () => {
  const { outputGroups } = await import("../src/lib/workflowView.ts");
  const g = outputGroups([
    { step: 1, status: "ok", type: "agent", document_id: "d1", name: "Find the real reason" },
    { step: 2, status: "ok", type: "save_rows", table: "win_loss", table_label: "Win/loss", count: 14, record_ids: ["r1", "r2"] },
    { step: 3, status: "ok", type: "document", file_id: "f1", file_title: "Win/loss notes" },
    { step: 4, status: "ok", type: "agent", document_id: "d2", output: { title: "Win/loss report, Q3" } },
    { step: 5, status: "ok", type: "save_dashboard", dashboard_id: "dash1", dashboard_title: "Win/loss" },
  ], { document_id: "d2", document_title: "Win/loss report, Q3" });
  assert.deepEqual(g.pages.map(p => [p.title, p.href]), [
    ["Win/loss report, Q3", "/artifacts/pages/d2"],
    ["Win/loss notes", "/artifacts?tab=pages&file=f1"],
    ["Find the real reason", "/artifacts/pages/d1"],
  ]);
  assert.deepEqual(g.tables.map(t => [t.title, t.href, t.count, t.recordIds]), [["Win/loss", "/objects/win_loss", 14, ["r1", "r2"]]]);
  // The app has no dashboard page (GET-1766): a dashboard is listed, not linked.
  assert.deepEqual(g.dashboards.map(d => [d.title, d.href]), [["Win/loss", null]]);
  // No page in the log: the run's own page.
  assert.deepEqual(outputGroups([], { document_id: "d9", document_title: "Report" }).pages.map(p => p.href), ["/artifacts/pages/d9"]);
});

test("connectors: green when done, blue while running, grey before the run", async () => {
  const { diagramEdges, diagramNodes } = await import("../src/lib/workflowView.ts");
  const row: WfRow = { name: "W", when: "clock", trigger_config: { frequency: "weekly" }, steps: [
    { id: "a", type: "agent", config: { mode: "write", prompt: "Summarise" } },
    { id: "b", type: "save_rows", config: { table: "T" } },
  ] };
  // Trigger → Summarise → T table: a step and the table it fills are one card (GET-1381).
  const nodes = diagramNodes(row);
  assert.deepEqual(nodes.map(n => n.title), ["Mondays, 08:00", "Summarise", "T table"]);
  assert.deepEqual(diagramEdges(nodes, row.steps!, null).map(e => e.tone), ["idle", "idle"]);
  const running = diagramEdges(nodes, row.steps!, [{ step: 1, status: "ok", detail: "Wrote it" }], { current: 1, started: true });
  assert.deepEqual(running.map(e => e.tone), ["done", "done"]);
  assert.equal(running[1].label?.text, "✓ Written");
});

test("a run's answer that is only data is never shown as a report (GET-1474)", () => {
  assert.equal(isDataOnly("[]"), true);
  assert.equal(isDataOnly("```json\n{\"a\":1}\n```"), true);
  assert.equal(isDataOnly("# Report\n\nText"), false);
});
