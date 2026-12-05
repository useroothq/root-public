// Billing, Usage and AI in preview (GET-1447): the GET-1446 contract, served on the real paths.
// Shapes: apps/frontend/src/lib/billingApi.ts. Pick a state with PREVIEW_BILLING:
//   level (default)  Team, 312 of 2,000 conversations read this month
//   trial            the 7-day trial, 4 days left
//   ended            the trial is over and no level was picked (the wall)
//   low              Starter with this month's 500 conversations read (reading paused)
//   unlimited        Enterprise: no limit enforced, nothing to top up
//   off              billing off on this deployment (billing_disabled)
// Invented world only: no real customer anywhere.

const DAY = 86_400_000;
const iso = (ms) => new Date(ms).toISOString();
const ymd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

// The levels on sale (GET-1795): Starter, Team, and Managed set up with us.
export const PREVIEW_LEVELS = [
  { id: "level_1", name: "Starter", priceUsd: 79, includedConversations: 500, includedUsageUsd: 20, includedCredits: 3000 },
  { id: "level_2", name: "Team", priceUsd: 199, includedConversations: 2000, includedUsageUsd: 80, includedCredits: 4000 },
  { id: "white_glove", name: "Managed", priceUsd: 3000, includedConversations: null, includedUsageUsd: 500, includedCredits: 50000 },
];

const conv = (included, used, now, extra = {}) => ({
  included, used, remaining: included == null ? null : Math.max(0, included - used), paused: included != null && used >= included,
  unlimited: included == null, byKind: { email: Math.round(used * 0.6), slack: Math.round(used * 0.2), meeting: Math.round(used * 0.15), call: used - Math.round(used * 0.6) - Math.round(used * 0.2) - Math.round(used * 0.15) },
  resetsAt: new Date(now + 18 * DAY).toISOString(), ...extra,
});

/** The billing state for one preview state, dated from `now`. */
export function billingState(kind = "level", now = Date.now()) {
  const start = iso(now - 12 * DAY);
  const end = iso(now + 18 * DAY);
  const base = {
    level: PREVIEW_LEVELS[1], trial: null, period: { start, end },
    usage: { includedUsd: 40, topupUsd: 10, usedUsd: 23.4, remainingUsd: 26.6, expiresAt: iso(now + 48 * DAY), paused: false,
      byCategory: { reading: 11.2, backfill: 6.8, workflows: 3.1, brain: 1.6, signals: 0.7 } },
    credits: { included: 4000, topup: 0, used: 1460, remaining: 2540, expiresAt: iso(now + 48 * DAY), paused: false,
      byCategory: { enrichment: 980, signals: 300, research: 180 } },
    conversations: conv(2000, 312, now),
    aiSource: "ours", levels: PREVIEW_LEVELS, portalAvailable: true,
    unlimited: false, readingSource: "ours", billing_disabled: false, self_hosted: false,
    subscription: { status: "active", cancel_at_period_end: false, current_period_end: end, has_stripe_subscription: true },
  };
  if (kind === "unlimited" || kind === "off") {
    const open = { includedUsd: null, topupUsd: 0, remainingUsd: null, expiresAt: null, paused: false };
    return {
      ...base, unlimited: true,
      level: kind === "unlimited" ? { id: "enterprise", name: "Enterprise", priceUsd: null, includedUsageUsd: null, includedCredits: null } : null,
      usage: { ...base.usage, ...open },
      conversations: conv(null, 312, now),
      credits: { ...base.credits, included: null, topup: 0, remaining: null, expiresAt: null, paused: false },
      ...(kind === "off" ? { billing_disabled: true, levels: [], portalAvailable: false, subscription: null } : {}),
    };
  }
  if (kind === "trial" || kind === "ended") {
    return {
      ...base, level: null, portalAvailable: false, subscription: null,
      trial: { active: kind === "trial", endsAt: iso(now + (kind === "trial" ? 3.4 : -1) * DAY), usageUsd: 10, credits: 1000, conversations: 500 },
      conversations: conv(500, kind === "trial" ? 64 : 140, now, { resetsAt: iso(now + (kind === "trial" ? 3.4 : -1) * DAY) }),
      period: { start: iso(now - 3 * DAY), end: iso(now + 4 * DAY) },
      usage: { ...base.usage, includedUsd: 10, topupUsd: 0, usedUsd: kind === "trial" ? 4.2 : 9.1, remainingUsd: kind === "trial" ? 5.8 : 0.9, expiresAt: null,
        byCategory: { reading: 2.6, backfill: 1.1, workflows: 0.3, brain: 0.2, signals: 0 } },
      credits: { ...base.credits, included: 1000, used: 240, remaining: 760, expiresAt: null, byCategory: { enrichment: 180, signals: 40, research: 20 } },
    };
  }
  if (kind === "low") {
    return {
      ...base, level: PREVIEW_LEVELS[0],
      conversations: conv(500, 500, now),
      usage: { ...base.usage, includedUsd: 20, topupUsd: 0, usedUsd: 20, remainingUsd: 0, paused: true },
      credits: { ...base.credits, included: 2000, used: 1720, remaining: 280 },
    };
  }
  return base;
}

/** GET /api/usage/daily: a weekday-heavy month, quiet weekends. */
export function usageDaily(days = 30, now = Date.now()) {
  const out = [];
  for (let i = days - 1; i >= 0; i--) {
    const d = new Date(now - i * DAY);
    const weekend = d.getDay() === 0 || d.getDay() === 6;
    const wave = 0.6 + 0.4 * Math.sin(i / 3);
    out.push({ date: ymd(d), usageUsd: weekend ? 0.2 : Math.round((0.5 + wave * 1.4) * 100) / 100, credits: weekend ? 0 : Math.round(20 + wave * 70) });
  }
  return { days: out };
}

export const INVOICES = [
  { id: "in_3", number: "NS-0003", amount: 149, currency: "USD", status: "paid", created: "2026-11-07T10:00:00Z", url: null, pdf: "#" },
  { id: "in_2", number: "NS-0002", amount: 10, currency: "USD", status: "paid", created: "2026-10-21T10:00:00Z", url: null, pdf: "#" },
  { id: "in_1", number: "NS-0001", amount: 149, currency: "USD", status: "paid", created: "2026-10-07T10:00:00Z", url: null, pdf: "#" },
];

/** GET /api/reading: two people with Claude and Codex runners, the workspace on our models. */
export function readingStatus(now = Date.now()) {
  return {
    reading: { mode: "hosted", fallback_after_hours: null }, reading_off: false, workflow_ai_source: "credits",
    runners: [
      { id: "r1", mine: true, host: "jordan-macbook", agent: "claude", auth: "plan", version: "0.21.0", last_seen_at: iso(now - 2 * 60_000), online: true, limited_until: null, limit_reason: null, answered: 42, removing: false },
      { id: "r2", mine: false, host: "imogen-studio", agent: "codex", auth: "plan", version: "0.21.0", last_seen_at: iso(now - 3 * 3_600_000), online: false, limited_until: null, limit_reason: null, answered: 9, removing: false },
    ],
    unread: { email_thread: 18, meeting: 3 }, last_read_at: iso(now - 40 * 60_000), is_admin: true,
  };
}

/** Routes for the preview server, `[method, regex, handler]` like its own table. */
export function billingRoutes(kind = process.env.PREVIEW_BILLING || "level") {
  let reading = null;
  return [
    ["GET", /^\/api\/billing\/state$/, () => billingState(kind)],
    ["GET", /^\/api\/usage\/daily$/, (_m, q) => usageDaily(Number(q?.get?.("days")) || 30)],
    ["GET", /^\/api\/billing\/invoices$/, () => ({ invoices: kind === "trial" || kind === "ended" ? [] : INVOICES })],
    ["POST", /^\/api\/billing\/topup$/, () => ({ url: "/settings?section=billing&preview_checkout=topup" })],
    ["POST", /^\/api\/billing\/change-level$/, () => ({ url: "/settings?section=billing&preview_checkout=level" })],
    ["POST", /^\/api\/billing\/customer-portal$/, () => ({ url: "about:blank" })],
    ["GET", /^\/api\/reading$/, () => (reading ??= readingStatus())],
    ["PUT", /^\/api\/reading$/, () => ({ ok: true })],
    ["PUT", /^\/api\/reading\/workflows$/, () => ({ ok: true })],
  ];
}
