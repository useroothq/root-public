// Closing this month, from the evidence (GET-1853): the outlook's `this_month` read.
//
// Every open CRM deal, judged by @useroothq/core judgeLikelyThisMonth from what it is waiting on (its newest
// facts, from root_sql.facts), what holds it (stalls, departures, a pushed or slipping close date, the buyer's
// own later date, silence) and where the CRM puts it. The CRM close date is one input, never the filter, so a
// deal waiting only on a countersignature with a close date next month still reads likely.
//
// Reads the same evidence the forecast reads (syncedForecast.mjs loadSyncedDeals: the deals view, close-date
// and stage history, buyer timing) with the caller's SQL scope, so a member sees their own book and nothing
// else. With no CRM synced there are no deals to judge, and the read says so.

import { runReadonlySql, SQL_MAX_LIMIT, judgeLikelyThisMonth, thisMonthOf, loadMetricSettings, LIKELY_THIS_MONTH_DEFINITION, WAITING_ON_DEFINITION } from '@useroothq/core';
import { loadSyncedDeals } from './syncedForecast.mjs';
import { rowsToObjects } from './gtmAudit/snapshot.mjs';
import { slipWithoutProgress, pickBuyerTiming, dayOf } from './dealTiming.mjs';

const DAY = 86_400_000;
/** How far back facts are read: long enough for a departure, a stall or a step on paper to still count. */
export const FACT_DAYS = 120;
const CLOSED = new Set(['closed_won', 'closed_lost', 'disqualified', 'churned']);
const ORDER = { likely: 0, possible: 1, not_this_month: 2 };
const t = (v) => (v == null || v === '' ? NaN : Date.parse(v));

/** The facts query: live facts said since `since` on open deals, or on no deal yet (an account's own). */
export function factsSql(since) {
  const day = dayOf(since);
  return `select fact_id, deal_id, account_id, person_id, category, fact, quote, status, side, speaker_id, speaker_name, speaker_role, said_at, source_ref
  from facts where said_at >= '${day}' and (deal_outcome = 'open' or deal_id is null) order by said_at desc`;
}

/**
 * The facts of each open deal, and who holds which role. A fact linked to an open deal is that deal's; a fact
 * with no deal on an account that has exactly one open deal is that deal's; anything else is never guessed
 * onto a deal. Pure.
 */
export function factsByDeal(rows = [], openDeals = []) {
  const open = new Set(openDeals.map((d) => d.id));
  const byAccount = new Map();
  for (const d of openDeals) {
    if (!d.account_entity_id) continue;
    byAccount.set(d.account_entity_id, [...(byAccount.get(d.account_entity_id) ?? []), d.id]);
  }
  const out = new Map();
  const roles = new Map();
  for (const r of rows) {
    if (r.speaker_id && r.speaker_role && !roles.has(r.speaker_id)) roles.set(r.speaker_id, String(r.speaker_role));
    let dealId = r.deal_id && open.has(r.deal_id) ? r.deal_id : null;
    if (!dealId && !r.deal_id && r.account_id && (byAccount.get(r.account_id) ?? []).length === 1) dealId = byAccount.get(r.account_id)[0];
    if (!dealId) continue;
    if (!out.has(dealId)) out.set(dealId, []);
    out.get(dealId).push({
      id: r.fact_id ?? null, category: r.category ?? null, text: r.fact ?? '', quote: r.quote ?? null,
      status: r.status ?? null, side: r.side ?? 'them', person_id: r.person_id ?? null,
      speaker: r.speaker_name ?? null, said_at: r.said_at ?? null, source_ref: r.source_ref ?? null,
    });
  }
  return { facts: out, roles };
}

/** The last time a deal's close date moved to a different day: { from, to, at }, else null. Pure. */
export function lastPush(rows = []) {
  const seq = rows.filter((r) => Number.isFinite(t(r.changed_at)) && dayOf(r.close_date)).sort((a, b) => t(a.changed_at) - t(b.changed_at));
  let last = null;
  for (let i = 1; i < seq.length; i++) {
    const from = dayOf(seq[i - 1].close_date), to = dayOf(seq[i].close_date);
    if (from !== to && to > from) last = { from, to, at: seq[i].changed_at };
    else if (from !== to) last = null; // pulled in since: the latest move was not a push
  }
  return last;
}

/**
 * Judge every open deal in a synced snapshot (loadSyncedDeals) against its facts. Pure, so a test hands in the
 * rows. `lastActivity`: deal id → last activity on the deal or its account.
 */
export function judgeOpenDeals(snap, factRows, { now = Date.now(), settings = null, lastActivity = new Map(), accountId = null } = {}) {
  const deals = (snap?.deals ?? []).filter((d) => !d.archived && !CLOSED.has(d.stage) && (!accountId || d.account_entity_id === accountId));
  const { facts, roles } = factsByDeal(factRows, deals);
  const group = (rows = []) => {
    const m = new Map();
    for (const r of rows) m.set(r.deal_id, [...(m.get(r.deal_id) ?? []), r]);
    return m;
  };
  const closeHist = group(snap?.close_date_history);
  const stageHist = group(snap?.stage_history);
  const opened = new Map(deals.map((d) => [d.id, d.opened_at]));
  const timing = pickBuyerTiming(snap?.buyer_timing ?? [], opened);

  const judged = deals.map((d) => {
    const hist = closeHist.get(d.id) ?? [];
    const slip = hist.length ? { ...slipWithoutProgress(hist, stageHist.get(d.id) ?? []), last_push: lastPush(hist) } : null;
    const bt = timing.get(d.id);
    const r = judgeLikelyThisMonth({
      stage: d.stage, stage_label: d.stage_label, close_date: d.close_date, forecast_category: d.forecast_category,
      next_step: d.next_step, next_step_at: d.next_step_at, opened_at: d.opened_at,
      last_activity_at: lastActivity.get(d.id) ?? null,
      slip, buyer_timing: bt ? { starts_on: bt.starts_on, said_at: bt.said_at, source_ref: null } : null,
    }, facts.get(d.id) ?? [], { now, roles, settings });
    return {
      deal_id: d.id, name: d.name, account_entity_id: d.account_entity_id ?? null,
      amount: d.amount ?? null, currency: d.currency ?? null,
      likely_this_month: r.verdict,
      waiting_on: r.waiting_on,
      buyer_latest: r.buyer_latest,
      for: r.for,
      against: r.against,
      crm: r.crm,
      crm_disagrees: r.crm_disagrees,
      disagreement: r.disagreement,
    };
  });
  judged.sort((a, b) => ORDER[a.likely_this_month] - ORDER[b.likely_this_month]
    || String(a.crm.close_date ?? '9999').localeCompare(String(b.crm.close_date ?? '9999')));
  return judged;
}

/** Each deal's last activity: the deal's own row, else its account's (the list rows the board reads). */
async function loadLastActivity(supabase, workspaceId, deals) {
  const ids = [...new Set(deals.flatMap((d) => [d.id, d.account_entity_id]).filter(Boolean))];
  const at = new Map();
  for (let i = 0; i < ids.length; i += 200) {
    const { data } = await supabase.from('entity_list_rows').select('entity_id, last_activity_at')
      .eq('workspace_id', workspaceId).in('kind', ['deal', 'account']).in('entity_id', ids.slice(i, i + 200));
    for (const r of data ?? []) {
      if (r.last_activity_at && !(t(at.get(r.entity_id)) >= t(r.last_activity_at))) at.set(r.entity_id, r.last_activity_at);
    }
  }
  const out = new Map();
  for (const d of deals) {
    const own = at.get(d.id), acct = at.get(d.account_entity_id);
    const best = [own, acct].filter(Boolean).sort((a, b) => t(b) - t(a))[0];
    if (best) out.set(d.id, best);
  }
  return out;
}

/**
 * The this_month read for the outlook. `scope` is the caller's SQL scope (routes/v2/sql.mjs sqlScopeFor);
 * `accountId` narrows it to one account's deals. Never throws: a read that fails says so in `note`.
 */
export async function loadThisMonth(supabase, workspaceId, { scope = {}, now = Date.now(), accountId = null } = {}) {
  const { month, ends } = thisMonthOf(now);
  const definition = { likely_this_month: LIKELY_THIS_MONTH_DEFINITION(), waiting_on: WAITING_ON_DEFINITION() };
  const base = { month, month_ends: ends, as_of: new Date(now).toISOString(), definition };
  try {
    const snap = await loadSyncedDeals(supabase, workspaceId, { now, scope });
    if (!snap) return { ...base, deals: [], note: 'No CRM deals are synced, so there are no deals to judge for this month. Connect HubSpot in Settings > Integrations.' };
    const caveats = [...(snap.caveats ?? [])];
    const since = new Date(now - FACT_DAYS * DAY).toISOString();
    const run = await runReadonlySql(supabase, { workspaceId, query: factsSql(since), limit: SQL_MAX_LIMIT, scope });
    let factRows = [];
    if (run?.ok) {
      factRows = rowsToObjects(run);
      if (run.truncated) caveats.push(`Only the newest ${SQL_MAX_LIMIT} facts were read; an older step on paper may be missing.`);
    } else {
      caveats.push('The facts could not be read, so what each deal is waiting on comes from the CRM next step only.');
    }
    const open = snap.deals.filter((d) => !d.archived && !CLOSED.has(d.stage));
    const [settings, lastActivity] = await Promise.all([
      loadMetricSettings(supabase, workspaceId).catch(() => null),
      loadLastActivity(supabase, workspaceId, open).catch(() => new Map()),
    ]);
    const deals = judgeOpenDeals(snap, factRows, { now, settings, lastActivity, accountId });
    return { ...base, deals, ...(caveats.length ? { caveats } : {}) };
  } catch (err) {
    console.error('[thisMonth]', err?.message ?? err);
    return { ...base, deals: [], note: 'The this-month read could not be computed; retry.' };
  }
}
