// The Memory tab's model (GET-1152): what each row of the table says, pure, so it can be tested
// without a browser. The tab itself is components/record/MemoryTab.tsx.

import { appLocale } from "../../i18n/languages.ts";
export type MemoryChannel = "call" | "email" | "dm" | "slack" | "agent";
export type MemoryFilter = "all" | "calls" | "email" | "dms" | "slack" | "agents";

export interface MemoryRowView {
  id: string;
  about_entity_id: string | null;
  spoken_name: string;
  source: { kind: string; id: string; channel: MemoryChannel; title: string | null; document_id?: string | null };
  said_at: string | null;
  share: "main" | "aside";
  standing?: string | null;
  why: string | null;
  quote: string | null;
  speaker: string | null;
  lines: { start: number; end: number } | null;
  tier: "linked" | "probably" | "unresolved";
  /** The viewer's own mention: only they may answer it. */
  mine?: boolean;
  /** Linked on its own from this workspace's past answers (GET-1157); Not them undoes it. */
  auto?: boolean;
}

/** All · Calls · Email · DMs · Slack · Agents, and the channel each one reads. */
export const MEMORY_FILTERS: { value: MemoryFilter; label: string; channel: MemoryChannel | null }[] = [
  { value: "all", label: "All", channel: null },
  { value: "calls", label: "Calls", channel: "call" },
  { value: "email", label: "Email", channel: "email" },
  { value: "dms", label: "DMs", channel: "dm" },
  { value: "slack", label: "Slack", channel: "slack" },
  { value: "agents", label: "Agents", channel: "agent" },
];

export function filterMemory(rows: MemoryRowView[], f: MemoryFilter): MemoryRowView[] {
  const ch = MEMORY_FILTERS.find((x) => x.value === f)?.channel ?? null;
  return ch ? rows.filter((r) => r.source.channel === ch) : rows;
}

export function memoryCounts(rows: MemoryRowView[]): Record<MemoryFilter, number> {
  const out = Object.fromEntries(MEMORY_FILTERS.map((f) => [f.value, 0])) as Record<MemoryFilter, number>;
  for (const f of MEMORY_FILTERS) out[f.value] = filterMemory(rows, f.value).length;
  return out;
}

/** Newest first; a row with no date last. */
export function newestFirst(rows: MemoryRowView[]): MemoryRowView[] {
  const t = (v: string | null) => (v ? Date.parse(v) : -Infinity);
  return [...rows].sort((a, b) => t(b.said_at) - t(a.said_at));
}

/** How a mention stands: said about them as the topic, in passing, or second hand. */
export type Standing = "Main" | "Aside" | "Hearsay";
const SECOND_HAND = new Set(["hearsay", "relayed", "guess"]);
export function mentionStanding(r: Pick<MemoryRowView, "share" | "standing">): Standing {
  if (r.standing && SECOND_HAND.has(r.standing)) return "Hearsay";
  return r.share === "aside" ? "Aside" : "Main";
}
/** The dot before the name, in the app's tone colours (the Signals table's). */
export const STANDING_DOT: Record<Standing, string> = {
  Main: "bg-positive", Aside: "bg-muted-foreground/40", Hearsay: "bg-warning-dot",
};

/** The system a source came from, as SystemMark names it: "Fireflies", "Gmail", "Slack", "Agent". */
const SYSTEMS: Record<string, string> = {
  fireflies: "Fireflies", fathom: "Fathom", granola: "Granola", fellow: "Fellow", wispr: "Wispr Flow", "wispr-flow": "Wispr Flow",
  ringcentral: "RingCentral", gmail: "Gmail", google: "Gmail", outlook: "Gmail", slack: "Slack", linkedin: "LinkedIn", whatsapp: "WhatsApp",
  hubspot: "HubSpot", salesforce: "Salesforce", attio: "Attio", notion: "Notion", agent: "Agent", root: "Root",
};
const BY_CHANNEL: Record<MemoryChannel, string> = { call: "Root", email: "Gmail", dm: "LinkedIn", slack: "Slack", agent: "Agent" };
export function sourceSystem(source: MemoryRowView["source"]): string {
  const m = /^source:\/\/([a-z0-9_-]+)/i.exec(source.id ?? "");
  const key = m?.[1]?.toLowerCase().replace(/_/g, "-") ?? "";
  return SYSTEMS[key] ?? SYSTEMS[key.split("-")[0]] ?? BY_CHANNEL[source.channel] ?? "Root";
}
const CHANNEL_WORD: Record<MemoryChannel, string> = { call: "Call", email: "Email", dm: "DM", slack: "Slack", agent: "Agent" };
export const sourceTitle = (source: MemoryRowView["source"]) => source.title?.trim() || CHANNEL_WORD[source.channel] || "Source";

/** "Lines 41–44", "Line 7", or null. */
export const linesLabel = (l: MemoryRowView["lines"]) => (!l ? null : l.end > l.start ? `Lines ${l.start}–${l.end}` : `Line ${l.start}`);

/** The full quote on hover: the words, who said them, the lines. */
export function quoteTitle(r: Pick<MemoryRowView, "quote" | "speaker" | "lines">): string | undefined {
  const t = [r.quote ? `“${r.quote}”` : null, r.speaker, linesLabel(r.lines)].filter(Boolean).join(" · ");
  return t || undefined;
}

/** Where a row opens: the stored document it was read from, at its lines when there are any. */
export function sourceHref(r: Pick<MemoryRowView, "source" | "lines">): string | null {
  const doc = r.source.document_id;
  if (!doc) return null;
  return `/artifacts/pages/${doc}${r.lines ? `#L${r.lines.start}` : ""}`;
}

/** "Oct 29, 09:55 AM", the Signals table's date. */
export function memoryWhen(iso: string | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return `${d.toLocaleDateString(appLocale("en-US"), { month: "short", day: "numeric" })}, ${d.toLocaleTimeString(appLocale("en-US"), { hour: "2-digit", minute: "2-digit" })}`;
}
