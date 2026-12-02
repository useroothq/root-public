// Signals in the workflow trigger picker (GET-1177): the group is called Signals, ticking several
// makes the one `account_signal` trigger the runner already reads ({ signals: [kind, ...] }, GET-873),
// and the canvas card names them.
//
// Run: node --test apps/frontend/tests/signalTrigger.test.ts

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  ANY_SIGNAL_LABEL, CHANGES_LABEL, CHANGE_TRIGGERS, SIGNALS_LABEL, SIGNALS_TRIGGERS, SIGNAL_TRIGGER, anySignal, pickedSignals, signalChoices, signalNameMap, signalsSummary, summarizeSignals,
  toggleAnySignal, toggleSignal,
} from "../src/lib/signalTrigger.ts";

const src = (p: string) => readFileSync(new URL(`../src/${p}`, import.meta.url), "utf8");
const none = { kind: "", config: {} };
const BUILTIN: [string, string][] = [["objection_raised", "Objection raised"], ["churn_risk", "Churn risk"], ["buying_signal", "Buying signal"]];

// The trigger picker (FlowPanels) left with the canvas editor (GET-1371, removed 2026-11-17).
test("the group is called Signals in the families and the job builder", () => {
  assert.equal(SIGNALS_LABEL, "Signals");
  assert.match(src("lib/flows.ts"), /signals: "Signals"/);
  assert.match(src("lib/flows.ts"), /key: "account_signal",\s+label: "When a signal lands"/);
  assert.match(src("cloud/lib/revboxes.ts"), /account: 'Signals'/);
});

test("ticking three signals makes one account_signal trigger listing all three, in the order ticked", () => {
  let t: { kind: string; config: Record<string, unknown> } = none;
  t = toggleSignal(t, "objection_raised", true);
  t = toggleSignal(t, "churn_risk", true);
  t = toggleSignal(t, "custom_0f9c2a10-0000-4000-8000-000000000000", true);
  assert.deepEqual(t, { kind: "account_signal", config: { signals: ["objection_raised", "churn_risk", "custom_0f9c2a10-0000-4000-8000-000000000000"] } });
  assert.deepEqual(pickedSignals(t), ["objection_raised", "churn_risk", "custom_0f9c2a10-0000-4000-8000-000000000000"]);
  // Ticking one twice does not list it twice.
  assert.deepEqual(toggleSignal(t, "churn_risk", true).config.signals, ["objection_raised", "churn_risk", "custom_0f9c2a10-0000-4000-8000-000000000000"]);
});

test("unticking leaves the rest; unticking the last leaves no trigger, never a silent any signal", () => {
  const two = { kind: "account_signal", config: { signals: ["objection_raised", "churn_risk"] } };
  assert.deepEqual(toggleSignal(two, "objection_raised", false), { kind: "account_signal", config: { signals: ["churn_risk"] } });
  assert.deepEqual(toggleSignal({ kind: "account_signal", config: { signals: ["churn_risk"] } }, "churn_risk", false), none);
});

test("a tick from another trigger starts clean: no schedule or recorder rides along", () => {
  const clock = { kind: "clock", config: { frequency: "daily", at: "08:00" } };
  assert.deepEqual(toggleSignal(clock, "churn_risk", true), { kind: "account_signal", config: { signals: ["churn_risk"] } });
  const recorder = { kind: "account_signal", config: { tools: ["granola"], signals: ["churn_risk"] } };
  assert.deepEqual(toggleSignal(recorder, "buying_signal", true), { kind: "account_signal", config: { signals: ["churn_risk", "buying_signal"] } });
});

test("any signal is a signal trigger naming none, as saved workflows have it", () => {
  assert.equal(anySignal({ kind: "account_signal", config: {} }), true);
  assert.equal(anySignal({ kind: "account_signal", config: { signals: [] } }), true);
  assert.equal(anySignal({ kind: "account_signal", config: { signals: ["churn_risk"] } }), false);
  assert.equal(anySignal({ kind: "clock", config: {} }), false);
  assert.deepEqual(toggleAnySignal({ kind: "account_signal", config: { signals: ["churn_risk"] } }, true), { kind: "account_signal", config: { signals: [] } });
  assert.deepEqual(toggleAnySignal({ kind: "account_signal", config: { signals: [] } }, false), none);
});

test("the list: built-ins, then the workspace's own, then anything still ticked that is no longer offered", () => {
  const custom = [{ kind: "custom_a", label: "Security review" }];
  const list = signalChoices(BUILTIN, custom, ["next_step", "custom_gone"], [["next_step", "Next step agreed"]]);
  assert.deepEqual(list.map(c => c.label), ["Objection raised", "Churn risk", "Buying signal", "Security review", "Next step agreed", "Your signal"]);
  assert.equal(list.find(c => c.label === "Security review")?.kind, "custom_a");
});

test("the canvas card names them: two in full, more as the first and a count", () => {
  const names = signalNameMap(BUILTIN, [{ kind: "custom_a", label: "Security review" }]);
  assert.equal(signalsSummary([]), ANY_SIGNAL_LABEL);
  assert.equal(summarizeSignals(["objection_raised"], names), "Objection raised");
  assert.equal(summarizeSignals(["objection_raised", "custom_a"], names), "Objection raised, Security review");
  assert.equal(summarizeSignals(["objection_raised", "churn_risk", "custom_a"], names), "Objection raised +2");
});

// Changes (GET-1179): what moved on an account is its own group; Signals is the checklist only.
const CHANGES = ["health_changed", "champion_quiet", "committee_joined", "icp_tier_changed", "expansion_signal", "promise_overdue"];

test("Changes holds exactly the six account changes, Signals none of them", () => {
  assert.equal(CHANGES_LABEL, "Changes");
  assert.deepEqual([...CHANGE_TRIGGERS], CHANGES);
  assert.deepEqual([...SIGNALS_TRIGGERS], [SIGNAL_TRIGGER]);
  for (const k of CHANGES) assert.ok(!(SIGNALS_TRIGGERS as readonly string[]).includes(k), k);
});

test("the six keep their keys and labels, and both mirrors file them under changes", () => {
  const flows = src("lib/flows.ts");
  const api = readFileSync(new URL("../../api/src/lib/flows.mjs", import.meta.url), "utf8");
  const labels: Record<string, string> = {
    health_changed: "When account health changes", champion_quiet: "When the champion goes quiet",
    committee_joined: "When someone joins the committee", icp_tier_changed: "When the ICP tier changes",
    expansion_signal: "When an expansion signal shows", promise_overdue: "When a promise is overdue",
  };
  for (const k of CHANGES) {
    assert.match(flows, new RegExp(`key: "${k}",\\s+label: "${labels[k]}",\\s+family: "changes"`), k);
    assert.match(api, new RegExp(`key: '${k}', family: 'changes', label: '${labels[k]}'`), k);
  }
  assert.match(flows, /changes: "Changes"/);
  assert.match(flows, /key: "account_signal",\s+label: "When a signal lands",\s+family: "signals"/);
});

test("promise overdue is a trigger of its own, never a tick in the Signals checklist", () => {
  const options = src("lib/automations.ts").match(/export const SIGNAL_OPTIONS[\s\S]*?\n\];/)?.[0] ?? "";
  assert.ok(options.length > 0);
  assert.doesNotMatch(options, /promise/);
});

test("Changes has its own mark; Signals keep the radar", () => {
  const marks = src("components/AutomationMarks.tsx");
  for (const k of CHANGES) assert.match(marks, new RegExp(`${k}: Activity`), k);
  assert.match(marks, /account_signal: Radar/);
});
