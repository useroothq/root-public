// Proposed entities (entities.status = 'parked'): third-party companies and people
// mentioned in calls, emails, or notes ("about, not with") that haven't been promoted
// into the active Companies / People lists yet.
//
// Three triage actions:
//   - confirm : promote parked -> active, upsert entity_list_rows, best-effort enrich
//   - merge   : mergeEntities(keep=targetId, drop=parkedId, reason='human_review')
//   - dismiss : archive parked -> archived + record dismissal marker so scans skip it

import {
  assertClaims,
  attributeRelationship,
  markEntityShared,
  mergeEntities,
  upsertIdentifier,
} from '@useroothq/core';
import { normalizeMentionKind } from './mentionExtraction.mjs';

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function unwrapClaimValue(val) {
  if (val == null) return null;
  if (typeof val === 'string' || typeof val === 'number' || typeof val === 'boolean') return val;
  if (typeof val === 'object' && 'value' in val) return val.value;
  return val;
}

function cleanDomain(raw) {
  if (!raw || typeof raw !== 'string') return null;
  const d = raw.trim().toLowerCase().replace(/^https?:\/\//i, '').replace(/^www\./i, '').split('/')[0].trim();
  return d && d.includes('.') ? d : null;
}

function cleanEmail(raw) {
  if (!raw || typeof raw !== 'string') return null;
  const e = raw.trim().toLowerCase();
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e) ? e : null;
}

export function normalizeProposedKey(name) {
  return String(name || '')
    .toLowerCase()
    .replace(/\b(inc|llc|ltd|corp|co|gmbh|ag|sa|bv|plc|technologies|tech|labs|ai|io|hq)\b/g, ' ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

export function formatMentionSource(source, sourceRef) {
  const s = String(source || '').toLowerCase();
  if (s === 'wispr' || String(sourceRef || '').startsWith('wispr')) return 'Wispr';
  if (s.includes('gong') || s.includes('fireflies') || s.includes('fathom') || s.includes('granola') || s.includes('recall') || s.includes('zoom') || s.includes('meet')) return 'Call';
  if (s.includes('gmail') || s.includes('email') || s.includes('outlook')) return 'Email';
  if (s.includes('slack')) return 'Slack';
  if (s.includes('linkedin')) return 'LinkedIn';
  if (!s) return 'Conversation';
  return s.charAt(0).toUpperCase() + s.slice(1).replace(/_/g, ' ');
}

/**
 * List proposed (status='parked') entities for a workspace and type ('company' | 'person'),
 * enriched with their name, domain/email, and third_party_mention provenance.
 * Orphan parked rows with zero name, identifier, and mention claims are omitted.
 */
export async function listProposedEntities(supabase, workspaceId, type, { limit = 100, q = '' } = {}) {
  const capped = Math.min(200, Math.max(1, Number(limit) || 100));
  const { data: ents, error } = await supabase
    .from('entities')
    .select('id, type, status, created_at, updated_at')
    .eq('workspace_id', workspaceId)
    .eq('type', type)
    .eq('status', 'parked')
    .order('created_at', { ascending: false })
    .limit(capped);

  if (error) throw error;
  if (!ents?.length) return { entities: [], total: 0 };

  const ids = ents.map((e) => e.id);
  const [{ data: claims }, { data: idents }] = await Promise.all([
    supabase
      .from('claims')
      .select('id, entity_id, property, value, epistemic_class, valid_from, computed_at')
      .eq('workspace_id', workspaceId)
      .in('entity_id', ids)
      .in('property', [
        'name', 'first_name', 'last_name', 'domain', 'email',
        'job_title', 'title', 'company', 'company_name',
        'lifecycle_stage', 'third_party_mention', 'note',
      ])
      .is('invalid_at', null)
      .order('computed_at', { ascending: false })
      .limit(2000),
    supabase
      .from('entity_identifiers')
      .select('entity_id, kind, value')
      .eq('workspace_id', workspaceId)
      .in('entity_id', ids)
      .eq('status', 'active')
      .limit(1000),
  ]);

  const claimsByEntity = new Map();
  for (const c of claims ?? []) {
    const arr = claimsByEntity.get(c.entity_id) ?? [];
    arr.push(c);
    claimsByEntity.set(c.entity_id, arr);
  }

  const identsByEntity = new Map();
  for (const idRow of idents ?? []) {
    const arr = identsByEntity.get(idRow.entity_id) ?? [];
    arr.push(idRow);
    identsByEntity.set(idRow.entity_id, arr);
  }

  const needle = String(q || '').trim().toLowerCase();
  const out = [];

  for (const ent of ents) {
    const entClaims = claimsByEntity.get(ent.id) ?? [];
    const entIdents = identsByEntity.get(ent.id) ?? [];

    const firstVal = (prop) => {
      const hit = entClaims.find((c) => c.property === prop);
      const v = hit ? unwrapClaimValue(hit.value) : null;
      return typeof v === 'string' && v.trim() ? v.trim() : null;
    };

    const identVal = (kind) => {
      const hit = entIdents.find((i) => i.kind === kind && typeof i.value === 'string' && i.value.trim());
      return hit ? hit.value.trim() : null;
    };

    const rawMentions = entClaims
      .filter((c) => c.property === 'third_party_mention')
      .map((c) => {
        const v = c.value && typeof c.value === 'object' ? c.value : {};
        const m = v.metadata && typeof v.metadata === 'object' ? v.metadata : {};
        const at = c.valid_from || c.computed_at || ent.created_at;
        return {
          id: c.id,
          kind: normalizeMentionKind(m.mention_kind),
          summary: String(v.content || '').trim(),
          quote: String(m.quote || '').trim(),
          mentionedBy: String(m.mentioned_by || '').trim() || null,
          source: m.source || null,
          sourceLabel: formatMentionSource(m.source, m.source_ref),
          sourceRef: m.source_ref || null,
          date: at,
          companyName: m.company_name || v.label || null,
          companyDomain: m.company_domain || null,
          personName: m.person_name || null,
          personEmail: m.person_email || null,
          personTitle: m.person_title || null,
        };
      })
      .sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));

    const latestMention = rawMentions[0] ?? null;

    const firstName = firstVal('first_name');
    const lastName = firstVal('last_name');
    const combinedName = [firstName, lastName].filter(Boolean).join(' ').trim() || null;

    const name =
      firstVal('name') ||
      combinedName ||
      (type === 'person' ? latestMention?.personName : latestMention?.companyName) ||
      null;

    const domain =
      type === 'company'
        ? cleanDomain(identVal('domain') || firstVal('domain') || latestMention?.companyDomain)
        : null;

    const email =
      type === 'person'
        ? cleanEmail(identVal('email') || firstVal('email') || latestMention?.personEmail)
        : null;

    const jobTitle =
      type === 'person'
        ? firstVal('job_title') || firstVal('title') || latestMention?.personTitle || null
        : null;

    const companyName =
      type === 'person'
        ? firstVal('company_name') || firstVal('company') || latestMention?.companyName || null
        : null;

    // Skip dead orphan stubs that carry no usable name, identifier, or mention context.
    if (!name && !domain && !email && rawMentions.length === 0) continue;

    const displayName = name || domain || email || 'Unnamed';

    if (needle) {
      const hay = [
        displayName,
        domain,
        email,
        jobTitle,
        companyName,
        latestMention?.summary,
        latestMention?.quote,
        latestMention?.mentionedBy,
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      if (!hay.includes(needle)) continue;
    }

    out.push({
      id: ent.id,
      type,
      name: displayName,
      domain,
      email,
      jobTitle,
      companyName,
      mentionKind: normalizeMentionKind(latestMention?.kind),
      summary: latestMention?.summary ?? null,
      quote: latestMention?.quote ?? null,
      mentionedBy: latestMention?.mentionedBy ?? null,
      sourceLabel: latestMention?.sourceLabel ?? 'Mention',
      sourceRef: latestMention?.sourceRef ?? null,
      mentionCount: rawMentions.length,
      mentions: rawMentions.slice(0, 5).map(({ id, kind, summary, quote, mentionedBy, sourceLabel, sourceRef, date }) => ({
        id, kind, summary, quote, mentionedBy, sourceLabel, sourceRef, date,
      })),
      createdAt: ent.created_at,
      lastMentionedAt: latestMention?.date ?? ent.created_at,
    });
  }

  out.sort((a, b) => String(b.lastMentionedAt || '').localeCompare(String(a.lastMentionedAt || '')));
  return { entities: out, total: out.length };
}

/**
 * Promote a proposed ('parked') entity to 'active', persist any edited fields,
 * mark attribution/sharing, and immediately upsert its entity_list_rows projection.
 */
export async function confirmProposedEntity(
  supabase,
  workspaceId,
  id,
  expectedType,
  { name, domain, email, jobTitle, actorUserId = null, shared = true, onEnrich = null } = {},
) {
  if (!UUID_RE.test(id)) return { ok: false, status: 400, error: 'invalid_id' };

  const { data: ent, error: entErr } = await supabase
    .from('entities')
    .select('id, workspace_id, type, status')
    .eq('id', id)
    .maybeSingle();

  if (entErr) throw entErr;
  if (!ent || ent.workspace_id !== workspaceId || ent.type !== expectedType) {
    return { ok: false, status: 404, error: 'not_found' };
  }
  if (ent.status === 'active') {
    return { ok: true, id, alreadyActive: true };
  }
  if (ent.status !== 'parked') {
    return { ok: false, status: 409, error: `entity_is_${ent.status}` };
  }

  const now = new Date().toISOString();

  // Read existing claims/identifiers so we know the final name/domain/email for entity_list_rows.
  const [{ data: existingClaims }, { data: existingIdents }] = await Promise.all([
    supabase
      .from('claims')
      .select('id, property, value')
      .eq('workspace_id', workspaceId)
      .eq('entity_id', id)
      .in('property', ['name', 'first_name', 'last_name', 'domain', 'email', 'job_title', 'title', 'lifecycle_stage'])
      .is('invalid_at', null),
    supabase
      .from('entity_identifiers')
      .select('kind, value')
      .eq('workspace_id', workspaceId)
      .eq('entity_id', id)
      .eq('status', 'active'),
  ]);

  const claimStr = (prop) => {
    const row = (existingClaims ?? []).find((c) => c.property === prop);
    const v = row ? unwrapClaimValue(row.value) : null;
    return typeof v === 'string' && v.trim() ? v.trim() : null;
  };
  const identStr = (kind) => {
    const row = (existingIdents ?? []).find((i) => i.kind === kind && typeof i.value === 'string' && i.value.trim());
    return row ? row.value.trim() : null;
  };

  const finalName = (typeof name === 'string' && name.trim())
    ? name.trim()
    : (claimStr('name') || [claimStr('first_name'), claimStr('last_name')].filter(Boolean).join(' ').trim() || null);
  const finalDomain = expectedType === 'company'
    ? cleanDomain(domain !== undefined ? domain : (identStr('domain') || claimStr('domain')))
    : null;
  const finalEmail = expectedType === 'person'
    ? cleanEmail(email !== undefined ? email : (identStr('email') || claimStr('email')))
    : null;
  const finalJobTitle = expectedType === 'person'
    ? ((typeof jobTitle === 'string' && jobTitle.trim()) ? jobTitle.trim() : (claimStr('job_title') || claimStr('title') || null))
    : null;

  // 1. Flip entity status parked -> active.
  const { error: updErr } = await supabase
    .from('entities')
    .update({ status: 'active', updated_at: now })
    .eq('id', id)
    .eq('workspace_id', workspaceId);
  if (updErr) throw updErr;

  // 2. Assert any edited/confirmed core fields and upsert identifiers.
  const toAssert = {};
  if (finalName) {
    toAssert.name = finalName;
    if (expectedType === 'person') {
      const parts = finalName.split(/\s+/);
      toAssert.first_name = parts[0] || finalName;
      if (parts.length > 1) toAssert.last_name = parts.slice(1).join(' ');
    }
  }
  if (finalJobTitle) toAssert.job_title = finalJobTitle;

  if (Object.keys(toAssert).length > 0) {
    await Promise.resolve(assertClaims(supabase, workspaceId, id, { values: toAssert, source: 'manual' })).catch(() => null);
  }
  if (finalDomain) {
    await Promise.resolve(upsertIdentifier(supabase, workspaceId, id, 'domain', finalDomain, 'manual')).catch(() => null);
  }
  if (finalEmail) {
    await Promise.resolve(upsertIdentifier(supabase, workspaceId, id, 'email', finalEmail, 'manual')).catch(() => null);
  }

  // 3. Attribute to confirming user and share into Company Brain when requested.
  if (actorUserId) {
    await Promise.resolve(attributeRelationship(supabase, workspaceId, id, actorUserId)).catch(() => null);
  }
  if (shared) {
    await Promise.resolve(markEntityShared(supabase, workspaceId, id, true)).catch(() => null);
  }

  // 4. Immediately upsert into entity_list_rows so the record shows up in Companies / People right away.
  const listRow = expectedType === 'company'
    ? {
        workspace_id: workspaceId,
        entity_id: id,
        kind: 'account',
        name: finalName || finalDomain || 'Company',
        domain: finalDomain,
        people_count: 0,
        open_deals: 0,
        last_activity_at: now,
      }
    : {
        workspace_id: workspaceId,
        entity_id: id,
        kind: 'person',
        name: finalName || finalEmail || 'Person',
        email: finalEmail,
        job_title: finalJobTitle,
        last_activity_at: now,
      };

  await Promise.resolve(
    supabase
      .from('entity_list_rows')
      .upsert(listRow, { onConflict: 'workspace_id,entity_id' }),
  ).catch(() => null);

  // 5. Optional best-effort enrichment (non-blocking).
  if (typeof onEnrich === 'function') {
    if (expectedType === 'company' && finalDomain) {
      Promise.resolve(onEnrich({ id, domain: finalDomain, name: finalName })).catch(() => {});
    } else if (expectedType === 'person' && finalEmail) {
      Promise.resolve(onEnrich({ id, email: finalEmail, name: finalName })).catch(() => {});
    }
  }

  return {
    ok: true,
    id,
    type: expectedType,
    name: finalName,
    domain: finalDomain,
    email: finalEmail,
  };
}

/**
 * Merge a proposed ('parked') entity into an existing active entity of the same type.
 * Transfers all claims, mentions, identifiers, observations, and relationships via core mergeEntities.
 */
export async function mergeProposedEntity(
  supabase,
  workspaceId,
  id,
  targetId,
  expectedType,
  { actorUserId = null, mergeFn = mergeEntities } = {},
) {
  if (!UUID_RE.test(id) || !UUID_RE.test(String(targetId || ''))) {
    return { ok: false, status: 400, error: 'invalid_id' };
  }
  if (id === targetId) {
    return { ok: false, status: 400, error: 'cannot_merge_into_self' };
  }

  const { data: rows, error } = await supabase
    .from('entities')
    .select('id, workspace_id, type, status')
    .in('id', [id, targetId]);

  if (error) throw error;
  const source = (rows ?? []).find((r) => r.id === id);
  const target = (rows ?? []).find((r) => r.id === targetId);

  if (!source || source.workspace_id !== workspaceId || source.type !== expectedType) {
    return { ok: false, status: 404, error: 'proposed_entity_not_found' };
  }
  if (!target || target.workspace_id !== workspaceId || target.type !== expectedType) {
    return { ok: false, status: 404, error: 'target_entity_not_found' };
  }
  if (source.status !== 'parked') {
    return { ok: false, status: 409, error: `proposed_entity_is_${source.status}` };
  }
  if (target.status !== 'active') {
    return { ok: false, status: 409, error: `target_entity_is_${target.status}` };
  }

  const summary = await mergeFn(supabase, workspaceId, targetId, id, {
    reason: 'human_review',
    actor: actorUserId || null,
  });

  return { ok: true, keepId: targetId, dropId: id, summary };
}

/**
 * Dismiss a proposed ('parked') entity: archives it and stamps a dismissal marker
 * so future mention scans do not re-create the same parked stub.
 */
export async function dismissProposedEntity(
  supabase,
  workspaceId,
  id,
  expectedType,
  { actorUserId = null } = {},
) {
  if (!UUID_RE.test(id)) return { ok: false, status: 400, error: 'invalid_id' };

  const { data: ent, error } = await supabase
    .from('entities')
    .select('id, workspace_id, type, status')
    .eq('id', id)
    .maybeSingle();

  if (error) throw error;
  if (!ent || ent.workspace_id !== workspaceId || ent.type !== expectedType) {
    return { ok: false, status: 404, error: 'not_found' };
  }
  if (ent.status === 'archived') {
    return { ok: true, id, alreadyDismissed: true };
  }
  if (ent.status !== 'parked') {
    return { ok: false, status: 409, error: `entity_is_${ent.status}` };
  }

  const now = new Date().toISOString();
  const { error: updErr } = await supabase
    .from('entities')
    .update({ status: 'archived', updated_at: now })
    .eq('id', id)
    .eq('workspace_id', workspaceId);
  if (updErr) throw updErr;

  // Record dismissal metadata so future scans recognize and skip this entity name.
  await Promise.resolve(
    supabase.from('claims').insert({
      workspace_id: workspaceId,
      entity_id: id,
      property: 'proposed_dismissed',
      epistemic_class: 'first_hand',
      freshness: 'fresh',
      valid_from: now,
      value: { dismissed: true, by: actorUserId, at: now },
    }),
  ).catch(() => null);

  await Promise.resolve(
    supabase.from('entity_list_rows').delete().eq('workspace_id', workspaceId).eq('entity_id', id),
  ).catch(() => null);

  return { ok: true, id, status: 'archived' };
}
