// Artifacts (GET-1249): Private / Workspace across Pages and Skills.
//
// Run: node --test apps/frontend/src/tests/artifactScope.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { ARTIFACT_TABS, artifactTabOf, inScope, isPrivatePage, isPrivateSkill, scopeOf, skillKindLabel, SKILL_GROUPS, skillGroupOf } from "../lib/artifactScope.ts";

test("the scope comes from the URL; anything else is All", () => {
  assert.equal(scopeOf("private"), "private");
  assert.equal(scopeOf("workspace"), "workspace");
  assert.equal(scopeOf(null), "all");
  assert.equal(scopeOf("everyone"), "all");
});

test("a page is private only when it is shared with only me", () => {
  assert.equal(isPrivatePage({ visibility: "boxes" }), true);
  for (const v of ["workspace", "operators", "people"] as const) assert.equal(isPrivatePage({ visibility: v }), false, v);
});

test("a skill is private only when it is someone's own", () => {
  assert.equal(isPrivateSkill({ own: true }), true);
  assert.equal(isPrivateSkill({ own: false }), false);
});

test("All keeps everything; Private and Workspace split it", () => {
  assert.equal(inScope("all", true), true);
  assert.equal(inScope("all", false), true);
  assert.equal(inScope("private", true), true);
  assert.equal(inScope("private", false), false);
  assert.equal(inScope("workspace", true), false);
  assert.equal(inScope("workspace", false), true);
});

test("four tabs in order: Dashboards, Reports, Pages, Skills (GET-1324)", () => {
  assert.deepEqual(ARTIFACT_TABS.map((t) => t.label), ["Dashboards", "Reports", "Skills"]);
});

test("the tab comes from ?tab=, old Wiki links open Pages, and documents is the old name for pages", () => {
  assert.equal(artifactTabOf("skills", "/artifacts"), "skills");
  assert.equal(artifactTabOf("pages", "/artifacts"), "pages");
  assert.equal(artifactTabOf("documents", "/artifacts"), "pages");
  assert.equal(artifactTabOf(null, "/wiki"), "pages");
  assert.equal(artifactTabOf(null, "/knowledge"), "pages");
  assert.equal(artifactTabOf(null, "/artifacts"), "dashboards");
  assert.equal(artifactTabOf("nonsense", "/artifacts"), "dashboards");
});

test("a pin reads as a Guideline", () => {
  assert.equal(skillKindLabel("pin"), "Guideline");
  assert.equal(skillKindLabel("skill"), "Skill");
});

test("skills group into Workspace and Personal; System skills are for agents only (GET-1338, GET-1386)", () => {
  assert.deepEqual(SKILL_GROUPS.map((g) => g.label), ["Workspace", "Personal"]);
  assert.equal(skillGroupOf({ own: false, system: true }), "workspace");
  assert.equal(skillGroupOf({ own: true }), "personal");
  assert.equal(skillGroupOf({ own: false }), "workspace");
});
