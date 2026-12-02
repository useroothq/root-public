// The Intelligence report (GET-1199), as /api/reports serves it (apps/api/src/lib/intelligenceReport.mjs
// builds it). Types, and the small pure pieces the page uses, pinned by tests/intelligenceReport.test.ts.

import { appLocale } from "../i18n/languages.ts";
export type ReportAccount = { id: string; name: string; kind: "company" | "person" };
export type ReportSource = { kind: "email" | "meeting" | null; url: string | null } | null;

export type EngagementRow = { account: ReportAccount; recent: number; prior: number; signals: number; trend: string; text: string; next: string | null };
export type ContactRow = { person: ReportAccount; account: ReportAccount | null; days: number; last: string; quiet_days: number; text: string };

export type IntelligenceReport = {
  version: number;
  title?: string;
  period: { days: number; from: string; to: string };
  header?: { period: string; coverage: string };
  totals: { days: number; conversations: number; accounts: number; signals: number; signal_accounts: number; objections: number; competitors: number; commitments: number };
  /** Two paragraphs. */
  summary: string[];
  priority: { account: ReportAccount; signals: number; signal: string; date: string; source: ReportSource; action: string }[];
  momentum: { heating: EngagementRow[]; cooling: EngagementRow[] };
  signals: { account: ReportAccount; title: string; text: string; quote: string | null; date: string; source: ReportSource }[];
  objections: {
    key: string; category: string; heading: string; title: string; count: number; accounts: ReportAccount[]; text: string;
    quote: string; account: ReportAccount; date: string; source: ReportSource; response: string; response_by: "rules" | "model";
  }[];
  competition: { name: string; mentions: number; accounts: ReportAccount[]; last: string; text: string }[];
  commitments: { by_you: Commitment[]; to_you: Commitment[]; overdue: number; open: number };
  relationships: { active: ContactRow[]; quiet: ContactRow[] };
  /** Ranked; each an action sentence and one reason sentence. */
  actions: { text: string; reason: string; account: ReportAccount | null }[];
  written_by: "rules" | "model";
};

export type Commitment = { title: string; account: ReportAccount; due: string | null; overdue: boolean; days_overdue: number; text: string; date: string; source: ReportSource };

/** The report's headings, in order. */
export const REPORT_TITLE = "Account Intelligence Report";
export const SECTION_TITLES = {
  summary: "Executive summary",
  priority: "Priority accounts",
  engagement: "Account engagement",
  signals: "Buying signals",
  objections: "Objections",
  competition: "Competitive mentions",
  commitments: "Open commitments",
  relationships: "Relationships",
  actions: "Recommended next steps",
} as const;

/** The header's two lines, from the report or worked out for an older one. Pure. */
export function reportHeader(r: Pick<IntelligenceReport, "header" | "period" | "totals">): { period: string; coverage: string } {
  if (r.header) return r.header;
  const n = (v: number) => v.toLocaleString(appLocale("en-US"));
  return {
    period: `Reporting period: Past ${n(r.period.days)} days`,
    coverage: `Coverage: ${n(r.totals.conversations)} ${r.totals.conversations === 1 ? "conversation" : "conversations"} across ${n(r.totals.accounts)} ${r.totals.accounts === 1 ? "account" : "accounts"}`,
  };
}

export type ReportResponse = { id: string | null; job_id: string; created_at: string; written_by: "rules" | "model"; seen_at: string | null; report: IntelligenceReport };

/** Where a line links: a company's account page, or a person's contact page. Pure. */
export const accountHref = (a: ReportAccount) => (a.kind === "person" ? `/contacts/${a.id}` : `/companies/${a.id}`);

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "Nov 8, 2026" from "2026-11-08", without a timezone moving the day. Pure. */
export function reportDate(iso: string | null | undefined): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(iso ?? ""));
  if (!m) return "";
  return `${MONTHS[Number(m[2]) - 1]} ${Number(m[3])}, ${m[1]}`;
}

/** "Email" or "Call" for a source link; null without a link. Pure. */
export const sourceLabel = (s: ReportSource) => (s?.url ? (s.kind === "meeting" ? "Call" : "Email") : null);

/** The API path for a report: one by id, else the latest (or one job's). Pure. */
export function reportPath(workspaceId: string, { id, job }: { id?: string | null; job?: string | null } = {}): string {
  const ws = `workspaceId=${encodeURIComponent(workspaceId)}`;
  if (id) return `/api/reports/${encodeURIComponent(id)}?${ws}`;
  return `/api/reports/latest?${ws}${job ? `&job=${encodeURIComponent(job)}` : ""}`;
}
