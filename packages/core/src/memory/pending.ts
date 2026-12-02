/**
 * Store raw, bind late (GET-1152, cold start). A backfill starts with an empty memory, so a mention
 * read early ("the London team", "Tia") has nobody to resolve to; later calls fill the profiles in.
 * resolvePending runs the same loop again over every mention still open, from what is STORED: the
 * quote, the why and the spoken name. No source is read again.
 *
 *   open      tier Probably or Unresolved; never a confirmed row, a joke, a hypothetical or an agenda line.
 *   pool      rebuilt per owner: the records the owner may see (never someone else's personal record,
 *             never outside their book on a closed workspace, never our own people), with today's
 *             profiles, plus records a description finds ("london" in a place or a fact on file).
 *   judge     ONE call per source with open mentions to judge, capped per run (maxJudgeCalls). A mention
 *             whose candidates have not changed since it was last judged is not asked again
 *             (memory_mentions.retry_key), so a nightly run over an unchanged memory costs nothing.
 *   write     update_memory_resolution: a row only ever moves up (Unresolved → Probably → Linked), never
 *             onto a record turned down for it, never over a confirmation. Run it twice: nothing changes.
 *   not on file  an Unresolved row the pass found no candidate for at all ("my parents", a name nobody
 *             has a record for) is flagged not_on_file: quiet, never in Review, never grouped. It stays
 *             open, so every later pass checks it again; the pass that finds a candidate clears it.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { normalizeName, soundKey } from './names.js';
import { retrieveCandidates, resolveMentions, decisive, type Candidate, type JudgeFn } from './resolve.js';
import { loadResolutionPool } from './store.js';
import { extractDescriptors, isStrongDescriptor, descriptorValue } from './descriptors.js';
import type { RecordProfile, MemoryEntityKind } from './profile.js';
import { UNLINKABLE_STANDINGS, type AliasRow, type MemoryRow, type MemoryTier, type SpokenMention } from './types.js';
import { getInternalEntityIds } from '../db/teamMembers.js';
import { visibleBook, inBook } from '../policy/visibility.js';
import { nameRejected, type AliasRejection, type Calibration } from './learning.js';

export const OPEN_TIERS: MemoryTier[] = ['probably', 'unresolved'];
/** Open rows one run reads, oldest first. A run that fills it leaves the rest to the next. */
export const PENDING_ROW_LIMIT = 400;
/** Judge calls one run may make, across every owner. One call is one source. */
export const MAX_JUDGE_CALLS = 25;
/** Failed judge calls after which a run stops asking: the model is down or out of credit, and every
 *  further call would fail the same way. The sources it did not ask stay open for the next run. */
export const MAX_JUDGE_FAILURES = 2;
const NAME_CHUNK = 40;
const ATTRIBUTE_WORDS = 15;
const ATTRIBUTE_LIMIT = 60;

export type PendingRow = MemoryRow & { retry_key?: string | null };

/** One row's new resolution, as update_memory_resolution takes it. */
export interface ResolutionUpdate {
  id: string;
  /** True when this is a better link; false when only retry_key moves. */
  resolve: boolean;
  resolved_entity_id: string | null;
  tier: MemoryTier;
  method: string;
  evidence: string | null;
  confidence: number | null;
  retry_key: string | null;
}

const RANK: Record<MemoryTier, number> = { unresolved: 0, probably: 1, linked: 2 };

/** Open for a later pass: Probably or Unresolved, not confirmed, and linkable at all. */
export function isOpenRow(r: Pick<MemoryRow, 'tier' | 'method' | 'standing'>): boolean {
  return (r.tier === 'probably' || r.tier === 'unresolved') && r.method !== 'confirmed' && !UNLINKABLE_STANDINGS.has(r.standing);
}

/** FNV-1a, hex: a short stable fingerprint. */
function fingerprint(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return (h >>> 0).toString(16).padStart(8, '0');
}

/** What a mention was last judged against: its candidates as the judge saw them, and the scope. A
 *  new record, a richer profile or a new alias changes it, and the mention is asked again. */
export function pendingKey(cands: Candidate[], scope: Iterable<string>): string {
  return `v1:${fingerprint(JSON.stringify([cands.map(c => [c.entityId, c.matchedOn, c.inScope, c.profile.line]), [...new Set(scope)].sort()]))}`;
}

const asMention = (r: PendingRow): SpokenMention => ({
  name: r.spoken_name, kind: r.mention_kind, quote: r.quote, why: r.why, share: r.share, speaker: r.speaker,
  standing: r.standing, sensitive: r.sensitive, ...(r.from_title ? { fromTitle: true } : {}),
});

export interface PlanPendingInput {
  /** One owner's open rows. */
  rows: PendingRow[];
  /** Rows already linked on the same sources: the records each conversation is about (its scope). */
  linked: Pick<MemoryRow, 'source_kind' | 'source_id' | 'resolved_entity_id'>[];
  /** Only records this owner may see. */
  profiles: RecordProfile[];
  aliases: AliasRow[];
  /** "Not them" names (GET-1157): those records are never offered for them. */
  rejections?: AliasRejection[];
  /** This workspace's calibration (GET-1157). */
  calibration?: Calibration;
  judge: JudgeFn | null;
  maxJudgeCalls?: number;
  /** Failures already spent this run (resolvePending carries them across owners). */
  judgeFailedBefore?: number;
}

export interface PlanPendingOutput {
  updates: ResolutionUpdate[];
  /** Sources looked at, judge calls made, and sources left for the next run by the cap. */
  sources: number;
  judgeCalls: number;
  capped: number;
  /** Judge calls that came back with no usable answer (an outage, a billing error, garbage). Those
   *  sources keep no retry key, so the next run asks them again. */
  judgeFailed: number;
  /** Unresolved rows with no candidate at all, not yet flagged: they go quiet (not on file). */
  notOnFile: string[];
  /** Rows flagged not on file that now have a candidate: back in play. */
  backOnFile: string[];
}

const sourceKey = (r: Pick<MemoryRow, 'source_kind' | 'source_id'>) => `${r.source_kind}|${r.source_id}`;
const time = (v: string | null | undefined) => (v ? Date.parse(v) : Infinity);

/**
 * The pass itself, pure but for the injected judge: open rows in, the updates to write out. Sources
 * oldest first (the cold ones), one judge call per source that has a mention worth asking about.
 */
export async function planPendingResolution(input: PlanPendingInput): Promise<PlanPendingOutput> {
  const max = input.maxJudgeCalls ?? MAX_JUDGE_CALLS;
  const byId = new Map(input.profiles.map(p => [p.id, p]));
  const bySource = new Map<string, PendingRow[]>();
  for (const r of input.rows) {
    if (!isOpenRow(r) || !r.spoken_name?.trim()) continue;
    const k = sourceKey(r);
    bySource.set(k, [...(bySource.get(k) ?? []), r]);
  }
  const scopes = new Map<string, Set<string>>();
  for (const l of input.linked) {
    if (!l.resolved_entity_id) continue;
    const k = sourceKey(l);
    const s = scopes.get(k) ?? new Set<string>();
    s.add(l.resolved_entity_id);
    // A person on the call brings their company: "Tia" on a call with Harborline's Rowan.
    const co = byId.get(l.resolved_entity_id)?.companyId;
    if (co) s.add(co);
    scopes.set(k, s);
  }
  const order = [...bySource.entries()].sort(([ka, a], [kb, b]) =>
    Math.min(...a.map(r => time(r.said_at))) - Math.min(...b.map(r => time(r.said_at))) || ka.localeCompare(kb));

  const updates: ResolutionUpdate[] = [];
  const notOnFile: string[] = [], backOnFile: string[] = [];
  let sources = 0, judgeCalls = 0, capped = 0, judgeFailed = 0;
  const failedBefore = input.judgeFailedBefore ?? 0;
  for (const [k, rows] of order) {
    const scope = [...(scopes.get(k) ?? [])];
    const ctx = { profiles: input.profiles, aliases: input.aliases, scopeEntityIds: scope, rejections: input.rejections ?? [] };
    type Work = { r: PendingRow; key: string; needsJudge: boolean };
    const work: Work[] = [];
    for (const r of rows) {
      const turned = new Set(r.rejected_entity_ids ?? []);
      // A Probably pick whose kind of match this workspace has nearly always said Yes to: linked now,
      // marked 'history', no model call (GET-1157 calibration).
      if (r.tier === 'probably' && r.resolved_entity_id && !turned.has(r.resolved_entity_id) && byId.has(r.resolved_entity_id)
        && r.match_kind && input.calibration?.[r.match_kind] === 'auto_link'
        && !nameRejected(input.rejections, r.spoken_name, r.mention_kind, r.resolved_entity_id)) {
        updates.push({ id: r.id, resolve: true, resolved_entity_id: r.resolved_entity_id, tier: 'linked', method: 'history',
          evidence: ['history', r.evidence].filter(Boolean).join(' · '), confidence: r.confidence, retry_key: r.retry_key ?? null });
        continue;
      }
      const cands = retrieveCandidates({ name: r.spoken_name, kind: r.mention_kind }, ctx).filter(c => !turned.has(c.entityId));
      if (!cands.length) {
        if (r.tier === 'unresolved' && !r.not_on_file) notOnFile.push(r.id);
        continue;
      }
      if (r.not_on_file) backOnFile.push(r.id);
      const key = pendingKey(cands, scope);
      const settled = !!decisive(cands);
      // Judged before against the very same candidates: asking again would say the same.
      if (!settled && key === r.retry_key) continue;
      work.push({ r, key, needsJudge: !settled });
    }
    if (!work.length) continue;
    sources++;
    let judge: JudgeFn | null = null;
    if (work.some(w => w.needsJudge) && input.judge) {
      if (judgeCalls < max && failedBefore + judgeFailed < MAX_JUDGE_FAILURES) judge = input.judge;
      else capped++;
    }
    const batch = judge ? work : work.filter(w => !w.needsJudge);
    if (!batch.length) continue;
    // The source as stored: its quotes. Cited words are grounded here and nowhere else.
    const text = rows.map(r => r.quote).filter(Boolean).join('\n');
    const res = await resolveMentions({
      mentions: batch.map(w => asMention(w.r)), source: text, title: batch[0].r.source_title,
      peopleOnCall: 2, profiles: input.profiles, aliases: input.aliases, scopeEntityIds: scope, rejections: input.rejections ?? [],
      ownNames: [], teamNames: [], visibility: 'personal', judge, calibration: input.calibration,
    });
    if (res.judged !== 'skipped') judgeCalls++;
    if (res.judged === 'failed') judgeFailed++;
    res.mentions.forEach((m, i) => {
      const w = batch[i];
      if (!w || m.folded) return;
      const r = w.r;
      const turned = new Set(r.rejected_entity_ids ?? []);
      const answered = !w.needsJudge || res.judged === 'answered';
      const better = !!m.entityId && !turned.has(m.entityId) && m.tier !== 'unresolved'
        && ['alias', 'identifier', 'judge', 'history'].includes(m.method) && RANK[m.tier] > RANK[r.tier];
      const keyMoved = answered && w.key !== (r.retry_key ?? null);
      if (!better && !keyMoved) return;
      updates.push({
        id: r.id, resolve: better,
        resolved_entity_id: better ? m.entityId : r.resolved_entity_id,
        tier: better ? m.tier : r.tier,
        method: better ? m.method : r.method,
        evidence: better ? [m.evidence, m.failures.length ? `checks: ${m.failures.join(', ')}` : null, 'later pass'].filter(Boolean).join(' · ') : r.evidence,
        confidence: better ? m.confidence : r.confidence,
        retry_key: answered ? w.key : null,
      });
    });
  }
  return { updates, sources, judgeCalls, capped, judgeFailed, notOnFile, backOnFile };
}

/** Words a description searches records by: "the London team" → london; "Icelandic friend" → iceland. */
export function attributeWords(rows: Pick<MemoryRow, 'spoken_name' | 'mention_kind'>[]): string[] {
  const out = new Set<string>();
  for (const r of rows) {
    for (const t of extractDescriptors(r.spoken_name, { looseOrgs: true })) if (isStrongDescriptor(t)) out.add(descriptorValue(t));
  }
  return [...out].filter(w => w.length >= 3 && /^[a-z0-9 ]+$/.test(w)).slice(0, ATTRIBUTE_WORDS);
}

/**
 * Records a description points at: companies whose place or industry holds the word, people whose
 * city, country or title does, and records whose claims say it ("Fernway is based in London").
 * Ids only; loadResolutionPool builds their profiles and marks the ones the owner may not see.
 */
export async function describedRecordIds(supabase: SupabaseClient, workspaceId: string, words: string[]): Promise<string[]> {
  if (!words.length) return [];
  const ids = new Set<string>();
  const any = (cols: string[]) => words.flatMap(w => cols.map(c => `${c}.ilike.%${w}%`)).join(',');
  const { data: cos } = await supabase.from('companies').select('id').eq('workspace_id', workspaceId)
    .or(any(['location', 'industry'])).order('id', { ascending: true }).limit(ATTRIBUTE_LIMIT);
  for (const r of (cos ?? []) as { id: string }[]) ids.add(r.id);
  const { data: ppl } = await supabase.from('contacts').select('id').eq('workspace_id', workspaceId)
    .or(any(['city', 'country', 'job_title'])).order('id', { ascending: true }).limit(ATTRIBUTE_LIMIT);
  for (const r of (ppl ?? []) as { id: string }[]) ids.add(r.id);
  const { data: cl } = await supabase.from('claims').select('entity_id').eq('workspace_id', workspaceId)
    .like('property', 'note.%').is('invalid_at', null).or(any(['value->>content']))
    .order('entity_id', { ascending: true }).limit(ATTRIBUTE_LIMIT);
  for (const r of (cl ?? []) as { entity_id: string }[]) ids.add(r.entity_id);
  return [...ids];
}

/** The pool for one owner's open rows: by name (in chunks), by scope, and by description. */
export async function loadPendingPool(
  supabase: SupabaseClient, workspaceId: string,
  input: { ownerUserId: string | null; rows: Pick<MemoryRow, 'spoken_name' | 'mention_kind'>[]; scopeEntityIds: string[]; extraWords?: string[] },
): Promise<{ profiles: RecordProfile[]; aliases: AliasRow[]; rejections: AliasRejection[]; calibration: Calibration }> {
  const seen = new Set<string>();
  const names: { name: string; kind: MemoryEntityKind }[] = [];
  for (const r of input.rows) {
    const k = `${r.mention_kind}|${normalizeName(r.spoken_name, r.mention_kind)}`;
    if (seen.has(k)) continue;
    seen.add(k);
    names.push({ name: r.spoken_name, kind: r.mention_kind });
  }
  const described = await describedRecordIds(supabase, workspaceId, [...new Set([...attributeWords(input.rows), ...(input.extraWords ?? [])])]);
  const profiles = new Map<string, RecordProfile>();
  const aliases = new Map<string, AliasRow>();
  const rejections = new Map<string, AliasRejection>();
  let calibration: Calibration = {};
  for (let i = 0; i < Math.max(1, names.length); i += NAME_CHUNK) {
    const first = i === 0;
    const pool = await loadResolutionPool(supabase, workspaceId, {
      names: names.slice(i, i + NAME_CHUNK), ownerUserId: input.ownerUserId,
      scopeEntityIds: first ? input.scopeEntityIds : [], entityIds: first ? described : [],
    });
    for (const p of pool.profiles) {
      const prev = profiles.get(p.id);
      if (!prev || p.names.length > prev.names.length) profiles.set(p.id, p);
    }
    for (const a of pool.aliases) aliases.set(`${a.entityId}|${a.normalized}|${a.scopeEntityId ?? ''}`, a);
    for (const r of pool.rejections ?? []) rejections.set(`${r.entityId}|${r.normalized}`, r);
    if (first) calibration = pool.calibration ?? {};
  }
  return { profiles: [...profiles.values()], aliases: [...aliases.values()], rejections: [...rejections.values()], calibration };
}

export interface ResolvePendingInput {
  workspaceId: string;
  /** One owner's rows; null for rows with no owner; omitted for every owner. */
  ownerUserId?: string | null;
  /** Only rows written at or after this time (ISO). Omitted: every open row. */
  sinceSource?: string | null;
  /** Only rows said as one of these names, or a sound-alike (the pass after a confirmation). */
  names?: string[] | null;
  /** The model. Null: code only (aliases and identifiers), no model call. */
  judge: JudgeFn | null;
  maxJudgeCalls?: number;
  rowLimit?: number;
}

export interface ResolvePendingResult {
  open: number;
  sources: number;
  judgeCalls: number;
  capped: number;
  /** Judge calls with no usable answer; after MAX_JUDGE_FAILURES the run stops asking. */
  judgeFailed: number;
  changed: number;
  linked: number;
  probably: number;
  /** Rows that went quiet this run (nothing on file could be them), and rows that came back. */
  notOnFile: number;
  backOnFile: number;
}

/** Load the open rows a pass reads. */
export async function loadOpenMentions(
  supabase: SupabaseClient, workspaceId: string,
  opts: { ownerUserId?: string | null; sinceSource?: string | null; limit?: number },
): Promise<PendingRow[]> {
  let q = supabase.from('memory_mentions').select('*').eq('workspace_id', workspaceId)
    .in('tier', OPEN_TIERS).neq('method', 'confirmed').not('standing', 'in', '(joke,hypothetical,agenda)');
  if (opts.ownerUserId !== undefined) q = opts.ownerUserId ? q.eq('owner_user_id', opts.ownerUserId) : q.is('owner_user_id', null);
  if (opts.sinceSource) q = q.gte('created_at', opts.sinceSource);
  const { data, error } = await q.order('said_at', { ascending: true, nullsFirst: false }).order('id', { ascending: true })
    .limit(Math.min(opts.limit ?? PENDING_ROW_LIMIT, PENDING_ROW_LIMIT));
  if (error) throw error;
  return ((data ?? []) as PendingRow[]).filter(r => isOpenRow(r) && (opts.ownerUserId === undefined || (r.owner_user_id ?? null) === (opts.ownerUserId ?? null)));
}

/** Rows said as one of `names`: the same compare shape or the same sound-alike key. */
export function sameNameRows<T extends Pick<MemoryRow, 'spoken_name' | 'mention_kind'>>(rows: T[], names: string[]): T[] {
  const norms = new Set<string>(), keys = new Set<string>();
  for (const n of names) for (const kind of ['person', 'company'] as const) {
    const x = normalizeName(n, kind); if (x) norms.add(`${kind}|${x}`);
    const k = soundKey(n, kind); if (k) keys.add(`${kind}|${k}`);
  }
  return rows.filter(r => norms.has(`${r.mention_kind}|${normalizeName(r.spoken_name, r.mention_kind)}`)
    || keys.has(`${r.mention_kind}|${soundKey(r.spoken_name, r.mention_kind)}`));
}

/** Rows already linked on these sources, for scope. */
async function linkedOnSources(supabase: SupabaseClient, workspaceId: string, rows: PendingRow[]): Promise<PendingRow[]> {
  const sources = [...new Set(rows.map(r => r.source_id))];
  const out: PendingRow[] = [];
  for (let i = 0; i < sources.length; i += 100) {
    const { data, error } = await supabase.from('memory_mentions').select('source_kind, source_id, resolved_entity_id, owner_user_id')
      .eq('workspace_id', workspaceId).eq('tier', 'linked').in('source_id', sources.slice(i, i + 100)).limit(2000);
    if (error) throw error;
    out.push(...((data ?? []) as PendingRow[]));
  }
  return out;
}

/** Whether this member reads every account (owner or admin role). */
async function isAdminMember(supabase: SupabaseClient, workspaceId: string, userId: string): Promise<boolean> {
  const { data } = await supabase.from('workspace_members').select('role').eq('workspace_id', workspaceId).eq('user_id', userId).maybeSingle();
  return ['owner', 'admin'].includes(String((data as { role?: string } | null)?.role ?? ''));
}

/** Flag (or clear) not_on_file on open rows. Never a confirmed row; the flag only ever sits on an
 *  Unresolved one. Returns how many rows it was asked to change. */
export async function setNotOnFile(supabase: SupabaseClient, workspaceId: string, ids: string[], value: boolean): Promise<number> {
  for (let i = 0; i < ids.length; i += 100) {
    let q = supabase.from('memory_mentions').update({ not_on_file: value })
      .eq('workspace_id', workspaceId).in('id', ids.slice(i, i + 100)).neq('method', 'confirmed');
    if (value) q = q.eq('tier', 'unresolved');
    const { error } = await q;
    if (error) throw error;
  }
  return ids.length;
}

/**
 * Re-resolve every open mention (one owner's, or everyone's, one owner at a time), from what is
 * stored. Safe to run any time and as often as wanted: a row only moves up, and an unchanged memory
 * asks the judge nothing.
 */
export async function resolvePending(supabase: SupabaseClient, input: ResolvePendingInput): Promise<ResolvePendingResult> {
  const out: ResolvePendingResult = { open: 0, sources: 0, judgeCalls: 0, capped: 0, judgeFailed: 0, changed: 0, linked: 0, probably: 0, notOnFile: 0, backOnFile: 0 };
  let rows = await loadOpenMentions(supabase, input.workspaceId, { ownerUserId: input.ownerUserId, sinceSource: input.sinceSource, limit: input.rowLimit });
  if (input.names?.length) rows = sameNameRows(rows, input.names);
  out.open = rows.length;
  if (!rows.length) return out;
  const team = await getInternalEntityIds(supabase, input.workspaceId).catch(() => new Set<string>());
  const linkedAll = await linkedOnSources(supabase, input.workspaceId, rows);

  const owners = new Map<string, PendingRow[]>();
  for (const r of rows) owners.set(r.owner_user_id ?? '', [...(owners.get(r.owner_user_id ?? '') ?? []), r]);
  for (const [ownerKey, own] of owners) {
    const owner = ownerKey || null;
    // The same owner's linked rows only: a teammate's personal link says nothing to this owner.
    const linked = linkedAll.filter(l => (l.owner_user_id ?? null) === owner && l.resolved_entity_id);
    const pool = await loadPendingPool(supabase, input.workspaceId, {
      ownerUserId: owner, rows: own, scopeEntityIds: [...new Set(linked.map(l => String(l.resolved_entity_id)))],
    });
    // What this owner may see: loadResolutionPool already marks someone else's personal records
    // private (never a candidate); on a closed workspace the owner's book holds too.
    const book = owner ? await visibleBook(supabase, input.workspaceId, owner, { isAdmin: await isAdminMember(supabase, input.workspaceId, owner) }) : null;
    const profiles = pool.profiles.filter(p => !team.has(p.id) && !p.private && inBook(book, p.id));
    const aliases = pool.aliases.filter(a => !team.has(a.entityId));
    const plan = await planPendingResolution({
      rows: own, linked, profiles, aliases, rejections: pool.rejections, calibration: pool.calibration, judge: input.judge,
      maxJudgeCalls: Math.max(0, (input.maxJudgeCalls ?? MAX_JUDGE_CALLS) - out.judgeCalls),
      judgeFailedBefore: out.judgeFailed,
    });
    out.sources += plan.sources;
    out.judgeCalls += plan.judgeCalls;
    out.capped += plan.capped;
    out.judgeFailed += plan.judgeFailed;
    // Back on file first, so a row that moves up this run never carries the quiet flag.
    out.backOnFile += await setNotOnFile(supabase, input.workspaceId, plan.backOnFile, false);
    out.notOnFile += await setNotOnFile(supabase, input.workspaceId, plan.notOnFile, true);
    if (!plan.updates.length) continue;
    const { data, error } = await supabase.rpc('update_memory_resolution', { p_workspace: input.workspaceId, p_rows: plan.updates });
    if (error) throw error;
    out.changed += typeof data === 'number' ? data : plan.updates.filter(u => u.resolve).length;
    out.linked += plan.updates.filter(u => u.resolve && u.tier === 'linked').length;
    out.probably += plan.updates.filter(u => u.resolve && u.tier === 'probably').length;
  }
  return out;
}
