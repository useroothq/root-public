// The billing contract the app reads (GET-1446 serves it, GET-1447 draws it). One plan priced per
// workspace at levels, and two balances that run apart:
//   usage    dollars of our model work: reading, backfill, workflows, brain, signals
//   credits  data from providers: enrichment, signals, research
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

export type BillingState = {
  level: LevelSummary | null;
  trial: { active: boolean; endsAt: string; usageUsd: number; credits: number } | null;
  period: { start: string; end: string };
  usage: UsageBalance;
  credits: CreditBalance;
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
