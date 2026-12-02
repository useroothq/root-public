// Connect a source from the chat (GET-1676). The user's agent runs setup in Claude or ChatGPT and
// hands them a link per source: /connect/<slug>. That page runs the provider's own connect flow (the
// one on the Integrations page) and ends on "Connected. Return to your chat"; the agent then sees the
// source on its next whoami. The links come from the API (apps/api/src/lib/setupSteps.mjs,
// CONNECT_CHOICES): every slug it hands out resolves here. Pure.

export type ConnectSource = { kind: "source"; slug: string; provider: string; label: string };
export type ConnectGroup = { kind: "group"; slug: string; label: string; choices: ConnectSource[] };

const source = (slug: string, provider: string, label: string): ConnectSource => ({ kind: "source", slug, provider, label });

/** One slug per source, as the links name them. `provider` is the catalogue's name for it. */
export const CONNECT_SOURCES: ConnectSource[] = [
  source("gmail", "gmail_oauth", "Gmail"),
  source("calendar", "google_calendar", "Google Calendar"),
  source("granola", "granola", "Granola"),
  source("fireflies", "fireflies", "Fireflies"),
  source("fathom", "fathom", "Fathom"),
  source("hubspot", "hubspot", "HubSpot"),
  source("salesforce", "salesforce", "Salesforce"),
];

/** Other spellings an agent may write. */
const ALIASES: Record<string, string> = {
  google: "gmail", gmail_oauth: "gmail", googlemail: "gmail", "google-mail": "gmail",
  google_calendar: "calendar", "google-calendar": "calendar", gcal: "calendar",
};

/** A link for a kind of source, where the person picks theirs on the page. */
const GROUPS: Record<string, { label: string; slugs: string[] }> = {
  notetaker: { label: "note-taker", slugs: ["granola", "fireflies", "fathom"] },
  email: { label: "email", slugs: ["gmail", "calendar"] },
  crm: { label: "CRM", slugs: ["hubspot", "salesforce"] },
};

/** What a /connect/<slug> link opens, or null for a slug we don't know. */
export function resolveConnectSlug(raw: string | null | undefined): ConnectSource | ConnectGroup | null {
  const slug = String(raw ?? "").trim().toLowerCase();
  if (!slug) return null;
  const group = GROUPS[slug];
  if (group) {
    return { kind: "group", slug, label: group.label, choices: group.slugs.map((s) => CONNECT_SOURCES.find((c) => c.slug === s)!) };
  }
  const name = ALIASES[slug] ?? slug;
  return CONNECT_SOURCES.find((c) => c.slug === name) ?? null;
}

/** A connect-from-chat page: /connect/<slug>. The old /connect and /connect/<tab> pages are gone. */
export function isConnectPath(pathname: string): boolean {
  return /^\/connect\/[^/]+\/?$/.test(pathname);
}

/**
 * The first-run gate sends a new person to /welcome until they are through it. A connect link from
 * the chat is the exception: the person who gets one is exactly someone who hasn't finished /welcome,
 * and sending them there would drop the source they came to connect.
 */
export function firstRunAllows(pathname: string): boolean {
  return pathname === "/welcome" || isConnectPath(pathname);
}

/** Where a signed-out visitor goes: a connect link comes back to itself after sign-in. */
export function signInPathFor(pathname: string, search = ""): string {
  if (!isConnectPath(pathname)) return "/login";
  return `/login?redirect=${encodeURIComponent(`${pathname}${search}`)}`;
}
