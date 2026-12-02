// A records page from the server, 100 at a time (GET-1247): what it asks for, when it stops, and the
// group counts it shows.
//
// Run: node --test apps/frontend/tests/recordPages.test.ts

import { test } from "node:test";
import assert from "node:assert/strict";
import { groupCounts, nextOffset, recordsSearch } from "../src/lib/recordPages.ts";

test("the query string carries the search, the live filters and the sorts", () => {
  const s = new URLSearchParams(recordsSearch({
    q: " anna ", archived: true,
    filters: [
      { key: "field.status", type: "select", op: "is", value: ["Won"] },
      { key: "field.size", type: "number", op: "gt", value: "" },
      { key: "field.notes", type: "text", op: "empty" },
    ],
    sorts: [{ key: "field.size", dir: "desc" }, { key: "name", dir: "asc" }],
  }, 200));
  assert.equal(s.get("limit"), "100");
  assert.equal(s.get("offset"), "200");
  assert.equal(s.get("q"), "anna");
  assert.equal(s.get("archived"), "1");
  assert.deepEqual(JSON.parse(s.get("filter")!), [
    { key: "field.status", op: "is", value: ["Won"] },
    { key: "field.notes", op: "empty" },
  ]);
  assert.equal(s.get("sort"), "field.size:desc,name:asc");
  assert.equal(recordsSearch({}, 0), "limit=100");
});

test("the next page starts after what is loaded, and stops at the total", () => {
  const page = (n: number, total: number) => ({ records: Array.from({ length: n }), total });
  assert.equal(nextOffset([page(100, 4200)]), 100);
  assert.equal(nextOffset([page(100, 4200), page(100, 4200)]), 200);
  assert.equal(nextOffset([page(100, 150), page(50, 150)]), undefined);
  assert.equal(nextOffset([page(0, 10)]), undefined);
});

test("group counts are keyed like the page's groups", () => {
  const none = "__none__";
  assert.deepEqual([...groupCounts([{ group: "Won", label: "Won", count: 108 }, { group: null, label: null, count: 3 }], "select", none)!],
    [["Won", 108], [none, 3]]);
  assert.deepEqual([...groupCounts([{ group: "true", label: "true", count: 2 }, { group: "false", label: "false", count: 5 }], "boolean", none)!],
    [["Yes", 2], ["No", 5]]);
  assert.equal(groupCounts(undefined, "link", none), null);
});
