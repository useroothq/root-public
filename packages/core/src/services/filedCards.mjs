// A card for every conversation Root holds, read or not (GET-1746).
//
// A sync files conversations and reads nothing ("filed now, read later", GET-1087): emails as one
// observation per message per contact, a notetaker's call as its transcript document. Until now the
// only writer of a card was the engine v2 read (writeConversationCard), and it reads calls only, so a
// workspace whose history was filed and not yet read had 500 conversations by whoami's count and an
// empty `conversations` list and `search`. Email threads were never carded at all.
//
// This files an `unread` card for each: who was on it, the account, the subject or title, the date.
// The words stay where they were filed (readConversationSource reads a thread's messages and a call's
// transcript by ref), who may read them is judged at read time as for any card, and a call's
// transcript is cut into passages so search finds what was said. A read later rewrites the card with
// its summary and tags. A call's card already read (or failed) is never touched here. An email
// thread's is, when a newer message arrives: it goes back to unread with its new date and people, and
// threadCards.mjs reads it again once that message has settled (GET-1813).

import { writeConversationPassages } from './passageSearch.mjs';
import { READABLE_MEETING_SOURCES, filedMeetingRef } from './filedMeetings.mjs';
import { getInternalEntityIds } from '../db/teamMembers.js';

const EMAIL_PROPS = ['interaction.email_sent', 'interaction.email_received'];
const EMAIL_SOURCES = new Set(['gmail', 'outlook']);
const CALL_DOC_TYPES = ['transcript', 'meeting_notes'];
const PAGE = 1000;

const must = (r) => { if (r?.error) throw new Error(r.error.message ?? String(r.error)); return r?.data; };
const chunks = (xs, n = 100) => { const out = []; for (let i = 0; i < xs.length; i += n) out.push(xs.slice(i, i + n)); return out; };
const latest = (xs) => xs.filter(Boolean).sort().at(-1) ?? null;

/** Every row `build()` matches, a page at a time by id (keyset: no offset to sort past, none skipped). */
async function eachPage(build, onRows) {
  for (let last = null; ;) {
    let q = build();
    if (last) q = q.gt('id', last);
    const rows = must(await q.order('id').limit(PAGE)) ?? [];
    onRows(rows);
    if (rows.length < PAGE) return;
    last = rows.at(-1).id;
  }
}

/** `source://gmail/<thread id>` for a filed email message, or null. Pure. */
export function emailThreadRef(row) {
  const thread = row?.raw?.thread_id ?? row?.thread_id;
  return thread && EMAIL_SOURCES.has(row?.source) ? `source://${row.source}/${thread}` : null;
}

/** A subject without its Re:/Fwd:/AW: prefixes. Pure. */
export function threadSubject(subject) {
  const s = String(subject ?? '').replace(/^\s*((re|fwd?|aw|wg|sv|tr)\s*:\s*)+/i, '').trim();
  return s || null;
}

/** A filed call's title without the "Meeting notes —" a sync puts in front of it. Pure. */
export function callTitle(title) {
  const t = String(title ?? '').replace(/^\s*(meeting notes|transcript)\s*[—–:-]\s*/i, '').trim();
  return t || null;
}

/** The people on it as a card lists them, us first. Pure. */
function participantsOf(entityIds, { internal, people }) {
  const ids = [...new Set(entityIds.filter(Boolean))].filter((id) => people.has(id));
  return ids.map((id) => ({ entity_id: id, name: people.get(id)?.name ?? null, side: internal.has(id) ? 'us' : 'them' }))
    .sort((a, b) => (a.side === 'us' ? 0 : 1) - (b.side === 'us' ? 0 : 1));
}

/** The account: a company on it, else the company of the first outside person on it. Pure. */
function accountOf(entityIds, { internal, companies, worksAt }) {
  const ids = entityIds.filter(Boolean);
  return ids.find((id) => companies.has(id))
    ?? ids.filter((id) => !internal.has(id)).map((id) => worksAt.get(id)).find(Boolean)
    ?? null;
}

/**
 * The unread card for one email thread, from its filed messages ({ source, entity_id, observed_at,
 * raw: { thread_id, subject } }). `graph`: { internal, people, companies, worksAt }. Pure.
 */
export function emailThreadCard(rows, graph) {
  const ref = emailThreadRef(rows?.[0]);
  if (!ref) return null;
  const sorted = [...rows].sort((a, b) => String(a.observed_at).localeCompare(String(b.observed_at)));
  const ids = sorted.map((r) => r.entity_id);
  return {
    ref, tool: rows[0].source, kind: 'email_thread',
    title: threadSubject(sorted.map((r) => r.raw?.subject).find(Boolean)),
    occurred_at: latest(sorted.map((r) => r.observed_at)),
    participants: participantsOf(ids, graph), account_id: accountOf(ids, graph),
    owner_user_id: null, read_status: 'unread',
  };
}

/**
 * The unread card for one filed call, from its notes documents (claims: { entity_id, value: {
 * content, metadata: { source_ref, title, date, owner_user_id } } }). Pure.
 */
export function filedCallCard(ref, docs, graph) {
  if (!ref || !docs?.length) return null;
  const meta = docs.map((d) => d.value?.metadata ?? {});
  const ids = docs.map((d) => d.entity_id);
  return {
    ref, tool: /^source:\/\/([a-z0-9_-]+)\//i.exec(ref)?.[1]?.toLowerCase() ?? 'call', kind: 'call',
    title: callTitle(meta.map((m) => m.title).find(Boolean)),
    occurred_at: meta.map((m) => m.date).find(Boolean) ?? null,
    participants: participantsOf(ids, graph), account_id: accountOf(ids, graph),
    owner_user_id: meta.map((m) => m.owner_user_id).find(Boolean) ?? null, read_status: 'unread',
  };
}

/** The transcript to index for a call: the transcript document first, else the longest notes. Pure. */
export function transcriptOf(docs) {
  const best = [...(docs ?? [])].sort((a, b) =>
    (b.value?.metadata?.doc_type === 'transcript') - (a.value?.metadata?.doc_type === 'transcript')
    || String(b.value?.content ?? '').length - String(a.value?.content ?? '').length)[0];
  return String(best?.value?.content ?? '');
}

/** A read email thread whose newest message is newer than the card's. Pure. */
export function threadGrew(card, prev) {
  if (card?.kind !== 'email_thread' || !prev || prev.read_status === 'unread' || !card.occurred_at || !prev.occurred_at) return false;
  return Date.parse(card.occurred_at) > Date.parse(prev.occurred_at);
}

/** The people, companies, who works where, and who is us, for these entities. */
async function loadGraph(supabase, workspaceId, entityIds, { internalIds }) {
  const ids = [...new Set(entityIds.filter(Boolean))];
  const people = new Map(), companies = new Set(), worksAt = new Map();
  for (const part of chunks(ids)) {
    for (const e of must(await supabase.from('entities').select('id, type').eq('workspace_id', workspaceId).in('id', part)) ?? []) {
      if (e.type === 'company') companies.add(e.id);
      else people.set(e.id, { name: null });
    }
    // A name is a claim, not a column: `name`, else first and last.
    const parts = new Map();
    for (const c of must(await supabase.from('claims').select('entity_id, property, value').eq('workspace_id', workspaceId)
      .in('entity_id', part).in('property', ['name', 'first_name', 'last_name']).is('invalid_at', null)) ?? []) {
      parts.set(c.entity_id, { ...(parts.get(c.entity_id) ?? {}), [c.property]: c.value });
    }
    for (const [id, m] of parts) {
      if (!people.has(id)) continue;
      const name = m.name ? String(m.name) : [m.first_name, m.last_name].filter(Boolean).join(' ');
      people.set(id, { name: name || null });
    }
    for (const r of must(await supabase.from('relationships').select('from_entity_id, to_entity_id')
      .eq('workspace_id', workspaceId).eq('type', 'works_at').in('from_entity_id', part).is('valid_to', null)) ?? []) {
      if (!worksAt.has(r.from_entity_id)) worksAt.set(r.from_entity_id, r.to_entity_id);
    }
  }
  return { internal: await internalIds(supabase, workspaceId), people, companies, worksAt };
}

/** The call refs that already have a card someone read (or tried to): never rewritten here. */
async function settledRefs(supabase, workspaceId, refs) {
  const out = new Set();
  for (const part of chunks(refs)) {
    for (const c of must(await supabase.from('conversations').select('ref, read_status').eq('workspace_id', workspaceId).in('ref', part)) ?? []) {
      if (c.read_status !== 'unread') out.add(c.ref);
    }
  }
  return out;
}

/**
 * File unread cards for these email threads and calls in one workspace. `threads`: thread refs
 * (`source://gmail/<id>`); `calls`: call refs. Each card is built from everything filed for it, so a
 * thread that grew gets its newest date and everyone on it. `index`: cut a new call's transcript into
 * search passages. -> { emails, calls, indexed }
 */
export async function fileConversationCards(supabase, workspaceId, { threads = [], calls = [], index = true, deps = {} } = {}) {
  const internalIds = deps.internalIds ?? getInternalEntityIds;
  const writePassages = deps.writePassages ?? writeConversationPassages;
  // A read call is settled. A read email thread is not: it can grow, and a new message puts it back
  // to unread so it is read again (GET-1813, below).
  const settled = await settledRefs(supabase, workspaceId, calls);
  const wantThreads = new Set(threads);
  const wantCalls = [...new Set(calls)].filter((r) => !settled.has(r));

  const messages = new Map();
  for (const part of chunks([...wantThreads].map((r) => r.split('/').slice(3).join('/')), 25)) {
    // Matches observations_email_thread_id_idx.
    await eachPage(() => supabase.from('observations').select('id, source, entity_id, observed_at, raw->thread_id, raw->subject')
      .eq('workspace_id', workspaceId).in('property', EMAIL_PROPS).in('raw->>thread_id', part), (rows) => {
      for (const r of rows) {
        const row = { source: r.source, entity_id: r.entity_id, observed_at: r.observed_at, raw: { thread_id: r.thread_id ?? r.raw?.thread_id, subject: r.subject ?? r.raw?.subject } };
        const ref = emailThreadRef(row);
        if (ref && wantThreads.has(ref)) messages.set(ref, [...(messages.get(ref) ?? []), row]);
      }
    });
  }
  const docs = new Map();
  // A call's documents carry its whole transcript, once per person on it: a few calls at a time.
  for (const part of chunks(wantCalls, 5)) {
    await eachPage(() => supabase.from('claims').select('id, entity_id, value').eq('workspace_id', workspaceId)
      .like('property', 'note.%').is('invalid_at', null)
      .in('value->metadata->>source_ref', part).in('value->metadata->>doc_type', CALL_DOC_TYPES), (rows) => {
      for (const d of rows) {
        const ref = d.value?.metadata?.source_ref;
        if (ref) docs.set(ref, [...(docs.get(ref) ?? []), d]);
      }
    });
  }

  const entityIds = [...[...messages.values()].flat().map((r) => r.entity_id), ...[...docs.values()].flat().map((d) => d.entity_id)];
  if (!entityIds.length) return { emails: 0, calls: 0, indexed: 0 };
  const graph = await loadGraph(supabase, workspaceId, entityIds, { internalIds });
  const cards = [
    ...[...messages.values()].map((rows) => emailThreadCard(rows, graph)),
    ...[...docs.entries()].map(([ref, d]) => filedCallCard(ref, d, graph)),
  ].filter(Boolean);
  const now = new Date().toISOString();
  const had = new Set();
  const onFile = new Map();
  for (const part of chunks(cards.map((c) => c.ref))) {
    for (const c of must(await supabase.from('conversations').select('ref, read_status, occurred_at').eq('workspace_id', workspaceId).in('ref', part)) ?? []) {
      had.add(c.ref);
      onFile.set(c.ref, c);
    }
  }
  // Never over a read: a new card goes in only if a read did not write one meanwhile, and a card
  // already there is refreshed only while it is still unread.
  for (const part of chunks(cards.filter((c) => !had.has(c.ref)))) {
    must(await supabase.from('conversations').upsert(part.map((c) => ({ workspace_id: workspaceId, ...c, updated_at: now })),
      { onConflict: 'workspace_id,ref', ignoreDuplicates: true }));
  }
  for (const c of cards.filter((x) => had.has(x.ref))) {
    const { ref, ...fields } = c;
    const prev = onFile.get(ref);
    if (prev?.read_status === 'unread') {
      must(await supabase.from('conversations').update({ ...fields, updated_at: now })
        .eq('workspace_id', workspaceId).eq('ref', ref).eq('read_status', 'unread'));
    } else if (threadGrew(c, prev)) {
      // A read thread with a newer message: its date and people move on, its summary stays until it
      // is read again (threadCards.mjs reads it once the new message has settled).
      must(await supabase.from('conversations').update({
        occurred_at: c.occurred_at, participants: c.participants, account_id: c.account_id ?? undefined,
        read_status: 'unread', read_error: null, updated_at: now,
      }).eq('workspace_id', workspaceId).eq('ref', ref).eq('read_status', prev.read_status));
    }
  }

  // A call new to the cards gets its words indexed once; a read replaces them with its own.
  let indexed = 0;
  if (index) {
    for (const card of cards.filter((c) => c.kind === 'call' && !had.has(c.ref))) {
      const text = transcriptOf(docs.get(card.ref));
      if (!text.trim()) continue;
      await writePassages(supabase, workspaceId, card.ref, text)
        .then(() => { indexed += 1; })
        .catch((err) => console.warn(`[FILED_CARDS] ${workspaceId} ${card.ref}: passages not written: ${err.message}`));
    }
  }
  return { emails: cards.filter((c) => c.kind === 'email_thread').length, calls: cards.filter((c) => c.kind === 'call').length, indexed };
}

/**
 * The email threads and calls filed since `since` (by when Root took them in, so a sync that files a
 * year of history at once is all new), by workspace: Map<workspaceId, { threads, calls }>. With
 * `workspaceId`, that workspace only, and `since` null means everything it holds.
 */
export async function filedSince(supabase, { since = null, workspaceId = null } = {}) {
  const out = new Map();
  const add = (ws, key, ref) => {
    if (!ref) return;
    const slot = out.get(ws) ?? { threads: new Set(), calls: new Set() };
    slot[key].add(ref);
    out.set(ws, slot);
  };
  const scan = (build, onRow) => eachPage(() => {
    let q = build();
    if (workspaceId) q = q.eq('workspace_id', workspaceId);
    if (since) q = q.gte('ingested_at', since);
    return q;
  }, (rows) => rows.forEach(onRow));
  await scan(() => supabase.from('observations').select('id, workspace_id, source, raw->thread_id').in('property', EMAIL_PROPS),
    (r) => add(r.workspace_id, 'threads', emailThreadRef({ source: r.source, thread_id: r.thread_id ?? r.raw?.thread_id })));
  await scan(() => supabase.from('observations').select('id, workspace_id, source, external_id').in('source', READABLE_MEETING_SOURCES).eq('property', 'interaction.meeting_held'),
    (r) => add(r.workspace_id, 'calls', filedMeetingRef(r)));
  return new Map([...out].map(([ws, s]) => [ws, { threads: [...s.threads], calls: [...s.calls] }]));
}

/**
 * The sweep: a card for every conversation filed since `since`, workspace by workspace. Without a
 * `since`, pass a `workspaceId`: a scan of everything every workspace holds is one query too many.
 */
export async function fileRecentConversationCards(supabase, { since, workspaceId = null, index = true, deps = {} } = {}) {
  if (!since && !workspaceId) throw new Error('fileRecentConversationCards: pass since or workspaceId');
  const byWorkspace = await filedSince(supabase, { since, workspaceId });
  const totals = { workspaces: 0, emails: 0, calls: 0, indexed: 0 };
  for (const [ws, { threads, calls }] of byWorkspace) {
    try {
      const n = await fileConversationCards(supabase, ws, { threads, calls, index, deps });
      totals.workspaces += 1; totals.emails += n.emails; totals.calls += n.calls; totals.indexed += n.indexed;
    } catch (err) {
      console.warn(`[FILED_CARDS] ${ws}: ${err.message}`);
    }
  }
  return totals;
}
