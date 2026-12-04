// /api/reports/overview — the business read on the Reports page (workspace redesign).
//
// Three questions a founder asks of the whole company, in one call:
//   pipeline   what is open and where it sits, stage by stage, in the primary pipeline's order
//   reps       how each rep's book is doing: open deals, value, at risk, follow-ups, overdue tasks
//   retention  what the customer base is worth and who is slipping away
//
// Nothing here is a new rule. Every number is read through the helper the page it drills into
// already uses, so the Reports page can never disagree with Home, Pipeline, Tasks or Customers:
//   open deals      listDealRows (the deal board's rows; mapped, so the amount is `value`)
//   the pipeline    crm_sync_configs.primary_pipeline_ref + pipelineScope.mjs's rule (a deal whose
//                   pipeline we never learned counts as primary), ordered by its stage ladder
//   at risk         dealsAtRisk from @useroothq/core, Home's rule (quiet 9+ days, or Root health < 50)
//   follow-ups      follow_ups rows still 'ready', by reviewer, the way followUps.mjs matches them
//   overdue tasks   open action items whose due day has passed, owned the way the Tasks page owns
//                   them (who said it, then their address, then their name)
//   retention       buildCustomerSuccess, the Customers page's own builder
//
// Mounted BEFORE /api/reports: that router (campaign reports) answers GET /:id, which would
// otherwise take "overview" for a report id.
//
// Who sees what: the page is the manager's. An admin (and anyone we cannot place, fail open like
// every list) reads every rep's row; a rep placed against a CRM owner reads their own row only.
// The pipeline and retention sections are workspace numbers for everyone: the workspace is
// open-read and role gating is UI-only.

import { Router } from 'express';
import {
  getSupabaseClient, dealsAtRisk, readPrimaryPipelineRef, getWorkspaceStages, filterDerivedForViewer,
} from '@useroothq/core';
import { listDealRows } from '../../lib/listRows.mjs';
import { buildCustomerSuccess } from '../../lib/csReport.mjs';
import { resolveViewerOwner } from '../../lib/ownerScope.mjs';
import { requestMessageViewer } from '../../lib/messagePrivacy.mjs';

export const reportsOverviewApiRouter = Router();

const DAY = 86_400_000;

// ── Pure: the three sections ─────────────────────────────────────────────────

/** A CRM label as a person reads it. HubSpot sends " Created / Discovery" and "Quote) ". */
const clean = (v) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : '');
const keyOf = (v) => clean(v).toLowerCase();
const amount = (v) => {
  if (v == null || v === '') return 0;
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};
const firstName = (v) => keyOf(v).split(' ')[0] ?? '';

/** The UTC calendar day a time falls on, as epoch ms. A due date is a day, not an instant. */
const dayOf = (t) => {
  const d = new Date(t);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
};

/**
 * Is this deal in the primary pipeline? pipelineScope.mjs's rule, applied to a deal row: no
 * recorded primary means every deal; a deal whose pipeline we never learned is kept, because
 * the primary is by a wide margin where such a deal actually sits.
 */
export function inPrimaryPipeline(deal, primaryRef) {
  const ref = clean(primaryRef);
  if (!ref) return true;
  const pid = clean(deal?.pipeline_id);
  return !pid || pid === ref;
}

/**
 * Open pipeline by stage: count and value per stage of the primary pipeline, in the ladder's
 * order. Every active rung is listed even when empty (an empty step is part of the funnel, and
 * leaving it out would make the bars lie about where deals bunch up). A closed rung appears only
 * if an open deal sits in it. A stage the ladder does not know is kept, after the ladder, under
 * its own name: dropping it would make the total disagree with the deal board.
 *
 * `ladder` is getWorkspaceStages' rows. A deal's `stage` is the CRM's label; it is matched on the
 * label, the CRM's stage id or our key, whitespace and case aside.
 */
export function pipelineByStage(openDeals, ladder, primaryRef) {
  const deals = (openDeals ?? []).filter((d) => inPrimaryPipeline(d, primaryRef));
  const steps = (ladder ?? []).filter((s) => s && clean(s.label));
  const UNKNOWN = steps.length + 1;
  const buckets = new Map();
  const lookup = new Map();
  steps.forEach((s, i) => {
    buckets.set(`l${i}`, { stage: clean(s.label), count: 0, value: 0, order: i, kind: s.kind ?? 'active' });
    for (const alias of [s.label, s.external_ref, s.key]) {
      const k = keyOf(alias);
      if (k && !lookup.has(k)) lookup.set(k, `l${i}`);
    }
  });
  const names = new Map();
  for (const d of deals) {
    const label = clean(d.stage);
    let k = label ? lookup.get(label.toLowerCase()) : null;
    if (!k) {
      k = `x${label.toLowerCase()}`;
      if (!buckets.has(k)) buckets.set(k, { stage: label || null, count: 0, value: 0, order: UNKNOWN, kind: 'active' });
    }
    const b = buckets.get(k);
    b.count += 1;
    b.value += amount(d.value);
    const name = clean(d.pipeline);
    if (name) names.set(name, (names.get(name) ?? 0) + 1);
  }
  const stages = [...buckets.values()]
    .filter((b) => b.order === UNKNOWN || b.kind === 'active' || b.count > 0)
    .sort((a, b) => a.order - b.order || Number(a.stage == null) - Number(b.stage == null) || b.count - a.count || b.value - a.value)
    .map((b) => ({ stage: b.stage, count: b.count, value: Math.round(b.value) }));
  const name = [...names.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
  return {
    pipeline_ref: clean(primaryRef) || null,
    name,
    stages,
    total_count: deals.length,
    total_value: Math.round(deals.reduce((s, d) => s + amount(d.value), 0)),
  };
}

// "Dana to add 555-0100 back to the text notifications": the promiser named at the head of a task's
// title. The Tasks page reads the same pattern (routes/api/tasks.mjs promiserInTitle).
const PROMISER = /^([A-Z][a-z'’-]+)(?:\s+[A-Z][a-z'’-]+)?\s+(?:to|will|should|needs to|must|is going to)\b/;

/**
 * Is this task overdue? The Tasks page's rule (taskModel.ts dueBucket): its due DAY is before
 * today. A task with no due date is not late, it is undated.
 */
export function isOverdue(task, now = Date.now()) {
  if (!task?.due_at) return false;
  const t = Date.parse(task.due_at);
  return Number.isFinite(t) && dayOf(t) < dayOf(now);
}

/**
 * Open action items, as the claims store them, cut to the ones a rep could owe: open, titled,
 * promised by one of us (owner_kind 'prospect' is a customer's promise to us), and past due.
 */
export function overdueOwnTasks(claimRows, now = Date.now()) {
  const out = [];
  for (const r of claimRows ?? []) {
    const v = r?.value && typeof r.value === 'object' ? r.value : {};
    if ((v.status || 'open') !== 'open' || !v.title || v.owner_kind === 'prospect') continue;
    if (!isOverdue(v, now)) continue;
    out.push(r);
  }
  return out;
}

/**
 * One row per rep. A rep is a CRM owner: whoever owns an open deal, plus anyone a follow-up card
 * is waiting on (and, for a rep reading their own row, the rep themselves, so "you have nothing
 * open" is a row and not an empty table). Deals with no owner get a row of their own, last, so the
 * team's totals still add up to the pipeline's.
 *
 *   followUps   follow_ups rows with status 'ready': { reviewer_name, reviewer_email }. null = the
 *               read failed, and every row says follow_ups_waiting null rather than a false 0.
 *   tasks       action-item claim rows already cut by overdueOwnTasks. null = the read failed.
 *   emails      Map(rep name, lowercased) → Set of that owner's addresses, from the CRM's account
 *               rows. A task carries its promiser's address far more often than a full name.
 *   viewer      resolveViewerOwner's answer: null reads every row, an owner reads their own.
 */
export function buildRepRows(openDeals, { followUps = [], tasks = [], emails = new Map(), viewer = null, now = Date.now() } = {}) {
  const reps = new Map();
  const ensure = (rawName) => {
    const k = keyOf(rawName);
    if (!reps.has(k)) reps.set(k, { owner_name: clean(rawName) || null, deals: [], emails: new Set(emails.get(k) ?? []), follow_ups: 0, overdue: 0 });
    return reps.get(k);
  };
  for (const d of openDeals ?? []) ensure(d.owner_name).deals.push(d);
  for (const n of viewer?.names ?? []) {
    if (!clean(n)) continue;
    const rep = ensure(n);
    for (const e of viewer.emails ?? []) if (keyOf(e)) rep.emails.add(keyOf(e));
  }
  // A card's reviewer address is that rep's address too, when the name already places them.
  for (const f of followUps ?? []) {
    const rep = reps.get(keyOf(f.reviewer_name));
    if (rep && keyOf(f.reviewer_name) && keyOf(f.reviewer_email)) rep.emails.add(keyOf(f.reviewer_email));
  }

  const byName = new Map();
  const byEmail = new Map();
  const index = (k, rep) => {
    if (!k) return;
    byName.set(k, rep);
    for (const e of rep.emails) if (!byEmail.has(e)) byEmail.set(e, rep);
  };
  for (const [k, rep] of reps) index(k, rep);

  // Address first, then name. A reviewer who matches nobody is a rep with no open deals: they get a
  // row of their own, and only then, so "C. Black" on a card sent to chris@ is never a second Chris.
  for (const f of followUps ?? []) {
    let rep = byEmail.get(keyOf(f.reviewer_email)) ?? byName.get(keyOf(f.reviewer_name)) ?? null;
    if (!rep && clean(f.reviewer_name)) {
      rep = ensure(f.reviewer_name);
      if (keyOf(f.reviewer_email)) rep.emails.add(keyOf(f.reviewer_email));
      index(keyOf(f.reviewer_name), rep);
    }
    if (rep) rep.follow_ups += 1;
  }

  // A first name points at a rep only when exactly one rep has it: two Jasons is no answer.
  const byFirst = new Map();
  const claim = (first, rep) => {
    if (!first) return;
    byFirst.set(first, byFirst.has(first) && byFirst.get(first) !== rep ? null : rep);
  };
  for (const [k, rep] of reps) {
    if (!k) continue;
    claim(firstName(rep.owner_name), rep);
    for (const e of rep.emails) claim(e.split('@')[0].split(/[._-]+/)[0], rep);
  }

  // Whose task it is, in the Tasks page's order: the name at the head of the title ("Dana to email
  // the webmaster" on a thread someone else owns is Dana's), then the address, then the name.
  for (const t of tasks ?? []) {
    const v = t?.value ?? {};
    const said = PROMISER.exec(clean(v.title));
    const ownerName = clean(v.owner_name);
    const rep = (said ? byFirst.get(said[1].toLowerCase()) : null)
      ?? byEmail.get(keyOf(v.owner_email))
      ?? byName.get(ownerName.toLowerCase())
      ?? (ownerName && !ownerName.includes(' ') ? byFirst.get(ownerName.toLowerCase()) : null)
      ?? null;
    if (rep) rep.overdue += 1;
  }

  const viewerNames = new Set((viewer?.names ?? []).map(keyOf).filter(Boolean));
  const viewerEmails = new Set((viewer?.emails ?? []).map(keyOf).filter(Boolean));
  const visible = (k, rep) => !viewer
    || viewerNames.has(k)
    || [...rep.emails].some((e) => viewerEmails.has(e));

  return [...reps.entries()]
    .filter(([k, rep]) => visible(k, rep))
    .map(([, rep]) => {
      const risk = dealsAtRisk(rep.deals, { now });
      return {
        owner_name: rep.owner_name,
        open_count: rep.deals.length,
        open_value: Math.round(rep.deals.reduce((s, d) => s + amount(d.value), 0)),
        at_risk: risk.count,
        at_risk_value: Math.round(risk.value),
        follow_ups_waiting: followUps == null ? null : rep.follow_ups,
        overdue_tasks: tasks == null ? null : rep.overdue,
      };
    })
    .sort((a, b) => Number(a.owner_name == null) - Number(b.owner_name == null)
      || b.open_value - a.open_value || b.open_count - a.open_count
      || String(a.owner_name ?? '').localeCompare(String(b.owner_name ?? '')));
}

/**
 * Retention off the Customers page's own payload. ARR is MRR × 12 from the CRM's own MRR field;
 * a CRM that records no MRR on any customer has no ARR to show, which is null, never $0. The same
 * for renewals: no customer carries a renewal date until a CRM field is mapped (Phase 5), and
 * "0 renewing" would be a claim we cannot make.
 */
export function retentionOf(cs, now = Date.now()) {
  if (!cs) return null;
  const accounts = cs.accounts ?? [];
  const priced = accounts.some((a) => a?.mrr != null && a.mrr !== '' && Number.isFinite(Number(a.mrr)));
  const dated = accounts.filter((a) => a?.renewal_date && Number.isFinite(Date.parse(a.renewal_date)));
  const today = dayOf(now);
  const horizon = today + 60 * DAY;
  return {
    arr: priced ? Math.round(amount(cs.totals?.mrr) * 12) : null,
    customers: cs.counts?.active ?? accounts.length,
    at_risk: cs.counts?.atRisk ?? (cs.atRiskIds ?? []).length,
    at_risk_arr: priced ? Math.round(amount(cs.totals?.atRiskMrr) * 12) : null,
    renewing_60d: dated.length
      ? dated.filter((a) => { const t = dayOf(Date.parse(a.renewal_date)); return t >= today && t <= horizon; }).length
      : null,
    expansion_asks: cs.counts?.expansion ?? (cs.expansionIds ?? []).length,
    health_ready: !!cs.healthReady,
  };
}

// ── Reads ────────────────────────────────────────────────────────────────────

const ACTION_LO = 'action_item.';
const ACTION_HI = 'action_item/';
const ACTION_PAGE = 1000;
const ACTION_MAX = 5000;

/** Every live action item, paged on the same half-open range the Tasks page reads (GET-396). */
async function actionClaims(supabase, ws) {
  const rows = [];
  for (let from = 0; from < ACTION_MAX; from += ACTION_PAGE) {
    const { data, error } = await supabase.from('claims')
      .select('entity_id, property, value, computed_at, supporting_observation_ids')
      .eq('workspace_id', ws).gte('property', ACTION_LO).lt('property', ACTION_HI).is('invalid_at', null)
      .order('entity_id').order('property')
      .range(from, from + ACTION_PAGE - 1);
    if (error) throw error;
    rows.push(...(data ?? []));
    if (!data || data.length < ACTION_PAGE) break;
  }
  return rows;
}

/** Each rep's addresses, from the account rows the CRM owner is on. One tiny read per name. */
async function ownerEmails(supabase, ws, names) {
  const out = new Map();
  await Promise.all(names.map(async (name) => {
    const { data } = await supabase.from('entity_list_rows')
      .select('owner_email')
      .eq('workspace_id', ws).eq('kind', 'account').eq('owner_name', name)
      .not('owner_email', 'is', null).limit(1);
    const e = keyOf(data?.[0]?.owner_email);
    if (!e) return;
    const k = keyOf(name);
    if (!out.has(k)) out.set(k, new Set());
    out.get(k).add(e);
  }));
  return out;
}

// The customer base is the slow read. buildCustomerSuccess walks every customer's reasons and what
// they said (about 30 s on a large workspace, the same wait the Customers page has), and its numbers move
// with a CRM sync, not by the minute. So one workspace's retention is shared for a few minutes,
// and two managers opening the page at once share one walk. A failed walk is not kept.
const RETENTION_TTL_MS = 10 * 60_000;
const retentionCache = new Map();
function customerBase(supabase, ws, now) {
  const hit = retentionCache.get(ws);
  if (hit && Date.now() - hit.at < RETENTION_TTL_MS) return hit.promise;
  const promise = buildCustomerSuccess(supabase, ws, { viewer: null }).then((cs) => retentionOf(cs, now));
  retentionCache.set(ws, { at: Date.now(), promise });
  promise.catch(() => { if (retentionCache.get(ws)?.promise === promise) retentionCache.delete(ws); });
  return promise;
}

export const OVERVIEW_SECTIONS = ['pipeline', 'reps', 'retention'];

/**
 * `?sections=` as a set. The page asks for the fast two and the slow one separately, so the
 * pipeline and the team draw in a second while retention is still reading. Nothing usable (or
 * nothing asked) means every section, the endpoint's plain contract.
 */
export function parseSections(raw) {
  const asked = String(raw ?? '').split(',').map((s) => s.trim().toLowerCase()).filter((s) => OVERVIEW_SECTIONS.includes(s));
  return new Set(asked.length ? asked : OVERVIEW_SECTIONS);
}

/**
 * The overview for one workspace. Each section fails on its own: a dead read is null, not 0. A
 * section that was not asked for is left out of the answer altogether.
 */
export async function buildOverview(supabase, ws, req, { now = Date.now(), sections = new Set(OVERVIEW_SECTIONS) } = {}) {
  const fail = (what) => (e) => { console.error(`[reports/overview] ${what}:`, e?.message || e); return null; };
  const wantDeals = sections.has('pipeline') || sections.has('reps');
  const wantReps = sections.has('reps');
  const skip = Promise.resolve(null);
  const primaryP = sections.has('pipeline') ? readPrimaryPipelineRef(supabase, ws).catch(() => null) : skip;
  const [open, primaryRef, ladder, viewer, followUps, claims, msgViewer, retention] = await Promise.all([
    wantDeals ? listDealRows(supabase, ws, { status: 'open' }).catch(fail('open deals')) : skip,
    primaryP,
    sections.has('pipeline') ? primaryP.then((ref) => getWorkspaceStages(supabase, ws, { pipelineRef: ref })).catch(() => []) : skip,
    wantReps ? resolveViewerOwner(supabase, ws, req).catch(() => null) : skip,
    wantReps
      ? supabase.from('follow_ups').select('reviewer_name, reviewer_email')
        .eq('workspace_id', ws).eq('status', 'ready').limit(5000)
        .then(({ data, error }) => { if (error) throw error; return data ?? []; })
        .catch(fail('follow-ups'))
      : skip,
    wantReps ? actionClaims(supabase, ws).catch(fail('tasks')) : skip,
    wantReps ? requestMessageViewer(supabase, req, ws).catch(() => null) : skip,
    sections.has('retention') ? customerBase(supabase, ws, now).catch(fail('customer success')) : skip,
  ]);

  const out = {};
  if (sections.has('pipeline')) out.pipeline = open ? pipelineByStage(open, ladder, primaryRef) : null;
  if (wantReps) {
    // Only the late ones are judged for privacy: a task read out of an email stays the business of
    // the people on it, so the count agrees with what this viewer's Tasks page would show.
    let late = claims == null ? null : overdueOwnTasks(claims, now);
    if (late?.length && msgViewer) late = await filterDerivedForViewer(supabase, ws, late, msgViewer).catch(fail('task privacy'));
    let reps = null;
    if (open) {
      const names = [...new Set([...open.map((d) => d.owner_name), ...(followUps ?? []).map((f) => f.reviewer_name)]
        .filter((n) => clean(n)))];
      // Addresses join a task to its rep, and a rep placed only by address to their own row.
      const emails = late?.length || viewer ? await ownerEmails(supabase, ws, names).catch(() => new Map()) : new Map();
      reps = buildRepRows(open, { followUps, tasks: late, emails, viewer, now });
    }
    out.reps = reps;
    // 'own' when the viewer was placed against a CRM owner and so reads their own row only.
    out.reps_scope = viewer ? 'own' : 'team';
  }
  if (sections.has('retention')) out.retention = retention;
  return out;
}

// ── Route ────────────────────────────────────────────────────────────────────

// GET /api/reports/overview?workspaceId=&sections=pipeline,reps,retention (sections optional)
reportsOverviewApiRouter.get('/', async (req, res) => {
  try {
    const { workspaceId } = req.query;
    if (!workspaceId) return res.status(400).json({ error: 'workspace_id_required' });
    if (req.workspaceId !== workspaceId) return res.status(403).json({ error: 'workspace_not_found_or_unauthorized' });
    return res.json(await buildOverview(getSupabaseClient(), workspaceId, req, { sections: parseSections(req.query.sections) }));
  } catch (err) {
    console.error('[GET /api/reports/overview]', err?.message || err);
    return res.status(500).json({ error: 'internal_error' });
  }
});
