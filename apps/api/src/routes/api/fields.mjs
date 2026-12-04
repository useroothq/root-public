// /api/fields — Custom data model 1 (GET-1113): the fields of a workspace's Company, Person and Deal
// records, and their values. Members read; admins define fields; anyone who can write sets a value
// on a field whose edit policy allows it.
//
//   GET    /                  every object's fields (standard + the workspace's own), and is_admin
//   POST   /                  { object, label, type, options?, description?, filled_by?, edit_policy? }
//   PATCH  /:object/:key      { label?, description?, options?, filled_by?, edit_policy?, position?, where? }
//                             (`where` on a rollup: { field, in: [...] } counts only those records; null clears)
//   DELETE /:object/:key      archive the field: hidden everywhere, its values kept
//   POST   /values/read       { ids }  → { values: { [entityId]: { [key]: value } } }
//   PUT    /values            { entityId, key, value }  a person sets (or clears, with null) a value
//   POST   /objects           { label, plural?, icon?, description? }  a custom object (GET-1115)
//   PATCH  /objects/:key      { label?, plural?, icon?, description? }
//   DELETE /objects/:key      archive it (?restore=1 brings it back)
//   POST   /links             { from_object, to_object, label, inverse_label?, cardinality }  (GET-1114)
//   DELETE /links/:key        archive a link
//   GET    /records/:object   the records of a custom object, with their values and links (GET-1115);
//                             ?limit&offset&sort&filter&q page them on the server, with `total` (GET-1247)
//   POST   /aggregate/:object { group_by, metrics, filters, q }  counts, sums and averages per group (GET-1247)
//   POST   /records/:object   { name, values? }  a new record, with its field values in the same call
//   PATCH  /record/:id        { name }  rename it
//   DELETE /record/:id        archive it (?restore=1 brings it back); its values stay
//   POST   /record-links      { link, from, to }  link two records (GET-1114); a "one" link replaces
//   POST   /record-links/remove { link, from, to }  unlink: the row is closed (valid_to), not deleted
//   GET    /targets/:object?q= records a person can link to: companies, people, deals or a custom object's
//   GET    /history/:id       what changed on a record's name and fields, newest first: who or which call,
//                             and the words a call's value came from
//   POST   /scaffold          { objects, fields, links }  build a model in one call: new objects with their
//                             fields, fields on existing objects, and links (an agent's "set up my CRM")
//   POST   /fill/test         { object, key, description? }  a field's prompt on 3 records with calls: what
//                             it would write, the words, the call. Nothing saved (GET-1165)
//   POST   /fill/run          { object, key }  fill every record with calls and no value yet, in the background
//   GET    /fill/status?object&key  how far that fill is
//   GET    /views/:object     the saved views of a records page: the workspace's, and my private ones (GET-1167)
//   POST   /views/:object     { name, visibility: workspace|private, config }  save the page as it is
//   PATCH  /view/:id          { name?, config?, visibility? }  a private view by its owner; a workspace view by a writer
//   DELETE /view/:id          archive it (?restore=1 brings it back)
//   GET    /notes/:id         a record's notes, newest first (GET-1168)
//   POST   /notes/:id         { text }  a person's note on a record
//   DELETE /notes/:id/:note   archive a note: it leaves the record, the row stays
//   GET    /calls/:id         the calls that speak for a record (its linked accounts' and people's): titles and days
//
// Mounted twice: /api/fields for the app (a person's session), and /v2/fields for agents (an API
// key, keyMode): the key's workspace, its owner as the person, an admin key for definitions, a
// read/write key for values and records.
//
// A value goes in as an observation (the history) and is pinned as the person's assertion, the
// same as a person's edit through PATCH /api/contacts/:id.
//
// Record triggers (GET-1213): a new record, a rename and a value set each become a record event
// (`onRecordEvent`), which starts the workflows that listen to it. Not awaited: the person's edit is
// answered first. A workflow's own writes come through lib/recordWrites.mjs, not here.

import { Router } from 'express';
import { getSupabaseClient, recordObservation, assertClaims, NO_CONTENT_VIEWER, fireRecordEvent } from '@useroothq/core';
import { verifySupabaseAuth } from '../../middleware/supabaseAuth.mjs';
import { createMessage, messageText, pipelineModel, writingModel } from '../../lib/llm.mjs';
import { trackLlmUsage } from '../../lib/llmUsage.mjs';
import { requireUsage } from '../../lib/meters.mjs';
import { fillOne, recordsWithCalls, currentValue, peopleFor, callsOf, MAX_FILL } from '../../lib/fieldFill.mjs';
import { randomUUID } from 'node:crypto';
import { isWorkspaceAdmin, isWorkspaceMember, canWrite } from '../../lib/authz.mjs';
import { requestOpens, requestUnopenable, requestBook, ExceptSet } from '../../lib/visibility.mjs';
import {
  OBJECTS, normalizeField, fieldPatch, coerceValue, mergeFields, propertyOf, unwrap,
  normalizeObject, objectPatch, normalizeLink, objectList, linkList,
  objectOfEntity, recordName, linkType, checkLink, displayName, resolveObjectRef, BUILTIN_OBJECTS,
  COMPUTED_TYPES, computeValue, passesWhere,
} from '../../lib/fieldRegistry.mjs';
import { changeOf, summarize, undoPlan } from '../../lib/modelVersions.mjs';
import { proposeMessages, parsePlan } from '../../lib/modelPropose.mjs';
import { logView, viewKindOf } from '../../lib/viewLog.mjs';
import { queryContext, parseListQuery, parseAggregateSpec, applyFilters, applySorts, applySearch, aggregateRows } from '../../lib/recordQuery.mjs';

// '*': `config` (lookups and rollups) arrives with its own migration; a database without it still reads.
const COLUMNS = '*';
const OBJECT_COLUMNS = 'key, label, plural, icon, description, created_at, archived_at';
const LINK_COLUMNS = 'key, from_object, to_object, label, inverse_label, cardinality, archived_at';
const READ_CHUNK = 200;
// PostgREST answers at most 1,000 rows per query (GET-1246). Every read that can return more pages
// through all of them, ordered by id so no row is skipped or read twice. `make` builds a fresh query.
const PAGE = 1000;
export async function pageAll(make) {
  const out = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await make().order('id', { ascending: true }).range(from, from + PAGE - 1);
    if (error) return { data: null, error };
    out.push(...(data ?? []));
    if (!data || data.length < PAGE) return { data: out, error: null };
  }
}
const MAX_IDS = 1000;

/** The default writer: an observation for the history, then the person's value pinned. */
export async function writeFieldValue({ db = getSupabaseClient, workspaceId, entityId, property, value, userId }) {
  const supabase = db();
  await recordObservation(supabase, {
    workspaceId, entityId, kind: 'state', property, value, source: 'user', method: 'user_input',
    raw: { by: userId ?? null, via: 'fields' },
  });
  await assertClaims(supabase, workspaceId, entityId, { values: { [property]: value }, source: 'manual' });
}

// The backfills running in this process, by workspace, object and field (GET-1165). A restart ends
// a fill early; what it wrote stays, and running it again picks up the records still empty.
const FILL_JOBS = new Map();

/** The model asked for one field on one record, billed to the workspace's credits as work a person asked for. */
const defaultAsk = (ws, userId = null) => async ({ system, user }) => {
  const msg = await createMessage({
    meter: false, workspaceId: ws, feature: 'ai-fields-fill', model: pipelineModel(), max_tokens: 500, temperature: 0,
    system, messages: [{ role: 'user', content: user }],
  });
  Promise.resolve().then(() => trackLlmUsage(getSupabaseClient(), { workspaceId: ws, userId, feature: 'ai-fields-fill', model: msg?.model, usage: msg?.usage })).catch(() => {});
  return messageText(msg);
};

/** The model that drafts a data model change (GET-1175): the writing tier, billed as work a person asked for. */
const defaultDesigner = (ws, userId = null) => async ({ system, user }) => {
  const msg = await createMessage({
    meter: false, workspaceId: ws, feature: 'data-model-propose', model: writingModel(), max_tokens: 3000, temperature: 0,
    system, messages: [{ role: 'user', content: user }],
  });
  Promise.resolve().then(() => trackLlmUsage(getSupabaseClient(), { workspaceId: ws, userId, feature: 'data-model-propose', model: msg?.model, usage: msg?.usage })).catch(() => {});
  return messageText(msg);
};

/** Records one import call may add (GET-1186). */
export const IMPORT_MAX = 200;

export function fieldsRouter({
  db = getSupabaseClient, auth = verifySupabaseAuth,
  roles = { member: isWorkspaceMember, admin: isWorkspaceAdmin, writer: canWrite },
  // On a closed workspace a member opens only their book (GET-1757): `sees` answers for one record
  // (its type decides whether the book applies), `hiddenOf` lists every id the caller may not open.
  sees = requestOpens,
  hiddenOf = requestUnopenable,
  bookOf = requestBook,
  writeValue = (args) => writeFieldValue({ db, ...args }),
  keyMode = false,
  ask = null,
  jobs = FILL_JOBS,
  creditGate = requireUsage,
  designer = null,
  onRecordEvent = null,
  // New objects are switched off (2026-11-11): a workspace keeps Companies, People, Deals and the
  // objects it already has, and adds fields and relationships to them. ROOT_NEW_OBJECTS=on (or the
  // option, for tests) turns creating objects back on.
  newObjects = process.env.ROOT_NEW_OBJECTS === 'on',
} = {}) {
  const router = Router();
  // Record triggers (GET-1213): never awaited, never fails the write.
  const recordEvent = (ws, event) => {
    try {
      const out = onRecordEvent ? onRecordEvent(ws, event) : fireRecordEvent(db(), ws, event);
      Promise.resolve(out).catch(err => console.error('[fields record event]', err?.message ?? err));
    } catch (err) { console.error('[fields record event]', err?.message ?? err); }
  };
  /** The value a record holds now for one property, before a write replaces it. */
  const valueNow = async (ws, entityId, property) => {
    const { data } = await db().from('claims').select('entity_id, property, value')
      .eq('workspace_id', ws).eq('entity_id', entityId).eq('property', property).is('invalid_at', null);
    const hit = (data ?? []).find(c => c.entity_id === entityId && c.property === property);
    return hit ? unwrap(hit.value) ?? null : null;
  };
  // An API key's person: its owner, never the no-content stand-in.
  const keyPerson = (req) => (req.memberUserId && !req.noContent && req.memberUserId !== NO_CONTENT_VIEWER ? req.memberUserId : null);
  const isAdmin = async (req) => keyMode ? !!keyPerson(req) && req.viewerScope === 'admin' : !!await roles.admin(db(), req.workspaceId, req.internalUserId);
  const isWriter = async (req) => keyMode ? req.keyCapability !== 'read_only' : !!await roles.writer(db(), req.workspaceId, req.internalUserId);

  // Express 4 doesn't catch a rejected async handler: every step answers its own errors.
  const guarded = (route, handler) => async (req, res, next) => {
    try { await handler(req, res, next); } catch (err) {
      console.error(`[${route}]`, err.message);
      if (!res.headersSent) res.status(err.notSetUp ? 503 : 500).json({ error: err.notSetUp ? 'not_set_up' : 'internal_error' });
    }
  };
  const member = guarded('fields member', async (req, res, next) => {
    if (keyMode) {
      if (!req.workspaceId) return res.status(401).json({ error: 'api_key_required' });
      req.internalUserId = keyPerson(req);
      return next();
    }
    const workspaceId = req.query.workspaceId ?? req.body?.workspaceId;
    if (typeof workspaceId !== 'string') return res.status(400).json({ error: 'workspaceId_required' });
    if (!req.internalUserId || !await roles.member(db(), workspaceId, req.internalUserId)) return res.status(403).json({ error: 'not_a_member' });
    req.workspaceId = workspaceId;
    next();
  });
  const admin = guarded('fields admin', async (req, res, next) => {
    if (!await isAdmin(req)) return res.status(403).json({ error: 'admin_required' });
    next();
  });

  // A database without the table yet reads as no custom fields; a write says so instead of failing.
  const notSetUp = (error) => error?.code === '42P01' || error?.code === 'PGRST205';
  const rowsOf = async (workspaceId) => {
    const { data, error } = await db().from('field_definitions').select(COLUMNS).eq('workspace_id', workspaceId);
    if (notSetUp(error)) return [];
    if (error) throw error;
    return data ?? [];
  };
  const tableRows = async (table, cols, workspaceId) => {
    const { data, error } = await db().from(table).select(cols).eq('workspace_id', workspaceId);
    if (notSetUp(error)) return [];
    if (error) throw error;
    return data ?? [];
  };
  const objectsOf = (ws) => tableRows('object_definitions', OBJECT_COLUMNS, ws);
  const linksOf = (ws) => tableRows('link_definitions', LINK_COLUMNS, ws);
  // How many records each object holds: the built-ins by type, the workspace's own (GET-1187) by
  // object, archived records left out. A failed count is no count.
  const countsOf = async (ws, custom = []) => {
    const out = {};
    await Promise.all([
      ...OBJECTS.map(async (type) => {
        try {
          const { count, error } = await db().from('entities').select('id', { count: 'estimated', head: true }).eq('workspace_id', ws).eq('type', type);
          if (!error && typeof count === 'number') out[type] = count;
        } catch { /* leave it out */ }
      }),
      ...custom.map(async (key) => {
        try {
          const { count, error } = await db().from('entities').select('id', { count: 'exact', head: true })
            .eq('workspace_id', ws).eq('type', 'record').eq('object', key).neq('status', 'archived');
          if (!error && typeof count === 'number') out[key] = count;
        } catch { /* leave it out */ }
      }),
    ]);
    return out;
  };
  const fail = (error) => {
    if (notSetUp(error)) throw Object.assign(new Error('field_definitions missing'), { notSetUp: true });
    if (error) throw error;
  };

  // ---- Data model history (GET-1173): every change to the model is one version ----
  // Recording never fails the change itself: a database without the table yet (or a failed insert)
  // changes the model and logs that no version was kept.
  const VERSIONS_TABLE = 'data_model_versions';
  const recordVersion = async (req, changes, { reverts = null, summary = null } = {}) => {
    const kept = changes.filter(Boolean);
    if (!kept.length) return null;
    const note = typeof req.body?.note === 'string' && req.body.note.trim() ? req.body.note.trim().slice(0, 2000) : null;
    const row = {
      id: randomUUID(), workspace_id: req.workspaceId, actor_user_id: req.internalUserId ?? null,
      via: keyMode ? 'agent' : 'settings', summary: (summary ?? summarize(kept)).slice(0, 500),
      note: reverts ? null : note, changes: kept, reverts,
    };
    try {
      const { error } = await db().from(VERSIONS_TABLE).insert(row);
      if (error) { if (!notSetUp(error)) console.error('[fields versions] not kept:', error.message); return null; }
      return row;
    } catch (err) {
      console.error('[fields versions] not kept:', err.message);
      return null;
    }
  };

  // ---- Lookups and rollups: worked out when read, from the links and the linked records' claims ----
  // A database without a function yet (a migration not applied), or a fake without rpc, reads the old way.
  const missingFunction = (error) => ['PGRST202', '42883'].includes(error?.code);
  const rpcOf = async (fn, args) => {
    const client = db();
    if (typeof client.rpc !== 'function') return { missing: true };
    const { data, error } = await client.rpc(fn, args);
    if (missingFunction(error)) return { missing: true };
    if (error) throw error;
    return { data };
  };

  /** The live links of these types touching `ids`, newest first, and the linked records' claims. */
  const linkInputs = async (req, ids, types, props, hidden) => {
    const ws = req.workspaceId;
    const fast = await rpcOf('records_link_inputs', { p_workspace: ws, p_ids: ids, p_types: types, p_props: props, p_hidden: [...hidden] });
    if (!fast.missing) {
      const rels = [], live = new Map(), claims = {};
      for (const r of fast.data ?? []) {
        rels.push({ from_entity_id: r.from, to_entity_id: r.to, type: r.type });
        for (const [id, type, props] of [[r.from, r.from_type, r.from_props], [r.to, r.to_type, r.to_props]]) {
          if (!type) continue;
          live.set(id, { id, type });
          const kept = Object.fromEntries(Object.entries(props ?? {}).map(([k, v]) => [k, unwrap(v)]).filter(([, v]) => v !== null && v !== undefined));
          claims[id] = { ...(claims[id] ?? {}), ...kept };
        }
      }
      return { rels, live, claims };
    }
    const rels = [];
    for (let i = 0; i < ids.length; i += READ_CHUNK) {
      const chunk = ids.slice(i, i + READ_CHUNK);
      for (const side of ['from_entity_id', 'to_entity_id']) {
        const { data, error } = await pageAll(() => db().from('relationships').select('id, from_entity_id, to_entity_id, type, valid_from')
          .eq('workspace_id', ws).in('type', types).is('valid_to', null).in(side, chunk));
        if (error) throw error;
        rels.push(...(data ?? []));
      }
    }
    // Newest link first, so "latest" is the most recently linked.
    rels.sort((a, b) => String(b.valid_from ?? '').localeCompare(String(a.valid_from ?? '')));
    const others = [...new Set(rels.flatMap(r => [r.from_entity_id, r.to_entity_id]))];
    const live = new Map();
    for (let i = 0; i < others.length; i += READ_CHUNK) {
      const { data, error } = await db().from('entities').select('id, type, object, status').eq('workspace_id', ws).in('id', others.slice(i, i + READ_CHUNK));
      if (error) throw error;
      for (const e of data ?? []) if (e.status === 'active' && !hidden.has(e.id)) live.set(e.id, e);
    }
    const claims = props.length ? await claimsOf(ws, [...live.keys()], q => q.in('property', props)) : {};
    return { rels, live, claims };
  };

  /**
   * { [entityId]: { [fieldKey]: value } } for the computed fields of these records. `objectOf`
   * maps each id to its object. Hidden or archived linked records count for nothing. `hidden` may be
   * passed when the caller has it already.
   */
  const computedFor = async (req, ids, objectOf, hiddenIds = null) => {
    const ws = req.workspaceId;
    const defs = (await rowsOf(ws)).filter(r => COMPUTED_TYPES.includes(r.type) && !r.archived_at && r.config?.link);
    const objects = new Set(ids.map(id => objectOf[id]));
    const wanted = defs.filter(d => objects.has(d.object));
    if (!wanted.length || !ids.length) return {};
    const types = [...new Set(wanted.map(d => linkType(d.config.link)))];
    const hidden = hiddenIds ?? await hiddenOf(db(), ws, req);
    const props = [...new Set(wanted.flatMap(d => [
      ...(d.config.property === 'name' ? NAME_PROPS : d.config.property ? [d.config.property] : []),
      ...(d.config.where?.property ? [d.config.where.property] : []),
    ]))];
    const { rels, live, claims } = await linkInputs(req, ids, types, props, hidden);
    // The other ends per record, link type and direction, newest link first, each once.
    const ends = new Map();
    const push = (k, x) => { if (!ends.has(k)) ends.set(k, []); const list = ends.get(k); if (!list.includes(x)) list.push(x); };
    for (const r of rels) {
      push(`${r.type}|out|${r.from_entity_id}`, r.to_entity_id);
      push(`${r.type}|in|${r.to_entity_id}`, r.from_entity_id);
    }
    const read = (id, d) => {
      if (d.config.property === 'name') return displayName(live.get(id)?.type, claims[id]) || null;
      return d.config.property ? claims[id]?.[d.config.property] ?? null : null;
    };
    const out = {};
    for (const id of ids) {
      for (const d of wanted.filter(x => x.object === objectOf[id])) {
        const linked = (ends.get(`${linkType(d.config.link)}|${d.config.dir === 'out' ? 'out' : 'in'}|${id}`) ?? [])
          .filter(x => live.has(x) && !hidden.has(x))
          // A rollup's "Only where" (GET-1234): only the linked records whose select value matches.
          .filter(x => passesWhere(d.config.where, claims[x]?.[d.config.where?.property]));
        const v = computeValue(d.config, linked.map(x => read(x, d)));
        if (v !== null && v !== undefined) (out[id] ??= {})[d.key] = v;
      }
    }
    return out;
  };

  // ---- Records of the workspace's own objects (GET-1115) and links between records (GET-1114) ----

  const MAX_RECORDS = 50000;
  const NAME_PROPS = ['name', 'first_name', 'last_name'];
  const liveObject = async (ws, key) => (await objectsOf(ws)).find(o => o.key === key && !o.archived_at) ?? null;
  const entityOf = async (ws, id) => {
    if (typeof id !== 'string') return null;
    const { data, error } = await db().from('entities').select('id, type, object, status').eq('id', id).eq('workspace_id', ws).maybeSingle();
    if (error) throw error;
    return data && data.status !== 'merged' ? data : null;
  };
  /** { [entityId]: { [property]: value } } for these ids, the claims picked by `pick`. */
  const claimsOf = async (ws, ids, pick) => {
    const out = {};
    for (let i = 0; i < ids.length; i += READ_CHUNK) {
      const { data, error } = await pageAll(() => pick(db().from('claims').select('id, entity_id, property, value')
        .eq('workspace_id', ws).in('entity_id', ids.slice(i, i + READ_CHUNK)).is('invalid_at', null)));
      if (error) throw error;
      for (const c of data ?? []) {
        const v = unwrap(c.value);
        if (v !== null && v !== undefined) (out[c.entity_id] ??= {})[c.property] = v;
      }
    }
    return out;
  };
  const namesOf = async (ws, entities) => {
    const claims = await claimsOf(ws, entities.map(e => e.id), q => q.in('property', NAME_PROPS));
    return Object.fromEntries(entities.map(e => [e.id, displayName(e.type, claims[e.id])]));
  };
  const writer = guarded('fields writer', async (req, res, next) => {
    if (!await isWriter(req)) return res.status(403).json({ error: 'read_only' });
    next();
  });

  /**
   * Every record of an object, the old way (before 2026_11_09_records_page.sql): entities paged, then
   * names, values and links in chunks. Kept for a database without the functions yet.
   */
  const legacyRecords = async (req, object, archived, hidden) => {
    const ws = req.workspaceId;
    const base = () => {
      const q = db().from('entities').select('id, type, object, status, created_at')
        .eq('workspace_id', ws).eq('type', 'record').eq('object', object.key);
      return archived ? q.in('status', ['active', 'archived']) : q.eq('status', 'active');
    };
    const { data: paged, error } = await pageAll(base);
    if (notSetUp(error) || error?.code === '42703') return [];
    if (error) throw error;
    const rows = paged.sort((a, b) => String(a.created_at).localeCompare(String(b.created_at))).slice(0, MAX_RECORDS);
    const ids = rows.map(r => r.id);
    const [names, fields] = await Promise.all([
      claimsOf(ws, ids, q => q.eq('property', 'name')),
      claimsOf(ws, ids, q => q.like('property', 'field.%')),
    ]);
    // The links on these records, both ways, and how the other end reads.
    const links = {};
    if (ids.length) {
      const mineSet = new Set(ids);
      const rels = [];
      for (let i = 0; i < ids.length; i += READ_CHUNK) {
        const chunk = ids.slice(i, i + READ_CHUNK);
        for (const side of ['from_entity_id', 'to_entity_id']) {
          const { data, error: relError } = await pageAll(() => db().from('relationships').select('id, from_entity_id, to_entity_id, type')
            .eq('workspace_id', ws).like('type', 'link:%').is('valid_to', null).in(side, chunk));
          if (relError) throw relError;
          rels.push(...(data ?? []));
        }
      }
      const others = [...new Set(rels.flatMap(r => [r.from_entity_id, r.to_entity_id]))];
      const otherRows = [];
      for (let i = 0; i < others.length; i += READ_CHUNK) {
        const { data, error: eError } = await db().from('entities').select('id, type, object, status')
          .eq('workspace_id', ws).in('id', others.slice(i, i + READ_CHUNK));
        if (eError) throw eError;
        otherRows.push(...(data ?? []));
      }
      const live = new Map(otherRows.filter(e => e.status === 'active').map(e => [e.id, e]));
      const otherNames = await namesOf(ws, [...live.values()]);
      const seen = new Set();
      for (const r of rels) {
        const key = r.type.slice('link:'.length);
        const tag = `${r.type}|${r.from_entity_id}|${r.to_entity_id}`;
        if (seen.has(tag)) continue;
        seen.add(tag);
        for (const [mine, other, dir] of [[r.from_entity_id, r.to_entity_id, 'out'], [r.to_entity_id, r.from_entity_id, 'in']]) {
          if (!mineSet.has(mine) || !live.has(other) || hidden.has(other)) continue;
          const e = live.get(other);
          ((links[mine] ??= {})[`${dir}:${key}`] ??= []).push({ id: other, name: otherNames[other] || 'Untitled', object: objectOfEntity(e) });
        }
      }
    }
    return rows.map(r => ({
      id: r.id, name: names[r.id]?.name ?? '', created_at: r.created_at, archived: r.status === 'archived',
      values: Object.fromEntries(Object.entries(fields[r.id] ?? {}).map(([k, v]) => [k.slice('field.'.length), v])),
      links: links[r.id] ?? {},
    }));
  };

  /** The lookups and rollups of these records, folded into their values. */
  const withComputed = async (req, object, records, hidden) => {
    const ids = records.map(r => r.id);
    const computed = await computedFor(req, ids, Object.fromEntries(ids.map(id => [id, object.key])), hidden);
    return records.map(r => (computed[r.id] ? { ...r, values: { ...r.values, ...computed[r.id] } } : r));
  };

  /** The object, its query context, or null when the object isn't the workspace's. */
  const objectQuery = async (ws, key) => {
    const [objectRows, fieldRows, linkRows] = await Promise.all([objectsOf(ws), rowsOf(ws), linksOf(ws)]);
    const object = objectRows.find(o => o.key === key);
    return object ? { object, ctx: queryContext(object.key, fieldRows, linkRows) } : null;
  };

  // A page of records (GET-1247): ?limit&offset&sort&filter&q&archived=1, answered by records_page in
  // one round trip (plus one for lookups and rollups, for the page's records only). No limit is every
  // record, as before. { records, total } — `records` keeps the shape every caller reads.
  router.get('/records/:object', auth, member, guarded('GET /api/fields/records', async (req, res) => {
    const ws = req.workspaceId;
    const found = await objectQuery(ws, req.params.object);
    if (!found) return res.status(404).json({ error: 'not_found' });
    const { object, ctx } = found;
    const p = parseListQuery(req.query, ctx, { maxLimit: MAX_RECORDS });
    if (p.error) return res.status(400).json(p);
    const hidden = await hiddenOf(db(), ws, req);
    const page = (all) => (p.limit ? all.slice(p.offset, p.offset + p.limit) : all.slice(p.offset));

    const fast = await rpcOf('records_page', {
      p_workspace: ws, p_object: object.key,
      // A filter or sort on a lookup or rollup is applied here, after they are worked out: the SQL
      // then reads every record that passes the rest.
      p_limit: p.inJs ? MAX_RECORDS : p.limit ?? MAX_RECORDS, p_offset: p.inJs ? 0 : p.offset,
      p_sort: p.inJs ? [] : p.sorts.sql, p_filters: p.filters.sql, p_q: p.q || null,
      p_archived: p.archived, p_hidden: [...hidden],
    });
    let records, total;
    if (!fast.missing) {
      if (p.inJs) {
        const all = applySorts(applyFilters(await withComputed(req, object, fast.data?.records ?? [], hidden), p.filters.computed), p.sorts.js);
        total = all.length;
        records = page(all);
      } else {
        records = await withComputed(req, object, fast.data?.records ?? [], hidden);
        total = fast.data?.total ?? records.length;
      }
    } else {
      const all = applySorts(applySearch(applyFilters(await withComputed(req, object, await legacyRecords(req, object, p.archived, hidden), hidden), p.filters.js), p.q), p.sorts.js);
      total = all.length;
      records = page(all);
    }
    logView(req, `record:${object.key}`, null, { count: records.length });
    res.json({ records, total, ...(p.limit ? { limit: p.limit, offset: p.offset } : {}) });
  }));

  // Totals and charts (GET-1247): { group_by, metrics, filters, q, archived } → { groups: [{ group,
  // label, count, sum_x… }] }, answered by records_aggregate in one round trip. Dashboards read this
  // (ownable.aggregate) instead of counting a whole list in the browser.
  router.post('/aggregate/:object', auth, member, guarded('POST /api/fields/aggregate', async (req, res) => {
    const ws = req.workspaceId;
    const found = await objectQuery(ws, req.params.object);
    if (!found) return res.status(404).json({ error: 'not_found' });
    const { object, ctx } = found;
    const spec = parseAggregateSpec(req.body ?? {}, ctx);
    if (spec.error) return res.status(400).json(spec);
    const hidden = await hiddenOf(db(), ws, req);
    const fast = await rpcOf('records_aggregate', {
      p_workspace: ws, p_object: object.key, p_group: spec.group, p_metrics: spec.metrics,
      p_filters: spec.filters.sql, p_q: spec.q || null, p_archived: spec.archived, p_hidden: [...hidden],
    });
    const groups = !fast.missing ? fast.data ?? []
      : aggregateRows(applySearch(applyFilters(await legacyRecords(req, object, spec.archived, hidden), spec.filters.js), spec.q), spec);
    res.json({ object: object.key, group_by: spec.groupId, groups });
  }));

  router.post('/records/:object', auth, member, writer, guarded('POST /api/fields/records', async (req, res) => {
    const ws = req.workspaceId;
    const object = await liveObject(ws, req.params.object);
    if (!object) return res.status(404).json({ error: 'not_found' });
    const { name, error } = recordName(req.body?.name);
    if (error) return res.status(400).json({ error });
    // Values in the same call (GET-1234), checked as PUT /values checks them: the field exists on
    // this object, a person may edit it, and the value fits. All are checked before anything is
    // written, so a bad value makes no record.
    const input = req.body?.values;
    if (input != null && (typeof input !== 'object' || Array.isArray(input))) return res.status(400).json({ error: 'values_must_be_an_object' });
    const values = {};
    if (input && Object.keys(input).length) {
      const fields = (await rowsOf(ws)).filter(r => r.object === object.key && !r.archived_at);
      for (const [key, raw] of Object.entries(input)) {
        const field = fields.find(r => r.key === key);
        if (!field) return res.status(400).json({ error: 'field_not_found', key });
        if (COMPUTED_TYPES.includes(field.type) || (field.edit_policy ?? 'editable') !== 'editable') return res.status(400).json({ error: 'not_editable', key });
        const { value, error: valueError } = coerceValue(field, raw);
        if (valueError) return res.status(400).json({ error: valueError, key });
        if (value !== null) values[key] = value;
      }
    }
    const { data, error: dbError } = await db().from('entities').insert({ workspace_id: ws, type: 'record', object: object.key }).select('id, created_at').single();
    if (dbError?.code === '23514' || dbError?.code === '42703') throw Object.assign(new Error('records not set up'), { notSetUp: true });
    fail(dbError);
    await writeValue({ workspaceId: ws, entityId: data.id, property: 'name', value: name, userId: req.internalUserId });
    for (const [key, value] of Object.entries(values)) {
      await writeValue({ workspaceId: ws, entityId: data.id, property: propertyOf(key), value, userId: req.internalUserId });
    }
    res.status(201).json({ record: { id: data.id, name, created_at: data.created_at, archived: false, values, links: {} } });
    // After the values are written, so a workflow on "record created" reads them.
    recordEvent(ws, { kind: 'record_created', object: object.key, entityId: data.id, values });
  }));

  // A CSV's rows as records (GET-1186): { rows: [{ name, values: { fieldKey: raw } }] }, at most
  // IMPORT_MAX a call (the app sends a file in chunks). Each value is checked against its field; one
  // that doesn't fit is left empty and counted, the record is still made.
  router.post('/records/:object/import', auth, member, writer, guarded('POST /api/fields/records/import', async (req, res) => {
    const ws = req.workspaceId;
    const object = await liveObject(ws, req.params.object);
    if (!object) return res.status(404).json({ error: 'not_found' });
    const input = Array.isArray(req.body?.rows) ? req.body.rows : null;
    if (!input?.length) return res.status(400).json({ error: 'rows_required' });
    if (input.length > IMPORT_MAX) return res.status(400).json({ error: 'too_many_rows', max: IMPORT_MAX });
    const fields = new Map((await rowsOf(ws)).filter(r => r.object === object.key && !r.archived_at && !COMPUTED_TYPES.includes(r.type)).map(r => [r.key, r]));
    const rows = input.map(r => ({ name: recordName(r?.name).name, values: r?.values && typeof r.values === 'object' ? r.values : {} })).filter(r => r.name);
    if (!rows.length) return res.status(400).json({ error: 'name_required' });
    const { data, error: dbError } = await db().from('entities')
      .insert(rows.map(() => ({ workspace_id: ws, type: 'record', object: object.key }))).select('id');
    if (dbError?.code === '23514' || dbError?.code === '42703') throw Object.assign(new Error('records not set up'), { notSetUp: true });
    fail(dbError);
    const writes = [];
    let skipped = 0;
    rows.forEach((r, i) => {
      const entityId = data[i].id;
      writes.push({ entityId, property: 'name', value: r.name });
      for (const [key, raw] of Object.entries(r.values)) {
        const field = fields.get(key);
        if (!field) { skipped++; continue; }
        const { value, error } = coerceValue(field, raw);
        if (error) { skipped++; continue; }
        if (value !== null) writes.push({ entityId, property: propertyOf(key), value });
      }
    });
    for (let i = 0; i < writes.length; i += 10) {
      await Promise.all(writes.slice(i, i + 10).map(w => writeValue({ workspaceId: ws, ...w, userId: req.internalUserId })));
    }
    res.status(201).json({ created: data.length, skipped_values: skipped, ignored_rows: input.length - rows.length });
    for (const e of data) recordEvent(ws, { kind: 'record_created', object: object.key, entityId: e.id });
  }));

  router.patch('/record/:id', auth, member, writer, guarded('PATCH /api/fields/record', async (req, res) => {
    const entity = await entityOf(req.workspaceId, req.params.id);
    if (!entity || entity.type !== 'record') return res.status(404).json({ error: 'not_found' });
    const { name, error } = recordName(req.body?.name);
    if (error) return res.status(400).json({ error });
    const before = await valueNow(req.workspaceId, entity.id, 'name');
    await writeValue({ workspaceId: req.workspaceId, entityId: entity.id, property: 'name', value: name, userId: req.internalUserId });
    res.json({ id: entity.id, name });
    if (before !== name) recordEvent(req.workspaceId, { kind: 'record_field_changed', object: entity.object, entityId: entity.id, field: 'name', from: before, to: name, eventId: randomUUID() });
  }));

  router.delete('/record/:id', auth, member, writer, guarded('DELETE /api/fields/record', async (req, res) => {
    const entity = await entityOf(req.workspaceId, req.params.id);
    if (!entity || entity.type !== 'record') return res.status(404).json({ error: 'not_found' });
    const status = req.query.restore === '1' ? 'active' : 'archived';
    const { error } = await db().from('entities').update({ status, updated_at: new Date().toISOString() })
      .eq('id', entity.id).eq('workspace_id', req.workspaceId);
    if (error) throw error;
    res.json({ ok: true, status });
  }));

  const linkArgs = async (req) => {
    const ws = req.workspaceId;
    const { link: key, from: fromId, to: toId } = req.body ?? {};
    const link = linkList(await linksOf(ws)).find(l => l.key === key);
    const [from, to] = await Promise.all([entityOf(ws, fromId), entityOf(ws, toId)]);
    const error = checkLink(link, from, to);
    if (error) return { error };
    if (!await sees(db(), ws, req, from.id, from.type) || !await sees(db(), ws, req, to.id, to.type)) return { error: 'not_found' };
    return { link, from, to };
  };

  router.post('/record-links', auth, member, writer, guarded('POST /api/fields/record-links', async (req, res) => {
    const { link, from, to, error } = await linkArgs(req);
    if (error) return res.status(error === 'wrong_object' || error === 'same_record' ? 400 : 404).json({ error });
    const ws = req.workspaceId;
    const now = new Date().toISOString();
    // A "one" link: each record points at one other, so the old one is closed first.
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
    res.status(201).json({ ok: true });
  }));

  router.post('/record-links/remove', auth, member, writer, guarded('POST /api/fields/record-links/remove', async (req, res) => {
    const { link, from, to, error } = await linkArgs(req);
    if (error) return res.status(error === 'wrong_object' || error === 'same_record' ? 400 : 404).json({ error });
    const { error: dbError } = await db().from('relationships').update({ valid_to: new Date().toISOString() })
      .eq('workspace_id', req.workspaceId).eq('from_entity_id', from.id).eq('to_entity_id', to.id)
      .eq('type', linkType(link.key)).is('valid_to', null);
    if (dbError) throw dbError;
    res.json({ ok: true });
  }));

  // What a person can link to: up to 20 by name. Built-ins read from their views; a custom
  // object's records from their name claims.
  router.get('/targets/:object', auth, member, guarded('GET /api/fields/targets', async (req, res) => {
    const ws = req.workspaceId;
    const object = req.params.object;
    const q = typeof req.query.q === 'string' ? req.query.q.replace(/[%,()]/g, ' ').trim().slice(0, 80) : '';
    const hidden = await hiddenOf(db(), ws, req);
    // The ids left out are dropped after the read, so read past them. A member of a closed workspace
    // with a small book reads only their book (GET-1757).
    const book = object === 'company' || object === 'person' ? await bookOf(db(), ws, req) : null;
    const listable = book && !(book instanceof ExceptSet) && book.size <= 300;
    const reach = Math.min(1000, 40 + hidden.size);
    const narrow = (query) => (listable ? query.in('id', [...book]) : query);
    let out = [];
    if (object === 'company') {
      let query = narrow(db().from('companies').select('id, name').eq('workspace_id', ws).not('name', 'is', null).limit(reach));
      if (q) query = query.ilike('name', `%${q}%`);
      const { data, error } = await query;
      if (error) throw error;
      out = (data ?? []).map(r => ({ id: r.id, name: r.name }));
    } else if (object === 'person') {
      let query = narrow(db().from('contacts').select('id, first_name, last_name, email').eq('workspace_id', ws).limit(reach));
      if (q) query = query.or(`first_name.ilike.%${q}%,last_name.ilike.%${q}%,email.ilike.%${q}%`);
      const { data, error } = await query;
      if (error) throw error;
      out = (data ?? []).map(r => ({ id: r.id, name: displayName('person', r) || r.email || 'Untitled' }));
    } else {
      let query = db().from('entities').select('id, type, object').eq('workspace_id', ws).eq('status', 'active').limit(MAX_RECORDS);
      query = object === 'deal' ? query.eq('type', 'deal') : query.eq('type', 'record').eq('object', object);
      const { data, error } = await query;
      if (error?.code === '42703') return res.json({ targets: [] });
      if (error) throw error;
      const names = await namesOf(ws, data ?? []);
      const needle = q.toLowerCase();
      out = (data ?? []).map(e => ({ id: e.id, name: names[e.id] })).filter(r => r.name && (!needle || r.name.toLowerCase().includes(needle)));
    }
    res.json({ targets: out.filter(r => !hidden.has(r.id)).slice(0, 20) });
  }));

  // A record's history: every value its name and fields were given, by a person or from a call.
  // A teammate's private observation stays theirs.
  router.get('/history/:id', auth, member, guarded('GET /api/fields/history', async (req, res) => {
    const ws = req.workspaceId;
    const entity = await entityOf(ws, req.params.id);
    if (!entity || !await sees(db(), ws, req, entity.id, entity.type)) return res.status(404).json({ error: 'not_found' });
    logView(req, viewKindOf(entity), entity.id);
    const { data, error } = await db().from('observations')
      .select('id, property, value, source, method, observed_at, raw, source_ref, owner_user_id')
      .eq('workspace_id', ws).eq('entity_id', entity.id).or('property.eq.name,property.like.field.%')
      .order('observed_at', { ascending: false }).limit(200);
    if (error) throw error;
    const rows = (data ?? []).filter(o => !o.owner_user_id || o.owner_user_id === req.internalUserId);
    const people = [...new Set(rows.map(o => o.raw?.by).filter(v => typeof v === 'string'))];
    const names = {};
    if (people.length) {
      const { data: users } = await db().from('users').select('id, name, email').in('id', people);
      for (const u of users ?? []) names[u.id] = u.name || u.email;
    }
    res.json({
      object: objectOfEntity(entity),
      history: rows.map(o => ({
        id: o.id, at: o.observed_at,
        key: o.property === 'name' ? 'name' : o.property.slice('field.'.length),
        value: unwrap(o.value),
        by: o.source === 'user' ? { kind: 'person', name: names[o.raw?.by] ?? null }
          // A workflow's step or its webhook (GET-1215): "Set by workflow X".
          : (o.source === 'workflow' || o.source === 'webhook') && o.raw?.routine_id
            ? { kind: 'workflow', id: o.raw.routine_id, name: o.raw?.routine_name ?? null, via: o.source }
          : o.raw?.feature === 'ai-fields' ? { kind: 'ai', call: o.raw?.title ?? null, source_ref: o.source_ref ?? o.raw?.source_ref ?? null, quote: o.raw?.quote ?? null }
          : { kind: 'source', name: o.source },
      })),
    });
  }));

  // ---- Scaffold: a whole model in one call (an agent's "set up a CRM for launches") ----
  // Objects first (one that exists by name is reused), then fields (one whose label the object
  // already has is skipped), then links (one that exists between the same objects with the same
  // name is skipped). Every step answers for itself: what was made, what was skipped, what failed.
  // Build a model in one go: new objects with their fields, fields on existing objects, links. `dry`
  // writes nothing and answers what it would do, so a preview (GET-1175) is exactly what applying does.
  const scaffold = async (req, body, { dry = false } = {}) => {
    const ws = req.workspaceId;
    const insertDef = (table, row) => (dry ? Promise.resolve({ error: null }) : db().from(table).insert(row));
    const want = { objects: Array.isArray(body.objects) ? body.objects.slice(0, 20) : [], fields: Array.isArray(body.fields) ? body.fields.slice(0, 200) : [], links: Array.isArray(body.links) ? body.links.slice(0, 50) : [] };
    const made = { objects: [], fields: [], links: [] };
    const changes = [];   // the version this scaffold becomes (GET-1173)
    const skipped = [];
    const errors = [];
    const objectRows = await objectsOf(ws);
    const known = () => [...BUILTIN_OBJECTS, ...objectRows.filter(o => !o.archived_at)];
    const pending = [];   // [objectKey, fieldInput]

    for (const o of want.objects) {
      const existing = resolveObjectRef(o?.key, known()) ?? resolveObjectRef(o?.label, known()) ?? resolveObjectRef(o?.plural, known());
      let key = existing;
      if (existing) skipped.push({ kind: 'object', name: o?.label ?? o?.key, reason: 'exists' });
      else if (!newObjects) {
        // Its fields go nowhere either: there is no object to put them on.
        errors.push({ kind: 'object', name: o?.label ?? o?.key ?? null, error: 'new_objects_off' });
        continue;
      } else {
        const { object, error } = normalizeObject(o ?? {}, new Set(objectRows.map(r => r.key)));
        if (error) { errors.push({ kind: 'object', name: o?.label ?? null, error }); continue; }
        const { error: dbError } = await insertDef('object_definitions', { workspace_id: ws, ...object, created_by: req.internalUserId });
        if (dbError) { if (notSetUp(dbError)) fail(dbError); errors.push({ kind: 'object', name: object.label, error: dbError.code === '23505' ? 'key_taken' : 'db_error' }); continue; }
        objectRows.push({ ...object, archived_at: null });
        changes.push(changeOf('object', null, { ...object, archived_at: null }));
        made.objects.push(object);
        key = object.key;
      }
      for (const f of Array.isArray(o?.fields) ? o.fields.slice(0, 50) : []) pending.push([key, f]);
    }
    for (const f of want.fields) {
      const key = resolveObjectRef(f?.object, known());
      if (!key) { errors.push({ kind: 'field', name: f?.label ?? null, error: 'bad_object' }); continue; }
      pending.push([key, f]);
    }

    const linkRows = await linksOf(ws);
    // A field of type relation is a link, like Twenty's Relation field.
    const relationLinks = pending.filter(([, f]) => f?.type === 'relation')
      .map(([object, f]) => ({ from: object, to: f.to ?? f.config?.to, label: f.label, inverse_label: f.inverse_label, cardinality: f.cardinality }));
    for (const l of [...want.links, ...relationLinks]) {
      const from = resolveObjectRef(l?.from_object ?? l?.from, known());
      const to = resolveObjectRef(l?.to_object ?? l?.to, known());
      if (!from || !to) { errors.push({ kind: 'link', name: l?.label ?? null, error: 'bad_object' }); continue; }
      const label = typeof l?.label === 'string' ? l.label.trim().toLowerCase() : '';
      if (linkList(linkRows).some(x => x.from_object === from && x.to_object === to && x.label.toLowerCase() === label)) {
        skipped.push({ kind: 'link', name: l.label, reason: 'exists' });
        continue;
      }
      const { link, error } = normalizeLink({ ...l, from_object: from, to_object: to }, new Set(known().map(o => o.key)), new Set(linkRows.map(x => x.key)));
      if (error) { errors.push({ kind: 'link', name: l?.label ?? null, error }); continue; }
      const { error: dbError } = await insertDef('link_definitions', { workspace_id: ws, ...link, created_by: req.internalUserId });
      if (dbError) { if (notSetUp(dbError)) fail(dbError); errors.push({ kind: 'link', name: link.label, error: dbError.code === '23505' ? 'key_taken' : 'db_error' }); continue; }
      linkRows.push({ ...link, archived_at: null });
      changes.push(changeOf('link', null, { ...link, archived_at: null }));
      made.links.push(link);
    }

    const fieldRows = await rowsOf(ws);
    const live = new Set(known().map(o => o.key));
    // Plain fields first, then lookups and rollups, which may read the plain ones just made.
    const order = (f) => (['lookup', 'rollup'].includes(f?.type) ? 1 : 0);
    for (const [object, f] of pending.filter(([, f]) => f?.type !== 'relation').sort((x, y) => order(x[1]) - order(y[1]))) {
      const onObject = fieldRows.filter(r => r.object === object);
      const label = typeof f?.label === 'string' ? f.label.trim().toLowerCase() : '';
      const std = objectList(objectRows, []).find(o => o.key === object)?.fields ?? [];
      if (label && (onObject.some(r => r.label?.toLowerCase() === label) || std.some(x => x.label?.toLowerCase() === label))) {
        skipped.push({ kind: 'field', object, name: f.label, reason: 'exists' });
        continue;
      }
      const ctx = { links: linkList(linkRows), fieldsOf: (o) => objectList(objectRows, fieldRows).find(x => x.key === o)?.fields };
      const { field, error } = normalizeField({ ...(f ?? {}), object }, new Set(onObject.map(r => r.key)), live, ctx);
      if (error) { errors.push({ kind: 'field', object, name: f?.label ?? null, error }); continue; }
      const row = { workspace_id: ws, ...field, position: onObject.length, created_by: req.internalUserId };
      const { error: dbError } = await insertDef('field_definitions', row);
      if (dbError) { if (notSetUp(dbError)) fail(dbError); errors.push({ kind: 'field', object, name: field.label, error: dbError.code === '23505' ? 'key_taken' : 'db_error' }); continue; }
      fieldRows.push(row);
      changes.push(changeOf('field', null, { ...row, archived_at: null }));
      made.fields.push({ object, key: field.key, label: field.label, type: field.type });
    }

    return { made, skipped, errors, changes };
  };

  // Describe a change in words (GET-1175): the AI drafts a scaffold against the model as it is, and
  // the answer is a dry run of it. Nothing is written; applying is POST /scaffold with `plan` and
  // the request as `note`, so it lands as one version in History.
  router.post('/propose', auth, member, admin, guarded('POST /api/fields/propose', async (req, res) => {
    const ws = req.workspaceId;
    const prompt = typeof req.body?.prompt === 'string' ? req.body.prompt.trim() : '';
    if (!prompt) return res.status(400).json({ error: 'prompt_required' });
    const gate = await creditGate(db(), ws);
    if (!gate.ok) return res.status(gate.status).json(gate.body);
    const [rows, objectRows, linkRows] = await Promise.all([rowsOf(ws), objectsOf(ws), linksOf(ws)]);
    const { system, user } = proposeMessages(prompt, objectList(objectRows, rows), linkList(linkRows), { newObjects });
    const text = await (designer ?? defaultDesigner(ws, req.internalUserId))({ system, user });
    const parsed = parsePlan(text);
    if (parsed.question) return res.json({ question: parsed.question });
    if (parsed.error) return res.status(422).json({ error: parsed.error });
    const { made, skipped, errors } = await scaffold(req, parsed.plan, { dry: true });
    res.json({ plan: parsed.plan, summary: parsed.summary, made, skipped, errors });
  }));

  router.post('/scaffold', auth, member, admin, guarded('POST /api/fields/scaffold', async (req, res) => {
    const { made, skipped, errors, changes } = await scaffold(req, req.body ?? {});
    const version = await recordVersion(req, changes);
    res.status(made.objects.length || made.fields.length || made.links.length ? 201 : 200).json({ made, skipped, errors, version_id: version?.id ?? null });
  }));

  // ---- A field's prompt over past calls (GET-1165): test it, then fill every record ----
  const askFor = (ws, userId = null) => ask ?? defaultAsk(ws, userId);
  // A test and a fill are work a person asked for: they spend the workspace's credits, and stop at
  // the same line every other AI feature stops at (requireUsage).
  const CREDIT_CHECK_EVERY = 25;
  const fillableField = async (ws, object, key) => {
    const f = (await rowsOf(ws)).find(r => r.object === object && r.key === key && !r.archived_at);
    if (!f || COMPUTED_TYPES.includes(f.type)) return null;
    return { key: f.key, label: f.label, type: f.type, options: Array.isArray(f.options) ? f.options : [], description: f.description ?? '' };
  };
  const jobKey = (ws, object, key) => `${ws}:${object}:${key}`;
  const jobView = (j) => j && ({ status: j.status, total: j.total, done: j.done, filled: j.filled, skipped: j.skipped, failed: j.failed, started_at: j.started_at, finished_at: j.finished_at ?? null });

  // { object, key, description? } → three records with recent calls, each with what the prompt
  // would write, the words and the call. Nothing is saved. `description` tries a prompt before saving it.
  router.post('/fill/test', auth, member, admin, guarded('POST /api/fields/fill/test', async (req, res) => {
    const ws = req.workspaceId;
    const { object, key, description } = req.body ?? {};
    const field = await fillableField(ws, object, key);
    if (!field) return res.status(404).json({ error: 'field_not_found' });
    if (typeof description === 'string') field.description = description.slice(0, 2000);
    const gate = await creditGate(db(), ws);
    if (!gate.ok) return res.status(gate.status).json(gate.body);
    const sample = await recordsWithCalls(db(), ws, object, 3);
    const names = await namesOf(ws, sample);
    const results = await Promise.all(sample.map(async (e) => {
      try {
        const [r, now] = await Promise.all([
          fillOne({ db: db(), ws, field, entity: e, name: names[e.id], ask: askFor(ws, req.internalUserId) }),
          currentValue(db(), ws, e.id, field.key),
        ]);
        return { record: { id: e.id, name: names[e.id] || null, object: e.object }, current: now.value, by_person: now.byPerson, ...r };
      } catch (err) {
        console.warn('[fields fill test]', err.message);
        return { record: { id: e.id, name: names[e.id] || null, object: e.object }, value: null, reason: 'This one could not be read.', error: true };
      }
    }));
    res.json({ results });
  }));

  // { object, key } → start filling every record of the object that has calls and no value yet.
  router.post('/fill/run', auth, member, admin, guarded('POST /api/fields/fill/run', async (req, res) => {
    const ws = req.workspaceId;
    const { object, key } = req.body ?? {};
    const field = await fillableField(ws, object, key);
    if (!field) return res.status(404).json({ error: 'field_not_found' });
    const id = jobKey(ws, object, key);
    if (jobs.get(id)?.status === 'running') return res.status(202).json({ job: jobView(jobs.get(id)) });
    const gate = await creditGate(db(), ws);
    if (!gate.ok) return res.status(gate.status).json(gate.body);
    const userId = req.internalUserId ?? null;
    const job = { status: 'running', total: 0, done: 0, filled: 0, skipped: 0, failed: 0, started_at: new Date().toISOString() };
    jobs.set(id, job);
    res.status(202).json({ job: jobView(job) });
    const run = async () => {
      const records = await recordsWithCalls(db(), ws, object, MAX_FILL, 3000);
      const empty = [];
      for (const e of records) {
        const now = await currentValue(db(), ws, e.id, field.key).catch(() => ({ value: null }));
        if (now.value === null || now.value === undefined || (Array.isArray(now.value) && !now.value.length)) empty.push(e);
      }
      job.total = empty.length;
      job.skipped = records.length - empty.length;
      const names = await namesOf(ws, empty);
      let next = 0;
      const lane = async () => {
        while (next < empty.length && !job.stopped) {
          // Credits are checked again as the fill goes, so a long fill stops where the workspace's credits do.
          if (next > 0 && next % CREDIT_CHECK_EVERY === 0) {
            const again = await creditGate(db(), ws).catch(() => ({ ok: true }));
            if (!again.ok) { job.stopped = 'out_of_credits'; break; }
          }
          const e = empty[next++];
          try {
            const r = await fillOne({ db: db(), ws, field, entity: e, name: names[e.id], ask: askFor(ws, userId), write: true });
            if (r.written) job.filled++;
          } catch (err) {
            job.failed++;
            console.warn('[fields fill run]', ws, e.id, err.message);
          }
          job.done++;
        }
      };
      await Promise.all([lane(), lane(), lane()]);
    };
    run().then(() => { job.status = job.stopped ?? 'done'; }, (err) => { job.status = 'failed'; console.error('[fields fill run]', err.message); })
      .finally(() => { job.finished_at = new Date().toISOString(); });
  }));

  router.get('/fill/status', auth, member, guarded('GET /api/fields/fill/status', async (req, res) => {
    res.json({ job: jobView(jobs.get(jobKey(req.workspaceId, req.query.object, req.query.key))) ?? null });
  }));

  // ---- Saved views (GET-1167): a records page under a name, the workspace's or one person's ----
  const VIEW_COLUMNS = 'id, object, name, icon, visibility, owner_user_id, config, position, created_at, updated_at, archived_at';
  const VIEW_KEYS = ['layout', 'groupBy', 'hiddenGroups', 'hideEmpty', 'filters', 'sorts', 'hidden'];
  const cleanConfig = (c) => {
    if (!c || typeof c !== 'object' || Array.isArray(c)) return {};
    const out = Object.fromEntries(VIEW_KEYS.filter(k => k in c).map(k => [k, c[k]]));
    return JSON.stringify(out).length > 20_000 ? null : out;
  };
  const viewName = (v) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, 80) : '');
  const viewOut = (v, me) => ({ ...v, mine: !!me && v.owner_user_id === me });
  const mayChangeView = async (req, v) => (v.visibility === 'private' ? v.owner_user_id === req.internalUserId : await isWriter(req));

  router.get('/views/:object', auth, member, guarded('GET /api/fields/views', async (req, res) => {
    const me = req.internalUserId;
    const { data, error } = await db().from('saved_views').select(VIEW_COLUMNS)
      .eq('workspace_id', req.workspaceId).eq('object', req.params.object).is('archived_at', null)
      .order('position', { ascending: true }).order('created_at', { ascending: true });
    if (notSetUp(error)) return res.json({ views: [] });
    if (error) throw error;
    res.json({ views: (data ?? []).filter(v => v.visibility === 'workspace' || (me && v.owner_user_id === me)).map(v => viewOut(v, me)) });
  }));

  router.post('/views/:object', auth, member, guarded('POST /api/fields/views', async (req, res) => {
    const name = viewName(req.body?.name);
    if (!name) return res.status(400).json({ error: 'label_required' });
    const visibility = req.body?.visibility === 'private' ? 'private' : 'workspace';
    if (visibility === 'private' && !req.internalUserId) return res.status(400).json({ error: 'no_person' });
    if (visibility === 'workspace' && !await isWriter(req)) return res.status(403).json({ error: 'read_only' });
    const config = cleanConfig(req.body?.config);
    if (!config) return res.status(400).json({ error: 'too_large' });
    const { data, error } = await db().from('saved_views').insert({
      workspace_id: req.workspaceId, object: req.params.object, name, visibility, config,
      icon: typeof req.body?.icon === 'string' ? req.body.icon.slice(0, 30) : null,
      owner_user_id: req.internalUserId ?? null, updated_by: req.internalUserId ?? null,
    }).select(VIEW_COLUMNS).single();
    fail(error);
    res.status(201).json({ view: viewOut(data, req.internalUserId) });
  }));

  const viewById = async (req) => {
    const { data, error } = await db().from('saved_views').select(VIEW_COLUMNS).eq('workspace_id', req.workspaceId).eq('id', req.params.id).maybeSingle();
    if (notSetUp(error)) return null;
    if (error) throw error;
    if (!data || (data.visibility === 'private' && data.owner_user_id !== req.internalUserId)) return null;
    return data;
  };

  router.patch('/view/:id', auth, member, guarded('PATCH /api/fields/view', async (req, res) => {
    const v = await viewById(req);
    if (!v) return res.status(404).json({ error: 'not_found' });
    if (!await mayChangeView(req, v)) return res.status(403).json({ error: 'read_only' });
    const patch = { updated_at: new Date().toISOString(), updated_by: req.internalUserId ?? null };
    if ('name' in (req.body ?? {})) {
      const name = viewName(req.body.name);
      if (!name) return res.status(400).json({ error: 'label_required' });
      patch.name = name;
    }
    if ('config' in (req.body ?? {})) {
      const config = cleanConfig(req.body.config);
      if (!config) return res.status(400).json({ error: 'too_large' });
      patch.config = config;
    }
    // Sharing a private view makes it everyone's; only its owner can make a shared one private again.
    if (req.body?.visibility === 'workspace' || req.body?.visibility === 'private') {
      if (v.owner_user_id !== req.internalUserId && req.body.visibility === 'private') return res.status(403).json({ error: 'not_owner' });
      if (req.body.visibility === 'workspace' && !await isWriter(req)) return res.status(403).json({ error: 'read_only' });
      patch.visibility = req.body.visibility;
    }
    const { data, error } = await db().from('saved_views').update(patch).eq('workspace_id', req.workspaceId).eq('id', v.id).select(VIEW_COLUMNS).single();
    fail(error);
    res.json({ view: viewOut(data, req.internalUserId) });
  }));

  router.delete('/view/:id', auth, member, guarded('DELETE /api/fields/view', async (req, res) => {
    const v = await viewById(req);
    if (!v) return res.status(404).json({ error: 'not_found' });
    if (!await mayChangeView(req, v)) return res.status(403).json({ error: 'read_only' });
    const restore = req.query.restore === '1';
    const { error } = await db().from('saved_views').update({ archived_at: restore ? null : new Date().toISOString(), updated_by: req.internalUserId ?? null })
      .eq('workspace_id', req.workspaceId).eq('id', v.id);
    fail(error);
    res.json({ ok: true });
  }));

  // ---- A record's notes and calls (GET-1168): what its page shows beside its fields ----
  // A note is a person's claim `record_note.<id>` on the record, asserted like a value they set.
  const seenEntity = async (req) => {
    const e = await entityOf(req.workspaceId, req.params.id);
    return e && await sees(db(), req.workspaceId, req, e.id, e.type) ? e : null;
  };
  router.get('/notes/:id', auth, member, guarded('GET /api/fields/notes', async (req, res) => {
    const e = await seenEntity(req);
    if (!e) return res.status(404).json({ error: 'not_found' });
    logView(req, viewKindOf(e), e.id);
    const { data, error } = await db().from('claims').select('property, value, valid_from')
      .eq('workspace_id', req.workspaceId).eq('entity_id', e.id).like('property', 'record_note.%').is('invalid_at', null)
      .order('valid_from', { ascending: false }).limit(200);
    fail(error);
    const rows = (data ?? []).map(c => ({ id: c.property.slice('record_note.'.length), ...unwrap(c.value) })).filter(n => n.text);
    const by = [...new Set(rows.map(n => n.by).filter(v => typeof v === 'string'))];
    const names = {};
    if (by.length) {
      const { data: users } = await db().from('users').select('id, name, email').in('id', by);
      for (const u of users ?? []) names[u.id] = u.name || u.email;
    }
    res.json({ notes: rows.map(n => ({ id: n.id, text: n.text, at: n.at, by: n.by ?? null, by_name: names[n.by] ?? null, mine: !!req.internalUserId && n.by === req.internalUserId })) });
  }));
  router.post('/notes/:id', auth, member, writer, guarded('POST /api/fields/notes', async (req, res) => {
    const e = await seenEntity(req);
    if (!e) return res.status(404).json({ error: 'not_found' });
    const text = typeof req.body?.text === 'string' ? req.body.text.trim().slice(0, 10_000) : '';
    if (!text) return res.status(400).json({ error: 'text_required' });
    const note = { id: randomUUID(), text, at: new Date().toISOString(), by: req.internalUserId ?? null };
    await assertClaims(db(), req.workspaceId, e.id, { values: { [`record_note.${note.id}`]: { text: note.text, at: note.at, by: note.by } }, source: 'manual' });
    res.status(201).json({ note: { ...note, by_name: null, mine: true } });
  }));
  router.delete('/notes/:id/:note', auth, member, writer, guarded('DELETE /api/fields/notes', async (req, res) => {
    const e = await seenEntity(req);
    if (!e) return res.status(404).json({ error: 'not_found' });
    const { error } = await db().from('claims').update({ invalid_at: new Date().toISOString() })
      .eq('workspace_id', req.workspaceId).eq('entity_id', e.id).eq('property', `record_note.${req.params.note}`).is('invalid_at', null);
    fail(error);
    res.json({ ok: true });
  }));
  router.get('/calls/:id', auth, member, guarded('GET /api/fields/calls', async (req, res) => {
    const e = await seenEntity(req);
    if (!e) return res.status(404).json({ error: 'not_found' });
    logView(req, viewKindOf(e), e.id);
    // A company's people are everyone who works there: only the ones this caller may open (GET-1757).
    const hidden = await hiddenOf(db(), req.workspaceId, req);
    const people = (await peopleFor(db(), req.workspaceId, e)).filter(id => !hidden.has(id));
    const calls = await callsOf(db(), req.workspaceId, people, 25);
    // Titles and days only: the words stay with the people who were on the call (the Meetings page).
    res.json({ calls: calls.map(c => ({ ref: c.ref, title: c.title, date: c.date })) });
  }));

  // ---- History (GET-1173): the model's versions, newest first, and Undo ----
  router.get('/versions', auth, member, guarded('GET /api/fields/versions', async (req, res) => {
    const limit = Math.min(Math.max(Number(req.query.limit) || 50, 1), 200);
    const { data, error } = await db().from(VERSIONS_TABLE).select('*').eq('workspace_id', req.workspaceId)
      .order('created_at', { ascending: false }).limit(limit);
    if (notSetUp(error)) return res.json({ versions: [], set_up: false });
    if (error) throw error;
    const rows = data ?? [];
    // An undo is always newer than what it undid, so a page that holds a version holds its undo.
    const undoneBy = new Map(rows.filter(v => v.reverts).map(v => [v.reverts, v.id]));
    res.json({
      versions: rows.map(v => ({ ...v, undone_by: undoneBy.get(v.id) ?? null, undoable: !undoneBy.has(v.id) })),
      set_up: true,
    });
  }));

  router.post('/versions/:id/undo', auth, member, admin, guarded('POST /api/fields/versions/undo', async (req, res) => {
    const ws = req.workspaceId;
    const { data: found, error } = await db().from(VERSIONS_TABLE).select('*').eq('workspace_id', ws).eq('id', req.params.id);
    if (notSetUp(error)) return res.status(503).json({ error: 'not_set_up' });
    if (error) throw error;
    const version = (found ?? [])[0];
    if (!version) return res.status(404).json({ error: 'not_found' });
    const { data: undos, error: undoError } = await db().from(VERSIONS_TABLE).select('id').eq('workspace_id', ws).eq('reverts', version.id);
    if (undoError) throw undoError;
    if (undos?.length) return res.status(409).json({ error: 'already_undone', undone_by: undos[0].id });

    const [fieldRows, objectRows, linkRows] = await Promise.all([rowsOf(ws), objectsOf(ws), linksOf(ws)]);
    const current = { field: fieldRows, object: objectRows, link: linkRows };
    const { steps, conflicts } = undoPlan(version, current);
    if (conflicts.length) return res.status(409).json({ error: 'changed_since', conflicts });

    const TABLES = { object: 'object_definitions', field: 'field_definitions', link: 'link_definitions' };
    const changes = [];
    for (const s of steps) {
      const row = current[s.kind].find(r => r.key === s.key && (s.kind !== 'field' || r.object === s.object));
      let q = db().from(TABLES[s.kind]).update({ ...s.set, updated_at: new Date().toISOString(), updated_by: req.internalUserId })
        .eq('workspace_id', ws).eq('key', s.key);
      if (s.kind === 'field') q = q.eq('object', s.object);
      const { error: writeError } = await q;
      fail(writeError);
      changes.push(changeOf(s.kind, row, { ...row, ...s.set }));
    }
    const undo = await recordVersion(req, changes, { reverts: version.id, summary: `Undid: ${version.summary}` });
    res.json({ ok: true, version_id: undo?.id ?? null, undid: version.id });
  }));

  router.get('/', auth, member, guarded('GET /api/fields', async (req, res) => {
    const ws = req.workspaceId;
    const [rows, objectRows, linkRows, admin_] = await Promise.all([rowsOf(ws), objectsOf(ws), linksOf(ws), isAdmin(req)]);
    const counts = req.query.counts === '1' ? await countsOf(ws, objectRows.map(o => o.key)) : {};
    const archived = req.query.archived === '1';
    const list = objectList(objectRows, rows, { archived }).map(o => ({ ...o, records: counts[o.key] ?? null }));
    res.json({
      objects: Object.fromEntries(list.map(o => [o.key, o.fields])),
      object_list: list,
      links: linkList(linkRows, { archived }),
      is_admin: !!admin_,
      can_add_objects: !!newObjects,
    });
  }));

  router.post('/objects', auth, member, admin, guarded('POST /api/fields/objects', async (req, res) => {
    if (!newObjects) return res.status(403).json({ error: 'new_objects_off', message: 'New objects are off. Add fields to an object that exists.' });
    const rows = await objectsOf(req.workspaceId);
    const { object, error } = normalizeObject(req.body ?? {}, new Set(rows.map(r => r.key)));
    if (error) return res.status(400).json({ error });
    const { error: dbError } = await db().from('object_definitions').insert({ workspace_id: req.workspaceId, ...object, created_by: req.internalUserId });
    if (dbError?.code === '23505') return res.status(409).json({ error: 'key_taken' });
    fail(dbError);
    await recordVersion(req, [changeOf('object', null, { ...object, archived_at: null })]);
    res.status(201).json({ object });
  }));

  const ownObject = async (req) => (await objectsOf(req.workspaceId)).find(o => o.key === req.params.key) ?? null;

  router.patch('/objects/:key', auth, member, admin, guarded('PATCH /api/fields/objects', async (req, res) => {
    const current = await ownObject(req);
    if (!current) return res.status(404).json({ error: 'not_found' });
    const { patch, error } = objectPatch(req.body ?? {});
    if (error) return res.status(400).json({ error });
    const { error: dbError } = await db().from('object_definitions')
      .update({ ...patch, updated_at: new Date().toISOString(), updated_by: req.internalUserId })
      .eq('workspace_id', req.workspaceId).eq('key', current.key);
    fail(dbError);
    await recordVersion(req, [changeOf('object', current, { ...current, ...patch })]);
    res.json({ object: { ...current, ...patch } });
  }));

  router.delete('/objects/:key', auth, member, admin, guarded('DELETE /api/fields/objects', async (req, res) => {
    const current = await ownObject(req);
    if (!current) return res.status(404).json({ error: 'not_found' });
    const archived_at = req.query.restore === '1' ? null : new Date().toISOString();
    const { error } = await db().from('object_definitions')
      .update({ archived_at, updated_at: new Date().toISOString(), updated_by: req.internalUserId })
      .eq('workspace_id', req.workspaceId).eq('key', current.key);
    fail(error);
    await recordVersion(req, [changeOf('object', current, { ...current, archived_at })]);
    res.json({ ok: true, archived_at });
  }));

  router.post('/links', auth, member, admin, guarded('POST /api/fields/links', async (req, res) => {
    const [objectRows, linkRows] = await Promise.all([objectsOf(req.workspaceId), linksOf(req.workspaceId)]);
    const known = new Set([...OBJECTS, ...objectRows.filter(o => !o.archived_at).map(o => o.key)]);
    const { link, error } = normalizeLink(req.body ?? {}, known, new Set(linkRows.map(l => l.key)));
    if (error) return res.status(400).json({ error });
    const { error: dbError } = await db().from('link_definitions').insert({ workspace_id: req.workspaceId, ...link, created_by: req.internalUserId });
    if (dbError?.code === '23505') return res.status(409).json({ error: 'key_taken' });
    fail(dbError);
    await recordVersion(req, [changeOf('link', null, { ...link, archived_at: null })]);
    res.status(201).json({ link });
  }));

  router.delete('/links/:key', auth, member, admin, guarded('DELETE /api/fields/links', async (req, res) => {
    const current = (await linksOf(req.workspaceId)).find(l => l.key === req.params.key);
    if (!current) return res.status(404).json({ error: 'not_found' });
    const archived_at = req.query.restore === '1' ? null : new Date().toISOString();
    const { error } = await db().from('link_definitions')
      .update({ archived_at, updated_at: new Date().toISOString(), updated_by: req.internalUserId })
      .eq('workspace_id', req.workspaceId).eq('key', current.key);
    fail(error);
    await recordVersion(req, [changeOf('link', current, { ...current, archived_at })]);
    res.json({ ok: true, archived_at });
  }));

  router.post('/', auth, member, admin, guarded('POST /api/fields', async (req, res) => {
    const [rows, objectRows] = await Promise.all([rowsOf(req.workspaceId), objectsOf(req.workspaceId)]);
    const taken = new Set(rows.filter(r => r.object === req.body?.object).map(r => r.key));
    const objects = new Set([...OBJECTS, ...objectRows.filter(o => !o.archived_at).map(o => o.key)]);
    const ctx = { links: linkList(await linksOf(req.workspaceId)), fieldsOf: (o) => objectList(objectRows, rows).find(x => x.key === o)?.fields };
    const { field, error } = normalizeField(req.body ?? {}, taken, objects, ctx);
    if (error) return res.status(400).json({ error });
    const position = rows.filter(r => r.object === field.object).length;
    const row = { workspace_id: req.workspaceId, ...field, position, created_by: req.internalUserId };
    const { error: dbError } = await db().from('field_definitions').insert(row);
    if (dbError?.code === '23505') return res.status(409).json({ error: 'key_taken' });
    fail(dbError);
    await recordVersion(req, [changeOf('field', null, { ...row, archived_at: null })]);
    res.status(201).json({ field: mergeFields(field.object, [row]).find(f => f.key === field.key) });
  }));

  const ownField = async (req) => {
    const { object, key } = req.params;
    return (await rowsOf(req.workspaceId)).find(r => r.object === object && r.key === key) ?? null;
  };

  router.patch('/:object/:key', auth, member, admin, guarded('PATCH /api/fields', async (req, res) => {
    const current = await ownField(req);
    if (!current) return res.status(404).json({ error: 'not_found' });
    let ctx = null;
    if ('where' in (req.body ?? {}) && current.type === 'rollup') {
      const [rows, objectRows] = await Promise.all([rowsOf(req.workspaceId), objectsOf(req.workspaceId)]);
      ctx = { fieldsOf: (o) => objectList(objectRows, rows).find(x => x.key === o)?.fields };
    }
    const { patch, error } = fieldPatch(req.body ?? {}, current, ctx);
    if (error) return res.status(400).json({ error });
    const { error: dbError } = await db().from('field_definitions')
      .update({ ...patch, updated_at: new Date().toISOString(), updated_by: req.internalUserId })
      .eq('workspace_id', req.workspaceId).eq('object', current.object).eq('key', current.key);
    fail(dbError);
    await recordVersion(req, [changeOf('field', current, { ...current, ...patch })]);
    res.json({ field: mergeFields(current.object, [{ ...current, ...patch }], { archived: true }).find(f => f.key === current.key) });
  }));

  // Archive: the field leaves the tables and Settings, and its values stay where they are.
  router.delete('/:object/:key', auth, member, admin, guarded('DELETE /api/fields', async (req, res) => {
    const current = await ownField(req);
    if (!current) return res.status(404).json({ error: 'not_found' });
    const archived_at = req.query.restore === '1' ? null : new Date().toISOString();
    const { error } = await db().from('field_definitions')
      .update({ archived_at, updated_at: new Date().toISOString(), updated_by: req.internalUserId })
      .eq('workspace_id', req.workspaceId).eq('object', current.object).eq('key', current.key);
    fail(error);
    await recordVersion(req, [changeOf('field', current, { ...current, archived_at })]);
    res.json({ ok: true, archived_at });
  }));

  // One page of records' values in one call. Ids from another workspace find nothing.
  router.post('/values/read', auth, member, guarded('POST /api/fields/values/read', async (req, res) => {
    // Only the records this caller may open (GET-1757): someone else's personal record, or an account
    // outside a closed workspace's book, reads as no values.
    const hidden = await hiddenOf(db(), req.workspaceId, req);
    const ids = [...new Set((Array.isArray(req.body?.ids) ? req.body.ids : []).filter(id => typeof id === 'string' && !hidden.has(id)))].slice(0, MAX_IDS);
    const values = {};
    for (let i = 0; i < ids.length; i += READ_CHUNK) {
      const { data, error } = await pageAll(() => db().from('claims').select('id, entity_id, property, value')
        .eq('workspace_id', req.workspaceId).in('entity_id', ids.slice(i, i + READ_CHUNK))
        .like('property', 'field.%').is('invalid_at', null));
      if (error) throw error;
      for (const c of data ?? []) {
        const v = unwrap(c.value);
        if (v === null || v === undefined) continue;
        (values[c.entity_id] ??= {})[c.property.slice('field.'.length)] = v;
      }
    }
    // Lookups and rollups on companies, people and deals too (a Company's total product value).
    if (ids.length && (await rowsOf(req.workspaceId)).some(r => COMPUTED_TYPES.includes(r.type) && !r.archived_at)) {
      const objectOf = {};
      for (let i = 0; i < ids.length; i += READ_CHUNK) {
        const { data, error } = await db().from('entities').select('*').eq('workspace_id', req.workspaceId).in('id', ids.slice(i, i + READ_CHUNK));
        if (error) throw error;
        for (const e of data ?? []) objectOf[e.id] = objectOfEntity(e);
      }
      const computed = await computedFor(req, ids.filter(id => objectOf[id]), objectOf, hidden);
      for (const [id, vals] of Object.entries(computed)) values[id] = { ...(values[id] ?? {}), ...vals };
    }
    res.json({ values });
  }));

  router.put('/values', auth, member, guarded('PUT /api/fields/values', async (req, res) => {
    const { entityId, key } = req.body ?? {};
    if (typeof entityId !== 'string' || typeof key !== 'string') return res.status(400).json({ error: 'entityId_and_key_required' });
    if (!await isWriter(req)) return res.status(403).json({ error: 'read_only' });
    const { data: entity, error: entityError } = await db().from('entities').select('*')
      .eq('id', entityId).eq('workspace_id', req.workspaceId).maybeSingle();
    if (entityError) throw entityError;
    if (!entity || !await sees(db(), req.workspaceId, req, entityId, entity.type)) return res.status(404).json({ error: 'not_found' });
    const object = objectOfEntity(entity);
    const field = (await rowsOf(req.workspaceId)).find(r => r.object === object && r.key === key && !r.archived_at);
    if (!field) return res.status(404).json({ error: 'field_not_found' });
    if ((field.edit_policy ?? 'editable') !== 'editable') return res.status(403).json({ error: 'not_editable' });
    const { value, error } = coerceValue(field, req.body.value);
    if (error) return res.status(400).json({ error });
    const before = await valueNow(req.workspaceId, entityId, propertyOf(key));
    await writeValue({ workspaceId: req.workspaceId, entityId, property: propertyOf(key), value, userId: req.internalUserId });
    res.json({ entityId, key, value });
    if (JSON.stringify(before ?? null) !== JSON.stringify(value ?? null)) {
      recordEvent(req.workspaceId, { kind: 'record_field_changed', object, entityId, field: key, from: before, to: value, eventId: randomUUID() });
    }
  }));

  return router;
}
