// Workflows on the workspace's own records (GET-1212, GET-1213, GET-1214, GET-1215).
//
//   - every step runs top to bottom; "Only if" stops the run and the steps after it read as skipped
//   - a Wait parks the run and a later pass picks it up at the step after it
//   - "Update record" and "Create linked record" write through the registered record writer, with
//     the workflow as their source, and later steps read the new values
//   - record triggers match on object, field and from/to, and never re-trigger the workflow that wrote
//
// Run: pnpm --filter @useroothq/core build && node --test packages/core/test/workflowRecords.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runStepsForTest as runSteps, registerStepHandler, runOutcomeForTest as runOutcome } from '../dist/services/automationRun.mjs';
import {
  recordEventMatches, recordTriggerAllowed, fireRecordEvent, runRecordWorkflow, waitMs, payloadVars,
  resumeWaitingRuns, recordContextText, MAX_RECORD_CHAIN,
} from '../dist/services/recordWorkflows.mjs';

const auto = (steps, extra = {}) => ({ id: 'wf1', name: 'Refund claim on invalid leads', user_id: 'u1', steps, ...extra });
const lead = { id: 'rec1', object: 'lead', object_label: 'Lead', name: 'Harborline move, Fernpoint', values: { status: 'Invalid', source: 'Portal X', age_days: 3 } };

function fakeDb(tables = {}) {
  const inserted = [];
  const updated = [];
  const db = {
    inserted, updated, tables,
    from(table) {
      let row = null;
      let patch = null;
      const filters = [];
      const rows = () => (tables[table] ?? []).filter(r => filters.every(f => f(r)));
      const q = {
        select: () => q, order: () => q, limit: () => q, or: () => q, like: () => q, not: () => q,
        eq: (k, v) => { filters.push(r => !(k in r) || r[k] === v); return q; },
        in: (k, vs) => { filters.push(r => !(k in r) || vs.includes(r[k])); return q; },
        is: () => q, lte: () => q, gte: () => q, neq: () => q,
        update: (p) => { patch = p; updated.push({ table, patch: p }); return q; },
        upsert: (r) => { row = r; return q; },
        insert: (r) => { row = { id: `${table}-${inserted.length + 1}`, ...r }; inserted.push({ table, row }); return q; },
        single: async () => ({ data: row ?? rows()[0] ?? null, error: null }),
        maybeSingle: async () => ({ data: patch ? null : (row ?? rows()[0] ?? null), error: null }),
        then: (ok) => Promise.resolve({ data: row ? [row] : rows(), error: null }).then(ok),
      };
      return q;
    },
  };
  return db;
}
const ctxOf = (db, extra = {}) => ({ supabase: db, workspaceId: 'ws1', entityId: null, record: { ...lead, values: { ...lead.values } }, runId: 'run1', ...extra });

// ── GET-1214: every step, in order ──────────────────────────────────────────

function emailAndSlack() {
  const sent = [];
  const posted = [];
  process.env.RESEND_API_KEY = 'test-key';
  globalThis.fetch = async (url, init) => { sent.push({ url: String(url), body: JSON.parse(init.body) }); return { ok: true, status: 200, json: async () => ({ id: 'em1' }) }; };
  registerStepHandler('slack', async (a) => { posted.push(a); return { ok: true }; });
  return { sent, posted };
}
const threeSteps = () => [
  { id: 'c', type: 'only_if', config: { match: 'all', rules: [{ field: 'record.source', op: 'is', value: 'Portal X' }, { field: 'record.age_days', op: 'lt', value: '14' }] } },
  { id: 'e', type: 'email', config: { to: 'claims@portal-x.example', subject: 'Refund claim: {{record.name}}', body: 'Lead {{record.name}} is invalid.', attach: 'none' } },
  { id: 's', type: 'slack', config: { channel: '#ops', text: 'Claim filed for {{record.name}}' } },
];

test('Only if, email, Slack: on a match all three run, in order, each in the log', async () => {
  const { sent, posted } = emailAndSlack();
  const r = await runSteps(auto(threeSteps()), null, { stage: 'record_field_changed', ctx: ctxOf(fakeDb()) });
  assert.equal(r.failed, undefined);
  assert.deepEqual(r.log.map(l => [l.step, l.type, l.status]), [[1, 'only_if', 'ok'], [2, 'email', 'ok'], [3, 'slack', 'ok']]);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].body.subject, 'Refund claim: Harborline move, Fernpoint');
  assert.equal(posted.length, 1);
  assert.equal(posted[0].text, 'Claim filed for Harborline move, Fernpoint');
});

test('Only if, email, Slack: on a miss it stops after step 1 and the rest read as skipped', async () => {
  const { sent, posted } = emailAndSlack();
  const ctx = ctxOf(fakeDb(), { record: { ...lead, values: { ...lead.values, source: 'Portal Y' } } });
  const r = await runSteps(auto(threeSteps()), null, { stage: 'record_field_changed', ctx });
  assert.equal(r.reason, 'condition_not_met');
  assert.equal(r.failed, false);
  assert.deepEqual(r.log.map(l => [l.step, l.status]), [[1, 'stopped'], [2, 'skipped'], [3, 'skipped']]);
  assert.match(r.log[1].detail, /rules/);
  assert.equal(sent.length, 0);
  assert.equal(posted.length, 0);
  assert.equal(runOutcome(r).status, 'ok');
});

test('a failed step says why, and the steps after it read as not run', async () => {
  registerStepHandler('slack', async () => ({ ok: false, reason: 'slack_channel_not_found' }));
  const r = await runSteps(auto([
    { id: 's', type: 'slack', config: { channel: '#gone', text: 'x' } },
    { id: 's2', type: 'slack', config: { channel: '#ops', text: 'y' } },
  ]), null, { stage: 'record_created', ctx: ctxOf(fakeDb()) });
  assert.equal(r.failed, true);
  assert.deepEqual(r.log.map(l => l.status), ['failed', 'skipped']);
  assert.match(r.log[0].detail, /Slack can't see that channel/);
  assert.equal(runOutcome(r).status, 'error');
});

test('several deliveries in one workflow all run', async () => {
  const posted = [];
  registerStepHandler('slack', async (a) => { posted.push(a.channel); return { ok: true }; });
  const r = await runSteps(auto([
    { id: 's1', type: 'slack', config: { channel: '#ops', text: 'a' } },
    { id: 's2', type: 'slack', config: { channel: '#claims', text: 'b' } },
  ]), null, { stage: 'record_created', ctx: ctxOf(fakeDb()) });
  assert.deepEqual(posted, ['#ops', '#claims']);
  assert.equal(r.delivered, 'slack:#ops, slack:#claims');
});

test('an approval still holds every send after it, record writes included', async () => {
  const posted = [];
  const writes = [];
  registerStepHandler('slack', async (a) => { posted.push(a); return { ok: true }; });
  registerStepHandler('record_write', async (a) => { writes.push(a); return { ok: true, id: a.recordId, values: {} }; });
  const r = await runSteps(auto([
    { id: 'ap', type: 'approval', config: {} },
    { id: 'u', type: 'update_record', config: { values: [{ field: 'status', value: 'Claimed' }] } },
    { id: 's', type: 'slack', config: { channel: '#ops', text: 'x' } },
  ]), null, { stage: 'record_created', ctx: ctxOf(fakeDb()) });
  assert.equal(r.paused, true);
  assert.equal(posted.length, 0);
  assert.equal(writes.length, 0);
  assert.equal(r.bundle.length, 2);
});

test('each AI step\'s output is its own, for the steps after it', async () => {
  const posted = [];
  registerStepHandler('slack', async (a) => { posted.push(a.text); return { ok: true }; });
  const doc = { id: 'd1', title: 'First', sections: [{ heading: 'H', body: 'first words' }] };
  // Without a database the AI steps keep the document they were handed: what matters is the token.
  const r = await runSteps(auto([
    { id: 'a1', type: 'agent', config: { mode: 'write', prompt: 'x' } },
    { id: 's', type: 'slack', config: { channel: '#ops', text: 'Said: {{steps.a1.output}}' } },
  ]), doc, { stage: 'record_created', ctx: { workspaceId: 'ws1', record: lead } });
  assert.equal(r.failed, undefined);
  assert.match(posted[0], /^Said: .*first words/s);
});

// ── Wait ────────────────────────────────────────────────────────────────────

test('wait: a duration in milliseconds, bounded; a wait for a reply is not a duration', () => {
  assert.equal(waitMs({ mode: 'duration', amount: 2, unit: 'hours' }), 2 * 3600_000);
  assert.equal(waitMs({ amount: 1, unit: 'days' }), 86_400_000);
  assert.equal(waitMs({ amount: 30, unit: 'minutes' }), 30 * 60_000);
  assert.equal(waitMs({ amount: 0, unit: 'days' }), null);
  assert.equal(waitMs({ mode: 'until_reply', amount: 3, unit: 'days' }), null);
  assert.equal(waitMs({ amount: 400, unit: 'days' }), 90 * 86_400_000);
});

test('a Wait parks the run; nothing after it runs until it is picked up again', async () => {
  const posted = [];
  registerStepHandler('slack', async (a) => { posted.push(a.text); return { ok: true }; });
  const steps = [
    { id: 's1', type: 'slack', config: { channel: '#ops', text: 'before' } },
    { id: 'w', type: 'wait', config: { mode: 'duration', amount: 1, unit: 'days' } },
    { id: 's2', type: 'slack', config: { channel: '#ops', text: 'after {{record.name}}' } },
  ];
  const before = Date.now();
  const r = await runSteps(auto(steps), null, { stage: 'record_created', ctx: ctxOf(fakeDb()) });
  assert.equal(r.waiting, true);
  assert.equal(r.index, 2);
  assert.ok(Date.parse(r.until) >= before + 86_400_000 - 1000);
  assert.deepEqual(posted, ['before']);
  assert.equal(r.log[1].status, 'waiting');
  // The run row keeps what the pick-up needs, the record included.
  const row = runOutcome(r);
  assert.equal(row.status, 'waiting');
  assert.equal(row.step_index, 2);
  assert.equal(row.state.wait_until, r.until);
  assert.equal(row.state.resume.ctx.record.id, 'rec1');

  // Picked up: the step after the wait runs, the one before it does not run again.
  const done = await runSteps(auto(steps), null, { stage: 'record_created', ctx: { ...row.state.resume.ctx, supabase: fakeDb(), workspaceId: 'ws1' } }, { startAt: row.step_index, decisions: {} });
  assert.deepEqual(posted, ['before', 'after Harborline move, Fernpoint']);
  assert.equal(done.failed, undefined);
});

test('a test run does not wait', async () => {
  const posted = [];
  registerStepHandler('slack', async (a) => { posted.push(a.text); return { ok: true }; });
  const r = await runSteps(auto([
    { id: 'w', type: 'wait', config: { amount: 3, unit: 'days' } },
    { id: 's', type: 'slack', config: { channel: '#ops', text: 'after' } },
  ]), null, { stage: 'record_created', ctx: ctxOf(fakeDb(), { test: true }) });
  assert.equal(r.waiting, undefined);
  assert.deepEqual(posted, ['after']);
  assert.match(r.log[0].detail, /test/i);
});

test('waiting for a reply still says it does not run yet', async () => {
  const r = await runSteps(auto([{ id: 'w', type: 'wait', config: { mode: 'until_reply', amount: 3, unit: 'days' } }]), null, { stage: 'record_created', ctx: ctxOf(fakeDb()) });
  assert.equal(r.reason, 'wait_for_reply_not_running_yet');
});

test('resumeWaitingRuns picks up a run whose wait is over, at the step after the wait', async () => {
  const posted = [];
  registerStepHandler('slack', async (a) => { posted.push(a.text); return { ok: true }; });
  const steps = [
    { id: 'w', type: 'wait', config: { amount: 1, unit: 'minutes' } },
    { id: 's', type: 'slack', config: { channel: '#ops', text: 'later: {{record.name}}' } },
  ];
  const parked = await runSteps(auto(steps), null, { stage: 'record_created', ctx: ctxOf(fakeDb()) });
  const row = runOutcome(parked);
  const db = fakeDb({
    agent_routine_runs: [{ id: 'run1', workspace_id: 'ws1', routine_id: 'wf1', status: 'waiting', step_index: row.step_index, state: { ...row.state, wait_until: new Date(Date.now() - 1000).toISOString() }, step_log: row.step_log }],
    agent_routines: [{ ...auto(steps), workspace_id: 'ws1', enabled: true }],
  });
  const out = await resumeWaitingRuns({ supabase: db, now: Date.now() });
  assert.equal(out.resumed, 1);
  assert.deepEqual(posted, ['later: Harborline move, Fernpoint']);
  const final = db.updated.filter(u => u.table === 'agent_routine_runs').at(-1).patch;
  assert.equal(final.status, 'ok');
  assert.deepEqual(final.step_log.map(l => [l.type, l.status]), [['wait', 'ok'], ['slack', 'ok']]);
});

// ── GET-1215: Update record, Create linked record ───────────────────────────

test('Update record writes the fields through the record writer, as the workflow; later steps see the new value', async () => {
  const writes = [];
  const posted = [];
  registerStepHandler('record_write', async (a) => { writes.push(a); return { ok: true, id: a.recordId, name: lead.name, values: { status: 'Claimed', claimed_on: '2026-11-08' } }; });
  registerStepHandler('slack', async (a) => { posted.push(a.text); return { ok: true }; });
  const r = await runSteps(auto([
    { id: 'u', type: 'update_record', config: { values: [{ field: 'status', value: 'Claimed' }, { field: 'claimed_on', value: '2026-11-08' }] } },
    { id: 's', type: 'slack', config: { channel: '#ops', text: '{{record.name}} is now {{record.status}}' } },
  ]), null, { stage: 'record_field_changed', ctx: ctxOf(fakeDb(), { chainDepth: 1 }) });
  assert.equal(r.failed, undefined);
  assert.equal(writes.length, 1);
  assert.equal(writes[0].action, 'update');
  assert.equal(writes[0].recordId, 'rec1');
  assert.equal(writes[0].workspaceId, 'ws1');
  assert.deepEqual(writes[0].values, [{ field: 'status', value: 'Claimed' }, { field: 'claimed_on', value: '2026-11-08' }]);
  assert.deepEqual(writes[0].source, { routineId: 'wf1', routineName: 'Refund claim on invalid leads', runId: 'run1', depth: 2 });
  assert.deepEqual(posted, ['Harborline move, Fernpoint is now Claimed']);
  assert.match(r.log[0].detail, /Status|status/);
});

test('Update record takes an earlier step\'s output as a value', async () => {
  const writes = [];
  registerStepHandler('record_write', async (a) => { writes.push(a); return { ok: true, id: a.recordId, values: {} }; });
  const doc = { id: 'd1', title: 'Reason', sections: [{ heading: 'Why', body: 'Duplicate of an earlier lead.' }] };
  await runSteps(auto([
    { id: 'a1', type: 'agent', config: { mode: 'write', prompt: 'Why is it invalid?' } },
    { id: 'u', type: 'update_record', config: { values: [{ field: 'reason', value: '{{steps.a1.output}}' }] } },
  ]), doc, { stage: 'record_field_changed', ctx: { workspaceId: 'ws1', record: lead, runId: 'r' } });
  assert.match(writes[0].values[0].value, /Duplicate of an earlier lead/);
});

test('Update record with no record (a call trigger) stops and says why', async () => {
  registerStepHandler('record_write', async () => ({ ok: true, values: {} }));
  const r = await runSteps(auto([{ id: 'u', type: 'update_record', config: { values: [{ field: 'status', value: 'x' }] } }]), null, { stage: 'call_ended', ctx: ctxOf(fakeDb(), { record: null }) });
  assert.equal(r.failed, true);
  assert.equal(r.reason, 'record_not_set');
});

test('a field the workflow may not change stops the run with the writer\'s reason', async () => {
  registerStepHandler('record_write', async () => ({ ok: false, reason: 'record_field_read_only' }));
  const r = await runSteps(auto([{ id: 'u', type: 'update_record', config: { values: [{ field: 'score', value: '1' }] } }]), null, { stage: 'record_created', ctx: ctxOf(fakeDb()) });
  assert.equal(r.reason, 'record_field_read_only');
  assert.match(r.message, /can't be changed by a workflow/);
});

test('Create linked record makes a record on another object, linked to this one; its id is a variable', async () => {
  const writes = [];
  const posted = [];
  registerStepHandler('record_write', async (a) => { writes.push(a); return { ok: true, id: 'claim1', name: 'Claim for Harborline move, Fernpoint', values: { amount: 40 } }; });
  registerStepHandler('slack', async (a) => { posted.push(a.text); return { ok: true }; });
  const r = await runSteps(auto([
    { id: 'k', type: 'create_record', config: { object: 'claim', object_label: 'Claim', link: 'claim_lead', name: 'Claim for {{record.name}}', values: [{ field: 'amount', value: '40' }] } },
    { id: 's', type: 'slack', config: { channel: '#ops', text: 'Made {{steps.k.output}} ({{steps.k.record_id}})' } },
  ]), null, { stage: 'record_field_changed', ctx: ctxOf(fakeDb()) });
  assert.equal(r.failed, undefined);
  assert.equal(writes[0].action, 'create');
  assert.equal(writes[0].object, 'claim');
  assert.equal(writes[0].link, 'claim_lead');
  assert.equal(writes[0].linkTo, 'rec1');
  assert.equal(writes[0].name, 'Claim for Harborline move, Fernpoint');
  assert.deepEqual(posted, ['Made Claim for Harborline move, Fernpoint (claim1)']);
});

test('a held test writes no records and says what it would do', async () => {
  let wrote = 0;
  registerStepHandler('record_write', async () => { wrote++; return { ok: true, values: {} }; });
  const r = await runSteps(auto([
    { id: 'u', type: 'update_record', config: { values: [{ field: 'status', value: 'Claimed', label: 'Status' }] } },
    { id: 'k', type: 'create_record', config: { object: 'claim', object_label: 'Claim', name: 'x' } },
  ]), null, { stage: 'record_created', ctx: ctxOf(fakeDb(), { holdSends: true, test: true }) });
  assert.equal(wrote, 0);
  assert.deepEqual(r.log.map(l => l.status), ['held', 'held']);
  assert.match(r.log[0].detail, /Would set Status/);
  assert.match(r.log[1].detail, /Would create a Claim/);
});

// ── GET-1213: record triggers ───────────────────────────────────────────────

test('record triggers match on the object, the field, and the optional from and to', () => {
  const changed = { kind: 'record_field_changed', object: 'lead', field: 'status', from: 'New', to: 'Invalid', entityId: 'rec1' };
  assert.equal(recordEventMatches('record_field_changed', { object: 'lead', field: 'status' }, changed), true);
  assert.equal(recordEventMatches('record_field_changed', { object: 'lead', field: 'status', to: 'invalid' }, changed), true);
  assert.equal(recordEventMatches('record_field_changed', { object: 'lead', field: 'status', to: 'Valid' }, changed), false);
  assert.equal(recordEventMatches('record_field_changed', { object: 'lead', field: 'status', from: 'New', to: 'Invalid' }, changed), true);
  assert.equal(recordEventMatches('record_field_changed', { object: 'lead', field: 'status', from: 'Open' }, changed), false);
  assert.equal(recordEventMatches('record_field_changed', { object: 'lead', field: 'source' }, changed), false);
  assert.equal(recordEventMatches('record_field_changed', { object: 'claim', field: 'status' }, changed), false);
  assert.equal(recordEventMatches('record_field_changed', { object: 'lead' }, changed), false, 'no field picked: never fires');
  // A value that did not change is not a change.
  assert.equal(recordEventMatches('record_field_changed', { object: 'lead', field: 'status' }, { ...changed, from: 'Invalid', to: 'Invalid' }), false);
  // A multi-select "to" matches when the new list holds it.
  assert.equal(recordEventMatches('record_field_changed', { object: 'lead', field: 'tags', to: 'Hot' }, { ...changed, field: 'tags', from: ['Cold'], to: ['Cold', 'Hot'] }), true);

  const created = { kind: 'record_created', object: 'lead', entityId: 'rec1' };
  assert.equal(recordEventMatches('record_created', { object: 'lead' }, created), true);
  assert.equal(recordEventMatches('record_created', { object: 'claim' }, created), false);
  assert.equal(recordEventMatches('record_created', {}, created), false);
  assert.equal(recordEventMatches('record_field_changed', { object: 'lead', field: 'status' }, created), false);
});

test('a workflow never re-triggers itself, and a chain of workflows stops', () => {
  const a = { id: 'wf1' };
  assert.equal(recordTriggerAllowed(a, { origin: null }), true);
  assert.equal(recordTriggerAllowed(a, { origin: { routineId: 'wf1', depth: 1 } }), false);
  assert.equal(recordTriggerAllowed(a, { origin: { routineId: 'wf2', depth: 1 } }), true);
  assert.equal(recordTriggerAllowed(a, { origin: { routineId: 'wf2', depth: MAX_RECORD_CHAIN } }), false);
});

test('fireRecordEvent runs every enabled workflow that listens, once, and not the one that wrote it', async () => {
  const routines = [
    { id: 'wf1', workspace_id: 'ws1', enabled: true, trigger_kind: 'record_field_changed', trigger_config: { object: 'lead', field: 'status', to: 'Invalid' }, steps: [] },
    { id: 'wf2', workspace_id: 'ws1', enabled: true, trigger_kind: 'record_field_changed', trigger_config: { object: 'lead', field: 'source' }, steps: [] },
    { id: 'wf3', workspace_id: 'ws1', enabled: true, trigger_kind: 'record_created', trigger_config: { object: 'lead' }, steps: [] },
    { id: 'wf4', workspace_id: 'ws1', enabled: true, trigger_kind: 'record_field_changed', trigger_config: { object: 'lead', field: 'status' }, steps: [] },
  ];
  const ran = [];
  const db = fakeDb({ agent_routines: routines });
  const out = await fireRecordEvent(db, 'ws1', { kind: 'record_field_changed', object: 'lead', field: 'status', from: 'New', to: 'Invalid', entityId: 'rec1', origin: { routineId: 'wf4', depth: 1 } },
    { runOne: async (_s, _w, a) => { ran.push(a.id); return true; } });
  assert.deepEqual(ran, ['wf1']);
  assert.equal(out.ran, 1);
});

test('fireRecordEvent fires on an "also" trigger too', async () => {
  const routines = [{ id: 'wf5', workspace_id: 'ws1', enabled: true, trigger_kind: 'webhook_in', trigger_config: { also: [{ kind: 'record_created', config: { object: 'lead' } }] }, steps: [] }];
  const ran = [];
  await fireRecordEvent(fakeDb({ agent_routines: routines }), 'ws1', { kind: 'record_created', object: 'lead', entityId: 'rec1' }, { runOne: async (_s, _w, a) => { ran.push(a.trigger_config.object); return true; } });
  assert.deepEqual(ran, ['lead']);
});

test('runRecordWorkflow: one run per change, with the record, its steps run on it', async () => {
  const posted = [];
  registerStepHandler('slack', async (a) => { posted.push(a.text); return { ok: true }; });
  const db = fakeDb({
    entities: [{ id: 'rec1', workspace_id: 'ws1', type: 'record', object: 'lead', status: 'active' }],
    claims: [
      { workspace_id: 'ws1', entity_id: 'rec1', property: 'name', value: 'Harborline move, Fernpoint' },
      { workspace_id: 'ws1', entity_id: 'rec1', property: 'field.status', value: 'Invalid' },
    ],
    object_definitions: [{ workspace_id: 'ws1', key: 'lead', label: 'Lead' }],
  });
  const a = { id: 'wf1', name: 'Claims', workspace_id: 'ws1', trigger_kind: 'record_field_changed', trigger_config: { object: 'lead', field: 'status' },
    steps: [{ id: 's', type: 'slack', config: { channel: '#ops', text: '{{record.name}}: {{record.status}}' } }] };
  const ok = await runRecordWorkflow(db, 'ws1', a, { kind: 'record_field_changed', object: 'lead', field: 'status', from: 'New', to: 'Invalid', entityId: 'rec1', eventId: 'obs1' });
  assert.equal(ok, true);
  assert.deepEqual(posted, ['Harborline move, Fernpoint: Invalid']);
  const run = db.inserted.find(i => i.table === 'agent_routine_runs').row;
  assert.equal(run.dedupe_key, 'wf1:record:rec1:status:obs1');
  assert.equal(run.state.trigger.kind, 'record_field_changed');
  assert.equal(run.state.trigger.record.id, 'rec1');
  assert.match(run.state.trigger.label, /Status|status/);
  const final = db.updated.filter(u => u.table === 'agent_routine_runs').at(-1).patch;
  assert.equal(final.status, 'ok');
});

test('the record as an AI step reads it, and payload variables flatten', () => {
  const text = recordContextText({ ...lead, values: { status: 'Invalid', tags: ['Hot', 'Local'] } });
  assert.match(text, /Lead: Harborline move, Fernpoint/);
  assert.match(text, /status: Invalid/);
  assert.match(text, /tags: Hot, Local/);
  const v = payloadVars({ lead: { email: 'pat@fernpoint.example', rooms: 3, tags: ['a', 'b'] }, portal: 'Portal X' });
  assert.equal(v['payload.lead.email'], 'pat@fernpoint.example');
  assert.equal(v['payload.lead.rooms'], '3');
  assert.equal(v['payload.portal'], 'Portal X');
  assert.equal(v['payload.lead.tags'], 'a, b');
  assert.match(v.payload, /pat@fernpoint\.example/);
});

// ── Review fixes ────────────────────────────────────────────────────────────

test('a parked run keeps how its AI steps write (in the loop, from the record), for after the Wait', async () => {
  const r = await runSteps(auto([
    { id: 'w', type: 'wait', config: { amount: 1, unit: 'days' } },
    { id: 'a', type: 'agent', config: { mode: 'write', prompt: 'Why?' } },
  ]), null, { stage: 'record_created', ctx: ctxOf(fakeDb(), { writeAllInLoop: true, seedData: [{ step: 0, label: 'Lead', text: 'Lead: Harborline move' }] }) });
  const ctx = runOutcome(r).state.resume.ctx;
  assert.equal(ctx.writeAllInLoop, true);
  assert.equal(ctx.seedData[0].text, 'Lead: Harborline move');
});

test('a Webhook step never posts to a workflow\'s own webhook address', async () => {
  const r = await runSteps(auto([{ id: 'h', type: 'webhook', config: { url: 'https://api.ownable.example/hooks/workflows/x/y' } }]), null, { stage: 'webhook_in', ctx: ctxOf(fakeDb()) });
  assert.equal(r.reason, 'webhook_to_workflow_address');
});

test('out of credits: a record run is logged as skipped and nothing runs', async () => {
  let posted = 0;
  registerStepHandler('slack', async () => { posted++; return { ok: true }; });
  registerStepHandler('record_credit_gate', async () => ({ allowed: false, reason: 'out_of_credits' }));
  try {
    const db = fakeDb({ entities: [{ id: 'rec1', workspace_id: 'ws1', type: 'record', object: 'lead', status: 'active' }] });
    const ok = await runRecordWorkflow(db, 'ws1', { id: 'wf1', steps: [{ id: 's', type: 'slack', config: { channel: '#x', text: 'x' } }] }, { kind: 'record_created', object: 'lead', entityId: 'rec1' });
    assert.equal(ok, false);
    assert.equal(posted, 0);
    assert.equal(db.inserted.find(i => i.table === 'agent_routine_runs').row.status, 'skipped');
  } finally {
    registerStepHandler('record_credit_gate', null);
  }
});
