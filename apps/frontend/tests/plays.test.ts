// Ready-made Plays (GET-1469): how a cell reads, the filters, the list line.
import { test } from "node:test";
import assert from "node:assert/strict";
import { cellText, filterRows, waitingLine, type PlayRow } from "../src/lib/plays.ts";

test("a cell reads plainly, and an empty one says No result", () => {
  assert.equal(cellText("value", 12000), "$12,000");
  assert.equal(cellText("days", 1), "1 day");
  assert.equal(cellText("days", 14), "14 days");
  assert.equal(cellText("since", "2026-11-12T10:00:00Z"), "12 Nov");
  assert.equal(cellText("score", 86), "86");
  assert.equal(cellText("person", null), "No result");
});

test("filters and the waiting line", () => {
  const row = (id: string, status: PlayRow["status"]) => ({ id, status }) as PlayRow;
  const rows = [row("a", "waiting"), row("b", "approved"), row("c", "waiting")];
  assert.deepEqual(filterRows(rows, "waiting").map((r) => r.id), ["a", "c"]);
  assert.equal(filterRows(rows, "all").length, 3);
  assert.equal(waitingLine({ waiting: 2, approved: 0, skipped: 0 }), "2 waiting");
  assert.equal(waitingLine({ waiting: 0, approved: 3, skipped: 0 }), "Nothing waiting");
  assert.equal(waitingLine(null), "Couldn't check");
});
