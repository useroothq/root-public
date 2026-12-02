/**
 * Review groups (GET-1152, cold start): the mentions still open after resolvePending, grouped across
 * sources by what they share. "The London team", "my Icelandic friend building a PE OS" and "Aron
 * Knowtham" on three calls share london, iceland, pe and the job offer: one question, "Are these all
 * Theo Lind?", instead of three.
 *
 *   cluster   code only: descriptors from each mention's stored quote, why and spoken name
 *             (descriptors.ts), plus the name's sound-alike key. Two mentions of the same kind join
 *             when what they share weighs enough (MIN_EDGE). A group spans at least two sources.
 *   propose   one record per group when its profile matches enough of the group's descriptors and
 *             clearly beats the next one; otherwise the group asks "new person?" / "new company?".
 *   store     memory_review_groups, per owner, rewritten by replace_memory_review_groups: an open group
 *             nobody answered is replaced, an answered one is never asked again.
 *   answer    accept links every mention (method 'confirmed', a scoped alias per distinct spoken name,
 *             learn.ts) and reruns resolvePending for that owner; reject records the candidate on each
 *             mention's rejected_entity_ids so it is never linked to them again.
 *
 * A group holds one owner's mentions only, so a personal mention never reaches a teammate's review.
 *
 * Only real questions (GET-1152, review noise): a group is built from Unresolved mentions that are on
 * file (not_on_file rows are quiet, Probably rows are their own question), never from our own or our
 * people's names (ownExclusions), needs two mentions and a descriptor in common, and without a record
 * to propose it must share a place plus a role or an org (strongPair).
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { normalizeName } from './names.js';
import { mentionDescriptors, nameSoundKey, descriptorKind, DESCRIPTOR_WEIGHT, isStrongDescriptor, nameLikeWords } from './descriptors.js';
import type { RecordProfile, MemoryEntityKind } from './profile.js';
import type { MemoryRow } from './types.js';
import { loadOpenMentions, loadPendingPool, resolvePending, type PendingRow } from './pending.js';
import { confirmMention, rejectMention, saveNegativeAlias } from './learn.js';
import { reviewProfileLine, loadResolutionPool, listReviewMentions } from './store.js';
import { getInternalEntityIds } from '../db/teamMembers.js';
import { contextPackForCall } from './contextPack.js';
import { privateHiddenIds, visibleBook, inBook } from '../policy/visibility.js';
import {
  isTitleQuote, reviewBundleKey, nameRejected, loadCalibration, recordReviewAnswer, type AliasRejection,
} from './learning.js';

/** What two mentions must share to be the same one: e.g. a place and a term, or a name and a place. */
export const MIN_EDGE = 4;
/** A group bigger than this is too vague to ask about. */
export const MAX_GROUP = 12;
/** A record is proposed only on this much in common, and this far ahead of the next. */
export const MIN_CANDIDATE = 5;
export const CANDIDATE_LEAD = 2;
/** Descriptors a group shows. */
const SHOWN = 6;

export interface MentionCluster {
  kind: MemoryEntityKind;
  mentionIds: string[];
  sourceIds: string[];
  /** What the group's mentions share, strongest first: the group's label. */
  descriptors: string[];
  /** Everything any of them says, for the candidate. */
  allDescriptors: string[];
  names: string[];
}

const weight = (tags: Iterable<string>) => [...tags].reduce((s, t) => s + DESCRIPTOR_WEIGHT[descriptorKind(t)], 0);

/** The same name: 4 on the same compare shape or full sound key of a two-word name, 3 on one word. */
function nameScore(a: Pick<MemoryRow, 'spoken_name' | 'mention_kind'>, b: Pick<MemoryRow, 'spoken_name' | 'mention_kind'>): number {
  const ka = nameSoundKey(a.spoken_name, a.mention_kind), kb = nameSoundKey(b.spoken_name, b.mention_kind);
  if (!ka || !kb) return 0;
  const na = normalizeName(a.spoken_name, a.mention_kind), nb = normalizeName(b.spoken_name, b.mention_kind);
  const multi = na.includes(' ') && nb.includes(' ');
  if (na === nb || ka === kb) return multi ? 4 : 3;
  // "Aron" and "Aron Knowtham": the first word sounds the same.
  if (ka.split(' ')[0] === kb.split(' ')[0]) return 2;
  return 0;
}

/**
 * Group open mentions across sources. Pure. Same kind only; a pair joins when shared descriptors and
 * names weigh MIN_EDGE or more, with at least two things in common (a name match counts as one).
 */
export function clusterOpenMentions(rows: PendingRow[], opts: { exclude?: string[]; orgs?: Iterable<string> } = {}): MentionCluster[] {
  const orgs = [...(opts.orgs ?? [])];
  // Not on file: quiet, never grouped. A title is not a quote (GET-1157): never grouped either.
  const items = rows.filter(r => !r.not_on_file && !r.from_title && !isTitleQuote(r.quote, r.source_title)).map(r => ({ r, tags: new Set(mentionDescriptors(r, { exclude: opts.exclude, orgs })) }));
  const parent = items.map((_, i) => i);
  const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  for (let i = 0; i < items.length; i++) {
    for (let j = i + 1; j < items.length; j++) {
      const a = items[i], b = items[j];
      if (a.r.mention_kind !== b.r.mention_kind) continue;
      const shared = [...a.tags].filter(t => b.tags.has(t));
      const ns = nameScore(a.r, b.r);
      const things = shared.length + (ns ? 1 : 0);
      if (weight(shared) + ns >= MIN_EDGE && things >= 2) parent[find(i)] = find(j);
      // The same full name twice needs nothing else.
      else if (ns >= 4) parent[find(i)] = find(j);
    }
  }
  const groups = new Map<number, typeof items>();
  items.forEach((it, i) => groups.set(find(i), [...(groups.get(find(i)) ?? []), it]));
  const out: MentionCluster[] = [];
  for (const g of groups.values()) {
    const sources = [...new Set(g.map(x => `${x.r.source_kind}|${x.r.source_id}`))];
    if (g.length < 2 || sources.length < 2 || g.length > MAX_GROUP) continue;
    const count = new Map<string, number>();
    for (const x of g) for (const t of x.tags) count.set(t, (count.get(t) ?? 0) + 1);
    const byWeight = (a: string, b: string) => DESCRIPTOR_WEIGHT[descriptorKind(b)] - DESCRIPTOR_WEIGHT[descriptorKind(a)] || (count.get(b)! - count.get(a)!) || a.localeCompare(b);
    const descriptors = [...count].filter(([, n]) => n >= 2).map(([t]) => t).sort(byWeight).slice(0, SHOWN);
    // Nothing in common to show (joined on a name alone): not a question worth asking.
    if (!descriptors.length) continue;
    out.push({
      kind: g[0].r.mention_kind,
      mentionIds: g.map(x => x.r.id).sort(),
      sourceIds: [...new Set(g.map(x => x.r.source_id))].sort(),
      descriptors,
      allDescriptors: [...count.keys()].sort(),
      names: [...new Set(g.map(x => x.r.spoken_name.trim()))],
    });
  }
  return out.sort((a, b) => b.mentionIds.length - a.mentionIds.length || a.mentionIds[0].localeCompare(b.mentionIds[0]));
}

/**
 * The one record a group could be, or null ("new person?"). Pure. A record scores on the group's
 * descriptors it shares (weighted) plus a name match; it needs MIN_CANDIDATE, two things in common,
 * and a clear lead. Never a record any of the mentions was turned down for, never a personal one.
 */
export function proposeCandidate(cluster: MentionCluster, rows: PendingRow[], profiles: RecordProfile[], rejections: AliasRejection[] = []): { entityId: string | null; score: number } {
  const mine = rows.filter(r => cluster.mentionIds.includes(r.id));
  const turned = new Set(mine.flatMap(r => r.rejected_entity_ids ?? []));
  // A record turned down for one of the group's names ("Not them", GET-1157) is never proposed for it.
  for (const p of profiles) if (mine.some(r => nameRejected(rejections, r.spoken_name, r.mention_kind, p.id))) turned.add(p.id);
  const tags = new Set(cluster.allDescriptors);
  const scored: { id: string; score: number }[] = [];
  for (const p of profiles) {
    if (p.kind !== cluster.kind || p.private || turned.has(p.id)) continue;
    const shared = (p.descriptors ?? []).filter(d => tags.has(d) && isStrongDescriptor(d));
    let name = 0;
    for (const r of mine) {
      const n = normalizeName(r.spoken_name, r.mention_kind);
      const k = nameSoundKey(r.spoken_name, r.mention_kind);
      if (p.normalized.includes(n)) name = Math.max(name, 4);
      else if (k && (p.soundKeys.includes(k) || p.soundKeys.some(x => x.split(' ')[0] === k.split(' ')[0]))) name = Math.max(name, 3);
    }
    const things = shared.length + (name ? 1 : 0);
    const score = weight(shared) + name;
    if (things >= 2 && score >= MIN_CANDIDATE) scored.push({ id: p.id, score });
  }
  scored.sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
  if (!scored.length) return { entityId: null, score: 0 };
  if (scored[1] && scored[0].score - scored[1].score < CANDIDATE_LEAD) return { entityId: null, score: scored[0].score };
  return { entityId: scored[0].id, score: scored[0].score };
}

/** Strong enough to ask "new person?" with no record to propose: a place plus a role or an org. */
export function strongPair(descriptors: string[]): boolean {
  const kinds = new Set(descriptors.map(descriptorKind));
  return kinds.has('place') && (kinds.has('role') || kinds.has('org'));
}

/** Whether a group is a real question: two mentions or more, a descriptor in common, and a record to
 *  propose or a strong pair. Pure. */
export function isReviewableGroup(g: { mentionIds?: string[]; mention_ids?: string[]; descriptors: string[] }, candidate: string | null): boolean {
  const n = (g.mentionIds ?? g.mention_ids ?? []).length;
  return n >= 2 && g.descriptors.length > 0 && (!!candidate || strongPair(g.descriptors));
}

/** A group's identity: its mentions and the record it proposes. The same proposal again is the
 *  same group; the same mentions with another record are a new question. */
export function groupKey(mentionIds: string[], candidateEntityId: string | null = null): string {
  let h = 0x811c9dc5;
  const s = `${[...mentionIds].sort().join(',')}|${candidateEntityId ?? ''}`;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return `g1:${(h >>> 0).toString(16).padStart(8, '0')}:${mentionIds.length}`;
}

/**
 * Words of our own, never a descriptor: our company's names and known mishearings, the owner's and every
 * teammate's name and aliases, and the name part of their addresses ("bennet.glinder@…"). Our
 * company in every quote would join everything; the owner and a co-founder are on every call. Read
 * from the context pack (contextPack.ts), the same "who we are" the router and the resolver use.
 */
export async function ownExclusions(supabase: SupabaseClient, workspaceId: string, ownerUserId: string | null): Promise<string[]> {
  const pack = await contextPackForCall(supabase, workspaceId, { ownerUserId, participants: [] });
  const local = (email: string) => email.split('@')[0].split(/[._+-]+/).filter(w => /^[a-z]{3,}$/i.test(w));
  return [...new Set([
    ...pack.owner.ourNames, ...(pack.owner.name ? [pack.owner.name] : []), ...pack.owner.aliases,
    ...pack.owner.teammates.flatMap(t => [...(t.name ? [t.name] : []), ...t.aliases, ...t.emails.flatMap(local)]),
  ].map(s => String(s ?? '').trim()).filter(Boolean))];
}

/** Of these capitalised words, the ones that are a company on file (a word of its name or its domain). */
export async function orgWordsOnFile(supabase: SupabaseClient, workspaceId: string, words: string[]): Promise<string[]> {
  const ws = [...new Set(words.filter(w => /^[a-z0-9&-]{3,}$/.test(w)))];
  const hit = new Set<string>();
  for (let i = 0; i < ws.length; i += 30) {
    const chunk = ws.slice(i, i + 30);
    const { data, error } = await supabase.from('companies').select('name, domain').eq('workspace_id', workspaceId)
      .or(chunk.flatMap(w => [`name.ilike.%${w}%`, `domain.ilike.%${w}%`]).join(',')).limit(500);
    if (error) throw error;
    for (const c of (data ?? []) as { name?: string | null; domain?: string | null }[]) {
      const own = new Set([...normalizeName(String(c.name ?? ''), 'company').split(' '), String(c.domain ?? '').toLowerCase().split('.')[0]]);
      for (const w of chunk) if (own.has(w)) hit.add(w);
    }
  }
  return [...hit];
}

/**
 * Rewrite one owner's open groups from their open mentions. Code only. Returns how many groups are
 * open for them afterwards.
 */
export async function groupOpenMentions(
  supabase: SupabaseClient, workspaceId: string, input: { ownerUserId: string },
): Promise<{ groups: number; open: number }> {
  const owner = input.ownerUserId;
  // Unresolved and on file only: a Probably row is its own question, a not-on-file row is quiet.
  const rows = (await loadOpenMentions(supabase, workspaceId, { ownerUserId: owner })).filter(r => r.tier === 'unresolved' && !r.not_on_file);
  const exclude = await ownExclusions(supabase, workspaceId, owner).catch(() => [] as string[]);
  const named = [...new Set(rows.flatMap(r => nameLikeWords([r.quote, r.why, r.spoken_name].filter(Boolean).join('. '))))]
    .filter(w => !exclude.some(n => normalizeName(n).split(' ').includes(w)));
  const orgs = named.length ? await orgWordsOnFile(supabase, workspaceId, named).catch(() => [] as string[]) : [];
  const clusters = clusterOpenMentions(rows, { exclude, orgs });
  let proposals: Record<string, unknown>[] = [];
  if (clusters.length) {
    const inGroups = rows.filter(r => clusters.some(c => c.mentionIds.includes(r.id)));
    const words = [...new Set(clusters.flatMap(c => c.allDescriptors.filter(isStrongDescriptor).map(t => t.slice(t.indexOf(':') + 1))))];
    const pool = await loadPendingPool(supabase, workspaceId, { ownerUserId: owner, rows: inGroups, scopeEntityIds: [], extraWords: words });
    const team = await getInternalEntityIds(supabase, workspaceId).catch(() => new Set<string>());
    const book = await visibleBook(supabase, workspaceId, owner, { isAdmin: await isAdmin(supabase, workspaceId, owner) });
    const profiles = pool.profiles.filter(p => !team.has(p.id) && !p.private && inBook(book, p.id));
    // Calibration (GET-1157): groups are one kind of match, 'descriptor'. Nearly always Yes here: they
    // link on their own ('history'); nearly always No: they stop asking.
    const rule = pool.calibration?.descriptor ?? 'ask';
    const autoLinks: Record<string, unknown>[] = [];
    proposals = clusters.flatMap((c) => {
      const candidate = proposeCandidate(c, rows, profiles, pool.rejections).entityId;
      if (!isReviewableGroup(c, candidate)) return [];
      if (candidate && rule === 'quiet') return [];
      if (candidate && rule === 'auto_link') {
        for (const id of c.mentionIds) autoLinks.push({ id, resolve: true, resolved_entity_id: candidate, tier: 'linked', method: 'history',
          evidence: `history · group: ${c.descriptors.join(', ')}`, confidence: null, retry_key: null });
        return [];
      }
      return [{ group_key: groupKey(c.mentionIds, candidate), mention_kind: c.kind, mention_ids: c.mentionIds, descriptors: c.descriptors, candidate_entity_id: candidate }];
    });
    if (autoLinks.length) {
      const { error: alErr } = await supabase.rpc('update_memory_resolution', { p_workspace: workspaceId, p_rows: autoLinks });
      if (alErr) throw alErr;
    }
  }
  const { data, error } = await supabase.rpc('replace_memory_review_groups', { p_workspace: workspaceId, p_owner: owner, p_groups: proposals });
  if (error) throw error;
  return { groups: proposals.length, open: typeof data === 'number' ? data : proposals.length };
}

async function isAdmin(supabase: SupabaseClient, workspaceId: string, userId: string): Promise<boolean> {
  const { data } = await supabase.from('workspace_members').select('role').eq('workspace_id', workspaceId).eq('user_id', userId).maybeSingle();
  return ['owner', 'admin'].includes(String((data as { role?: string } | null)?.role ?? ''));
}

export interface ReviewGroupRow {
  id: string;
  workspace_id: string;
  owner_user_id: string;
  group_key: string;
  mention_kind: MemoryEntityKind;
  mention_ids: string[];
  descriptors: string[];
  candidate_entity_id: string | null;
  status: 'open' | 'accepted' | 'rejected';
  created_at: string;
}

export interface ReviewGroupView {
  id: string;
  /** A group of mentions, or one name's Probably mentions (its id is the newest mention's). */
  type?: 'group' | 'mention';
  kind: MemoryEntityKind;
  descriptors: string[];
  names: string[];
  mentions: { id: string; spoken_name: string; quote: string | null; from_title?: boolean; source: { id: string; kind: string; channel: string; title: string | null; document_id?: string | null }; said_at: string | null }[];
  /** Every mention the answer settles (one name's Probably mentions, GET-1157). */
  mention_ids?: string[];
  /** How many mentions the answer settles (the samples in `mentions` are capped). */
  mention_count?: number;
  /** The newest quote, for the one-line Quote column. */
  quote?: string | null;
  sources: number;
  candidate: { id: string; kind: MemoryEntityKind; name: string; profile: string; domain?: string | null } | null;
  created_at: string;
}

/** Quotes a group shows. */
export const GROUP_SAMPLES = 3;
export const GROUP_LIMIT = 30;

/**
 * The viewer's own open groups, newest first, each with its descriptors, sample quotes, sources and
 * candidate. The candidate is checked again now: a record the viewer may no longer open is not
 * offered (the group then asks "new person?"). A group with fewer than two mentions still open, or
 * all on one source, is not shown.
 */
export async function listReviewGroups(
  supabase: SupabaseClient, workspaceId: string, opts: { viewerUserId: string; isAdmin?: boolean },
): Promise<ReviewGroupView[]> {
  const { data, error } = await supabase.from('memory_review_groups').select('*')
    .eq('workspace_id', workspaceId).eq('owner_user_id', opts.viewerUserId).eq('status', 'open')
    .order('created_at', { ascending: false }).limit(GROUP_LIMIT);
  if (error) throw error;
  const groups = ((data ?? []) as ReviewGroupRow[]).filter(g => g.owner_user_id === opts.viewerUserId);
  if (!groups.length) return [];
  const ids = [...new Set(groups.flatMap(g => g.mention_ids ?? []))];
  const mentions = new Map<string, MemoryRow>();
  for (let i = 0; i < ids.length; i += 100) {
    const { data: m, error: mErr } = await supabase.from('memory_mentions').select('*')
      .eq('workspace_id', workspaceId).eq('owner_user_id', opts.viewerUserId).in('id', ids.slice(i, i + 100));
    if (mErr) throw mErr;
    for (const r of (m ?? []) as MemoryRow[]) if (r.owner_user_id === opts.viewerUserId) mentions.set(r.id, r);
  }
  const candIds = [...new Set(groups.map(g => g.candidate_entity_id).filter((x): x is string => !!x))];
  const hidden = (await privateHiddenIds(supabase, workspaceId, opts.viewerUserId)).ids;
  const book = await visibleBook(supabase, workspaceId, opts.viewerUserId, { isAdmin: !!opts.isAdmin });
  const may = (id: string) => !hidden.has(id) && inBook(book, id);
  const cands = new Map<string, ReviewGroupView['candidate']>();
  const visibleCands = candIds.filter(may);
  if (visibleCands.length) {
    const p = await loadResolutionPool(supabase, workspaceId, { names: [], scopeEntityIds: [], ownerUserId: opts.viewerUserId, entityIds: visibleCands });
    for (const prof of p.profiles) {
      if (prof.private || !may(prof.id)) continue;
      cands.set(prof.id, { id: prof.id, kind: prof.kind, name: prof.name, profile: reviewProfileLine(prof), domain: prof.domain ?? null });
    }
  }
  const out: ReviewGroupView[] = [];
  for (const g of groups) {
    const open = (g.mention_ids ?? []).map(id => mentions.get(id)).filter((m): m is MemoryRow => !!m && (m.tier === 'probably' || m.tier === 'unresolved') && m.method !== 'confirmed' && !m.not_on_file);
    if (open.length < 2 || new Set(open.map(m => m.source_id)).size < 2) continue;
    const turned = new Set(open.flatMap(m => m.rejected_entity_ids ?? []));
    const cand = g.candidate_entity_id && !turned.has(g.candidate_entity_id) ? cands.get(g.candidate_entity_id) ?? null : null;
    // A group stored before the noise rules (or whose record went out of reach): only a real question.
    if (!isReviewableGroup({ mention_ids: open.map(m => m.id), descriptors: g.descriptors ?? [] }, cand ? cand.id : null)) continue;
    const time = (v: string | null) => (v ? Date.parse(v) : 0);
    const sorted = [...open].sort((a, b) => time(b.said_at) - time(a.said_at));
    out.push({
      id: g.id, type: 'group', kind: g.mention_kind, descriptors: g.descriptors ?? [],
      names: [...new Set(open.map(m => m.spoken_name))],
      mentions: sorted.slice(0, GROUP_SAMPLES).map(m => ({
        id: m.id, spoken_name: m.spoken_name, quote: m.quote ?? null, said_at: m.said_at ?? null,
        source: { id: m.source_id, kind: m.source_kind, channel: m.channel, title: m.source_title ?? null, document_id: m.document_id ?? null },
      })),
      mention_count: open.length,
      quote: sorted.find(m => m.quote)?.quote ?? null,
      sources: new Set(open.map(m => m.source_id)).size,
      candidate: cand && cand.kind === g.mention_kind ? cand : null,
      created_at: g.created_at,
    });
  }
  return out;
}

/** Quotes one name's review row carries (the rest are counted). */
export const BUNDLE_SAMPLES = 5;

/**
 * Review, as the Logs drawer shows it (GET-1152): only real decisions, newest first. One question per
 * name (GET-1157): the viewer's Probably mentions of the same name on the same record are one item
 * ("Pia → Pia Nordeng? · 3 mentions"; its id is the newest mention's, `mention_ids` all of them),
 * and each open group that proposes a record is one. Never a not-on-file mention, never a group with
 * no record, never a mention whose only quote is the title, never a kind of match this workspace has
 * stopped asking about. Answered with POST /api/memory/review/groups/:id either way.
 */
export async function listReviewItems(
  supabase: SupabaseClient, workspaceId: string, opts: { viewerUserId: string; isAdmin?: boolean },
): Promise<ReviewGroupView[]> {
  const [probably, groups, calibration] = await Promise.all([
    listReviewMentions(supabase, workspaceId, { viewerUserId: opts.viewerUserId, isAdmin: opts.isAdmin }),
    listReviewGroups(supabase, workspaceId, opts),
    loadCalibration(supabase, workspaceId),
  ]);
  const time = (v: string | null | undefined) => (v ? Date.parse(v) : 0);
  const bundles = new Map<string, typeof probably>();
  for (const r of probably) {
    if (r.tier !== 'probably' || r.not_on_file || r.from_title) continue;
    if (r.match_kind && calibration[r.match_kind] === 'quiet') continue;
    // The record it probably is, if the viewer may still open it; else there is nothing to decide.
    if (!r.candidates.some(x => x.id === r.resolved_entity_id)) continue;
    const k = reviewBundleKey(r);
    bundles.set(k, [...(bundles.get(k) ?? []), r]);
  }
  const singles: ReviewGroupView[] = [];
  for (const rows of bundles.values()) {
    const sorted = [...rows].sort((a, b) => time(b.said_at ?? b.created_at) - time(a.said_at ?? a.created_at));
    const titled = (r: (typeof rows)[number]) => isTitleQuote(r.quote, r.source_title);
    // A title is not a quote: a name heard only in titles is not a question.
    const said = sorted.filter(r => !titled(r));
    if (!said.length) continue;
    const head = said[0];
    const c = head.candidates.find(x => x.id === head.resolved_entity_id)!;
    singles.push({
      id: head.id, type: 'mention', kind: head.mention_kind, descriptors: [], names: [...new Set(sorted.map(r => r.spoken_name))],
      mentions: [...said, ...sorted.filter(titled)].slice(0, BUNDLE_SAMPLES).map(r => ({
        id: r.id, spoken_name: r.spoken_name, quote: titled(r) ? null : (r.quote ?? null), ...(titled(r) ? { from_title: true } : {}), said_at: r.said_at ?? null,
        source: { id: r.source_id, kind: r.source_kind, channel: r.channel, title: r.source_title ?? null, document_id: r.document_id ?? null },
      })),
      mention_ids: sorted.map(r => r.id),
      mention_count: sorted.length, quote: said.find(r => r.quote)?.quote ?? null,
      sources: new Set(sorted.map(r => r.source_id)).size,
      candidate: { id: c.id, kind: c.kind, name: c.name, profile: c.profile, domain: c.domain ?? null },
      created_at: head.said_at ?? head.created_at,
    });
  }
  const askGroups = calibration.descriptor === 'quiet' ? [] : groups;
  const newest = (g: ReviewGroupView) => Math.max(time(g.created_at), ...g.mentions.map(m => time(m.said_at)));
  return [...singles, ...askGroups.filter(g => !!g.candidate)].sort((a, b) => newest(b) - newest(a));
}

/**
 * One name's Probably mentions, answered at once (GET-1157): the mention and the viewer's other open
 * Probably mentions of the same name on the same record. Yes confirms each onto the record (or onto
 * `entityId`, a different record they picked); Not them turns the record down for the name, which
 * unlinks the rest (learn.ts rejectMention). One answer is recorded for calibration.
 */
export async function answerReviewMention(
  supabase: SupabaseClient, workspaceId: string,
  input: { mentionId: string; userId: string; verdict: 'accept' | 'reject'; entityId?: string | null; isAdmin?: boolean; canSee?: (id: string) => Promise<boolean> },
): Promise<{ entityId: string; linked: number; unlinked: number; names: string[] }> {
  const { data: m, error } = await supabase.from('memory_mentions').select('*')
    .eq('workspace_id', workspaceId).eq('id', input.mentionId).maybeSingle();
  if (error) throw error;
  const head = m as MemoryRow | null;
  if (!head || head.owner_user_id !== input.userId) throw new MemoryGroupError('group_not_found');
  if (head.tier !== 'probably' || !head.resolved_entity_id) throw new MemoryGroupError('group_closed');
  const picked = head.resolved_entity_id;
  const { data: same, error: sErr } = await supabase.from('memory_mentions').select('*')
    .eq('workspace_id', workspaceId).eq('owner_user_id', input.userId).eq('resolved_entity_id', picked)
    .eq('tier', 'probably').neq('method', 'confirmed').limit(200);
  if (sErr) throw sErr;
  const key = reviewBundleKey(head);
  const bundle = [head, ...((same ?? []) as MemoryRow[]).filter(r => r.id !== head.id && r.owner_user_id === input.userId && reviewBundleKey(r) === key)];
  if (input.verdict === 'reject') {
    const { unlinked } = await rejectMention(supabase, workspaceId, { mentionId: head.id, userId: input.userId });
    await recordReviewAnswer(supabase, workspaceId, { userId: input.userId, matchKind: head.match_kind, verdict: 'no', entityId: picked, mentionIds: [head.id, ...unlinked] });
    return { entityId: picked, linked: 0, unlinked: 1 + unlinked.length, names: [head.spoken_name] };
  }
  const target = input.entityId ?? picked;
  let linked = 0;
  for (const r of bundle) {
    await confirmMention(supabase, workspaceId, { mentionId: r.id, entityId: target, kind: r.mention_kind, userId: input.userId, isAdmin: input.isAdmin, canSee: input.canSee });
    linked++;
  }
  // Another record than the one proposed: the proposal was wrong.
  await recordReviewAnswer(supabase, workspaceId, { userId: input.userId, matchKind: head.match_kind, verdict: target === picked ? 'yes' : 'no', entityId: picked, mentionIds: bundle.map(r => r.id) });
  return { entityId: target, linked, unlinked: 0, names: [head.spoken_name] };
}

export class MemoryGroupError extends Error {
  constructor(readonly code: 'group_not_found' | 'group_closed' | 'no_candidate') { super(code); }
}

async function ownGroup(supabase: SupabaseClient, workspaceId: string, groupId: string, userId: string): Promise<ReviewGroupRow> {
  const { data, error } = await supabase.from('memory_review_groups').select('*')
    .eq('workspace_id', workspaceId).eq('id', groupId).maybeSingle();
  if (error) throw error;
  const g = data as ReviewGroupRow | null;
  if (!g || g.owner_user_id !== userId) throw new MemoryGroupError('group_not_found');
  if (g.status !== 'open') throw new MemoryGroupError('group_closed');
  return g;
}

/**
 * Accept: every open mention in the group is this record. Each goes through confirmMention (only the
 * owner's, only a record they may open, of the same kind; it writes the scoped alias for the spoken
 * name), then the group closes and the owner's other open mentions of the same names re-resolve, code
 * only (the new aliases decide them; the nightly pass asks the judge about the rest).
 */
export async function acceptReviewGroup(
  supabase: SupabaseClient, workspaceId: string,
  input: { groupId: string; userId: string; entityId?: string | null; isAdmin?: boolean; canSee?: (id: string) => Promise<boolean> },
): Promise<{ entityId: string; linked: number; aliases: number }> {
  const g = await ownGroup(supabase, workspaceId, input.groupId, input.userId);
  const target = input.entityId ?? g.candidate_entity_id;
  if (!target) throw new MemoryGroupError('no_candidate');
  const { data: ms, error } = await supabase.from('memory_mentions').select('id, owner_user_id, spoken_name, tier, method, standing, rejected_entity_ids')
    .eq('workspace_id', workspaceId).eq('owner_user_id', input.userId).in('id', g.mention_ids);
  if (error) throw error;
  const open = ((ms ?? []) as MemoryRow[]).filter(m => m.owner_user_id === input.userId && m.method !== 'confirmed');
  let linked = 0;
  const spoken = new Set<string>();
  for (const m of open) {
    // confirmMention checks the kind and that the record may be opened; the first refusal stops it.
    const { alias } = await confirmMention(supabase, workspaceId, {
      mentionId: m.id, entityId: target, kind: g.mention_kind, userId: input.userId, isAdmin: input.isAdmin, canSee: input.canSee,
    });
    linked++;
    if (alias) spoken.add(normalizeName(alias.spoken, g.mention_kind));
  }
  const { error: upErr } = await supabase.from('memory_review_groups')
    .update({ status: 'accepted', candidate_entity_id: target, answered_at: new Date().toISOString() })
    .eq('workspace_id', workspaceId).eq('id', g.id).eq('owner_user_id', input.userId);
  if (upErr) throw upErr;
  await recordReviewAnswer(supabase, workspaceId, { userId: input.userId, matchKind: 'descriptor', verdict: target === g.candidate_entity_id ? 'yes' : 'no', entityId: g.candidate_entity_id, mentionIds: open.map(m => m.id) });
  await resolvePending(supabase, { workspaceId, ownerUserId: input.userId, names: open.map(m => m.spoken_name), judge: null }).catch(() => null);
  return { entityId: target, linked, aliases: spoken.size };
}

/**
 * Reject: the group is not that record. The candidate goes on every mention's rejected_entity_ids
 * (a mention already pointed at it is unlinked, as "Not them"), so neither a later pass nor a new
 * group links them to it. A group with no candidate is dismissed: it is not asked again.
 */
export async function rejectReviewGroup(
  supabase: SupabaseClient, workspaceId: string, input: { groupId: string; userId: string },
): Promise<{ rejectedEntityId: string | null }> {
  const g = await ownGroup(supabase, workspaceId, input.groupId, input.userId);
  const cand = g.candidate_entity_id;
  if (cand) {
    const { data: ms, error } = await supabase.from('memory_mentions').select('id, owner_user_id, resolved_entity_id, rejected_entity_ids, method, spoken_name, mention_kind')
      .eq('workspace_id', workspaceId).eq('owner_user_id', input.userId).in('id', g.mention_ids);
    if (error) throw error;
    // Remembered (GET-1157): the record is never offered for these names again.
    const names = new Map<string, MemoryRow>();
    for (const m of (ms ?? []) as MemoryRow[]) if (m.owner_user_id === input.userId && m.spoken_name) names.set(`${m.mention_kind}|${normalizeName(m.spoken_name, m.mention_kind)}`, m);
    for (const m of names.values()) await saveNegativeAlias(supabase, workspaceId, { entityId: cand, kind: m.mention_kind, spoken: m.spoken_name, userId: input.userId });
    await recordReviewAnswer(supabase, workspaceId, { userId: input.userId, matchKind: 'descriptor', verdict: 'no', entityId: cand, mentionIds: g.mention_ids });
    for (const m of (ms ?? []) as MemoryRow[]) {
      if (m.owner_user_id !== input.userId || m.method === 'confirmed') continue;
      if (m.resolved_entity_id === cand) { await rejectMention(supabase, workspaceId, { mentionId: m.id, userId: input.userId }); continue; }
      const rejected = [...new Set([...(m.rejected_entity_ids ?? []), cand])];
      const { error: e2 } = await supabase.from('memory_mentions').update({ rejected_entity_ids: rejected })
        .eq('workspace_id', workspaceId).eq('id', m.id).eq('owner_user_id', input.userId);
      if (e2) throw e2;
    }
  }
  const { error: upErr } = await supabase.from('memory_review_groups')
    .update({ status: 'rejected', answered_at: new Date().toISOString() })
    .eq('workspace_id', workspaceId).eq('id', g.id).eq('owner_user_id', input.userId);
  if (upErr) throw upErr;
  return { rejectedEntityId: cand };
}

/** How many open mentions an owner has, not counting the quiet ones (not on file). */
export async function countOpenMentions(supabase: SupabaseClient, workspaceId: string, ownerUserId: string): Promise<number> {
  const { count, error } = await supabase.from('memory_mentions').select('id', { count: 'exact', head: true })
    .eq('workspace_id', workspaceId).eq('owner_user_id', ownerUserId).in('tier', ['probably', 'unresolved'])
    .neq('method', 'confirmed').not('standing', 'in', '(joke,hypothetical,agenda)').neq('not_on_file', true);
  if (error) throw error;
  return count ?? 0;
}

export interface MemoryReviewCounts {
  /** Real decisions: Probably rows plus open groups that propose a record. What "N to review" says. */
  toReview: number;
  probably: number;
  groups: number;
  /** Unresolved with a candidate but no answer yet (not shown in Review on their own). */
  unresolved: number;
  /** Quiet: nothing on file could be them. */
  notOnFile: number;
}

/** An owner's review, by the GET-1152 definition: Probably rows and open groups are decisions;
 *  not-on-file rows are quiet and never counted. */
export async function countMemoryReview(supabase: SupabaseClient, workspaceId: string, ownerUserId: string): Promise<MemoryReviewCounts> {
  const { data, error } = await supabase.from('memory_mentions').select('id, tier, method, standing, not_on_file, spoken_name, mention_kind, resolved_entity_id, from_title, quote, source_title, match_kind')
    .eq('workspace_id', workspaceId).eq('owner_user_id', ownerUserId).in('tier', ['probably', 'unresolved'])
    .neq('method', 'confirmed').not('standing', 'in', '(joke,hypothetical,agenda)').limit(10000);
  if (error) throw error;
  const rows = (data ?? []) as MemoryRow[];
  const calibration = await loadCalibration(supabase, workspaceId);
  // One question per name (GET-1157): the same name on the same record counts once; a title is not a
  // quote; a kind this workspace stopped asking about is not a question.
  const probably = new Set(rows.filter(r => r.tier === 'probably' && !r.from_title && !isTitleQuote(r.quote, r.source_title)
    && !(r.match_kind && calibration[r.match_kind] === 'quiet')).map(reviewBundleKey)).size;
  const notOnFile = rows.filter(r => r.tier === 'unresolved' && r.not_on_file).length;
  const unresolved = rows.filter(r => r.tier === 'unresolved' && !r.not_on_file).length;
  // Only groups that propose a record are a decision (the Review tab shows no others).
  const { count, error: gErr } = await supabase.from('memory_review_groups').select('id', { count: 'exact', head: true })
    .eq('workspace_id', workspaceId).eq('owner_user_id', ownerUserId).eq('status', 'open').not('candidate_entity_id', 'is', null);
  if (gErr) throw gErr;
  const groups = calibration.descriptor === 'quiet' ? 0 : count ?? 0;
  return { toReview: probably + groups, probably, groups, unresolved, notOnFile };
}
