/**
 * Review that learns (GET-1157): every answer makes the next review smaller.
 *
 *   one question per name   a Probably "Claire" said three times is one review row, "Claire → Claire
 *                           Nordeng? · 3 mentions", answered once for all of them (reviewBundleKey).
 *   titles are not quotes   "Claire <> Avery <> Rowan" is the meeting's title, not something anyone
 *                           said. A mention whose only quote is the title adds weight to the same name
 *                           said in the conversation, and is never a review row of its own (isTitleQuote).
 *   remembered answers      Yes stores the alias with the records it was confirmed alongside (its
 *                           context), so the same name with the same people links next time and the
 *                           same name anywhere else still goes to the judge (aliasHolds). Not them stores
 *                           a negative alias: that record is never offered for that name again.
 *   calibration             each answer is recorded with the match that produced the question (first
 *                           name only, sound-alike, spelling, description, group). With enough answers a
 *                           kind that is nearly always right links on its own (method 'history', undone
 *                           with Not them like any link), and one that is nearly always wrong stops asking.
 *
 * Everything here is pure except the three small table reads and writes at the bottom.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { matchShape } from './lines.js';
import { normalizeName } from './names.js';
import type { MemoryEntityKind } from './profile.js';

// ── Titles ───────────────────────────────────────────────────────────────────

/** The labels a source puts in front of its title line. */
const TITLE_PREFIX = /^\s*(meeting|call|title|subject|event|re|fwd?)\s*:\s*/i;
/** Names joined the way calendar titles join them: "Claire <> Avery", "Avery | Fernway", "Avery x Rowan". */
const NAME_JOIN = /\s*(?:<>|<->|<=>|\|| x | X | \/ )\s*/;

const titleShape = (s: string | null | undefined) => matchShape(String(s ?? '').replace(TITLE_PREFIX, '').replace(TITLE_PREFIX, ''))
  .replace(/^["'“”‘’]+|["'“”‘’]+$/g, '').trim();

/** A name as a title writes it: capitalised words, at most four ("Claire", "Fernway Labs", "Q3"). */
const NAME_PART = /^[A-Z0-9][\w'’.&-]*(?:\s+[A-Z0-9&][\w'’.&-]*){0,3}$/;

/** "Claire <> Avery <> Rowan": names joined by a separator, and nothing else. */
export function looksLikeTitleLine(text: string | null | undefined): boolean {
  const t = String(text ?? '').replace(TITLE_PREFIX, '').trim().replace(/^["'“”‘’]+|["'“”‘’]+$/g, '').trim();
  if (!t) return false;
  const parts = t.split(NAME_JOIN).map(p => p.trim()).filter(Boolean);
  return parts.length >= 2 && parts.every(p => NAME_PART.test(p));
}

/**
 * Is this "quote" the source's title rather than something said? The title itself (with or without
 * "Meeting:"), a part of it that is most of it, a header line ("Subject: …"), or a calendar-style join
 * of names. Pure.
 */
export function isTitleQuote(quote: string | null | undefined, title?: string | null, sourceLine?: string | null): boolean {
  const q = titleShape(quote);
  if (!q) return false;
  const t = titleShape(title);
  if (t && (q === t || (t.includes(q) && q.length >= t.length * 0.6) || (q.includes(t) && t.length >= q.length * 0.6))) return true;
  if (TITLE_PREFIX.test(String(quote ?? ''))) return true;
  if (sourceLine && TITLE_PREFIX.test(sourceLine) && titleShape(sourceLine).includes(q)) return true;
  return looksLikeTitleLine(quote);
}

// ── One question per name ────────────────────────────────────────────────────

/** The review row a Probably mention belongs to: the same name, said as the same kind, probably the
 *  same record. */
export function reviewBundleKey(r: { spoken_name: string; mention_kind: MemoryEntityKind; resolved_entity_id: string | null }): string {
  return `${r.mention_kind}|${normalizeName(r.spoken_name, r.mention_kind)}|${r.resolved_entity_id ?? ''}`;
}

// ── Remembered answers ──────────────────────────────────────────────────────

/** Records confirmed with an alias at most: the call's other linked people and accounts. */
export const ALIAS_CONTEXT_MAX = 12;

/**
 * Does a confirmed alias hold in this conversation? Its scope (one account) must be in the room, as
 * before; and when it was confirmed alongside known records (its context), at least one of them must be
 * in the room too. An alias with no context holds wherever its scope does. Pure.
 */
export function aliasHolds(a: { scopeEntityId: string | null; contextEntityIds?: string[] | null }, scope: ReadonlySet<string>): 'yes' | 'elsewhere' | 'no' {
  if (a.scopeEntityId && !scope.has(a.scopeEntityId)) return 'no';
  const ctx = a.contextEntityIds ?? [];
  if (!ctx.length) return 'yes';
  return ctx.some(id => scope.has(id)) ? 'yes' : 'elsewhere';
}

/** The records an alias is confirmed alongside: the other records linked on the same source, minus the
 *  record itself and its scope (the scope already holds it to that account). Pure. */
export function aliasContext(linkedOnSource: (string | null | undefined)[], entityId: string, scopeEntityId: string | null): string[] {
  return [...new Set(linkedOnSource.filter((id): id is string => !!id && id !== entityId && id !== scopeEntityId))].sort().slice(0, ALIAS_CONTEXT_MAX);
}

/** Two contexts as one: the union, unless either is empty (no context holds everywhere: keep that). */
export function mergeAliasContext(prev: string[] | null | undefined, next: string[] | null | undefined): string[] {
  const a = prev ?? [], b = next ?? [];
  if (!a.length) return [];
  if (!b.length) return [...a];
  return [...new Set([...a, ...b])].sort().slice(0, ALIAS_CONTEXT_MAX * 2);
}

/** A "Not them": this record is never offered for this name again, in this workspace. */
export interface AliasRejection {
  entityId: string;
  kind: MemoryEntityKind | null;
  normalized: string;
}

/** Is this record turned down for this name? Pure. */
export function nameRejected(rejections: AliasRejection[] | null | undefined, name: string, kind: MemoryEntityKind, entityId: string): boolean {
  if (!rejections?.length) return false;
  const n = normalizeName(name, kind);
  return rejections.some(r => r.entityId === entityId && r.normalized === n && (!r.kind || r.kind === kind));
}

// ── Calibration ─────────────────────────────────────────────────────────────

/** Answers a match kind needs before its rate decides anything. */
export const CALIBRATION_MIN_ANSWERS = 5;
/** At or above this share of Yes, the kind links on its own (method 'history'). */
export const AUTO_LINK_YES_RATE = 0.9;
/** At or below this share of Yes, the kind stops asking (its picks stay Unresolved, quietly). */
export const QUIET_YES_RATE = 0.1;

/** What produced a question: a retrieval match (resolve.ts MatchedOn) or a descriptor group. */
export type ReviewMatchKind = 'identifier' | 'alias' | 'remembered' | 'name' | 'first_name' | 'sound' | 'variant' | 'attribute' | 'descriptor';
export type CalibrationRule = 'auto_link' | 'quiet' | 'ask';
export type Calibration = Partial<Record<string, CalibrationRule>>;

export interface KindStats { yes: number; no: number }

/** Per kind: ask, link on its own, or stop asking. Pure. */
export function calibrationRules(stats: Record<string, KindStats>): Calibration {
  const out: Calibration = {};
  for (const [kind, s] of Object.entries(stats)) {
    const n = s.yes + s.no;
    if (!kind || kind === 'unknown' || n < CALIBRATION_MIN_ANSWERS) { out[kind] = 'ask'; continue; }
    const rate = s.yes / n;
    out[kind] = rate >= AUTO_LINK_YES_RATE ? 'auto_link' : rate <= QUIET_YES_RATE ? 'quiet' : 'ask';
  }
  return out;
}

/** Answers → per-kind counts. Pure. */
export function tallyAnswers(rows: { match_kind: string | null; verdict: string }[]): Record<string, KindStats> {
  const out: Record<string, KindStats> = {};
  for (const r of rows) {
    const k = r.match_kind || 'unknown';
    const s = (out[k] ??= { yes: 0, no: 0 });
    if (r.verdict === 'yes') s.yes++;
    else if (r.verdict === 'no') s.no++;
  }
  return out;
}

/** Answers one calibration read looks at, newest first. */
export const CALIBRATION_WINDOW = 2000;

/** This workspace's calibration. Never fails the resolution it feeds: no table, no rules. */
export async function loadCalibration(supabase: SupabaseClient, workspaceId: string): Promise<Calibration> {
  try {
    const { data, error } = await supabase.from('memory_review_answers').select('match_kind, verdict')
      .eq('workspace_id', workspaceId).order('created_at', { ascending: false }).limit(CALIBRATION_WINDOW);
    if (error) return {};
    return calibrationRules(tallyAnswers((data ?? []) as { match_kind: string | null; verdict: string }[]));
  } catch {
    return {};
  }
}

/** One Review answer, for calibration. Only a question the resolver asked counts: a Probably pick, a
 *  link it made on its own ('history'), or a group. Never fails the answer it follows. */
export async function recordReviewAnswer(
  supabase: SupabaseClient, workspaceId: string,
  input: { userId: string; matchKind: string | null | undefined; verdict: 'yes' | 'no'; entityId: string | null; mentionIds: string[] },
): Promise<void> {
  try {
    await supabase.from('memory_review_answers').insert({
      workspace_id: workspaceId, owner_user_id: input.userId, match_kind: input.matchKind || 'unknown', verdict: input.verdict,
      entity_id: input.entityId, mention_ids: input.mentionIds,
    });
  } catch (err) {
    console.warn('[memory] review answer not recorded:', (err as Error)?.message ?? err);
  }
}

/** Was this mention a question the resolver asked? */
export function isAskedQuestion(m: { tier: string; method: string }): boolean {
  return m.tier === 'probably' || m.method === 'history';
}
