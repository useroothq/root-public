// "Save rows" (GET-1372): a workflow step that saves a list of rows into a named workspace table.
//
// The rows usually come from the AI step before it, written as a JSON list of objects
// ({{steps.<id>.output}}), or are given inline. The table is a record object (object_definitions),
// made when it is missing with the fields the rows need, the same way "Pick and save posts" makes
// the Reddit threads table (monitorPick.mjs): missing fields are added, nothing is renamed or removed.
// A row whose url (or, with no url, whose name) is already in the table, or earlier in the same
// list, is skipped, so a workflow that runs every morning does not file the same account twice.
//
// A LIVING TABLE (GET-1381). When the rows carry a key (`upsert_on`, or `deal_id` on every row), a
// row is matched on it: one row per key, across runs. A row already there is updated in place, its
// "Updated" date set, and only with what changed. A value a person (or their agent, through the
// records tool) edited by hand is kept: the field's last write was theirs (method user_input), so a
// later run never writes over it, and the run says which fields it kept.
//
// What it leaves for the steps after it: {{steps.<id>.count}} (rows saved), {{steps.<id>.table}}
// (the table's name) and {{steps.<id>.output}} (one line per saved row).

export const SAVE_ROWS_MAX = 200;
const MAX_FIELDS = 30;
const VALUE_CHARS = 2000;
const FIELD_TYPES = new Set(['text', 'number', 'currency', 'date', 'boolean', 'select', 'multi_select', 'url', 'email', 'phone']);
const RESERVED_OBJECTS = new Set(['company', 'person', 'deal', 'workspace']);
const NAME_KEYS = ['name', 'title', 'company', 'company_name', 'account', 'account_name', 'full_name', 'label'];
const URL_KEYS = ['url', 'link', 'website', 'homepage', 'domain'];
const KEY_RE = /^[a-z][a-z0-9_]{1,39}$/;

const clip = (s, n) => { const t = String(s ?? '').replace(/\s+/g, ' ').trim(); return t.length > n ? t.slice(0, n) : t; };

/** A key from a label: lower snake case, starting with a letter, 2 to 32 characters. Pure. */
export function slugKey(label, fallback = 'field') {
  let base = String(label ?? '').toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
  const lead = base.match(/^([0-9_]+)(.*)$/);
  if (lead) base = `${lead[2].replace(/^_+/, '')}_${lead[1].replace(/_+$/, '')}`.replace(/^_+|_+$/g, '');
  base = (base || fallback).slice(0, 32).replace(/_+$/, '');
  return base.length < 2 ? `${base || 'x'}_${fallback}`.slice(0, 32) : base;
}

/** "Target accounts" -> "Target account", "Companies" -> "Company". Pure. */
export function singular(plural) {
  const p = String(plural ?? '').trim();
  if (/[^aeiou]ies$/i.test(p)) return `${p.slice(0, -3)}y`;
  if (/(ss|x|ch|sh)es$/i.test(p)) return p.slice(0, -2);
  if (/[^s]s$/i.test(p)) return p.slice(0, -1);
  return p;
}

/** One declared field, cleaned, or null. Pure. */
function cleanField(f) {
  if (!f || typeof f !== 'object') return null;
  const label = clip(f.label ?? f.key, 60);
  if (!label) return null;
  const key = f.key && KEY_RE.test(String(f.key)) ? String(f.key) : slugKey(label);
  if (key === 'name') return null;   // every record has a name already
  const type = FIELD_TYPES.has(f.type) ? f.type : 'text';
  const options = (type === 'select' || type === 'multi_select') && Array.isArray(f.options)
    ? [...new Set(f.options.map(o => clip(o, 80)).filter(Boolean))].slice(0, 50) : undefined;
  return { key, label, type, ...(options ? { options } : {}) };
}

/**
 * The table a step saves into, from its config { table, key?, fields? }: { table, fields } or { error }.
 * `table` is the plural label people see ("Target accounts"). Pure.
 */
export function saveRowsTable(c = {}) {
  const plural = clip(c.table, 40);
  if (!plural) return { error: 'save_rows_no_table' };
  const label = clip(singular(plural), 40) || plural;
  let key = c.key != null && String(c.key).trim() ? String(c.key).trim() : slugKey(label, 'table');
  if (!KEY_RE.test(key)) key = slugKey(key, 'table');
  if (RESERVED_OBJECTS.has(key)) return { error: 'save_rows_reserved_table' };
  const fields = [];
  for (const f of Array.isArray(c.fields) ? c.fields : []) {
    const clean = cleanField(f);
    if (clean && !fields.some(x => x.key === clean.key)) fields.push(clean);
  }
  return {
    table: { key, label, plural, icon: 'layers', description: 'Rows a workflow saved. Edit them like any record.' },
    fields: fields.slice(0, MAX_FIELDS),
  };
}

/** The JSON inside a model's answer: fenced, bare, or the first list/object in prose. Pure. */
function parseJsonish(text) {
  const raw = String(text ?? '').trim();
  if (!raw) return { value: [] };
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/i)?.[1]?.trim();
  for (const candidate of [fenced, raw, raw.match(/\[[\s\S]*\]/)?.[0], raw.match(/\{[\s\S]*\}/)?.[0]]) {
    if (!candidate) continue;
    try { return { value: JSON.parse(candidate) }; } catch { /* the next shape */ }
  }
  return { error: 'save_rows_unreadable' };
}

/**
 * The rows, from what the step was given: an array, or text holding a JSON array of objects (or an
 * object with `rows`/`items`/`data`, or any one list inside it). A bare string or number becomes a
 * row with that name. -> { rows } | { error }. Pure.
 */
export function parseRows(input) {
  let value = input;
  if (typeof input === 'string') {
    const p = parseJsonish(input);
    if (p.error) return p;
    value = p.value;
  }
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const inner = value.rows ?? value.items ?? value.data ?? value.results ?? Object.values(value).find(Array.isArray);
    value = Array.isArray(inner) ? inner : [value];
  }
  if (value == null) return { rows: [] };
  if (!Array.isArray(value)) return { error: 'save_rows_unreadable' };
  const rows = [];
  for (const x of value) {
    if (x && typeof x === 'object' && !Array.isArray(x)) rows.push(x);
    else if (typeof x === 'string' || typeof x === 'number') { if (String(x).trim()) rows.push({ name: String(x).trim() }); }
    if (rows.length >= SAVE_ROWS_MAX) break;
  }
  return { rows };
}

const isUrlish = (v) => typeof v === 'string' && /^(https?:\/\/)?[\w-]+(\.[\w-]+)+(\/\S*)?$/i.test(v.trim());
const flat = (v) => (Array.isArray(v) ? v.map(x => (x && typeof x === 'object' ? JSON.stringify(x) : String(x))).join(', ')
  : v && typeof v === 'object' ? JSON.stringify(v) : v);

/** The type a column's values read as, when nobody declared one. Pure. */
function inferType(key, values) {
  const vs = values.filter(v => v !== null && v !== undefined && v !== '');
  if (!vs.length) return 'text';
  if (vs.every(v => typeof v === 'number' && Number.isFinite(v))) return 'number';
  if (vs.every(v => typeof v === 'boolean')) return 'boolean';
  if ((URL_KEYS.includes(key) || /_url$|_link$/.test(key)) && vs.every(isUrlish)) return 'url';
  if (/email/.test(key) && vs.every(v => typeof v === 'string' && /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v.trim()))) return 'email';
  return 'text';
}

/**
 * The fields the rows need: the declared ones first, then every other key the rows carry (as many
 * as MAX_FIELDS), typed from their values. `name` is the record's own name, never a field. Pure.
 */
export function rowFields(rows = [], declared = []) {
  const fields = [...declared];
  const seen = new Set(fields.map(f => f.key));
  const byLabel = new Map(fields.map(f => [slugKey(f.label), f.key]));
  const columns = new Map();
  for (const r of rows) {
    for (const [k, v] of Object.entries(r)) {
      const key = byLabel.get(slugKey(k)) ?? slugKey(k);
      if (key === 'name' || seen.has(key)) continue;
      if (!columns.has(key)) columns.set(key, { label: clip(k.replace(/_/g, ' ').replace(/^\w/, ch => ch.toUpperCase()), 60), values: [] });
      columns.get(key).values.push(v);
    }
  }
  for (const [key, col] of columns) {
    if (fields.length >= MAX_FIELDS) break;
    fields.push({ key, label: col.label || key, type: inferType(key, col.values) });
  }
  return fields;
}

/** A row's record name: its name, title, company..., else its url, else its first text. Pure. */
export function rowName(row = {}) {
  const pick = (keys) => keys.map(k => row[k]).find(v => (typeof v === 'string' && v.trim()) || typeof v === 'number');
  const v = pick(NAME_KEYS) ?? pick(URL_KEYS) ?? Object.values(row).find(x => typeof x === 'string' && x.trim());
  return clip(v, 200);
}

/** A row as the record writer's values [{ field, value }], keyed the way rowFields keyed them. Pure. */
export function rowValues(row = {}, fields = []) {
  const byLabel = new Map(fields.map(f => [slugKey(f.label), f.key]));
  const keys = new Set(fields.map(f => f.key));
  const out = [];
  for (const [k, v] of Object.entries(row)) {
    const key = byLabel.get(slugKey(k)) ?? slugKey(k);
    if (key === 'name' || !keys.has(key)) continue;
    const value = flat(v);
    if (value === null || value === undefined || value === '') continue;
    out.push({ field: key, value: typeof value === 'string' ? value.slice(0, VALUE_CHARS) : value });
  }
  return out;
}

/** A url as one string to compare: no scheme, no www, no trailing slash, lower case. Pure. */
export const normalUrl = (u) => String(u ?? '').trim().toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/[/?#]+$/, '');
const normalName = (n) => String(n ?? '').replace(/\s+/g, ' ').trim().toLowerCase();

/** What a row is known by: its url when it has one, else its name. Pure. */
export function rowIdentity(row = {}) {
  const url = URL_KEYS.map(k => row[k]).find(v => typeof v === 'string' && v.trim());
  if (url) return { kind: 'url', value: normalUrl(url) };
  const name = rowName(row);
  return name ? { kind: 'name', value: normalName(name) } : null;
}

/**
 * The rows not already saved: a row whose url (or name, with no url) is in `existing` or earlier in
 * the list is skipped. `existing` = { urls: Set, names: Set }, normalised. Pure.
 */
export function dedupeRows(rows = [], existing = { urls: new Set(), names: new Set() }) {
  const urls = new Set(existing.urls ?? []);
  const names = new Set(existing.names ?? []);
  const fresh = [];
  let skipped = 0;
  for (const r of rows) {
    const id = rowIdentity(r);
    if (!id) { skipped++; continue; }   // nothing to call it by: not a row
    const seen = id.kind === 'url' ? urls : names;
    if (seen.has(id.value)) { skipped++; continue; }
    seen.add(id.value);
    // A url row also claims its name, so a later row with the same name and no url is the same one.
    if (id.kind === 'url') names.add(normalName(rowName(r)));
    fresh.push(r);
  }
  return { fresh, skipped };
}

/**
 * The table in this workspace, made when it is missing (as a system object, like the monitor's), and
 * any missing fields added. Nothing is renamed or removed; an archived table is brought back. -> key.
 */
export async function ensureRowsTable(supabase, workspaceId, table, fields = []) {
  const { data: obj } = await supabase.from('object_definitions').select('key, archived_at').eq('workspace_id', workspaceId).eq('key', table.key).maybeSingle();
  if (!obj) {
    const { error } = await supabase.from('object_definitions').insert({ workspace_id: workspaceId, key: table.key, label: table.label, plural: table.plural, icon: table.icon, description: table.description });
    if (error && error.code !== '23505') throw new Error(`rows table: ${error.message}`);
  } else if (obj.archived_at) {
    await supabase.from('object_definitions').update({ archived_at: null }).eq('workspace_id', workspaceId).eq('key', table.key);
  }
  const { data: have } = await supabase.from('field_definitions').select('key, position').eq('workspace_id', workspaceId).eq('object', table.key);
  const keys = new Set((have ?? []).map(f => f.key));
  const start = Math.max(-1, ...(have ?? []).map(f => Number(f.position)).filter(Number.isFinite)) + 1;
  const missing = fields.filter(f => !keys.has(f.key));
  if (missing.length) {
    const { error } = await supabase.from('field_definitions').insert(missing.map((f, i) => ({
      workspace_id: workspaceId, object: table.key, key: f.key, label: f.label, type: f.type, options: f.options ?? [], config: {},
      // 'person': editable, and never picked up by the AI field filler.
      description: '', filled_by: 'person', edit_policy: 'editable', position: start + i,
    })));
    if (error && error.code !== '23505') throw new Error(`rows table fields: ${error.message}`);
  }
  return table.key;
}

/** The urls and names already in the table, normalised, for dedupe. */
export async function tableIdentities(supabase, workspaceId, object) {
  const { data: ents } = await supabase.from('entities').select('id, status').eq('workspace_id', workspaceId)
    .eq('type', 'record').eq('object', object).order('created_at', { ascending: false }).limit(1000);
  const ids = (ents ?? []).filter(e => e.status !== 'merged').map(e => e.id);
  if (!ids.length) return { urls: new Set(), names: new Set() };
  const { data: claims } = await supabase.from('claims').select('entity_id, property, value').eq('workspace_id', workspaceId)
    .in('entity_id', ids).in('property', ['name', ...URL_KEYS.map(k => `field.${k}`)]).is('invalid_at', null);
  const un = (v) => (v && typeof v === 'object' && !Array.isArray(v) && 'value' in v ? v.value : v);
  const urls = new Set(), names = new Set();
  for (const c of claims ?? []) {
    const v = un(c.value);
    if (typeof v !== 'string' || !v.trim()) continue;
    if (c.property === 'name') names.add(normalName(v)); else urls.add(normalUrl(v));
  }
  return { urls, names };
}

/** Fill every string inside an inline rows array with the run's variables. */
async function fillDeep(v, fill) {
  if (typeof v === 'string') return fill(v);
  if (Array.isArray(v)) return Promise.all(v.map(x => fillDeep(x, fill)));
  if (v && typeof v === 'object') return Object.fromEntries(await Promise.all(Object.entries(v).map(async ([k, x]) => [k, await fillDeep(x, fill)])));
  return v;
}

/** The field a living table is matched on: the step's `upsert_on`, else `deal_id` when every row has one. Pure. */
export function upsertKeyOf(c = {}, rows = []) {
  const want = c.upsert_on != null && String(c.upsert_on).trim() ? slugKey(String(c.upsert_on)) : null;
  if (want) return want;
  return rows.length && rows.every(r => r && r.deal_id != null && String(r.deal_id).trim()) ? 'deal_id' : null;
}

/** The field a living table stamps when a run changes a row. */
export const UPDATED_FIELD = { key: 'updated', label: 'Updated', type: 'date' };

const unwrapValue = (v) => (v && typeof v === 'object' && !Array.isArray(v) && 'value' in v ? v.value : v);
const same = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null)
  || (a != null && b != null && String(a).trim() === String(b).trim());

/**
 * A living table's rows, for matching: by key value and by name, each { id, name, values, edited }.
 * `edited`: the fields whose last write was a person's (a hand edit), so a run keeps them.
 */
export async function tableIndex(supabase, workspaceId, object, keyField) {
  const { data: ents } = await supabase.from('entities').select('id, status, created_at').eq('workspace_id', workspaceId)
    .eq('type', 'record').eq('object', object).order('created_at', { ascending: false }).limit(2000);
  const live = (ents ?? []).filter(e => e.status !== 'merged' && e.status !== 'archived');
  const rows = new Map(live.map(e => [e.id, { id: e.id, name: '', values: {}, edited: [], created_at: e.created_at ?? null }]));
  const ids = [...rows.keys()];
  for (let i = 0; i < ids.length; i += 200) {
    const chunk = ids.slice(i, i + 200);
    const [{ data: claims }, { data: obs }] = await Promise.all([
      supabase.from('claims').select('entity_id, property, value').eq('workspace_id', workspaceId).in('entity_id', chunk).is('invalid_at', null),
      // Every write to these rows, in order: the last one per field says whose value stands.
      supabase.from('observations').select('entity_id, property, method, observed_at').eq('workspace_id', workspaceId)
        .in('entity_id', chunk).eq('kind', 'state').order('observed_at', { ascending: true }).limit(20_000),
    ]);
    for (const c of claims ?? []) {
      const row = rows.get(c.entity_id);
      if (!row) continue;
      if (c.property === 'name') row.name = String(unwrapValue(c.value) ?? '');
      else if (String(c.property).startsWith('field.')) row.values[String(c.property).slice(6)] = unwrapValue(c.value);
    }
    const last = new Map();
    for (const o of obs ?? []) last.set(`${o.entity_id}|${o.property}`, o.method);
    for (const [k, method] of last) {
      if (method !== 'user_input') continue;
      const [id, property] = k.split('|');
      const row = rows.get(id);
      if (!row) continue;
      row.edited.push(property === 'name' ? 'name' : String(property).replace(/^field\./, ''));
    }
  }
  const byKey = new Map();
  const byName = new Map();
  for (const r of rows.values()) {
    const kv = keyField ? r.values[keyField] : null;
    if (kv != null && String(kv).trim() && !byKey.has(String(kv).trim())) byKey.set(String(kv).trim(), r);
    if (r.name && !byName.has(normalName(r.name))) byName.set(normalName(r.name), r);
  }
  return { byKey, byName };
}

/**
 * A living table's plan for these rows: each { row, match (the existing row or null), writes (the
 * values to write: what changed, never a field edited by hand), kept (edited fields left alone) }. Rows
 * with the same key twice keep the first. Pure.
 */
export function upsertPlan(rows = [], index = { byKey: new Map(), byName: new Map() }, keyField, fields = []) {
  const out = [];
  const seen = new Set();
  for (const r of rows) {
    const kv = r?.[keyField] != null ? String(r[keyField]).trim() : '';
    const name = rowName(r);
    const id = kv ? `k:${kv}` : name ? `n:${normalName(name)}` : null;
    if (!id || seen.has(id)) continue;
    seen.add(id);
    // A row from before the table had keys is the same deal when its name matches and it has no key.
    const byName = name ? index.byName.get(normalName(name)) : null;
    const match = (kv && index.byKey.get(kv)) || (byName && !(byName.values?.[keyField] != null && String(byName.values[keyField]).trim() && kv) ? byName : null);
    const values = rowValues(r, fields);
    if (!match) { out.push({ row: r, match: null, writes: values, kept: [] }); continue; }
    const edited = new Set(match.edited ?? []);
    const kept = values.filter(v => edited.has(v.field) && !same(match.values?.[v.field], v.value)).map(v => v.field);
    const writes = values.filter(v => !edited.has(v.field) && !same(match.values?.[v.field], v.value));
    out.push({ row: r, match, writes, kept: [...new Set([...kept, ...[...edited].filter(f => f !== UPDATED_FIELD.key)])] });
  }
  return out;
}

/**
 * The step. `rc` = { supabase, workspaceId, automation, ctx, hold, write, fill, fallback }: `fill`
 * fills a template with the run's variables, `fallback` is what the last AI step wrote (the rows
 * when the step names none). -> { saved, skipped, vars, detail, extra } | { stop: reason }
 */
export async function runSaveRowsStep(s, rc) {
  const { supabase, workspaceId, automation, ctx, hold, write, fill = async (t) => t, fallback = '' } = rc;
  const c = s?.config ?? {};
  const def = saveRowsTable(c);
  if (def.error) return { stop: def.error };
  const given = c.rows === undefined || c.rows === null || (typeof c.rows === 'string' && !c.rows.trim()) ? fallback
    : typeof c.rows === 'string' ? await fill(c.rows) : await fillDeep(c.rows, fill);
  const parsed = parseRows(given);
  if (parsed.error) return { stop: parsed.error };
  const { table } = def;
  const fields = rowFields(parsed.rows, def.fields);
  // A TEST WRITES ITS ROWS (GET-1530). It used to only say what it would save, so after a test the
  // person opened the Play to an empty table: nothing to see, nothing to judge. Rows in the
  // workspace's own table are not a send (holdSends is about what leaves Root), and a test's
  // writes are marked so they wake no other Play (recordWrites fireAll). `previewRows` keeps the old
  // say-only behaviour for a caller that asks for it.
  const dry = !!ctx?.previewRows;
  const isTest = !!(hold || ctx?.test);
  const vars = (n, lines = '') => ({
    ...(s?.id ? { [`steps.${s.id}.count`]: String(n), [`steps.${s.id}.table`]: table.plural, [`steps.${s.id}.output`]: lines } : {}),
  });
  if (!parsed.rows.length) return { saved: [], skipped: 0, vars: vars(0), detail: 'No rows to save', extra: { table: table.key, table_label: table.plural, count: 0, record_ids: [] } };

  // A living table (GET-1381): one row per key, updated in place, hand edits kept.
  const keyField = upsertKeyOf(c, parsed.rows);
  if (keyField) return upsertRows({ s, rc, table, fields: [...fields, ...(fields.some(f => f.key === UPDATED_FIELD.key) ? [] : [UPDATED_FIELD])], rows: parsed.rows, keyField, dry, vars });

  const existing = supabase ? await tableIdentities(supabase, workspaceId, table.key).catch(() => ({ urls: new Set(), names: new Set() })) : { urls: new Set(), names: new Set() };
  const { fresh, skipped } = dedupeRows(parsed.rows, existing);
  const already = skipped ? `, ${skipped} already there` : '';
  if (dry) {
    return {
      saved: [], skipped, vars: vars(fresh.length, fresh.map(r => `• ${rowName(r)}`).join('\n')), held: true,
      detail: `Would save ${fresh.length} row${fresh.length === 1 ? '' : 's'} to ${table.plural}${already}`,
      extra: { table: table.key, table_label: table.plural, count: fresh.length, record_ids: [], preview: fresh.slice(0, 10).map(r => ({ label: 'Row', value: rowName(r) })) },
    };
  }
  if (!write) return { stop: 'record_write_not_available_here' };
  if (!fresh.length) return { saved: [], skipped, vars: vars(0), detail: `Nothing new: ${skipped} already in ${table.plural}`, extra: { table: table.key, table_label: table.plural, count: 0, record_ids: [] } };
  try { await ensureRowsTable(supabase, workspaceId, table, fields); }
  catch (e) { return { stop: `save_rows_table_failed: ${String(e?.message ?? e).slice(0, 160)}` }; }

  const saved = [];
  let failed = 0;
  for (const r of fresh) {
    const res = await Promise.resolve(write({
      supabase, workspaceId, action: 'create', object: table.key, name: rowName(r), values: rowValues(r, fields), lenient: true,
      source: { routineId: automation?.id ?? null, routineName: automation?.name ?? null, runId: ctx?.runId ?? null, depth: (ctx?.chainDepth ?? 0) + 1, ...(isTest ? { test: true } : {}) },
    })).catch(e => ({ ok: false, reason: String(e?.message ?? e) }));
    if (res?.ok) saved.push({ id: res.id, name: res.name ?? rowName(r) }); else failed++;
  }
  if (!saved.length && failed) return { stop: 'save_rows_none_saved' };
  return {
    saved, skipped, vars: vars(saved.length, saved.map(x => `• ${x.name}`).join('\n')),
    detail: `Saved ${saved.length} row${saved.length === 1 ? '' : 's'} to ${table.plural}${already}${failed ? `, ${failed} couldn't be saved` : ''}`,
    extra: { table: table.key, table_label: table.plural, count: saved.length, record_ids: saved.map(x => x.id) },
  };
}

/** The living table's write: rows matched on `keyField`, made or updated, hand edits kept. */
async function upsertRows({ s, rc, table, fields, rows, keyField, dry, vars }) {
  const { supabase, workspaceId, automation, ctx, write } = rc;
  const index = supabase ? await tableIndex(supabase, workspaceId, table.key, keyField).catch(() => ({ byKey: new Map(), byName: new Map() })) : { byKey: new Map(), byName: new Map() };
  const plan = upsertPlan(rows, index, keyField, fields);
  const today = new Date().toISOString().slice(0, 10);
  const made = plan.filter(p => !p.match).length;
  const changed = plan.filter(p => p.match && p.writes.length).length;
  const words = (a, b) => [a ? `${a} new` : '', b ? `${b} updated` : ''].filter(Boolean).join(', ') || 'no change';
  const base = { table: table.key, table_label: table.plural };
  if (dry) {
    return {
      saved: [], skipped: 0, vars: vars(made + changed, plan.map(p => `• ${rowName(p.row)}`).join('\n')), held: true,
      detail: `Would save to ${table.plural}: ${words(made, changed)}`,
      extra: { ...base, count: made + changed, record_ids: [], preview: plan.slice(0, 10).map(p => ({ label: p.match ? 'Update' : 'Row', value: rowName(p.row) })) },
    };
  }
  if (!write) return { stop: 'record_write_not_available_here' };
  try { await ensureRowsTable(supabase, workspaceId, table, fields); }
  catch (e) { return { stop: `save_rows_table_failed: ${String(e?.message ?? e).slice(0, 160)}` }; }
  const source = { routineId: automation?.id ?? null, routineName: automation?.name ?? null, runId: ctx?.runId ?? null, depth: (ctx?.chainDepth ?? 0) + 1, ...(rc.hold || ctx?.test ? { test: true } : {}) };
  const saved = [];
  let failed = 0;
  for (const p of plan) {
    const name = rowName(p.row);
    const key = p.row[keyField] != null ? String(p.row[keyField]) : null;
    if (!p.match) {
      const res = await Promise.resolve(write({ supabase, workspaceId, action: 'create', object: table.key, name, lenient: true, source,
        values: [...p.writes, { field: UPDATED_FIELD.key, value: today }] })).catch(e => ({ ok: false, reason: String(e?.message ?? e) }));
      if (res?.ok) saved.push({ id: res.id, name: res.name ?? name, key, state: 'created', edited: [] }); else failed++;
      continue;
    }
    if (!p.writes.length) { saved.push({ id: p.match.id, name: p.match.name || name, key, state: 'unchanged', edited: p.kept }); continue; }
    const res = await Promise.resolve(write({ supabase, workspaceId, action: 'update', recordId: p.match.id, lenient: true, source,
      values: [...p.writes, { field: UPDATED_FIELD.key, value: today }] })).catch(e => ({ ok: false, reason: String(e?.message ?? e) }));
    if (res?.ok) saved.push({ id: p.match.id, name: p.match.name || name, key, state: 'updated', edited: p.kept }); else failed++;
  }
  if (!saved.length && failed) return { stop: 'save_rows_none_saved' };
  const created = saved.filter(x => x.state === 'created').length;
  const updated = saved.filter(x => x.state === 'updated').length;
  const kept = saved.filter(x => x.edited?.length).length;
  return {
    saved, skipped: 0, vars: vars(created + updated, saved.map(x => `• ${x.name}`).join('\n')),
    detail: `Saved to ${table.plural}: ${words(created, updated)}${kept ? `, kept your edits on ${kept}` : ''}${failed ? `, ${failed} couldn't be saved` : ''}`,
    extra: { ...base, count: created + updated, record_ids: saved.map(x => x.id), saved },
  };
}

/**
 * A table's rows as plain objects ({ name, <field key>: value, created_at }), newest first, for a step
 * that reads them back (the win/loss report, GET-1375). At most `limit`.
 */
export async function tableRows(supabase, workspaceId, object, { limit = 500 } = {}) {
  const { data: ents } = await supabase.from('entities').select('id, status, created_at').eq('workspace_id', workspaceId)
    .eq('type', 'record').eq('object', object).order('created_at', { ascending: false }).limit(limit);
  const live = (ents ?? []).filter(e => e.status !== 'merged');
  if (!live.length) return [];
  const byId = new Map(live.map(e => [e.id, { name: '', created_at: e.created_at ?? null }]));
  const ids = [...byId.keys()];
  const un = (v) => (v && typeof v === 'object' && !Array.isArray(v) && 'value' in v ? v.value : v);
  for (let i = 0; i < ids.length; i += 200) {
    const { data: claims } = await supabase.from('claims').select('entity_id, property, value').eq('workspace_id', workspaceId)
      .in('entity_id', ids.slice(i, i + 200)).is('invalid_at', null);
    for (const c of claims ?? []) {
      const row = byId.get(c.entity_id);
      if (!row) continue;
      if (c.property === 'name') row.name = String(un(c.value) ?? '');
      else if (String(c.property).startsWith('field.')) row[String(c.property).slice(6)] = un(c.value);
    }
  }
  return [...byId.values()].filter(r => r.name);
}
