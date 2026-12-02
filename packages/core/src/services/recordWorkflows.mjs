// Workflows that run on the workspace's own records (GET-1212, GET-1213, GET-1214).
//
// THREE WAYS IN, ONE RUNNER. A record is created ("When a record is created"), one of its fields
// changes ("When a field changes", optionally from or to a value), or a webhook delivery made or
// updated it ("When a webhook arrives"). Each becomes one run of the workflow's steps with the
// record in hand: {{record.name}}, {{record.<field>}}, and the record as what an AI step reads.
//
// WHERE THEY FIRE. The API's record write paths (routes/api/fields.mjs: a new record, a renamed
// one, a value set; the webhook intake; a workflow's own Update record / Create linked record step)
// call fireRecordEvent after they write. It does not wait for the runs, so a person's edit is
// answered at once and the workflow starts a moment later.
//
// LOOPS. Every write a workflow makes carries it as the origin, with how deep in a chain it is. A
// workflow never starts on a change it made itself, and a chain of workflows starting each other
// stops at MAX_RECORD_CHAIN.
//
// WAIT. A Wait step parks the run (status `waiting` until resume_at); resumeWaitingRuns, on the
// worker's minute cron, picks it up at the step after the Wait.

import { getSupabaseClient } from '../db/client.js';
import { runFlowSteps, runOutcomeRow, ownerMaySee, stepHandler } from './automationRun.mjs';
import { triggerConfigsFor, listensToFilter } from './routineTriggers.mjs';
import { dropStoppedRoutines } from './routineGate.mjs';
import { recordContextText, fmtValue } from './recordVars.mjs';
import { ownCallStatus, dropWorkflowCall, ownCallFailure, ownCallRecheckAt } from './workflowOwnPlan.mjs';

export { recordVars, payloadVars, valueAtPath, waitMs, waitWords, recordContextText, fmtValue, MAX_WAIT_MS } from './recordVars.mjs';

export const RECORD_TRIGGERS = ['record_created', 'record_field_changed'];
/** How many workflows may start one another in a row before the chain stops. */
export const MAX_RECORD_CHAIN = 3;

const BUILTIN_LABEL = { company: 'Company', person: 'Person', deal: 'Deal' };
const unwrap = (v) => (v && typeof v === 'object' && !Array.isArray(v) && 'value' in v ? v.value : v);
const norm = (v) => String(v ?? '').trim().toLowerCase();
const asList = (v) => (Array.isArray(v) ? v : v === null || v === undefined || v === '' ? [] : [v]).map(norm);
const sameValue = (a, b) => JSON.stringify(asList(a).sort()) === JSON.stringify(asList(b).sort());

/**
 * Does this record event start a trigger with this config? Pure.
 *   record_created        { object }
 *   record_field_changed  { object, field, to?, from? }  (to / from: any case; a list field matches
 *                          "to" when the value was added, "from" when it was taken away)
 */
export function recordEventMatches(kind, cfg, event) {
  if (!event || event.kind !== kind) return false;
  if (!cfg?.object || cfg.object !== event.object) return false;
  if (kind === 'record_created') return true;
  if (kind !== 'record_field_changed') return false;
  if (!cfg.field || cfg.field !== event.field) return false;
  if (sameValue(event.from, event.to)) return false;
  const to = norm(cfg.to);
  const from = norm(cfg.from);
  if (to && !(asList(event.to).includes(to) && !(Array.isArray(event.to) && asList(event.from).includes(to)))) return false;
  if (from && !(asList(event.from).includes(from) && !(Array.isArray(event.from) && asList(event.to).includes(from)))) return false;
  return true;
}

/** The registered credit gate (the API's or the worker's), or null: fails open. */
async function creditGate(supabase, workspaceId) {
  const gate = stepHandler('record_credit_gate') ?? stepHandler('credit_gate');
  if (!gate) return null;
  return Promise.resolve(gate({ supabase, workspaceId })).catch(() => null);
}

/** The loop guard: never on a workflow's own write, never past the chain's end. Pure. */
export function recordTriggerAllowed(routine, event) {
  const o = event?.origin;
  if (!o) return true;
  if (o.routineId && o.routineId === routine?.id) return false;
  return (Number(o.depth) || 0) < MAX_RECORD_CHAIN;
}

/**
 * A record as a run reads it: { id, object, object_label, name, values, labels }, or null when it is
 * not there (or merged away). Values are the field.<key> claims, keyed by field key.
 */
export async function loadRecord(supabase, workspaceId, entityId) {
  if (!entityId) return null;
  const { data: e } = await supabase.from('entities').select('id, type, object, status')
    .eq('workspace_id', workspaceId).eq('id', entityId).maybeSingle();
  if (!e || e.status === 'merged') return null;
  const object = e.type === 'record' ? e.object : e.type;
  const { data: claims } = await supabase.from('claims').select('entity_id, property, value')
    .eq('workspace_id', workspaceId).eq('entity_id', e.id).is('invalid_at', null);
  const values = {};
  const named = {};
  for (const c of claims ?? []) {
    if (c.entity_id && c.entity_id !== e.id) continue;
    const v = unwrap(c.value);
    if (v === null || v === undefined) continue;
    if (typeof c.property === 'string' && c.property.startsWith('field.')) values[c.property.slice('field.'.length)] = v;
    else if (['name', 'first_name', 'last_name'].includes(c.property)) named[c.property] = v;
  }
  const name = e.type === 'person'
    ? ([named.first_name, named.last_name].filter(Boolean).join(' ').trim() || named.name || '')
    : (named.name ?? '');
  let label = BUILTIN_LABEL[object] ?? object;
  const labels = {};
  try {
    if (e.type === 'record') {
      const { data: o } = await supabase.from('object_definitions').select('key, label').eq('workspace_id', workspaceId).eq('key', object).maybeSingle();
      if (o?.label) label = o.label;
    }
    const { data: defs } = await supabase.from('field_definitions').select('key, label, object').eq('workspace_id', workspaceId).eq('object', object);
    for (const d of defs ?? []) if (d.object === object || d.object === undefined) labels[d.key] = d.label;
  } catch { /* labels are a nicety */ }
  return { id: e.id, object, object_label: label, name: String(name ?? ''), values, labels };
}

/** The run's trigger in words, for the run log: "Status changed to Invalid · Harborline move". Pure. */
export function recordTriggerLabel(event, record) {
  const name = record?.name || 'Untitled';
  const obj = record?.object_label ?? record?.object ?? 'record';
  if (event?.kind === 'record_created') return `New ${obj}: ${name}`;
  if (event?.kind === 'record_field_changed') {
    const f = record?.labels?.[event.field] ?? event.field;
    const to = fmtValue(event.to);
    return `${f} changed${to ? ` to ${to}` : ''} · ${name}`;
  }
  if (event?.kind === 'webhook_in') return `Webhook: ${event.created ? 'new' : 'updated'} ${obj} · ${name}`;
  return name;
}

/**
 * One event, one run of one workflow, on the record. Returns true when it ran. The run's dedupe key
 * names the record and the change, so the same change never runs a workflow twice.
 * `event`: { kind, object, entityId, field?, from?, to?, eventId?, deliveryId?, created?, at?, origin?, record? }
 */
export async function runRecordWorkflow(supabase, workspaceId, a, event, { test = false, holdSends = false, runId: given = null, onLog = null, payload = null } = {}) {
  const record = event.record ?? await loadRecord(supabase, workspaceId, event.entityId);
  if (!record) return false;
  // A personal workflow runs as its owner: on a company or a person, only one they may see.
  if (['company', 'person'].includes(record.object) && !(await ownerMaySee(supabase, workspaceId, a, record.id))) return false;
  const kind = event.kind;
  const dedupe = kind === 'webhook_in'
    ? `${a.id}:webhook:${event.deliveryId ?? Date.now()}`
    : kind === 'record_created' ? `${a.id}:record:${record.id}:created`
      : `${a.id}:record:${record.id}:${event.field}:${event.eventId ?? Date.now()}`;
  const at = event.at ?? new Date().toISOString();
  const trigger = { kind, label: recordTriggerLabel(event, record).slice(0, 200), at, source: kind === 'webhook_in' ? 'webhook' : 'ownable',
    record: { id: record.id, object: record.object, name: record.name || null } };
  const mark = test ? { test: true, ...(holdSends ? { held: true } : {}) } : {};
  // The credit gate, before anything is spent (review finding): a workspace out of credits runs
  // nothing on its own. The run is kept, skipped, so the run log says why. A Test is a person asking.
  if (!test && !given) {
    const gate = await creditGate(supabase, workspaceId);
    if (gate && gate.allowed === false) {
      await supabase.from('agent_routine_runs').insert({ workspace_id: workspaceId, routine_id: a.id, dedupe_key: dedupe, status: 'skipped',
        error: 'Not run: the workspace is out of credits', state: { trigger } }).select('id').single();
      return false;
    }
  }
  let runId = given;
  if (!runId) {
    const { data: seen } = await supabase.from('agent_routine_runs').select('id').eq('routine_id', a.id).eq('dedupe_key', dedupe).maybeSingle();
    if (seen) return false;
    const { data: run, error } = await supabase.from('agent_routine_runs').insert({
      workspace_id: workspaceId, routine_id: a.id, dedupe_key: dedupe, status: 'running', state: { ...mark, trigger },
    }).select('id').single();
    if (error || !run?.id) return false;   // another process claimed this change first
    runId = run.id;
  }
  try {
    const seed = [recordContextText(record), payload != null ? `What the webhook sent:\n${JSON.stringify(payload).slice(0, 6000)}` : '']
      .filter(Boolean).join('\n\n');
    const out = await runFlowSteps(a, null, {
      stage: kind, at,
      ctx: {
        supabase, workspaceId, entityId: ['company', 'person'].includes(record.object) ? record.id : null, dealId: null,
        record, ...(payload != null ? { payload } : {}), chainDepth: Number(event.origin?.depth) || 0,
        runId, onLog, writeAllInLoop: true, seedData: [{ step: 0, label: record.object_label ?? 'Record', text: seed }],
        ...(holdSends ? { holdSends: true } : {}), ...(test ? { test: true } : {}),
      },
    });
    const row = runOutcomeRow(out);
    await supabase.from('agent_routine_runs').update({ ...row, state: { ...(row.state ?? {}), ...mark, trigger } }).eq('id', runId);
    if (!test) await supabase.from('agent_routines').update({ last_run_at: new Date().toISOString() }).eq('id', a.id);
    return true;
  } catch (err) {
    await supabase.from('agent_routine_runs').update({ status: 'error', error: String(err?.message ?? err).slice(0, 500) }).eq('id', runId);
    console.error(`[record-workflow] ${a.id} failed:`, err?.message ?? err);
    return false;
  }
}

/**
 * A record was created or a field changed: run every enabled workflow of the workspace that starts
 * on it (its main trigger or an `also`), once each. Returns { ran }. Never throws.
 */
export async function fireRecordEvent(supabase, workspaceId, event, { runOne = runRecordWorkflow } = {}) {
  try {
    if (!workspaceId || !RECORD_TRIGGERS.includes(event?.kind) || !event.object || !event.entityId) return { ran: 0 };
    const { data, error } = await supabase.from('agent_routines').select('*')
      .eq('workspace_id', workspaceId).eq('enabled', true).or(listensToFilter(event.kind));
    if (error || !data?.length) return { ran: 0 };
    const routines = await dropStoppedRoutines(supabase, data.filter(r => r.workspace_id === workspaceId && r.enabled !== false));
    let ran = 0;
    for (const a of routines) {
      if (!recordTriggerAllowed(a, event)) continue;
      const cfg = triggerConfigsFor(a, event.kind).find(c => recordEventMatches(event.kind, c, event));
      if (!cfg) continue;
      try { if (await runOne(supabase, workspaceId, { ...a, trigger_config: cfg }, event)) ran++; }
      catch (e) { console.error(`[record-workflow] ${a.id}:`, e?.message ?? e); }
    }
    return { ran };
  } catch (e) {
    console.error('[record-workflow] fire failed:', e?.message ?? e);
    return { ran: 0 };
  }
}

/** The newest records a test can run on: for "a record is created", the newest of the object. */
export async function recordTestTrigger(supabase, workspaceId, a) {
  const cfg = a.trigger_config ?? {};
  if (!cfg.object) return null;
  const builtin = ['company', 'person', 'deal'].includes(cfg.object);
  let q = supabase.from('entities').select('id, created_at').eq('workspace_id', workspaceId).eq('status', 'active');
  q = builtin ? q.eq('type', cfg.object) : q.eq('type', 'record').eq('object', cfg.object);
  const { data } = await q.order('created_at', { ascending: false }).limit(1);
  const e = data?.[0];
  if (!e) return null;
  const record = await loadRecord(supabase, workspaceId, e.id);
  if (!record) return null;
  if (a.trigger_kind === 'record_field_changed') {
    const now = record.values?.[cfg.field] ?? null;
    return { kind: 'record_field_changed', object: record.object, entityId: record.id, field: cfg.field, from: cfg.from || null, to: cfg.to || now, record };
  }
  return { kind: 'record_created', object: record.object, entityId: record.id, record };
}

/**
 * The runs whose Wait is over, picked up at the step after it (GET-1214). Each run is claimed
 * (waiting → running) before it goes on, so two workers never run it twice. Returns { resumed }.
 */
export async function resumeWaitingRuns({ supabase = getSupabaseClient(), now = Date.now(), limit = 50, runSteps = runFlowSteps } = {}) {
  const nowIso = new Date(now).toISOString();
  const { data, error } = await supabase.from('agent_routine_runs').select('*')
    .eq('status', 'waiting').lte('resume_at', nowIso).order('resume_at', { ascending: true }).limit(limit);
  if (error) { console.warn('[wait] read failed:', error.message); return { resumed: 0 }; }
  let resumed = 0;
  for (const run of data ?? []) {
    const until = Date.parse(run.resume_at ?? run.state?.wait_until ?? '');
    if (!Number.isFinite(until) || until > now) continue;
    // Waiting on the owner's Claude or Codex (GET-1374): the answer moved resume_at up, or the day is up.
    const ownCall = run.state?.own_call ?? null;
    let ownAnswer = null;
    if (ownCall) {
      const st = await ownCallStatus(supabase, ownCall, { now });
      if (st.state === 'pending') {
        // Not answered yet: it looks again in a few minutes (the answer wakes it sooner), never past the timeout.
        await supabase.from('agent_routine_runs').update({ resume_at: ownCallRecheckAt(ownCall, now) }).eq('id', run.id).eq('status', 'waiting');
        continue;
      }
      if (st.state !== 'answered') {
        const { data: failed } = await supabase.from('agent_routine_runs').update({
          status: 'error', resume_at: null, error: ownCallFailure(st.state, st.error),
          step_log: (Array.isArray(run.step_log) ? run.step_log : []).map(x => (x?.own_call && x.status === 'waiting' ? { ...x, status: 'failed', detail: ownCallFailure(st.state, st.error) } : x)),
        }).eq('id', run.id).eq('status', 'waiting').select('id');
        if (failed?.length) await dropWorkflowCall(supabase, ownCall.id);
        continue;
      }
      ownAnswer = { ...st.answer, index: ownCall.index };
    }
    // Out of credits: it waits another hour rather than spend what the workspace does not have.
    // An answer from the owner's own plan spent none, so it goes on.
    const gate = ownAnswer ? null : await creditGate(supabase, run.workspace_id);
    if (gate && gate.allowed === false) {
      await supabase.from('agent_routine_runs').update({ resume_at: new Date(now + 3_600_000).toISOString() }).eq('id', run.id).eq('status', 'waiting');
      continue;
    }
    const { data: claimed } = await supabase.from('agent_routine_runs').update({ status: 'running', resume_at: null })
      .eq('id', run.id).eq('status', 'waiting').select('id');
    if (!claimed?.length) continue;
    const { wait_until: _w, resume: res = {}, own_call: _o, ...kept } = run.state ?? {};
    // The step that waited on the runner runs again with its answer and writes its own line.
    const log = (Array.isArray(run.step_log) ? run.step_log : []).filter(x => !(x?.own_call && x.status === 'waiting')).map(x => (x?.type === 'wait' && x.status === 'waiting'
      ? { ...x, status: 'ok', detail: String(x.detail ?? '').replace(/^Waits/, 'Waited').replace(/, until .*$/, '') } : x));
    try {
      const { data: a } = await supabase.from('agent_routines').select('*').eq('id', run.routine_id).maybeSingle();
      if (!a || a.enabled === false) {
        await supabase.from('agent_routine_runs').update({ status: 'ok', error: 'Stopped while it waited: the workflow was turned off', step_log: log, state: kept }).eq('id', run.id);
        if (ownCall) await dropWorkflowCall(supabase, ownCall.id);
        continue;
      }
      const ws = run.workspace_id ?? a.workspace_id;
      const docId = res.docId ?? run.document_id ?? null;
      const { data: doc } = docId ? await supabase.from('documents').select('*').eq('id', docId).maybeSingle() : { data: null };
      // The record as it is now, not as it was when the run parked.
      const fresh = res.ctx?.record?.id ? await loadRecord(supabase, ws, res.ctx.record.id).catch(() => null) : null;
      const ctx = { ...(res.ctx ?? {}), ...(fresh ? { record: fresh } : {}), supabase, workspaceId: ws, runId: run.id };
      const out = await runSteps({ ...a, steps: res.steps ?? a.steps }, doc ?? null, { stage: res.stage ?? null, at: res.at ?? null, ctx },
        { startAt: run.step_index ?? 0, decisions: {}, inputs: null,
          ...(Array.isArray(res.stepData) ? { stepData: res.stepData } : {}), ...(res.extraVars ? { extraVars: res.extraVars } : {}),
          ...(ownAnswer ? { ownAnswer } : {}) });
      const row = runOutcomeRow(out);
      // The step's document, as an event's run keeps its first one.
      const firstDoc = ownAnswer && !run.document_id ? (out.log ?? []).find(l => l?.type === 'agent' && l.document_id)?.document_id ?? null : null;
      await supabase.from('agent_routine_runs').update({ ...row, state: { ...kept, ...(row.state ?? {}) }, step_log: [...log, ...(out.log ?? [])], ...(firstDoc ? { document_id: firstDoc } : {}) }).eq('id', run.id);
      if (ownCall) await dropWorkflowCall(supabase, ownCall.id);
      resumed++;
    } catch (err) {
      await supabase.from('agent_routine_runs').update({ status: 'error', error: String(err?.message ?? err).slice(0, 500), step_log: log }).eq('id', run.id);
      if (ownCall) await dropWorkflowCall(supabase, ownCall.id);
      console.error(`[wait] run ${run.id} failed:`, err?.message ?? err);
    }
  }
  return { resumed };
}

/**
 * A Test of a workflow on records (GET-1212, GET-1213): "a record is created" / "a field changes" on
 * the object's newest record; "a webhook arrives" on the record its last delivery made, with what that
 * delivery sent. Starts the run and returns at once, like startTestRun. -> { ok, run_id, trigger } | { ok: false, error, message }
 */
export async function startRecordTestRun(supabase, workspaceId, a, { holdSends = false, startedByKey = null, runOne = runRecordWorkflow } = {}) {
  const kind = a.trigger_kind;
  let event = null;
  let payload = null;
  let cfg = a.trigger_config ?? {};
  if (kind === 'webhook_in') {
    cfg = triggerConfigsFor(a, 'webhook_in')[0] ?? {};
    const { data } = await supabase.from('workflow_webhook_deliveries').select('*').eq('workspace_id', workspaceId).eq('routine_id', a.id)
      .eq('status', 'ok').order('received_at', { ascending: false }).limit(1);
    const d = data?.[0];
    if (!d?.record_id) return { ok: false, error: 'no_trigger', message: "Send a test POST to this workflow's address first." };
    const record = await loadRecord(supabase, workspaceId, d.record_id);
    if (!record) return { ok: false, error: 'no_trigger', message: "The record the last delivery made isn't there any more." };
    event = { kind, object: record.object, entityId: record.id, created: !!d.created, deliveryId: `test:${Date.now()}`, record };
    payload = d.payload ?? null;
  } else {
    event = await recordTestTrigger(supabase, workspaceId, a);
    if (!event) return { ok: false, error: 'no_trigger', message: cfg.object ? 'This object has no records yet.' : 'Pick the object first.' };
    event = { ...event, eventId: `test:${Date.now()}` };
  }
  const trigger = { kind, label: recordTriggerLabel(event, event.record).slice(0, 200), at: new Date().toISOString(), source: kind === 'webhook_in' ? 'webhook' : 'ownable',
    record: { id: event.record.id, object: event.record.object, name: event.record.name || null } };
  const mark = holdSends ? { test: true, held: true } : { test: true };
  const { data: run, error } = await supabase.from('agent_routine_runs').insert({
    workspace_id: workspaceId, routine_id: a.id, dedupe_key: `test:${a.id}:${Date.now()}`, status: 'running',
    ...(startedByKey ? { started_by_key: startedByKey } : {}), state: { ...mark, trigger },
  }).select('id').single();
  if (error || !run?.id) return { ok: false, error: 'run_not_created', message: error?.message ?? 'The run was not created.' };
  // Progress lands in order, so a late write never cuts the log's tail (GET-879).
  let queue = Promise.resolve();
  const save = (patch) => (queue = queue.then(() => supabase.from('agent_routine_runs').update(patch).eq('id', run.id)).then(() => null, () => null));
  Promise.resolve(runOne(supabase, workspaceId, { ...a, trigger_config: cfg }, event, { test: true, holdSends, runId: run.id, payload, onLog: (log) => save({ step_log: log }) }))
    .catch(err => console.error('[record test run]', err?.message ?? err));
  return { ok: true, run_id: run.id, trigger: { kind, label: trigger.label, at: trigger.at, source: trigger.source } };
}
