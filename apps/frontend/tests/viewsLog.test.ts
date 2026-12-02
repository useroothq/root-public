// The Views tab (GET-1220): the query string, how a row reads, and who sees the tab.
//
// Run: node --test apps/frontend/tests/viewsLog.test.ts

import { test } from "node:test";
import assert from "node:assert/strict";
import { viewsQuery, actorLabel, targetLabel, kindLabel, surfaceLabel, canFilterTarget, canSeeViews, type ViewRow } from "../src/lib/viewsLog.ts";

const row = (over: Partial<ViewRow> = {}): ViewRow => ({
  id: "1", at: "2026-11-08T10:00:00Z", surface: "app", route: null, list_count: null,
  actor: { kind: "person", user_id: "u1", name: "Fern Teammate", key_id: null, key_name: null },
  target: { kind: "company", id: "c1", name: "Harborline", private: false },
  ...over,
});

test("viewsQuery: only the filters that are set, then the cursor, then csv", () => {
  assert.equal(viewsQuery(), "");
  assert.equal(viewsQuery({ actor: "user:u1", surface: "mcp" }), "actor=user%3Au1&surface=mcp");
  assert.equal(viewsQuery({ target: "c1" }, "2026-11-08T10:00:00Z|5"), "target=c1&before=2026-11-08T10%3A00%3A00Z%7C5");
  assert.equal(viewsQuery({}, null, true), "format=csv");
});

test("who: a person, their key, a workspace key, the agent", () => {
  assert.equal(actorLabel(row().actor), "Fern Teammate");
  assert.equal(actorLabel({ kind: "api_key", user_id: "u1", name: "Fern Teammate", key_id: "k", key_name: "Laptop" }), "Fern Teammate");
  assert.equal(actorLabel({ kind: "workspace_key", user_id: null, name: null, key_id: "k", key_name: "Nightly sync" }), "Nightly sync");
  assert.equal(actorLabel({ kind: "agent", user_id: "u1", name: "Fern Teammate", key_id: null, key_name: null }), "Agent for Fern Teammate");
  assert.equal(actorLabel({ kind: "person", user_id: null, name: null, key_id: null, key_name: null }), "Someone");
});

test("what: a name, a private record, a list", () => {
  assert.equal(targetLabel(row()), "Harborline");
  assert.equal(targetLabel(row({ target: { kind: "person", id: null, name: null, private: true } })), "A private record");
  assert.equal(targetLabel(row({ target: { kind: "person", id: null, name: null, private: false }, list_count: 12 })), "12 people");
  assert.equal(targetLabel(row({ target: { kind: "record:projects", id: null, name: null, private: false }, list_count: 3 })), "3 projects records");
  assert.equal(targetLabel(row({ target: { kind: "deal", id: "d1", name: null, private: false } })), "Deal");
});

test("labels for kinds and sources", () => {
  assert.equal(kindLabel("meeting"), "Call");
  assert.equal(kindLabel("record:customer_projects"), "Customer projects");
  assert.equal(surfaceLabel("mcp"), "MCP");
  assert.equal(surfaceLabel("agent"), "Agent");
});

test("a private record or a list can't be filtered on", () => {
  assert.equal(canFilterTarget(row()), true);
  assert.equal(canFilterTarget(row({ target: { kind: "person", id: null, name: null, private: true } })), false);
});

test("owners and admins see the tab; members and viewers don't", () => {
  assert.equal(canSeeViews({ workspace_role: "owner" }), true);
  assert.equal(canSeeViews({ workspace_role: "Admin" }), true);
  assert.equal(canSeeViews({ is_founder: true }), true);
  assert.equal(canSeeViews({ workspace_role: "member" }), false);
  assert.equal(canSeeViews({ workspace_role: "viewer" }), false);
  assert.equal(canSeeViews(null), false);
});
