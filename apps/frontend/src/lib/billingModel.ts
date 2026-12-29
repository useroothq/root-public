// What Billing, Usage, the sidebar and the trial banner say about the billing state (GET-1447).
// Pure: no React, no fetch, an injectable `now`. Pinned by tests/billingModel.test.ts.
import { money, num, day } from "./format.ts";
import type {
  BillingState, CreditBalance, LevelSummary, UsageBalance, UsageDay,
} from "./billingApi.ts";

const DAY = 86_400_000;
/** A balance with this share or less left reads as low (the 80% alert). */
export const LOW_SHARE = 0.2;

/** Dollars: "$20" when whole, "$12.40" when not. A missing value is "—". */
export function usd(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(n)) return "—";
  const r = Math.round(n * 100) / 100;
  if (Number.isInteger(r)) return money(r);
  const whole = money(Math.trunc(r));
  const cents = String(Math.round(Math.abs(r - Math.trunc(r)) * 100)).padStart(2, "0");
  // money() puts the symbol before (en) or after (de) the number; the cents go on the number.
  return whole.includes(" $") ? whole.replace(" $", `,${cents} $`) : `${whole}.${cents}`;
}

/** Credits: "2,000". */
export const credits = (n: number | null | undefined) => num(n ?? null);

export type Meter = {
  /** What there is this period: included plus top-up. */
  total: number;
  used: number;
  remaining: number;
  /** 0 to 100, the share used, capped for the bar. */
  pct: number;
  low: boolean;
  paused: boolean;
};

/** One balance as a meter. Works for usage (dollars) and credits alike. */
export function meter(b: { included: number; topup: number; used: number; remaining: number; paused: boolean }): Meter {
  const total = Math.max(0, (b.included ?? 0) + (b.topup ?? 0));
  const used = Math.max(0, b.used ?? 0);
  const remaining = Math.max(0, b.remaining ?? total - used);
  const pct = total > 0 ? Math.min(100, Math.round((used / total) * 1000) / 10) : used > 0 ? 100 : 0;
  return { total, used, remaining, pct, paused: !!b.paused || (total > 0 && remaining <= 0), low: total > 0 && remaining / total <= LOW_SHARE };
}

export const usageMeter = (u: UsageBalance) =>
  meter({ included: u.includedUsd, topup: u.topupUsd, used: u.usedUsd, remaining: u.remainingUsd, paused: u.paused });
export const creditMeter = (c: CreditBalance) =>
  meter({ included: c.included, topup: c.topup, used: c.used, remaining: c.remaining, paused: c.paused });

export type ConversationsView = Meter & { unlimited: boolean; resetsAt: string | null };

/**
 * The one number a customer sees (GET-1795): conversations read this month, "N of M". Null when
 * the server sent none (an older api). Unlimited (Managed, Enterprise, billing off) has no total.
 */
export function conversationsView(s: Pick<BillingState, "conversations" | "unlimited"> | null | undefined): ConversationsView | null {
  const c = s?.conversations;
  if (!c) return null;
  if (c.unlimited || c.included == null || s?.unlimited) {
    return { total: 0, used: Math.max(0, c.used ?? 0), remaining: 0, pct: 0, low: false, paused: false, unlimited: true, resetsAt: c.resetsAt ?? null };
  }
  return { ...meter({ included: c.included, topup: 0, used: c.used, remaining: c.remaining ?? c.included - c.used, paused: c.paused }), unlimited: false, resetsAt: c.resetsAt ?? null };
}

/** A breakdown in a fixed order, each with its share of the total. Zero rows stay, so the list never jumps. */
export function breakdown<K extends string>(by: Partial<Record<K, number>> | null | undefined, order: readonly K[]) {
  const rows = order.map((key) => ({ key, value: Math.max(0, Number(by?.[key] ?? 0)) }));
  const total = rows.reduce((s, r) => s + r.value, 0);
  return { total, rows: rows.map((r) => ({ ...r, share: total > 0 ? Math.round((r.value / total) * 1000) / 10 : 0 })) };
}

export type TrialView = { daysLeft: number; ended: boolean; endsAt: string; usageUsd: number; credits: number; conversations: number | null };

/** The 7-day trial: days left (rounded up, so the last day reads 1), or ended. Null when not on one. */
export function trialView(s: Pick<BillingState, "trial" | "level"> | null | undefined, now: number | Date = Date.now()): TrialView | null {
  const t = s?.trial;
  if (!t || s?.level) return null;
  const end = Date.parse(t.endsAt);
  const ms = (Number.isFinite(end) ? end : 0) - +now;
  const ended = !t.active || ms <= 0;
  return { daysLeft: ended ? 0 : Math.max(1, Math.ceil(ms / DAY)), ended, endsAt: t.endsAt, usageUsd: t.usageUsd, credits: t.credits, conversations: t.conversations ?? null };
}

/** The Team trial is over and no plan was bought: the workspace is on Free (GET-1869). Nothing is walled. */
export const trialEnded = (s: Pick<BillingState, "trial" | "level"> | null | undefined, now: number | Date = Date.now()) =>
  !!trialView(s, now)?.ended;

/** Kept for older callers. Since GET-1869 nothing is walled: Free keeps the Brain, the audit and the roadmap. */
export const trialWallApplies = (path: string) => !/^\/(billing|usage|settings|company|admin)(\/|$)/.test(path);

export type LevelOption = LevelSummary & {
  /** What picking it does from where you are. */
  action: "current" | "upgrade" | "downgrade" | "talk";
  /** Months you commit to (White Glove: 3). */
  minimumMonths: number;
};

/**
 * The Change level list: what the server sells (`levels`), in catalogue order, each with what
 * picking it does. `catalogue` says which are self-serve and their minimum term; a level the
 * catalogue marks not self-serve (White Glove) is "Talk to us". Enterprise is drawn apart.
 */
export function levelOptions(
  levels: LevelSummary[],
  current: LevelSummary | null,
  catalogue: readonly { id: string; rank: number; selfServe: boolean; minimumMonths: number }[],
): LevelOption[] {
  const meta = new Map(catalogue.map((c) => [c.id, c]));
  const rankOf = (id: string | undefined) => (id ? meta.get(id)?.rank ?? 0 : 0);
  const cur = rankOf(current?.id);
  return [...levels]
    .filter((l) => l.id !== "enterprise")
    .sort((a, b) => rankOf(a.id) - rankOf(b.id))
    .map((l) => {
      const m = meta.get(l.id);
      const action: LevelOption["action"] = current?.id === l.id ? "current"
        : m && !m.selfServe ? "talk"
        : rankOf(l.id) > cur ? "upgrade" : "downgrade";
      return { ...l, action, minimumMonths: m?.minimumMonths ?? 1 };
    });
}

/** The last `n` days ending today, oldest first, with days the server skipped filled in as zero. */
export function fillDays(days: UsageDay[] | null | undefined, n = 30, now: number | Date = Date.now()): UsageDay[] {
  const by = new Map((days ?? []).map((d) => [d.date.slice(0, 10), d]));
  const end = new Date(+now);
  const out: UsageDay[] = [];
  for (let i = n - 1; i >= 0; i--) {
    const d = new Date(end.getFullYear(), end.getMonth(), end.getDate() - i);
    const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    const hit = by.get(key);
    out.push({ date: key, usageUsd: hit?.usageUsd ?? 0, credits: hit?.credits ?? 0 });
  }
  return out;
}

/** What the 30 days add up to. */
export function totals(days: UsageDay[]) {
  return days.reduce((s, d) => ({ usageUsd: s.usageUsd + (d.usageUsd || 0), credits: s.credits + (d.credits || 0) }), { usageUsd: 0, credits: 0 });
}

/** Recent activity: the latest days with any spend, newest first. */
export function recentDays(days: UsageDay[], limit = 7): UsageDay[] {
  return [...days].filter((d) => d.usageUsd > 0 || d.credits > 0).sort((a, b) => b.date.localeCompare(a.date)).slice(0, limit);
}

/** "Expires 1 Dec", or null when nothing expires. */
export function expiryDay(at: string | null | undefined, now: number | Date = Date.now()): string | null {
  return at ? day(at, now) : null;
}

/** Nothing is billed here (self-host, or billing off on this deployment): no balances, no Billing. */
export const billingOff = (s: Pick<BillingState, "billing_disabled" | "self_hosted"> | null | undefined) =>
  !!(s?.billing_disabled || s?.self_hosted);

/** Billed, but no limit is enforced (Enterprise): balances read "Unlimited", nothing to top up. */
export const unlimited = (s: Pick<BillingState, "unlimited"> | null | undefined) => !!s?.unlimited;

/** Why a checkout was refused, as a key under settings.billing: White Glove and Enterprise are set up
 *  with us (400 talk_to_us); a level or top-up with no Stripe price here (503). Else the generic line. */
export function checkoutError(e: { code?: string; status?: number } | null | undefined): "talkToUsError" | "notOnSale" | "checkoutFailed" {
  if (e?.code === "talk_to_us") return "talkToUsError";
  // 503: no Stripe price for it; billing_disabled: Stripe is not connected here yet (GET-1449).
  if (e?.status === 503 || e?.code === "billing_disabled") return "notOnSale";
  return "checkoutFailed";
}

export type BalanceAlert = { kind: "conversations"; state: "low" | "paused" };

/**
 * Which alert shows, if any (GET-1795): the conversations meter only, low at 80% and paused at
 * the allowance. Dollars and credits are never an alert a customer sees, and there is nothing to
 * top up: the answer to a full month is a bigger plan, or next month.
 */
export function balanceAlerts(s: Pick<BillingState, "conversations" | "unlimited" | "billing_disabled" | "self_hosted"> | null | undefined): BalanceAlert[] {
  if (!s || unlimited(s) || billingOff(s)) return [];
  const c = conversationsView(s);
  if (!c || c.unlimited) return [];
  if (c.paused) return [{ kind: "conversations", state: "paused" }];
  if (c.low) return [{ kind: "conversations", state: "low" }];
  return [];
}
