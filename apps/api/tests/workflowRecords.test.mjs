// Workflows on the workspace's own records, through the API (GET-1212, GET-1213, GET-1215).
//
//   - a workflow's webhook address: no token, no entry; a JSON lead becomes a record on a custom
//     object with the mapped fields, and the workflow's next step runs on it
//   - editing a select field on a custom record starts the workflow that listens, with that record
//   - Update record / Create linked record write through the claim path, refuse read-only fields,
//     and the record's history says which workflow set the value
//   - a workflow that writes the field it listens to does not start itself again
//
// Everything runs on an in-memory database: nothing here reaches Supabase.
//
// Run: pnpm --filter @useroothq/core build && cd apps/api && node --test tests/workflowRecords.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import express from 'express';
import { registerStepHandler, fireRecordEvent, runRecordWorkflow } from '@useroothq/core';
import { fieldsRouter } from '../src/routes/api/fields.mjs';
import { workflowHooksRouter } from '../src/routes/workflowHooks.mjs';
import { recordWriter, writeSourcedValue } from '../src/lib/recordWrites.mjs';
import { workflowWebhookToken, workflowWebhookUrl, processDelivery } from '../src/lib/workflowWebhook.mjs';
import { recordWriteArgs } from '../src/routes/automationSteps.mjs';
import { checkFlow, FLOW_TRIGGER_KEYS, STEP_TYPES } from '../src/lib/flows.mjs';
import { LIVE_TRIGGERS } from '../src/routes/api/automations.mjs';

process.env.ENCRYPTION_KEY ||= 'test-key-for-workflow-webhooks-0123456789';

const WS = '11111111-1111-4111-8111-111111111111';
const OTHER_WS = '22222222-2222-4222-8222-222222222222';
const WF = '44444444-4444-4444-8444-444444444444';
const USER = '33333333-3333-4333-8333-333333333333';

// ── An in-memory database, enough of PostgREST's shape for these paths ────────
function memoryDb(seed = {}) {
  const tables = structuredClone(seed);
  let n = 0;
  const id = () => `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`;
  const from = (name) => {
    const filters = [];
    let mode = 'select';
    let payload = null;
    let conflict = null;
    let single = false;
    let maybe = false;
    let limit = null;
    const all = () => (tables[name] ??= []);
    const rows = () => all().filter(r => filters.every(f => f(r)));
    const q = {
      select: () => q, order: () => q, or: () => q, gte: () => q, lte: () => q, not: () => q,
      limit: (k) => { limit = k; return q; },
      eq: (k, v) => { filters.push(r => (k === 'value' && typeof v === 'string' ? JSON.stringify(r[k]) === v || r[k] === v : r[k] === v)); return q; },
      neq: (k, v) => { filters.push(r => r[k] !== v); return q; },
      in: (k, vs) => { filters.push(r => vs.includes(r[k])); return q; },
      is: (k, v) => { filters.push(r => (r[k] ?? null) === v); return q; },
      like: (k, p) => { const re = new RegExp(`^${p.replace(/[.]/g, '\\.').replace(/%/g, '.*')}$`); filters.push(r => re.test(String(r[k] ?? ''))); return q; },
      // Column defaults the real tables have: an entity is active when made.
      insert: (r) => { mode = 'insert'; payload = (Array.isArray(r) ? r : [r]).map(x => ({ id: id(), created_at: new Date().toISOString(), ...(name === 'entities' ? { status: 'active' } : {}), ...x })); return q; },
      update: (p) => { mode = 'update'; payload = p; return q; },
      upsert: (r, opts) => { mode = 'upsert'; payload = Array.isArray(r) ? r : [r]; conflict = opts?.onConflict?.split(',') ?? null; return q; },
      delete: () => { mode = 'delete'; return q; },
      single: () => { single = true; return q; },
      maybeSingle: () => { maybe = true; return q; },
      then: (ok, bad) => Promise.resolve().then(() => {
        let data;
        if (mode === 'insert') { all().push(...payload); data = payload; }
        else if (mode === 'update') { data = rows(); for (const r of data) Object.assign(r, payload); }
        else if (mode === 'upsert') {
          data = payload.map(p => {
            const hit = conflict && all().find(r => conflict.every(k => r[k] === p[k]));
            if (hit) return Object.assign(hit, p);
            const row = { id: id(), ...p };
            all().push(row);
            return row;
          });
        } else if (mode === 'delete') { const kill = new Set(rows()); tables[name] = all().filter(r => !kill.has(r)); data = [...kill]; }
        else data = rows();
        if (limit != null) data = data.slice(0, limit);
        if (single || maybe) return { data: data[0] ?? null, error: single && !data[0] ? { message: 'no rows' } : null };
        return { data, error: null, count: data.length };
      }).then(ok, bad),
    };
    return q;
  };
  return { tables, from, client: { from } };
}

const seed = () => ({
  workspaces: [{ id: WS, team_id: null }],
  object_definitions: [
    { workspace_id: WS, key: 'lead', label: 'Lead', plural: 'Leads', archived_at: null },
    { workspace_id: WS, key: 'claim', label: 'Claim', plural: 'Claims', archived_at: null },
  ],
  field_definitions: [
    { workspace_id: WS, object: 'lead', key: 'email', label: 'Email', type: 'text', edit_policy: 'editable', archived_at: null },
    { workspace_id: WS, object: 'lead', key: 'rooms', label: 'Rooms', type: 'number', edit_policy: 'editable', archived_at: null },
    { workspace_id: WS, object: 'lead', key: 'source', label: 'Source', type: 'select', options: ['Portal X', 'Portal Y'], edit_policy: 'editable', archived_at: null },
    { workspace_id: WS, object: 'lead', key: 'status', label: 'Status', type: 'select', options: ['New', 'Invalid', 'Claimed'], edit_policy: 'editable', archived_at: null },
    { workspace_id: WS, object: 'lead', key: 'score', label: 'Score', type: 'number', edit_policy: 'ai_only', archived_at: null },
    { workspace_id: WS, object: 'lead', key: 'portal_id', label: 'Portal id', type: 'text', edit_policy: 'read_only', archived_at: null },
    { workspace_id: WS, object: 'claim', key: 'amount', label: 'Amount', type: 'currency', edit_policy: 'editable', archived_at: null },
  ],
  link_definitions: [{ workspace_id: WS, key: 'claim_lead', from_object: 'claim', to_object: 'lead', label: 'Lead', inverse_label: 'Claims', cardinality: 'one', archived_at: null }],
  entities: [], claims: [], observations: [], relationships: [], agent_routine_runs: [], workflow_webhook_deliveries: [],
});

/** The writer that stores what writeSourcedValue stores, in memory: an observation and the claim. */
const memoryWrite = (mem) => async ({ workspaceId, entityId, property, value, source }) => {
  mem.tables.observations.push({ id: `o${mem.tables.observations.length + 1}`, workspace_id: workspaceId, entity_id: entityId, property, value, source: source.kind,
    method: 'automation', observed_at: new Date().toISOString(), raw: { via: source.kind, routine_id: source.routineId ?? null, routine_name: source.routineName ?? null } });
  const i = mem.tables.claims.findIndex(c => c.workspace_id === workspaceId && c.entity_id === entityId && c.property === property);
  const row = { workspace_id: workspaceId, entity_id: entityId, property, value, invalid_at: null };
  if (i >= 0) mem.tables.claims[i] = row; else mem.tables.claims.push(row);
};

const until = async (fn, ms = 2000) => {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { const v = await fn(); if (v) return v; await new Promise(r => setTimeout(r, 10)); }
  return fn();
};

async function serve(mount) {
  const app = express();
  app.use(express.json({ limit: '10mb' }));
  mount(app);
  const server = http.createServer(app);
  await new Promise(r => server.listen(0, r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = (method, path, body) => fetch(base + path, { method, headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })
    .then(async r => ({ status: r.status, body: await r.json().catch(() => null) }));
  return { base, call, close: () => server.close() };
}

// ── The flow schema ─────────────────────────────────────────────────────────

test('the record triggers and steps are part of the flow schema, and fire today', () => {
  for (const k of ['record_created', 'record_field_changed', 'webhook_in']) {
    assert.ok(FLOW_TRIGGER_KEYS.has(k), k);
    assert.ok(LIVE_TRIGGERS.has(k), k);
  }
  assert.ok(STEP_TYPES.has('update_record'));
  assert.ok(STEP_TYPES.has('create_record'));
  const ok = checkFlow({ steps: [{ id: 'u', type: 'update_record', config: { values: [{ field: 'status', value: 'Claimed' }] } }], trigger_config: { object: 'lead', mapping: [{ field: 'name', path: 'lead.name' }, { nope: 1 }] } });
  assert.equal(ok.ok, true);
  assert.deepEqual(ok.triggerConfig.mapping, [{ field: 'name', path: 'lead.name' }]);
  assert.equal(checkFlow({ steps: [{ id: 'u', type: 'update_record' }], trigger_config: { mapping: 'x' } }).ok, false);
});

// ── GET-1215: the record writer ─────────────────────────────────────────────

test('Update record: editable and AI-only fields are written as the workflow; read-only is refused and nothing is written', async () => {
  const mem = memoryDb(seed());
  mem.tables.entities.push({ id: 'lead1', workspace_id: WS, type: 'record', object: 'lead', status: 'active' });
  mem.tables.claims.push({ workspace_id: WS, entity_id: 'lead1', property: 'field.status', value: 'Invalid', invalid_at: null });
  const fired = [];
  const w = recordWriter({ db: () => mem.client, writeValue: memoryWrite(mem), fire: (ws, e) => fired.push({ ws, ...e }) });
  const source = { routineId: WF, routineName: 'Refund claims', runId: 'run1', depth: 1 };

  const refused = await w.write({ workspaceId: WS, action: 'update', recordId: 'lead1', values: [{ field: 'status', value: 'Claimed' }, { field: 'portal_id', value: 'x' }], source });
  assert.deepEqual(refused, { ok: false, reason: 'record_field_read_only' });
  assert.equal(mem.tables.observations.length, 0, 'nothing written when one value is refused');

  const bad = await w.write({ workspaceId: WS, action: 'update', recordId: 'lead1', values: [{ field: 'status', value: 'Lost' }], source });
  assert.deepEqual(bad, { ok: false, reason: 'record_value_invalid' });

  const r = await w.write({ workspaceId: WS, action: 'update', recordId: 'lead1', values: [{ field: 'status', value: 'claimed' }, { field: 'score', value: '7' }], source });
  assert.deepEqual(r, { ok: true, id: 'lead1', values: { status: 'Claimed', score: 7 } });
  assert.deepEqual(mem.tables.observations.map(o => [o.property, o.value, o.source, o.raw.routine_name]), [
    ['field.status', 'Claimed', 'workflow', 'Refund claims'], ['field.score', 7, 'workflow', 'Refund claims'],
  ]);
  assert.deepEqual(fired.map(e => [e.kind, e.field, e.from, e.to, e.origin.routineId]), [
    ['record_field_changed', 'status', 'Invalid', 'Claimed', WF], ['record_field_changed', 'score', null, 7, WF],
  ]);

  // The same value again changes nothing and starts nothing.
  fired.length = 0;
  await w.write({ workspaceId: WS, action: 'update', recordId: 'lead1', values: [{ field: 'status', value: 'Claimed' }], source });
  assert.equal(fired.length, 0);
  assert.equal(mem.tables.observations.length, 2);
});

test('Update record never reaches a record in another workspace', async () => {
  const mem = memoryDb(seed());
  mem.tables.entities.push({ id: 'theirs', workspace_id: OTHER_WS, type: 'record', object: 'lead', status: 'active' });
  const w = recordWriter({ db: () => mem.client, writeValue: memoryWrite(mem), fire: () => {} });
  const r = await w.write({ workspaceId: WS, action: 'update', recordId: 'theirs', values: [{ field: 'status', value: 'Claimed' }], source: {} });
  assert.deepEqual(r, { ok: false, reason: 'record_not_found' });
  assert.equal(mem.tables.observations.length, 0);
});

test('Create linked record: a record on another object, linked the way the link is defined', async () => {
  const mem = memoryDb(seed());
  mem.tables.entities.push({ id: 'lead1', workspace_id: WS, type: 'record', object: 'lead', status: 'active' });
  const fired = [];
  const w = recordWriter({ db: () => mem.client, writeValue: memoryWrite(mem), fire: (ws, e) => fired.push(e) });
  const r = await w.write({ workspaceId: WS, action: 'create', object: 'claim', name: 'Claim for Fernpoint move', values: [{ field: 'amount', value: '$40' }],
    link: 'claim_lead', linkTo: 'lead1', source: { routineId: WF, routineName: 'Refund claims', depth: 1 } });
  assert.equal(r.ok, true, JSON.stringify(r));
  const claim = mem.tables.entities.find(e => e.object === 'claim');
  assert.equal(claim.workspace_id, WS);
  assert.equal(r.id, claim.id);
  assert.deepEqual(r.values, { amount: 40 });
  // claim → lead, as link_definitions says (from claim, to lead), though the step started on the lead.
  assert.deepEqual(mem.tables.relationships.map(x => [x.from_entity_id, x.to_entity_id, x.type]), [[claim.id, 'lead1', 'link:claim_lead']]);
  assert.deepEqual(fired.map(e => [e.kind, e.object]), [['record_created', 'claim']]);
  assert.deepEqual(mem.tables.observations.map(o => o.property).sort(), ['field.amount', 'name']);

  assert.deepEqual(await w.write({ workspaceId: WS, action: 'create', object: 'company', name: 'x', source: {} }), { ok: false, reason: 'record_object_not_found' });
  assert.deepEqual(await w.write({ workspaceId: WS, action: 'create', object: 'claim', name: '  ', source: {} }), { ok: false, reason: 'record_name_required' });
  assert.deepEqual(await w.write({ workspaceId: WS, action: 'create', object: 'claim', name: 'x', link: 'nope', linkTo: 'lead1', source: {} }), { ok: false, reason: 'record_link_not_found' });
});

test('writeSourcedValue records the workflow as the source, then asserts the claim', async () => {
  const mem = memoryDb(seed());
  await writeSourcedValue({ db: () => mem.client, workspaceId: WS, entityId: 'lead1', property: 'field.status', value: 'Claimed',
    source: { kind: 'workflow', routineId: WF, routineName: 'Refund claims', runId: 'run1' } });
  const o = mem.tables.observations[0];
  assert.equal(o.source, 'workflow');
  assert.equal(o.method, 'automation');
  assert.deepEqual(o.raw, { via: 'workflow', routine_id: WF, routine_name: 'Refund claims', run_id: 'run1' });
  assert.equal(mem.tables.claims[0].value, 'Claimed');
});

test('the worker\'s record-write body is checked into the writer\'s arguments', () => {
  const a = recordWriteArgs({ workspaceId: WS, action: 'drop', recordId: 'r', values: 'x', source: { routineId: WF, depth: '2' } });
  assert.equal(a.action, 'update');
  assert.deepEqual(a.values, []);
  assert.deepEqual(a.source, { routineId: WF, routineName: null, runId: null, depth: 2 });
  assert.equal(a.lenient, undefined);
  // Save rows (GET-1381): lenient reaches the writer from the worker too.
  assert.equal(recordWriteArgs({ workspaceId: WS, action: 'update', recordId: 'r', lenient: true }).lenient, true);
});

test('Update record, lenient (a living table, GET-1381): a value that does not fit is left out and named, the rest is written', async () => {
  const mem = memoryDb(seed());
  mem.tables.entities.push({ id: 'lead1', workspace_id: WS, type: 'record', object: 'lead', status: 'active' });
  const w = recordWriter({ db: () => mem.client, writeValue: memoryWrite(mem), fire: () => {} });
  const r = await w.write({ workspaceId: WS, action: 'update', recordId: 'lead1', lenient: true,
    values: [{ field: 'status', value: 'Lost' }, { field: 'score', value: '7' }], source: { routineId: WF, routineName: 'Win/loss', runId: 'run1', depth: 1 } });
  assert.equal(r.ok, true);
  assert.deepEqual(r.values, { score: 7 });
  assert.deepEqual(r.skipped.map(x => x.field), ['status']);
});

// ── GET-1212: the webhook address ───────────────────────────────────────────

const webhookRoutine = (extra = {}) => ({
  id: WF, workspace_id: WS, name: 'Portal intake', enabled: true, trigger_kind: 'webhook_in', webhook_token_version: 1,
  trigger_config: { object: 'lead', key: 'email', mapping: [
    { field: 'name', path: 'lead.name' }, { field: 'email', path: 'lead.email' }, { field: 'rooms', path: 'lead.rooms' },
    { field: 'source', path: 'portal' }, { field: 'status', path: 'lead.state' },
  ] },
  steps: [{ id: 's1', type: 'slack', config: { channel: '#leads', text: 'New lead {{record.name}} ({{record.rooms}} rooms) from {{payload.portal}}' } }],
  ...extra,
});
const lead = (email = 'pat@fernpoint.example', extra = {}) => ({ portal: 'Portal X', lead: { name: 'Pat Fernpoint', email, rooms: 3, state: 'New', ...extra } });

test('the address carries a token per workflow and version; a new version retires the old one', () => {
  const t1 = workflowWebhookToken(WS, WF, 1);
  assert.equal(t1.length, 40);
  assert.notEqual(t1, workflowWebhookToken(WS, WF, 2));
  assert.notEqual(t1, workflowWebhookToken(OTHER_WS, WF, 1));
  process.env.PUBLIC_API_URL = 'https://api.ownable.example';
  assert.equal(workflowWebhookUrl(webhookRoutine()), `https://api.ownable.example/hooks/workflows/${WF}/${t1}`);
});

async function hookApp(mem, { runOne } = {}) {
  const posted = [];
  registerStepHandler('slack', async (a) => { posted.push(a); return { ok: true }; });
  const writer = recordWriter({ db: () => mem.client, writeValue: memoryWrite(mem), fire: (ws, e) => { fireRecordEvent(mem.client, ws, e).catch(() => {}); } });
  registerStepHandler('record_write', (args) => writer.write(args));
  const srv = await serve(app => app.use('/hooks/workflows', workflowHooksRouter({ db: () => mem.client, writer, runOne, stopped: async (_db, rows) => rows })));
  return { ...srv, posted };
}

test('no valid token, no entry: a wrong token, an unknown workflow and one that takes no webhooks all answer 404', async (t) => {
  const mem = memoryDb({ ...seed(), agent_routines: [webhookRoutine(), { ...webhookRoutine(), id: '55555555-5555-4555-8555-555555555555', trigger_kind: 'clock', trigger_config: {} }] });
  const app = await hookApp(mem);
  t.after(app.close);
  const good = workflowWebhookToken(WS, WF, 1);
  for (const path of [
    `/hooks/workflows/${WF}/${'0'.repeat(40)}`,
    `/hooks/workflows/${WF}/${good.slice(0, 39)}`,
    `/hooks/workflows/${WF}/${workflowWebhookToken(WS, WF, 2)}`,
    `/hooks/workflows/66666666-6666-4666-8666-666666666666/${good}`,
    `/hooks/workflows/55555555-5555-4555-8555-555555555555/${workflowWebhookToken(WS, '55555555-5555-4555-8555-555555555555', 1)}`,
    `/hooks/workflows/not-a-uuid/${good}`,
  ]) {
    const r = await app.call('POST', path, lead());
    assert.equal(r.status, 404, path);
    assert.deepEqual(r.body, { error: 'not_found' });
  }
  assert.equal(mem.tables.entities.length, 0);
  assert.equal(mem.tables.workflow_webhook_deliveries.length, 0);
});

test('Done (GET-1212): a JSON lead POSTed to the address becomes a Lead with the mapped fields, and the next step runs on it', async (t) => {
  const mem = memoryDb({ ...seed(), agent_routines: [webhookRoutine()] });
  const app = await hookApp(mem);
  t.after(app.close);
  const r = await app.call('POST', `/hooks/workflows/${WF}/${workflowWebhookToken(WS, WF, 1)}`, lead());
  assert.equal(r.status, 202, JSON.stringify(r.body));
  assert.equal(r.body.created, true);
  const rec = mem.tables.entities.find(e => e.id === r.body.record_id);
  assert.deepEqual([rec.workspace_id, rec.type, rec.object], [WS, 'record', 'lead']);
  const values = Object.fromEntries(mem.tables.claims.filter(c => c.entity_id === rec.id).map(c => [c.property, c.value]));
  assert.deepEqual(values, { name: 'Pat Fernpoint', 'field.email': 'pat@fernpoint.example', 'field.rooms': 3, 'field.source': 'Portal X', 'field.status': 'New' });
  // The step after the trigger ran, on that record, with what the webhook sent.
  await until(() => app.posted.length);
  assert.equal(app.posted[0].text, 'New lead Pat Fernpoint (3 rooms) from Portal X');
  const run = await until(() => mem.tables.agent_routine_runs.find(x => x.status === 'ok'));
  assert.equal(run.routine_id, WF);
  assert.equal(run.state.trigger.kind, 'webhook_in');
  assert.equal(run.state.trigger.record.id, rec.id);
  assert.deepEqual(run.step_log.map(l => [l.type, l.status]), [['slack', 'ok']]);
  // The delivery is logged with what it made and the run it started.
  const d = await until(() => mem.tables.workflow_webhook_deliveries.find(x => x.run_id));
  assert.equal(d.status, 'ok');
  assert.equal(d.record_id, rec.id);
  assert.equal(d.created, true);
  assert.equal(d.run_id, run.id);
  assert.equal(d.workspace_id, WS);
});

test('a second delivery with the same key updates that record instead of making another', async (t) => {
  const mem = memoryDb({ ...seed(), agent_routines: [webhookRoutine()] });
  const app = await hookApp(mem);
  t.after(app.close);
  const url = `/hooks/workflows/${WF}/${workflowWebhookToken(WS, WF, 1)}`;
  const first = await app.call('POST', url, lead());
  const second = await app.call('POST', url, lead('PAT@fernpoint.example', { rooms: 4 }));
  assert.equal(second.status, 202);
  assert.equal(second.body.created, false);
  assert.equal(second.body.record_id, first.body.record_id);
  assert.equal(mem.tables.entities.filter(e => e.object === 'lead').length, 1);
  assert.equal(mem.tables.claims.find(c => c.entity_id === first.body.record_id && c.property === 'field.rooms').value, 4);
  await until(() => mem.tables.agent_routine_runs.filter(x => x.status === 'ok').length === 2);
  assert.equal(mem.tables.agent_routine_runs.length, 2, 'one run per delivery');
});

test('a value that does not fit its field is left out and named; the lead still lands', async (t) => {
  const mem = memoryDb({ ...seed(), agent_routines: [webhookRoutine()] });
  const app = await hookApp(mem);
  t.after(app.close);
  const r = await app.call('POST', `/hooks/workflows/${WF}/${workflowWebhookToken(WS, WF, 1)}`, lead(undefined, { rooms: 'lots' }));
  assert.equal(r.status, 202);
  assert.deepEqual(r.body.skipped, [{ field: 'rooms', error: 'not_a_number' }]);
});

test('a workflow that is off logs the delivery as failed (to retry later) and says so', async (t) => {
  const mem = memoryDb({ ...seed(), agent_routines: [webhookRoutine({ enabled: false })] });
  const app = await hookApp(mem);
  t.after(app.close);
  const r = await app.call('POST', `/hooks/workflows/${WF}/${workflowWebhookToken(WS, WF, 1)}`, lead());
  assert.equal(r.status, 409);
  assert.equal(r.body.error, 'workflow_off');
  assert.equal(mem.tables.entities.length, 0);
  const d = mem.tables.workflow_webhook_deliveries[0];
  assert.equal(d.status, 'failed');
  assert.equal(d.error, 'The workflow is off.');
  assert.deepEqual(d.payload, lead());

  // Retried once it is on: the same body, a new attempt, the record made, the run keyed to the attempt.
  const ran = [];
  const routine = { ...mem.tables.agent_routines[0], enabled: true };
  const writer = recordWriter({ db: () => mem.client, writeValue: memoryWrite(mem), fire: () => {} });
  const out = await processDelivery({ db: () => mem.client, writer, routine, delivery: d, payload: d.payload, attempt: 2, runOne: async (_s, _w, _a, ev) => { ran.push(ev.deliveryId); return true; } });
  assert.equal(out.status, 202);
  assert.equal(d.status, 'ok');
  assert.equal(d.attempts, 2);
  await until(() => ran.length);
  assert.deepEqual(ran, [`${d.id}:2`]);
});

test('a body that is not JSON, or too large, is refused before anything is written', async (t) => {
  const mem = memoryDb({ ...seed(), agent_routines: [webhookRoutine()] });
  const app = await hookApp(mem);
  t.after(app.close);
  const url = `/hooks/workflows/${WF}/${workflowWebhookToken(WS, WF, 1)}`;
  const big = await app.call('POST', url, { blob: 'x'.repeat(300 * 1024) });
  assert.equal(big.status, 413);
  const none = await fetch(app.base + url, { method: 'POST' }).then(r => r.status);
  assert.equal(none, 400);
  const text = await fetch(app.base + url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '"hello"' }).then(r => r.status);
  assert.equal(text, 400);
  assert.equal(mem.tables.entities.length, 0);
});

test('a webhook never makes a deal, and a person needs an email', async () => {
  const mem = memoryDb(seed());
  const w = recordWriter({ db: () => mem.client, writeValue: memoryWrite(mem), fire: () => {} });
  assert.deepEqual(await w.fromPayload({ workspaceId: WS, routine: webhookRoutine({ trigger_config: { object: 'deal', mapping: [] } }), payload: {} }),
    { ok: false, reason: 'webhook_deals_come_from_the_crm' });
  assert.deepEqual(await w.fromPayload({ workspaceId: WS, routine: webhookRoutine({ trigger_config: { object: 'person', mapping: [{ field: 'name', path: 'n' }] } }), payload: { n: 'Pat' } }),
    { ok: false, reason: 'webhook_needs_an_email' });
  // A person is resolved by email through the graph, never made twice.
  const made = [];
  const w2 = recordWriter({ db: () => mem.client, writeValue: memoryWrite(mem), fire: () => {}, resolve: async () => null,
    getOrCreate: async (_db, ws, type, ids) => { made.push([ws, type, ids[0].kind, ids[0].value]); return 'p1'; } });
  const r = await w2.fromPayload({ workspaceId: WS, routine: webhookRoutine({ trigger_config: { object: 'person', mapping: [{ field: 'email', path: 'e' }, { field: 'name', path: 'n' }] } }), payload: { e: 'pat@fernpoint.example', n: 'Pat Fernpoint' } });
  assert.equal(r.ok, true);
  assert.equal(r.recordId, 'p1');
  assert.deepEqual(made, [[WS, 'person', 'email', 'pat@fernpoint.example']]);
});

// ── GET-1213: record triggers from the record write paths ───────────────────

async function fieldsApp(mem) {
  const posted = [];
  registerStepHandler('slack', async (a) => { posted.push(a); return { ok: true }; });
  const writer = recordWriter({ db: () => mem.client, writeValue: memoryWrite(mem), fire: (ws, e) => { fireRecordEvent(mem.client, ws, e).catch(() => {}); } });
  registerStepHandler('record_write', (args) => writer.write(args));
  const yes = async () => true;
  const srv = await serve(app => {
    app.use((req, _res, next) => { req.internalUserId = USER; next(); });
    app.use('/api/fields', fieldsRouter({
      db: () => mem.client, auth: (_q, _s, n) => n(), roles: { member: yes, admin: yes, writer: yes }, sees: yes, hiddenOf: async () => new Set(),
      writeValue: async ({ workspaceId, entityId, property, value, userId }) => memoryWrite(mem)({ workspaceId, entityId, property, value, source: { kind: 'user', by: userId } }),
    }));
  });
  return { ...srv, posted };
}
const statusWorkflow = (steps, cfg = { object: 'lead', field: 'status', to: 'Invalid' }) => ({
  id: WF, workspace_id: WS, name: 'Refund claims', enabled: true, trigger_kind: 'record_field_changed', trigger_config: cfg, steps,
});

test('Done (GET-1213): editing a select field on a custom record starts the workflow, and its run shows that record', async (t) => {
  const mem = memoryDb({ ...seed(), agent_routines: [statusWorkflow([{ id: 's', type: 'slack', config: { channel: '#claims', text: '{{record.name}} is {{record.status}}' } }])] });
  mem.tables.entities.push({ id: 'lead1', workspace_id: WS, type: 'record', object: 'lead', status: 'active' });
  mem.tables.claims.push({ workspace_id: WS, entity_id: 'lead1', property: 'name', value: 'Fernpoint move', invalid_at: null },
    { workspace_id: WS, entity_id: 'lead1', property: 'field.status', value: 'New', invalid_at: null });
  const app = await fieldsApp(mem);
  t.after(app.close);
  const r = await app.call('PUT', `/api/fields/values?workspaceId=${WS}`, { entityId: 'lead1', key: 'status', value: 'Invalid' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const run = await until(() => mem.tables.agent_routine_runs.find(x => x.status === 'ok'));
  assert.ok(run, 'the workflow ran');
  assert.equal(run.state.trigger.kind, 'record_field_changed');
  assert.equal(run.state.trigger.record.id, 'lead1');
  assert.match(run.state.trigger.label, /Status changed to Invalid · Fernpoint move/);
  assert.deepEqual(app.posted.map(p => p.text), ['Fernpoint move is Invalid']);

  // A change to another value, or another field, starts nothing.
  await app.call('PUT', `/api/fields/values?workspaceId=${WS}`, { entityId: 'lead1', key: 'status', value: 'New' });
  await app.call('PUT', `/api/fields/values?workspaceId=${WS}`, { entityId: 'lead1', key: 'rooms', value: 2 });
  await new Promise(r => setTimeout(r, 50));
  assert.equal(mem.tables.agent_routine_runs.length, 1);
});

test('a new record starts "When a record is created" on its object', async (t) => {
  const mem = memoryDb({ ...seed(), agent_routines: [{ id: WF, workspace_id: WS, name: 'New leads', enabled: true, trigger_kind: 'record_created', trigger_config: { object: 'lead' },
    steps: [{ id: 's', type: 'slack', config: { channel: '#leads', text: 'New: {{record.name}}' } }] }] });
  const app = await fieldsApp(mem);
  t.after(app.close);
  const r = await app.call('POST', `/api/fields/records/lead?workspaceId=${WS}`, { name: 'Harborline move' });
  assert.equal(r.status, 201);
  await until(() => app.posted.length);
  assert.deepEqual(app.posted.map(p => p.text), ['New: Harborline move']);
  await app.call('POST', `/api/fields/records/claim?workspaceId=${WS}`, { name: 'Not a lead' });
  await new Promise(r => setTimeout(r, 50));
  assert.equal(app.posted.length, 1);
});

test('Done (GET-1215): on a field change the workflow creates a linked Claim and sets the lead\'s Status; history shows the workflow, and it does not start itself again', async (t) => {
  const steps = [
    { id: 'k', type: 'create_record', config: { object: 'claim', object_label: 'Claim', link: 'claim_lead', name: 'Claim for {{record.name}}', values: [{ field: 'amount', value: '40' }] } },
    { id: 'u', type: 'update_record', config: { values: [{ field: 'status', value: 'Claimed' }] } },
  ];
  // It listens to ANY Status change, so its own write (Invalid → Claimed) would start it again without the guard.
  const mem = memoryDb({ ...seed(), agent_routines: [statusWorkflow(steps, { object: 'lead', field: 'status' })] });
  mem.tables.entities.push({ id: 'lead1', workspace_id: WS, type: 'record', object: 'lead', status: 'active' });
  mem.tables.claims.push({ workspace_id: WS, entity_id: 'lead1', property: 'name', value: 'Fernpoint move', invalid_at: null },
    { workspace_id: WS, entity_id: 'lead1', property: 'field.status', value: 'New', invalid_at: null });
  const app = await fieldsApp(mem);
  t.after(app.close);
  await app.call('PUT', `/api/fields/values?workspaceId=${WS}`, { entityId: 'lead1', key: 'status', value: 'Invalid' });
  const run = await until(() => mem.tables.agent_routine_runs.find(x => x.status === 'ok'));
  assert.ok(run, JSON.stringify(mem.tables.agent_routine_runs));
  assert.deepEqual(run.step_log.map(l => [l.type, l.status]), [['create_record', 'ok'], ['update_record', 'ok']]);
  const claim = mem.tables.entities.find(e => e.object === 'claim');
  assert.ok(claim);
  assert.deepEqual(mem.tables.relationships.map(x => [x.from_entity_id, x.to_entity_id]), [[claim.id, 'lead1']]);
  assert.equal(mem.tables.claims.find(c => c.entity_id === 'lead1' && c.property === 'field.status').value, 'Claimed');

  await new Promise(r => setTimeout(r, 100));
  assert.equal(mem.tables.agent_routine_runs.length, 1, 'its own write did not start it again');

  // The lead's history names the person for Invalid and the workflow for Claimed; the claim's names the workflow.
  mem.tables.users = [{ id: USER, name: 'Ana Ortiz', email: 'ana@example.com' }];
  const h = await app.call('GET', `/api/fields/history/lead1?workspaceId=${WS}`);
  const byValue = Object.fromEntries(h.body.history.filter(x => x.key === 'status').map(x => [x.value, x.by]));
  assert.equal(byValue.Invalid.kind, 'person');
  assert.deepEqual(byValue.Claimed, { kind: 'workflow', id: WF, name: 'Refund claims', via: 'workflow' });
  const hc = await app.call('GET', `/api/fields/history/${claim.id}?workspaceId=${WS}`);
  assert.ok(hc.body.history.length >= 2);
  assert.ok(hc.body.history.every(x => x.by.kind === 'workflow' && x.by.name === 'Refund claims'));
});

test('a field change in one workspace never starts another workspace\'s workflow', async () => {
  const mem = memoryDb({ ...seed(), agent_routines: [{ ...statusWorkflow([{ id: 's', type: 'slack', config: { channel: '#x', text: 'x' } }]), workspace_id: OTHER_WS }] });
  const ran = [];
  await fireRecordEvent(mem.client, WS, { kind: 'record_field_changed', object: 'lead', entityId: 'lead1', field: 'status', from: 'New', to: 'Invalid' },
    { runOne: async (_s, _w, a) => { ran.push(a.id); return true; } });
  assert.deepEqual(ran, []);
});

test('runRecordWorkflow with a record of another workspace finds nothing and does not run', async () => {
  const mem = memoryDb(seed());
  mem.tables.entities.push({ id: 'theirs', workspace_id: OTHER_WS, type: 'record', object: 'lead', status: 'active' });
  const ok = await runRecordWorkflow(mem.client, WS, statusWorkflow([]), { kind: 'record_field_changed', object: 'lead', entityId: 'theirs', field: 'status', from: 'a', to: 'b' });
  assert.equal(ok, false);
  assert.equal(mem.tables.agent_routine_runs.length, 0);
});

test('a personal workflow never writes onto a person its owner cannot see', async () => {
  const mem = memoryDb(seed());
  const w = recordWriter({ db: () => mem.client, writeValue: memoryWrite(mem), fire: () => {}, resolve: async () => 'hidden1', maySee: async () => false });
  const r = await w.fromPayload({ workspaceId: WS, routine: webhookRoutine({ visibility: 'personal', trigger_config: { object: 'person', mapping: [{ field: 'email', path: 'e' }] } }), payload: { e: 'kim@fernpoint.example' } });
  assert.deepEqual(r, { ok: false, reason: 'webhook_record_not_visible' });
  assert.equal(mem.tables.observations.length, 0);
});

test('a link that cannot be made leaves no half-made record behind', async () => {
  const mem = memoryDb(seed());
  mem.tables.entities.push({ id: 'co1', workspace_id: WS, type: 'company', object: null, status: 'active' });
  const w = recordWriter({ db: () => mem.client, writeValue: memoryWrite(mem), fire: () => {} });
  const r = await w.write({ workspaceId: WS, action: 'create', object: 'claim', name: 'x', link: 'claim_lead', linkTo: 'co1', source: {} });
  assert.deepEqual(r, { ok: false, reason: 'record_link_not_found' });
  assert.equal(mem.tables.entities.find(e => e.object === 'claim').status, 'archived');
});

test('a test write wakes no other Play, and the worker hop keeps it a test (GET-1530)', async () => {
  // A test of "find buyers" writes its rows so they can be seen; it must never start a real
  // "email every new buyer" Play on the way.
  const a = recordWriteArgs({ workspaceId: WS, action: 'create', object: 'lead', name: 'Harborline', source: { routineId: WF, runId: 'r', depth: 1, test: true } });
  assert.equal(a.source.test, true, 'dropped here, a worker test would fire real Plays');
  assert.equal(recordWriteArgs({ workspaceId: WS, action: 'create', source: { routineId: WF } }).source.test, undefined);
  assert.equal(recordWriteArgs({ workspaceId: WS, action: 'create', source: { test: 'yes' } }).source.test, undefined, 'only a real true');
});

test('a record a test creates fires no record_created; the same write in a real run does (GET-1530)', async () => {
  const write = async (source) => {
    const mem = memoryDb(seed());
    mem.tables.entities.push({ id: 'lead1', workspace_id: WS, type: 'record', object: 'lead', status: 'active' });
    const fired = [];
    const w = recordWriter({ db: () => mem.client, writeValue: memoryWrite(mem), fire: (ws, e) => fired.push(e) });
    const r = await w.write({ workspaceId: WS, action: 'create', object: 'claim', name: 'Claim for Fernpoint move', values: [{ field: 'amount', value: '$40' }],
      link: 'claim_lead', linkTo: 'lead1', source });
    assert.equal(r.ok, true, JSON.stringify(r));
    return fired;
  };
  const real = await write({ routineId: WF, routineName: 'Refund claims', depth: 1 });
  assert.ok(real.some((e) => e.kind === 'record_created'), 'a real run still wakes the Plays that listen');
  const test = await write({ routineId: WF, routineName: 'Refund claims', depth: 1, test: true });
  assert.deepEqual(test, [], 'a test wakes none');
});
