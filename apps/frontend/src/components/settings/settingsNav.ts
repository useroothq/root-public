// The settings rail, as data (GET-625). Pure on purpose: no React, no icons, no aliases
// into the app, so the plan rules can be pinned by a plain `node --test`.
//
// Order here IS the order shown, grouped by `group`. A row with `show: false` is dropped from
// the list entirely, so it is not reachable either: resolveSection only accepts ids in this list,
// and a ?section= link to a hidden one (models, changes, spend, adoption, categories, config) lands
// on Account. Only a caller that mounts <Settings forceSection=…> bypasses that. Flip `show` to
// bring a section back.

// Settings is the sidebar's third tab since GET-1154, next to Home and Company Brain. Three groups:
// Account (you), Intelligence (what Root listens for and keeps from your calls, GET-1158), Workspace
// (the company's). A page with more
// than one view has tabs on top; each tab keeps its own `?section=` id, so old links land on it.
export type SettingsGroup = "Account" | "Intelligence" | "Agent" | "Workspace" | "Analytics" | "Agents" | "Data" | "Support";

export interface SettingsNavItem {
  /** The `?section=` id. */
  id: string;
  label: string;
  group: SettingsGroup;
  /** When set, the row leaves Settings for this path instead of switching section. */
  href?: string;
  /** Routable but not in the rail: a tab, or a page whose old links still land. */
  unlisted?: boolean;
  /** A tab: the id of the rail row whose page it sits on. */
  page?: string;
  /** The tab's own name, where it differs from the label (Integrations' first tab is Personal). */
  tabLabel?: string;
  /** A rail row with no panel of its own: it opens its first tab. */
  container?: boolean;
  /** Shown to everyone; only an admin sees the page, anyone else is told it is admins only. */
  adminOnly?: boolean;
  /** In the rail ahead of its page: it opens a quiet "Coming soon". */
  soon?: boolean;
}

export interface SettingsNavInput {
  /** Founder, or an owner/admin of the workspace. */
  isWorkspaceAdmin: boolean;
  /** The operator account — the only one that sees the Workspace layer's Admin row. */
  isOwner: boolean;
  /** A self-hosted install: its owner/admins get Instance setup (GET-837). */
  selfHosted?: boolean;
  /** The plan's feature gate (usePlan's can): Knowledge, and rows the Workspace layer adds (GET-910). */
  can?: (feature: string) => boolean;
}

export const GROUP_ORDER: SettingsGroup[] = ["Account", "Intelligence", "Agent", "Workspace", "Analytics", "Agents", "Data", "Support"];

type Row = SettingsNavItem & { show?: boolean };

/** A row added from outside (the Workspace layer's, lib/cloud.ts): placed before the row `before`,
 *  or at the end of its group; `show` decides per viewer, absent = shown. */
export type ExtraSettingsRow = SettingsNavItem & { before?: string; show?: (input: SettingsNavInput) => boolean };

export function settingsNav(input: SettingsNavInput, extra: ExtraSettingsRow[] = []): SettingsNavItem[] {
  const { isWorkspaceAdmin } = input;
  // Self-host: the sidebar holds API keys, Repo is a Cloud API plan option, and nothing is billed, so
  // Settings keeps only what lives nowhere else (GET-839), plus Integrations and Webhooks (GET-1043).
  const selfHosted = !!input.selfHosted;
  const rows: Row[] = [
    // Account — you. Profile is who you are; its tabs are Preferences (how the app looks to you, a
    // tab since GET-1412), About you, Permissions and Security (sign-in method, sessions) (GET-1158).
    { id: "profile",         label: "Profile",               group: "Account" },
    { id: "preferences",     label: "Preferences",           group: "Account", page: "profile", unlisted: true },
    // About you (GET-1174): the private page Root keeps about you, a tab beside Profile.
    { id: "about-you",       label: "About you",             group: "Account", page: "profile", unlisted: true },
    // Permissions (GET-1337): this person's own inbox, e.g. whether personal addresses are tracked.
    { id: "my-permissions",  label: "Permissions",           group: "Account", page: "profile", unlisted: true },
    { id: "security",        label: "Security",              group: "Account", page: "profile", unlisted: true },
    // Out of the rail since GET-1154; their old links still land.
    { id: "notifications",   label: "Notifications",         group: "Account", unlisted: true, show: !selfHosted },
    // Integrations: Personal, Shared and Webhooks as tabs (GET-1043, GET-1154). Every plan, self-host too.
    { id: "integrations",    label: "Integrations",          group: "Account", tabLabel: "Personal" },
    { id: "company-sources", label: "Shared integrations",   group: "Account", page: "integrations", tabLabel: "Shared", unlisted: true },
    { id: "webhooks",        label: "Webhooks",              group: "Account", page: "integrations", unlisted: true },
    // API keys (GET-1412, was Workspace › Developers): the person's keys, then, for admins, when the
    // workspace's API and MCP were called (GET-898). Old ?section=developers links land here.
    // On every install since GET-1742: a self-hosted agent needs a key too.
    { id: "api-keys",        label: "API keys",              group: "Account" },
    // Hidden since 2026-11-19 (Bennet): the page and its code stay; flip `show` to bring the tab back.
    { id: "activity-log",    label: "Agent activity",        group: "Account", page: "api-keys", unlisted: true, show: false },
    // Intelligence — Signals & extraction is the Workspace layer's (cloud/settings/navRows). Company
    // (GET-1174) is the page Root keeps about the workspace's own company, every member's to read.
    // Out of the rail since GET-1277: the company and each competitor are topics in Memory now. The
    // pages stay (the About us file feeds the reader) and their links still land.
    { id: "company",         label: "Company",               group: "Intelligence", unlisted: true },
    // One page per competitor named on our calls (GET-1174), kept by Root like the Company page.
    { id: "competitors",     label: "Competitors",           group: "Intelligence", unlisted: true },
    // Workspace — admins only (GET-430). Self-host: what root.env has configured (GET-837).
    { id: "instance",        label: "Instance setup",        group: "Workspace", show: !!input.selfHosted && isWorkspaceAdmin },
    // In everyone's rail since GET-1154; a member who opens one is told it is admins only.
    { id: "general",         label: "General",               group: "Workspace", adminOnly: true },
    // Permissions (GET-1254): who sees which accounts, and who reads the raw data (emails, messages, calls).
    { id: "permissions",     label: "Permissions",           group: "Workspace", page: "general", unlisted: true, adminOnly: true },
    // Branding (GET-1231): the workspace's accent, logos, sidebar, corners and font, a tab beside General.
    // Hidden since 2026-11-11 (Bennet): the page and its code stay; `show: false` keeps it out of the tabs.
    { id: "branding",        label: "Branding",              group: "Workspace", page: "general", unlisted: true, adminOnly: true, show: false },
    // Data model (GET-1113): configuring the schema, the fields and relationships on every table, and the
    // synced tables beside them. Members read; admins change. Open source and on every plan, self-host
    // too, since GET-1617 (it was the Workspace layer's row). Working with the records is /data.
    { id: "data-model",      label: "Data model",            group: "Workspace" },
    { id: "members",         label: "Members",               group: "Workspace", adminOnly: true },
    // Repository (GET-1441): the workspace's GitHub repo, where the GTM Brain (brain/) and the company's
    // shared files sync both ways. Everyone reads it; an owner or admin connects it. Every plan, self-host too.
    // The old ?section=repo (the member's Vault, GET-1137) lands here: one place for the repo.
    { id: "repository",      label: "Repository",            group: "Workspace" },
    // Out of the rail since GET-1185; Team member pages still link to a skill here.
    { id: "team-skills",     label: "Skills",                group: "Workspace", adminOnly: true, unlisted: true },
    // Billing, Usage and AI (GET-1447): the level and the two balances (usage for our models, credits
    // for data), what was spent, and who runs the AI. Billing and Usage are not on self-host: nothing is
    // billed. AI is everyone's: each person connects their own Claude or Codex; admins pick the source.
    // One rail row with two tabs since GET-1449: Usage first (everyone), then Billing (admins).
    { id: "billing-usage",   label: "Billing",               group: "Workspace", container: true, show: !selfHosted },
    { id: "usage",           label: "Usage",                 group: "Workspace", page: "billing-usage", unlisted: true, show: !selfHosted },
    { id: "billing",         label: "Billing",               group: "Workspace", page: "billing-usage", unlisted: true, adminOnly: true, show: !selfHosted },
    // Inference (was Models, AI, AI subscription): our models, or each person's own Claude or Codex.
    { id: "inference",       label: "Inference",             group: "Workspace" },
    // Logs (GET-1752): every model run, where it ran and how it went, so a runner sitting on its calls shows.
    { id: "inference-logs",  label: "Logs",                  group: "Workspace", page: "inference", unlisted: true },
    // Support — the operator's Admin row is the Workspace layer's (cloud/settings/navRows, GET-761).
  ];
  for (const { show, before, ...row } of extra) {
    const at = before ? rows.findIndex((r) => r.id === before) : -1;
    const placed: Row = { ...row, show: show ? show(input) : true };
    if (at >= 0) rows.splice(at, 0, placed);
    else rows.push(placed);
  }
  const shown = rows.filter((r) => r.show !== false);
  // A container with no tab this viewer can open is not a row at all.
  return shown
    .filter((r) => !r.container || shown.some((t) => t.page === r.id))
    .map(({ show: _show, href, ...item }) => (href ? { ...item, href } : item));
}

/** The rail row a section lights: a tab lights its page. */
export const railIdOf = (id: string, items: SettingsNavItem[]): string => items.find((i) => i.id === id)?.page ?? id;

/** The tabs on the page that holds `id`, in order; one tab is no tabs. */
export function tabsOf(id: string, items: SettingsNavItem[]): SettingsNavItem[] {
  const page = railIdOf(id, items);
  const tabs = items.filter((i) => (i.id === page && !i.container) || i.page === page);
  return tabs.length > 1 ? tabs : [];
}

/** Old deep links → where the content lives now. */
export const SECTION_ALIASES: Record<string, string> = {
  team: "general", "access-log": "activity-log",
  privacy: "profile", appearance: "preferences", brains: "general", market: "general",
  developers: "api-keys", repo: "repository",
  // AI subscription became the AI page (GET-1447); Plans is the Change level dialog on Billing.
  "ai-subscription": "inference", ai: "inference", plans: "billing",
};

/** Sections removed on 2026-11-17 (the in-app agent's, Signals & extraction, the dark Workspace
 *  pages) and on 2026-11-18 (Endpoints and Apps, GET-1412). An old ?section= link to one lands on
 *  the Settings home. */
export const REMOVED_SECTIONS = new Set([
  "signals", "extraction", "capture", "memory", "skills", "sequences", "models", "changes", "spend",
  "adoption", "categories", "config", "agents", "runs", "ai-models",
  "endpoints", "apps", "apps-installed", "meeting-bot",
]);

/** The section a `?section=` value lands on: aliased, then the fallback when it is not in the rail. */
export function resolveSection(raw: string | null | undefined, items: SettingsNavItem[], fallback = "profile"): string {
  const s = raw || fallback;
  const aliased = SECTION_ALIASES[s] ?? s;
  const row = items.find((i) => i.id === aliased);
  if (!row) return fallback;
  // A container opens its first tab.
  return row.container ? (items.find((i) => i.page === row.id)?.id ?? fallback) : aliased;
}

/** The rail grouped for rendering, empty groups dropped. */
export function groupNav(items: SettingsNavItem[]): { group: SettingsGroup; items: SettingsNavItem[] }[] {
  return GROUP_ORDER
    .map((group) => ({ group, items: items.filter((i) => i.group === group && !i.unlisted) }))
    .filter((g) => g.items.length > 0);
}
