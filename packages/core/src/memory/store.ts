/**
 * Memory's reads and writes (GET-1152): `memory_mentions` and `entity_aliases`.
 *
 * Personal is private, twice over (GET-1143):
 *   - a row with visibility 'personal' is read only by its owner (the seat whose source it came
 *     from), whatever the reader's role;
 *   - a row is never linked to someone else's personal record (resolve.ts drops such a candidate),
 *     and a company's roll-up leaves out people hidden from the reader.
 * The route still checks that the reader may see the record at all (entityVisibleToMember).
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { privateHiddenIds, visibleBook, inBook } from '../policy/visibility.js';
import { normalizeName, soundKey, variantPrefix, nameVariant, labelMatch } from './names.js';
import { emailDomain, domainLabel } from '../utils/identity.js';
import { buildRecordProfile, type RecordFacts, type RecordProfile, type MemoryEntityKind } from './profile.js';
import type { AliasRow, MemoryChannel, MemoryRow, MemorySourceKind, ResolvedMention } from './types.js';
import { retrieveCandidates } from './resolve.js';
import { extractDescriptors, isStrongDescriptor, LEADER_ROLES, ROLE_LABEL, descriptorValue } from './descriptors.js';
import { loadCalibration, type AliasRejection, type Calibration } from './learning.js';

const PERSON_COLS = 'id, first_name, last_name, job_title, company, company_id, city, country, email';
const COMPANY_COLS = 'id, name, location, industry, domain';
/** Claim properties that are identity, not a topic. */
const NOT_TOPICS = ['first_name', 'last_name', 'name', 'company', 'job_title', 'email', 'domain', 'linkedin_url', 'city', 'country',
  'location', 'phone', 'photo_url', 'seniority', 'department', 'industry', 'employee_count', 'revenue_range', 'tech_stack',
  'relationship_owner', 'is_shared', 'is_personal', 'is_internal', 'pipeline_stage', 'enriched_at', 'enrichment_status',
  // Bookkeeping the pipeline writes about a record, never about the person: on a fresh backfill these
  // are the newest claims and crowded every real topic out of the profile line.
  'source', 'first_seen_at', 'last_seen_at', 'last_contacted_at', 'memory_summary', 'summary_generated_at'];
/** Claim property prefixes that are bookkeeping too ("noema.read", "noema.skip"). */
const NOT_TOPIC_PREFIXES = ['noema.'];
/** A note the system wrote about itself ("Linked this meeting by …"), not about who they are. */
const SYSTEM_NOTE_SOURCES = new Set(['identity_resolution']);
const MAX_POOL = 200;
/** Records a name search reads, per spoken name. A search that fills it was cut off: its mentions
 *  stay at Probably. */
export const NAME_SEARCH_LIMIT = 100;
/** Rows one request may return (PostgREST's max-rows): the batched name search never asks for more. */
export const NAME_QUERY_ROWS = 1000;
/** Conversations one pool reads for "met:" lines, across all its people, newest first. */
export const MET_QUERY_ROWS = 600;
/** The interactions that are a conversation the reader was on: a call or a meeting that happened. */
export const MET_TYPES = ['meeting_held', 'meeting', 'meeting_notes', 'call', 'call_transcript', 'call_ended'].map(t => `interaction.${t}`);

const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : null);
const like = (s: string) => s.replace(/[%_,()]/g, ' ').trim();

/** "Renewal sync 2026-10-01", or the date alone when the title says nothing ("Meeting recorded"). */
export function metLabel(value: unknown, observedAt: unknown, opts: { title?: boolean } = {}): string | null {
  const v = (value && typeof value === 'object' ? value : {}) as Record<string, unknown>;
  let title = opts.title === false ? null : (str(v.title) ?? str(v.meeting_name) ?? str(v.description));
  if (title) title = title.replace(/^(meeting|call)\s*:\s*/i, '').replace(/\s*\((held|scheduled|completed|recorded)\)\s*$/i, '').replace(/\s+/g, ' ').trim();
  if (title && /^(meeting|call)( recorded)?$/i.test(title)) title = null;
  if (title && title.length > 40) title = `${title.slice(0, 40).replace(/\s+\S*$/, '')}…`;
  const date = typeof observedAt === 'string' && /^\d{4}-\d{2}-\d{2}/.test(observedAt) ? observedAt.slice(0, 10) : null;
  return [title, date].filter(Boolean).join(' ') || null;
}

/** A line that says who someone is: it names a place, a role, a company or a term, not only the
 *  record itself ("Fernway is based in London" yes; "wants the draft by Friday" no). */
export function identityFact(text: string, ownNames: string[] = []): boolean {
  return extractDescriptors(text, { exclude: ownNames, looseOrgs: true }).some(isStrongDescriptor);
}

/** A claim value's short topic: its label when it has one, else the property. */
function topicOf(property: string, value: unknown): string | null {
  if (value && typeof value === 'object') {
    const v = value as Record<string, unknown>;
    return str(v.label) ?? str(v.category) ?? property.replace(/_/g, ' ');
  }
  return property.replace(/_/g, ' ');
}

/**
 * Load what resolution reads for one conversation: candidate records (people and companies whose
 * names or stored aliases match a spoken name, plus everyone on the conversation's accounts), their
 * profiles, and the matching aliases. `ownerUserId` marks records hidden from the source's owner as
 * private, so they are never linked.
 */
export async function loadResolutionPool(
  supabase: SupabaseClient, workspaceId: string,
  input: {
    names: { name: string; kind: MemoryEntityKind }[]; scopeEntityIds: string[]; ownerUserId: string | null;
    /** More records to load by id, with no scope bonus: ones a description found (pending.ts). */
    entityIds?: string[];
  },
): Promise<{ profiles: RecordProfile[]; aliases: AliasRow[]; truncatedNames: string[]; rejections: AliasRejection[]; calibration: Calibration }> {
  const names = input.names.slice(0, 40);
  const people = new Map<string, Record<string, unknown>>();
  const companies = new Map<string, Record<string, unknown>>();

  // Stored aliases, by compare shape or sound-alike key.
  const norms = [...new Set(names.map(n => normalizeName(n.name, n.kind)).filter(Boolean))];
  const keys = [...new Set(names.map(n => soundKey(n.name, n.kind)).filter(Boolean))];
  const aliasRows: Record<string, unknown>[] = [];
  if (norms.length) {
    const { data, error } = await supabase.from('entity_aliases')
      .select('entity_id, entity_kind, spoken, normalized, sound_key, scope_entity_id, source, context_entity_ids')
      .eq('workspace_id', workspaceId).in('normalized', norms).limit(MAX_POOL);
    if (error) throw error;
    aliasRows.push(...(data ?? []));
  }
  if (keys.length) {
    const { data, error } = await supabase.from('entity_aliases')
      .select('entity_id, entity_kind, spoken, normalized, sound_key, scope_entity_id, source, context_entity_ids')
      .eq('workspace_id', workspaceId).in('sound_key', keys).limit(MAX_POOL);
    if (error) throw error;
    aliasRows.push(...(data ?? []));
  }
  const aliases: AliasRow[] = aliasRows.map(a => ({
    entityId: String(a.entity_id), kind: (a.entity_kind as MemoryEntityKind) ?? null, spoken: String(a.spoken),
    normalized: String(a.normalized), soundKey: String(a.sound_key ?? ''), scopeEntityId: (a.scope_entity_id as string) ?? null,
    source: a.source === 'confirmed' ? 'confirmed' : 'derived',
    contextEntityIds: Array.isArray(a.context_entity_ids) ? (a.context_entity_ids as string[]) : [],
  }));
  // "Not them" for these names (GET-1157): those records are never offered for them.
  const rejections = norms.length ? await loadAliasRejections(supabase, workspaceId, norms, input.ownerUserId) : [];

  // Records by name (GET-1152): ONE query per kind for the whole batch, never one per name. It reads
  // every record sharing a spoken word's first three letters, then keeps the ones that match: the
  // word's prefix as before ("Alistair" → "Alistair Moor"), a spelling variant ("Aleks" → "Alex
  // Moor"), and for a company its domain's label too ("Fernway" → fernway.io with no name). Ordered,
  // so the same call reads the same records every time; a query that fills its limit was cut off, and
  // every name it searched stays at Probably.
  const truncatedNames: string[] = [];
  const terms = names.map(({ name, kind }) => {
    const norm = normalizeName(name, kind);
    const first = like(norm.split(' ')[0] ?? '');
    return { name, kind, norm, first, prefix: first.length >= 2 ? like(variantPrefix(first)) : '' };
  }).filter(t => t.prefix.length >= 2);
  const personTerms = terms.filter(t => t.kind === 'person');
  const companyTerms = terms.filter(t => t.kind === 'company');
  const rowsFor = (n: number) => Math.min(NAME_SEARCH_LIMIT * n, NAME_QUERY_ROWS);
  if (personTerms.length) {
    const prefixes = [...new Set(personTerms.map(t => t.prefix))].sort();
    const limit = rowsFor(personTerms.length);
    const { data } = await supabase.from('contacts').select(PERSON_COLS).eq('workspace_id', workspaceId)
      .or(prefixes.flatMap(p => [`first_name.ilike.${p}%`, `last_name.ilike.${p}%`]).join(','))
      .order('last_name', { ascending: true }).order('first_name', { ascending: true }).order('id', { ascending: true })
      .limit(limit);
    const rows = (data ?? []) as Record<string, unknown>[];
    for (const r of rows) {
      const words = [str(r.first_name), str(r.last_name)].filter((x): x is string => !!x).map(w => normalizeName(w));
      const hit = personTerms.some(t => words.some(w => w.split(' ').some(x => x.startsWith(t.first) || nameVariant(t.first, x))));
      if (hit) people.set(String(r.id), r);
    }
    if (rows.length >= limit) truncatedNames.push(...personTerms.map(t => t.norm));
  }
  if (companyTerms.length) {
    const prefixes = [...new Set(companyTerms.map(t => t.prefix))].sort();
    const firsts = [...new Set(companyTerms.map(t => t.first))].sort();
    const limit = rowsFor(companyTerms.length);
    const { data } = await supabase.from('companies').select(COMPANY_COLS).eq('workspace_id', workspaceId)
      .or([...firsts.map(f => `name.ilike.%${f}%`), ...prefixes.flatMap(p => [`name.ilike.${p}%`, `domain.ilike.${p}%`])].join(','))
      .order('name', { ascending: true, nullsFirst: false }).order('domain', { ascending: true, nullsFirst: false }).order('id', { ascending: true })
      .limit(limit);
    const rows = (data ?? []) as Record<string, unknown>[];
    for (const r of rows) {
      const name = normalizeName(str(r.name), 'company');
      const label = domainLabel(str(r.domain));
      const hit = companyTerms.some(t => (!!name && (name.includes(t.first) || name.split(' ').some(w => nameVariant(t.first, w))))
        || !!labelMatch(t.norm, label));
      if (hit) companies.set(String(r.id), r);
    }
    if (rows.length >= limit) truncatedNames.push(...companyTerms.map(t => t.norm));
  }
  // Everyone on the conversation's accounts, so a misheard name in the room still finds them, and
  // descriptions ("the London team") have the accounts to match against.
  const scope = [...new Set(input.scopeEntityIds)].slice(0, 50);
  if (scope.length) {
    const { data: cos } = await supabase.from('companies').select(COMPANY_COLS).eq('workspace_id', workspaceId).in('id', scope);
    for (const r of cos ?? []) companies.set(String((r as { id: string }).id), r as Record<string, unknown>);
    const { data: ppl } = await supabase.from('contacts').select(PERSON_COLS).eq('workspace_id', workspaceId)
      .in('company_id', scope).limit(MAX_POOL);
    for (const r of ppl ?? []) people.set(String((r as { id: string }).id), r as Record<string, unknown>);
    const { data: direct } = await supabase.from('contacts').select(PERSON_COLS).eq('workspace_id', workspaceId).in('id', scope);
    for (const r of direct ?? []) people.set(String((r as { id: string }).id), r as Record<string, unknown>);
  }
  // Records only an alias found, and the ones the caller asked for by id.
  const missing = [...new Set([...aliases.map(a => a.entityId), ...(input.entityIds ?? []).slice(0, MAX_POOL)])]
    .filter(id => !people.has(id) && !companies.has(id));
  if (missing.length) {
    const { data: ppl } = await supabase.from('contacts').select(PERSON_COLS).eq('workspace_id', workspaceId).in('id', missing);
    for (const r of ppl ?? []) people.set(String((r as { id: string }).id), r as Record<string, unknown>);
    const { data: cos } = await supabase.from('companies').select(COMPANY_COLS).eq('workspace_id', workspaceId).in('id', missing);
    for (const r of cos ?? []) companies.set(String((r as { id: string }).id), r as Record<string, unknown>);
  }

  const ids = [...people.keys(), ...companies.keys()].slice(0, MAX_POOL);
  const topics = new Map<string, string[]>();
  const factsOf = new Map<string, string[]>();
  const addFact = (id: string, text: unknown, own: string[]) => {
    const t = str(text);
    if (t && identityFact(t, own)) factsOf.set(id, [...(factsOf.get(id) ?? []), t]);
  };
  const ownNames = (id: string) => {
    const r = people.get(id) ?? companies.get(id);
    return r ? [str(r.first_name), str(r.last_name), str(r.name)].filter((x): x is string => !!x) : [];
  };
  if (ids.length) {
    let cq = supabase.from('claims').select('entity_id, property, value, last_observed_at')
      .eq('workspace_id', workspaceId).in('entity_id', ids).is('invalid_at', null)
      .not('property', 'in', `(${NOT_TOPICS.join(',')})`);
    for (const pre of NOT_TOPIC_PREFIXES) cq = cq.not('property', 'like', `${pre}%`);
    const { data } = await cq.order('last_observed_at', { ascending: false, nullsFirst: false }).limit(ids.length * 4);
    for (const c of data ?? []) {
      const r = c as { entity_id: string; property: string; value: unknown };
      if (NOT_TOPIC_PREFIXES.some(pre => r.property.startsWith(pre))) continue;
      if (r.property.startsWith('note.') && SYSTEM_NOTE_SOURCES.has(String((r.value as { source?: unknown } | null)?.source ?? ''))) continue;
      const t = topicOf(r.property, r.value);
      if (t) topics.set(r.entity_id, [...(topics.get(r.entity_id) ?? []), t]);
      // What a claim says about who they are (GET-1152, cold start): "Fernway is based in London".
      if (r.property.startsWith('note.') && r.value && typeof r.value === 'object') addFact(r.entity_id, (r.value as { content?: unknown }).content, ownNames(r.entity_id));
    }
    // Why the record came up in a mention the owner may read, linked to it: the internal summary's
    // own words about them ("CRO at Harborline"). Someone else's personal mention never feeds it.
    let q = supabase.from('memory_mentions').select('resolved_entity_id, why, said_at')
      .eq('workspace_id', workspaceId).in('resolved_entity_id', ids).eq('tier', 'linked')
      .not('standing', 'in', '(joke,hypothetical,agenda)');
    q = input.ownerUserId ? q.or(`visibility.eq.shared,owner_user_id.eq.${input.ownerUserId}`) : q.eq('visibility', 'shared');
    const { data: whys } = await q.order('said_at', { ascending: false, nullsFirst: false }).limit(ids.length * 3);
    for (const w of (whys ?? []) as { resolved_entity_id: string; why: string | null }[]) addFact(w.resolved_entity_id, w.why, ownNames(w.resolved_entity_id));
  }
  const hidden = (await privateHiddenIds(supabase, workspaceId, input.ownerUserId)).ids;
  // A company's leaders on file: its people with a leading title, never someone's personal person.
  const leaders = new Map<string, { name: string; title: string }[]>();
  const companyIds = [...companies.keys()].slice(0, 50);
  if (companyIds.length) {
    const { data } = await supabase.from('contacts').select(PERSON_COLS).eq('workspace_id', workspaceId)
      .in('company_id', companyIds).not('job_title', 'is', null).limit(MAX_POOL);
    for (const r of (data ?? []) as Record<string, unknown>[]) {
      const id = String(r.id);
      const co = str(r.company_id);
      const title = str(r.job_title);
      if (!co || !title || hidden.has(id)) continue;
      const role = extractDescriptors(title).find(d => d.startsWith('role:') && LEADER_ROLES.has(descriptorValue(d)));
      if (!role) continue;
      const name = [str(r.first_name), str(r.last_name)].filter(Boolean).join(' ');
      if (name) leaders.set(co, [...(leaders.get(co) ?? []), { name, title: ROLE_LABEL[descriptorValue(role)] ?? title }]);
    }
  }
  // Who the reader has been on a call with (GET-1152): their own call and meeting interactions with
  // these people, newest first, up to three each, one per day (a call recorded by two tools is one
  // conversation). One query for the whole pool. Only the reader's own
  // rows (owner_user_id), never a teammate's, and never for someone else's personal record. A person
  // at someone else's personal company gets dates only: a call's title can name that company.
  const met = new Map<string, string[]>();
  const metIds = [...people.keys()].filter(id => !hidden.has(id)).slice(0, MAX_POOL);
  if (input.ownerUserId && metIds.length) {
    const { data } = await supabase.from('observations').select('entity_id, value, observed_at')
      .eq('workspace_id', workspaceId).eq('owner_user_id', input.ownerUserId).in('entity_id', metIds)
      .in('property', MET_TYPES)
      .order('observed_at', { ascending: false }).order('id', { ascending: true }).limit(MET_QUERY_ROWS);
    const atHidden = new Set([...people.values()].filter(r => hidden.has(String(r.company_id ?? ''))).map(r => String(r.id)));
    const days = new Map<string, Set<string>>();
    for (const o of (data ?? []) as { entity_id: string; value: unknown; observed_at: unknown }[]) {
      const have = met.get(o.entity_id) ?? [];
      const day = typeof o.observed_at === 'string' ? o.observed_at.slice(0, 10) : '';
      const seen = days.get(o.entity_id) ?? new Set<string>();
      if (have.length >= 3 || (day && seen.has(day))) continue;
      const label = metLabel(o.value, o.observed_at, { title: !atHidden.has(o.entity_id) });
      if (!label || have.includes(label)) continue;
      met.set(o.entity_id, [...have, label]);
      if (day) days.set(o.entity_id, seen.add(day));
    }
  }
  const aliasesOf = (id: string) => aliases.filter(a => a.entityId === id && !a.scopeEntityId).map(a => a.spoken);

  const facts: RecordFacts[] = [
    ...[...people.values()].map((p): RecordFacts => ({
      id: String(p.id), kind: 'person', name: [str(p.first_name), str(p.last_name)].filter(Boolean).join(' '),
      // A person at someone else's personal company: the company's name stays out of the prompt.
      aliases: aliasesOf(String(p.id)), title: str(p.job_title),
      company: hidden.has(String(p.company_id ?? '')) ? null : str(p.company),
      companyId: hidden.has(String(p.company_id ?? '')) ? null : str(p.company_id),
      // No company on file: their email domain's label stands in, unless that company is hidden.
      emailDomain: hidden.has(String(p.company_id ?? '')) ? null : emailDomain(str(p.email)),
      met: met.get(String(p.id)) ?? [],
      city: str(p.city), country: str(p.country), topics: topics.get(String(p.id)) ?? [], facts: factsOf.get(String(p.id)) ?? [],
      private: hidden.has(String(p.id)),
    })),
    ...[...companies.values()].map((c): RecordFacts => ({
      id: String(c.id), kind: 'company', name: str(c.name) ?? '', aliases: aliasesOf(String(c.id)),
      location: str(c.location), industry: str(c.industry), domain: str(c.domain),
      topics: topics.get(String(c.id)) ?? [], facts: factsOf.get(String(c.id)) ?? [], leaders: leaders.get(String(c.id)) ?? [],
      private: hidden.has(String(c.id)),
    })),
    // A company with only a domain still counts: its profile goes by the domain's label.
  ].filter(f => f.name || (f.kind === 'company' && domainLabel(f.domain)));
  return {
    profiles: facts.map(buildRecordProfile), aliases, truncatedNames: [...new Set(truncatedNames)], rejections,
    calibration: await loadCalibration(supabase, workspaceId),
  };
}

export interface MentionSource {
  ownerUserId: string | null;
  sourceKind: MemorySourceKind;
  /** The source's id: a `source://<system>/<id>` ref for a call. */
  sourceId: string;
  documentId?: string | null;
  channel: MemoryChannel;
  sourceTitle?: string | null;
  saidAt?: string | null;
}

/** Names turned down for records ("Not them"), by compare shape: the owner's own entries and any
 *  workspace-wide one (user_id null). Never another member's. Never fails a resolution: no table, none. */
export async function loadAliasRejections(supabase: SupabaseClient, workspaceId: string, normalized: string[], ownerUserId: string | null): Promise<AliasRejection[]> {
  if (!normalized.length) return [];
  try {
    let q = supabase.from('entity_alias_rejections').select('entity_id, entity_kind, normalized, user_id')
      .eq('workspace_id', workspaceId).in('normalized', [...new Set(normalized)]);
    q = ownerUserId ? q.or(`user_id.is.null,user_id.eq.${ownerUserId}`) : q.is('user_id', null);
    const { data, error } = await q.limit(MAX_POOL);
    if (error) return [];
    return ((data ?? []) as { entity_id: string; entity_kind: MemoryEntityKind | null; normalized: string; user_id: string | null }[])
      .filter(r => r.user_id == null || r.user_id === ownerUserId)
      .map(r => ({ entityId: String(r.entity_id), kind: r.entity_kind ?? null, normalized: String(r.normalized) }));
  } catch {
    return [];
  }
}

/** Resolved mentions → `memory_mentions` rows (without id and created_at). Pure. A title-only mention
 *  folded into the same name said in the conversation is not a row of its own (GET-1157). */
export function memoryRows(workspaceId: string, src: MentionSource, mentions: ResolvedMention[]): Omit<MemoryRow, 'id' | 'created_at'>[] {
  return mentions.filter(m => !m.folded).map(m => ({
    workspace_id: workspaceId,
    owner_user_id: src.ownerUserId,
    source_kind: src.sourceKind,
    source_id: src.sourceId,
    document_id: src.documentId ?? null,
    channel: src.channel,
    source_title: src.sourceTitle ?? null,
    spoken_name: m.name,
    mention_kind: m.kind,
    quote: m.quote,
    why: m.why,
    share: m.share,
    speaker: m.speaker,
    speaker_uncertain: m.speakerUncertain,
    line_start: m.lineStart,
    line_end: m.lineEnd,
    said_at: src.saidAt ?? null,
    happened_at: null,
    standing: m.standing,
    // Personal unless the source is shared; never shared without an owner to answer for it.
    visibility: src.ownerUserId ? m.visibility : 'personal',
    sensitive: m.sensitive,
    resolved_entity_id: m.entityId,
    tier: m.tier,
    method: m.method,
    evidence: [m.evidence, m.failures.length ? `checks: ${m.failures.join(', ')}` : null].filter(Boolean).join(' · ') || null,
    confidence: m.confidence,
    match_kind: m.matchKind ?? null,
    from_title: !!m.fromTitle,
  }));
}

/**
 * Replace one source's mentions: a re-read writes its mentions again, never a second copy, and zero
 * mentions clears the old ones. One SQL function, so it is one transaction under a lock on the source
 * (two runs of the same call never interleave) and a confirmed link carries forward
 * (migration 2026_11_03_memory_functions.sql).
 */
export async function writeMemoryMentions(
  supabase: SupabaseClient, workspaceId: string, src: MentionSource, mentions: ResolvedMention[],
): Promise<number> {
  const rows = memoryRows(workspaceId, src, mentions);
  const { data, error } = await supabase.rpc('replace_memory_mentions', {
    p_workspace: workspaceId, p_source_kind: src.sourceKind, p_source_id: src.sourceId, p_rows: rows,
  });
  if (error) throw error;
  return typeof data === 'number' ? data : rows.length;
}

/** The Memory tab's filters → the channels each one reads. */
export const MEMORY_FILTERS: Record<string, MemoryChannel[] | null> = {
  all: null, calls: ['call'], email: ['email'], dms: ['dm'], slack: ['slack'], agents: ['agent'],
};

/**
 * One record's Memory, newest first: linked and probable mentions, never a hypothetical, joke or
 * agenda line, and a personal row only for its owner. Records merged into this one count as it. A
 * company also shows its people's mentions, the ones the reader may see: not someone else's personal
 * record, and inside the reader's book on a closed workspace. The caller has already checked the
 * reader may open the record itself.
 */
export async function listEntityMemory(
  supabase: SupabaseClient, workspaceId: string, entityId: string,
  opts: { viewerUserId: string | null; filter?: string | null; limit?: number; isAdmin?: boolean },
): Promise<(MemoryRow & { about_entity_id: string })[]> {
  const channels = MEMORY_FILTERS[String(opts.filter ?? 'all').toLowerCase()] ?? null;
  const limit = Math.min(opts.limit ?? 100, 200);
  const { data, error } = await supabase.rpc('memory_for_entity', {
    p_workspace: workspaceId, p_entity: entityId, p_viewer: opts.viewerUserId, p_channels: channels, p_limit: limit,
  });
  if (error) throw error;
  const rows = (Array.isArray(data) ? data : []) as MemoryRow[];
  const others = rows.some(r => r.resolved_entity_id !== entityId);
  const hidden = others ? (await privateHiddenIds(supabase, workspaceId, opts.viewerUserId)).ids : new Set<string>();
  const book = others ? await visibleBook(supabase, workspaceId, opts.viewerUserId, { isAdmin: !!opts.isAdmin }) : null;
  return rows
    // Belt and braces: the function holds these rules; this is what holds if it is ever replaced.
    .filter(r => r.visibility === 'shared' || (!!opts.viewerUserId && r.owner_user_id === opts.viewerUserId))
    .filter(r => !['hypothetical', 'joke', 'agenda'].includes(r.standing) && (r.tier === 'linked' || r.tier === 'probably'))
    .filter(r => r.resolved_entity_id === entityId || (!hidden.has(String(r.resolved_entity_id)) && inBook(book, r.resolved_entity_id)))
    .map(r => ({ ...r, about_entity_id: String(r.resolved_entity_id) }));
}

/** One conversation's mentions, for the router and the eval: every tier, owner-filtered. */
export async function listSourceMentions(
  supabase: SupabaseClient, workspaceId: string, sourceId: string, opts: { viewerUserId: string | null },
): Promise<MemoryRow[]> {
  const { data, error } = await supabase.from('memory_mentions').select('*')
    .eq('workspace_id', workspaceId).eq('source_id', sourceId).order('line_start', { ascending: true, nullsFirst: false });
  if (error) throw error;
  return ((data ?? []) as MemoryRow[]).filter(r => r.visibility === 'shared' || (!!opts.viewerUserId && r.owner_user_id === opts.viewerUserId));
}

/** One record a review row offers: who it is, in one short line. */
export interface ReviewCandidate { id: string; kind: MemoryEntityKind; name: string; profile: string; domain?: string | null }

/** How many records a review row offers, and how many open rows a review reads. */
export const REVIEW_CANDIDATES = 3;
export const REVIEW_LIMIT = 50;

/** "CRO · Harborline · Leeds": the profile without the kind and the name, for a button. */
export function reviewProfileLine(p: RecordProfile): string {
  return [p.title, p.kind === 'person' ? p.company : p.industry, p.place, p.kind === 'company' ? p.domain : null]
    .filter(Boolean).join(' · ');
}

/**
 * The viewer's own open mentions, newest first, each with up to three records it could be. The
 * workspace's Review (no `entityId`) is Probably rows only: an Unresolved row is asked about in a
 * group, and a not-on-file row is quiet (GET-1152). A record's tab (`entityId`) also shows the
 * Unresolved rows that could be that record. Code only, no model call: the same retrieval the resolver runs
 * (loadResolutionPool + retrieveCandidates), held to what the viewer may open: never someone else's
 * personal record, never outside their book on a closed workspace, never a record they turned down
 * for that mention. A joke, a hypothetical or an agenda line is never open: it is never linked.
 * With `entityId`, only rows that offer that record and are not already pointed at it.
 */
export async function listReviewMentions(
  supabase: SupabaseClient, workspaceId: string,
  opts: { viewerUserId: string; isAdmin?: boolean; entityId?: string | null; limit?: number },
): Promise<(MemoryRow & { candidates: ReviewCandidate[] })[]> {
  const { data, error } = await supabase.from('memory_mentions').select('*')
    .eq('workspace_id', workspaceId).eq('owner_user_id', opts.viewerUserId)
    .in('tier', opts.entityId ? ['probably', 'unresolved'] : ['probably']).not('standing', 'in', '(joke,hypothetical,agenda)')
    .neq('method', 'confirmed').neq('not_on_file', true)
    .order('said_at', { ascending: false, nullsFirst: false }).order('created_at', { ascending: false })
    .limit(Math.min(opts.limit ?? REVIEW_LIMIT, REVIEW_LIMIT));
  if (error) throw error;
  const rows = ((data ?? []) as MemoryRow[])
    // A title-only mention is never a review row of its own (GET-1157).
    .filter(r => r.owner_user_id === opts.viewerUserId && r.method !== 'confirmed' && !r.not_on_file && !r.from_title)
    .filter(r => !!opts.entityId || r.tier === 'probably');
  if (!rows.length) return [];

  const current = [...new Set(rows.map(r => r.resolved_entity_id).filter((id): id is string => !!id))];
  const pool = await loadResolutionPool(supabase, workspaceId, {
    names: rows.map(r => ({ name: r.spoken_name, kind: r.mention_kind })), scopeEntityIds: current, ownerUserId: opts.viewerUserId,
  });
  const book = await visibleBook(supabase, workspaceId, opts.viewerUserId, { isAdmin: !!opts.isAdmin });
  const hidden = (await privateHiddenIds(supabase, workspaceId, opts.viewerUserId)).ids;
  const may = (p: RecordProfile) => !p.private && !hidden.has(p.id) && inBook(book, p.id);
  const byId = new Map(pool.profiles.map(p => [p.id, p]));

  const out = rows.map((r) => {
    const turnedDown = new Set(r.rejected_entity_ids ?? []);
    const ctx = { profiles: pool.profiles.filter(may), aliases: pool.aliases, rejections: pool.rejections, scopeEntityIds: r.resolved_entity_id ? [r.resolved_entity_id] : [] };
    const picks: RecordProfile[] = [];
    // A Probably row's current pick comes first, whatever retrieval ranks.
    const now = r.resolved_entity_id ? byId.get(r.resolved_entity_id) : undefined;
    if (now && now.kind === r.mention_kind && may(now)) picks.push(now);
    for (const c of retrieveCandidates({ name: r.spoken_name, kind: r.mention_kind }, ctx, REVIEW_CANDIDATES + 2)) {
      if (picks.length >= REVIEW_CANDIDATES) break;
      if (!turnedDown.has(c.entityId) && !picks.some(p => p.id === c.entityId)) picks.push(c.profile);
    }
    const candidates = picks.filter(p => !turnedDown.has(p.id)).slice(0, REVIEW_CANDIDATES)
      .map((p): ReviewCandidate => ({ id: p.id, kind: p.kind, name: p.name, profile: reviewProfileLine(p), domain: p.domain ?? null }));
    return { ...r, candidates };
  });
  if (!opts.entityId) return out;
  return out.filter(r => r.resolved_entity_id !== opts.entityId && r.candidates.some(c => c.id === opts.entityId));
}
