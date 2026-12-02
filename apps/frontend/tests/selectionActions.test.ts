// Take back or delete a selection (GET-1233): when the buttons are live, and how the answer is counted.
//
// Run: node --test apps/frontend/tests/selectionActions.test.ts

import { test } from "node:test";
import assert from "node:assert/strict";
import { canActOn, countResults } from "../src/lib/selectionActions.ts";

const owners: Record<string, string[]> = { a: ["me"], b: ["teammate"], c: [], d: ["teammate", "me"] };
const of = (id: string) => owners[id] ?? [];

test("a member acts only on their own rows", () => {
  assert.equal(canActOn(["a", "d"], of, "me", false, "delete"), true);
  assert.equal(canActOn(["a", "b"], of, "me", false, "delete"), false);
  assert.equal(canActOn(["a", "b"], of, "me", false, "takeBack"), false);
});

test("a row nobody owns can be taken back, but only an admin deletes it", () => {
  assert.equal(canActOn(["c"], of, "me", false, "takeBack"), true);
  assert.equal(canActOn(["c"], of, "me", false, "delete"), false);
  assert.equal(canActOn(["b", "c"], of, "me", true, "delete"), true);
});

test("nothing picked, or not signed in, does nothing", () => {
  assert.equal(canActOn([], of, "me", true, "delete"), false);
  assert.equal(canActOn(["a"], of, null, false, "takeBack"), false);
});

test("results are counted: done, not yours, gone", () => {
  assert.deepEqual(countResults([{ id: "a", ok: true }, { id: "b", ok: true }, { id: "c", error: "not_yours" }, { id: "d", error: "not_found" }]),
    { done: 2, notYours: 1, missing: 1 });
  assert.deepEqual(countResults(), { done: 0, notYours: 0, missing: 0 });
});
