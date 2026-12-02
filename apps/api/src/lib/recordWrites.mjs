// Writes to the workspace's own records that are not a person's edit (GET-1212, GET-1213, GET-1215):
// a workflow's "Update record" and "Create linked record" steps, and a webhook delivery turned into
// a record. Same storage as PATCH/PUT in routes/api/fields.mjs (an observation for the history,
// then the value asserted as a claim), the same value checks (fieldRegistry coerceValue), and the
// same edit policies: a read-only or computed field is never written. An AI-only field is: a
// workflow is the system writing, not a person.
//
// Every write names where it came from (raw.via, raw.routine_id, raw.routine_name), so a record's
// history says "set by workflow X". After writing, the record events go to fireRecordEvent with the
// workflow as their origin, so the loop guard can stop a workflow re-triggering itself.

import {
  getSupabaseClient, recordObservation, assertClaims, getOrCreateEntity, resolveEntity, fireRecordEvent, valueAtPath, ownerMaySee,
} from '@useroothq/core';
import { coerceValue, propertyOf, recordName, linkType, COMPUTED_TYPES, unwrap, BUILTIN_OBJECTS } from './fieldRegistry.mjs';

const MAX_VALUES = 60;
const BUILTIN = new Set(['company', 'person', 'deal']);
const OBJECT_LABEL = Object.fromEntries(BUILTIN_OBJECTS.map(o => [o.key, o.label]));

/** The default writer: an observation for the history, then the value asserted. */
export async function writeSourcedValue({ db = getSupabaseClient, workspaceId, entityId, property, value, source }) {
  const supabase = db();
  await recordObservation(supabase, {
    workspaceId, entityId, kind: 'state', property, value, source: source.kind, method: 'automation',
    raw: {
      via: source.kind, routine_id: source.routineId ?? null, routine_name: source.routineName ?? null,
      run_id: source.runId ?? null, ...(source.deliveryId ? { delivery_id: source.deliveryId } : {}),
    },
  });
  await assertClaims(supabase, workspaceId, entityId, { values: { [property]: value }, source: source.kind });
}

const sameValue = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/**
 * The record writer. `fire` defaults to running the workflows that listen (not awaited by the
 * writer: a step that writes must not wait for the workflows it starts).
 */
export function recordWriter({
  db = getSupabaseClient, writeValue = (args) => writeSourcedValue({ db, ...args }),
  fire = (ws, event) => { fireRecordEvent(db(), ws, event).catch(() => {}); },
  getOrCreate = getOrCreateEntity, resolve = resolveEntity, maySee = ownerMaySee,
} = {}) {
  const fieldsOf = async (ws) => {
    const { data, error } = await db().from('field_definitions').select('*').eq('workspace_id', ws);
    if (error) throw error;
    return (data ?? []).filter(r => !r.archived_at);
  };
  const currentValues = async (ws, entityId, properties) => {
    if (!properties.length) return {};
    const { data, error } = await db().from('claims').select('entity_id, property, value')
      .eq('workspace_id', ws).eq('entity_id', entityId).in('property', properties).is('invalid_at', null);
    if (error) throw error;
    return Object.fromEntries((data ?? []).filter(c => c.entity_id === entityId).map(c => [c.property, unwrap(c.value)]));
  };
  const entityOf = async (ws, id) => {
    if (typeof id !== 'string' || !id) return null;
    const { data, error } = await db().from('entities').select('id, type, object, status').eq('workspace_id', ws).eq('id', id).maybeSingle();
    if (error) throw error;
    return data && data.status !== 'merged' ? data : null;
  };
  const objectKey = (e) => (e.type === 'record' ? e.object : e.type);

  /**
   * Check every { field, value } against the object's fields before anything is written: { writes } or
   * { reason }. `lenient`: a value that does not fit is left out and listed, instead of refusing all.
   */
  const checkValues = (defs, object, values, { lenient = false } = {}) => {
    const writes = [];
    const skipped = [];
    for (const { field, value } of (Array.isArray(values) ? values : []).slice(0, MAX_VALUES)) {
      if (field === 'name') {
        const { name, error } = recordName(typeof value === 'string' ? value : value == null ? '' : String(value));
        if (error) { if (lenient) { skipped.push({ field, error }); continue; } return { reason: 'record_name_required' }; }
        writes.push({ field: 'name', property: 'name', value: name });
        continue;
      }
      const def = defs.find(d => d.object === object && d.key === field);
      if (!def) { if (lenient) { skipped.push({ field, error: 'field_not_found' }); continue; } return { reason: 'record_field_not_found' }; }
      if (COMPUTED_TYPES.includes(def.type) || (def.edit_policy ?? 'editable') === 'read_only') {
        if (lenient) { skipped.push({ field, error: 'read_only' }); continue; }
        return { reason: 'record_field_read_only' };
      }
      const { value: v, error } = coerceValue(def, value);
      if (error) { if (lenient) { skipped.push({ field, error }); continue; } return { reason: 'record_value_invalid' }; }
      writes.push({ field, property: propertyOf(field), value: v });
    }
    return { writes, skipped };
  };

  /** Write the checked values; the ones that changed become record events. Returns { values, events }. */
  const apply = async (ws, entity, writes, source, { created = false } = {}) => {
    const before = created ? {} : await currentValues(ws, entity.id, writes.map(w => w.property));
    const out = {};
    const events = [];
    for (const w of writes) {
      if (!created && sameValue(before[w.property], w.value)) { out[w.field] = w.value; continue; }
      await writeValue({ workspaceId: ws, entityId: entity.id, property: w.property, value: w.value, source });
      out[w.field] = w.value;
      if (!created) {
        events.push({ kind: 'record_field_changed', object: objectKey(entity), entityId: entity.id, field: w.field,
          from: before[w.property] ?? null, to: w.value, eventId: `${source.runId ?? source.deliveryId ?? 'w'}:${Date.now()}` });
      }
    }
    return { values: out, events };
  };

  const origin = (source) => ({ routineId: source.routineId ?? null, depth: Number(source.depth) || 1 });
  // A test's write wakes nothing (GET-1530): a test of "find buyers" writes its rows so the person
  // can see them, and must never start a real "email every new buyer" Play on the way.
  const fireAll = (ws, events, source) => { if (source?.test) return; for (const e of events) fire(ws, { ...e, origin: origin(source) }); };

  /** Link two records through a custom link, whichever way round the link was defined. */
  const linkRecords = async (ws, linkKey, a, b) => {
    const { data: links, error } = await db().from('link_definitions').select('*').eq('workspace_id', ws).eq('key', linkKey);
    if (error) throw error;
    const link = (links ?? []).find(l => l.key === linkKey && !l.archived_at);
    if (!link) return { reason: 'record_link_not_found' };
    let from, to;
    if (link.from_object === objectKey(a) && link.to_object === objectKey(b)) { from = a; to = b; }
    else if (link.from_object === objectKey(b) && link.to_object === objectKey(a)) { from = b; to = a; }
    else return { reason: 'record_link_not_found' };
    const now = new Date().toISOString();
    if (link.cardinality === 'one') {
      const { error: closeError } = await db().from('relationships').update({ valid_to: now })
        .eq('workspace_id', ws).eq('from_entity_id', from.id).eq('type', linkType(link.key)).neq('to_entity_id', to.id).is('valid_to', null);
      if (closeError) throw closeError;
    }
    const { error: dbError } = await db().from('relationships').upsert({
      workspace_id: ws, from_entity_id: from.id, to_entity_id: to.id, type: linkType(link.key),
      confidence: 1, valid_from: now, valid_to: null, computed_at: now,
    }, { onConflict: 'workspace_id,from_entity_id,to_entity_id,type' });
    if (dbError) throw dbError;
    return { ok: true };
  };

  /** A new record of a custom object. */
  const createRecord = async (ws, object, name) => {
    const { data, error } = await db().from('entities').insert({ workspace_id: ws, type: 'record', object }).select('id, type, object, status').single();
    if (error) throw error;
    return data;
  };
  const liveObject = async (ws, key) => {
    const { data, error } = await db().from('object_definitions').select('key, label, archived_at').eq('workspace_id', ws).eq('key', key);
    if (error) throw error;
    return (data ?? []).find(o => o.key === key && !o.archived_at) ?? null;
  };

  /**
   * A workflow step's write. { action: 'update', recordId, values } or { action: 'create', object,
   * name, values, link?, linkTo? }, with `source` { routineId, routineName, runId, depth }.
   * -> { ok: true, id, name?, values } | { ok: false, reason }
   */
  const write = async ({ workspaceId: ws, action, recordId, object, name, values = [], link = null, linkTo = null, source = {}, lenient = false }) => {
    const src = { kind: 'workflow', ...source };
    const defs = await fieldsOf(ws);
    if (action === 'update') {
      const entity = await entityOf(ws, recordId);
      if (!entity) return { ok: false, reason: 'record_not_found' };
      // lenient (Save rows on a living table, GET-1381): a value that does not fit is left out, not the whole row.
      const checked = checkValues(defs, objectKey(entity), values, { lenient });
      if (checked.reason) return { ok: false, reason: checked.reason };
      const { values: out, events } = await apply(ws, entity, checked.writes, src);
      fireAll(ws, events, src);
      return { ok: true, id: entity.id, values: out, ...(checked.skipped?.length ? { skipped: checked.skipped } : {}) };
    }
    if (action === 'create') {
      const obj = typeof object === 'string' && !BUILTIN.has(object) ? await liveObject(ws, object) : null;
      if (!obj) return { ok: false, reason: 'record_object_not_found' };
      const named = recordName(name);
      if (named.error) return { ok: false, reason: 'record_name_required' };
      // lenient (Save rows, GET-1372): a value that does not fit its field is left out, not the whole row.
      const checked = checkValues(defs, obj.key, values, { lenient });
      if (checked.reason) return { ok: false, reason: checked.reason };
      let other = null;
      if (link) {
        other = await entityOf(ws, linkTo);
        if (!other) return { ok: false, reason: 'record_not_set' };
      }
      const entity = await createRecord(ws, obj.key);
      await apply(ws, entity, [{ field: 'name', property: 'name', value: named.name }, ...checked.writes.filter(w => w.field !== 'name')], src, { created: true });
      if (link) {
        const linked = await linkRecords(ws, link, entity, other);
        if (linked.reason) {
          // No half-made record: the one just made is archived (kept, like every archive).
          await db().from('entities').update({ status: 'archived', updated_at: new Date().toISOString() }).eq('id', entity.id).eq('workspace_id', ws);
          return { ok: false, reason: linked.reason };
        }
      }
      fireAll(ws, [{ kind: 'record_created', object: obj.key, entityId: entity.id }], src);
      return { ok: true, id: entity.id, name: named.name, values: Object.fromEntries(checked.writes.map(w => [w.field, w.value])), ...(checked.skipped?.length ? { skipped: checked.skipped } : {}) };
    }
    return { ok: false, reason: 'record_write_failed' };
  };

  /**
   * A webhook delivery as a record (GET-1212). The workflow's trigger config says which object, how
   * the payload's fields map onto it ([{ field, path }]) and which field is the key: a record whose
   * key matches is updated, else one is made. People are matched by email and companies by domain,
   * through the same resolution as every other signal. Deals come from the CRM and are never made here.
   * -> { ok: true, recordId, created, object, values, skipped } | { ok: false, reason }
   */
  const fromPayload = async ({ workspaceId: ws, routine, payload, deliveryId = null }) => {
    const cfg = routine?.trigger_config ?? {};
    const object = typeof cfg.object === 'string' ? cfg.object : '';
    if (!object) return { ok: false, reason: 'webhook_object_not_set' };
    if (object === 'deal') return { ok: false, reason: 'webhook_deals_come_from_the_crm' };
    const src = { kind: 'webhook', routineId: routine.id, routineName: routine.name ?? null, deliveryId, depth: 1 };
    const mapping = (Array.isArray(cfg.mapping) ? cfg.mapping : []).filter(m => m?.field && m?.path);
    const raw = mapping.map(m => ({ field: m.field, value: valueAtPath(payload, m.path) })).filter(x => x.value !== undefined);
    const defs = await fieldsOf(ws);
    // People are matched by email and companies by domain: those two are identifiers there, not fields.
    const isIdent = (f) => (object === 'person' && f === 'email') || (object === 'company' && f === 'domain');
    const ident = raw.filter(x => isIdent(x.field));
    const { writes, skipped } = checkValues(defs, object, raw.filter(x => !isIdent(x.field)), { lenient: true });
    const nameWrite = writes.find(w => w.field === 'name');

    let entity = null;
    let created = false;
    if (object === 'person' || object === 'company') {
      const kind = object === 'person' ? 'email' : 'domain';
      const value = String(ident.find(x => x.field === kind)?.value ?? '').trim();
      if (!value) return { ok: false, reason: object === 'person' ? 'webhook_needs_an_email' : 'webhook_needs_a_domain' };
      const known = await resolve(db(), ws, { kind, value });
      // A personal workflow runs as its owner (review finding): it never writes onto a person or a
      // company its owner cannot see, and never says that one exists.
      if (known && !(await maySee(db(), ws, routine, known))) return { ok: false, reason: 'webhook_record_not_visible' };
      const [first, ...rest] = String(nameWrite?.value ?? '').split(' ');
      const id = known ?? await getOrCreate(db(), ws, object, [{ kind, value, source: 'webhook' }],
        { source: 'webhook', ...(object === 'person' && first ? { nameHint: { first_name: first, last_name: rest.join(' ') || null } } : {}) });
      created = !known;
      entity = await entityOf(ws, id) ?? { id, type: object, object: null, status: 'active' };
    } else {
      const obj = await liveObject(ws, object);
      if (!obj) return { ok: false, reason: 'webhook_object_not_found' };
      const keyField = typeof cfg.key === 'string' && cfg.key ? cfg.key : null;
      const keyWrite = keyField ? writes.find(w => w.field === keyField) : null;
      if (keyWrite && keyWrite.value !== null && keyWrite.value !== undefined) {
        entity = await findByKey(ws, object, keyWrite.property, keyWrite.value);
      }
      if (!entity) {
        const fallback = writes.find(w => typeof w.value === 'string' && w.value)?.value ?? null;
        const name = nameWrite?.value ?? (keyWrite?.value != null ? String(keyWrite.value) : fallback) ?? `${obj.label} from webhook`;
        entity = await createRecord(ws, object);
        created = true;
        await apply(ws, entity, [{ field: 'name', property: 'name', value: recordName(String(name)).name ?? `${obj.label} from webhook` }], src, { created: true });
      }
    }
    const rest = created && object !== 'person' && object !== 'company' ? writes.filter(w => w.field !== 'name') : writes;
    const { values, events } = await apply(ws, entity, rest, src, { created });
    const objKey = object;
    fireAll(ws, created ? [{ kind: 'record_created', object: objKey, entityId: entity.id }] : events, src);
    return { ok: true, recordId: entity.id, created, object: objKey, object_label: OBJECT_LABEL[objKey] ?? null, values, skipped };
  };

  /**
   * The live record of `object` whose `property` claim is `value` (text matches any case). The exact
   * JSON match is tried first; when it finds nothing (or the database refuses it), the field's
   * values are read and compared here, so a key stored with other casing or wrapping still matches.
   */
  const KEY_SCAN = 5000;
  const findByKey = async (ws, object, property, value) => {
    const matches = (v) => sameValue(unwrap(v), value) || (typeof value === 'string' && String(unwrap(v) ?? '').trim().toLowerCase() === value.trim().toLowerCase());
    const pick = async (rows) => {
      for (const id of [...new Set((rows ?? []).filter(c => matches(c.value)).map(c => c.entity_id))]) {
        const e = await entityOf(ws, id);
        if (e && e.type === 'record' && e.object === object && e.status === 'active') return e;
      }
      return null;
    };
    try {
      const { data, error } = await db().from('claims').select('entity_id, value')
        .eq('workspace_id', ws).eq('property', property).is('invalid_at', null).eq('value', JSON.stringify(value)).limit(20);
      if (!error) { const hit = await pick(data); if (hit) return hit; }
    } catch { /* fall through to the scan */ }
    const { data, error } = await db().from('claims').select('entity_id, value')
      .eq('workspace_id', ws).eq('property', property).is('invalid_at', null).limit(KEY_SCAN);
    if (error) throw error;
    return pick(data);
  };

  return { write, fromPayload };
}
