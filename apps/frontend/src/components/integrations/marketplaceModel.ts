// The Integrations marketplace (GET-1934): one page of every tool, a Recommended board on top and
// the tools grouped into sections below. Pure, pinned by tests/marketplaceModel.test.ts.
//
// Personal or shared is not a section here: the API still decides it per tool (sourceScope.mjs)
// and the connect step says it.

import { readsFor, type CatalogProvider } from "./integrationCatalog.ts";

export type MarketSectionKey =
  | "google" | "microsoft" | "notes" | "crm" | "communication" | "scheduling"
  | "analytics" | "product" | "billing" | "enrichment" | "other";

export const MARKET_SECTIONS: { key: MarketSectionKey; title: string; blurb: string }[] = [
  { key: "google",        title: "Google Workspace",     blurb: "Your mailbox and your calendar: who you met, when, and what was said between meetings." },
  { key: "microsoft",     title: "Microsoft 365",        blurb: "Outlook mail and calendar." },
  { key: "notes",         title: "Meeting note-takers",  blurb: "What the buyer said on the call: objections, competitors, the real reason." },
  { key: "crm",           title: "CRM",                  blurb: "Deals, won and lost, and who is on each one. Root reads it and never edits a deal." },
  { key: "communication", title: "Communication",        blurb: "Slack channels you pick, your own messages with customers, and other mailboxes." },
  { key: "scheduling",    title: "Scheduling",           blurb: "Bookings and cancellations from your booking pages." },
  { key: "analytics",     title: "Product analytics",    blurb: "Signups and usage from your own product, per account." },
  { key: "product",       title: "Product development",  blurb: "Where the roadmap and the promises made to customers live." },
  { key: "billing",       title: "Billing",              blurb: "What was really paid." },
  { key: "enrichment",    title: "Enrichment",           blurb: "Contact data, looked up with your own key." },
  { key: "other",         title: "Other",                blurb: "Everything else Root can read." },
];

/** The tools on the Recommended board, in order: calendar and email, then a note-taker (GET-1933). */
export const RECOMMENDED = ["google_calendar", "gmail_oauth", "outlook", "granola", "fathom"] as const;

/** Outlook has no connector yet (GET-1933): it shows, marked coming soon, so nobody hunts for it. */
export const OUTLOOK_SOON: CatalogProvider & { id: string; logo_url: string; coming_soon: true } = {
  id: "outlook", name: "outlook", display_name: "Outlook", category: "communication",
  description: "Outlook mail and calendar, from Microsoft 365", logo_url: "/provider-logos/outlook.svg", coming_soon: true,
};

const BY_NAME: Record<string, MarketSectionKey> = {
  gmail_oauth: "google", gmail: "google", google_calendar: "google",
  outlook: "microsoft", outlook_oauth: "microsoft",
  cal_com: "scheduling", calendly: "scheduling",
  slack: "communication", slack_personal: "communication", whatsapp: "communication", linkedin: "communication", smtp: "communication",
  posthog: "analytics", root: "analytics",
  linear: "product",
  stripe: "billing",
};
const BY_CATEGORY: Record<string, MarketSectionKey> = {
  meetings: "notes", crm: "crm", communication: "communication", analytics: "analytics", self: "analytics",
  productivity: "product", billing: "billing", payment: "billing", enrichment: "enrichment", verification: "enrichment",
};

/** Which section a tool sits in. */
export function marketSectionOf(p: CatalogProvider): MarketSectionKey {
  const name = p.name.toLowerCase();
  return BY_NAME[name] ?? BY_CATEGORY[(p.category ?? "").toLowerCase()] ?? "other";
}

// Within a section, the tools most teams use come first; anything else keeps the catalogue's order.
const ORDER = [
  "gmail_oauth", "google_calendar", "outlook",
  "granola", "fathom", "fireflies", "wispr", "fellow",
  "hubspot", "pipedrive",
  "slack", "slack_personal", "whatsapp", "linkedin", "smtp",
  "cal_com", "calendly", "posthog", "root", "linear", "stripe", "apollo", "prospeo", "findymail",
];
const rank = (p: CatalogProvider) => { const i = ORDER.indexOf(p.name.toLowerCase()); return i < 0 ? ORDER.length : i; };

const matches = (p: CatalogProvider, title: string, needle: string) =>
  !needle || p.display_name.toLowerCase().includes(needle) || p.name.toLowerCase().includes(needle)
  || title.toLowerCase().includes(needle) || (p.description ?? "").toLowerCase().includes(needle);

/** The sections to show, in the page's order, each with its tools; a search narrows them, empty ones drop. */
export function marketplaceSections<T extends CatalogProvider>(ps: T[], q: string) {
  const needle = q.trim().toLowerCase();
  return MARKET_SECTIONS.map((s) => ({
    ...s,
    tools: ps.map((p, i) => [p, i] as const)
      .filter(([p]) => marketSectionOf(p) === s.key && matches(p, s.title, needle))
      .sort((a, b) => rank(a[0]) - rank(b[0]) || a[1] - b[1])
      .map(([p]) => p),
  })).filter((s) => s.tools.length > 0);
}

/** The catalogue plus the coming-soon cards it doesn't hold yet (Outlook), never over a real one. */
export function withComingSoon<T extends CatalogProvider>(ps: T[]): (T | typeof OUTLOOK_SOON)[] {
  const hasOutlook = ps.some((p) => ["outlook", "outlook_oauth"].includes(p.name.toLowerCase()));
  return hasOutlook ? ps : [...ps, OUTLOOK_SOON];
}

/** The Recommended board's tools, in RECOMMENDED order; one the catalogue doesn't offer is left out. */
export function recommendedTools<T extends CatalogProvider>(ps: T[]): T[] {
  return RECOMMENDED.map((r) => ps.find((p) => p.name === r || (r === "outlook" && p.name === "outlook_oauth")))
    .filter((p): p is T => !!p);
}

// A row's line where the catalogue has no description and the Add dialog's "what Root reads" says
// nothing. Each line names only what that connection does (PostHog: catalogue.mjs webhookNote;
// Slack: slackIngestion.mjs reads only the channels picked).
const LINES: Record<string, string> = {
  slack: "The channels you pick, and posts from your automations",
  posthog: "Signups as people and accounts, and usage per account",
  linear: "Issues and projects",
  airtable: "The tables you connect",
};

/** The row's one line: the catalogue's description, else what Root reads, else a known line, else the section's title. */
export function marketLine(p: CatalogProvider): string {
  const own = p.description?.trim();
  if (own) return own;
  return LINES[p.name.toLowerCase()] ?? readsFor(p)[0] ?? MARKET_SECTIONS.find((s) => s.key === marketSectionOf(p))!.title;
}
