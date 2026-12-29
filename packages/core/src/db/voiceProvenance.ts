// Voice provenance & theme hydration DB helpers (GET-1972, GET-1973).
// Lives in packages/core/src/db/ so apps/api stays a thin HTTP shell and never issues raw Supabase queries.
import type { SupabaseClient } from '@supabase/supabase-js';

const CHUNK = 200;

export interface ClaimProvenanceRow {
  id: string;
  source: string | null;
  source_ref: string | null;
  epistemic_class: string | null;
  freshness: string | null;
  metadata: Record<string, unknown>;
}

const GENERIC_SOURCES = new Set(['signal_extraction', 'engine_v2', 'call', 'meeting', 'note', 'system', 'root']);

function sourceFromRef(ref: string | null | undefined): string | null {
  if (!ref) return null;
  const m = String(ref).trim().match(/^source:\/\/([a-z0-9_-]+)\//i);
  return m ? m[1].toLowerCase() : null;
}

/**
 * Hydrate provenance for a list of note claims (chunked, schema-safe).
 * `public.claims` has no `source` column — source/source_ref come from `observations`
 * via `supporting_observation_ids`, falling back to `value.metadata.source` and `source://<provider>/...`.
 */
export async function loadClaimProvenance(
  supabase: SupabaseClient,
  workspaceId: string,
  claimIds: string[],
): Promise<Map<string, ClaimProvenanceRow>> {
  const out = new Map<string, ClaimProvenanceRow>();
  const uniqueIds = [...new Set(claimIds.filter(Boolean))];
  if (!uniqueIds.length) return out;

  const claims: Array<{
    id: string;
    epistemic_class: string | null;
    freshness: string | null;
    value: Record<string, unknown> | null;
    supporting_observation_ids: string[] | null;
  }> = [];

  for (let i = 0; i < uniqueIds.length; i += CHUNK) {
    const batch = uniqueIds.slice(i, i + CHUNK);
    const { data, error } = await supabase
      .from('claims')
      .select('id, epistemic_class, freshness, value, supporting_observation_ids')
      .eq('workspace_id', workspaceId)
      .in('id', batch);
    if (error) {
      console.warn('[voiceProvenance] loadClaimProvenance claims query failed:', error.message);
      continue;
    }
    for (const row of data ?? []) claims.push(row as (typeof claims)[number]);
  }

  // Resolve source + source_ref from supporting observations (first supporting observation per claim)
  const obsIds = [
    ...new Set(
      claims.flatMap((c) =>
        Array.isArray(c.supporting_observation_ids) ? c.supporting_observation_ids.slice(0, 1) : [],
      ),
    ),
  ];
  const obsById = new Map<string, { source: string | null; source_ref: string | null }>();
  for (let i = 0; i < obsIds.length; i += CHUNK) {
    const batch = obsIds.slice(i, i + CHUNK);
    const { data, error } = await supabase
      .from('observations')
      .select('id, source, source_ref')
      .eq('workspace_id', workspaceId)
      .in('id', batch);
    if (error) {
      console.warn('[voiceProvenance] loadClaimProvenance observations query failed:', error.message);
      continue;
    }
    for (const o of data ?? []) {
      obsById.set(String(o.id), {
        source: typeof o.source === 'string' ? o.source : null,
        source_ref: typeof o.source_ref === 'string' ? o.source_ref : null,
      });
    }
  }

  for (const c of claims) {
    const val = c.value && typeof c.value === 'object' ? c.value : {};
    const meta = val.metadata && typeof val.metadata === 'object' ? (val.metadata as Record<string, unknown>) : {};
    const firstObsId = Array.isArray(c.supporting_observation_ids) ? c.supporting_observation_ids[0] : null;
    const obs = firstObsId ? obsById.get(firstObsId) : null;
    const sourceRef =
      obs?.source_ref ??
      (typeof meta.source_ref === 'string' ? meta.source_ref : null) ??
      (typeof val.source_ref === 'string' ? val.source_ref : null);
    const rawSource =
      obs?.source ??
      (typeof meta.source === 'string' ? meta.source : null) ??
      (typeof val.source === 'string' ? val.source : null);
    const refProvider = sourceFromRef(sourceRef);
    const resolvedSource =
      rawSource && !GENERIC_SOURCES.has(rawSource.trim().toLowerCase())
        ? rawSource
        : (refProvider ?? rawSource ?? null);
    out.set(c.id, {
      id: c.id,
      source: resolvedSource,
      source_ref: sourceRef,
      epistemic_class: c.epistemic_class ?? null,
      freshness: c.freshness ?? null,
      metadata: meta,
    });
  }

  return out;
}

/**
 * Load active (non-retired) ARR / deal value per entity (chunked, `invalid_at IS NULL`).
 */
export async function loadActiveEntityArr(
  supabase: SupabaseClient,
  workspaceId: string,
  entityIds: string[],
): Promise<Map<string, number>> {
  const arrByEntity = new Map<string, number>();
  const uniqueIds = [...new Set(entityIds.filter(Boolean))];
  if (!uniqueIds.length) return arrByEntity;

  for (let i = 0; i < uniqueIds.length; i += CHUNK) {
    const batch = uniqueIds.slice(i, i + CHUNK);
    const { data, error } = await supabase
      .from('claims')
      .select('entity_id, property, value')
      .eq('workspace_id', workspaceId)
      .is('invalid_at', null)
      .in('entity_id', batch)
      .in('property', ['arr', 'annual_revenue', 'deal_value']);
    if (error) {
      console.warn('[voiceProvenance] loadActiveEntityArr failed:', error.message);
      continue;
    }
    for (const r of data ?? []) {
      const raw = typeof r.value === 'object' && r.value !== null ? (r.value as Record<string, unknown>).value ?? r.value : r.value;
      const num = Number(String(raw ?? '').replace(/[^0-9.-]/g, '')) || 0;
      if (num > (arrByEntity.get(r.entity_id) ?? 0)) arrByEntity.set(r.entity_id, num);
    }
  }
  return arrByEntity;
}

/** Load live voice_themes and voice_evidence rows for a workspace. */
export async function loadVoiceTables(supabase: SupabaseClient, workspaceId: string) {
  const [themesRes, evRes] = await Promise.all([
    supabase
      .from('voice_themes')
      .select('*')
      .eq('workspace_id', workspaceId)
      .order('sum_arr', { ascending: false })
      .order('updated_at', { ascending: false })
      .limit(50),
    supabase
      .from('voice_evidence')
      .select('*')
      .eq('workspace_id', workspaceId)
      .order('occurred_at', { ascending: false })
      .limit(300),
  ]);
  return {
    themes: themesRes.data ?? [],
    evidence: evRes.data ?? [],
    error: themesRes.error || evRes.error || null,
  };
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isMissingMetadataColError(error: { code?: string; message?: string } | null): boolean {
  if (!error) return false;
  return (
    error.code === '42703' ||
    error.code === 'PGRST204' ||
    /column .*metadata.* does not exist/i.test(error.message ?? '')
  );
}

/** Load one live note claim (`property LIKE 'note.%'` and `invalid_at IS NULL`) for provenance mutation. */
export async function loadLiveNoteClaim(supabase: SupabaseClient, workspaceId: string, claimId: string) {
  if (!UUID_RE.test(claimId)) return null;
  const { data, error } = await supabase
    .from('claims')
    .select('id, entity_id, property, epistemic_class, value')
    .eq('workspace_id', workspaceId)
    .eq('id', claimId)
    .like('property', 'note.%')
    .is('invalid_at', null)
    .maybeSingle();
  if (error) {
    if (error.code === '22P02') return null;
    throw error;
  }
  return data ?? null;
}

/** Update a live note claim's value (and optional epistemic_class). */
export async function updateLiveNoteClaim(
  supabase: SupabaseClient,
  workspaceId: string,
  claimId: string,
  patch: { value: Record<string, unknown>; epistemic_class?: string },
) {
  const payload: Record<string, unknown> = { value: patch.value };
  if (patch.epistemic_class) payload.epistemic_class = patch.epistemic_class;
  const { error } = await supabase
    .from('claims')
    .update(payload)
    .eq('workspace_id', workspaceId)
    .eq('id', claimId)
    .like('property', 'note.%')
    .is('invalid_at', null);
  if (error) throw error;
}

/** Load one voice_evidence row for provenance mutation. */
export async function loadVoiceEvidenceRow(supabase: SupabaseClient, workspaceId: string, evidenceId: string) {
  if (!UUID_RE.test(evidenceId)) return null;
  const { data, error } = await supabase
    .from('voice_evidence')
    .select('id, entity_id, contact_entity_id, is_internal, category_tag, metadata')
    .eq('workspace_id', workspaceId)
    .eq('id', evidenceId)
    .maybeSingle();
  if (error) {
    if (error.code === '22P02') return null;
    // Graceful fallback if metadata migration has not been applied yet
    if (isMissingMetadataColError(error)) {
      const { data: legacy, error: lErr } = await supabase
        .from('voice_evidence')
        .select('id, entity_id, contact_entity_id, is_internal, category_tag')
        .eq('workspace_id', workspaceId)
        .eq('id', evidenceId)
        .maybeSingle();
      if (lErr) throw lErr;
      return legacy ? { ...legacy, metadata: null, missingMetadataColumn: true } : null;
    }
    throw error;
  }
  return data ? { ...data, missingMetadataColumn: false } : null;
}

/** Persist metadata (and optional category_tag) on a voice_evidence row. Never fakes success if column is absent. */
export async function updateVoiceEvidenceProvenance(
  supabase: SupabaseClient,
  workspaceId: string,
  evidenceId: string,
  patch: { metadata: Record<string, unknown>; category_tag?: string },
): Promise<{ ok: boolean; missingMetadataColumn?: boolean }> {
  const payload: Record<string, unknown> = { metadata: patch.metadata };
  if (patch.category_tag) payload.category_tag = patch.category_tag;
  const { error } = await supabase
    .from('voice_evidence')
    .update(payload)
    .eq('workspace_id', workspaceId)
    .eq('id', evidenceId);
  if (error) {
    if (isMissingMetadataColError(error)) {
      return { ok: false, missingMetadataColumn: true };
    }
    throw error;
  }
  return { ok: true };
}
