// In-app workflows (GET-1438): who gets the editor, and the words the list and page show.
import { test } from "node:test";
import assert from "node:assert/strict";
import { canBuildWorkflows, parseEmailList, triggerWords, usd, tokens, durationWords, rowsForTab, statusTone, type TeamWorkflow } from "../src/components/workflows/teamWorkflows.ts";

test("every plan and self-host build workflows in the app (GET-1445, GET-1722); no plan and unknown keep the read-only page", () => {
  assert.equal(canBuildWorkflows({ kind: "level", selfHosted: false }), true);
  assert.equal(canBuildWorkflows({ kind: "trial", selfHosted: false }), true);
  assert.equal(canBuildWorkflows({ kind: "none", selfHosted: false }), false);
  assert.equal(canBuildWorkflows({ kind: "level", selfHosted: true }), true);
  assert.equal(canBuildWorkflows({ kind: "none", selfHosted: true }), true);
  assert.equal(canBuildWorkflows({ kind: undefined, selfHosted: false }), false);
});

test("the trigger in words", () => {
  const t = { kind: "clock", frequency: "weekly", at: "08:00", day_of_week: 1, day_of_month: null, timezone: "UTC" };
  assert.equal(triggerWords(t), "Mondays at 08:00");
  assert.equal(triggerWords({ ...t, frequency: "daily", timezone: "Europe/Berlin" }), "Every day at 08:00 (Berlin)");
  assert.equal(triggerWords({ ...t, frequency: "monthly", day_of_month: 2 }), "2nd of each month at 08:00");
  assert.equal(triggerWords({ ...t, kind: "manual" }), "Only when tested");
  assert.equal(triggerWords({ ...t, kind: "call_ended" }), "After a call");
});

test("usage and durations read short", () => {
  assert.equal(usd(0), "$0");
  assert.equal(usd("0.004"), "<$0.01");
  assert.equal(usd(1.234), "$1.23");
  assert.equal(tokens(1234), "1.2k");
  assert.equal(tokens(45000), "45k");
  assert.equal(durationWords({ status: "ok", duration_ms: 42_000 }), "42s");
  assert.equal(durationWords({ status: "ok", duration_ms: 125_000 }), "2m 5s");
  assert.equal(durationWords({ status: "running", duration_ms: null }), "Running");
});

test("tabs, status dot and the visibility helper lines", () => {
  const w = (visibility: "company" | "personal", status: "live" | "draft" = "live", last_status: string | null = "ok") => ({ visibility, status, last_status }) as TeamWorkflow;
  const rows = [w("company"), w("personal"), w("company", "draft")];
  assert.equal(rowsForTab(rows, "all").length, 3);
  assert.equal(rowsForTab(rows, "company").length, 2);
  assert.equal(rowsForTab(rows, "personal").length, 1);
  assert.equal(statusTone(w("company")), "ok");
  assert.equal(statusTone(w("company", "live", "error")), "failing");
  assert.equal(statusTone(w("company", "draft")), "none");
});

test("parseEmailList splits comma/semicolon/whitespace recipients cleanly (GET-1944)", () => {
  assert.deepEqual(parseEmailList("A@Example.com, b@example.com; c@example.com\n"), ["a@example.com", "b@example.com", "c@example.com"]);
  assert.deepEqual(parseEmailList("   "), []);
});
