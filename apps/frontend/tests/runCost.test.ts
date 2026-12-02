// The Runs tab's Cost and Output (GET-1544).
import { test } from "node:test";
import assert from "node:assert/strict";
import { runCostText, runOutputText } from "../src/lib/runCost.ts";

test("cost is usage in dollars and data credits", () => {
  assert.equal(runCostText({ credits: 0.17, data_credits: 12 }), "$0.17 · 12 credits");
  assert.equal(runCostText({ credits: 0.004, data_credits: 1 }), "<$0.01 · 1 credit");
  assert.equal(runCostText({ credits: 0, data_credits: 0 }), null);
});

test("a test says no credits were charged, so it doesn't look like broken billing", () => {
  assert.equal(runCostText({ credits: 0.05, data_credits: 0, test: true }), "$0.05 · test, no credits charged");
  assert.equal(runCostText({ test: true }), "test, no credits charged");
});

test("output is the page, else what the last step did", () => {
  assert.equal(runOutputText({ document_title: "Win/loss Q3", summary: "Saved 3 rows" }), "Win/loss Q3");
  assert.equal(runOutputText({ document_title: null, summary: "Saved 1 row to ICP buyers" }), "Saved 1 row to ICP buyers");
  assert.equal(runOutputText({}), null);
});
