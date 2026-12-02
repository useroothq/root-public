// A rollup's "Only where" in Settings › Data model (GET-1234): which fields it can test, and what it saves.
//
// Run: node --test apps/frontend/tests/rollupWhere.test.ts

import { test } from "node:test";
import assert from "node:assert/strict";
import { whereBody, whereCandidates } from "../src/lib/fieldsModel.ts";

test("only selects with options can be tested", () => {
  const got = whereCandidates([
    { key: "status", label: "Status", type: "select", options: ["Open", "Refunded"] },
    { key: "tags", label: "Tags", type: "multi_select", options: ["A"] },
    { key: "empty", label: "Empty", type: "select", options: [] },
    { key: "old", label: "Old", type: "select", options: ["X"], archived_at: "2026-11-01" },
    { key: "amount", label: "Amount", type: "currency" },
  ]).map((f) => f.key);
  assert.deepEqual(got, ["status", "tags"]);
});

test("no field clears it; a field needs at least one value", () => {
  assert.deepEqual(whereBody("", []), { where: null });
  assert.equal(whereBody("status", []), null);
  assert.deepEqual(whereBody("status", ["Refunded"]), { where: { field: "status", in: ["Refunded"] } });
});
