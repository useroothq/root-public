// The team's CRM setup, its "CRM profile" (GET-1381).
//
// Teams use HubSpot differently: several pipelines (new business, renewals, partners), stages renamed
// or added ("Closed - no decision", "Churned"), and their own properties for why a deal was lost or
// who it was lost to. The win/loss workflow has to know which of those count, so this keeps, per
// workspace:
//
//   pipelines   every deal pipeline, whether it counts, and each stage as won, lost or open. Read from
//               HubSpot's own stage metadata (isClosed + probability: 1 is won, 0 is lost), never from
//               a stage's name, which people rename.
//   properties  the deal properties that hold the stated reason (lost, won), the competitor, and a
//               churn reason, custom ones included, found by their name and label.
//
// The sync detects it on every run (it already reads the pipelines and the property list) and keeps
// what it found in `detected`. The agent shows it to the user once and confirms or edits it through
// MCP (workflows, action crm_profile). Until it is confirmed nothing changes: the sync, the memory
// step and the win/loss job behave as before. Once confirmed:
//   - the sync reads the chosen properties too, and files their values as the stated reason and the
//     competitor (rep_stated, like the standard fields); a stage marked won or lost sets the deal's
//     outcome, whatever HubSpot's probability says;
//   - the memory step reads only deals in the pipelines that count, with the stages as confirmed.
//
// Pure helpers, plus the table's read and write. Stored in crm_profiles (2026_11_18_crm_profiles.sql).

const clip = (s, n) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, n);

/** What each kind of property is called, as the agent and the profile say it. */
export const PROFILE_PROPERTY_KINDS = {
  lost_reason: 'Lost reason',
  won_reason: 'Won reason',
  competitor: 'Competitor',
  churn_reason: 'Churn reason',
};

// HubSpot's own reason fields: the sync reads these already, so they lead each list when present.
const STANDARD = { lost_reason: ['closed_lost_reason', 'lost_reason'], won_reason: ['closed_won_reason'] };

const LOOKS = {
  churn_reason: /churn|cancel+ation|cancel_reason|why.*(left|cancel)/i,
  competitor: /competitor|competition|lost[\s_-]*to\b|\bvs\b|alternative[\s_-]*(chosen|picked|vendor)|incumbent/i,
  lost_reason: /\b(lost|loss|lose)\b.*\b(reason|why|cause)|\b(reason|why)\b.*\b(lost|loss)\b|disqualif/i,
  won_reason: /\b(won|win)\b.*\b(reason|why|cause)|\b(reason|why)\b.*\b(won|win)\b/i,
};

/**
 * The kinds a deal property looks like, from its name and label: ['lost_reason'], ['competitor'], or [].
 * A calculated field or HubSpot's own bookkeeping (hs_*) never counts. Pure.
 */
export function propertyKinds(p) {
  if (!p?.name || p.calculated) return [];
  const name = String(p.name);
  if (/^hs_/.test(name)) return [];
  const text = `${name.replace(/_/g, ' ')} ${p.label ?? ''}`;
  const out = [];
  for (const [kind, names] of Object.entries(STANDARD)) if (names.includes(name)) out.push(kind);
  for (const kind of ['churn_reason', 'competitor', 'lost_reason', 'won_reason']) {
    if (out.includes(kind)) continue;
    // A churn field is not also a lost reason; a competitor field is not also a reason.
    if (kind === 'lost_reason' && (out.includes('churn_reason') || out.includes('competitor'))) continue;
    if (LOOKS[kind].test(text)) out.push(kind);
  }
  return out;
}

/** A stage's outcome from HubSpot's flags (CrmPipelineStage isWon / isLost). Pure. */
const stageOutcome = (s) => (s?.isWon ? 'won' : s?.isLost ? 'lost' : 'open');

/**
 * The profile as the CRM shows it, before anyone confirmed it. `pipelines`: CrmPipeline[] (the sync's
 * hubspotPipelineToCrm); `dealProperties`: CrmPropertyDef[]. Every pipeline counts by default. Pure.
 * @param {{ provider?: string, pipelines?: any[], dealProperties?: any[], now?: string }} [opts]
 */
export function detectCrmProfile({ provider = 'hubspot', pipelines = [], dealProperties = [], now = new Date().toISOString() } = {}) {
  const properties = { lost_reason: [], won_reason: [], competitor: [], churn_reason: [] };
  const labels = {};
  for (const p of dealProperties ?? []) {
    const kinds = propertyKinds(p);
    for (const k of kinds) if (!properties[k].includes(p.name)) properties[k].push(p.name);
    if (kinds.length) labels[p.name] = clip(p.label || p.name, 80);
  }
  // The standard fields first, then the team's own.
  for (const [k, names] of Object.entries(STANDARD)) properties[k].sort((a, b) => (names.includes(b) ? 1 : 0) - (names.includes(a) ? 1 : 0));
  return {
    provider,
    pipelines: (pipelines ?? []).map(p => ({
      id: String(p.id), name: clip(p.name, 80) || String(p.id), counts: true,
      stages: (p.stages ?? []).map(s => ({ id: String(s.external_ref ?? s.id), label: clip(s.label, 80), outcome: s.outcome ?? stageOutcome(s) })),
    })),
    properties,
    labels,
    // Every deal property a person could pick instead (not calculated, not HubSpot's bookkeeping).
    all_properties: Object.fromEntries((dealProperties ?? []).filter(p => p?.name && !p.calculated && !/^hs_/.test(p.name))
      .slice(0, 400).map(p => [p.name, clip(p.label || p.name, 80)])),
    detected_at: now,
  };
}

const OUTCOMES = new Set(['won', 'lost', 'open']);

/**
 * A profile as the agent sends it, checked against what the CRM has: only pipelines, stages and
 * properties that exist. -> { profile } or { error } in words. Pure.
 */
export function cleanProfileEdit(edit, detected) {
  if (!edit || typeof edit !== 'object') return { error: 'Pass `profile`: { pipelines?, properties? }.' };
  if (!detected) return { error: 'No CRM profile yet: connect HubSpot and let it sync once, or call crm_profile with refresh.' };
  const out = structuredClone(detected);
  if (Array.isArray(edit.pipelines)) {
    for (const ep of edit.pipelines) {
      const p = out.pipelines.find(x => x.id === String(ep?.id ?? '') || x.name.toLowerCase() === String(ep?.name ?? '').trim().toLowerCase());
      if (!p) return { error: `No pipeline "${ep?.id ?? ep?.name}" in the CRM. The pipelines are: ${out.pipelines.map(x => `${x.name} (${x.id})`).join(', ')}.` };
      if (typeof ep.counts === 'boolean') p.counts = ep.counts;
      for (const es of Array.isArray(ep.stages) ? ep.stages : []) {
        const s = p.stages.find(x => x.id === String(es?.id ?? '') || x.label.toLowerCase() === String(es?.label ?? '').trim().toLowerCase());
        if (!s) return { error: `No stage "${es?.id ?? es?.label}" in ${p.name}. Its stages are: ${p.stages.map(x => `${x.label} (${x.id})`).join(', ')}.` };
        if (!OUTCOMES.has(es.outcome)) return { error: `A stage's outcome is won, lost or open, not "${es.outcome}".` };
        s.outcome = es.outcome;
      }
    }
  }
  if (edit.properties && typeof edit.properties === 'object') {
    const known = new Set([...Object.values(detected.properties ?? {}).flat(), ...Object.keys(detected.all_properties ?? {})]);
    for (const [kind, names] of Object.entries(edit.properties)) {
      if (!(kind in PROFILE_PROPERTY_KINDS)) return { error: `Property kinds are ${Object.keys(PROFILE_PROPERTY_KINDS).join(', ')}, not "${kind}".` };
      const list = (Array.isArray(names) ? names : [names]).map(n => String(n ?? '').trim()).filter(Boolean);
      const unknown = list.filter(n => known.size && !known.has(n));
      if (unknown.length) return { error: `No deal property ${unknown.map(n => `"${n}"`).join(', ')} in the CRM. Pass the property's internal name.` };
      out.properties[kind] = [...new Set(list)].slice(0, 5);
      for (const n of out.properties[kind]) if (!out.labels?.[n] && detected.all_properties?.[n]) out.labels = { ...(out.labels ?? {}), [n]: detected.all_properties[n] };
    }
  }
  if (!out.pipelines.some(p => p.counts)) return { error: 'At least one pipeline has to count.' };
  return { profile: out };
}

/**
 * The confirmed profile kept current with what the CRM shows now: a pipeline or stage added since keeps
 * its detected setting; one removed in the CRM drops out; what was confirmed stays. Pure.
 */
export function mergeProfile(confirmed, detected) {
  if (!confirmed) return detected;
  if (!detected) return confirmed;
  return {
    ...detected,
    pipelines: detected.pipelines.map(dp => {
      const cp = confirmed.pipelines?.find(x => x.id === dp.id);
      if (!cp) return dp;
      return { ...dp, counts: cp.counts, stages: dp.stages.map(ds => ({ ...ds, outcome: cp.stages?.find(x => x.id === ds.id)?.outcome ?? ds.outcome })) };
    }),
    properties: confirmed.properties ?? detected.properties,
    labels: { ...(detected.labels ?? {}), ...(confirmed.labels ?? {}) },
    all_properties: detected.all_properties ?? confirmed.all_properties ?? {},
  };
}

/** Stage id → its confirmed outcome, for the sync and the memory step. Pure. */
export function stageOutcomes(profile) {
  const out = new Map();
  for (const p of profile?.pipelines ?? []) for (const s of p.stages ?? []) out.set(String(s.id), { outcome: s.outcome, pipelineId: p.id, counts: p.counts !== false });
  return out;
}

/** Does a deal in this pipeline count? Unknown pipelines count (a new one before the next sync). Pure. */
export function pipelineCounts(profile, pipelineId) {
  if (!profile || pipelineId == null || pipelineId === '') return true;
  const p = profile.pipelines?.find(x => x.id === String(pipelineId));
  return p ? p.counts !== false : true;
}

/** Every property the profile reads, for the sync's deal read. Pure. */
export function profileDealProperties(profile) {
  return [...new Set(Object.values(profile?.properties ?? {}).flat().filter(Boolean))];
}

/**
 * A deal's stated reason, competitor and churn reason, from its raw CRM properties as the profile
 * names them: the first property with a value, per kind. -> { lost_reason_stated?, won_reason_stated?,
 * competitor_stated?, churn_reason_stated? }. Pure.
 */
export function profileDealFacts(profile, props = {}) {
  const first = (names) => {
    for (const n of names ?? []) {
      const v = props?.[n];
      if (v != null && String(v).trim()) return clip(String(v).replace(/;/g, ', '), 600);
    }
    return null;
  };
  const out = {};
  const lost = first(profile?.properties?.lost_reason);
  const won = first(profile?.properties?.won_reason);
  const comp = first(profile?.properties?.competitor);
  const churn = first(profile?.properties?.churn_reason);
  if (lost) out.lost_reason_stated = lost;
  if (won) out.won_reason_stated = won;
  if (comp) out.competitor_stated = comp;
  if (churn) out.churn_reason_stated = churn;
  return out;
}

/** The profile in words, for the agent to show the user. Pure. */
export function profileText(row) {
  const p = row?.profile;
  if (!p) return 'No CRM profile yet. It is read on the next HubSpot sync, or now with crm_profile and refresh: true.';
  const lines = [
    row.confirmed_at ? `Confirmed ${String(row.confirmed_at).slice(0, 10)}.` : 'Not confirmed yet: show it to the user, then confirm it (set) as is or with their changes. Until then the defaults apply.',
    '', 'Pipelines:',
  ];
  for (const pl of p.pipelines ?? []) {
    lines.push(`• ${pl.name} (id ${pl.id}): ${pl.counts === false ? 'does not count' : 'counts'}`);
    const won = pl.stages.filter(s => s.outcome === 'won').map(s => s.label);
    const lost = pl.stages.filter(s => s.outcome === 'lost').map(s => s.label);
    lines.push(`   won: ${won.join(', ') || 'none'} · lost: ${lost.join(', ') || 'none'} · open: ${pl.stages.filter(s => s.outcome === 'open').length} stages`);
  }
  lines.push('', 'Properties read:');
  for (const [k, label] of Object.entries(PROFILE_PROPERTY_KINDS)) {
    const names = p.properties?.[k] ?? [];
    lines.push(`• ${label}: ${names.length ? names.map(n => `${p.labels?.[n] ?? n} (${n})`).join(', ') : 'none'}`);
  }
  return lines.join('\n');
}

// ── The table ────────────────────────────────────────────────────────────────

const MISSING = new Set(['42P01', 'PGRST205', '42703', 'PGRST204']);

/** The workspace's profile row: { profile, detected, confirmed_at, confirmed_by } or null. Null when the table is missing. */
export async function getCrmProfile(supabase, workspaceId, provider = 'hubspot') {
  const { data, error } = await supabase.from('crm_profiles').select('profile, detected, confirmed_at, confirmed_by, updated_at')
    .eq('workspace_id', workspaceId).eq('provider', provider).maybeSingle();
  if (error) { if (MISSING.has(error.code)) return null; throw new Error(`crm profile read failed: ${error.message}`); }
  return data ?? null;
}

/** The profile the sync and the memory step follow: the confirmed one, or null (the defaults). */
export async function confirmedCrmProfile(supabase, workspaceId, provider = 'hubspot') {
  const row = await getCrmProfile(supabase, workspaceId, provider).catch(() => null);
  return row?.confirmed_at && row.profile ? row.profile : null;
}

/** What the sync found: kept as `detected`; the profile follows it until confirmed, then only gains what is new. */
export async function saveDetectedProfile(supabase, workspaceId, detected) {
  const row = await getCrmProfile(supabase, workspaceId, detected.provider).catch(() => null);
  const profile = row?.confirmed_at ? mergeProfile(row.profile, detected) : detected;
  const { error } = await supabase.from('crm_profiles').upsert({
    workspace_id: workspaceId, provider: detected.provider, detected, profile,
    confirmed_at: row?.confirmed_at ?? null, confirmed_by: row?.confirmed_by ?? null, updated_at: new Date().toISOString(),
  }, { onConflict: 'workspace_id,provider' });
  if (error && !MISSING.has(error.code)) throw new Error(`crm profile write failed: ${error.message}`);
  return profile;
}

/** The agent confirms the profile, as is or edited. -> { row } or { error }. */
export async function confirmCrmProfile(supabase, workspaceId, { edit = null, userId = null, provider = 'hubspot' } = {}) {
  const row = await getCrmProfile(supabase, workspaceId, provider);
  if (!row?.detected) return { error: 'No CRM profile yet: connect HubSpot and let it sync once, or call crm_profile with refresh: true.' };
  const base = mergeProfile(row.confirmed_at ? row.profile : null, row.detected);
  const cleaned = edit ? cleanProfileEdit(edit, base) : { profile: base };
  if (cleaned.error) return { error: cleaned.error };
  const now = new Date().toISOString();
  const { error } = await supabase.from('crm_profiles').update({ profile: cleaned.profile, confirmed_at: now, confirmed_by: userId, updated_at: now })
    .eq('workspace_id', workspaceId).eq('provider', provider);
  if (error) return { error: error.message };
  return { row: { ...row, profile: cleaned.profile, confirmed_at: now, confirmed_by: userId } };
}
