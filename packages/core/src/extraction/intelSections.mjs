// Intel in the agent's own words (GET-1147). A personal record that isn't a sale is not read in
// fixed sections: the agent reads every fact on it, what we owe them and what they said about us,
// and writes its own headings, one or two words of business language ("Fundraising", "Intros",
// "Relocation"). Every item lands under exactly one heading; what the model leaves out goes under
// "Other", so nothing is hidden. The sections are kept with a key of the items they were written
// from, and a new fact makes them stale, to be written again.
//
// Pure, apart from the store reads and writes at the bottom.

import { createHash } from 'node:crypto';

const MAX_SECTIONS = 8;
const MAX_ITEMS = 200;
export const LEFTOVER_TITLE = 'Other';

const clean = (s, max) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

/**
 * Every item the sections are written over, with a stable id: facts as they are, our side as `o:`,
 * what they said about us as `a:`. Newest first, capped.
 */
export function intelItems({ facts = [], ours = [], aboutUs = [] } = {}) {
  return [
    ...facts.map(f => ({ id: String(f.id), text: clean(f.label || f.content, 160), detail: clean(f.content, 240), kind: f.category ?? null })),
    ...ours.map(o => ({ id: `o:${o.id}`, text: clean(o.content, 160), detail: '', kind: o.category === 'our_decision' ? 'we decided' : 'we owe them' })),
    ...aboutUs.map(a => ({ id: `a:${a.id}`, text: clean(a.label || a.content, 160), detail: clean(a.content, 240), kind: 'said about us' })),
  ].filter(i => i.text).slice(0, MAX_ITEMS);
}

/** What the sections were written from: the items' ids. A new or retired item changes it. */
export function intelSectionsKey(items = []) {
  return createHash('sha256').update(items.map(i => i.id).sort().join('|')).digest('hex').slice(0, 16);
}

export function buildIntelSectionsPrompt({ name, relationship = null, items = [] }) {
  const lines = items.map(i => `${i.id} | ${i.kind ?? 'fact'} | ${i.text}${i.detail && i.detail !== i.text ? ` (${i.detail})` : ''}`).join('\n');
  return `You keep someone's private memory of ${name}${relationship ? ` (to them: ${relationship.toLowerCase()})` : ''}. Group everything below under your own headings, so they can see at a glance what they know and what they owe.

- Write 2 to ${MAX_SECTIONS} headings, each ONE or TWO words of plain business language, fitting THIS person or company: "Fundraising", "Intros", "Commitments", "Decisions", "Feedback", "Hiring", "Relocation", "New role", "Dates". Never a sentence, never a name, never sales labels like "Buying signals" or "Headwinds".
- What we owe them goes under "Commitments", what we decided under "Decisions", what they said about us under "Feedback".
- Put every item under exactly one heading, by its id. Put what is most useful to act on first.
- Write nothing else: no new facts, no summaries.

ITEMS (id | kind | text):
${lines}

Answer with ONLY this JSON: {"sections":[{"title":"<heading>","ids":["<id>", "..."]}]}`;
}

/**
 * The model's answer as sections over `ids`. Unknown ids are dropped, an id used twice stays in its
 * first section, and anything left out goes under LEFTOVER_TITLE. Null when the answer is unusable.
 */
export function parseIntelSections(text, ids = []) {
  const known = new Set(ids);
  let reply = null;
  try { reply = JSON.parse(String(text ?? '').match(/\{[\s\S]*\}/)?.[0] ?? 'null'); } catch { reply = null; }
  if (!Array.isArray(reply?.sections)) return null;
  const used = new Set();
  const sections = [];
  for (const s of reply.sections.slice(0, MAX_SECTIONS)) {
    const title = clean(s?.title, 60);
    const own = (Array.isArray(s?.ids) ? s.ids : []).map(String).filter(id => known.has(id) && !used.has(id));
    if (!title || !own.length) continue;
    own.forEach(id => used.add(id));
    sections.push({ title, ids: own });
  }
  if (!sections.length) return null;
  const rest = ids.filter(id => !used.has(id));
  if (rest.length) sections.push({ title: LEFTOVER_TITLE, ids: rest });
  return sections;
}

/** The sections kept for a record, or null. `fresh` says whether they were written from today's items. */
export async function loadIntelSections(supabase, workspaceId, entityId, currentKey = null) {
  const { data, error } = await supabase.from('intel_sections').select('sections, items_key, written_at')
    .eq('workspace_id', workspaceId).eq('entity_id', entityId).maybeSingle();
  if (error || !data) return null;
  return { sections: data.sections ?? [], written_at: data.written_at, fresh: currentKey ? data.items_key === currentKey : true };
}

export async function saveIntelSections(supabase, workspaceId, entityId, { sections, key }) {
  const { error } = await supabase.from('intel_sections').upsert({
    workspace_id: workspaceId, entity_id: entityId, sections, items_key: key, written_at: new Date().toISOString(),
  }, { onConflict: 'workspace_id,entity_id' });
  if (error && !['42P01', 'PGRST205'].includes(error.code)) throw error;
}
