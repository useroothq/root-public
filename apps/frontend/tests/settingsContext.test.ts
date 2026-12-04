// Settings rows (GET-882). The revboxes
// feature that once gated Context & signals is gone (GET-1763).
// Moved from tests/settingsNav.test.ts.
//
// Run: node --test apps/frontend/tests/settingsContext.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { settingsNav, groupNav, railIdOf, resolveSection, tabsOf } from "../src/components/settings/settingsNav.ts";

const ids = (xs: { id: string }[]) => xs.map((x) => x.id);

test("Account is Profile, Integrations and API keys (AI moved to Workspace, GET-1447); Endpoints, Signals and Extraction are out (GET-1185, GET-1412)", () => {
  for (const isWorkspaceAdmin of [true, false]) {
    const nav = settingsNav({ isWorkspaceAdmin, isOwner: false });
    const groups = groupNav(nav);
    // Company and Competitors left the rail (GET-1277) and their pages are gone (GET-1766).
    assert.deepEqual(groups.map((g) => g.group).slice(0, 2), ["Account", "Workspace"], `admin=${isWorkspaceAdmin}`);
    assert.deepEqual(ids(groups.find((g) => g.group === "Account")!.items), ["profile", "integrations", "api-keys"]);
    for (const old of ["company", "competitors", "capture", "signals", "extraction", "endpoints"]) assert.equal(resolveSection(old, nav), "profile", old);
  }
});

test("Profile's tabs: Profile, Preferences, About you, Permissions, Security (GET-1174, GET-1412)", () => {
  const nav = settingsNav({ isWorkspaceAdmin: false, isOwner: false });
  assert.deepEqual(tabsOf("profile", nav).map((t) => t.tabLabel ?? t.label), ["Profile", "Preferences", "About you", "Permissions", "Security"]);
  assert.equal(railIdOf("about-you", nav), "profile");
  assert.equal(railIdOf("preferences", nav), "profile");
});
