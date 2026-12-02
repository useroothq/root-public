import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_WIKI_WIDTHS, MAX_COL, MIN_COL, dragColumn, isWikiWidths, wikiTemplate, wikiWidths } from "../src/lib/wikiColumns.ts";

test("saved widths sit over the defaults, kept in range", () => {
  assert.deepEqual(wikiWidths(undefined), DEFAULT_WIKI_WIDTHS);
  const w = wikiWidths({ updates: 300, created: 5, updated: 9999 });
  assert.equal(w.updates, 300);
  assert.equal(w.created, MIN_COL);
  assert.equal(w.updated, MAX_COL);
  assert.equal(w.permissions, DEFAULT_WIKI_WIDTHS.permissions);
});

test("dragging a column's left divider right shrinks it, left grows it", () => {
  const w = wikiWidths({});
  assert.equal(dragColumn(w, "permissions", 200, 40).permissions, 160);
  assert.equal(dragColumn(w, "permissions", 200, -40).permissions, 240);
  assert.equal(dragColumn(w, "permissions", 200, 40).updates, w.updates);
});

test("old or broken prefs are refused", () => {
  assert.equal(isWikiWidths({ updates: 120 }), true);
  assert.equal(isWikiWidths({ name: 120 }), false);
  assert.equal(isWikiWidths({ updates: "120" }), false);
  assert.equal(isWikiWidths([1, 2]), false);
});

test("the template is Name, the five columns, then the switch", () => {
  assert.equal(wikiTemplate(DEFAULT_WIKI_WIDTHS), "minmax(200px,1fr) 220px 200px 160px 100px 80px 44px");
});
