// Settings rows (GET-882). The revboxes
// feature that once gated Context & signals is gone (GET-1763).
// Moved from tests/settingsNav.test.ts.
//
// Run: node --test apps/frontend/tests/settingsContext.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { settingsNav, groupNav, resolveSection, tabsOf } from "../src/components/settings/settingsNav.ts";

const ids = (xs: { id: string }[]) => xs.map((x) => x.id);

test("Account is Profile, Permissions, Integrations and API keys (AI moved to Workspace, GET-1447; Permissions its own row, GET-1935); Endpoints, Signals and Extraction are out (GET-1185, GET-1412)", () => {
  for (const isWorkspaceAdmin of [true, false]) {
    const nav = settingsNav({ isWorkspaceAdmin, isOwner: false });
    const groups = groupNav(nav);
    // Company and Competitors left the rail (GET-1277) and their pages are gone (GET-1766).
    assert.deepEqual(groups.map((g) => g.group).slice(0, 2), ["Account", "Workspace"], `admin=${isWorkspaceAdmin}`);
    assert.deepEqual(ids(groups.find((g) => g.group === "Account")!.items), ["profile", "my-permissions", "integrations", "api-keys"]);
    for (const old of ["company", "competitors", "capture", "signals", "extraction", "endpoints"]) assert.equal(resolveSection(old, nav), "profile", old);
  }
});

test("Profile's tabs: Profile, Security; Preferences and About you fold into Profile, Permissions is its own row (GET-1935)", () => {
  const nav = settingsNav({ isWorkspaceAdmin: false, isOwner: false });
  assert.deepEqual(tabsOf("profile", nav).map((t) => t.tabLabel ?? t.label), ["Profile", "Security"]);
  for (const old of ["about-you", "preferences", "appearance"]) assert.equal(resolveSection(old, nav), "profile", old);
  assert.equal(resolveSection("permissions", nav), "my-permissions");
});
