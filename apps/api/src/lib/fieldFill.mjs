// An AI field's prompt, run over past calls (GET-1165): the test on a few records, and the backfill
// over every record. Day AI's "properties are prompts": the field's description is the instruction,
// a test shows what it would write and from which words, and a fill writes it everywhere.
//
// A record's calls: a person's own; a company's people's; a deal's account's people's; a workspace
// record's, through the companies, deals and people it links to. Calls are the filed meeting
// documents (note.* claims with doc_type transcript or meeting_notes), one per meeting, newest first.
//
// A value is written the way a call's value is written at ingest (worker signals/aiFields.mjs): an
// observation with the quote and the call, then the claim derived. A person's value is sticky, and
// the fill only reads records whose value is empty.

import { buildFieldFillPrompt, parseFieldFillAnswer, recordObservation, recomputeClaim } from '@useroothq/core';

export const MAX_CALLS = 6;
export const MAX_FILL = 300;
const DOC_TYPES = ['transcript', 'meeting_notes'];
const CHUNK = 200;

const unwrapValue = (v) => (v && typeof v === 'object' && !Array.isArray(v) && 'value' in v ? v.value : v);

async function linked(db, ws, ids, { type = null, like = null } = {}) {
  const out = [];
  for (let i = 0; i < ids.length; i += CHUNK) {
    const chunk = ids.slice(i, i + CHUNK);
    for (const side of ['from_entity_id', 'to_entity_id']) {
      let q = db.from('relationships').select('from_entity_id, to_entity_id, type').eq('workspace_id', ws).is('valid_to', null).in(side, chunk);
      q = type ? q.eq('type', type) : q.like('type', like);
      const { data, error } = await q.limit(1000);
      if (error) throw error;
      for (const r of data ?? []) out.push({ ...r, side });
    }
  }
  return out;
}

/** The people whose calls speak for this record: { type, id } → person ids. */
export async function peopleFor(db, ws, entity) {
  if (entity.type === 'person') return [entity.id];
  let companies = [];
  let people = [];
  if (entity.type === 'company') companies = [entity.id];
  else if (entity.type === 'deal') {
    const rels = await linked(db, ws, [entity.id], { type: 'belongs_to' });
    companies = rels.filter(r => r.from_entity_id === entity.id).map(r => r.to_entity_id);
  } else {
    // A workspace record: whatever it links to, either way round.
    const rels = await linked(db, ws, [entity.id], { like: 'link:%' });
    const others = [...new Set(rels.map(r => (r.from_entity_id === entity.id ? r.to_entity_id : r.from_entity_id)))];
    if (others.length) {
      const { data, error } = await db.from('entities').select('id, type').eq('workspace_id', ws).in('id', others.slice(0, CHUNK));
      if (error) throw error;
      const ents = data ?? [];
      people = ents.filter(e => e.type === 'person').map(e => e.id);
      companies = ents.filter(e => e.type === 'company').map(e => e.id);
      const deals = ents.filter(e => e.type === 'deal').map(e => e.id);
      if (deals.length) {
        const dr = await linked(db, ws, deals, { type: 'belongs_to' });
        companies.push(...dr.filter(r => deals.includes(r.from_entity_id)).map(r => r.to_entity_id));
      }
    }
  }
  if (companies.length) {
    const wr = await linked(db, ws, [...new Set(companies)], { type: 'works_at' });
    people.push(...wr.filter(r => companies.includes(r.to_entity_id)).map(r => r.from_entity_id));
  }
  return [...new Set(people)];
}

/** The filed calls of these people, one per meeting, newest first: [{ ref, title, date, text }]. */
export async function callsOf(db, ws, people, max = MAX_CALLS) {
  if (!people.length) return [];
  const rows = [];
  for (let i = 0; i < people.length; i += CHUNK) {
    const { data, error } = await db.from('claims').select('entity_id, value, valid_from')
      .eq('workspace_id', ws).like('property', 'note.%').is('invalid_at', null)
      .in('value->metadata->>doc_type', DOC_TYPES).is('value->metadata->>side', null)
      .in('entity_id', people.slice(i, i + CHUNK)).order('valid_from', { ascending: false }).limit(60);
    if (error) throw error;
    rows.push(...(data ?? []));
  }
  const byMeeting = new Map();
  for (const r of rows) {
    const v = r.value ?? {};
    const text = String(v.content ?? '').trim();
    if (!text) continue;
    const ref = v.metadata?.source_ref ?? `${r.entity_id}:${r.valid_from}`;
    const date = v.metadata?.date ?? r.valid_from ?? null;
    const had = byMeeting.get(ref);
    // The same call filed for several attendees: keep the fullest copy, preferring the transcript.
    if (had && (had.doc_type === 'transcript' || had.text.length >= text.length) && v.metadata?.doc_type !== 'transcript') continue;
    byMeeting.set(ref, { ref, title: v.metadata?.title ?? null, date, text, doc_type: v.metadata?.doc_type });
  }
  return [...byMeeting.values()]
    .sort((a, b) => String(b.date ?? '').localeCompare(String(a.date ?? '')))
    .slice(0, max)
    .map(({ doc_type: _d, ...c }) => c);
}

/**
 * Records of this object with recent calls, for a test: the newest calls' people, carried to the
 * object. [{ id, type, object }], at most n.
 */
export async function recordsWithCalls(db, ws, object, n = 3, scan = 300) {
  const { data, error } = await db.from('claims').select('entity_id, valid_from')
    .eq('workspace_id', ws).like('property', 'note.%').is('invalid_at', null)
    .in('value->metadata->>doc_type', DOC_TYPES).is('value->metadata->>side', null)
    .order('valid_from', { ascending: false }).limit(scan);
  if (error) throw error;
  const people = [...new Set((data ?? []).map(r => r.entity_id))];
  if (!people.length) return [];
  const pick = (ids, type) => [...new Set(ids)].slice(0, n).map(id => ({ id, type, object: type === 'record' ? object : type }));
  if (object === 'person') return pick(people, 'person');
  const wr = await linked(db, ws, people, { type: 'works_at' });
  const companies = [];
  for (const p of people) for (const r of wr) if (r.from_entity_id === p && !companies.includes(r.to_entity_id)) companies.push(r.to_entity_id);
  if (object === 'company') return pick(companies, 'company');
  if (!companies.length) return [];
  const anchors = companies;
  if (object === 'deal') {
    const dr = await linked(db, ws, anchors, { type: 'belongs_to' });
    return pick(dr.filter(r => anchors.includes(r.to_entity_id)).map(r => r.from_entity_id), 'deal');
  }
  // A workspace object: its records linked to those companies, or to their deals.
  const dr = await linked(db, ws, anchors, { type: 'belongs_to' });
  const near = [...anchors, ...dr.filter(r => anchors.includes(r.to_entity_id)).map(r => r.from_entity_id), ...people.slice(0, 50)];
  const rels = await linked(db, ws, near, { like: 'link:%' });
  const others = [...new Set(rels.flatMap(r => [r.from_entity_id, r.to_entity_id]).filter(x => !near.includes(x)))];
  if (!others.length) return [];
  const recs = [];
  for (let i = 0; i < others.length; i += CHUNK) {
    const { data: rows, error: e2 } = await db.from('entities').select('id').eq('workspace_id', ws)
      .eq('type', 'record').eq('object', object).eq('status', 'active').in('id', others.slice(i, i + CHUNK));
    if (e2) throw e2;
    recs.push(...(rows ?? []));
  }
  return pick(recs.map(r => r.id), 'record');
}

/** The record's current value of this field, and whether a person set it. */
export async function currentValue(db, ws, entityId, key) {
  const { data, error } = await db.from('claims').select('value, epistemic_class')
    .eq('workspace_id', ws).eq('entity_id', entityId).eq('property', `field.${key}`).is('invalid_at', null).limit(1).maybeSingle();
  if (error) throw error;
  const v = unwrapValue(data?.value);
  return { value: v ?? null, byPerson: data?.epistemic_class === 'asserted' };
}

/**
 * Run one field's prompt on one record. `ask({ system, user })` returns the model's text.
 * Returns { value, quote, reason, call: { title, date, ref } | null, calls: n }. With `write`, a
 * found value is written (observation + claim) unless a person's value is already there.
 */
export async function fillOne({ db, ws, field, entity, name, ask, write = false }) {
  const people = await peopleFor(db, ws, entity);
  const calls = await callsOf(db, ws, people);
  if (!calls.length) return { value: null, quote: null, reason: 'No calls with this record yet.', call: null, calls: 0 };
  const object = entity.type === 'record' ? entity.object : entity.type;
  const { system, user } = buildFieldFillPrompt({ field, record: { object, name }, calls });
  const answer = parseFieldFillAnswer(await ask({ system, user }), { field, calls });
  const call = answer.value !== null ? calls[answer.call] : null;
  const out = {
    value: answer.value, quote: answer.quote ?? null, reason: answer.reason ?? null,
    call: call ? { title: call.title, date: call.date, ref: call.ref } : null, calls: calls.length,
  };
  if (write && answer.value !== null) {
    const now = await currentValue(db, ws, entity.id, field.key);
    if (now.byPerson) return { ...out, written: false, reason: 'A person set this value; it stays.' };
    await recordObservation(db, {
      workspaceId: ws, entityId: entity.id, kind: 'state', property: `field.${field.key}`, value: answer.value,
      source: 'meeting', method: 'extraction', observedAt: call.date ?? undefined, sourceRef: call.ref ?? undefined,
      raw: { feature: 'ai-fields', via: 'fill', quote: answer.quote, source_ref: call.ref, title: call.title },
    });
    await recomputeClaim(db, ws, entity.id, `field.${field.key}`);
    out.written = true;
  }
  return out;
}
