// Call lookups for a record (GET-1165): a person's own; a company's people's; a deal's account's
// people's; a workspace record's, through the companies, deals and people it links to. Calls are
// the filed meeting documents (note.* claims with doc_type transcript or meeting_notes), one per
// meeting, newest first. Used by GET /api/fields/calls/:id.

export const MAX_CALLS = 6;
const DOC_TYPES = ['transcript', 'meeting_notes'];
const CHUNK = 200;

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

/** The people whose calls speak for this record: { type, id } -> person ids. */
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
