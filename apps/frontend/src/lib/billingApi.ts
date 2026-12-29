// The billing contract the app reads (GET-1446 serves it, GET-1447 draws it). One plan priced per
// workspace at levels. Since GET-1795 the app shows ONE number: conversations read this month.
//   conversations  the meter: an email thread, a Slack thread, a call or a meeting each count one
//   usage          a hidden dollar ceiling on all our model work, reading included; never shown
//   credits        data from providers; not sold yet, never shown
// A workspace on its own Claude or Codex subscription spends no usage on runs.
//
//   GET  /api/billing/state            BillingState
//   GET  /api/usage/daily?days=30      { days: UsageDay[] }
//   POST /api/billing/topup            { kind, amount } → { url }
//   POST /api/billing/change-level     { levelId } → { url }
//   GET  /api/billing/invoices         { invoices }   (unchanged)
//   POST /api/billing/customer-portal  { url }        (unchanged)
//
// Typed client only: no React, so the shapes are importable from tests and fixtures.

export type LevelSummary = {
  id: string;
  name: string;
  priceUsd: number | null;
  includedUsageUsd: number | null;
  includedCredits: number | null;
  /** Conversations read a month (GET-1795). Null: no limit (Managed, Enterprise). */
  includedConversations?: number | null;
};

export type UsageCategory = "reading" | "backfill" | "workflows" | "brain" | "signals";
export type CreditCategory = "enrichment" | "signals" | "research";
export const USAGE_CATEGORIES: readonly UsageCategory[] = ["reading", "backfill", "workflows", "brain", "signals"];
export const CREDIT_CATEGORIES: readonly CreditCategory[] = ["enrichment", "signals", "research"];

export type UsageBalance = {
  includedUsd: number;
  topupUsd: number;
  usedUsd: number;
  remainingUsd: number;
  /** When the unused top-up and rollover expire. */
  expiresAt: string | null;
  /** Out of usage: reading and workflow runs wait. */
  paused: boolean;
  byCategory: Record<UsageCategory, number>;
};

export type CreditBalance = {
  included: number;
  topup: number;
  used: number;
  remaining: number;
  expiresAt: string | null;
  /** Out of credits: data lookups and signals wait. */
  paused: boolean;
  byCategory: Record<CreditCategory, number>;
};

export type ConversationKind = "email" | "slack" | "meeting" | "call";
export const CONVERSATION_KINDS: readonly ConversationKind[] = ["email", "slack", "meeting", "call"];

/**
 * The one meter a customer sees (GET-1795): conversations read this month. An email thread, a
 * Slack thread, a call and a meeting each count one. The history backfill and reads on the team's
 * own Claude or Codex plan do not count. At the allowance, new reading pauses until next month.
 */
export type ConversationBalance = {
  included: number | null;
  used: number;
  remaining: number | null;
  paused: boolean;
  unlimited: boolean;
  byKind: Record<ConversationKind, number>;
  resetsAt: string | null;
};

export type BillingState = {
  level: LevelSummary | null;
  /** The running Team trial, or (GET-1869) the ended one that left the workspace on Free. */
  trial: { active: boolean; endsAt: string; usageUsd: number; credits: number; conversations?: number } | null;
  /** On Free (GET-1869): the GTM Brain, audit and roadmap. Missing from an older server. */
  free?: boolean;
  period: { start: string; end: string };
  /** The hidden dollar ceiling on all our model work, reading included. Not shown to customers (GET-1795). */
  usage: UsageBalance;
  credits: CreditBalance;
  /** Conversations read this month (GET-1795). Missing from an older server. */
  conversations?: ConversationBalance;
  /** Who runs the AI: our models, or the team's connected Claude or Codex subscription. */
  aiSource: "ours" | "subscription";
  levels: LevelSummary[];
  /** There is a Stripe customer to open the portal for. */
  portalAvailable: boolean;
  /** No limit is enforced (Enterprise, self-host, billing off): nothing pauses, nothing to top up. */
  unlimited?: boolean;
  /** Who reads calls and email, beside who runs workflows (aiSource). */
  readingSource?: "ours" | "subscription";
  /** Billing is off on this deployment (no Stripe key, or self-host). */
  billing_disabled?: boolean;
  self_hosted?: boolean;
  /** Limits are enforced (GET-1449). False while billing is off: balances show, nothing pauses. */
  enforced?: boolean;
  /** GET-1455: blocked (a lapsed trial, or a canceled plan past its 7 more days), the 7 more days, and when the data is deleted. */
  access?: { blocked: "trial_ended" | "plan_ended" | null; graceUntil: string | null; deleteAfter: string | null };
  subscription?: { status: string; cancel_at_period_end: boolean; current_period_end: string | null; has_stripe_subscription: boolean } | null;
};

export type UsageDay = { date: string; usageUsd: number; credits: number };
export type TopupKind = "usage" | "credits";

/** What a failed call says: the server's error code, when it sent one. */
export class BillingError extends Error {
  code: string;
  status: number;
  constructor(code: string, status: number) { super(code); this.code = code; this.status = status; }
}

type Opts = { apiUrl: string; token: string; workspaceId?: string; fetchImpl?: typeof fetch };

const withWs = (path: string, ws?: string) =>
  ws ? `${path}${path.includes("?") ? "&" : "?"}workspace_id=${encodeURIComponent(ws)}` : path;

async function call<T>(o: Opts, path: string, init: RequestInit = {}): Promise<T> {
  const f = o.fetchImpl ?? fetch;
  const res = await f(`${o.apiUrl}${withWs(path, o.workspaceId)}`, {
    ...init,
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${o.token}`, ...(init.headers ?? {}) },
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new BillingError(String(body?.error ?? "request_failed"), res.status);
  return body as T;
}

export const billingApi = {
  state: (o: Opts) => call<BillingState>(o, "/api/billing/state"),
  daily: (o: Opts, days = 30) => call<{ days: UsageDay[] }>(o, `/api/usage/daily?days=${days}`),
  topup: (o: Opts, kind: TopupKind, amount: number) =>
    call<{ url: string }>(o, "/api/billing/topup", { method: "POST", body: JSON.stringify({ kind, amount, workspace_id: o.workspaceId }) }),
  changeLevel: (o: Opts, levelId: string) =>
    call<{ url: string }>(o, "/api/billing/change-level", { method: "POST", body: JSON.stringify({ levelId, workspace_id: o.workspaceId }) }),
  portal: (o: Opts) =>
    call<{ url: string }>(o, "/api/billing/customer-portal", { method: "POST", body: JSON.stringify({ workspace_id: o.workspaceId }) }),
  invoices: (o: Opts) => call<{ invoices: Invoice[] }>(o, "/api/billing/invoices"),
};

export type Invoice = {
  id: string;
  number: string | null;
  amount: number;
  currency: string;
  status: string;
  created: string;
  url: string | null;
  pdf: string | null;
};
