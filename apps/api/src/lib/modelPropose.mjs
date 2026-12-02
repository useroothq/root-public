// Describe a change in words (GET-1175). An admin says what they need; the AI answers with a
// scaffold (objects with fields, fields on existing objects, links) against the model as it is. Only
// additions: renames and archives stay with a person in Settings. Everything here is pure.

export const MAX_PROMPT = 2000;
const FIELD_TYPES = ['text', 'number', 'currency', 'date', 'boolean', 'select', 'multi_select', 'url', 'email', 'phone', 'relation', 'lookup', 'rollup'];
const ICONS = ['box', 'package', 'map', 'flag', 'star', 'folder', 'tag', 'briefcase', 'calendar', 'file', 'layers', 'target'];

const fieldLine = (f) => `${f.label} (${f.type}${f.options?.length ? `: ${f.options.join(' | ')}` : ''})`;

/** The model as the AI reads it: each object with its live fields, then the links. */
export function modelBrief(objects = [], links = []) {
  const live = objects.filter(o => !o.archived_at);
  const lines = live.map(o => `- ${o.plural} (${o.key}${o.standard ? ', built-in' : ''}): ${(o.fields ?? []).filter(f => !f.archived_at).map(fieldLine).join(', ') || 'no fields'}`);
  const ls = links.filter(l => !l.archived_at).map(l => `- ${l.from_object} → ${l.to_object}: ${l.label} (${l.cardinality})`);
  return `Objects:\n${lines.join('\n')}\n\nLinks:\n${ls.length ? ls.join('\n') : '- none'}`;
}

const SYSTEM = `You design CRM data models, like Twenty or Attio. A workspace admin describes what they want to track. You answer with ONLY a JSON object, no prose:
{"summary": "<one short line>",
 "objects": [{"label": "<singular>", "plural": "<plural>", "icon": "<${ICONS.join('|')}>", "description": "<what a record is>",
              "fields": [<field>]}],
 "fields": [<field with "object": "<existing object key>">],
 "links": [{"from": "<object key or new label>", "to": "<object key or new label>", "label": "<name on from>", "inverse_label": "<name on to>", "cardinality": "one|many"}]}
A field is {"label", "type": one of ${FIELD_TYPES.join(', ')}, "options": [...] for select and multi_select, "description"}.
Rules:
- Only add. Never rename, retype or remove anything. Reuse what exists: don't recreate an object or field already in the model.
- Every record already has a Name; don't add one.
- Link records with "links" (cardinality: how many "to" records each "from" record has), not with text fields.
- Keep it to what was asked. Short, plain labels in sentence case.
- If the request is too unclear to model, answer {"question": "<one short question>"} instead.`;

/** { system, user } for the model call. */
/** While new objects are off (2026-11-11), the draft may only add fields and links to objects that exist. */
export const NO_NEW_OBJECTS_RULE =
  'New objects are switched off in this workspace. Never put anything in "objects". Add fields to the objects that exist, ' +
  'and links between them. If the request needs a new object, ask which existing object it should live on instead.';

export function proposeMessages(prompt, objects, links, { newObjects = true } = {}) {
  const ask = String(prompt ?? '').trim().slice(0, MAX_PROMPT);
  return { system: newObjects ? SYSTEM : `${SYSTEM}\n\n${NO_NEW_OBJECTS_RULE}`, user: `The model now:\n${modelBrief(objects, links)}\n\nThe request:\n${ask}` };
}

const str = (v, max) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : undefined);
const clean = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));
const cleanField = (f) => clean({
  object: str(f?.object, 60), label: str(f?.label, 60), type: FIELD_TYPES.includes(f?.type) ? f.type : undefined,
  options: Array.isArray(f?.options) ? f.options.map(x => String(x)).slice(0, 50) : undefined,
  description: str(f?.description, 500), to: str(f?.to, 60), cardinality: ['one', 'many'].includes(f?.cardinality) ? f.cardinality : undefined,
  inverse_label: str(f?.inverse_label, 40), link: str(f?.link, 60), field: str(f?.field, 60), fn: str(f?.fn, 20),
  where: f?.where && typeof f.where === 'object' && !Array.isArray(f.where)
    ? { field: str(f.where.field, 60), in: Array.isArray(f.where.in) ? f.where.in.map(x => String(x)).slice(0, 50) : [] } : undefined,
  filled_by: ['person', 'ai'].includes(f?.filled_by) ? f.filled_by : undefined,
});

const firstJson = (text) => {
  const t = String(text ?? '');
  const fenced = t.match(/```(?:json)?\s*([\s\S]*?)```/);
  const src = fenced ? fenced[1] : t;
  const a = src.indexOf('{');
  const b = src.lastIndexOf('}');
  if (a < 0 || b <= a) return null;
  try { return JSON.parse(src.slice(a, b + 1)); } catch { return null; }
};

/** The AI's answer → { plan, summary } | { question } | { error: 'no_plan' }. Anything but additions is dropped. */
export function parsePlan(text) {
  const j = firstJson(text);
  if (!j || typeof j !== 'object') return { error: 'no_plan' };
  if (typeof j.question === 'string' && j.question.trim() && !j.objects?.length && !j.fields?.length && !j.links?.length) {
    return { error: 'no_plan', question: j.question.trim().slice(0, 300) };
  }
  const plan = {
    objects: (Array.isArray(j.objects) ? j.objects : []).slice(0, 20).map(o => clean({
      label: str(o?.label, 40), plural: str(o?.plural, 40), icon: ICONS.includes(o?.icon) ? o.icon : undefined,
      description: str(o?.description, 500), fields: Array.isArray(o?.fields) ? o.fields.slice(0, 50).map(cleanField) : undefined,
    })).filter(o => o.label),
    fields: (Array.isArray(j.fields) ? j.fields : []).slice(0, 200).map(cleanField).filter(f => f.label && f.object),
    links: (Array.isArray(j.links) ? j.links : []).slice(0, 50).map(l => clean({
      from: str(l?.from, 60), to: str(l?.to, 60), label: str(l?.label, 40), inverse_label: str(l?.inverse_label, 40),
      cardinality: ['one', 'many'].includes(l?.cardinality) ? l.cardinality : undefined,
    })).filter(l => l.from && l.to && l.label),
  };
  if (!plan.objects.length && !plan.fields.length && !plan.links.length) return { error: 'no_plan' };
  return { plan, summary: str(j.summary, 200) ?? null };
}
