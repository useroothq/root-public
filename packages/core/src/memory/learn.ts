/**
 * Learn (GET-1152): every confirmation becomes an alias, so the same question is never asked twice.
 *
 * "Tia" confirmed as Thea Rask on a Harborline call is stored as an alias of Thea's, scoped to
 * Harborline: on the next Harborline call "Tia" resolves without a judge (resolve.ts, `decisive`);
 * on a call about anyone else it is only a sound-alike candidate again.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { normalizeName, soundKey } from './names.js';
import type { MemoryEntityKind } from './profile.js';
import { entityVisibleToMember } from '../policy/visibility.js';
import { aliasContext, mergeAliasContext } from './learning.js';

export interface AliasInsert {
  workspace_id: string;
  entity_id: string;
  entity_kind: MemoryEntityKind;
  spoken: string;
  normalized: string;
  sound_key: string;
  scope_entity_id: string | null;
  source: 'confirmed' | 'derived';
  created_by: string | null;
  /** The records it was confirmed alongside (GET-1157): with any, it holds only while one is in the room. */
  context_entity_ids: string[];
}

/** The alias row a confirmation writes. Pure. Null for a name with nothing to match on. */
export function confirmedAlias(input: {
  workspaceId: string; entityId: string; kind: MemoryEntityKind; spoken: string;
  scopeEntityId?: string | null; userId?: string | null; contextEntityIds?: string[] | null;
}): AliasInsert | null {
  const spoken = String(input.spoken ?? '').trim();
  const normalized = normalizeName(spoken, input.kind);
  if (!normalized) return null;
  return {
    workspace_id: input.workspaceId, entity_id: input.entityId, entity_kind: input.kind,
    spoken, normalized, sound_key: soundKey(spoken, input.kind),
    // A record is never its own scope.
    scope_entity_id: input.scopeEntityId && input.scopeEntityId !== input.entityId ? input.scopeEntityId : null,
    source: 'confirmed', created_by: input.userId ?? null,
    context_entity_ids: [...new Set(input.contextEntityIds ?? [])].filter(id => id !== input.entityId).sort(),
  };
}

/**
 * Store a confirmed alias, or widen the one already stored. Same record, name and scope: the contexts
 * join (Claire confirmed with Fernway's people, then with Harborline's, holds on either). An alias with
 * no context already holds everywhere its scope does, and stays that way.
 */
export async function saveConfirmedAlias(supabase: SupabaseClient, alias: AliasInsert): Promise<void> {
  let q = supabase.from('entity_aliases').select('id, context_entity_ids')
    .eq('workspace_id', alias.workspace_id).eq('entity_id', alias.entity_id).eq('normalized', alias.normalized);
  q = alias.scope_entity_id ? q.eq('scope_entity_id', alias.scope_entity_id) : q.is('scope_entity_id', null);
  const { data, error } = await q.limit(1);
  if (error) throw error;
  const prev = ((data ?? []) as { id: string; context_entity_ids?: string[] | null }[])[0];
  if (!prev) {
    const { error: insErr } = await supabase.from('entity_aliases')
      .upsert(alias, { onConflict: 'workspace_id,entity_id,normalized,scope_key', ignoreDuplicates: true });
    if (insErr) throw insErr;
    return;
  }
  const merged = mergeAliasContext(prev.context_entity_ids, alias.context_entity_ids);
  const same = merged.length === (prev.context_entity_ids ?? []).length && merged.every(id => (prev.context_entity_ids ?? []).includes(id));
  if (same) return;
  const { error: upErr } = await supabase.from('entity_aliases').update({ context_entity_ids: merged })
    .eq('workspace_id', alias.workspace_id).eq('id', prev.id);
  if (upErr) throw upErr;
}

/** The records linked on the mention's own source (the confirmer's rows): what the alias is confirmed alongside. */
export async function linkedOnSource(
  supabase: SupabaseClient, workspaceId: string, mention: { id: string; source_kind: string; source_id: string }, userId: string,
): Promise<string[]> {
  const { data, error } = await supabase.from('memory_mentions').select('resolved_entity_id')
    .eq('workspace_id', workspaceId).eq('source_kind', mention.source_kind).eq('source_id', mention.source_id)
    .eq('owner_user_id', userId).eq('tier', 'linked').neq('id', mention.id).limit(50);
  if (error) throw error;
  return ((data ?? []) as { resolved_entity_id: string | null }[]).map(r => r.resolved_entity_id).filter((id): id is string => !!id);
}

/** "Not them", remembered (GET-1157): this record is never offered for this name again in the answerer's
 *  own resolutions. Personal memory is private by default, so the entry is theirs (user_id); a
 *  workspace-wide entry (user_id null) is reserved for later. */
export async function saveNegativeAlias(
  supabase: SupabaseClient, workspaceId: string,
  input: { entityId: string; kind: MemoryEntityKind; spoken: string; userId: string; contextEntityIds?: string[] },
): Promise<boolean> {
  const normalized = normalizeName(input.spoken, input.kind);
  if (!normalized) return false;
  const { data, error: selErr } = await supabase.from('entity_alias_rejections').select('id')
    .eq('workspace_id', workspaceId).eq('entity_id', input.entityId).eq('normalized', normalized).eq('user_id', input.userId).limit(1);
  if (selErr) throw selErr;
  if ((data ?? []).length) return true;
  const { error } = await supabase.from('entity_alias_rejections').insert({
    workspace_id: workspaceId, user_id: input.userId, entity_id: input.entityId, entity_kind: input.kind, spoken: String(input.spoken).trim(), normalized,
    context_entity_ids: [...new Set(input.contextEntityIds ?? [])].filter(id => id !== input.entityId).sort(), created_by: input.userId,
  });
  // A concurrent answer wrote the same entry: the unique index holds it once.
  if (error && error.code !== '23505') throw error;
  return true;
}

/**
 * After a "Not them": the answerer's other open Probably mentions of the same name on that record go
 * back to Unresolved at once, with no model call. Only their own: a teammate's personal memory is
 * never changed by someone else's answer. A confirmation is never touched, nor a Linked row.
 */
export async function unlinkTurnedDownName(
  supabase: SupabaseClient, workspaceId: string, input: { entityId: string; kind: MemoryEntityKind; spoken: string; userId: string; exceptIds?: string[] },
): Promise<string[]> {
  const n = normalizeName(input.spoken, input.kind);
  if (!n) return [];
  const { data, error } = await supabase.from('memory_mentions').select('id, owner_user_id, spoken_name, mention_kind, method, tier, rejected_entity_ids')
    .eq('workspace_id', workspaceId).eq('owner_user_id', input.userId).eq('resolved_entity_id', input.entityId).eq('tier', 'probably').neq('method', 'confirmed').limit(500);
  if (error) throw error;
  const skip = new Set(input.exceptIds ?? []);
  const rows = ((data ?? []) as { id: string; owner_user_id: string | null; spoken_name: string; mention_kind: MemoryEntityKind; method: string; rejected_entity_ids?: string[] | null }[])
    .filter(r => r.owner_user_id === input.userId && !skip.has(r.id) && r.mention_kind === input.kind && normalizeName(r.spoken_name, r.mention_kind) === n);
  for (const r of rows) {
    const { error: upErr } = await supabase.from('memory_mentions')
      .update({ resolved_entity_id: null, tier: 'unresolved', method: 'rejected', confidence: null, rejected_entity_ids: [...new Set([...(r.rejected_entity_ids ?? []), input.entityId])] })
      .eq('workspace_id', workspaceId).eq('id', r.id).eq('owner_user_id', input.userId).eq('tier', 'probably');
    if (upErr) throw upErr;
  }
  return rows.map(r => r.id);
}

/** Why a confirmation was refused. */
export class MemoryConfirmError extends Error {
  constructor(readonly code: 'mention_not_found' | 'not_your_mention' | 'not_linkable' | 'kind_mismatch' | 'record_not_found' | 'record_not_visible' | 'not_linked') {
    super(code);
  }
}

/**
 * A person confirmed who a mention means: write the scoped alias and settle the mention as linked.
 * Only the mention's owner may confirm it, only onto a record of the same kind that they may open
 * (never someone else's personal record), and never a joke or a hypothetical. `canSee` is the
 * visibility check (the API passes entityVisibleToMember with the caller's role).
 * Without `mentionId` a confirmation from elsewhere (a review list) teaches an alias alone, after
 * the same record checks.
 */
export async function confirmMention(
  supabase: SupabaseClient, workspaceId: string,
  input: {
    entityId: string; kind: MemoryEntityKind; spoken?: string | null; scopeEntityId?: string | null; userId: string;
    mentionId?: string | null; isAdmin?: boolean;
    canSee?: (entityId: string) => Promise<boolean>;
  },
): Promise<{ alias: AliasInsert | null }> {
  let spoken = input.spoken ?? null;
  let mention: MentionForScope | null = null;
  if (input.mentionId) {
    const { data: m, error } = await supabase.from('memory_mentions').select('id, owner_user_id, mention_kind, standing, spoken_name, source_kind, source_id')
      .eq('workspace_id', workspaceId).eq('id', input.mentionId).maybeSingle();
    if (error) throw error;
    const row = m as (MentionForScope & { owner_user_id: string | null; mention_kind: string; standing: string; spoken_name: string }) | null;
    if (!row) throw new MemoryConfirmError('mention_not_found');
    if (!row.owner_user_id || row.owner_user_id !== input.userId) throw new MemoryConfirmError('not_your_mention');
    if (['joke', 'hypothetical', 'agenda'].includes(row.standing)) throw new MemoryConfirmError('not_linkable');
    if (row.mention_kind !== input.kind) throw new MemoryConfirmError('kind_mismatch');
    spoken ??= row.spoken_name;
    mention = row;
  }
  const { data: ent, error: entErr } = await supabase.from('entities').select('id, type')
    .eq('workspace_id', workspaceId).eq('id', input.entityId).maybeSingle();
  if (entErr) throw entErr;
  const e = ent as { type: string } | null;
  if (!e) throw new MemoryConfirmError('record_not_found');
  if (e.type !== input.kind) throw new MemoryConfirmError('kind_mismatch');
  const canSee = input.canSee
    ?? ((id: string) => entityVisibleToMember(supabase, workspaceId, input.userId, id, { isAdmin: !!input.isAdmin }));
  // entityVisibleToMember also takes out someone else's personal records (GET-1143).
  if (!(await canSee(input.entityId))) throw new MemoryConfirmError('record_not_visible');

  // No scope given: the one the mention's own conversation implies (aliasScopeFor).
  const scopeEntityId = input.scopeEntityId !== undefined ? input.scopeEntityId
    : mention ? await aliasScopeFor(supabase, workspaceId, { entityId: input.entityId, kind: input.kind, mention, userId: input.userId, canSee }) : null;
  // The records linked on the same conversation: the alias holds where they are (GET-1157).
  const context = mention ? aliasContext(await linkedOnSource(supabase, workspaceId, mention, input.userId), input.entityId, scopeEntityId) : [];
  const alias = spoken ? confirmedAlias({ workspaceId, entityId: input.entityId, kind: input.kind, spoken, scopeEntityId, userId: input.userId, contextEntityIds: context }) : null;
  if (alias) {
    await saveConfirmedAlias(supabase, alias);
    // Yes after an earlier "Not them" for the same name: the newer answer wins.
    const { error } = await supabase.from('entity_alias_rejections').delete()
      .eq('workspace_id', workspaceId).eq('entity_id', input.entityId).eq('normalized', alias.normalized).eq('user_id', input.userId);
    if (error) throw error;
  }
  if (input.mentionId) {
    const { error } = await supabase.from('memory_mentions')
      .update({ resolved_entity_id: input.entityId, tier: 'linked', method: 'confirmed', confidence: 1 })
      .eq('workspace_id', workspaceId).eq('id', input.mentionId).eq('owner_user_id', input.userId);
    if (error) throw error;
  }
  return { alias };
}

interface MentionForScope { id: string; source_kind: string; source_id: string }

/**
 * Where a confirmed alias holds: the account the name was said about. A person's alias is scoped to
 * the company they work at (one current works_at the confirmer may see); otherwise, for a person or
 * a company, to the one account the same conversation is plainly about (the confirmer's other main
 * Linked company mentions in it, other than the record itself). Null when neither is single: then
 * the alias holds on every call (the confirmer chose the record by hand).
 */
export async function aliasScopeFor(
  supabase: SupabaseClient, workspaceId: string,
  input: { entityId: string; kind: MemoryEntityKind; mention: MentionForScope; userId: string; canSee: (id: string) => Promise<boolean> },
): Promise<string | null> {
  if (input.kind === 'person') {
    const { data, error } = await supabase.from('relationships').select('to_entity_id')
      .eq('workspace_id', workspaceId).eq('from_entity_id', input.entityId).eq('type', 'works_at').is('valid_to', null).limit(5);
    if (error) throw error;
    const cos = [...new Set(((data ?? []) as { to_entity_id: string }[]).map(r => r.to_entity_id))];
    if (cos.length === 1 && (await input.canSee(cos[0]))) return cos[0];
  }
  const { data, error } = await supabase.from('memory_mentions').select('resolved_entity_id')
    .eq('workspace_id', workspaceId).eq('source_kind', input.mention.source_kind).eq('source_id', input.mention.source_id)
    .eq('owner_user_id', input.userId).eq('mention_kind', 'company').eq('share', 'main').eq('tier', 'linked')
    .neq('id', input.mention.id).limit(20);
  if (error) throw error;
  const main = [...new Set(((data ?? []) as { resolved_entity_id: string | null }[]).map(r => r.resolved_entity_id)
    .filter((id): id is string => !!id && id !== input.entityId))];
  if (main.length === 1 && (await input.canSee(main[0]))) return main[0];
  return null;
}

/**
 * "Not them": the mention's owner says it is not the record it is linked to. It goes back to
 * unresolved (method 'rejected') and the record is kept on the row in rejected_entity_ids, which a
 * re-read of the same source honours (replace_memory_mentions). No alias is written. Since GET-1157 a
 * negative alias is, the answerer's own: the record is never offered for that name again in their
 * resolutions (resolve.ts retrieveCandidates), and their other open Probably rows of the name on it are
 * unlinked now. A teammate's memory is untouched.
 */
export async function rejectMention(
  supabase: SupabaseClient, workspaceId: string, input: { mentionId: string; userId: string; remember?: boolean },
): Promise<{ rejectedEntityId: string; unlinked: string[] }> {
  const { data: m, error } = await supabase.from('memory_mentions').select('id, owner_user_id, resolved_entity_id, rejected_entity_ids, spoken_name, mention_kind, source_kind, source_id')
    .eq('workspace_id', workspaceId).eq('id', input.mentionId).maybeSingle();
  if (error) throw error;
  const row = m as { owner_user_id: string | null; resolved_entity_id: string | null; rejected_entity_ids?: string[] | null; spoken_name?: string; mention_kind?: MemoryEntityKind; source_kind?: string; source_id?: string } | null;
  if (!row) throw new MemoryConfirmError('mention_not_found');
  if (!row.owner_user_id || row.owner_user_id !== input.userId) throw new MemoryConfirmError('not_your_mention');
  if (!row.resolved_entity_id) throw new MemoryConfirmError('not_linked');
  const rejected = [...new Set([...(row.rejected_entity_ids ?? []), row.resolved_entity_id])];
  const { error: upErr } = await supabase.from('memory_mentions')
    .update({ resolved_entity_id: null, tier: 'unresolved', method: 'rejected', confidence: null, rejected_entity_ids: rejected })
    .eq('workspace_id', workspaceId).eq('id', input.mentionId).eq('owner_user_id', input.userId);
  if (upErr) throw upErr;
  // Remembered (GET-1157): a negative alias, and the same name's other open Probably rows on that
  // record go back to Unresolved now.
  let unlinked: string[] = [];
  if (input.remember !== false && row.spoken_name && row.mention_kind) {
    const context = row.source_id ? await linkedOnSource(supabase, workspaceId, { id: input.mentionId, source_kind: String(row.source_kind), source_id: row.source_id }, input.userId).catch(() => []) : [];
    await saveNegativeAlias(supabase, workspaceId, { entityId: row.resolved_entity_id, kind: row.mention_kind, spoken: row.spoken_name, userId: input.userId, contextEntityIds: context });
    unlinked = await unlinkTurnedDownName(supabase, workspaceId, { entityId: row.resolved_entity_id, kind: row.mention_kind, spoken: row.spoken_name, userId: input.userId, exceptIds: [input.mentionId] });
  }
  return { rejectedEntityId: row.resolved_entity_id, unlinked };
}
