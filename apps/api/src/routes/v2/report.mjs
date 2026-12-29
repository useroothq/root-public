import { Router } from 'express';
import { getSupabaseClient, getInternalEntityIds, getPersonalEntityIds, derivedViewerForContext, readContextFromReq, gtmBrain } from '@useroothq/core';
import { buildRevenueReportPayload } from '../../lib/revenueReport.mjs';
import { buildCrmCoverage } from '../../lib/crmCoverage.mjs';
import { buildWinLossPayload } from '../../lib/winLoss.mjs';
import { buildComplaints } from '../../lib/complaints.mjs';
import { buildMetric, MEASURES } from '../../lib/metrics.mjs';
import { buildCustomerSuccessData } from '../../lib/csReport.mjs';
import { runForecast, resolvePeriod } from '@useroothq/core/features';
import { forecastReading, lastSnapshotFor } from '../../lib/forecastReading.mjs';
import { crmDealChangesSince, endOfDay } from '../../lib/forecastChanges.mjs';
import { runGtmAudit, isAuditArea, AUDIT_AREAS, answerGtmAudit, runAgentAudit, runGtmRoadmap, auditCountPlan } from '../../lib/gtmAudit/index.mjs';
import { loadWhoamiSetup } from '../../lib/whoamiSetup.mjs';
import { loadSyncedDeals, loadDecidedCloseHistory } from '../../lib/syncedForecast.mjs';
import { latestRecordsSnapshot, recordsSnapshotAtOrBefore, winLossFromSnapshot, forecastFromSnapshot, coverageFromSnapshot } from '../../lib/agentCrm.mjs';
import { loadMetricSettings, loadTargets, loadCapacity, targetFor, resolveTargetPeriod, salesCapacity } from '@useroothq/core';
import { sqlScopeFor } from './sql.mjs';
import { requestBook } from '../../lib/visibility.mjs';
import { openCrmDealsByAccount, dealAmountsFor } from '../../lib/publicApi.mjs';

export const reportV2Router = Router();

// GET /v2/report/:kind — the reports whose arithmetic is done once, in code (GET-1665).
//
// These were tools of the in-app agent only (revenue_report_data, crm_coverage_data, win_loss_data,
// customer_success_data, metrics). The in-app agent left the app (GET-1397), so an agent in Claude or
// ChatGPT could reach none of them and the plugin's revenue-report skill called a tool MCP did not
// have. Now they are one read each, behind the MCP `reports` tool and Code Mode's `api.report()`.
//
// The rule they all keep: the model narrates, it never counts. Every payload already carries its
// `supports` (which sections the data can carry), its n beside every cohort, and `provenance` with the
// caveats to state. This envelope adds what a reading needs to be checked later: what it is, when it
// was computed, and the window it covers.
//
// /v2/report is a whole-workspace path (routeAccess.mjs): on a closed workspace only an admin reads
// it, because a revenue report names accounts across every book. Reports that quote conversations
// (crm_coverage, win_loss, complaints) read as the caller, so message privacy holds as it does in /v2/conversations.

export const REPORT_KINDS = Object.freeze(['revenue', 'crm_coverage', 'win_loss', 'complaints', 'customer_success', 'metric', 'forecast', 'audit', 'roadmap', 'coverage', 'capacity']);

/** Whether a CRM syncs into Root here (GET-1777): then its deals are the truth, never an agent snapshot. */
async function crmSynced(supabase, workspaceId) {
  const { count, error } = await supabase.from('crm_sync_configs').select('workspace_id', { count: 'exact', head: true }).eq('workspace_id', workspaceId);
  return error ? true : (count ?? 0) > 0;
}

// The forecast roll-up (GET-1664): the same runForecast the Monday snapshot cron runs, so the number a
// caller reads is the number that gets graded, plus what moved since the last snapshot of the period.
async function buildForecastReading(supabase, workspaceId, { period, now, since = null, commit = null }) {
  const run = await runForecast(supabase, workspaceId, { period, now });
  // `since` (GET-1750): the snapshot of this period at or before that date, else the last one.
  const previous = await lastSnapshotFor(supabase, workspaceId, run.period.start, now, since ? endOfDay(since) : null).catch(() => null);
  // A row is an account: its open CRM deals carry the rep's forecast category and next step (GET-1749).
  // Best effort: the number stands without them.
  const ids = (run.deals ?? []).map((d) => d.entityId).filter(Boolean);
  const crmDeals = ids.length ? await openCrmDealsByAccount(supabase, workspaceId, ids).catch(() => null) : null;
  // Commit ids that are neither a row nor an open deal on one (a deal on an account the forecast
  // left out): read their own amount.
  const placed = new Set([...ids, ...[...(crmDeals?.values() ?? [])].flat().map((c) => c.id)]);
  const rest = commit ? [...(commit.evidenced ?? []), ...(commit.worth_questioning ?? [])].filter((id) => !placed.has(id)) : [];
  const dealAmounts = rest.length ? await dealAmountsFor(supabase, workspaceId, rest).catch(() => null) : null;
  const changes = since
    ? await crmDealChangesSince(supabase, workspaceId, { since, period: run.period, now })
      .catch((e) => ({ since, error: 'changes_unavailable', detail: String(e?.message ?? e) }))
    : null;
  return forecastReading(run, previous, { crmDeals, commit, dealAmounts, changes, since });
}

/** Ids from a query value: a comma list or repeated params, trimmed, at most 500. */
function idList(v) {
  const xs = (Array.isArray(v) ? v : [v]).flatMap((x) => String(x ?? '').split(',')).map((x) => x.trim()).filter(Boolean);
  return [...new Set(xs)].slice(0, 500);
}

const DEFAULT_BUILDERS = {
  revenue: buildRevenueReportPayload,
  crm_coverage: buildCrmCoverage,
  win_loss: buildWinLossPayload,
  complaints: buildComplaints,
  customer_success: buildCustomerSuccessData,
  metric: buildMetric,
  forecast: buildForecastReading,
  audit: runGtmAudit,
  roadmap: runGtmRoadmap,
  // With no CRM deals in Root, the CRM snapshot the user's own agent sent (GET-1777).
  kept_crm: latestRecordsSnapshot,
  kept_crm_at: recordsSnapshotAtOrBefore,
  crm_synced: crmSynced,
  metric_settings: loadMetricSettings,
  // A CRM synced to Root: its deals, forecast as the CRM holds them (GET-1787).
  synced_crm: loadSyncedDeals,
  decided_close_history: loadDecidedCloseHistory,
  crm_changes: crmDealChangesSince,
  // The period targets in brain/TARGETS.md and sales roster in brain/CAPACITY.md (GET-1930).
  targets: loadTargets,
  capacity: loadCapacity,
};

/** A whole number in [lo, hi], or the default when absent, zero or not a number. */
function clampInt(v, lo, hi, dflt) {
  const n = Math.trunc(Number(v));
  if (!Number.isFinite(n) || n <= 0) return dflt;
  return Math.min(Math.max(n, lo), hi);
}

/**
 * One report read, transport-free so it can be tested without a database.
 * @returns {Promise<{ status: number, body: object }>}
 */
export async function readReport(kind, query = {}, { supabase, workspaceId, viewer = null, scope = {}, setup = {}, builders = DEFAULT_BUILDERS, now = Date.now() } = {}) {
  if (!REPORT_KINDS.includes(kind)) {
    return { status: 400, body: { error: 'unknown_report', valid: [...REPORT_KINDS] } };
  }
  const envelope = (params, payload) => ({ kind, as_of: new Date(now).toISOString(), params, ...payload });

  switch (kind) {
    case 'revenue': {
      const params = { months: clampInt(query.months, 1, 36, 6) };
      const payload = await builders.revenue(supabase, workspaceId, { ...params, scope });
      // Nothing closed and nothing open: say so, rather than hand back nulls to be narrated as findings.
      if (!payload?.supports?.headline) {
        return { status: 200, body: envelope(params, {
          ok: false, error: 'no_pipeline_history',
          detail: 'No closed deals and no open opportunities with a stage in this window. Connect a CRM, or run the backfill, before writing a revenue report.',
        }) };
      }
      return { status: 200, body: envelope(params, payload) };
    }
    case 'crm_coverage': {
      const params = { since_days: clampInt(query.since_days, 1, 365, 30) };
      const payload = await builders.crm_coverage(supabase, workspaceId, { sinceDays: params.since_days, viewer, now });
      return { status: 200, body: envelope(params, payload) };
    }
    case 'win_loss': {
      const params = { months: clampInt(query.months, 1, 36, 6) };
      const payload = await builders.win_loss(supabase, workspaceId, { months: params.months, viewer });
      // No CRM synced to Root: read the CRM the user's own agent sent (GET-1777). A synced CRM with
      // nothing closed in the window stays empty: its deals are the truth, never an older snapshot.
      if (!payload?.supports?.headline && !(await (builders.crm_synced ?? (async () => true))(supabase, workspaceId).catch(() => true))) {
        const kept = await (builders.kept_crm ?? (async () => null))(supabase, workspaceId);
        if (kept) {
          const settings = await (builders.metric_settings ?? (async () => undefined))(supabase, workspaceId).catch(() => undefined);
          return { status: 200, body: envelope(params, winLossFromSnapshot(kept, { months: params.months, settings, now })) };
        }
      }
      return { status: 200, body: envelope(params, payload) };
    }
    case 'complaints': {
      // This calendar quarter by default (GET-1837); month, year, Nd or an ISO date. Anything else is the quarter.
      const raw = String(query.since ?? '').trim().toLowerCase();
      const since = /^(quarter|month|year)$/.test(raw) || /^\d{1,4}d$/.test(raw) || (/^\d{4}-\d{2}-\d{2}$/.test(raw) && Date.parse(raw) <= now) ? raw : 'quarter';
      const params = { since };
      const payload = await builders.complaints(supabase, workspaceId, { since, viewer, now });
      return { status: 200, body: envelope(params, payload) };
    }
    case 'customer_success': {
      const params = { limit: clampInt(query.limit, 1, 100, 15) };
      const payload = await builders.customer_success(supabase, workspaceId, params);
      return { status: 200, body: envelope(params, payload) };
    }
    case 'forecast': {
      // Calendar month by default, or the quarter, or explicit dates (core resolvePeriod).
      const period = query.period_start && query.period_end
        ? { period_start: String(query.period_start), period_end: String(query.period_end) }
        : { period: query.period === 'quarter' || query.period === 'this_quarter' ? 'quarter' : 'month' };
      // GET-1750: `since` (an ISO date) and the commit split's two groups of deal ids.
      let since = null;
      if (query.since != null && query.since !== '') {
        since = String(query.since).slice(0, 10);
        const end = endOfDay(since);
        if (!/^\d{4}-\d{2}-\d{2}$/.test(since) || !end || Date.parse(since) > now) {
          return { status: 400, body: { error: 'invalid_since', detail: 'since is a past date, YYYY-MM-DD.' } };
        }
      }
      const evidenced = idList(query.commit_evidenced), questioned = idList(query.commit_questioned);
      const commit = evidenced.length || questioned.length ? { evidenced, worth_questioning: questioned } : null;
      const params = { ...period, ...(since ? { since } : {}), ...(commit ? { commit_evidenced: evidenced.length, commit_questioned: questioned.length } : {}) };
      const refuse = (body) => (body?.commit_split?.error ? { status: 400, body: { error: body.commit_split.error, ids: body.commit_split.ids, detail: body.commit_split.detail } } : null);
      // A CRM synced to Root: forecast its deals as the CRM holds them (GET-1787), with the same function as the
      // agent's snapshot, so one portal gives one number by either path. No synced deal: the account forecast.
      const synced = await (builders.synced_crm ?? (async () => null))(supabase, workspaceId, { now });
      if (synced) {
        const p = resolvePeriod(period, new Date(now));
        const changes = since
          ? await (builders.crm_changes ?? crmDealChangesSince)(supabase, workspaceId, { since, period: { start: p.start.toISOString(), end: p.end.toISOString() }, now })
            .catch((e) => ({ since, error: 'changes_unavailable', detail: String(e?.message ?? e) }))
          : null;
        const body = forecastFromSnapshot(synced, { period, now, commit, changes });
        if (synced.truncated) body.provenance.caveats.push(`Only the first ${synced.truncated} deals were read: the forecast is a floor.`);
        return refuse(body) ?? { status: 200, body: envelope(params, body) };
      }
      const payload = await builders.forecast(supabase, workspaceId, { period, now, ...(since ? { since } : {}), ...(commit ? { commit } : {}) });
      // No CRM deal in Root: forecast the deals the user's own agent sent (GET-1777). Root's own deals win.
      if (payload && payload.crm_deals === false) {
        const kept = await (builders.kept_crm ?? (async () => null))(supabase, workspaceId);
        if (kept) {
          // Never the snapshot being read: `since` is a day, so asked with today the end of that day would pick the
          // current snapshot and compare it with itself (GET-1782). Strictly before it, and at or before that day.
          const keptAt = Date.parse(kept.kept_at ?? '');
          // Only with a `since`: without one there is no day to cap at (GET-1789).
          const cap = !since ? null : Number.isFinite(keptAt) ? new Date(Math.min(Date.parse(endOfDay(since)), keptAt - 1)).toISOString() : endOfDay(since);
          const found = since ? await (builders.kept_crm_at ?? (async () => null))(supabase, workspaceId, cap) : null;
          const before = found && kept.kept_snapshot_id && found.kept_snapshot_id === kept.kept_snapshot_id ? null : found;
          const body = forecastFromSnapshot(kept, { period, now, commit, since: since ? { date: since, snapshot: before } : null });
          return refuse(body) ?? { status: 200, body: envelope(params, body) };
        }
      }
      return refuse(payload) ?? { status: 200, body: envelope(params, payload) };
    }
    case 'audit': {
      // Count mode's plan (GET-1677): the CRM queries the agent runs itself. No audit runs here.
      if (query.mode === 'counts') {
        const { status, body } = auditCountPlan({ crm: query.crm ?? 'hubspot', now, settings: await loadMetricSettings(supabase, workspaceId) });
        return { status, body: status === 200 ? envelope({ mode: 'counts', crm: body.crm }, body) : body };
      }
      // The GTM audit's check register over this workspace's warehouse (GET-1670). Read-only.
      if (query.area && !isAuditArea(String(query.area))) return { status: 400, body: { error: 'unknown_area', valid: [...AUDIT_AREAS] } };
      const params = query.area ? { area: String(query.area) } : {};
      const payload = await builders.audit(supabase, workspaceId, { scope, now, area: params.area ?? null });
      return { status: 200, body: envelope(params, payload) };
    }
    case 'roadmap': {
      // The fix-first roadmap (GET-1672): gated on the Brain and a Context Graph source, built on the audit.
      const { status, body } = await builders.roadmap(supabase, workspaceId, { setup, scope, now });
      return { status, body: status === 200 ? envelope({}, body) : body };
    }
    case 'coverage': {
      // Pipeline against the period's target (GET-1930): this quarter by default; next_quarter, this_month,
      // next_month or a period id (2027-Q1, 2027-02). The arithmetic is core's pipelineCoverage.
      const period = resolveTargetPeriod(query.period ?? 'this_quarter', now);
      if (!period) return { status: 400, body: { error: 'invalid_period', detail: 'period is this_quarter, next_quarter, this_month, next_month, or a calendar quarter (2027-Q1) or month (2027-02).' } };
      const params = { period };
      const targets = await (builders.targets ?? (async () => null))(supabase, workspaceId).catch(() => null);
      const settings = await (builders.metric_settings ?? (async () => undefined))(supabase, workspaceId).catch(() => undefined);
      // A synced CRM's deals are the truth; with none, the CRM snapshot the user's own agent sent (GET-1777).
      // Pass the caller's SQL visibility scope so private deals never leak into coverage totals (GET-1937).
      let snapshot = await (builders.synced_crm ?? (async () => null))(supabase, workspaceId, { now, scope });
      if (snapshot) {
        // Learning coverage from past quarters needs the decided deals' close-date history too (the timing
        // evidence reads open deals only). A failed read leaves it out, and coverage says what it fell back to.
        const decided = await (builders.decided_close_history ?? (async () => []))(supabase, workspaceId, snapshot, { now }).catch(() => null);
        if (decided?.length) snapshot = { ...snapshot, close_date_history: [...(snapshot.close_date_history ?? []), ...decided] };
      }
      // Saved agent snapshots cover the whole CRM without per-member scoping: only a workspace-wide
      // read may fall back to kept_crm (same rule as gtmAudit/index.mjs:74-78, GET-1937).
      const restrictedScope = Boolean(scope?.member || scope?.book || (scope?.hidden ?? []).length);
      if (!snapshot && !restrictedScope && !(await (builders.crm_synced ?? (async () => true))(supabase, workspaceId).catch(() => true))) {
        snapshot = await (builders.kept_crm ?? (async () => null))(supabase, workspaceId);
      }
      if (!snapshot) {
        return { status: 200, body: envelope(params, { ok: false, error: 'no_crm_deals',
          detail: restrictedScope
            ? 'No visible CRM deals in your scope. Saved agent snapshots cover the whole CRM and are read only with workspace-wide access.'
            : 'Coverage needs CRM deals with amounts and close dates. Connect a CRM, or send a snapshot of it from your own agent, then ask again.' }) };
      }
      return { status: 200, body: envelope(params, coverageFromSnapshot(snapshot, { period, targets, settings, now })) };
    }
    case 'capacity': {
      // Sales capacity for the period (GET-1930): headcount, start dates, ramp and quota from
      // brain/CAPACITY.md, measured against the period's target in brain/TARGETS.md when set.
      const period = resolveTargetPeriod(query.period ?? 'this_quarter', now);
      if (!period) return { status: 400, body: { error: 'invalid_period', detail: 'period is this_quarter, next_quarter, this_month, next_month, or a calendar quarter (2027-Q1) or month (2027-02).' } };
      const params = { period };
      const capacity = await (builders.capacity ?? (async () => null))(supabase, workspaceId).catch(() => null);
      const targets = await (builders.targets ?? (async () => null))(supabase, workspaceId).catch(() => null);
      const target = targetFor(targets, period);
      return { status: 200, body: envelope(params, salesCapacity({ period, capacity, target, now })) };
    }
    case 'metric': {
      if (!query.measure) return { status: 400, body: { error: 'measure_required', valid: [...MEASURES] } };
      const input = { measure: String(query.measure) };
      if (query.since_days != null) input.since_days = clampInt(query.since_days, 1, 365, 30);
      if (query.group_by) input.group_by = String(query.group_by);
      if (query.channel) input.channel = String(query.channel);
      const timezone = typeof query.timezone === 'string' && query.timezone ? query.timezone : 'UTC';
      const payload = await builders.metric(supabase, workspaceId, input, { timezone, now });
      return { status: 200, body: envelope(input, payload) };
    }
  }
}

/**
 * POST /v2/report/audit, transport-free (GET-1677). A write: the snapshot is kept, so a read-only key
 * is refused, like the answers.
 * @returns {Promise<{ status: number, body: object }>}
 */
export async function postAgentAudit(body, { supabase, workspaceId, keyCapability = null, run = runAgentAudit, now = Date.now() } = {}) {
  if (keyCapability === 'read_only') return { status: 403, body: { error: 'read_only_key' } };
  const { status, body: out } = await run(supabase, workspaceId, body ?? {}, { now });
  const mode = body?.counts != null && body?.snapshot == null ? 'counts' : 'records';
  return { status, body: status === 200 ? { kind: 'audit', as_of: new Date(now).toISOString(), params: { mode }, ...out } : out };
}

// POST /v2/report/audit — the audit on the CRM records the user's own agent read through its connector
// (GET-1677, records mode). Root does not sync the CRM; the agent sends
//   { snapshot: { as_of?, deals: [...], stage_history?: [...], close_date_history?: [...], accounts?: [...] } }
// in the shape the rules read (lib/gtmAudit/agentSnapshot.mjs documents every field). Records and dates
// only: any other field is dropped before reading. Caps: 5,000 deals, 20,000 stage history rows, 10,000
// companies (413 above that, pointing at count mode). Root keeps the snapshot (source agent_connector)
// and the reading, then answers with the full audit and its interview.
reportV2Router.post('/audit', async (req, res) => {
  try {
    const { status, body } = await postAgentAudit(req.body, { supabase: getSupabaseClient(), workspaceId: req.workspaceId, keyCapability: req.keyCapability });
    return res.status(status).json(body);
  } catch (err) {
    console.error('[POST /v2/report/audit]', err);
    return res.status(500).json({ error: 'internal_error' });
  }
});

// POST /v2/report/audit/answers — the people's answers to the audit's interview round (GET-1671).
// Kept as stated observations, then the audit runs again with them and returns the register and the
// next round. An answer that defines something becomes a suggested update in the GTM Brain.
reportV2Router.post('/audit/answers', async (req, res) => {
  try {
    if (req.keyCapability === 'read_only') return res.status(403).json({ error: 'read_only_key' });
    const supabase = getSupabaseClient();
    const scope = sqlScopeFor(req, await requestBook(supabase, req.workspaceId, req));
    const actor = { kind: 'agent', userId: req.memberUserId ?? null };
    const propose = (p) => gtmBrain.propose(supabase, req.workspaceId,
      { path: p.path, body: p.body, evidence: p.evidence }, actor, { origin: 'agent', reason: p.reason, match: false });
    const { status, body } = await answerGtmAudit(supabase, req.workspaceId, req.body ?? {}, { scope, propose });
    return res.status(status).json(status === 200 ? { kind: 'audit', as_of: new Date().toISOString(), params: {}, ...body } : body);
  } catch (err) {
    console.error('[POST /v2/report/audit/answers]', err);
    return res.status(500).json({ error: 'internal_error' });
  }
});

reportV2Router.get('/:kind', async (req, res) => {
  try {
    const supabase = getSupabaseClient();
    const kind = String(req.params.kind).replace(/-/g, '_');
    const viewer = (kind === 'crm_coverage' || kind === 'win_loss' || kind === 'complaints')
      ? await derivedViewerForContext(supabase, readContextFromReq(req))
      : null;
    // The audit, roadmap, coverage and revenue reports apply the caller's visibility scope (GET-1937).
    const scope = kind === 'audit' || kind === 'roadmap' || kind === 'coverage' || kind === 'revenue'
      ? sqlScopeFor(req, await requestBook(supabase, req.workspaceId, req))
      : {};
    // The roadmap's gate reads what is set up, as whoami does (GET-1672).
    const setup = kind === 'roadmap'
      ? await loadWhoamiSetup(supabase, { workspaceId: req.workspaceId, scope: req.viewerScope || 'admin', memberUserId: req.noContent ? null : req.memberUserId ?? null }).catch(() => ({}))
      : {};
    const { status, body } = await readReport(kind, req.query, { supabase, workspaceId: req.workspaceId, viewer, scope, setup });
    return res.status(status).json(body);
  } catch (err) {
    console.error(`[GET /v2/report/${req.params.kind}]`, err);
    return res.status(500).json({ error: 'internal_error' });
  }
});

// POST /v2/report — the cross-channel outbound funnel, entity-grained.
//
// query's aggregating sibling: query returns rows, report returns COUNTS. Every
// metric is COUNT(DISTINCT entity_id), never COUNT(*) — because the touches
// arrived on different channels under different identities (a LinkedIn URL, an
// email) and Root already resolved them to ONE entity_id. So a person hit on
// LinkedIn AND email is ONE person in `totals` and appears in BOTH channel rows:
// channel rows OVERLAP and must never be summed to a total. No sequencer can
// produce this number — that's the whole point.
//
// Body: {
//   window?:    { from?: ISO, to?: ISO },     // default: last 7 days
//   group_by?:  ('channel'|'campaign'|'day')[],
//   campaign_id?: string,                      // filter to one campaign
//   metrics?:   string[]                       // accepted; all are always returned
// }

// Channel is DERIVED from the connector that wrote the observation — both live in
// the same observations table, tagged by source.
const EMAIL_SOURCES = new Set(['instantly', 'smartlead', 'lemlist', 'emailbison']);
const LINKEDIN_SOURCES = new Set(['heyreach', 'linkedin', 'unipile']);
const MEETING_SOURCES = new Set(['calcom', 'cal.com', 'calendly']);
function channelOf(source) {
  const s = String(source || '').toLowerCase();
  if (EMAIL_SOURCES.has(s)) return 'email';
  if (LINKEDIN_SOURCES.has(s)) return 'linkedin';
  if (MEETING_SOURCES.has(s)) return 'meeting';
  return 'other';
}

// Metric membership — a predicate over one observation. is_outbound (already on
// the obs) splits "we messaged them" from "they replied"; sentiment (written by
// the reply handlers) makes `positive` real, not just "any reply".
const outbound = o => o.raw?.is_outbound === true;
const inbound = o => o.raw?.is_outbound === false;
const isReply = o =>
  o.property === 'interaction.email_replied' ||
  o.property === 'interaction.email_received' ||
  (o.property === 'interaction.linkedin_message' && inbound(o));
const METRICS = {
  reached: o => o.property === 'interaction.added_to_campaign'
    || (o.property === 'interaction.linkedin_message' && outbound(o)),
  connected: o => o.property === 'interaction.linkedin_connected',
  replied: isReply,
  positive: o => isReply(o) && o.raw?.sentiment === 'positive',
  meetings: o => o.property === 'interaction.meeting_held'
    || o.property === 'interaction.meeting_booked',
};
const METRIC_KEYS = Object.keys(METRICS);

// DISTINCT-entity count per metric over a set of observations. An entity counts
// toward a metric if ANY of its observations match — so multiple touches on the
// same channel collapse to one person for free.
function tally(obs) {
  const sets = {};
  for (const m of METRIC_KEYS) sets[m] = new Set();
  for (const o of obs) {
    for (const m of METRIC_KEYS) if (METRICS[m](o)) sets[m].add(o.entity_id);
  }
  const out = {};
  for (const m of METRIC_KEYS) out[m] = sets[m].size;
  return out;
}

// Window-bounded fetch cap. If a workspace has more interaction events than this
// in the window, totals are a FLOOR — surfaced in the response, never silent.
const FETCH_CAP = 50000;

reportV2Router.post('/', async (req, res) => {
  try {
    const supabase = getSupabaseClient();
    const ws = req.workspaceId;
    const { window: win = {}, group_by = [], campaign_id } = req.body || {};
    const dims = (Array.isArray(group_by) ? group_by : [group_by]).filter(Boolean);

    const to = win.to ? new Date(win.to) : new Date();
    const from = win.from ? new Date(win.from) : new Date(to.getTime() - 7 * 86400000);
    if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime())) {
      return res.status(400).json({ error: 'invalid_window' });
    }

    // One window-bounded fetch over the interaction events; aggregation is in JS
    // (COUNT DISTINCT FILTER isn't expressible through PostgREST). entity_id is
    // NOT NULL so only resolved touches count — the unresolved tail is reported.
    const { data, error } = await supabase
      .from('observations')
      .select('entity_id, property, source, observed_at, raw')
      .eq('workspace_id', ws).eq('kind', 'event')
      .like('property', 'interaction.%')
      .not('entity_id', 'is', null)
      .gte('observed_at', from.toISOString())
      .lt('observed_at', to.toISOString())
      .order('observed_at', { ascending: false })
      .limit(FETCH_CAP + 1);
    if (error) throw error;

    let rows = data || [];
    const truncated = rows.length > FETCH_CAP;
    if (truncated) rows = rows.slice(0, FETCH_CAP);
    if (campaign_id) rows = rows.filter(o => (o.raw?.campaign_id ?? null) === campaign_id);

    // Teammates and personal contacts are not part of the outbound funnel — drop
    // their events so they never inflate the counts. (revenueReport excludes the
    // same; this MCP-facing report previously did not.)
    const [internalIds, personalIds] = await Promise.all([
      getInternalEntityIds(supabase, ws),
      getPersonalEntityIds(supabase, ws),
    ]);
    if (internalIds.size || personalIds.size) {
      rows = rows.filter(o => !internalIds.has(o.entity_id) && !personalIds.has(o.entity_id));
    }

    const totals = tally(rows);

    // group_by is just which key the DISTINCT collapses under.
    let by = [];
    if (dims.length) {
      const keyOf = (o) => dims.map(d =>
        d === 'channel' ? channelOf(o.source)
          : d === 'campaign' ? (o.raw?.campaign_id ?? 'none')
          : d === 'day' ? new Date(o.observed_at).toISOString().slice(0, 10)
          : 'all'
      ).join(' · ');
      const groups = new Map();
      for (const o of rows) {
        const k = keyOf(o);
        if (!groups.has(k)) groups.set(k, []);
        groups.get(k).push(o);
      }
      by = [...groups.entries()].map(([key, gobs]) => {
        const row = { key, ...tally(gobs) };
        if (dims.includes('campaign')) {
          row.campaign_name = gobs.find(o => o.raw?.campaign_name)?.raw?.campaign_name ?? null;
        }
        return row;
      }).sort((a, b) => (b.reached - a.reached) || (b.replied - a.replied));
    }

    // Cross-channel overlap: entities REACHED on BOTH LinkedIn and email — the
    // stat only identity resolution can produce. NEVER sum channel rows to a total.
    const liReached = new Set(), emReached = new Set();
    for (const o of rows) {
      if (!METRICS.reached(o)) continue;
      const ch = channelOf(o.source);
      if (ch === 'linkedin') liReached.add(o.entity_id);
      else if (ch === 'email') emReached.add(o.entity_id);
    }
    let both = 0;
    for (const e of liReached) if (emReached.has(e)) both++;

    const rate = (n) => totals.reached ? Number((n / totals.reached).toFixed(4)) : 0;

    return res.json({
      window: { from: from.toISOString(), to: to.toISOString() },
      totals,
      by,
      overlap: { linkedin_reached: liReached.size, email_reached: emReached.size, both_channels: both },
      rates: {
        reply_rate: rate(totals.replied),
        positive_rate: rate(totals.positive),
        meeting_rate: rate(totals.meetings),
      },
      ...(truncated ? { truncated: true, note: `capped at ${FETCH_CAP} events — totals are a floor; narrow the window or filter by campaign` } : {}),
    });
  } catch (err) {
    console.error('[POST /v2/report]', err);
    return res.status(500).json({ error: 'internal_error' });
  }
});
