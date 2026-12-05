/**
 * The memory layer's shapes (GET-1152). A MENTION is one time a person or company came up in a
 * source, with the words, why it came up, and who it resolved to (if anyone). Rows live in
 * `memory_mentions` (migration 2026_11_03_memory_mentions.sql).
 */
import type { MemoryEntityKind } from './profile.js';

/** How a statement stands. Jokes and hypotheticals are stored for audit and never linked. */
export const STANDINGS = ['first_hand', 'hearsay', 'guess', 'plan', 'joke', 'hypothetical', 'relayed', 'agenda'] as const;
export type Standing = typeof STANDINGS[number];
/** Never linked to a record: "let's say Ottoline" is not memory about Ottoline. A typed agenda line
 *  nobody spoke about is not either. */
export const UNLINKABLE_STANDINGS: ReadonlySet<Standing> = new Set<Standing>(['joke', 'hypothetical', 'agenda']);

export type Share = 'main' | 'aside';
export type MemoryTier = 'linked' | 'probably' | 'unresolved';
export type MemoryVisibility = 'personal' | 'shared';
export type MemorySourceKind = 'meeting' | 'document' | 'activity';
/** What the Memory tab filters by: All · Calls · Email · DMs · Slack · Agents. */
export type MemoryChannel = 'call' | 'email' | 'dm' | 'slack' | 'agent';
/** How a link was made, so it can be undone and measured. */
/** 'history': linked on its own because this kind of match has nearly always been answered Yes here
 *  (learning.ts, calibration). Undone with Not them like any other link. */
export type MemoryMethod = 'identifier' | 'alias' | 'judge' | 'confirmed' | 'rejected' | 'none' | 'not_linkable' | 'history';

/** One mention as a source reports it (the internal summary's `mentions[]`). */
export interface SpokenMention {
  name: string;
  kind: MemoryEntityKind;
  quote: string | null;
  why: string | null;
  share: Share;
  speaker: string | null;
  standing: Standing;
  /** The source gave a standing we don't know: kept as first_hand, never above Probably. */
  standingUnknown?: boolean;
  sensitive?: boolean;
  /** The quote is the source's title, not something said (GET-1157): never its own review row. */
  fromTitle?: boolean;
  /** The same name is also in the source's title: a little more weight for the judge. */
  inTitle?: boolean;
}

/** One stored alias (table `entity_aliases`). */
export interface AliasRow {
  entityId: string;
  kind?: MemoryEntityKind | null;
  spoken: string;
  normalized: string;
  soundKey: string;
  /** Valid only when this record is in the conversation's scope (e.g. "Tia" only on Harborline calls). */
  scopeEntityId: string | null;
  source: 'confirmed' | 'derived';
  /** Records it was confirmed alongside (GET-1157): with any, it holds only while one is in the room. */
  contextEntityIds?: string[] | null;
}

/** A mention after resolution: what gets written, minus who and where. */
export interface ResolvedMention {
  name: string;
  kind: MemoryEntityKind;
  quote: string | null;
  why: string | null;
  share: Share;
  speaker: string | null;
  speakerUncertain: boolean;
  /** The member the speaker label names (GET-1807), when it names exactly one. */
  speakerUserId?: string | null;
  lineStart: number | null;
  lineEnd: number | null;
  standing: Standing;
  sensitive: boolean;
  visibility: MemoryVisibility;
  entityId: string | null;
  tier: MemoryTier;
  method: MemoryMethod;
  evidence: string | null;
  confidence: number | null;
  /** Checks that lowered the tier, for the audit and the eval. */
  failures: string[];
  /** The retrieval match behind the pick (resolve.ts MatchedOn), for calibration. */
  matchKind?: string | null;
  /** Its only quote was the source's title (GET-1157). */
  fromTitle?: boolean;
  /** A title-only mention whose name is also said in the conversation: folded into that one, not stored. */
  folded?: boolean;
}

/** One `memory_mentions` row as the API returns it. */
export interface MemoryRow {
  id: string;
  workspace_id: string;
  owner_user_id: string | null;
  source_kind: MemorySourceKind;
  source_id: string;
  document_id: string | null;
  channel: MemoryChannel;
  source_title: string | null;
  spoken_name: string;
  mention_kind: MemoryEntityKind;
  quote: string | null;
  why: string | null;
  share: Share;
  speaker: string | null;
  speaker_uncertain: boolean;
  speaker_user_id?: string | null;
  line_start: number | null;
  line_end: number | null;
  said_at: string | null;
  happened_at: string | null;
  standing: Standing;
  visibility: MemoryVisibility;
  sensitive: boolean;
  resolved_entity_id: string | null;
  tier: MemoryTier;
  method: MemoryMethod;
  evidence: string | null;
  confidence: number | null;
  /** Records a person said this mention is not ("Not them"). A re-read never links it to them again. */
  rejected_entity_ids?: string[] | null;
  /** Unresolved, and nothing on file could be them (retrieval found no candidate). Quiet: never in
   *  Review, never grouped, never counted to review; re-checked by every later pass. */
  not_on_file?: boolean | null;
  /** The match that produced the pick (GET-1157 calibration): first_name, sound, variant, attribute… */
  match_kind?: string | null;
  /** Its only "quote" was the source's title: never a review row of its own. */
  from_title?: boolean | null;
  created_at: string;
}
