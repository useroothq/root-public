// The go-to keys match the ? sheet, and g w opens Workflows (sidebar order, 2026-11-19).
//
// Run: node --test apps/frontend/tests/hotkeys.test.ts

import { test } from "node:test";
import assert from "node:assert/strict";
import { GO_TO, SHORTCUTS } from "../src/lib/hotkeys.ts";

test("every go-to sequence is on the ? sheet, and the sheet lists no others", () => {
  const sheet = SHORTCUTS.find((g) => g.group === "Go to")!.items.map((i) => i.keys.join(" ").toLowerCase());
  assert.deepEqual([...sheet].sort(), Object.keys(GO_TO).sort());
});

test("g w opens Workflows", () => {
  assert.equal(GO_TO["g w"], "/workflows");
  assert.equal(GO_TO["g h"], "/");
  assert.equal(GO_TO["g a"], "/companies");
  assert.equal(GO_TO["g m"], "/brain");
});
