// The switcher names workspaces the way the rail does (GET-1235): a rename shows at once.
//
// Run: node --test apps/frontend/tests/workspaceLabel.test.ts

import { test } from "node:test";
import assert from "node:assert/strict";
import { workspaceLabel } from "../src/lib/activeTeam.ts";

const me = { workspace: { id: "ws-1", name: "Harborline" }, workspace_team: { id: "t-1", name: "Harborline North" } };

test("the workspace in view shows the live team name, even before the list reloads", () => {
  assert.equal(workspaceLabel({ id: "ws-1", name: "Harborline", team_name: "Harborline Team" }, me), "Harborline North");
});

test("another workspace shows its team name, then its company name", () => {
  assert.equal(workspaceLabel({ id: "ws-2", name: "Fernpoint", team_name: "Fernpoint Ops" }, me), "Fernpoint Ops");
  assert.equal(workspaceLabel({ id: "ws-2", name: "Fernpoint" }, me), "Fernpoint");
  assert.equal(workspaceLabel(null, me), "");
});
