// The settings rail's plan rules (GET-625), regrouped as the sidebar's Settings tab (GET-1154), pinned.
//
// Run: node --test apps/frontend/tests/settingsNav.test.ts

import { test } from "node:test";
import assert from "node:assert/strict";
import { groupNav, railIdOf, resolveSection, settingsNav, tabsOf } from "../src/components/settings/settingsNav.ts";

const ids = (xs: { id: string }[]) => xs.map((x) => x.id);
const rail = (nav: ReturnType<typeof settingsNav>) => groupNav(nav).flatMap((g) => g.items.map((i) => i.id));

test("admin rail: Account (Profile, Integrations, API keys), Workspace (General, Members, Billing with Usage, AI); no Models or Skills (GET-1185, GET-1412, GET-1447)", () => {
  const nav = settingsNav({ isWorkspaceAdmin: true, isOwner: false });
  assert.deepEqual(groupNav(nav).map((g) => g.group), ["Account", "Workspace"]);
  assert.deepEqual(rail(nav), ["profile", "my-permissions", "integrations", "api-keys", "general", "data-model", "members", "repository", "approvals", "insights", "billing-usage"]);
  for (const id of ["ai-models", "ai-subscription", "plans", "preferences"]) assert.ok(!ids(nav).includes(id), `${id} is out`);
  assert.equal(nav.find((i) => i.id === "profile")!.label, "Profile");
  assert.equal(nav.find((i) => i.id === "billing-usage")!.label, "Billing");
  assert.equal(nav.find((i) => i.id === "members")!.label, "Members");
});

test("Profile has Profile, About you and Security as tabs; Permissions is its own row; Preferences is gone (GET-1935)", () => {
  const nav = settingsNav({ isWorkspaceAdmin: false, isOwner: false });
  for (const id of ["profile", "security"]) {
    assert.deepEqual(tabsOf(id, nav).map((t) => t.tabLabel ?? t.label), ["Profile", "Security"], id);
    assert.equal(railIdOf(id, nav), "profile");
  }
  assert.equal(railIdOf("my-permissions", nav), "my-permissions");
  assert.deepEqual(tabsOf("my-permissions", nav), []);
  assert.equal(resolveSection("my-permissions", nav), "my-permissions", "legacy link still resolves");
  assert.equal(resolveSection("preferences", nav), "profile", "old Preferences links open Profile, where the language is");
  assert.equal(resolveSection("appearance", nav), "profile");
  assert.equal(resolveSection("privacy", nav), "profile", "export and delete live on Profile");
});

test("Notifications and Security are not Account rows; their links still land", () => {
  const nav = settingsNav({ isWorkspaceAdmin: true, isOwner: false });
  const account = groupNav(nav).find((g) => g.group === "Account")!;
  for (const id of ["notifications", "security"]) {
    assert.ok(!ids(account.items).includes(id), id);
    assert.equal(resolveSection(id, nav), id, `${id} still opens`);
  }
});

test("Repository is one Workspace row for everyone, self-host too; the old Vault link lands on it (GET-1441)", () => {
  for (const input of [
    { isWorkspaceAdmin: true, isOwner: false },
    { isWorkspaceAdmin: false, isOwner: false },
    { isWorkspaceAdmin: false, isOwner: false, selfHosted: true },
  ] as const) {
    const nav = settingsNav(input);
    const row = nav.find((i) => i.id === "repository")!;
    assert.equal(row.group, "Workspace");
    assert.equal(row.label, "Repository");
    assert.ok(!row.adminOnly && !row.unlisted, "members read it; the page says who connects");
    assert.ok(!ids(nav).includes("repo"), "no second repo page");
    assert.equal(resolveSection("repo", nav), "repository");
  }
});

test("Integrations is one page with Webhooks as its tab; old Shared links land on it (GET-1934)", () => {
  const nav = settingsNav({ isWorkspaceAdmin: false, isOwner: false });
  for (const id of ["integrations", "webhooks", "import-history"]) {
    assert.deepEqual(tabsOf(id, nav).map((t) => t.tabLabel ?? t.label), ["Integrations", "Webhooks", "Import history"], id);
    assert.equal(railIdOf(id, nav), "integrations");
  }
  assert.ok(!ids(nav).includes("company-sources"), "no Shared tab");
  assert.equal(resolveSection("company-sources", nav), "integrations");
});

test("API keys is an Account row (was Workspace › Developers); Agent activity is hidden since 2026-11-19 (GET-1412)", () => {
  const admin = settingsNav({ isWorkspaceAdmin: true, isOwner: false });
  assert.equal(admin.find((i) => i.id === "api-keys")!.group, "Account");
  assert.ok(!ids(admin).includes("developers"));
  assert.deepEqual(tabsOf("api-keys", admin), [], "Agent activity is hidden: one tab is no tabs");
  assert.equal(resolveSection("developers", admin), "api-keys", "old Developers links open API keys");
  assert.equal(resolveSection("activity-log", admin), "profile", "a hidden section is not reachable");
  const member = settingsNav({ isWorkspaceAdmin: false, isOwner: false });
  assert.ok(rail(member).includes("api-keys"));
  assert.deepEqual(tabsOf("api-keys", member), [], "one tab is no tabs");
  assert.equal(resolveSection("activity-log", member), "profile");
});

test("resolveSection: aliases, unknown and hidden ids fall back to Preferences", () => {
  const nav = settingsNav({ isWorkspaceAdmin: true, isOwner: false });
  assert.equal(resolveSection("usage", nav), "usage", "an old Usage link opens the Usage tab");
  assert.equal(resolveSection("billing-usage", nav), "usage", "the rail row opens Usage first");
  assert.equal(resolveSection("plans", nav), "billing", "Plans is Billing's Change level");
  assert.equal(resolveSection("team", nav), "general");
  assert.equal(resolveSection("privacy", nav), "profile");
  assert.equal(resolveSection("nonsense", nav), "profile");
  assert.equal(resolveSection("models", nav), "profile");
  assert.equal(resolveSection(null, nav), "profile");
  for (const old of ["ai-subscription", "ai", "inference", "inference-logs"]) assert.equal(resolveSection(old, nav), "profile");
});

test("a member sees General, Members, Billing, Usage and AI; General, Members and Billing say admins only", () => {
  const member = settingsNav({ isWorkspaceAdmin: false, isOwner: false });
  assert.deepEqual(rail(member), ["profile", "my-permissions", "integrations", "api-keys", "general", "data-model", "members", "repository", "approvals", "insights", "billing-usage"]);
  for (const id of ["general", "members", "billing"]) {
    assert.equal(member.find((i) => i.id === id)!.adminOnly, true, id);
    assert.equal(resolveSection(id, member), id);
  }
  for (const id of ["usage"]) assert.ok(!member.find((i) => i.id === id)!.adminOnly, `${id} is everyone's`);
});

test("Usage and Billing are two tabs on one page, Usage first; AI is its own page (GET-1449)", () => {
  const nav = settingsNav({ isWorkspaceAdmin: true, isOwner: false });
  for (const id of ["billing", "usage"]) {
    assert.deepEqual(tabsOf(id, nav).map((t) => t.tabLabel ?? t.label), ["Usage", "Billing"], id);
    assert.equal(railIdOf(id, nav), "billing-usage", id);
  }
  assert.equal(resolveSection("billing", nav), "billing", "?section=billing (Change level, top-ups) opens the Billing tab");
  assert.ok(!nav.some(i => i.id.startsWith("inference")));
});

test("Settings › Data model is public (GET-1617): in every rail, self-host too, before Members, opened inside Settings", () => {
  for (const input of [{ isWorkspaceAdmin: true, isOwner: false }, { isWorkspaceAdmin: false, isOwner: false }, { isWorkspaceAdmin: true, isOwner: false, selfHosted: true }]) {
    const nav = settingsNav(input);
    const r = rail(nav);
    assert.equal(r.indexOf("data-model"), r.indexOf("members") - 1);
    const row = nav.find((i) => i.id === "data-model")!;
    assert.equal(row.group, "Workspace");
    assert.equal(row.href, undefined);
    assert.equal(row.adminOnly, undefined, "members read it");
    assert.equal(resolveSection("data-model", nav), "data-model");
  }
});

test("hidden sections stay out", () => {
  const nav = ids(settingsNav({ isWorkspaceAdmin: true, isOwner: true }));
  for (const hidden of ["config", "models", "changes", "spend", "adoption", "categories", "governance", "admin", "signals", "context"]) {
    assert.ok(!nav.includes(hidden), hidden);
  }
});

test("every row opens inside Settings; Review is the Logs drawer's, not a Settings row (GET-1152)", () => {
  const nav = settingsNav({ isWorkspaceAdmin: true, isOwner: false });
  for (const r of nav) assert.equal(r.href, undefined, r.id);
  assert.ok(!nav.some((r) => r.id === "review"));
});

test("self-host admin: Integrations, API keys (GET-1742), Instance setup first in Workspace, AI but no Billing or Usage", () => {
  const nav = settingsNav({ isWorkspaceAdmin: true, isOwner: false, selfHosted: true });
  assert.deepEqual(rail(nav), ["profile", "my-permissions", "integrations", "api-keys", "instance", "general", "data-model", "members", "repository", "approvals", "insights"]);
  assert.equal(resolveSection("notifications", nav), "profile", "a hidden section lands on Preferences");
  assert.equal(resolveSection("developers", nav), "api-keys");
});

test("self-host member: no Instance setup", () => {
  const nav = settingsNav({ isWorkspaceAdmin: false, isOwner: false, selfHosted: true });
  assert.ok(!ids(nav).includes("instance"));
});

test("Workspace › General is one page; its Permissions tab and About you are gone, their links land on Permissions and Profile (GET-1935); Branding is hidden", () => {
  const nav = settingsNav({ isWorkspaceAdmin: true, isOwner: false });
  assert.deepEqual(tabsOf("general", nav), []);
  assert.ok(!ids(nav).includes("permissions"));
  assert.ok(!ids(nav).includes("about-you"));
  assert.equal(resolveSection("permissions", nav), "my-permissions");
  assert.equal(resolveSection("about-you", nav), "profile");
  // Branding is off the page (2026-11-11): an old link lands on the fallback, not on Branding.
  assert.ok(!ids(nav).includes("branding"));
  assert.notEqual(resolveSection("branding", nav), "branding");
});

test("Approvals is one Workspace row for everyone, self-host too (GET-1966)", () => {
  for (const input of [
    { isWorkspaceAdmin: true, isOwner: false },
    { isWorkspaceAdmin: false, isOwner: false },
    { isWorkspaceAdmin: false, isOwner: false, selfHosted: true },
  ] as const) {
    const nav = settingsNav(input);
    const row = nav.find((i) => i.id === "approvals")!;
    assert.equal(row.group, "Workspace");
    assert.equal(row.label, "Approvals");
    assert.ok(!row.adminOnly && !row.unlisted, "everyone reads the approval policy");
    assert.equal(resolveSection("approvals", nav), "approvals");
  }
});

test("Insights is one Workspace row for everyone, self-host too", () => {
  for (const input of [
    { isWorkspaceAdmin: true, isOwner: false },
    { isWorkspaceAdmin: false, isOwner: false },
    { isWorkspaceAdmin: false, isOwner: false, selfHosted: true },
  ] as const) {
    const nav = settingsNav(input);
    const row = nav.find((i) => i.id === "insights")!;
    assert.equal(row.group, "Workspace");
    assert.equal(row.label, "Insights");
    assert.ok(!row.adminOnly && !row.unlisted, "everyone reads workspace/personal insights");
    assert.equal(resolveSection("insights", nav), "insights");
  }
});

test("Endpoints and Apps are removed; their old links are in REMOVED_SECTIONS, so they land on the Settings home (GET-1412)", async () => {
  const { REMOVED_SECTIONS } = await import("../src/components/settings/settingsNav.ts");
  for (const can of [() => true, () => false]) {
    const nav = settingsNav({ isWorkspaceAdmin: true, isOwner: false, can });
    for (const id of ["endpoints", "apps", "apps-installed", "meeting-bot", "developers"]) assert.ok(!ids(nav).includes(id), id);
  }
  for (const id of ["endpoints", "apps", "apps-installed", "meeting-bot"]) assert.ok(REMOVED_SECTIONS.has(id), id);
  assert.ok(!REMOVED_SECTIONS.has("developers"), "Developers is renamed, not removed");
});
