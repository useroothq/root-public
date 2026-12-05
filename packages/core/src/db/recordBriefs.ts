// Written briefs on a record (GET-1800): the Brief tab's documents, the way Hindsight shows its
// mental models. Each brief answers one question from the record's facts, as plain written text
// with small headings, and is rewritten when, and only when, its facts change.
//
// Which briefs a record has is not a fixed list. The first is always "Where it stands", over every
// fact. The rest are the record's topics (intelTopics.ts): when facts gather around a new subject
// the topic pass names it, and it becomes a brief. Topic labels stay put between rebuilds, so a
// brief keeps its key.
//
// The writer sees facts as [F1], [F2]… and the record's people, companies and deals as [P1], [C1],
// [D1]. It never sees an id. parseBrief turns the tags back into markers with real ids,
// [[f:<claim id>]], [[p:<entity id>]], [[c:…]], [[d:…]], and drops any tag it was not given, so a
// body can only point at facts and records that exist. The page renders a fact marker as the quote
// card on hover and a record marker as a photo, logo or deal chip.
//
// Cause links and event dates (GET-1801): the writer is also shown the record's cause links between
// a brief's facts ("[F3] because of [F1]", claim_links kind caused_by, GET-1053) and, for an event,
// when it happened (metadata.occurred_start, GET-1051) beside when it was said. It may only write
// "because" where a link says so. The links are part of the brief's hash, so a new or archived link
// rewrites the brief like a new fact does.
//
// Like the topics, a brief is written from the record's full fact set. The api serves its text
// only to a viewer who may read every fact behind it (apps/api/src/lib/recordBriefs.mjs).

import { createHash } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Note } from './notes.js';
import { topicFacts, type IntelTopic } from './intelTopics.js';

export const WHERE_IT_STANDS = 'where_it_stands';
/** The newest facts "Where it stands" reads. */
export const BRIEF_MAX_FACTS = 120;
/** A brief that failed is tried again after this long, even when its facts have not changed. */
export const BRIEF_RETRY_MS = 60 * 60 * 1000;

export type BriefObject = 'company' | 'person';
export type BriefEntityKind = 'person' | 'company' | 'deal';

/** A record the writer may name: a person, a company or a deal, with a line that says who or what. */
export interface BriefEntity {
  id: string;
  kind: BriefEntityKind;
  name: string;
  /** Title for a person, domain for a company, stage for a deal. */
  detail?: string | null;
  /** What the page draws the chip with: a person's photo, a company's domain. */
  photo_url?: string | null;
  domain?: string | null;
}

/** A cause link between two facts: `from` happened because of `to` (claim_links caused_by). */
export interface BriefLink { from: string; to: string }

export interface BriefSpec {
  key: string;
  title: string;
  question: string;
  factIds: string[];
  /** The cause links with both ends among factIds. */
  links?: BriefLink[];
}

export interface RecordBriefRow {
  key: string;
  title: string;
  question: string;
  body: string | null;
  fact_ids: string[];
  fact_hash: string;
  entities: Record<string, Omit<BriefEntity, 'id'>>;
  status: 'ok' | 'failed';
  model?: string | null;
  refreshed_at: string;
}

/** A stable key for a topic's brief: its label as a slug. */
export function briefKey(label: string): string {
  return String(label ?? '').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60);
}

/** The hash a brief is current for: its facts, and the cause links between them. No links hashes as before links existed. */
export function briefFactHash(ids: string[], links: BriefLink[] = []): string {
  const pairs = links.map(l => `${l.from}>${l.to}`).sort();
  return createHash('sha1').update([...ids].sort().join(',') + (pairs.length ? `|${pairs.join(',')}` : '')).digest('hex');
}

/** The links whose both ends are among these facts, each once. */
export function linksWithin(ids: string[], links: BriefLink[] | null | undefined): BriefLink[] {
  const have = new Set(ids);
  const seen = new Set<string>();
  const out: BriefLink[] = [];
  for (const l of links ?? []) {
    const k = `${l.from}>${l.to}`;
    if (l.from === l.to || !have.has(l.from) || !have.has(l.to) || seen.has(k)) continue;
    seen.add(k);
    out.push({ from: l.from, to: l.to });
  }
  return out;
}

function whereItStandsQuestion(object: BriefObject, name: string): string {
  return object === 'company'
    ? `What is the current state of the ${name} account: goals, open risks, decisions, people involved, next steps?`
    : `Who is ${name} to us, what do they care about, and where do things stand with them?`;
}

/**
 * The briefs a record has: Where it stands over every fact, then one per topic. Background is a
 * catch-all, not a subject, so it gets no brief of its own. No facts, no briefs.
 */
export function briefSpecs({ object, name, facts, topics, links }: {
  object: BriefObject; name: string; facts: Note[]; topics: IntelTopic[] | null | undefined;
  /** The record's cause links; each brief keeps the ones between its own facts. */
  links?: BriefLink[] | null;
}): BriefSpec[] {
  const all = topicFacts(facts).slice(0, BRIEF_MAX_FACTS);
  if (!all.length) return [];
  const specs: BriefSpec[] = [{
    key: WHERE_IT_STANDS, title: 'Where it stands',
    question: whereItStandsQuestion(object, name), factIds: all.map(f => f.id),
  }];
  specs[0].links = linksWithin(specs[0].factIds, links);
  const seen = new Set([WHERE_IT_STANDS]);
  for (const t of topics ?? []) {
    const key = briefKey(t.label);
    if (!key || key === 'background' || seen.has(key)) continue;
    const ids = t.facts.flat();
    if (!ids.length) continue;
    seen.add(key);
    specs.push({
      key, title: t.label,
      question: `What do we know about ${t.label} at ${name}, and where does it stand now?`,
      factIds: ids,
      links: linksWithin(ids, links),
    });
  }
  return specs;
}

/** The briefs to write now: new ones, ones whose facts changed, and failures past the retry wait. */
export function staleBriefs(specs: BriefSpec[], rows: Pick<RecordBriefRow, 'key' | 'fact_hash' | 'status' | 'refreshed_at'>[], now = Date.now()): BriefSpec[] {
  const byKey = new Map(rows.map(r => [r.key, r]));
  return specs.filter(s => {
    const r = byKey.get(s.key);
    if (!r) return true;
    if (r.fact_hash !== briefFactHash(s.factIds, s.links)) return true;
    return r.status === 'failed' && now - Date.parse(r.refreshed_at) >= BRIEF_RETRY_MS;
  });
}

const TAG: Record<BriefEntityKind, string> = { person: 'P', company: 'C', deal: 'D' };
const MARK: Record<BriefEntityKind, string> = { person: 'p', company: 'c', deal: 'd' };

/** The record's people, companies and deals, each with its tag ([P1], [C1], [D1]). */
function taggedEntities(entities: BriefEntity[]): { tag: string; e: BriefEntity }[] {
  const n: Record<string, number> = { P: 0, C: 0, D: 0 };
  return entities.map(e => {
    const letter = TAG[e.kind];
    n[letter] += 1;
    return { tag: `${letter}${n[letter]}`, e };
  });
}

/** The facts a brief reads, newest first, as the writer numbers them. */
export function briefFacts(spec: BriefSpec, facts: Note[]): Note[] {
  const ids = new Set(spec.factIds);
  return facts.filter(f => ids.has(f.id))
    .sort((a, b) => String(b.created_at ?? '').localeCompare(String(a.created_at ?? '')));
}

const day = (iso?: string | null) => (iso ?? '').slice(0, 10);
const ISO_DAY = /^\d{4}-\d{2}-\d{2}/;

/** When an event fact happens or happened (GET-1051), apart from when it was said: "2026-03-01" or "2026-03-01 to 2026-03-31". */
export function happenedOf(f: Note): string | null {
  const m = f.metadata ?? {};
  const start = typeof m.occurred_start === 'string' && ISO_DAY.test(m.occurred_start) ? day(m.occurred_start) : null;
  if (!start) return null;
  const end = typeof m.occurred_end === 'string' && ISO_DAY.test(m.occurred_end) ? day(m.occurred_end) : null;
  return end && end !== start ? `${start} to ${end}` : start;
}

export function buildBriefPrompt({ spec, subject, facts, entities, today }: {
  spec: BriefSpec; subject: { object: BriefObject; name: string };
  /** The record's facts; the ones this brief reads are picked by spec.factIds. */
  facts: Note[]; entities: BriefEntity[]; today: string;
}): string {
  const mine = briefFacts(spec, facts);
  const factList = mine.map((f, i) => {
    const ours = f.metadata?.side === 'ours';
    const who = typeof f.metadata?.speaker === 'string' ? ` (${ours ? 'owner' : 'said by'} ${f.metadata.speaker})` : '';
    const happened = happenedOf(f);
    return `[F${i + 1}] ${day((f as Note & { said_at?: string | null }).said_at ?? f.created_at)} [${ours ? 'our team: ' : ''}${f.category || 'general'}] ${(f.content ?? '').replace(/\s+/g, ' ').trim().slice(0, 400)}${happened ? ` (happens or happened ${happened})` : ''}${who}`;
  }).join('\n');
  const tagOf = new Map(mine.map((f, i) => [f.id, `F${i + 1}`]));
  const causes = (spec.links ?? []).filter(l => tagOf.has(l.from) && tagOf.has(l.to))
    .map(l => `[${tagOf.get(l.from)}] because of [${tagOf.get(l.to)}]`).join('\n');
  const records = taggedEntities(entities).map(({ tag, e }) => `[${tag}] ${e.name}${e.detail ? ` (${e.detail})` : ''}`).join('\n');
  const whole = spec.key === WHERE_IT_STANDS;

  return `You write one brief about ${subject.object === 'company' ? 'the account' : 'the person'} ${subject.name} for a sales team. Today is ${today}.

The question this brief answers:
"${spec.question}"

Write it ONLY from the facts below. They are what the team learned on calls, emails and meetings, newest first, each with the day it was learned. A fact marked "our team" is our own team's decision, plan, view or promise about them, from our own conversations, not something they said.

Facts:
${factList}

Causes the record states (the first fact happened because of the second):
${causes || '(none)'}

People, companies and deals you may name:
${records || '(none)'}

How to write it:
- ${whole ? 'Open with a short paragraph on where things stand now. Then sections with a short heading each (## Heading), chosen from what these facts are actually about: no fixed set, so two records can share none. A section earns its place when several facts bear on it; leave out anything the facts do not cover.' : 'Open with one or two sentences on where this stands now. Add a section with a short heading (## Heading) only when the facts need it; a short brief is fine.'}
- Keep what we decided, plan or think apart from what they said: "we decided", "our plan is", "we think", each tagged to its fact. Never present our view as theirs.
- Put the date on what you state ("agreed on 20 Nov", "raised on 3 Dec"). For an event, use the day it happens or happened, not the day it was mentioned. When facts disagree, the newest wins, and say what it replaced.
- Say one thing happened because of another ONLY when it is listed under Causes, and tag both facts. Otherwise put them side by side without "because", "so" or "led to".
- Say plainly what the record does not show when it matters: no owner, no date, not confirmed. Never guess or fill a gap.
- After every sentence that rests on a fact, put its tag: [F3], or [F3, F7] for several. A sentence without a fact behind it gets no tag.
- Name a person, company or deal by its tag alone, in the sentence: "[P1] leads the evaluation for [D1]." Never write the name next to the tag. Someone not in the list is written by name, no tag.
- A decisions or comparison table is fine when there are three or more rows: a markdown table with a header row.
- Lists use "- " at the start of a line. Plain words, no hype, no em dashes, no bold. Short: ${whole ? 'at most about 350 words' : 'at most about 150 words'}.

Return ONLY the brief.`;
}

/**
 * The writer's answer as a body with markers: [F3] → [[f:<claim id>]], [P1] → [[p:<entity id>]],
 * and so on. A tag the writer was not given is dropped. Returns null for an empty answer.
 */
export function parseBrief(text: string, { facts, entities }: { facts: Note[]; entities: BriefEntity[] }): string | null {
  let body = String(text ?? '').replace(/\r/g, '').trim();
  if (!body) return null;
  // A model sometimes fences the whole answer.
  body = body.replace(/^```(?:markdown|md)?\n([\s\S]*?)\n```$/i, '$1').trim();
  const factId = (n: number) => facts[n - 1]?.id ?? null;
  const byTag = new Map(taggedEntities(entities).map(({ tag, e }) => [tag, e]));

  // [F1, F2] and [F1][F2]: every fact tag, alone or in a list.
  body = body.replace(/\[\s*(F\d+(?:\s*,\s*F?\d+)*)\s*\]/g, (_m, list: string) =>
    list.split(',').map(s => Number(s.trim().replace(/^F/, '')))
      .map(n => factId(n)).filter((id): id is string => !!id)
      .map(id => `[[f:${id}]]`).join(''));
  body = body.replace(/\[\s*([PCD]\d+)\s*\]/g, (_m, tag: string) => {
    const e = byTag.get(tag);
    return e ? `[[${MARK[e.kind]}:${e.id}]]` : '';
  });
  body = body
    .replace(/\s*—\s*/g, ', ')
    .replace(/\*\*(.+?)\*\*/g, '$1')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/ {2,}/g, ' ')
    .replace(/ +([.,;:])/g, '$1')
    .trim();
  return body || null;
}

/** The facts and records a body points at, each once, in order. */
export function briefMarkers(body: string): { facts: string[]; people: string[]; companies: string[]; deals: string[] } {
  const out = { facts: [] as string[], people: [] as string[], companies: [] as string[], deals: [] as string[] };
  const list: Record<string, string[]> = { f: out.facts, p: out.people, c: out.companies, d: out.deals };
  for (const m of String(body ?? '').matchAll(/\[\[([fpcd]):([^\]]+)\]\]/g)) {
    const l = list[m[1]];
    if (!l.includes(m[2])) l.push(m[2]);
  }
  return out;
}

export async function loadRecordBriefs(supabase: SupabaseClient, workspaceId: string, entityId: string): Promise<RecordBriefRow[]> {
  const { data, error } = await supabase
    .from('record_briefs')
    .select('key, title, question, body, fact_ids, fact_hash, entities, status, model, refreshed_at')
    .eq('workspace_id', workspaceId)
    .eq('entity_id', entityId);
  // A missing table (migration not applied yet) reads as "no briefs": the page shows the facts.
  if (error) return [];
  return (data as RecordBriefRow[] | null) ?? [];
}

export async function saveRecordBrief(supabase: SupabaseClient, workspaceId: string, entityId: string, row: RecordBriefRow): Promise<void> {
  const { error } = await supabase.from('record_briefs').upsert({
    workspace_id: workspaceId, entity_id: entityId, ...row,
  }, { onConflict: 'workspace_id,entity_id,key' });
  if (error) throw error;
}

/**
 * Write one brief now and save it. `ask` sends the prompt and returns the text, or null when the
 * model failed; the caller owns the model door and the metering. A failure is saved too, with the
 * facts it was for, so the page can say so and the next try waits (staleBriefs).
 */
export async function writeRecordBrief(
  supabase: SupabaseClient, workspaceId: string, entityId: string,
  { spec, subject, facts, entities, ask, model = null, today = new Date().toISOString().slice(0, 10) }: {
    spec: BriefSpec; subject: { object: BriefObject; name: string }; facts: Note[]; entities: BriefEntity[];
    ask: (prompt: string) => Promise<string | null>; model?: string | null; today?: string;
  },
): Promise<'built' | 'failed'> {
  const mine = briefFacts(spec, facts);
  const text = await ask(buildBriefPrompt({ spec, subject, facts, entities, today }));
  const body = text ? parseBrief(text, { facts: mine, entities }) : null;
  const used = body ? briefMarkers(body) : null;
  const named = new Set([...(used?.people ?? []), ...(used?.companies ?? []), ...(used?.deals ?? [])]);
  const snapshot: RecordBriefRow['entities'] = {};
  for (const e of entities) if (named.has(e.id)) {
    const { id: _id, ...rest } = e;
    snapshot[e.id] = rest;
  }
  await saveRecordBrief(supabase, workspaceId, entityId, {
    key: spec.key, title: spec.title, question: spec.question, body,
    fact_ids: spec.factIds, fact_hash: briefFactHash(spec.factIds, spec.links), entities: snapshot,
    status: body ? 'ok' : 'failed', model, refreshed_at: new Date().toISOString(),
  });
  return body ? 'built' : 'failed';
}
