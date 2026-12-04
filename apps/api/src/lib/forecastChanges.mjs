// What changed in the forecast since a date the user picks (GET-1750).
//
// A forecast call asks "what moved since last Thursday" or "since last month's review", not only
// since the Monday snapshot. The categories are the ones a RevOps lead reads out: new, pushed,
// pulled in, amount changed, won, lost.
//
// Where "then" comes from:
//   - A CRM synced to Root: the deal's own dated history (the sync writes stage, amount and close
//     date changes as dated observations), folded to how each deal stood at the end of the date.
//     The weekly forecast snapshot cannot answer this: it keeps accounts, not deals, and no close dates.
//   - No sync: the CRM snapshot the user's agent sent at or before the date (gtm_audit_snapshots).
//
// Only deals closing inside the period, then or now, are listed: a deal pushed out of the quarter
// counts, a deal moving around next year does not. Each category carries its count and summed
// amount, counted here, so the agent never adds them up.

import { crmDealState, METRICS } from '@useroothq/core';

const DEFAULT_CAP = 15;
// no_decision: closed with no decision (a disqualified deal in the agent's snapshot), never a loss,
// as win/loss counts it.
const CATEGORIES = ['new', 'pushed', 'pulled_in', 'amount_changed', 'won', 'lost', 'no_decision'];
// The deal facts the sync writes (dealStateFacts, dealHistoryFacts) that say how a deal stood.
const HISTORY_PROPS = ['name', 'value', 'currency', 'close_date', 'stage', 'status', 'opened_date'];

const unwrap = (v) => (v && typeof v === 'object' && !Array.isArray(v) && 'value' in v ? v.value : v);
const day = (v) => (v ? String(v).slice(0, 10) : null);
const num = (v) => { const n = Number(v); return v == null || v === '' || !Number.isFinite(n) ? null : n; };

/** The end of a date's day (UTC) as ISO, for "at or before the date". Null for a bad date. */
export function endOfDay(date) {
  const t = Date.parse(String(date ?? '').slice(0, 10) + 'T23:59:59.999Z');
  return Number.isFinite(t) ? new Date(t).toISOString() : null;
}

/**
 * Each deal as it stood at `atIso`, folded from its dated observations: id → { id, name, amount,
 * close_date, state, currency }. A deal with nothing observed by then did not exist yet. Pure.
 */
export function dealStatesAt(observations, atIso) {
  const at = Date.parse(atIso);
  const latest = new Map(); // id → property → { t, value, raw }
  for (const o of observations ?? []) {
    const t = Date.parse(o.observed_at);
    if (!Number.isFinite(t) || t > at) continue;
    const props = latest.get(o.entity_id) ?? latest.set(o.entity_id, new Map()).get(o.entity_id);
    const cur = props.get(o.property);
    if (!cur || t >= cur.t) props.set(o.property, { t, value: unwrap(o.value), raw: o.raw ?? null });
  }
  const out = new Map();
  for (const [id, props] of latest) {
    const v = (k) => props.get(k)?.value ?? null;
    // The newer of the provider's outcome and the stage hop's own won/lost verdict (raw.status): a
    // status written at an old version must not outrank a later stage change.
    const st = props.get('status'), sg = props.get('stage');
    const status = st && (!sg?.raw?.status || st.t >= sg.t) ? st.value : (sg?.raw?.status ?? null);
    out.set(id, {
      id, name: v('name'), amount: num(v('value')), close_date: day(v('close_date')),
      state: crmDealState({ status, stage: v('stage') }), currency: v('currency'),
      ...(v('opened_date') ? { opened_date: day(v('opened_date')) } : {}),
    });
  }
  return out;
}

/** A deal from the agent's CRM snapshot (validateAgentSnapshot) in the same shape. */
function snapshotDealState(d) {
  const state = d.stage === 'closed_won' ? 'won' : d.stage === 'closed_lost' ? 'lost' : d.stage === 'disqualified' ? 'no_decision' : 'open';
  return { id: d.id, name: d.name ?? null, amount: num(d.amount), close_date: day(d.close_date), state, currency: d.currency ?? null,
    ...(d.opened_at ? { opened_date: day(d.opened_at) } : {}) };
}

/** The agent's snapshot as id → deal state, archived deals left out. */
export function snapshotDealStates(snapshot) {
  return new Map((snapshot?.deals ?? []).filter(d => !d.archived).map(d => [d.id, snapshotDealState(d)]));
}

/**
 * Sort the deals into new, pushed, pulled in, amount changed, won and lost between `before` and
 * `after` (id → deal state). A deal can be in more than one (pushed and amount changed). `since`:
 * the date, so a deal missing from `before` but opened earlier is not called new. Pure.
 */
export function classifyDealChanges(before, after, { period, since = null, cap = DEFAULT_CAP } = {}) {
  const start = day(period?.start), end = day(period?.end);
  const inPeriod = (d) => !!d && (!start || d >= start) && (!end || d <= end);
  const out = Object.fromEntries(CATEGORIES.map(k => [k, []]));
  let unknownHistory = 0;
  for (const [id, a] of after) {
    const b = before.get(id) ?? null;
    if (!inPeriod(a.close_date) && !inPeriod(b?.close_date)) continue;
    const row = { id, name: a.name ?? b?.name ?? null, amount: a.amount, close_date: a.close_date };
    if (!b) {
      // Opened before the date but with no history then: Root cannot say what it was, so not "new".
      if (since && a.opened_date && a.opened_date <= day(since)) { unknownHistory++; continue; }
      out[a.state === 'open' ? 'new' : a.state].push(row);
      continue;
    }
    if (b.state === 'open' && a.state !== 'open') { out[a.state].push(row); continue; }
    if (b.state !== 'open' || a.state !== 'open') continue;
    if (b.close_date && a.close_date && b.close_date !== a.close_date) {
      out[a.close_date > b.close_date ? 'pushed' : 'pulled_in'].push({ ...row, close_date_from: b.close_date, close_date_to: a.close_date });
    }
    if (b.amount != null && a.amount != null && b.amount !== a.amount) {
      out.amount_changed.push({ ...row, amount_from: b.amount, amount_to: a.amount, delta: a.amount - b.amount });
    }
  }
  const sized = (rows) => [...rows].sort((x, y) => Math.abs(y.delta ?? y.amount ?? 0) - Math.abs(x.delta ?? x.amount ?? 0));
  const result = Object.fromEntries(CATEGORIES.map(k => {
    const rows = sized(out[k]);
    const amounts = rows.map(r => r.amount).filter(v => v != null);
    return [k, { count: rows.length, amount: amounts.length ? amounts.reduce((s, v) => s + v, 0) : null, deals: rows.slice(0, cap) }];
  }));
  return { ...result, ...(unknownHistory ? { no_history_then: unknownHistory } : {}), definition: METRICS.forecast_changes.definition() };
}

/** Rows of a paged PostgREST read, 1,000 at a time. */
async function readAll(page) {
  const out = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await page(from, from + 999);
    if (error) throw new Error(error.message ?? String(error));
    out.push(...(data ?? []));
    if (!data || data.length < 1000) return out;
  }
}

/**
 * The changes since `since` from a synced CRM's dated deal history. Reads only the deals with a
 * fact observed after the date, then their whole history of the facts that matter.
 */
export async function crmDealChangesSince(supabase, workspaceId, { since, period, now = Date.now() }) {
  const sinceEnd = endOfDay(since);
  // The entities with a deal fact observed after the date, read from the facts themselves (the
  // workspace + property index), never by walking every deal. Stage, amount, close date and outcome
  // only: name and currency move with them.
  const touched = await readAll((from, to) => supabase.from('observations').select('entity_id')
    .eq('workspace_id', workspaceId).eq('kind', 'state').in('property', ['value', 'close_date', 'stage', 'status'])
    .gt('observed_at', sinceEnd).order('id').range(from, to));
  const candidates = [...new Set(touched.map(r => r.entity_id))];
  const changedIds = [];
  for (let i = 0; i < candidates.length; i += 100) {
    const { data, error } = await supabase.from('entities').select('id')
      .eq('workspace_id', workspaceId).eq('type', 'deal').in('id', candidates.slice(i, i + 100));
    if (error) throw new Error(error.message ?? String(error));
    changedIds.push(...(data ?? []).map(r => r.id));
  }
  const history = [];
  for (let i = 0; i < changedIds.length; i += 100) {
    // Ordered by id too: every fact of one sync version shares its time, and paging over ties skips rows.
    history.push(...await readAll((from, to) => supabase.from('observations').select('entity_id, property, value, raw, observed_at')
      .eq('workspace_id', workspaceId).eq('kind', 'state').in('entity_id', changedIds.slice(i, i + 100))
      .in('property', HISTORY_PROPS).order('observed_at').order('id').range(from, to)));
  }
  const before = dealStatesAt(history, sinceEnd);
  const after = dealStatesAt(history, new Date(now).toISOString());
  return {
    since: day(since),
    compared_with: { source: 'crm_history', note: "Each deal as the CRM's dated history had it at the end of that day." },
    ...classifyDealChanges(before, after, { period, since }),
  };
}

/** The changes since `since` between the agent's snapshot at or before the date and the newest one. */
export function snapshotDealChangesSince(previous, current, { since, period }) {
  if (!previous) {
    return {
      since: day(since), compared_with: null,
      note: 'No snapshot from your agent at or before that date, so there is nothing to compare with. Name a later date, or send a snapshot before the next forecast call.',
    };
  }
  return {
    since: day(since),
    compared_with: { source: 'agent_connector', snapshot_id: previous.kept_snapshot_id ?? null, taken_at: previous.kept_at ?? null, as_of: previous.as_of ?? null },
    // No opened-before rule here: a full CRM read without the deal means it was not there to read.
    ...classifyDealChanges(snapshotDealStates(previous), snapshotDealStates(current), { period }),
  };
}
