// THE TWO METERS (GET-1446, pricing of 2026-11-19). Pure: no database, no Stripe.
//
//   usage    dollars of OUR model work at list price: what a call cost us (llm_usage.cost_usd) times
//            USAGE_MARKUP. Reading calls and email, backfill, workflow runs, brain research, the model
//            analysis on signals. A run on the person's own Claude or Codex subscription (`root runner`,
//            own-plan reading) is written by the model door as model 'own-model' at cost 0, so it
//            costs 0 usage here.
//   credits  data from providers: work emails, phone numbers, lead and company research, signals on
//            tracked accounts (CREDIT_COSTS). Counted from data_credit_usage.
//
// Each meter is a LEDGER of grants (the level's monthly allowance, the trial, top-ups bought) that
// spend draws from, the grant that expires first going first. A grant lives for its own period and
// one month more (one-month rollover), then what is left of it expires. Running out pauses only that
// meter: the overrun is absorbed (`unfunded`), never billed, and a top-up afterwards is whole.
//
// The amounts a level includes come from the level catalogue (planLevels.mjs, GET-1445); this file
// only knows how to count against them.

import { AsyncLocalStorage } from 'node:async_hooks';

/** List price of usage: five times what the model call cost us. */
export const USAGE_MARKUP = 5;
/** A usage top-up is bought in $10 steps, at list (one dollar buys one dollar of usage). */
export const USAGE_TOPUP_STEP_USD = 10;
export const USAGE_TOPUP_MAX_USD = 5_000;
/** A credit top-up is bought in 1,000-credit steps at $0.012 a credit (inside a level it is $0.01). */
export const CREDIT_TOPUP_STEP = 1_000;
export const CREDIT_TOPUP_MAX = 1_000_000;
export const CREDIT_TOPUP_USD = 0.012;
/** How long unused balance carries over past its own period. */
export const ROLLOVER_MONTHS = 1;

/**
 * A backfill on our models, estimated before it starts: usage dollars per estimate unit (two units
 * per email thread or call, two per ten minutes of a meeting; apps/api/src/lib/backfillBudget.mjs).
 * $0.01 a unit is $0.02 a thread at list price. An ESTIMATE until real cost per call and per thread
 * comes from the reading logs; what a run spends is metered as it reads.
 */
export const BACKFILL_USAGE_USD_PER_UNIT = 0.0015;

/** What a data lookup costs, in credits (about 3x provider cost). */
export const CREDIT_COSTS = Object.freeze({
  work_email: 10,        // a work email found
  phone: 75,             // a phone number found
  account_signals: 10,   // signals on one tracked account, per month
  research: 20,          // lead or company research, light
  deep_research: 50,     // lead or company research, deep
});

/**
 * What one enrichment costs, from what it found. A person: a work email (10), plus a phone number
 * (75) when one was added. A company: research (20). Nothing found costs nothing.
 */
export function enrichmentCredits({ kind = 'person', enriched = true, fieldsAdded = null } = {}) {
  if (!enriched) return 0;
  if (kind === 'company') return CREDIT_COSTS.research;
  const added = Array.isArray(fieldsAdded) ? fieldsAdded : [];
  return CREDIT_COSTS.work_email + (added.includes('phone') ? CREDIT_COSTS.phone : 0);
}

export const USAGE_CATEGORIES = Object.freeze(['reading', 'backfill', 'workflows', 'brain', 'signals']);
export const CREDIT_CATEGORIES = Object.freeze(['enrichment', 'signals', 'research']);

/** Our own telemetry and checks: model calls that are never the customer's work. */
export const TELEMETRY_FEATURES = Object.freeze(['home-agent-classify', 'provider-probe', 'eval-extraction-judge']);
/**
 * Model calls we pay for ourselves (GET-1454): their feature starts with this. They are still logged
 * in llm_usage with their cost, so we see what they cost us, but they never spend a workspace's usage.
 * Today: the first GTM Brain research at onboarding.
 */
export const ON_US_PREFIX = 'on-us:';
/** The model id the door writes for a call answered on the person's own plan. */
export const OWN_MODEL_ID = 'own-model';

const round = (n, places = 4) => { const f = 10 ** places; return Math.round((Number(n) || 0) * f) / f; };

/** Model cost in dollars → usage at list price. */
export function usageUsdFromCost(costUsd) {
  const c = Number(costUsd);
  return Number.isFinite(c) && c > 0 ? round(c * USAGE_MARKUP, 6) : 0;
}

/** Whether an llm_usage row spends usage: ours, not free, not telemetry, not on us. */
export function isBillableUsageRow(row) {
  if (!row) return false;
  if (row.model === OWN_MODEL_ID) return false;
  if (TELEMETRY_FEATURES.includes(String(row.feature ?? ''))) return false;
  if (String(row.feature ?? '').startsWith(ON_US_PREFIX)) return false;
  return (Number(row.cost_usd) || 0) > 0;
}

/** Which of the five usage categories a model call is. `requestId` may be the full id or its prefix. */
export function usageCategory(feature, requestId) {
  const f = String(feature ?? '');
  const r = String(requestId ?? '');
  if (r.startsWith('automation-run:') || /^(automation-|revbox-|sequence-|routine-|workflow-)/.test(f)) return 'workflows';
  if (r.startsWith('backfill:') || f.startsWith('backfill-')) return 'backfill';
  if (f.startsWith('signal-') || f === 'website-signals' || f.startsWith('monitor-')) return 'signals';
  if (/^(brain-|scorecard-|icp-|playbook-|living-|first-look|partner-onboarding|data-model-propose)/.test(f)) return 'brain';
  return 'reading';
}

// ── A usage tag for a whole run ─────────────────────────────────────────────────────────────────
// A backfill job reads through the same code as live reading, so its calls carry the same feature
// names. The job runs inside withUsageTag('backfill:<job id>'), and the model door stamps that on
// every call that does not name its own request id, which is how usage tells backfill apart.
const tagStore = new AsyncLocalStorage();
export function withUsageTag(tag, work) { return tagStore.run(tag, work); }
export function usageTag() { return tagStore.getStore() ?? null; }
/** Tag the rest of the current async run (call it after an await, inside the run it should cover). */
export function enterUsageTag(tag) { tagStore.enterWith(tag); }

// ── Periods ─────────────────────────────────────────────────────────────────────────────────────

function addMonths(anchor, n) {
  const a = new Date(anchor);
  const y = a.getUTCFullYear();
  const m = a.getUTCMonth() + n;
  const lastDay = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  const d = new Date(a);
  d.setUTCFullYear(y, m, Math.min(a.getUTCDate(), lastDay));
  return d;
}

/**
 * The current billing period and `back` before it, oldest first: [{ start, end, rollUntil }] (ISO).
 * Anchored on the subscription's period start, stepping a month at a time (a yearly plan still
 * resets monthly); with no anchor, calendar months. rollUntil is when that period's grant expires.
 */
export function periodWindows(anchorIso, now = Date.now(), back = 2) {
  const t = typeof now === 'number' ? now : Date.parse(now);
  let anchor = anchorIso ? new Date(anchorIso) : null;
  if (!anchor || Number.isNaN(anchor.getTime())) {
    const d = new Date(t);
    anchor = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1));
  }
  let n = 0;
  if (anchor.getTime() <= t) {
    const d = new Date(t);
    n = (d.getUTCFullYear() - anchor.getUTCFullYear()) * 12 + (d.getUTCMonth() - anchor.getUTCMonth());
    while (n > 0 && addMonths(anchor, n).getTime() > t) n--;
  }
  const out = [];
  for (let k = back; k >= 0; k--) {
    const i = n - k;
    out.push({
      start: addMonths(anchor, i).toISOString(),
      end: addMonths(anchor, i + 1).toISOString(),
      rollUntil: addMonths(anchor, i + 1 + ROLLOVER_MONTHS).toISOString(),
    });
  }
  return out;
}

/** The level's allowance as one grant per period. Null (no limit) or 0 grants nothing. */
export function planGrants(included, windows, sinceIso = null) {
  const amount = Number(included);
  if (included == null || !(amount > 0)) return [];
  // No grant for a period before the plan began: a period starting before `since` grants only when
  // `since` falls inside it (the plan began mid-period).
  const since = sinceIso ? Date.parse(sinceIso) : NaN;
  return windows.filter((w) => !Number.isFinite(since) || Date.parse(w.end) > since).map((w) => ({ amount, at: w.start, expiresAt: w.rollUntil, source: 'plan' }));
}

/** When a top-up bought now expires: the end of the period after this one. */
export function topupExpiresAt(windows, now = Date.now()) {
  const t = typeof now === 'number' ? now : Date.parse(now);
  const cur = windows.find((w) => Date.parse(w.start) <= t && t < Date.parse(w.end)) ?? windows.at(-1);
  return cur.rollUntil;
}

// ── The ledger ──────────────────────────────────────────────────────────────────────────────────

/**
 * Run spends against grants, in time order. A spend draws the active grant that expires first.
 * grants: [{ amount, at, expiresAt, source }], spends: [{ at, amount }].
 * → { remaining, expired, unfunded, expiresAt, grants: [{ ...grant, left }] }
 */
export function runLedger(grants, spends, now = Date.now()) {
  const t0 = typeof now === 'number' ? now : Date.parse(now);
  const gs = grants
    .map((g) => ({ ...g, left: Number(g.amount) || 0, _at: Date.parse(g.at), _exp: Date.parse(g.expiresAt) }))
    .filter((g) => g.left > 0 && Number.isFinite(g._at));
  let expired = 0;
  let unfunded = 0;
  const expireBefore = (t) => {
    for (const g of gs) {
      if (g.left > 0 && Number.isFinite(g._exp) && g._exp <= t) { expired += g.left; g.left = 0; }
    }
  };
  const sorted = spends
    .map((s) => ({ at: Date.parse(s.at), amount: Number(s.amount) || 0 }))
    .filter((s) => s.amount > 0 && Number.isFinite(s.at) && s.at <= t0)
    .sort((a, b) => a.at - b.at);
  for (const s of sorted) {
    expireBefore(s.at);
    let need = s.amount;
    const live = gs.filter((g) => g.left > 0 && g._at <= s.at).sort((a, b) => (a._exp || Infinity) - (b._exp || Infinity));
    for (const g of live) {
      if (need <= 0) break;
      const take = Math.min(g.left, need);
      g.left -= take;
      need -= take;
    }
    if (need > 1e-9) unfunded += need;
  }
  expireBefore(t0);
  const live = gs.filter((g) => g.left > 1e-9 && g._at <= t0);
  const remaining = live.reduce((a, g) => a + g.left, 0);
  const soonest = live.map((g) => g._exp).filter(Number.isFinite).sort((a, b) => a - b)[0];
  return {
    remaining: round(remaining),
    expired: round(expired),
    unfunded: round(unfunded),
    expiresAt: soonest ? new Date(soonest).toISOString() : null,
    grants: gs.map(({ _at, _exp, ...g }) => ({ ...g, left: round(g.left) })),
  };
}

/**
 * One meter's state for the current period.
 *   included  the level's monthly allowance (null = no limit: Enterprise, self-host, billing off)
 *   windows   periodWindows(…), current last
 *   topups    top-up grants from credit_grants: [{ amount, at, expiresAt, source }]
 *   trial     the trial grant, or null
 *   since     when the plan began: no grant for a period wholly before it
 *   spends    [{ at, amount }] since the oldest window's start
 * → { included, topup, used, remaining, expiresAt, paused, unlimited, unfunded, expired }
 */
export function meterState({ included, windows, topups = [], trial = null, spends = [], since = null, now = Date.now() }) {
  const t = typeof now === 'number' ? now : Date.parse(now);
  const cur = windows.at(-1);
  const curStart = Date.parse(cur.start);
  const used = round(spends.filter((s) => { const a = Date.parse(s.at); return a >= curStart && a <= t; })
    .reduce((a, s) => a + (Number(s.amount) || 0), 0));
  const liveTopups = topups.filter((g) => Date.parse(g.at) <= t && !(Date.parse(g.expiresAt) <= t));
  const topup = round(liveTopups.reduce((a, g) => a + (Number(g.amount) || 0), 0));
  if (included === null || included === undefined) {
    return { included: null, topup, used, remaining: null, expiresAt: null, paused: false, unlimited: true, unfunded: 0, expired: 0 };
  }
  const trialLive = trial && Date.parse(trial.at) <= t && t < Date.parse(trial.expiresAt);
  const grants = [
    ...planGrants(included, windows, since),
    ...(trial ? [{ ...trial, source: 'trial' }] : []),
    ...topups.map((g) => ({ ...g, source: g.source ?? 'topup' })),
  ];
  const r = runLedger(grants, spends, t);
  return {
    included: round((Number(included) || 0) + (trialLive ? Number(trial.amount) || 0 : 0)),
    topup,
    used,
    remaining: r.remaining,
    expiresAt: r.expiresAt,
    paused: !(r.remaining > 1e-9),
    unlimited: false,
    unfunded: r.unfunded,
    expired: r.expired,
  };
}

// ── Top-ups ─────────────────────────────────────────────────────────────────────────────────────

/** { kind, amount } when it is a top-up we sell, else null. Usage in dollars, credits in credits. */
export function parseTopup(body) {
  const kind = body?.kind;
  const amount = Number(body?.amount);
  if (!Number.isInteger(amount) || amount <= 0) return null;
  if (kind === 'usage') return amount % USAGE_TOPUP_STEP_USD === 0 && amount <= USAGE_TOPUP_MAX_USD ? { kind, amount } : null;
  if (kind === 'credits') return amount % CREDIT_TOPUP_STEP === 0 && amount <= CREDIT_TOPUP_MAX ? { kind, amount } : null;
  return null;
}

/** What a top-up costs, in cents. */
export function topupPriceCents({ kind, amount }) {
  if (kind === 'usage') return Math.round(amount * 100);
  if (kind === 'credits') return Math.round(amount * CREDIT_TOPUP_USD * 100);
  return 0;
}

// ── Workflows: an estimate before going live, and a cap per run ─────────────────────────────────

/** List price of an AI step with no history yet. */
export const AI_STEP_ESTIMATE_USD = 0.25;
/** The smallest cap a run gets. */
export const MIN_RUN_CAP_USD = 2;

/** A run's estimated usage at list price: the average of past runs, else a floor per AI step. */
export function estimateRunUsageUsd({ pastRunCostsUsd = [], aiSteps = 0 } = {}) {
  const past = pastRunCostsUsd.map(Number).filter((n) => Number.isFinite(n) && n >= 0);
  if (past.length) return round(usageUsdFromCost(past.reduce((a, b) => a + b, 0) / past.length), 4);
  return round(Math.max(0, Number(aiSteps) || 0) * AI_STEP_ESTIMATE_USD, 4);
}

/** The most one run may spend: the workflow's own cap, else five times the estimate, at least $2. */
export function runCapUsd(workflow, estimateUsd) {
  const own = Number(workflow?.capUsd ?? workflow?.cap_usd);
  if (Number.isFinite(own) && own > 0) return own;
  return Math.max(MIN_RUN_CAP_USD, round(5 * (Number(estimateUsd) || 0), 2));
}

// ── From rows to spends ─────────────────────────────────────────────────────────────────────────

const dayEnd = (day, t) => Math.min(Date.parse(`${day}T23:59:59.999Z`), t);

/**
 * Daily usage rows (meter_usage_daily: { day, feature, request_kind, model, cost_usd }, cost summed)
 * → { spends, byDay: Map(day → usd), byCategory(sinceIso) }. A day's spend lands at its end (or now).
 */
export function usageFromDailyRows(rows, now = Date.now()) {
  const t = typeof now === 'number' ? now : Date.parse(now);
  const spends = [];
  const byDay = new Map();
  const tagged = [];
  for (const r of rows ?? []) {
    if (!isBillableUsageRow(r)) continue;
    const day = String(r.day ?? '').slice(0, 10);
    if (!day) continue;
    const usd = usageUsdFromCost(r.cost_usd);
    const category = usageCategory(r.feature, r.request_kind ? `${r.request_kind}:` : null);
    spends.push({ at: new Date(dayEnd(day, t)).toISOString(), amount: usd, category });
    byDay.set(day, round((byDay.get(day) ?? 0) + usd, 6));
    tagged.push({ day, usd, category });
  }
  const byCategory = (sinceIso) => {
    const since = String(sinceIso ?? '').slice(0, 10);
    const out = Object.fromEntries(USAGE_CATEGORIES.map((c) => [c, 0]));
    for (const x of tagged) if (!since || x.day >= since) out[x.category] = round(out[x.category] + x.usd);
    return out;
  };
  return { spends, byDay, byCategory };
}

// ── The hidden ceiling (GET-1795) ───────────────────────────────────────────────────────────────
//
// Customers see one number, conversations. Underneath, ALL billable model spend on our models
// (reading, backfill, workflows, brain, signals, research) runs against a dollar ceiling at list
// price, so no path spends without a bound. Runs on the person's own Claude or Codex plan are
// written at cost 0 by the model door and so never touch it.
//
// It is sized so ordinary use reaches the conversation allowance first: every included conversation
// gets $0.15 at list, which is above what reading an hour-long meeting costs us at list, plus the
// level's own usage room for workflows and research. Starter: 500 × 0.15 + 20 = $95. Team:
// 2,000 × 0.15 + 80 = $380. The trial is sized like Starter. A level with no conversation limit
// (Managed, Enterprise) has no ceiling. Never shown to a customer; a pause on it is logged.
export const CEILING_USD_PER_CONVERSATION = 0.15;

/**
 * The hidden ceiling for one allowance ({ conversations, usageUsd }), in dollars at list, or null
 * (no ceiling) when the conversations are unlimited.
 */
export function ceilingUsd(allowance) {
  const conv = allowance?.conversations;
  if (conv == null) return null;
  const usage = Number(allowance?.usageUsd) || 0;
  return Math.round((conv * CEILING_USD_PER_CONVERSATION + usage) * 100) / 100;
}

// ── Conversations (GET-1795) ────────────────────────────────────────────────────────────────────
//
// THE meter a customer sees: how many conversations Root read this month. Counted from the read
// ledger, `observations` with property `noema.read`: Gmail writes one per thread (a re-read moves
// its observed_at, so a thread counts once in the month it was last read), meetings and calls one
// per conversation (workers/readLedger.mjs), Slack one per conversation. Each counts 1, whatever its
// length or kind.
//
// Not counted: a read on the customer's own Claude or Codex plan (`own_model`), and the history
// backfill (`backfill`, or a conversation that had gone quiet more than HISTORY_GAP_DAYS before it
// was read: live reading reads what just happened).

/** A conversation quiet this long before it was read is history, not this month's conversation. */
export const HISTORY_GAP_DAYS = 14;

const truthy = (v) => v === true || v === 'true';
const tsOf = (v) => { const t = Date.parse(String(v ?? '')); return Number.isFinite(t) ? t : NaN; };

/**
 * Whether one ledger row counts. Row: { observed_at, own_model, backfill, said_at, last_message_at }
 * (the flags may arrive as strings, from `value->>`).
 */
export function isCountedRead(row) {
  if (!row) return false;
  if (truthy(row.own_model) || truthy(row.backfill)) return false;
  const readAt = tsOf(row.observed_at);
  const saidAt = tsOf(row.last_message_at ?? row.said_at);
  if (Number.isFinite(readAt) && Number.isFinite(saidAt) && readAt - saidAt > HISTORY_GAP_DAYS * 86_400_000) return false;
  return true;
}

/** What kind of conversation a ledger row is: email, slack, meeting or call. */
export function conversationKind(row) {
  const src = String(row?.source ?? '');
  if (src === 'gmail') return 'email';
  if (src === 'slack') return 'slack';
  return row?.kind === 'call' ? 'call' : 'meeting';
}

export const CONVERSATION_KINDS = Object.freeze(['email', 'slack', 'meeting', 'call']);

/**
 * Count the conversations read in [startIso, endIso): distinct (source, external_id), each 1.
 * → { used, byKind: { email, slack, meeting, call } }
 */
export function countConversations(rows, startIso, endIso = null) {
  const start = tsOf(startIso);
  const end = endIso ? tsOf(endIso) : Infinity;
  const seen = new Set();
  const byKind = Object.fromEntries(CONVERSATION_KINDS.map((k) => [k, 0]));
  for (const r of rows ?? []) {
    const at = tsOf(r?.observed_at);
    if (!Number.isFinite(at) || (Number.isFinite(start) && at < start) || at >= end) continue;
    if (!isCountedRead(r)) continue;
    const key = `${r.source ?? ''}|${r.external_id ?? r.id ?? ''}`;
    if (seen.has(key)) continue;
    seen.add(key);
    byKind[conversationKind(r)]++;
  }
  return { used: seen.size, byKind };
}

/**
 * The conversations meter. `included` null = no limit (Enterprise, Managed, self-host).
 * → { included, used, remaining, paused, unlimited, byKind }
 */
export function conversationMeter({ included, used = 0, byKind = null }) {
  const kinds = byKind ?? Object.fromEntries(CONVERSATION_KINDS.map((k) => [k, 0]));
  if (included === null || included === undefined) {
    return { included: null, used, remaining: null, paused: false, unlimited: true, byKind: kinds };
  }
  const inc = Math.max(0, Number(included) || 0);
  return { included: inc, used, remaining: Math.max(0, inc - used), paused: used >= inc, unlimited: false, byKind: kinds };
}

/** data_credit_usage rows ({ occurred_at, credits, category }) → { spends, byDay, byCategory(sinceIso) }. */
export function creditsFromRows(rows) {
  const spends = [];
  const byDay = new Map();
  const items = [];
  for (const r of rows ?? []) {
    const n = Number(r.credits) || 0;
    if (n <= 0 || !r.occurred_at) continue;
    const day = String(r.occurred_at).slice(0, 10);
    const category = CREDIT_CATEGORIES.includes(r.category) ? r.category : 'enrichment';
    spends.push({ at: r.occurred_at, amount: n });
    byDay.set(day, (byDay.get(day) ?? 0) + n);
    items.push({ at: r.occurred_at, n, category });
  }
  const byCategory = (sinceIso) => {
    const out = Object.fromEntries(CREDIT_CATEGORIES.map((c) => [c, 0]));
    for (const x of items) if (!sinceIso || x.at >= sinceIso) out[x.category] += x.n;
    return out;
  };
  return { spends, byDay, byCategory };
}
