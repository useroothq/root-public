import { test } from "node:test";
import assert from "node:assert/strict";
import { MAX_COLUMN, MIN_COLUMN, isColumnWidths, resizeColumn, tableWidth } from "../src/lib/columnWidths.ts";

test("dragging a column's edge moves only that column, within range", () => {
  const base = { name: 240, stage: 120 };
  assert.deepEqual(resizeColumn(base, "stage", 40), { name: 240, stage: 160 });
  assert.equal(resizeColumn(base, "stage", -500).stage, MIN_COLUMN);
  assert.equal(resizeColumn(base, "stage", 5000).stage, MAX_COLUMN);
  assert.equal(resizeColumn(base, "new", 10).new, 170, "an unmeasured column starts at 160");
});

test("the fixed table is its columns plus the checkbox and + cells; new columns default", () => {
  assert.equal(tableWidth(["a", "b", "c"], { a: 100, b: 200 }, 48), 508);
});

test("bad stored widths are refused", () => {
  assert.equal(isColumnWidths({ a: 100 }), true);
  assert.equal(isColumnWidths({ a: "100" }), false);
  assert.equal(isColumnWidths({ a: -1 }), false);
  assert.equal(isColumnWidths([100]), false);
});
