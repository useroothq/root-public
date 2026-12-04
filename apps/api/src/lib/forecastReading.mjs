// The forecast as a reading an agent can narrate (GET-1664).
//
// runForecast (core/cloud/forecast.ts) computes the roll-up: expected revenue for a period, the
// p10–p90 band from simulation, the deals that carry it. Since /v2/forecast left with its page
// (GET-1305) nothing served it, although the worker kept writing a snapshot every Monday.
//
// A RevOps lead's first question at a forecast call is not "what is the number" but "what moved
// since last week". So the reading carries the diff against the last snapshot of the same period:
// the change in the number and the band, the deals that came in, dropped out, or moved. The
// snapshot is what was predicted while the period was open; comparing against it is honest in a way
// re-running last week's inputs is not.
//
// What it does not do: invent a diff when there is no snapshot, count a deal with no amount as zero
// (missing_amount_count says how many), or hide that a model version changed between the two.

import { commitSplit } from '@useroothq/core';

const DEFAULT_DEAL_CAP = 25;
const MOVED_CAP = 10;
// A move worth naming: the stage changed, or the deal's contribution changed by at least this share.
const MOVE_SHARE = 0.1;

const round = (n) => (n == null ? null : Math.round(Number(n)));

const CRM_DEALS_CAP = 5;

// `crmDeals`: the open CRM deals on this row's account, with the rep's forecast category and next step
// (GET-1749). A row is an account: with one open CRM deal its call is the row's; with several they are
// listed, since no one category stands for them all.
function dealRow(d, crmDeals = null) {
  const one = crmDeals?.length === 1 ? crmDeals[0] : null;
  return {
    entity_id: d.entityId,
    name: d.name ?? null,
    stage: d.stage ?? null,
    amount: d.amount ?? null,
    p_win: d.pWin == null ? null : +Number(d.pWin).toFixed(3),
    p_close: d.pClose == null ? null : +Number(d.pClose).toFixed(3),
    contribution: round(d.contribution),
    crm_deal_id: one?.id ?? null,
    forecast_category: one?.forecast_category ?? null,
    next_step: one?.next_step ?? null,
    next_step_at: one?.next_step_at ?? null,
    ...(crmDeals?.length > 1 ? {
      crm_deals: crmDeals.slice(0, CRM_DEALS_CAP).map((c) => ({
        id: c.id, name: c.name, amount: c.amount, forecast_category: c.forecast_category, next_step: c.next_step, next_step_at: c.next_step_at,
      })),
    } : {}),
    ...(d.caveat ? { caveat: d.caveat } : {}),
  };
}

/**
 * The commit split (GET-1750): the agent names the deals in each group, the totals are counted in
 * the registry (commitSplit). `lookup(id)` gives { amount, currency, parent } for a deal, undefined
 * when Root cannot place the id: those are listed in unknown_ids and never counted. `parent` is the
 * forecast row (account) a CRM deal sits under: a row's amount already holds its deals, so sending
 * both is refused, as is an id in both groups. Amounts in several currencies are never added
 * together: the split comes per currency in `by_currency`, with `currency` null.
 */
export function commitSplitFor(commit, lookup, defaultCurrency = null) {
  if (!commit) return null;
  const evidenced = [...new Set(commit.evidenced ?? [])];
  const questioned = [...new Set(commit.worth_questioning ?? [])];
  const both = evidenced.filter(id => questioned.includes(id));
  if (both.length) return { error: 'commit_ids_in_both_groups', ids: both, detail: 'A deal is either fully evidenced or worth questioning, never both. Send each id once.' };
  const sent = new Set([...evidenced, ...questioned]);
  const nested = [...sent].filter(id => { const p = lookup(id)?.parent; return p && sent.has(p); });
  if (nested.length) {
    return { error: 'commit_ids_overlap', ids: nested, detail: "Each of these deals sits under a forecast row you also sent, and the row's amount already holds it. Send the row or its deals, not both." };
  }
  const unknown = [];
  const rows = (ids) => ids.flatMap((id) => {
    const d = lookup(id);
    if (d === undefined) { unknown.push(id); return []; }
    const cur = d.currency ?? defaultCurrency;
    return [{ id, amount: d.amount ?? null, currency: cur ? String(cur).toUpperCase() : null }];
  });
  const ev = rows(evidenced), wq = rows(questioned);
  const codes = [...new Set([...ev, ...wq].filter(r => r.amount != null).map(r => r.currency).filter(Boolean))].sort();
  const extra = unknown.length ? { unknown_ids: unknown } : {};
  if (codes.length <= 1) return { currency: codes[0] ?? (defaultCurrency ? String(defaultCurrency).toUpperCase() : null), ...commitSplit({ evidenced: ev, worth_questioning: wq }), ...extra };
  const only = (xs, c) => xs.filter(r => r.currency === c);
  return {
    currency: null,
    by_currency: Object.fromEntries(codes.map(c => [c, commitSplit({ evidenced: only(ev, c), worth_questioning: only(wq, c) })])),
    caveat: `The commit deals are in several currencies (${codes.join(', ')}) and amounts are never converted: read each currency apart.`,
    ...extra,
  };
}

/** What changed between the last snapshot of this period and now. Null when there is none. */
export function sinceSnapshot(run, previous) {
  if (!previous) return null;
  const before = new Map((previous.deals ?? []).map((d) => [d.entityId, d]));
  const after = new Map((run.deals ?? []).map((d) => [d.entityId, d]));
  const added = [];
  const moved = [];
  for (const [id, d] of after) {
    const p = before.get(id);
    if (!p) { added.push({ entity_id: id, name: d.name ?? null, stage: d.stage ?? null, contribution: round(d.contribution) }); continue; }
    const delta = Number(d.contribution ?? 0) - Number(p.contribution ?? 0);
    const stageChanged = (p.stage ?? null) !== (d.stage ?? null);
    const share = Math.abs(delta) / Math.max(Math.abs(Number(p.contribution ?? 0)), 1);
    if (stageChanged || share >= MOVE_SHARE) {
      moved.push({ entity_id: id, name: d.name ?? p.name ?? null, from: round(p.contribution), to: round(d.contribution), delta: round(delta), stage_from: p.stage ?? null, stage_to: d.stage ?? null });
    }
  }
  const dropped = [...before.values()].filter((p) => !after.has(p.entityId))
    .map((p) => ({ entity_id: p.entityId, name: p.name ?? null, stage: p.stage ?? null, contribution: round(p.contribution) }));
  const byContribution = (a, b) => Math.abs(b.contribution ?? 0) - Math.abs(a.contribution ?? 0);
  added.sort(byContribution);
  dropped.sort(byContribution);
  moved.sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta));

  const caveats = [];
  if (previous.model_version && run.model_version && previous.model_version !== run.model_version) {
    caveats.push(`The forecast model changed since that snapshot (${previous.model_version} to ${run.model_version}), so part of the change is the model, not the pipeline.`);
  }
  // The snapshot keeps its top 200 deals only; a deal outside them reads as "added" here.
  if ((previous.deal_count ?? 0) > (previous.deals ?? []).length) {
    caveats.push('That snapshot kept only its largest deals, so a small deal may show as added when it was already there.');
  }
  return {
    snapshot_id: previous.id ?? null,
    taken_at: previous.taken_at,
    previous: { expected: round(previous.expected), p10: round(previous.p10), p50: round(previous.p50), p90: round(previous.p90), deal_count: previous.deal_count ?? null },
    change: {
      expected: round(Number(run.expected) - Number(previous.expected)),
      p50: previous.p50 == null || run.bands?.p50 == null ? null : round(Number(run.bands.p50) - Number(previous.p50)),
      deal_count: (run.dealCount ?? 0) - (previous.deal_count ?? 0),
    },
    added: added.slice(0, MOVED_CAP),
    dropped: dropped.slice(0, MOVED_CAP),
    moved: moved.slice(0, MOVED_CAP),
    ...(caveats.length ? { caveat: caveats.join(' ') } : {}),
  };
}

/**
 * The roll-up shaped for an agent, with the diff against `previous` (a forecast_snapshots row) or null.
 * `crmDeals`: account id → its open CRM deals with the rep's call on each (publicApi openCrmDealsByAccount).
 */
export function forecastReading(run, previous, { dealCap = DEFAULT_DEAL_CAP, crmDeals = null, commit = null, dealAmounts = null, changes = null, since = null } = {}) {
  const deals = [...(run.deals ?? [])].sort((a, b) => (b.contribution ?? 0) - (a.contribution ?? 0));
  // An id is a forecast row (an account, by its amount) or a CRM deal (by its own amount and currency).
  const placed = new Map(dealAmounts ?? []);
  for (const [account, list] of crmDeals ?? []) for (const c of list) placed.set(c.id, { amount: c.amount ?? null, currency: c.currency ?? null, parent: account });
  for (const d of deals) placed.set(d.entityId, { amount: d.amount ?? null, currency: null });
  const split = commitSplitFor(commit, (id) => placed.get(id), run.currency);
  return {
    period: run.period,
    currency: run.currency,
    expected: round(run.expected),
    band: { p10: round(run.bands?.p10), p50: round(run.bands?.p50), p90: round(run.bands?.p90), concentration: run.bands?.concentration ?? null },
    open_pipeline: round(run.openPipeline),
    deal_count: run.dealCount,
    missing_amount_count: run.missingAmountCount ?? 0,
    // How much the stage rates rest on priors rather than this workspace's own history. Say it.
    basis: run.basis,
    win_model: run.win_model ?? null,
    model_version: run.model_version,
    definition: 'expected = sum over open deals of amount x P(win) x P(closes inside the period); the band is the 10th to 90th percentile of a simulation. Calendar periods; a deal with no amount is listed in missing_amount_count, never counted as 0.',
    // What a row is (GET-1751): a CRM deal, or with no CRM an account placed on the ladder by its
    // calls and emails. Say which, so a reader never takes one for the other.
    rows_are: run.crm_deals === false
      ? 'accounts, not CRM deals: no CRM is connected, so each row is a company placed in a stage by its calls and emails, with no amount'
      : 'deals from the CRM, plus any account with activity and no CRM deal',
    ...(run.left_out && (run.left_out.people || run.left_out.sending_hosts) ? {
      left_out: { ...run.left_out, why: 'not a deal: a person with no company, or a host that only sends mail or invites' },
    } : {}),
    // Whether Root holds any CRM deal (GET-1777): false sends the route to the agent's CRM snapshot.
    crm_deals: run.crm_deals ?? null,
    deals_total: deals.length,
    deals: deals.slice(0, dealCap).map((d) => dealRow(d, crmDeals?.get(d.entityId) ?? null)),
    since_last_snapshot: sinceSnapshot(run, previous),
    // A snapshot is of one period: a date before this one started has none to compare the number with.
    ...(since && !previous ? { since_note: `No forecast snapshot of this period (from ${String(run.period?.start ?? '').slice(0, 10)}) at or before ${since}, so the number has nothing to compare with. changes_since still lists the deals that changed.` } : {}),
    ...(split ? { commit_split: split } : {}),
    ...(changes ? { changes_since: changes } : {}),
  };
}

/** The last snapshot of the same period, taken before now (or at or before `atOrBefore`, an ISO time). */
export async function lastSnapshotFor(supabase, workspaceId, periodStartIso, now = Date.now(), atOrBefore = null) {
  const { data, error } = await supabase.from('forecast_snapshots')
    .select('id, taken_at, period_start, period_end, model_version, basis, expected, p10, p50, p90, deal_count, deals')
    .eq('workspace_id', workspaceId)
    .eq('period_start', String(periodStartIso).slice(0, 10))
    .lt('taken_at', new Date(atOrBefore && Date.parse(atOrBefore) < now ? Date.parse(atOrBefore) + 1 : now).toISOString())
    .order('taken_at', { ascending: false })
    .limit(1);
  if (error) throw error;
  return data?.[0] ?? null;
}
