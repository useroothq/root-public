// Count mode (GET-1677): the audit on a CRM of any size, with nothing connected to Root.
//
// Sending every record through the model does not scale (10,000 deals is hundreds of calls and
// millions of tokens, and the model starts dropping rows). So Root hands the user's own agent the
// audit as CRM filter queries, one pair per check: the population (eligible) and the defect
// (affected). The agent runs them through its own connector. A CRM search returns a total, so each
// check comes back as two numbers and up to five sample ids, never the records. Root scores them
// against its own thresholds, which never leave Root: the plan carries queries only.
//
// What a filter and a total can answer is here. What needs history, joins across records or
// conversations (stuck in stage, ICP win rate, duplicates) is listed as not countable,
// with the reason, and the audit says not assessed for it.
//
// HubSpot: CRM search API bodies (POST /crm/v3/objects/{object}/search). filterGroups are ORed, the
// filters inside one group ANDed; `total` in the answer is the count; `limit: 5` gives the samples.
// Booleans are compared as the strings "true"/"false", and dates as epoch milliseconds, which is how
// the search API takes them. Salesforce: SOQL, run as SELECT COUNT() for the number and SELECT Id
// ... LIMIT 5 for the samples. The HubSpot plan was run against a live portal on 2026-12-04 (GET-1721):
// every search returned a total, and every countable check matched records mode on the same portal.
// Salesforce is not yet verified against a live org.

import { monthsBefore, metricSettings } from '@useroothq/core';

const DAY = 86_400_000;
export const SAMPLE_MAX = 5;
// When an open deal counts as gone quiet (PIPE-01): the workspace's quiet_after_days, the same number
// records mode, the reports and the skills use (metrics registry, GET-1826).
export const COUNT_CRMS = Object.freeze(['hubspot', 'salesforce']);

const hsOpen = [{ propertyName: 'hs_is_closed', operator: 'EQ', value: 'false' }];
const hsLost = (since) => [
  { propertyName: 'hs_is_closed', operator: 'EQ', value: 'true' },
  { propertyName: 'hs_is_closed_won', operator: 'EQ', value: 'false' },
  { propertyName: 'closedate', operator: 'GTE', value: String(since) },
];
const hsWon = (since) => [
  { propertyName: 'hs_is_closed_won', operator: 'EQ', value: 'true' },
  { propertyName: 'closedate', operator: 'GTE', value: String(since) },
];
const hs = (object, ...groups) => ({ object, body: { filterGroups: groups.map(filters => ({ filters })), properties: ['hs_object_id'], limit: SAMPLE_MAX } });

/**
 * The countable checks. Each: the object, and per CRM the eligible and affected queries. A function
 * of `now`, so date filters are concrete numbers the agent passes as they are.
 */
export function countableChecks(now = Date.now(), settings = null) {
  const quietDays = metricSettings(settings).quiet_after_days;
  const today = new Date(now).toISOString().slice(0, 10);
  // The last 12 calendar months, the window the rules and win/loss read (metrics registry).
  const yearAgo = monthsBefore(now, 12);
  const yearAgoDate = new Date(yearAgo).toISOString().slice(0, 10);
  const quietSince = now - quietDays * DAY;
  return {
    'PIPE-01': {
      hubspot: {
        // Every open deal; quiet when last contacted before the cut, or never contacted and created before it.
        eligible: hs('deals', hsOpen),
        affected: hs('deals',
          [...hsOpen, { propertyName: 'notes_last_contacted', operator: 'LT', value: String(quietSince) }],
          [...hsOpen, { propertyName: 'notes_last_contacted', operator: 'NOT_HAS_PROPERTY' }, { propertyName: 'createdate', operator: 'LT', value: String(quietSince) }]),
      },
      salesforce: {
        eligible: 'SELECT COUNT() FROM Opportunity WHERE IsClosed = false',
        affected: `SELECT COUNT() FROM Opportunity WHERE IsClosed = false AND ((LastActivityDate != null AND LastActivityDate < LAST_N_DAYS:${quietDays}) OR (LastActivityDate = null AND CreatedDate < LAST_N_DAYS:${quietDays}))`,
      },
    },
    'PIPE-02': {
      hubspot: { eligible: hs('deals', hsOpen), affected: hs('deals', [...hsOpen, { propertyName: 'closedate', operator: 'LT', value: String(now) }]) },
      salesforce: { eligible: 'SELECT COUNT() FROM Opportunity WHERE IsClosed = false', affected: 'SELECT COUNT() FROM Opportunity WHERE IsClosed = false AND CloseDate < TODAY' },
    },
    'PIPE-03': {
      hubspot: {
        eligible: hs('deals', hsOpen),
        affected: hs('deals', [...hsOpen, { propertyName: 'closedate', operator: 'NOT_HAS_PROPERTY' }], [...hsOpen, { propertyName: 'amount', operator: 'NOT_HAS_PROPERTY' }], [...hsOpen, { propertyName: 'amount', operator: 'EQ', value: '0' }]),
      },
      salesforce: { eligible: 'SELECT COUNT() FROM Opportunity WHERE IsClosed = false', affected: 'SELECT COUNT() FROM Opportunity WHERE IsClosed = false AND (Amount = null OR Amount = 0)' },
    },
    'PIPE-04': {
      hubspot: { eligible: hs('deals', hsLost(yearAgo)), affected: hs('deals', [...hsLost(yearAgo), { propertyName: 'closed_lost_reason', operator: 'NOT_HAS_PROPERTY' }]) },
      salesforce: {
        eligible: `SELECT COUNT() FROM Opportunity WHERE IsClosed = true AND IsWon = false AND CloseDate >= ${yearAgoDate}`,
        affected: `SELECT COUNT() FROM Opportunity WHERE IsClosed = true AND IsWon = false AND CloseDate >= ${yearAgoDate} AND <lost reason field> = null`,
        note: 'Salesforce has no standard lost-reason field. Use the field your org fills on a lost deal; if there is none, every lost deal counts as affected, and say so.',
      },
    },
    // HubSpot keeps the days from create to close on the deal (days_to_close, whole days), so a filter can
    // answer what records mode measures from two dates (GET-1721, checked on a live portal). Salesforce
    // cannot compare two fields in SOQL, so there it stays not countable.
    'PROC-04': {
      hubspot: {
        eligible: hs('deals', hsWon(yearAgo)),
        affected: hs('deals', [...hsWon(yearAgo), { propertyName: 'days_to_close', operator: 'LTE', value: '1' }]),
      },
    },
    'DQ-01': {
      hubspot: { eligible: hs('deals', hsOpen), affected: hs('deals', [...hsOpen, { propertyName: 'hubspot_owner_id', operator: 'NOT_HAS_PROPERTY' }]) },
      salesforce: {
        eligible: 'SELECT COUNT() FROM Opportunity WHERE IsClosed = false',
        affected: 'SELECT COUNT() FROM Opportunity WHERE IsClosed = false AND Owner.IsActive = false',
        note: 'Salesforce always sets an owner, so this counts deals owned by someone who no longer has an active user.',
      },
    },
    'DQ-04': {
      hubspot: { eligible: hs('companies'), affected: hs('companies', [{ propertyName: 'domain', operator: 'NOT_HAS_PROPERTY' }], [{ propertyName: 'name', operator: 'NOT_HAS_PROPERTY' }]) },
      salesforce: { eligible: 'SELECT COUNT() FROM Account', affected: 'SELECT COUNT() FROM Account WHERE Website = null' },
    },
    'DQ-05': {
      hubspot: { eligible: hs('companies'), affected: hs('companies', [{ propertyName: 'hubspot_owner_id', operator: 'NOT_HAS_PROPERTY' }]) },
      salesforce: { eligible: 'SELECT COUNT() FROM Account', affected: 'SELECT COUNT() FROM Account WHERE Owner.IsActive = false' },
    },
    'ACT-01': {
      hubspot: { eligible: hs('deals', hsOpen), affected: hs('deals', [...hsOpen, { propertyName: 'notes_last_contacted', operator: 'NOT_HAS_PROPERTY' }]) },
      salesforce: { eligible: 'SELECT COUNT() FROM Opportunity WHERE IsClosed = false', affected: 'SELECT COUNT() FROM Opportunity WHERE IsClosed = false AND LastActivityDate = null' },
    },
    _meta: { today },
  };
}

// Why the rest cannot be counted, so the scorecard says what would assess them.
const NEEDS = {
  history: 'needs each deal\'s stage history, which a count cannot carry. Send the records (records mode) or a CSV export with the stage history, or connect the CRM to Root.',
  joins: 'compares records with each other, which a filter and a total cannot do. Send the records (records mode) or a CSV export.',
  closeHistory: 'needs each deal\'s close-date history, which a count cannot carry. Send the records with close_date_history (records mode), or sync the CRM to Root, which keeps it.',
  conversations: 'needs what buyers said about timing on calls and in email, which no CRM count or snapshot carries. Root reads it once email and a note-taker are connected and the CRM is synced to Root.',
  scores: 'needs Root\'s ICP score on every company. A snapshot from your agent carries none, in count mode or records mode: Root scores a company from what it knows about it, not from a name and a domain. Fit against the ICP is measured once the CRM is synced to Root.',
};
export const NOT_COUNTABLE = Object.freeze({
  'PIPE-06': NEEDS.history, 'PIPE-08': NEEDS.closeHistory, 'PIPE-09': NEEDS.conversations, 'PIPE-07': NEEDS.joins, 'PROC-04': NEEDS.joins, // PROC-04: Salesforce only, HubSpot counts it
  'PIPE-05': NEEDS.joins, 'DQ-02': NEEDS.joins, 'DQ-03': NEEDS.joins,
  'ICP-02': NEEDS.scores, 'ICP-03': NEEDS.scores, 'ICP-04': NEEDS.scores, 'ICP-05': NEEDS.scores, 'ICP-06': NEEDS.scores, 'ICP-07': NEEDS.scores,
});
// Read from Root itself, not the CRM: the Brain says whether an ICP is written down.
export const FROM_ROOT = Object.freeze(new Set(['ICP-01']));

/**
 * The plan the agent runs: per countable check, the two queries for its CRM. Titles and queries
 * only: no thresholds, no colours. Pure.
 */
export function countPlan(rules, { crm = 'hubspot', now = Date.now(), settings = null } = {}) {
  const all = countableChecks(now, settings);
  const checks = [];
  const notCountable = [];
  for (const r of rules) {
    const q = all[r.id]?.[crm];
    if (q) checks.push({ rule_id: r.id, title: r.title, eligible: q.eligible, affected: q.affected, ...(q.note ? { note: q.note } : {}) });
    else if (!FROM_ROOT.has(r.id)) notCountable.push({ rule_id: r.id, title: r.title, reason: NOT_COUNTABLE[r.id] ?? NEEDS.joins });
  }
  return {
    mode: 'counts', crm, as_of: new Date(now).toISOString(),
    how: crm === 'hubspot'
      ? 'For each check run both searches through your HubSpot connector (POST /crm/v3/objects/{object}/search with the body as given). Send `total` as the count, and the ids of the affected search\'s results (at most 5) as sample_ids. Never send the records.'
      : 'For each check run both SOQL counts through your Salesforce connector. For the samples, run the affected query as SELECT Id ... LIMIT 5. Send the two numbers and the ids, never the records.',
    send: 'metrics { kind: "audit", counts: { crm, as_of, checks: { "<rule_id>": { eligible, affected, sample_ids } } } }',
    checks,
    not_countable: notCountable,
  };
}

/**
 * The counts the agent sent, checked and cleaned. -> { ok: true, snapshot } | { ok: false, status, body }.
 * Every check must be a countable one with whole numbers, affected never above eligible.
 */
export function validateCounts(input, { now = Date.now() } = {}) {
  const errors = [];
  if (!input || typeof input !== 'object') return { ok: false, status: 400, body: { error: 'counts_required' } };
  const crm = String(input.crm ?? '').toLowerCase();
  if (!COUNT_CRMS.includes(crm)) errors.push({ field: 'crm', error: `one of ${COUNT_CRMS.join(', ')}` });
  const countable = countableChecks(now);
  const checks = {};
  const entries = Object.entries(input.checks ?? {});
  if (!entries.length) errors.push({ field: 'checks', error: 'at least one check' });
  for (const [id, c] of entries) {
    if (id === '_meta' || !Object.hasOwn(countable, id)) { errors.push({ field: `checks.${id}`, error: 'not a countable check' }); continue; }
    const e = Number(c?.eligible), a = Number(c?.affected);
    if (!Number.isInteger(e) || e < 0 || !Number.isInteger(a) || a < 0) { errors.push({ field: `checks.${id}`, error: 'eligible and affected must be whole numbers' }); continue; }
    if (a > e) { errors.push({ field: `checks.${id}`, error: 'affected is more than eligible' }); continue; }
    const ids = Array.isArray(c.sample_ids) ? c.sample_ids.slice(0, SAMPLE_MAX).map(x => String(x).slice(0, 128)) : [];
    checks[id] = { eligible: e, affected: a, sample_ids: ids };
  }
  if (errors.length) return { ok: false, status: 400, body: { error: 'invalid_counts', errors: errors.slice(0, 25) } };
  const asOf = Date.parse(input.as_of ?? '');
  return {
    ok: true,
    snapshot: {
      mode: 'counts', source: 'agent_count', crm,
      as_of: Number.isFinite(asOf) && asOf <= now ? new Date(asOf).toISOString() : new Date(now).toISOString(),
      checks,
      caveats: ['Counted through your own CRM connector: the checks that need history or joins are not assessed.'],
    },
  };
}
