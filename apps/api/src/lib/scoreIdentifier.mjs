import { resolveFocus, listSignals, scoreAndStake, buildEntityFeatures } from '@useroothq/core';
import { scoreByLayer, scoreToPrediction } from '@useroothq/core/features';
import { icpFit, fetchIntentByEntity, fetchIcpLayers, shapeLayeredResult } from './icpFit.mjs';

// The scoring atom behind the public `score` verb (POST /v2/score, MCP `score`)
// AND the batch external-list path (attach_list). One identifier in — a lean
// judgment out, plus the icp_fit prediction staked into the graph so agents read
// the same number through get_context / query. Deliberately leaner than
// assembleContext: a sheet cell wants {fit, tier, intent, band}, not the whole
// account.
//
// Read-mostly by design. The evolving score is re-computed in place by the
// worker (scoreEntities every 10m, rescore on model change). This verb only
// BOOTSTRAP-stakes: if a known entity carries scoreable claims but was never
// scored, we stake once on demand so the sheet gets a number now instead of
// waiting for the next cron. It never re-stakes an already-scored entity — that
// would churn duplicate predictions on every weekly refresh.
//
// Returns one of:
//   { resolved:false, reason:'unknown_identifier' }        — not in the graph; enrich first
//   { resolved:false, reason:'ambiguous', candidates }     — a name matched several people
//   { resolved:true, scored:false, reason:'awaiting_enrichment', entity_id }  — nothing resolvable yet
//   { resolved:true, scored:false, reason:'partial', entity_id, layered:{...} } — Fit/Pain resolved live, not staked; carries the enrichment worklist
//   { resolved:true, scored:true, entity_id, icp:{...}, intent:{...}, layered:{...} }
export async function scoreIdentifier(supabase, workspaceId, identifier, { intent, attributes, stake = true } = {}) {
  const focus = String(identifier ?? '').trim();
  const attrs = normalizeScoreAttributes(attributes);

  // No identifier at all: if the caller passed the lead's attributes (a cold list
  // not in Root), score them inline; otherwise there's nothing to score.
  if (!focus) {
    if (attrs) return await scoreInline(supabase, workspaceId, attrs);
    return { resolved: false, reason: 'identifier_required' };
  }

  const resolution = await resolveFocus(supabase, workspaceId, focus);
  if (resolution.status === 'not_found') {
    // A COLD LEAD not yet in Root. If the caller passed its attributes (title,
    // company, keywords from LinkedIn), score them statelessly — no entity, no
    // write — so triage works before you decide to bring the account in. Without
    // attributes we genuinely can't score an identifier we've never seen.
    if (attrs) return await scoreInline(supabase, workspaceId, attrs);
    return { resolved: false, reason: 'unknown_identifier' };
  }
  if (resolution.status === 'ambiguous') {
    return { resolved: false, reason: 'ambiguous', candidates: resolution.candidates };
  }

  const entityId = resolution.entity_id;

  // Bootstrap-stake a known-but-unscored entity so the caller gets a live number
  // now. scoreAndStake itself gates on scoreable features + internal-team, so a
  // hollow 0 is never staked — it returns null and we fall through.
  const signals = await listSignals(supabase, workspaceId, { activeOnly: true });
  let icp = await icpFit(supabase, workspaceId, entityId);
  if (!icp && signals.length && stake) {
    try { await scoreAndStake(supabase, workspaceId, entityId, signals); }
    catch (err) { console.warn('[SCORE_IDENTIFIER] stake', entityId, err.message); }
    icp = await icpFit(supabase, workspaceId, entityId);
  }

  if (!icp) {
    // Too thin to STAKE (protects calibration) — but a lead with keywords, a company,
    // or a location can still resolve Fit/Pain. Compute the layered read LIVE (without
    // staking) so the caller gets a partial hypothesis + the enrichment worklist,
    // never a dead blank. Fit resolved → "partial"; nothing resolved → still awaiting.
    let layered = null;
    if (signals.length) {
      const built = await buildEntityFeatures(supabase, workspaceId, entityId);
      if (built) layered = shapeLayeredResult(scoreByLayer(built.features, signals));
    }
    const anyKnown = layered && Object.keys(layered.layers).length > 0;
    return {
      resolved: true,
      scored: false,
      reason: anyKnown ? 'partial' : 'awaiting_enrichment',
      entity_id: entityId,
      ...(layered ? { layered } : {}),
    };
  }

  const intentMap = await fetchIntentByEntity(supabase, workspaceId, [entityId]);
  const it = intentMap.get(entityId) || { score: 0, band: 'Dormant' };

  // The layered breakdown (Fit · Pain · Intent · Ability + Priority) + the
  // enrichment worklist, when the account has been scored under the layered model.
  const layered = await fetchIcpLayers(supabase, workspaceId, entityId);

  return {
    resolved: true,
    scored: true,
    entity_id: entityId,
    icp: {
      score: icp.score,          // 0–100 ICP fit (flat — back-compat)
      fit: icp.fit,              // boolean: score >= 70
      tier: icp.tier,            // tier_1 | tier_2 | tier_3 | not_icp — drives the play
      reason: icp.reason,        // which signals fired
      scored_at: icp.scored_at,
    },
    intent: {
      score: it.score,           // 0–100 decaying intent
      band: it.band,             // Red-hot | Hot | Warm | Aware | Dormant
    },
    // Present once the account is scored under the layered model:
    //   { priority, band, layers:{fit,pain,intent,ability}, missing:[...], play }
    // A layer absent from `layers` (and listed in `missing`) is UNKNOWN, not 0 —
    // the agent should enrich it before treating the account as fully judged.
    ...(layered ? { layered } : {}),
  };
}

// Normalize inline lead attributes (a cold list not yet in Root) into the feature
// map the scorer reads. Friendly aliases; `headline` feeds keyword matching so a
// raw LinkedIn headline can fire keyword-based Pain / exclusion signals.
export function normalizeScoreAttributes(a) {
  if (!a || typeof a !== 'object') return null;
  const f = {};
  const set = (k, v) => { if (v != null && v !== '') f[k] = v; };
  set('job_title', a.job_title ?? a.title);
  set('seniority', a.seniority);
  set('industry', a.industry);
  set('employee_count', a.employee_count ?? a.company_size ?? a.size);
  set('company_type', a.company_type ?? a.type);
  set('location', a.location ?? a.country);
  // The country rule reads `country` (GET-1549): filed only under location, no cold lead's
  // country ever reached it, so region counted for nothing.
  set('country', a.country ?? a.hq_country);
  const kw = a.keywords ?? a.headline;
  if (Array.isArray(kw)) { if (kw.length) f.keywords = kw; }
  else if (typeof kw === 'string' && kw.trim()) f.keywords = kw;
  // Pass through any signal.* / exclusion.* the caller already computed.
  for (const [k, v] of Object.entries(a)) {
    if ((k.startsWith('signal.') || k.startsWith('exclusion.')) && v != null) f[k] = v;
  }
  return Object.keys(f).length ? f : null;
}

// PURE: score a feature map against a PRELOADED signal set — no DB. This is the
// atom both inline paths share, so a 1000-lead batch loads the model once and does
// the rest in memory. Returns the flat icp + layered read + worklist, flagged
// source:'inline' / persisted:false so callers know it isn't in the graph.
export function scoreFeaturesInline(features, signals) {
  if (!features) return { resolved: true, scored: false, source: 'inline', reason: 'no_attributes' };
  if (!signals || !signals.length) return { resolved: true, scored: false, source: 'inline', reason: 'no_model' };
  const flat = scoreToPrediction(features, signals);
  const layered = shapeLayeredResult(scoreByLayer(features, signals));
  return {
    resolved: true,
    scored: true,
    source: 'inline',          // computed from the passed attributes
    persisted: false,          // NOT written to the graph — cold triage only
    icp: { score: flat.score, fit: flat.fit, tier: flat.tier, reason: flat.reason, ...(flat.segment ? { segment: flat.segment, segment_label: flat.segmentLabel } : {}) },
    intent: { score: 0, band: 'Dormant' },   // no behavioural history for a cold lead
    layered,
  };
}

// Single cold lead — load the model, score its attributes inline.
async function scoreInline(supabase, workspaceId, features) {
  const signals = await listSignals(supabase, workspaceId, { activeOnly: true });
  return scoreFeaturesInline(features, signals);
}

// BATCH cold leads — load the model ONCE, score N leads purely in memory. Built to
// be called by an EXTERNAL lead list (hundreds–thousands): nothing is written, no
// entity is created. Each lead is an attributes object (or { ref?, attributes }) —
// `ref` (or `id`) is echoed back so the caller can match results to rows.
export async function scoreLeadsInline(supabase, workspaceId, leads) {
  const signals = await listSignals(supabase, workspaceId, { activeOnly: true });
  return leads.map((lead) => {
    const ref = lead && (lead.ref ?? lead.id ?? null);
    const raw = lead && typeof lead === 'object' && lead.attributes ? lead.attributes : lead;
    const features = normalizeScoreAttributes(raw);
    const r = scoreFeaturesInline(features, signals);
    return ref != null ? { ref, ...r } : r;
  });
}
