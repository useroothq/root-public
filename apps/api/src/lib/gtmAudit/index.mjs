// The GTM audit (GET-1669, GET-1670).
//
// auditSnapshot is the whole audit as data: what was read, the scorecard per area, and every check's
// result with its population, rate, colour and sample records. It renders nowhere in Root: the
// user's own agent draws the scorecard in its host (Bennet, 2026-12-01). Saving readings and the re-run
// diff are GET-1672; the interview round and the findings register are GET-1671 (interview.mjs).

import { RULES, RUBRIC_VERSION, runChecks, runCounts, scorecard, isOpen } from './rules.mjs';
import { countPlan, validateCounts, COUNT_CRMS } from './countPlan.mjs';
import { loadMetricSettings, loadWrittenIcpReview } from '@useroothq/core';
import { loadWarehouseSnapshot } from './snapshot.mjs';
import { readingFromAudit, compareReadings, lastReadingBefore, listReadings, saveReading, readingOn, saveRoadmap, lastRoadmapBefore } from './readings.mjs';
import { buildRoadmap, roadmapForReading, compareRoadmaps, buildReadout } from './roadmap.mjs';
import { writeAuditToBrain } from './brainAudit.mjs';
import { roadmapGate } from '../setupSteps.mjs';
import { interviewAudit, answerError, areaQuestions } from './interview.mjs';
import { loadAnswers, saveAnswers } from './answers.mjs';
import { loadIcpCriteria } from './icpCriteria.mjs';
import { validateAgentSnapshot, keepSnapshot, latestKeptSnapshot, workspaceIcp, snapshotCounts, AUDIT_INPUT_MODES } from './agentSnapshot.mjs';

export { RULES, RUBRIC_VERSION } from './rules.mjs';
export { FIXES } from './roadmap.mjs';

const AREAS = new Set(RULES.map(r => r.area));

/** The audit of one snapshot. Pure. `area` limits it to one area. */
export function auditSnapshot(snapshot, { now = Date.now(), area = null } = {}) {
  const rules = area ? RULES.filter(r => r.area === area) : RULES;
  // Count mode (GET-1677): the agent sent per-check totals, not records.
  const counted = snapshot.mode === 'counts';
  const results = counted ? runCounts(snapshot, { rules, now }) : runChecks(snapshot, { rules, now });
  const deals = (snapshot.deals ?? []).filter(d => !d.archived);
  return {
    rubric_version: RUBRIC_VERSION,
    snapshot: {
      source: snapshot.source,
      as_of: snapshot.as_of,
      counts: counted
        ? { mode: 'counts', crm: snapshot.crm ?? null, checks_counted: Object.keys(snapshot.checks ?? {}).length, open_deals: snapshot.checks?.['PIPE-02']?.eligible ?? null }
        : {
          deals: deals.length,
          open_deals: deals.filter(isOpen).length,
          companies: (snapshot.accounts ?? []).filter(a => !a.archived).length,
          stage_history_rows: (snapshot.stage_history ?? []).length,
        },
      caveats: snapshot.caveats ?? [],
      ...(snapshot.kept_snapshot_id ? { kept_snapshot_id: snapshot.kept_snapshot_id } : {}),
    },
    scorecard: scorecard(results).filter(a => !area || a.area === area),
    results,
    // What this version of the register does not check yet, so a reader does not read silence as health.
    not_yet_checked: [
      'lead flow and speed to lead', 'pricing and discounts',
      'renewals', 'outbound campaigns', 'reporting and ARR',
      'what only people can say: written exit criteria, where the forecast is built, a weekly pipeline review, defined forecast categories',
    ],
  };
}

export function isAuditArea(a) { return AREAS.has(a); }
export const AUDIT_AREAS = Object.freeze([...AREAS]);

const DEFAULT_STORE = { loadIcpCriteria, lastReadingBefore, listReadings, saveReading, readingOn, loadAnswers, keepSnapshot, latestKeptSnapshot, workspaceIcp, saveRoadmap, lastRoadmapBefore, writeAuditToBrain };

/**
 * The snapshot to audit: Root's warehouse when it holds the CRM, else the newest snapshot the user's own
 * agent sent (GET-1677), so a re-run (the interview's answers) reads what the agent read instead of an
 * empty warehouse. The warehouse wins whenever it has any records.
 */
export function auditSnapshotLoader({ warehouse = loadWarehouseSnapshot, kept = latestKeptSnapshot } = {}) {
  return async (supabase, workspaceId, opts = {}) => {
    const snap = await warehouse(supabase, workspaceId, opts);
    if ((snap.deals ?? []).length || (snap.accounts ?? []).length) return snap;
    // The agent's snapshot is the whole CRM, held to no one's book: only a workspace-wide read falls back to it.
    const sc = opts.scope ?? {};
    if (sc.member || sc.book || (sc.hidden ?? []).length) {
      return { ...snap, caveats: [...(snap.caveats ?? []), 'The CRM snapshot your agent sent covers the whole CRM, so it is read only with workspace-wide access.'] };
    }
    const agent = await kept(supabase, workspaceId);
    return agent ?? snap;
  };
}

/**
 * Load this workspace's snapshot, audit it, compare with the last reading and keep this one (GET-1672).
 * A one-area run is neither compared nor kept: a reading is the whole register. Keeping the reading
 * never fails the audit; if it could not be kept the answer says so.
 */
export async function runGtmAudit(supabase, workspaceId, { scope = {}, now = Date.now(), area = null, load = null, store = DEFAULT_STORE, criteria = true } = {}) {
  // The warehouse, or with nothing synced the snapshot the user's agent sent last (records before counts).
  load ??= auditSnapshotLoader({ warehouse: store.loadWarehouse ?? loadWarehouseSnapshot, kept: store.latestKeptSnapshot ?? latestKeptSnapshot });
  const snapshot = await load(supabase, workspaceId, { scope, now });
  // The workspace's Metrics settings (quiet_after_days, GET-1826). Never fails: no file is the defaults.
  snapshot.metric_settings ??= await (store.loadMetricSettings ?? loadMetricSettings)(supabase, workspaceId);
  // Each ICP criterion judged by the closed deals (GET-1680), beside the ICP checks. Never fails the audit.
  const withCriteria = async (audit) => {
    if (!criteria || (area && area !== 'icp')) return audit;
    try {
      audit.icp_criteria = await (store.loadIcpCriteria ?? loadIcpCriteria)(supabase, workspaceId);
    } catch {
      audit.icp_criteria = { not_assessed: 'The ICP model could not be read this time.' };
    }
    // The written ICP criterion by criterion against the wins (GET-1858): what it says, where and when it
    // was written, and how many wins meet each criterion. Never fails the audit.
    try {
      audit.icp_written = await (store.loadWrittenIcpReview ?? loadWrittenIcpReview)(supabase, workspaceId);
    } catch {
      audit.icp_written = { not_assessed: 'The written ICP could not be read this time.' };
    }
    return audit;
  };
  if (area) {
    const one = auditSnapshot(snapshot, { now, area });
    // The questions only people can answer for this area (PIPE-11 for the pipeline), with what was said.
    const answersSoFar = areaQuestions(area) ? await (store.loadAnswers ?? (async () => []))(supabase, workspaceId, { now }).catch(() => []) : [];
    const qs = areaQuestions(area, answersSoFar, { now });
    if (qs) one.interview_questions = qs;
    return withCriteria(one);
  }
  // The interview (GET-1671): the answers so far shape the register (a pipeline kept apart on purpose
  // leaves it) and decide the next round's questions.
  const answers = await (store.loadAnswers ?? (async () => []))(supabase, workspaceId, { now }).catch(() => []);
  const { audit, interview } = interviewAudit(snapshot, answers, { now });
  audit.interview = interview;
  const reading = readingFromAudit(audit, { now });
  const readings = { kept: false };
  try {
    const previous = await store.lastReadingBefore(supabase, workspaceId, reading.taken_on);
    audit.since_last_reading = compareReadings(reading, previous);
  } catch {
    audit.since_last_reading = null;
  }
  // One reading a day. A count run never replaces the day's reading from records, which carries more
  // (GET-1778): the count run answers as usual, and says why it was not kept.
  let replacesRecords = false;
  if (audit.snapshot?.counts?.mode === 'counts' && store.readingOn) {
    try {
      const today = await store.readingOn(supabase, workspaceId, reading.taken_on, reading.rubric_version);
      // Records means a reading that read any: an empty warehouse reading (nothing synced yet) is not one.
      const records = today && today.counts?.mode !== 'counts' && ((today.counts?.deals ?? 0) > 0 || (today.counts?.companies ?? 0) > 0);
      replacesRecords = Boolean(records);
    } catch { /* no way to tell: keep it as before */ }
  }
  if (replacesRecords) {
    readings.reason = 'Today\'s reading came from the records your agent sent, which carry more than counts, so it stays and this count run is not kept.';
  } else {
    try {
      await store.saveReading(supabase, workspaceId, reading);
      readings.kept = true;
    } catch (e) {
      readings.reason = 'This reading could not be kept, so the next run will not be able to compare against it.';
    }
  }
  try {
    readings.past = (await store.listReadings(supabase, workspaceId, { limit: 12 })).map(r => ({ taken_on: r.taken_on, rubric_version: r.rubric_version, scorecard: r.scorecard }));
  } catch { /* the trend is optional */ }
  audit.readings = readings;
  return withCriteria(audit);
}

/**
 * Record the people's answers to the interview, then run the audit again with them (GET-1671).
 * answers: [{ question_id, choice, text?, by? }]. Every answer must name a question this audit asks
 * and one of its choices; nothing is kept unless all are valid. An answer that defines something
 * (exit criteria, the pipeline review, handoffs) goes to the GTM Brain as a suggested update, which an
 * admin accepts or dismisses. Returns { status, body }.
 */
export async function answerGtmAudit(supabase, workspaceId, input, {
  scope = {}, now = Date.now(), load = null, store = DEFAULT_STORE,
  save = null, propose = null,
} = {}) {
  load ??= auditSnapshotLoader({ warehouse: store.loadWarehouse ?? loadWarehouseSnapshot, kept: store.latestKeptSnapshot ?? latestKeptSnapshot });
  const answers = Array.isArray(input?.answers) ? input.answers : null;
  if (!answers?.length) return { status: 400, body: { error: 'answers_required' } };
  if (answers.length > 20) return { status: 400, body: { error: 'too_many_answers', max: 20 } };
  const snapshot = await load(supabase, workspaceId, { scope, now });
  // The workspace's Metrics settings (quiet_after_days, GET-1826). Never fails: no file is the defaults.
  snapshot.metric_settings ??= await (store.loadMetricSettings ?? loadMetricSettings)(supabase, workspaceId);
  const before = await (store.loadAnswers ?? (async () => []))(supabase, workspaceId, { now }).catch(() => []);
  const { interview, questionFor } = interviewAudit(snapshot, before, { now });
  if (interview.next_round == null) return { status: 409, body: { error: 'interview_finished', detail: `All ${interview.rounds.max} rounds are done. What is still open is in unknowns.` } };
  const errors = answers.map(a => ({ question_id: a?.question_id ?? null, error: answerError(a, questionFor(a?.question_id)) })).filter(e => e.error);
  if (errors.length) return { status: 400, body: { error: 'invalid_answers', errors, valid: interview.questions.map(q => ({ id: q.id, choices: q.choices })) } };

  const clean = answers.map(a => ({ question_id: a.question_id, choice: a.choice, text: a.text ? String(a.text).slice(0, 2000) : null, by: a.by ? String(a.by).slice(0, 120) : null, round: interview.next_round }));
  await (save ?? saveAnswers)(supabase, workspaceId, clean, { now, rubricVersion: RUBRIC_VERSION });

  const full = input?.full === true;
  const audit = await runGtmAudit(supabase, workspaceId, { scope, now, criteria: full, load: async () => snapshot, store: { ...store, loadAnswers: async () => [...clean.map(a => ({ ...a, at: new Date(now).toISOString() })), ...before] } });
  const asked = new Set(clean.map(a => a.question_id));
  const proposed = [];
  for (const p of audit.interview?.brain_proposals ?? []) {
    if (!asked.has(p.question_id) || !propose) continue;
    try { await propose(p); proposed.push({ path: p.path, block: p.block }); } catch { /* a proposal never fails the answers */ }
  }
  if (full) return { status: 200, body: { kept: clean.length, round: interview.next_round, brain_proposed: proposed, ...audit } };
  // An answer round changes the interview and the scorecard, not the records: those, not the whole register
  // and the ICP criteria again (GET-1778). full: true answers with everything.
  const { rubric_version, snapshot: read, scorecard, interview: next, since_last_reading = null, not_yet_checked, readings } = audit;
  return {
    status: 200,
    body: {
      kept: clean.length, round: interview.next_round, brain_proposed: proposed,
      rubric_version, snapshot: read, scorecard, interview: next, since_last_reading, not_yet_checked,
      readings: readings ? { kept: readings.kept, ...(readings.reason ? { reason: readings.reason } : {}) } : undefined,
      full_audit: 'Every check with its records and the ICP criteria: metrics { kind: "audit" }.',
    },
  };
}

/**
 * The audit on records the user's own agent read through its CRM connector (GET-1677, records mode).
 * input: { snapshot } (agentSnapshot.mjs documents the shape). Validates and strips the snapshot, keeps
 * it, then runs the full audit on it: reading, comparison, interview and scorecard. Keeping the snapshot
 * never fails the audit; the answer says whether it was kept. Returns { status, body }.
 *
 * Count mode (input.counts: per-check totals and sample ids from CRM filter queries) is the next step of
 * the ladder and is refused here with 501 until it exists.
 */
export async function runAgentAudit(supabase, workspaceId, input, { now = Date.now(), store = DEFAULT_STORE } = {}) {
  const counted = input?.counts != null && input?.snapshot == null;
  const v = counted ? validateCounts(input.counts, { now }) : validateAgentSnapshot(input?.snapshot, { now });
  if (!v.ok) return { status: v.status, body: v.body };
  const snapshot = v.snapshot;
  try {
    snapshot.icp = { ...(await (store.workspaceIcp ?? workspaceIcp)(supabase, workspaceId)), scored: false };
  } catch { /* the ICP check says not assessed */ }

  const kept = counted
    ? { kept: false, counts: { checks: Object.keys(snapshot.checks).length } }
    : { kept: false, counts: snapshotCounts(snapshot), stripped_fields: v.stripped_fields };
  try {
    kept.id = await (store.keepSnapshot ?? keepSnapshot)(supabase, workspaceId, snapshot, { now, rubricVersion: RUBRIC_VERSION });
    kept.kept = Boolean(kept.id);
  } catch {
    kept.reason = 'The snapshot could not be kept, so a re-run will need the agent to send it again.';
  }
  const run = kept.id ? { ...snapshot, kept_snapshot_id: kept.id } : snapshot;
  const audit = await runGtmAudit(supabase, workspaceId, { now, load: async () => run, store });
  return { status: 200, body: { kept_snapshot: kept, ...audit } };
}

/**
 * The fix-first roadmap and its one-page readout (GET-1672): the audit report and the roadmap report the
 * agent draws. Offered once Root has the CRM's records (roadmapGate, GET-1777: an audit reading is enough,
 * no Brain and no sync needed); before that it says what is missing and how to get it. Otherwise it runs the
 * audit (the warehouse, or the snapshot the user's agent sent last), builds the roadmap from its
 * findings, the Brain's gaps and what could not be measured, keeps it on the day's reading and says
 * which fixes the team has closed since the last one. Returns { status, body }.
 *
 * setup: whoami's setup block (loadWhoamiSetup), for the gate and the Brain's gaps.
 */
export async function runGtmRoadmap(supabase, workspaceId, { setup = {}, scope = {}, now = Date.now(), load = null, store = DEFAULT_STORE } = {}) {
  const gate = roadmapGate(setup);
  if (!gate.ready) {
    return { status: 200, body: { ready: false, missing: gate.missing, detail: 'The roadmap is built on the audit: run it first (through your own CRM connector, nothing needs connecting to Root), then ask again.' } };
  }
  load ??= auditSnapshotLoader({ warehouse: store.loadWarehouse ?? loadWarehouseSnapshot, kept: store.latestKeptSnapshot ?? latestKeptSnapshot });
  const audit = await runGtmAudit(supabase, workspaceId, { scope, now, load, store });
  const roadmap = buildRoadmap(audit, { brain: { has_icp: setup.has_icp ?? null } });
  const reading = readingFromAudit(audit, { now });
  const kept = { kept: false };
  try {
    roadmap.since_last_roadmap = compareRoadmaps(roadmap, await store.lastRoadmapBefore(supabase, workspaceId, reading.taken_on));
  } catch { roadmap.since_last_roadmap = null; }
  roadmap.readout = buildReadout(audit, roadmap);
  if (audit.readings?.kept) {
    try { await store.saveRoadmap(supabase, workspaceId, reading, roadmapForReading(roadmap)); kept.kept = true; }
    catch { kept.reason = 'This roadmap could not be kept, so the next one will not say what was closed since.'; }
  } else kept.reason = 'The audit reading was not kept, so neither is the roadmap.';
  // A kept run lands in the GTM Brain too (GET-1884): brain/audits/<day>.md, so every agent reads it.
  if (kept.kept && store.writeAuditToBrain) {
    kept.brain = await store.writeAuditToBrain(supabase, workspaceId, roadmap.readout, { day: reading.taken_on, rubricVersion: audit.rubric_version });
  }
  return {
    status: 200,
    body: {
      ready: true,
      ...roadmap,
      kept,
      based_on: { rubric_version: audit.rubric_version, snapshot: audit.snapshot, scorecard: audit.scorecard, since_last_reading: audit.since_last_reading ?? null },
    },
  };
}

/** The count-mode plan for this CRM (GET-1677): the queries per check, never the thresholds. */
export function auditCountPlan({ crm = 'hubspot', now = Date.now(), settings = null } = {}) {
  const c = String(crm).toLowerCase();
  if (!COUNT_CRMS.includes(c)) return { status: 400, body: { error: 'unknown_crm', valid: [...COUNT_CRMS] } };
  return { status: 200, body: countPlan(RULES, { crm: c, now, settings }) };
}
