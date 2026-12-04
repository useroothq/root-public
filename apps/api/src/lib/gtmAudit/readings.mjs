// Audit readings (GET-1672): each run is kept, and the next run says what changed.
//
// The comparison is honest by construction:
//   - only the same check at the same version is compared; a check whose version changed is listed as
//     changed definition, never as improved or slipped;
//   - a check that was not assessed on either side is not compared;
//   - "improved" and "slipped" are judged on the colour first, then on the rate, so a 1% wobble inside
//     green is not news.
// The original backlog and new records stay apart because each reading keeps its own counts; adding
// clean records shows as a lower rate with the same number affected, and the comparison says so.

const RAG = { green: 0, yellow: 1, red: 2 };
const RATE_MOVE = 0.02; // a rate change below two points is not called a move

/** A reading as stored: compact, no record content beyond sample ids and names. Pure. */
export function readingFromAudit(audit, { now = Date.now() } = {}) {
  return {
    taken_on: new Date(now).toISOString().slice(0, 10),
    taken_at: new Date(now).toISOString(),
    rubric_version: audit.rubric_version,
    source: audit.snapshot?.source ?? 'warehouse',
    // The kept snapshot this reading read (GET-1677), when an agent sent it.
    ...(audit.snapshot?.kept_snapshot_id ? { snapshot_id: audit.snapshot.kept_snapshot_id } : {}),
    counts: audit.snapshot?.counts ?? {},
    scorecard: (audit.scorecard ?? []).map(a => ({ area: a.area, rag: a.rag, hygiene_score: a.hygiene_score, headline: a.headline })),
    results: (audit.results ?? []).map(r => ({
      id: r.id, version: r.version, status: r.status, eligible: r.eligible, affected: r.affected,
      rate: r.rate, rag: r.rag, samples: (r.samples ?? []).map(s => ({ id: s.id, name: s.name ?? null })),
    })),
  };
}

/** What changed from `previous` to `current` (both readings). Null when there is no previous. Pure. */
export function compareReadings(current, previous) {
  if (!previous) return null;
  const before = new Map((previous.results ?? []).map(r => [r.id, r]));
  const improved = [], slipped = [], changedDefinition = [], newlyAssessed = [];
  for (const r of current.results ?? []) {
    const p = before.get(r.id);
    if (!p) { if (r.status === 'ok') newlyAssessed.push({ id: r.id, rag: r.rag }); continue; }
    if (p.version !== r.version) { changedDefinition.push({ id: r.id, from_version: p.version, to_version: r.version }); continue; }
    if (r.status !== 'ok' || p.status !== 'ok') {
      if (r.status === 'ok' && p.status !== 'ok') newlyAssessed.push({ id: r.id, rag: r.rag });
      continue;
    }
    const row = { id: r.id, from: { rag: p.rag, rate: p.rate, affected: p.affected, eligible: p.eligible }, to: { rag: r.rag, rate: r.rate, affected: r.affected, eligible: r.eligible } };
    const dr = RAG[r.rag] - RAG[p.rag];
    if (dr < 0) improved.push(row);
    else if (dr > 0) slipped.push(row);
    else if (r.rate != null && p.rate != null && Math.abs(r.rate - p.rate) >= RATE_MOVE) (r.rate < p.rate ? improved : slipped).push(row);
  }
  // Fewer affected on the same check is a real fix; a lower rate with the same affected is new clean
  // records diluting it. Say which.
  for (const row of improved) {
    if (row.to.affected >= row.from.affected) row.note = 'The rate fell because more records came in, not because these were fixed.';
  }
  const caveats = [];
  if (previous.rubric_version !== current.rubric_version) {
    caveats.push(`The rubric changed since then (${previous.rubric_version} to ${current.rubric_version}); checks whose definition changed are listed apart and not compared.`);
  }
  if (previous.source !== current.source) caveats.push(`The data came from a different place then (${previous.source}, now ${current.source}).`);
  return {
    previous_taken_at: previous.taken_at,
    summary: `${improved.length} improved, ${slipped.length} slipped`,
    improved, slipped, newly_assessed: newlyAssessed, changed_definition: changedDefinition,
    ...(caveats.length ? { caveat: caveats.join(' ') } : {}),
  };
}

/** The most recent reading taken before today, or null. */
export async function lastReadingBefore(supabase, workspaceId, takenOn) {
  const { data, error } = await supabase.from('gtm_audit_readings')
    .select('taken_on, taken_at, rubric_version, source, counts, scorecard, results')
    .eq('workspace_id', workspaceId).lt('taken_on', takenOn)
    .order('taken_at', { ascending: false }).limit(1);
  if (error) throw error;
  return data?.[0] ?? null;
}

/** The last few readings' scorecards, newest first, for a trend. */
export async function listReadings(supabase, workspaceId, { limit = 12 } = {}) {
  const { data, error } = await supabase.from('gtm_audit_readings')
    .select('taken_on, taken_at, rubric_version, source, scorecard')
    .eq('workspace_id', workspaceId).order('taken_at', { ascending: false }).limit(limit);
  if (error) throw error;
  return data ?? [];
}

/** The reading kept for one day and rubric version, or null: what a later run that day would replace. */
export async function readingOn(supabase, workspaceId, takenOn, rubricVersion) {
  const { data, error } = await supabase.from('gtm_audit_readings')
    .select('taken_on, source, counts')
    .eq('workspace_id', workspaceId).eq('taken_on', takenOn).eq('rubric_version', rubricVersion).limit(1);
  if (error) throw error;
  return data?.[0] ?? null;
}

/** Keep today's reading. One per day and rubric version; a later run the same day replaces it. */
export async function saveReading(supabase, workspaceId, reading) {
  const { error } = await supabase.from('gtm_audit_readings')
    .upsert({ workspace_id: workspaceId, ...reading }, { onConflict: 'workspace_id,taken_on,rubric_version' });
  if (error) throw error;
}

// ── the roadmap (GET-1672): kept on the day's reading ───────────────────────

/** Keep the roadmap on the reading of that day and rubric version (the run just saved it). */
export async function saveRoadmap(supabase, workspaceId, { taken_on, rubric_version }, roadmap) {
  const { error } = await supabase.from('gtm_audit_readings')
    .update({ roadmap }).eq('workspace_id', workspaceId).eq('taken_on', taken_on).eq('rubric_version', rubric_version);
  if (error) throw error;
}

/** The most recent reading before today that carries a roadmap, or null. */
export async function lastRoadmapBefore(supabase, workspaceId, takenOn) {
  const { data, error } = await supabase.from('gtm_audit_readings')
    .select('taken_on, roadmap')
    .eq('workspace_id', workspaceId).lt('taken_on', takenOn).not('roadmap', 'is', null)
    .order('taken_at', { ascending: false }).limit(1);
  if (error) throw error;
  return data?.[0] ?? null;
}
