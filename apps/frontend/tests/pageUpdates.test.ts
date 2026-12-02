// The Wiki's Updates column (GET-1184): Live, Added to by a workflow, Live (off) or Manual, and where a
// click goes.
//
// Run: node --test apps/frontend/tests/pageUpdates.test.ts

import { test } from "node:test";
import assert from "node:assert/strict";
import { updatesOf } from "../src/lib/pageUpdates.ts";

const w = (over: Record<string, unknown>) => ({ id: "r1", name: "Keep it current", mode: "live" as const, enabled: true, on: ["Objection raised", "Deal won"], last_run_at: null, ...over });

test("a page a workflow keeps current is Live, on its events, and opens the workflow", () => {
  const u = updatesOf([w({})]);
  assert.equal(u.state, "live"); assert.equal(u.label, "Live"); assert.equal(u.detail, "Objection raised, Deal won"); assert.equal(u.href, "/workflows/r1");
});
test("switched off, it says so", () => {
  assert.equal(updatesOf([w({ enabled: false })]).label, "Live (off)");
});
test("a workflow that adds to it names itself; live wins over adds", () => {
  assert.equal(updatesOf([w({ id: "r2", mode: "adds", name: "Win notes" })]).label, "Added to by Win notes");
  assert.equal(updatesOf([w({ id: "r2", mode: "adds", name: "Win notes" }), w({})]).state, "live");
});
test("nothing writes to it: Manual, no link", () => {
  const u = updatesOf([]);
  assert.equal(u.label, "Manual"); assert.equal(u.href, null);
});
