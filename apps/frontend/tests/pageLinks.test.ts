// A page's address (GET-1379), the one the API hands out.
//
// Run: node --test apps/frontend/tests/pageLinks.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { fileHref, pageHref } from "../src/lib/pageLinks.ts";

test("a page's address", () => {
  assert.equal(pageHref("d1"), "/artifacts/pages/d1");
  assert.equal(pageHref("d1", "#s2"), "/artifacts/pages/d1#s2");
  assert.equal(fileHref("f1"), "/artifacts?tab=pages&file=f1");
});
