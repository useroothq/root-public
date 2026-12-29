// The meters, read from the database (GET-1446, GET-1795). The counting rules are pure and live in
// @useroothq/core (meters.mjs); the amounts a level includes come from the level catalogue
// (planLevels.mjs). This file reads the rows, runs the ledger and answers the gates.
//
//   conversations  THE meter a customer sees (GET-1795): conversations Root read this month, from
//                  the read ledger (noema.read). Pauses reading new conversations.
//   usage          ALL our model work, dollars at list price (llm_usage.cost_usd x 5), now a HIDDEN
//                  safety ceiling (ceilingUsd in core: $0.15 a conversation plus the level's usage
//                  room). Reading pauses on it as well as on conversations; everything else on it
//                  alone. Own-plan runs cost 0 and never touch it. Never shown to a customer.
//   credits        data from providers (data_credit_usage). Waits for enrichment; not shown.
//
// RUNNING OUT PAUSES ONLY THAT METER. MCP, the app and the other meters keep working, and nothing
// is billed past what was bought. Every gate FAILS OPEN: a count that errors lets the work through.
//
// No limit at all on self-host, where billing is off, and on Enterprise.

import {
  getSupabaseClient, resolvePlan, allowanceOf, TRIAL, LEVELS, ENTERPRISE, loadReading, workflowAiSource,
  periodWindows, meterState, usageFromDailyRows, creditsFromRows, USAGE_CATEGORIES, CREDIT_CATEGORIES,
  ceilingUsd, countConversations, conversationMeter, CONVERSATION_KINDS,
} from '@useroothq/core';
import { billingEnabled } from './billingHooks.mjs';
import { isSelfHosted } from './plans.mjs';

const DAY_MS = 86_400_000;
const TTL_MS = 60_000;
const cache = new Map();   // teamId → { at, value }

/** Billing is off (self-host, an open-source build, no Stripe): nothing is metered against a limit. */
export function metersUnlimited() {
  return isSelfHosted() || !billingEnabled();
}

const levelForClient = (l) => (l ? {
  id: l.id, name: l.name, priceUsd: l.priceUsd ?? null, includedConversations: l.includedConversations ?? null,
  includedUsageUsd: l.includedUsageUsd ?? null, includedCredits: l.includedCredits ?? null,
} : null);

/**
 * The levels the app offers, in order, Enterprise last: the ones sold (Starter, Team) and Managed.
 * Levels 3 to 5 are no longer sold (GET-1795); a workspace on one still sees it as its own level.
 */
export function levelsForClient() {
  return [...LEVELS, ENTERPRISE].filter((l) => l.selfServe || l.id === 'white_glove' || l.id === 'enterprise').map(levelForClient);
}

/**
 * The read ledger (noema.read) since `since`, the fields the conversations meter counts. Bounded
 * and paged. The flags come back as text (value->>…). Columns checked against supabase/schema.sql.
 */
async function conversationRows(supabase, wsIds, since) {
  if (!wsIds.length) return [];
  const out = [];
  for (let from = 0; from < 100_000; from += 1000) {
    const { data, error } = await supabase.from('observations')
      .select('id, source, external_id, observed_at, own_model:value->>own_model, backfill:value->>backfill, said_at:value->>said_at, last_message_at:value->>last_message_at, kind:value->>kind')
      .in('workspace_id', wsIds).eq('property', 'noema.read').gte('observed_at', since)
      .order('observed_at', { ascending: true }).range(from, from + 999);
    if (error) throw error;
    out.push(...(data ?? []));
    if (!data || data.length < 1000) break;
  }
  return out;
}

async function teamWorkspaceIds(supabase, teamId) {
  const { data, error } = await supabase.from('workspaces').select('id').eq('team_id', teamId);
  if (error) throw error;
  return (data ?? []).map((w) => w.id);
}

/** llm_usage per day since `since`: the meter_usage_daily rpc, else the raw rows summed here. */
async function usageDailyRows(supabase, wsIds, since) {
  if (!wsIds.length) return [];
  // Paged: PostgREST caps an rpc's rows like a table's (1,000 by default).
  const paged = [];
  let rpcError = null;
  for (let from = 0; from < 100_000; from += 1000) {
    const { data, error } = await supabase.rpc('meter_usage_daily', { ws_ids: wsIds, since }).range(from, from + 999);
    if (error) { rpcError = error; break; }
    paged.push(...(data ?? []));
    if (!data || data.length < 1000) break;
  }
  if (!rpcError) return paged;
  // The function is not on this database yet: sum the rows (bounded).
  const out = new Map();
  for (let from = 0; from < 50_000; from += 1000) {
    const { data: rows, error: e } = await supabase.from('llm_usage')
      .select('feature, request_id, model, cost_usd, occurred_at')
      .in('workspace_id', wsIds).gte('occurred_at', since)
      .order('occurred_at', { ascending: true }).range(from, from + 999);
    if (e) throw e;
    for (const r of rows ?? []) {
      const day = String(r.occurred_at).slice(0, 10);
      const kind = String(r.request_id ?? '').split(':')[0] || null;
      const k = `${day}|${r.feature}|${kind}|${r.model}`;
      const cur = out.get(k) ?? { day, feature: r.feature, request_kind: kind, model: r.model, cost_usd: 0 };
      cur.cost_usd += Number(r.cost_usd) || 0;
      out.set(k, cur);
    }
    if (!rows || rows.length < 1000) break;
  }
  return [...out.values()];
}

async function creditRows(supabase, wsIds, since) {
  if (!wsIds.length) return [];
  const out = [];
  for (let from = 0; from < 50_000; from += 1000) {
    const { data, error } = await supabase.from('data_credit_usage')
      .select('occurred_at, credits, category')
      .in('workspace_id', wsIds).gte('occurred_at', since)
      .order('occurred_at', { ascending: true }).range(from, from + 999);
    if (error) throw error;
    out.push(...(data ?? []));
    if (!data || data.length < 1000) break;
  }
  return out;
}

/** Top-ups and hand grants still live at `since`, per meter: { usage: [...], credits: [...] }. */
async function grantRows(supabase, teamId, since) {
  const { data, error } = await supabase.from('credit_grants')
    .select('meter, amount, created_at, expires_at, kind')
    .eq('team_id', teamId).not('meter', 'is', null).or(`expires_at.is.null,expires_at.gt.${since}`);
  if (error) throw error;
  const out = { usage: [], credits: [] };
  for (const g of data ?? []) {
    if (!out[g.meter]) continue;
    // A grant by hand with no expiry never expires.
    out[g.meter].push({ amount: Number(g.amount) || 0, at: g.created_at, expiresAt: g.expires_at ?? '9999-12-31T00:00:00.000Z', source: g.kind ?? 'topup' });
  }
  return out;
}

async function subscriptionOf(supabase, teamId) {
  const { data } = await supabase.from('subscriptions').select('*').eq('team_id', teamId).maybeSingle();
  return data ?? null;
}

/**
 * Who runs the AI for a workspace: 'subscription' when its workflows run on the owner's own Claude or
 * Codex (workspaces.workflow_ai_source, PUT /api/reading/workflows), else 'ours'. Fails to 'ours'.
 */
export async function aiSourceOf(supabase, workspaceId) {
  if (!workspaceId) return 'ours';
  try {
    return (await workflowAiSource(supabase, workspaceId)) === 'own_plan' ? 'subscription' : 'ours';
  } catch {
    return 'ours';
  }
}

/** Who reads calls and email: 'subscription' in own-plan reading mode (PUT /api/reading), else 'ours'. */
export async function readingSourceOf(supabase, workspaceId) {
  if (!workspaceId) return 'ours';
  try {
    const { reading } = await loadReading(supabase, workspaceId);
    return reading?.mode === 'own_plan' ? 'subscription' : 'ours';
  } catch {
    return 'ours';
  }
}

/**
 * Both meters for a team, now.
 * → { resolved, subscription, period: { start, end }, windows, unlimited,
 *     usage: meterState + byCategory, credits: meterState + byCategory, daily: { usage: Map, credits: Map } }
 */
export async function computeTeamMeters(supabase, teamId, { subscription, now = Date.now(), historyDays = 0 } = {}) {
  const sub = subscription === undefined ? await subscriptionOf(supabase, teamId) : subscription;
  const resolved = resolvePlan(sub, now);
  // `unlimited`: no limit is ENFORCED (self-host, billing off). The allowances are still worked
  // out with billing off (GET-1449), so Billing shows the level and balances before Stripe is on;
  // the gates read `unlimited` and let everything through. Self-host has no levels at all.
  const unlimited = metersUnlimited();
  const showLimits = !isSelfHosted();
  const isTrial = resolved.kind === 'trial';
  // The trial resets nothing: its window is calendar months, its grant is its own.
  const windows = periodWindows(isTrial ? null : sub?.current_period_start ?? null, now, 2);
  const period = { start: windows.at(-1).start, end: windows.at(-1).end };
  // The ledger needs the oldest window; a daily chart may ask further back.
  const since = new Date(Math.min(Date.parse(windows[0].start), now - historyDays * DAY_MS)).toISOString();

  const allowance = allowanceOf(resolved);
  let trial = null;
  if (isTrial && sub?.trial_ends_at) {
    const end = Date.parse(sub.trial_ends_at);
    const start = new Date(end - TRIAL.days * DAY_MS).toISOString();
    trial = { start, end: sub.trial_ends_at };
  }
  // Included per period: the level's; the trial's half of level 1 is a grant of its own.
  const included = (m) => (!showLimits ? null : isTrial ? 0 : allowance[m]);

  // The conversations counted: this billing period, or the trial's own seven days.
  const convFrom = trial ? trial.start : period.start;
  const convTo = trial ? trial.end : period.end;
  const wsIds = await teamWorkspaceIds(supabase, teamId);
  const [uRows, cRows, grants, readRows] = await Promise.all([
    usageDailyRows(supabase, wsIds, since),
    creditRows(supabase, wsIds, since),
    grantRows(supabase, teamId, since),
    conversationRows(supabase, wsIds, convFrom),
  ]);
  const u = usageFromDailyRows(uRows, now);
  const c = creditsFromRows(cRows);
  const counted = countConversations(readRows, convFrom, convTo);
  const conversations = conversationMeter({
    included: !showLimits ? null : allowance.conversations, used: counted.used, byKind: counted.byKind,
  });
  // When the level began: a trial that converted keeps its row, so a level counts from the trial's
  // end, never from the trial's start (no grant for a period spent on the trial).
  const planSince = [sub?.created_at, isTrial ? null : sub?.trial_ends_at].filter(Boolean).sort().at(-1) ?? null;
  // The hidden ceiling (GET-1795): every dollar of our model work counts, reading and backfill
  // included, sized per level so the conversation allowance is reached first. The trial gets
  // Starter's. A level with no conversation limit has none.
  const ceiling = !showLimits ? null : isTrial ? 0 : ceilingUsd(allowance);
  const trialCeiling = ceilingUsd(allowanceOf({ kind: 'level', planId: 'level_1', level: LEVELS[0] }));
  const usage = meterState({
    included: ceiling, windows, topups: grants.usage, spends: u.spends, since: planSince, now,
    trial: trial ? { amount: trialCeiling, at: trial.start, expiresAt: trial.end } : null,
  });
  const credits = meterState({
    included: included('credits'), windows, topups: grants.credits, spends: c.spends, since: planSince, now,
    trial: trial ? { amount: TRIAL.credits, at: trial.start, expiresAt: trial.end } : null,
  });
  return {
    resolved, subscription: sub, period, windows, unlimited, trial,
    conversations,
    usage: { ...usage, byCategory: u.byCategory(period.start) },
    credits: { ...credits, byCategory: c.byCategory(period.start) },
    daily: { usage: u.byDay, credits: c.byDay },
  };
}

/** computeTeamMeters, remembered a minute per team (the gates ask often). */
export async function teamMeters(supabase, teamId, opts = {}) {
  const hit = cache.get(teamId);
  if (!opts.fresh && hit && Date.now() - hit.at < TTL_MS) return hit.value;
  const value = await computeTeamMeters(supabase, teamId, opts);
  cache.set(teamId, { at: Date.now(), value });
  return value;
}

/** Drop a team's remembered meters: after a top-up, a level change or a spend that must show now. */
export function forgetTeamMeters(teamId) {
  if (teamId) cache.delete(teamId); else cache.clear();
}

async function teamOfWorkspace(supabase, workspaceId) {
  const { data } = await supabase.from('workspaces').select('team_id').eq('id', workspaceId).maybeSingle();
  return data?.team_id ?? null;
}

/** Both meters for the team a workspace belongs to, or null when it cannot be resolved. */
export async function workspaceMeters(supabase, workspaceId, opts = {}) {
  const teamId = await teamOfWorkspace(supabase, workspaceId);
  return teamId ? teamMeters(supabase, teamId, opts) : null;
}

/**
 * THE READING GATE (GET-1795): may Root read new conversations for this team now? Pure over meters.
 * → { allowed, reason: null | 'no_plan' | 'trial_ended' | 'conversations_paused' | 'usage_ceiling' }
 * No plan or an ended trial stops reading; so does EITHER a month's conversations used up or the
 * hidden dollar ceiling reached (a month of unusually expensive reads). The ceiling is sized so the
 * conversations come first; when it trips instead, that is ours to look at, so it is logged.
 */
export function readingGate(m) {
  if (!m || m.unlimited) return { allowed: true, reason: null };
  // Free (GET-1869): Root reads nothing on Free; an ended Team trial says so by its own reason.
  if (m.resolved.kind === 'free' || m.resolved.kind === 'none') return { allowed: false, reason: m.resolved.trialEndsAt ? 'trial_ended' : 'no_plan' };
  if (m.conversations?.paused) return { allowed: false, reason: 'conversations_paused' };
  if (m.usage?.paused) return { allowed: false, reason: 'usage_ceiling' };
  return { allowed: true, reason: null };
}

/** One log line when the hidden ceiling stops work (never shown to the customer). */
export function logCeiling(m, what) {
  const u = m?.usage;
  const conv = m?.conversations;
  console.warn(`[meters] hidden ceiling reached (${what}): team=${m?.subscription?.team_id ?? '?'} ` +
    `$${Math.round((u?.used ?? 0) * 100) / 100} of $${u?.included ?? '?'} (+${u?.topup ?? 0}), ` +
    `conversations ${conv?.used ?? '?'} of ${conv?.included ?? '∞'}`);
}

/**
 * THE USAGE GATE. Every piece of our model work a person or a workflow starts asks it first.
 *   const gate = await requireUsage(supabase, workspaceId);
 *   if (!gate.ok) return res.status(gate.status).json(gate.body);
 * Fails open. A run on the workspace's own subscription never needs to ask: it spends no usage.
 */
export async function requireUsage(supabase, workspaceId, { meters = workspaceMeters } = {}) {
  let m = null;
  try { m = await meters(supabase ?? getSupabaseClient(), workspaceId); } catch (err) {
    console.warn('[meters] usage gate lookup failed, allowing:', err?.message || err);
  }
  if (!m || m.unlimited || !m.usage.paused) return { ok: true, usage: m?.usage ?? null };
  const noPlan = m.resolved.kind === 'free' || m.resolved.kind === 'none';
  const error = noPlan ? (m.resolved.trialEndsAt ? 'trial_ended' : 'no_plan') : 'usage_paused';
  if (error === 'usage_paused') logCeiling(m, 'usage gate');
  // The usage meter is a hidden ceiling now (GET-1795): never name dollars to a customer.
  const message = error === 'trial_ended'
    ? 'Your Team trial has ended, so this workspace is on Free. Your GTM Brain, audit and roadmap keep working; reading your calls and email, and runs like this one, are part of Team. Upgrade to Team to start them again.'
    : error === 'no_plan'
      ? 'This workspace is on Free. Your GTM Brain, audit and roadmap work; reading your calls and email, and runs like this one, are part of Team.'
      : 'This month\'s room for AI work is used up, so new runs are paused until next month. Move up a plan or talk to us to start them again. MCP and the app keep working.';
  return {
    ok: false,
    status: 402,
    body: { error, meter: 'usage', usage: { usedUsd: m.usage.used, remainingUsd: 0, includedUsd: m.usage.included, topupUsd: m.usage.topup }, message },
    usage: m.usage,
  };
}

/**
 * THE CREDIT GATE, before a data lookup: is there room for `credits` more? Fails open.
 * A lookup that finds nothing should not be charged: call spendDataCredits only on a hit.
 */
export async function requireDataCredits(supabase, workspaceId, credits = 0, { meters = workspaceMeters } = {}) {
  let m = null;
  try { m = await meters(supabase ?? getSupabaseClient(), workspaceId); } catch (err) {
    console.warn('[meters] credit gate lookup failed, allowing:', err?.message || err);
  }
  if (!m || m.unlimited) return { ok: true, credits: m?.credits ?? null };
  const need = Math.max(0, Number(credits) || 0);
  const left = Number(m.credits.remaining) || 0;
  if (!m.credits.paused && left >= need) return { ok: true, credits: m.credits };
  return {
    ok: false,
    status: 402,
    body: {
      error: 'credits_paused',
      meter: 'credits',
      credits: { used: m.credits.used, remaining: left, included: m.credits.included, topup: m.credits.topup, needed: need },
      message: `This needs ${need.toLocaleString('en-US')} data credits and ${left.toLocaleString('en-US')} are left, so data lookups and signals are paused. Add credits or move up a level and they start again. MCP, the app and usage keep working.`,
    },
    credits: m.credits,
  };
}

/**
 * Record a data lookup's credits. Idempotent on `ref` (a second charge with the same ref is a no-op).
 * Never throws: metering must not break the lookup it measures.
 */
export async function spendDataCredits(supabase, { workspaceId, teamId = null, category, credits, reason, ref = null }) {
  const n = Math.round(Number(credits) || 0);
  if (!workspaceId || n <= 0 || !CREDIT_CATEGORIES.includes(category)) return { ok: false };
  try {
    const team = teamId ?? await teamOfWorkspace(supabase, workspaceId);
    const { error } = await supabase.from('data_credit_usage').insert({
      workspace_id: workspaceId, team_id: team, category, credits: n, reason: String(reason ?? category), ref,
    });
    if (error && error.code !== '23505') { console.warn('[meters] credit spend not recorded:', error.message); return { ok: false }; }
    if (team) forgetTeamMeters(team);
    return { ok: true, duplicate: error?.code === '23505' };
  } catch (err) {
    console.warn('[meters] credit spend threw:', err?.message || err);
    return { ok: false };
  }
}

/**
 * The usage meter as the alert emails read it: { unlimited, used, included, remaining, percentUsed,
 * state ('ok' | 'warn' at 90% | 'over' when paused), periodStart, nextTier }. Dollars.
 */
export function usageAlertView(m) {
  const u = m.usage;
  const included = u.included == null ? null : Math.round(((u.included ?? 0) + (u.topup ?? 0)) * 100) / 100;
  const percentUsed = included ? Math.round((u.used / included) * 100) : 0;
  return {
    unit: 'usd',
    unlimited: !!(m.unlimited || u.unlimited),
    used: Math.round(u.used * 100) / 100,
    included,
    remaining: u.remaining,
    percentUsed,
    state: m.unlimited || u.unlimited ? 'ok' : u.paused ? 'over' : percentUsed >= 90 ? 'warn' : 'ok',
    periodStart: m.period.start,
    nextTier: null,
  };
}

/**
 * The data-credits meter in the shape the credits_low alert reads (GET-1447): the same fields as
 * usageAlertView, over m.credits instead of m.usage, so credits_low follows data credits and never
 * usage dollars. `state` is 'over' when credits are out (lookups pause), else 'ok': no ops email
 * covers credits at 90%, so the 80% alert runs up to 100%.
 */
export function creditsAlertView(m) {
  const c = m.credits;
  const included = c.included == null ? null : (c.included ?? 0) + (c.topup ?? 0);
  const percentUsed = included ? Math.round((c.used / included) * 100) : 0;
  return {
    unit: 'credits',
    unlimited: !!(m.unlimited || c.unlimited),
    used: c.used,
    included,
    topup: c.topup ?? 0,
    remaining: c.remaining,
    percentUsed,
    state: m.unlimited || c.unlimited ? 'ok' : c.paused ? 'over' : 'ok',
    periodStart: m.period.start,
    nextTier: null,
  };
}

/** creditsAlertView for a team, now. */
export async function teamCreditsAlertView(supabase, teamId, subscription) {
  return creditsAlertView(await computeTeamMeters(supabase, teamId, { subscription }));
}

/**
 * The conversations meter as the conversations_low alert reads it (GET-1799):
 * { included, used, paused, periodStart, resetsAt }, the period being this billing month (the
 * trial's own days on a trial). Null where nothing is limited: billing off, self-host, a level
 * with no conversation limit (Managed, Enterprise). The usage dollars are never in it.
 */
export async function teamConversationsForAlert(supabase, teamId, subscription, { now = Date.now() } = {}) {
  const m = await computeTeamMeters(supabase, teamId, { subscription, now });
  const c = m.conversations;
  if (m.unlimited || !c || c.unlimited || !(Number(c.included) > 0)) return null;
  return {
    included: c.included, used: c.used, paused: !!c.paused,
    periodStart: m.trial ? m.trial.start : m.period.start,
    resetsAt: m.trial ? m.trial.end : m.period.end,
  };
}

/** usageAlertView for a team, now. */
export async function teamUsageAlertView(supabase, teamId, subscription) {
  return usageAlertView(await computeTeamMeters(supabase, teamId, { subscription }));
}

// ── The shapes routes answer with ─────────────────────────────────────────────────────────────

const r2 = (n) => (n == null ? null : Math.round(Number(n) * 100) / 100);

/** The usage block of GET /api/billing/state (dollars at list price). */
export function usageBlock(m) {
  const u = m.usage;
  return {
    includedUsd: r2(u.included), topupUsd: r2(u.topup), usedUsd: r2(u.used),
    remainingUsd: r2(u.remaining), expiresAt: u.expiresAt ?? null, paused: !m.unlimited && !!u.paused,
    byCategory: Object.fromEntries(USAGE_CATEGORIES.map((k) => [k, r2(u.byCategory?.[k] ?? 0)])),
  };
}

/** The conversations block of GET /api/billing/state (GET-1795): the one number Billing shows. */
export function conversationsBlock(m) {
  const c = m.conversations ?? conversationMeter({ included: null });
  return {
    included: c.included, used: c.used, remaining: c.remaining,
    paused: !m.unlimited && !!c.paused, unlimited: !!c.unlimited,
    byKind: Object.fromEntries(CONVERSATION_KINDS.map((k) => [k, c.byKind?.[k] ?? 0])),
    resetsAt: m.trial ? null : m.period?.end ?? null,
  };
}

/** The credits block of GET /api/billing/state. */
export function creditsBlock(m) {
  const c = m.credits;
  return {
    included: c.included, topup: c.topup, used: c.used, remaining: c.remaining,
    expiresAt: c.expiresAt ?? null, paused: !m.unlimited && !!c.paused,
    byCategory: Object.fromEntries(CREDIT_CATEGORIES.map((k) => [k, c.byCategory?.[k] ?? 0])),
  };
}

/** GET /api/billing/state, the contract GET-1447 renders. Extra fields are additive only. */
export function billingStateBody(m, { aiSource = 'ours', portalAvailable = false, levels = true } = {}) {
  const level = m.resolved.kind === 'level' ? levelForClient(m.resolved.level) : null;
  // A running Team trial, or (GET-1869) one that ended and left the workspace on Free.
  const trial = m.resolved.kind === 'trial'
    ? { active: !m.resolved.ended, endsAt: m.resolved.endsAt ?? null, conversations: TRIAL.conversations, usageUsd: TRIAL.usageUsd, credits: TRIAL.credits }
    : m.resolved.kind === 'free' && m.resolved.trialEndsAt
      ? { active: false, endsAt: m.resolved.trialEndsAt, conversations: TRIAL.conversations, usageUsd: TRIAL.usageUsd, credits: TRIAL.credits }
      : null;
  return {
    level,
    trial,
    // Additive (GET-1869): on Free. Free keeps the GTM Brain, the audit and the roadmap; Team adds the rest.
    free: m.resolved.kind === 'free' && !m.unlimited,
    period: m.period,
    // Additive (GET-1795): the meter a customer sees. usage and credits stay for older clients.
    conversations: conversationsBlock(m),
    usage: usageBlock(m),
    credits: creditsBlock(m),
    aiSource,
    levels: levels ? levelsForClient() : [],
    portalAvailable: !!portalAvailable,
    // Additive: no limit to show (self-host, Enterprise): both balances read "Unlimited".
    unlimited: !!(m.usage.unlimited && m.credits.unlimited),
    // Additive (GET-1449): limits are enforced. False while billing is off: balances show, nothing pauses.
    enforced: !m.unlimited,
  };
}

/** GET /api/usage/daily?days=N → { days: [{ date, usageUsd, credits }] }, oldest first, every day present. */
export function dailyBody(m, days, now = Date.now()) {
  const out = [];
  const today = new Date(now);
  for (let i = days - 1; i >= 0; i--) {
    const d = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate()) - i * DAY_MS).toISOString().slice(0, 10);
    out.push({ date: d, usageUsd: r2(m.daily.usage.get(d) ?? 0), credits: m.daily.credits.get(d) ?? 0 });
  }
  return { days: out };
}

/** The days a daily read may ask for: 1..90, default 30. */
export function parseDays(input) {
  if (input === undefined || input === null || input === '') return 30;
  const n = Number(input);
  return Number.isInteger(n) && n >= 1 && n <= 90 ? n : null;
}
