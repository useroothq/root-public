// Which sidebar a page shows (GET-1082), pinned.
//
// Run: node --test apps/frontend/tests/spaces.test.ts

import { test } from "node:test";
import assert from "node:assert/strict";
import { spaceOf } from "../src/components/shell/spaces.ts";

test("the graph, Insights, Documents and the deal views are Company Brain", () => {
  for (const p of ["/graph", "/wiki", "/knowledge", "/pipeline", "/customers", "/objects/product", "/objects/product/1", "/deals/d1"]) assert.equal(spaceOf(p), "graph", p);
});

test("Accounts and Contacts are Home's, and Company Brain's with the param", () => {
  for (const p of ["/companies", "/contacts"]) {
    assert.equal(spaceOf(p), "home", p);
    assert.equal(spaceOf(p, "?space=company"), "graph", p);
  }
});

test("everything else is Home, and a path that only starts the same is not a match", () => {
  for (const p of ["/", "/inbox", "/tasks", "/tasks/t1", "/meetings", "/contacts/c1", "/workflows", "/events", "/inboxes", "/graphs"]) assert.equal(spaceOf(p), "home", p);
});
