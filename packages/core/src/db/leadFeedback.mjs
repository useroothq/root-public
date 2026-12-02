// A thumb on a lead a Play found (GET-1514).
//
// WHY ri_decisions AND NOT AN OBSERVATION. An observation is a fact about the buyer. A thumb is not
// one: it is a ruling on OUR OWN proposal — the Play said "reach out to this person", and a human
// said yes or no. That is exactly what this table records, which is why it already carries
// `icp_score_at_decision` (the score at the moment the lead was shown, the contrastive signal),
// `rationale` kept apart from `proposal` (icp_check's reason for the fit), `evidence_ids` (the
// buying signals it rested on), and `correction_kind` / `correction_scope` for a no that should
// become a standing rule. Nothing here needed a migration.
//
// A no is worth more than a yes. "CEO at a healthcare company" or "over 200 employees" is a rule
// the next run can act on; a yes only says keep going. So `note` is prompted for on a no and the
// scope defaults to the workspace, because an ICP is not per-Play (GET-1514): the Brain is the one
// source, and two Plays must never disagree about the same buyer. The run id rides along on
// `proposal_ref`, so per-Play precision stays measurable without the ICP itself splitting.

import { proposeDecision, recordVerdict } from './decisions.mjs';

/** The category every lead verdict is filed under, so it never muddles deal attribution. */
export const LEAD_FEEDBACK = 'lead_feedback';

/** One verdict per Play per lead: a second thumb changes the first rather than stacking. */
export const leadDecisionId = (playId, entityId) => `lead:${String(playId ?? 'adhoc')}:${String(entityId)}`;

const clean = (s, n) => { const t = String(s ?? '').replace(/\s+/g, ' ').trim(); return t ? t.slice(0, n) : null; };

/** A Play row, small enough to keep: its own short fields, nothing nested. Pure. */
export function compactRow(row) {
  if (!row || typeof row !== 'object' || Array.isArray(row)) return null;
  const out = {};
  for (const [k, v] of Object.entries(row)) {
    if (Object.keys(out).length >= 16) break;
    if (v == null || v === '' || typeof v === 'object') continue;
    const key = String(k).slice(0, 40);
    out[key] = typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, 200) : v;
  }
  return Object.keys(out).length ? out : null;
}

/**
 * Record that a human kept or dropped a lead a Play found.
 *
 *   verdict  'accepted' (thumbs up) or 'rejected' (thumbs down).
 *   score    unused: the score is the ICP model's, read by proposeDecision at the moment of the
 *            ruling. Kept on a yes too, since (score, verdict) is how a wrong threshold is found.
 *   reason   icp_check's own words for why it fit — the claim the human is ruling on.
 *   note     the human's words for a no ("healthcare", "too big"). The sentence a rule is made of.
 *
 * → the stored row. Throws only if the write fails; a verdict on a lead nobody proposed still
 * records, because a thumb is a fact whatever the surface forgot to do first.
 */
export async function recordLeadVerdict(supabase, workspaceId, {
  entityId, playId = null, runId = null, verdict, score = null, reason = null, note = null,
  signals = [], name = null, surface = 'app', agent = null, row = null,
} = {}) {
  if (!entityId) throw new Error('entity_id_required');
  const kept = verdict === 'accepted' || verdict === true || verdict === 'up';
  const decisionId = leadDecisionId(playId, entityId);
  await proposeDecision(supabase, workspaceId, {
    decision_id: decisionId,
    entity_id: entityId,
    category: LEAD_FEEDBACK,
    action_type: 'lead',
    surface,
    agent,
    // What was proposed, in the words a person would use when they come back to it months later.
    proposal: `Reach out to ${clean(name, 200) ?? 'this lead'}`,
    rationale: clean(reason, 2000),
    evidence_ids: Array.isArray(signals) ? signals : [],
    proposal_ref: clean(runId, 500),
    // No score passed here: proposeDecision takes it from the ICP model itself (icpAtDecisionTime)
    // and keeps the FIRST one, so a re-thumbed lead cannot rewrite the score it was shown with.
    // The lead as the person saw it when they judged it (GET-1519): what a rule is learned from. The
    // fields at the time, not as the record reads months later, because the ruling was on these.
    ...(compactRow(row) ? { payload: { row: compactRow(row) } } : {}),
  });
  return recordVerdict(supabase, workspaceId, decisionId, {
    verdict: kept ? 'accepted' : 'rejected',
    verdict_note: clean(note, 1000),
    // A no is a standing rule about who we sell to, not a one-off skip (GET-1514).
    ...(kept ? {} : { correction_kind: 'rule', correction_scope: 'workspace' }),
  });
}

/**
 * How a Play's leads were received: kept, dropped, and the scores on each side.
 *
 * `enough` is the honest part. Three thumbs-down is not a pattern, and a list that says so is the
 * difference between learning and wrecking an ICP on one bad afternoon. The caller must not propose
 * a change to the Brain while it is false.
 */
export function leadFeedbackStats(rows = [], { floor = 10 } = {}) {
  const kept = [], dropped = [];
  for (const r of rows) {
    if (r?.category !== LEAD_FEEDBACK) continue;
    (r.verdict === 'rejected' ? dropped : r.verdict === 'accepted' ? kept : []).push(r);
  }
  const total = kept.length + dropped.length;
  const scores = (list) => list.map(r => Number(r.icp_score_at_decision)).filter(Number.isFinite);
  const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
  const keptScores = scores(kept), droppedScores = scores(dropped);
  return {
    kept: kept.length,
    dropped: dropped.length,
    total,
    precision: total ? kept.length / total : null,
    mean_score_kept: mean(keptScores),
    mean_score_dropped: mean(droppedScores),
    // The reasons a human gave for a no, which is what a rule gets written from.
    reasons: dropped.map(r => r.verdict_note).filter(Boolean),
    enough: total >= floor,
    floor,
  };
}

// ── For the app's thumbs (GET-1524) ─────────────────────────────────────────

/** The thumbs on some of a Play's leads: Map(entityId -> { verdict: 'up'|'down', note }). Unjudged leads are absent. */
export async function leadVerdictsFor(supabase, workspaceId, playId, entityIds = []) {
  const ids = [...new Set((entityIds ?? []).filter(Boolean).map(String))].slice(0, 500);
  const out = new Map();
  if (!ids.length) return out;
  const { data, error } = await supabase.from('ri_decisions').select('entity_id, verdict, verdict_note')
    .eq('workspace_id', workspaceId).eq('category', LEAD_FEEDBACK).in('decision_id', ids.map((id) => leadDecisionId(playId, id)));
  if (error) throw error;
  for (const r of data ?? []) {
    if (r.verdict === 'accepted') out.set(String(r.entity_id), { verdict: 'up', note: null });
    else if (r.verdict === 'rejected') out.set(String(r.entity_id), { verdict: 'down', note: r.verdict_note ?? null });
  }
  return out;
}

/** Take a thumb back: the lead is unjudged again, so it counts toward neither side. */
export async function clearLeadVerdict(supabase, workspaceId, playId, entityId) {
  const { error } = await supabase.from('ri_decisions')
    .update({ verdict: 'pending', verdict_at: null, verdict_note: null, correction_kind: null, correction_scope: null, updated_at: new Date().toISOString() })
    .eq('workspace_id', workspaceId).eq('decision_id', leadDecisionId(playId, entityId));
  if (error) throw error;
}

/** How one Play's leads were received, for the line above its table. */
export async function playLeadStats(supabase, workspaceId, playId, opts = {}) {
  const { data, error } = await supabase.from('ri_decisions')
    .select('category, verdict, verdict_note, icp_score_at_decision, decision_id')
    .eq('workspace_id', workspaceId).eq('category', LEAD_FEEDBACK).like('decision_id', `lead:${playId}:%`).limit(5000);
  if (error) throw error;
  // memDb (tests) does not filter on like, so the prefix is checked here too.
  return leadFeedbackStats((data ?? []).filter((r) => String(r.decision_id ?? '').startsWith(`lead:${playId}:`)), opts);
}

/** Learn now only every few judgements, not on every click: each pass is a model call. The daily pass catches the rest. Pure. */
export const learnNow = ({ total = 0, floor = 10 } = {}, every = 5) => total >= floor && (total - floor) % every === 0;
