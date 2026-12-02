// Ready-made Plays (GET-1469): the shapes /api/plays returns and how a cell reads. Pure, so node --test runs it.
export type PlayColumn = { key: string; label: string };
export type PlayStep = { key: string; kind: "source" | "check" | "find" | "draft"; title: string; detail: string; columns: PlayColumn[] };
export type PlayStatus = "waiting" | "approved" | "skipped";
export type PlayCounts = { waiting: number; approved: number; skipped: number };
export type PlayDef = { slug: string; name: string; summary: string; trigger: string; steps: PlayStep[] };
export type PlaySummary = { slug: string; name: string; summary: string; trigger: string; steps: number; enabled?: boolean; counts: PlayCounts | null };
export type PlayRow = {
  id: string; status: PlayStatus; why: string;
  account: { id: string | null; name: string | null; domain: string | null } | null;
  person: { id: string | null; name: string | null; email: string | null } | null;
  cells: Record<string, string | number | null>; found_at: string; decided_at: string | null;
  /** Why it fits, checked against the ICP in the Brain (GET-1477). */
  fit?: { fits: boolean; line: string } | null;
  /** The email, already drafted (GET-1479): the Plays about writing to someone. */
  draft?: { subject: string; body: string } | null;
};
export type PlayDetail = { play: PlayDef; rows: PlayRow[]; counts: PlayCounts; checking?: boolean };
export type PlayFilter = "waiting" | "approved" | "skipped" | "all";

const DATE_KEYS = new Set(["since", "last_at"]);

/** How a cell reads: a date as "12 Nov", days as "14 days", money as "$12,000", a score as is, empty as "No result". Pure. */
export function cellText(key: string, v: string | number | null | undefined, checking = false): string {
  if ((v == null || v === "") && key === "fit_line") return checking ? "Checking…" : "No ICP in your Brain";
  if ((v == null || v === "") && key === "draft") return checking ? "Drafting…" : "No draft";
  if (v == null || v === "") return "No result";
  if (key === "value") return `$${Number(v).toLocaleString("en-US", { maximumFractionDigits: 0 })}`;
  if (key === "days") return `${v} day${Number(v) === 1 ? "" : "s"}`;
  if (DATE_KEYS.has(key)) {
    const t = Date.parse(String(v));
    return Number.isFinite(t) ? new Date(t).toLocaleDateString("en-GB", { day: "numeric", month: "short" }) : String(v);
  }
  return String(v);
}

/** The rows a filter shows. Pure. */
export const filterRows = (rows: PlayRow[], f: PlayFilter) => (f === "all" ? rows : rows.filter((r) => r.status === f));

/** "4 waiting" for the list, or "Nothing waiting". Pure. */
export function waitingLine(c: PlayCounts | null | undefined): string {
  if (!c) return "Couldn't check";
  return c.waiting ? `${c.waiting} waiting` : "Nothing waiting";
}

export const STEP_WORD: Record<PlayStep["kind"], string> = { source: "Source", check: "Check", find: "Find", draft: "Draft" };

/** The ready-made Plays' addresses; any other /plays/:id is a built Play (/workflows/:id). */
export const READY_PLAYS = ["owes-reply", "promised-follow-up", "deal-went-quiet", "champion-moved-jobs"];
