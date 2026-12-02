// Artifacts tabs and kinds (GET-1324): Dashboards, Reports, Pages, Skills; old rows are dashboards.
//
// Run: node --test apps/frontend/tests/artifactKinds.test.ts

import { test } from "node:test";
import assert from "node:assert/strict";
import { ARTIFACT_TABS, artifactTabOf, kindOf, loadedLabel } from "../src/lib/artifactScope.ts";

test("four tabs in order", () => {
  assert.deepEqual(ARTIFACT_TABS.map((t) => t.label), ["Dashboards", "Reports", "Skills"]);
});

test("?tab=reports opens Reports; the old addresses still land where they did", () => {
  assert.equal(artifactTabOf("reports", "/artifacts"), "reports");
  assert.equal(artifactTabOf(null, "/artifacts"), "dashboards");
  assert.equal(artifactTabOf("documents", "/artifacts"), "pages");
  assert.equal(artifactTabOf(null, "/wiki"), "pages");
});

test("an artifact with no kind is a dashboard", () => {
  assert.equal(kindOf({}), "dashboard");
  assert.equal(kindOf({ kind: null }), "dashboard");
  assert.equal(kindOf({ kind: "report" }), "report");
});

test("when the numbers were loaded", () => {
  assert.equal(loadedLabel(0, 20_000), "Just now");
  assert.equal(loadedLabel(0, 4 * 60_000), "4 min ago");
  assert.equal(loadedLabel(0, 3 * 3_600_000), "3 h ago");
});

test("the Filter period becomes a start day (GET-1327)", async () => {
  const { artifactFilters, periodOf } = await import("../src/lib/artifactScope.ts");
  const now = Date.parse("2026-11-13T12:00:00Z");
  assert.deepEqual(artifactFilters("all", now), { period: "all", since: null });
  assert.deepEqual(artifactFilters("30d", now), { period: "30d", since: "2026-10-14" });
  assert.equal(periodOf("bogus"), "all");
});
