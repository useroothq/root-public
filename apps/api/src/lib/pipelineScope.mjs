// Which deals belong in "the pipeline".
//
// A CRM is allowed more than one pipeline, and a real one has them: a Sales pipeline and an
// Expansion pipeline, each with its own stages, and stage labels that repeat across the two
// ("Prospecting/Lead" is the first step of both). Any statistic that ranks stages or counts
// movement through them is only true of ONE pipeline's deals, so pooling every deal's walk
// merges two funnels into one that nobody runs. The workspace names its primary pipeline
// (crm_sync_configs.primary_pipeline_ref, the CRM's own id, the literal `default` on HubSpot)
// and readers narrow to it with the rule below. Pure functions, so the rule can be tested
// without a database, and so the report and any later reader apply the same one.

/**
 * The smallest population a rate is reported from as a pattern. Below this a percentage is
 * arithmetic on anecdotes, and the report says so beside the number rather than presenting
 * it as a finding. The same threshold as PIPELINE_STATS_MIN_SAMPLE in @useroothq/core
 * (db/pipelineStageStats.ts), kept in step by a test rather than an import.
 */
export const MIN_SAMPLE = 8;

/**
 * An observation's value as a trimmed string, or null. The sync writes the bare string and
 * older rows may wrap it in `{ value }`; a display name can arrive with stray whitespace,
 * and an id is trimmed the same way so the comparison never depends on it.
 */
function valueOf(o) {
  const v = typeof o?.value === 'string' ? o.value : (o?.value?.value ?? null);
  if (v == null) return null;
  const s = String(v).trim();
  return s || null;
}

/**
 * The latest `pipeline_id` per deal, from its state observations.
 *
 * A re-sync writes the property again on every run, and a rep can move a deal between
 * pipelines in the CRM, so the newest observation is the one that is true now. The rows are
 * usually read oldest first, but the order is not relied on: a later timestamp wins, and a
 * tie falls to the later row, which is the order the sync wrote them in.
 *
 * @param {Array<{entity_id: string, value: any, observed_at?: string, created_at?: string}>} pipelineObs
 * @returns {Map<string, string>} deal entity id to the CRM's pipeline id
 */
export function latestPipelineIdByDeal(pipelineObs) {
  const seenAt = new Map();
  const out = new Map();
  for (const o of pipelineObs ?? []) {
    const id = valueOf(o);
    if (!id || !o.entity_id) continue;
    const raw = new Date(o.observed_at ?? o.created_at ?? 0).getTime();
    const t = Number.isFinite(raw) ? raw : 0;
    const prev = seenAt.get(o.entity_id);
    if (prev != null && t < prev) continue;
    seenAt.set(o.entity_id, t);
    out.set(o.entity_id, id);
  }
  return out;
}

/**
 * The pipeline the funnel should describe (GET-1822).
 *
 * The recorded primary is the CRM's own marker, and on HubSpot that is the built-in `default`
 * pipeline. A team that built its own pipeline and never used the default has every deal
 * somewhere else, and narrowing to an empty pipeline dropped every deal: the report fell back
 * to the people's stage claims and printed a funnel of contacts. So when no deal sits in the
 * recorded primary but deals do sit in known pipelines, the pipeline with the most deals is the
 * one the team runs (a tie goes to the lower id, so the answer never depends on row order).
 * No recorded primary, or no deal with a known pipeline, leaves the recorded value as it is.
 *
 * @param {Map<string, string>} pipelineIdByDeal deal entity id to the CRM's pipeline id
 * @param {string|null} primaryRef the recorded primary
 * @returns {{ ref: string|null, replaced: boolean }}
 */
export function effectivePipelineRef(pipelineIdByDeal, primaryRef) {
  const ref = typeof primaryRef === 'string' ? primaryRef.trim() : '';
  if (!ref) return { ref: primaryRef ?? null, replaced: false };
  const counts = new Map();
  for (const pid of (pipelineIdByDeal ?? new Map()).values()) {
    const k = String(pid).trim();
    if (k) counts.set(k, (counts.get(k) ?? 0) + 1);
  }
  if (!counts.size || counts.has(ref)) return { ref, replaced: false };
  const [best] = [...counts.entries()].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1));
  return { ref: best[0], replaced: true };
}

/**
 * The stage observations that belong to the primary pipeline.
 *
 * `primaryRef` null (or blank) means the workspace has no recorded primary pipeline, and the
 * observations come back untouched. That is the funnel exactly as it was before pipelines
 * had an identity, and a workspace that has not synced since must read the same as it
 * always did.
 *
 * With a ref, a deal is kept when its pipeline id matches and DROPPED when it carries a
 * different one. A deal with no known pipeline id is KEPT. That is a choice, made on
 * purpose: older deals predate the sync writing `pipeline_id`, the backfill is a one-off
 * run per workspace, and the primary pipeline is by a wide margin where a deal we cannot
 * place actually sits. Dropping the unknowns would empty the funnel on exactly the
 * workspaces with the most history, and report nothing where the truth is "the same funnel
 * as before". The report says out loud that unknown counts as primary.
 *
 * @param {Array<{entity_id: string}>} stageObs        stage observations, deals only
 * @param {Map<string, string>} pipelineIdByDeal       from latestPipelineIdByDeal
 * @param {string|null|undefined} primaryRef          crm_sync_configs.primary_pipeline_ref
 * @returns {Array<{entity_id: string}>}
 */
export function scopeToPipeline(stageObs, pipelineIdByDeal, primaryRef) {
  const ref = typeof primaryRef === 'string' ? primaryRef.trim() : '';
  const rows = stageObs ?? [];
  if (!ref) return rows;
  const known = pipelineIdByDeal ?? new Map();
  return rows.filter((o) => {
    const pid = known.get(o.entity_id);
    return pid == null || String(pid).trim() === ref;
  });
}
