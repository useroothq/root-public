// The audit on a snapshot the user's own agent read through its CRM connector (GET-1677).
//
// Root does not sync the customer's CRM for now. The agent reads the CRM itself (HubSpot first, through
// its Claude or ChatGPT connector, or a CSV export) and sends the records here. This is "records mode",
// step 1 of the ladder: fine for small and medium CRMs. Count mode (filter queries and totals, the
// long-term default for big CRMs) lives in countPlan.mjs; AUDIT_INPUT_MODES lists both.
//
// What the agent may send is exactly the shape the rules read (rules.mjs header), plus is_closed and
// is_won so a CRM's own stage ids map onto Root's closed_won / closed_lost:
//
//   snapshot = { as_of?, deals: [deal], stage_history?: [row], close_date_history?: [change], accounts?: [account] }
//   deal     = { id, name, amount, currency, pipeline_id, stage, stage_label, stage_probability, is_closed,
//                is_won, close_date, opened_at, owner_id, account_id, lost_reason, archived, last_touch_at }
//
// stage_probability is the CRM's own win probability for the deal's stage (HubSpot: the pipeline
// stage's probability), 0..1 or a percentage. The forecast weighs open deals by it (GET-1777).
//   row      = { deal_id, stage, stage_label, changed_at }
//   change   = { deal_id, close_date, changed_at }   (the closedate property history, PIPE-08, GET-1747)
//   account  = { id, name, domain, owner_id, archived }
//
// Records and dates only, never content. Any field not in these lists is dropped before anything is
// read or kept (the answer names what was dropped), and text fields are capped, so an email body, a
// note or a transcript has nowhere to go. Root KEEPS the validated snapshot (gtm_audit_snapshots), so
// a later CRM sync builds on it instead of starting over; each reading links to the snapshot it read.

import { getTierThresholds } from '@useroothq/core';
import { readIcpWritten } from './snapshot.mjs';
import { latestRecordsSnapshot } from '../agentCrm.mjs';

export const SOURCE = 'agent_connector';

/** How an agent can hand the audit its CRM. Only records mode exists; count mode is next (GET-1677). */
export const AUDIT_INPUT_MODES = Object.freeze(['records', 'counts']);

export const LIMITS = Object.freeze({ deals: 5000, stage_history: 20000, close_date_history: 20000, accounts: 10000 });

const ID_MAX = 128;
const NAME_MAX = 300;
const SHORT_MAX = 128;
const LOST_REASON_MAX = 200;
const NEXT_STEP_MAX = 300;
const MAX_ERRORS = 25;

const DEAL_FIELDS = ['id', 'name', 'amount', 'currency', 'pipeline_id', 'stage', 'stage_label', 'stage_probability', 'is_closed', 'is_won',
  'close_date', 'opened_at', 'owner_id', 'account_id', 'lost_reason', 'archived', 'last_touch_at',
  // The rep's forecast category and next step as the CRM holds them, and when the CRM last changed the
  // next step (HubSpot hs_manual_forecast_category, hs_next_step, hs_next_step_updated_at). GET-1749.
  'forecast_category', 'next_step', 'next_step_at'];
const HISTORY_FIELDS = ['deal_id', 'stage', 'stage_label', 'changed_at'];
const CLOSE_FIELDS = ['deal_id', 'close_date', 'changed_at'];
const ACCOUNT_FIELDS = ['id', 'name', 'domain', 'owner_id', 'archived'];
const TOP_FIELDS = ['as_of', 'deals', 'stage_history', 'close_date_history', 'accounts'];

// Root's terminal stages (rules.mjs TERMINAL). A CRM's own closed stage ids map here through
// is_closed / is_won, or by HubSpot's default ids when those flags are missing.
const CANONICAL_TERMINAL = new Set(['closed_won', 'closed_lost', 'disqualified', 'churned']);
const WON_ID = /^closed[\s_-]?won$/i;
const LOST_ID = /^closed[\s_-]?lost$/i;

/** HubSpot sends booleans as strings ("false" is truthy). Null when absent or unreadable. */
function bool(v) {
  if (v === true || v === false) return v;
  if (v == null || v === '') return null;
  const s = String(v).trim().toLowerCase();
  if (s === 'true') return true;
  if (s === 'false') return false;
  return undefined; // invalid
}

/** The canonical stage the rules read, from what the CRM said. */
export function canonicalStage(stage, { isClosed = null, isWon = null } = {}) {
  if (isClosed === true) return isWon === true ? 'closed_won' : 'closed_lost';
  if (isWon === true) return 'closed_won';
  const s = stage == null ? null : String(stage);
  if (isClosed === false) return s && CANONICAL_TERMINAL.has(s) ? 'open' : s;
  if (s && CANONICAL_TERMINAL.has(s)) return s;
  if (s && WON_ID.test(s)) return 'closed_won';
  if (s && LOST_ID.test(s)) return 'closed_lost';
  return s;
}

function stripped(obj, allowed, into) {
  for (const k of Object.keys(obj)) if (!allowed.includes(k)) into.add(k);
}

/**
 * Validate and clean what the agent sent. Pure.
 * @returns {{ ok: true, snapshot, stripped_fields } | { ok: false, status, body }}
 */
export function validateAgentSnapshot(input, { now = Date.now() } = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return { ok: false, status: 400, body: { error: 'snapshot_required', detail: 'Send { snapshot: { deals: [...], stage_history?: [...], accounts?: [...] } }.' } };
  }
  const deals = input.deals, history = input.stage_history ?? [], accounts = input.accounts ?? [];
  const closeHistory = input.close_date_history ?? [];
  if (!Array.isArray(deals) || !deals.length) return { ok: false, status: 400, body: { error: 'deals_required', detail: 'snapshot.deals must be a non-empty array.' } };
  if (!Array.isArray(history)) return { ok: false, status: 400, body: { error: 'invalid_snapshot', errors: [{ path: 'stage_history', error: 'must be an array' }] } };
  if (!Array.isArray(closeHistory)) return { ok: false, status: 400, body: { error: 'invalid_snapshot', errors: [{ path: 'close_date_history', error: 'must be an array' }] } };
  if (!Array.isArray(accounts)) return { ok: false, status: 400, body: { error: 'invalid_snapshot', errors: [{ path: 'accounts', error: 'must be an array' }] } };

  const over = [['deals', deals], ['stage_history', history], ['close_date_history', closeHistory], ['accounts', accounts]].filter(([k, xs]) => xs.length > LIMITS[k]);
  if (over.length) {
    return { ok: false, status: 413, body: {
      error: 'snapshot_too_large', limits: { ...LIMITS },
      sent: Object.fromEntries([['deals', deals.length], ['stage_history', history.length], ['close_date_history', closeHistory.length], ['accounts', accounts.length]]),
      detail: `Records mode reads at most ${LIMITS.deals} deals, ${LIMITS.stage_history} stage history rows, ${LIMITS.close_date_history} close date changes and ${LIMITS.accounts} companies. `
        + 'This CRM is bigger than that: use count mode (filter queries with totals) or a CSV export instead of sending every record.',
    } };
  }

  const errors = [];
  const err = (path, error) => { if (errors.length < MAX_ERRORS) errors.push({ path, error }); };
  const drop = { snapshot: new Set(), deals: new Set(), stage_history: new Set(), close_date_history: new Set(), accounts: new Set() };
  stripped(input, TOP_FIELDS, drop.snapshot);

  const id = (v, path, { required = true } = {}) => {
    if (v == null || v === '') { if (required) err(path, 'required'); return null; }
    if (typeof v !== 'string' && typeof v !== 'number') { err(path, 'must be a string or number'); return null; }
    const s = String(v).trim();
    if (s.length > ID_MAX) { err(path, `longer than ${ID_MAX} characters`); return null; }
    return s || null;
  };
  const text = (v, path, max) => {
    if (v == null || v === '') return null;
    if (typeof v !== 'string' && typeof v !== 'number') { err(path, 'must be a string'); return null; }
    return String(v).replace(/\s+/g, ' ').trim().slice(0, max) || null;
  };
  const date = (v, path) => {
    if (v == null || v === '') return null;
    // HubSpot sends epoch milliseconds as strings on some properties.
    const ms = typeof v === 'number' || /^\d{10,13}$/.test(String(v)) ? Number(v) * (String(v).length === 10 ? 1000 : 1) : Date.parse(String(v));
    if (!Number.isFinite(ms)) { err(path, 'not a date (ISO 8601 or epoch ms)'); return null; }
    return new Date(ms).toISOString();
  };
  const num = (v, path) => {
    if (v == null || v === '') return null;
    const n = Number(v);
    if (!Number.isFinite(n)) { err(path, 'not a number'); return null; }
    return n;
  };
  // A probability: 0..1, or a percentage (HubSpot shows 20 for 20%).
  const probability = (v, path) => {
    const n = num(v, path);
    if (n == null) return null;
    if (n < 0 || n > 100) { err(path, 'a probability is 0..1 or a percentage 0..100'); return null; }
    return n > 1 ? Math.round(n * 10) / 1000 : n;
  };
  const flag = (v, path) => {
    const b = bool(v);
    if (b === undefined) { err(path, 'must be true or false'); return null; }
    return b;
  };
  const obj = (r, path) => {
    if (!r || typeof r !== 'object' || Array.isArray(r)) { err(path, 'must be an object'); return false; }
    return true;
  };

  const seenDeals = new Set();
  const cleanDeals = [];
  deals.forEach((r, i) => {
    const p = `deals[${i}]`;
    if (!obj(r, p)) return;
    stripped(r, DEAL_FIELDS, drop.deals);
    const did = id(r.id, `${p}.id`);
    if (did && seenDeals.has(did)) err(`${p}.id`, `duplicate deal id ${did}`);
    if (did) seenDeals.add(did);
    const rawStage = text(r.stage, `${p}.stage`, SHORT_MAX);
    const isClosed = flag(r.is_closed, `${p}.is_closed`);
    const isWon = flag(r.is_won, `${p}.is_won`);
    cleanDeals.push({
      id: did, crm_id: did, name: text(r.name, `${p}.name`, NAME_MAX),
      amount: num(r.amount, `${p}.amount`), currency: text(r.currency, `${p}.currency`, 8),
      pipeline_id: id(r.pipeline_id, `${p}.pipeline_id`, { required: false }),
      stage: canonicalStage(rawStage, { isClosed, isWon }),
      stage_label: text(r.stage_label, `${p}.stage_label`, SHORT_MAX) ?? rawStage,
      stage_id: rawStage,
      stage_probability: probability(r.stage_probability, `${p}.stage_probability`),
      close_date: date(r.close_date, `${p}.close_date`), opened_at: date(r.opened_at, `${p}.opened_at`),
      owner_id: id(r.owner_id, `${p}.owner_id`, { required: false }),
      account_id: id(r.account_id, `${p}.account_id`, { required: false }),
      lost_reason: text(r.lost_reason, `${p}.lost_reason`, LOST_REASON_MAX),
      archived: flag(r.archived, `${p}.archived`) === true,
      last_touch_at: date(r.last_touch_at, `${p}.last_touch_at`),
      forecast_category: text(r.forecast_category, `${p}.forecast_category`, SHORT_MAX),
      next_step: text(r.next_step, `${p}.next_step`, NEXT_STEP_MAX),
      next_step_at: date(r.next_step_at, `${p}.next_step_at`),
    });
  });

  // A stage id the deals told us is closed stays closed in the history too.
  const stageCanon = new Map();
  for (const d of cleanDeals) if (d.stage_id && CANONICAL_TERMINAL.has(d.stage)) stageCanon.set(d.stage_id, d.stage);
  const cleanHistory = [];
  history.forEach((r, i) => {
    const p = `stage_history[${i}]`;
    if (!obj(r, p)) return;
    stripped(r, HISTORY_FIELDS, drop.stage_history);
    const dealId = id(r.deal_id, `${p}.deal_id`);
    const rawStage = text(r.stage, `${p}.stage`, SHORT_MAX);
    const changedAt = date(r.changed_at, `${p}.changed_at`);
    if (r.changed_at == null || r.changed_at === '') err(`${p}.changed_at`, 'required');
    cleanHistory.push({
      deal_id: dealId, stage: stageCanon.get(rawStage) ?? canonicalStage(rawStage),
      stage_label: text(r.stage_label, `${p}.stage_label`, SHORT_MAX) ?? rawStage, changed_at: changedAt,
    });
  });

  const cleanClose = [];
  closeHistory.forEach((r, i) => {
    const p = `close_date_history[${i}]`;
    if (!obj(r, p)) return;
    stripped(r, CLOSE_FIELDS, drop.close_date_history);
    if (r.changed_at == null || r.changed_at === '') err(`${p}.changed_at`, 'required');
    cleanClose.push({ deal_id: id(r.deal_id, `${p}.deal_id`), close_date: date(r.close_date, `${p}.close_date`), changed_at: date(r.changed_at, `${p}.changed_at`) });
  });

  const seenAccounts = new Set();
  const cleanAccounts = [];
  accounts.forEach((r, i) => {
    const p = `accounts[${i}]`;
    if (!obj(r, p)) return;
    stripped(r, ACCOUNT_FIELDS, drop.accounts);
    const aid = id(r.id, `${p}.id`);
    if (aid && seenAccounts.has(aid)) err(`${p}.id`, `duplicate company id ${aid}`);
    if (aid) seenAccounts.add(aid);
    cleanAccounts.push({
      id: aid, name: text(r.name, `${p}.name`, NAME_MAX), domain: text(r.domain, `${p}.domain`, 253),
      owner_id: id(r.owner_id, `${p}.owner_id`, { required: false }), archived: flag(r.archived, `${p}.archived`) === true,
      icp_score: null,
    });
  });

  if (errors.length) {
    return { ok: false, status: 400, body: { error: 'invalid_snapshot', errors, truncated: errors.length >= MAX_ERRORS, allowed_fields: allowedFields() } };
  }

  // as_of: when the agent read the CRM. Never in the future, and never so old it is not this audit.
  const asOfMs = input.as_of ? Date.parse(String(input.as_of)) : NaN;
  const asOf = Number.isFinite(asOfMs) && asOfMs <= now && now - asOfMs < 7 * 86_400_000 ? asOfMs : now;

  const strippedFields = Object.fromEntries(Object.entries(drop).filter(([, s]) => s.size).map(([k, s]) => [k, [...s].sort()]));
  const caveats = [
    'Read by your own agent through its CRM connector, not synced by Root: the counts are as complete as what the agent sent.',
    'Companies sent by your agent carry no ICP score (Root scores a company from what it knows about it, not a name and a domain), so the checks that need one say not assessed until the CRM is synced to Root.',
  ];
  if (!cleanHistory.length) caveats.push('No stage history was sent, so time in stage is not assessed.');
  if (!cleanClose.length) caveats.push('No close-date history was sent, so close dates moved twice is not assessed.');
  caveats.push('Buyer timing against the close date needs calls and email, which a CRM snapshot does not carry, so it is not assessed.');
  if (!cleanDeals.some(d => d.last_touch_at)) caveats.push('No last activity dates were sent, so quiet deals are not assessed.');
  if (Object.keys(strippedFields).length) caveats.push('Fields outside the audit\'s list were dropped before reading: records and dates only, never content.');

  return {
    ok: true,
    stripped_fields: strippedFields,
    snapshot: {
      as_of: new Date(asOf).toISOString(), source: SOURCE,
      deals: cleanDeals, stage_history: cleanHistory, close_date_history: cleanClose, accounts: cleanAccounts,
      icp: { written: null, scored: false }, caveats,
    },
  };
}

/** The fields records mode accepts, for an error and for the tool description. */
export function allowedFields() {
  return { snapshot: TOP_FIELDS, deals: DEAL_FIELDS, stage_history: HISTORY_FIELDS, close_date_history: CLOSE_FIELDS, accounts: ACCOUNT_FIELDS };
}

export function snapshotCounts(snapshot) {
  return {
    deals: snapshot.deals?.length ?? 0,
    stage_history_rows: snapshot.stage_history?.length ?? 0,
    companies: snapshot.accounts?.length ?? 0,
  };
}

// ── keeping it ──────────────────────────────────────────────────────────────

/** Keep a validated snapshot. Returns its id. */
export async function keepSnapshot(supabase, workspaceId, snapshot, { now = Date.now(), rubricVersion = null } = {}) {
  const { data, error } = await supabase.from('gtm_audit_snapshots').insert({
    workspace_id: workspaceId, taken_at: new Date(now).toISOString(), source: snapshot.source ?? SOURCE,
    rubric_version: rubricVersion, counts: snapshotCounts(snapshot), snapshot,
  }).select('id').single();
  if (error) throw error;
  return data?.id ?? null;
}

/**
 * The snapshot a re-run reads (the interview's answers, the roadmap): the newest records snapshot when one
 * exists, since records carry more than counts (PIPE-01's own threshold, PIPE-05, stage history); else the
 * newest count snapshot (GET-1778). Null when the agent sent none. Never throws.
 */
export async function latestKeptSnapshot(supabase, workspaceId) {
  const records = await latestRecordsSnapshot(supabase, workspaceId);
  if (records) return records;
  try {
    const { data, error } = await supabase.from('gtm_audit_snapshots').select('id, taken_at, snapshot')
      .eq('workspace_id', workspaceId).order('taken_at', { ascending: false }).limit(1);
    if (error || !data?.[0]?.snapshot) return null;
    return { ...data[0].snapshot, kept_snapshot_id: data[0].id };
  } catch {
    return null;
  }
}

/** What Root itself knows that the agent does not send: whether an ICP is written, and the tier cut-offs. */
export async function workspaceIcp(supabase, workspaceId) {
  const [written, thresholds] = await Promise.all([
    readIcpWritten(supabase, workspaceId).catch(() => null),
    getTierThresholds(supabase, workspaceId).catch(() => null),
  ]);
  return { written, ...(thresholds ? { thresholds } : {}) };
}
