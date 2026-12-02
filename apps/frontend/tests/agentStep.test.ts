// The AI step's name and mark (GET-1179): your own instructions read "AI · Your instructions" with
// the sparkles, even on Root's default model; Root's own jobs and your own keys keep theirs.
//
// Run: node --test apps/frontend/tests/agentStep.test.ts

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { AI_LABEL, agentMarkModel, agentVendor, stepMarkModel } from "../src/lib/agentStep.ts";

const src = (p: string) => readFileSync(new URL(`../src/${p}`, import.meta.url), "utf8");
const LABELS = { openai: "ChatGPT", anthropic: "Claude", root: "Root" };

test("your instructions on the default model read AI, with the sparkles", () => {
  const c = { mode: "write", model: "root" };
  assert.equal(AI_LABEL, "AI");
  assert.equal(agentVendor(c, LABELS), "AI");
  assert.equal(agentMarkModel(c), undefined);
  // The model stays a value: nothing here rewrites it.
  assert.equal(c.model, "root");
  assert.equal(agentVendor({ mode: "write" }, LABELS), "AI");
  assert.equal(agentVendor({ mode: "write", model: null }, LABELS), "AI");
});

test("a Root job and your own key keep their names and logos", () => {
  assert.equal(agentVendor({ mode: "pick", model: "root" }, LABELS), "Root");
  assert.equal(agentMarkModel({ mode: "pick", model: "root" }), "root");
  assert.equal(agentVendor({ mode: "write", model: "anthropic" }, LABELS), "Claude");
  assert.equal(agentMarkModel({ mode: "write", model: "openai" }), "openai");
  assert.equal(agentVendor({ mode: "pick" }, LABELS), "AI");
});

test("only AI steps are touched", () => {
  assert.equal(stepMarkModel({ type: "agent", config: { mode: "write", model: "root" } }), undefined);
  assert.equal(stepMarkModel({ type: "slack", config: { model: "root" } }), "root");
});

test("the card and every step mark go through it", () => {
  assert.match(src("lib/flows.ts"), /if \(s\.type === "agent"\) return agentVendor\(s\.config, MODEL_LABEL\);/);
  // The canvas editor and its panels are gone (GET-1371, removed 2026-11-17); the marks remain.
  for (const f of ["components/AutomationMarks.tsx"]) {
    const s = src(f);
    assert.doesNotMatch(s, /model=\{(s|st|step)\.config\.model\}/, f);
    assert.match(s, /model=\{stepMarkModel\((s|st|step)\)\}/, f);
  }
});
