// A workflow's AI steps on the customer's own Claude or Codex (GET-1374).
//
//   - an AI step on own plan queues its call for the owner's runner and the run parks (waiting, own_call)
//   - the runner's answer resumes the run AT that step: the answer is its output, the steps after it run
//   - no answer in 24 hours: the run fails, saying how to start the runner
//   - the context pack stays within its limits
//
// Run: pnpm --filter @useroothq/core build && node --test packages/core/test/workflowOwnPlan.test.mjs

import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { runStepsForTest as runSteps, registerStepHandler, runOutcomeForTest as runOutcome } from '../dist/services/automationRun.mjs';
import { resumeWaitingRuns } from '../dist/services/recordWorkflows.mjs';
import {
  fitContextPack, contextPackSpec, sinceOf, aiSourceOf, effectiveAiSource, ownAsk, runnerRequest, isAwaitingRunner,
  CONTEXT_PACK_CHARS, CONTEXT_ITEM_CHARS, CONTEXT_MAX_DEALS, OWN_CALL_TIMEOUT_MS, OWN_CALL_RECHECK_MS,
} from '../dist/services/workflowOwnPlan.mjs';

const auto = (steps, extra = {}) => ({ id: 'wf1', name: 'Weekly digest', user_id: 'u1', steps, ...extra });

function fakeDb(tables = {}) {
  const inserted = [];
  const updated = [];
  const deleted = [];
  const db = {
    inserted, updated, deleted, tables,
    from(table) {
      let row = null;
      let patch = null;
      const filters = [];
      const rows = () => (tables[table] ?? []).filter(r => filters.every(f => f(r)));
      const q = {
        select: () => q, order: () => q, limit: () => q, or: () => q, like: () => q, not: () => q, range: () => q,
        eq: (k, v) => { filters.push(r => !(k in r) || r[k] === v); return q; },
        in: (k, vs) => { filters.push(r => !(k in r) || vs.includes(r[k])); return q; },
        is: () => q, lte: () => q, gte: () => q, lt: () => q, neq: () => q,
        update: (p) => { patch = p; updated.push({ table, patch: p }); return q; },
        delete: () => { deleted.push({ table, filters }); return q; },
        upsert: (r) => { row = r; return q; },
        insert: (r) => { row = { id: `${table}-${inserted.length + 1}`, ...r }; inserted.push({ table, row }); return q; },
        single: async () => ({ data: row ?? rows()[0] ?? null, error: null }),
        maybeSingle: async () => ({ data: patch ? null : (row ?? rows()[0] ?? null), error: null }),
        then: (ok, bad) => Promise.resolve({ data: row ? [row] : rows(), error: null }).then(ok, bad),
      };
      return q;
    },
  };
  return db;
}

const DIGEST = [
  { id: 'a', type: 'agent', config: { mode: 'write', prompt: 'Group why we lost into themes.' } },
  { id: 's', type: 'slack', config: { channel: '#sales', text: '{{steps.a.output}}' } },
];
const ctxOf = (db, extra = {}) => ({ supabase: db, workspaceId: 'ws1', entityId: null, runId: 'run1', writeAllInLoop: true,
  seedData: [{ step: 0, label: 'Deals', text: 'Lost: Acme (price). Lost: Birch (timing).' }], ...extra });

afterEach(() => {
  registerStepHandler('workflow_ai_source', undefined);
  registerStepHandler('slack', undefined);
});

test('an AI step on own plan queues its call for the owner and the run parks at that step', async () => {
  registerStepHandler('workflow_ai_source', () => 'own_plan');
  const posted = [];
  registerStepHandler('slack', async (a) => { posted.push(a.text); return { ok: true }; });
  const db = fakeDb();
  const before = Date.now();
  const r = await runSteps(auto(DIGEST), null, { stage: 'scheduled', ctx: ctxOf(db) });

  assert.equal(r.waiting, true);
  assert.equal(r.index, 0, 'parked at the AI step itself');
  assert.deepEqual(posted, [], 'nothing after it ran');
  const call = db.inserted.find(i => i.table === 'own_model_calls')?.row;
  assert.ok(call, 'a call was queued');
  assert.equal(call.owner_user_id, 'u1');
  assert.equal(call.automation_run_id, 'run1');
  assert.equal(call.job_id, null);
  assert.match(call.request.system, /Group why we lost into themes/);
  assert.match(call.request.messages[0].content, /Acme \(price\)/, 'the data it reads is in the prompt');
  assert.equal(typeof call.request.messages[0].content, 'string');

  const row = runOutcome(r);
  assert.equal(row.status, 'waiting');
  assert.equal(row.state.own_call.id, call.id);
  assert.equal(row.state.own_call.index, 0);
  assert.ok(Date.parse(row.state.own_call.timeout_at) >= before + OWN_CALL_TIMEOUT_MS - 1000, 'it waits up to a day');
  assert.ok(Date.parse(row.resume_at) <= Date.now() + OWN_CALL_RECHECK_MS, 'and looks again within minutes, in case the answer came first');
  assert.deepEqual(row.step_log.map(l => [l.type, l.status, l.detail]), [['agent', 'waiting', 'Waiting for your Claude or Codex']]);
  assert.equal(row.step_log[0].own_call, true);
});

test('a workflow with no owner fails its AI step instead of waiting on no one', async () => {
  registerStepHandler('workflow_ai_source', () => 'own_plan');
  const r = await runSteps(auto(DIGEST, { user_id: null }), null, { stage: 'scheduled', ctx: ctxOf(fakeDb()) });
  assert.equal(r.failed, true);
  assert.equal(r.reason, 'own_plan_no_owner');
});

async function parkedRun(steps = DIGEST) {
  registerStepHandler('workflow_ai_source', () => 'own_plan');
  const r = await runSteps(auto(steps), null, { stage: 'scheduled', ctx: ctxOf(fakeDb()) });
  return runOutcome(r);
}

test('the answer resumes the run at the AI step: its words are the output and the steps after it run', async () => {
  const row = await parkedRun();
  const posted = [];
  registerStepHandler('slack', async (a) => { posted.push(a.text); return { ok: true }; });
  const db = fakeDb({
    agent_routine_runs: [{ id: 'run1', workspace_id: 'ws1', routine_id: 'wf1', status: 'waiting', step_index: row.step_index, resume_at: new Date(Date.now() - 1000).toISOString(), state: row.state, step_log: row.step_log }],
    agent_routines: [{ ...auto(DIGEST), workspace_id: 'ws1', enabled: true }],
    own_model_calls: [{ id: row.state.own_call.id, status: 'done', answer: 'Price came up in 2 of 2 losses.', model: 'claude-haiku-5-5', usage: { input_tokens: 10 } }],
  });
  const out = await resumeWaitingRuns({ supabase: db, now: Date.now() });
  assert.equal(out.resumed, 1);
  assert.deepEqual(posted, ['Price came up in 2 of 2 losses.']);
  const final = db.updated.filter(u => u.table === 'agent_routine_runs').at(-1).patch;
  assert.equal(final.status, 'ok');
  assert.deepEqual(final.step_log.map(l => [l.type, l.status]), [['agent', 'ok'], ['slack', 'ok']], 'the waiting line is replaced, not kept');
  assert.equal(final.state.own_call, undefined);
  assert.ok(db.deleted.some(d => d.table === 'own_model_calls'), 'the call row (other people\'s words) is removed');
});

test('a call not answered yet goes back to waiting, looking again in a few minutes and never past its timeout', async () => {
  const row = await parkedRun();
  const db = fakeDb({
    agent_routine_runs: [{ id: 'run1', workspace_id: 'ws1', routine_id: 'wf1', status: 'waiting', step_index: 0, resume_at: new Date(Date.now() - 1000).toISOString(), state: row.state, step_log: row.step_log }],
    own_model_calls: [{ id: row.state.own_call.id, status: 'leased' }],
  });
  const now = Date.now();
  const out = await resumeWaitingRuns({ supabase: db, now });
  assert.equal(out.resumed, 0);
  const patch = db.updated.filter(u => u.table === 'agent_routine_runs').at(-1).patch;
  assert.deepEqual(patch, { resume_at: new Date(now + OWN_CALL_RECHECK_MS).toISOString() });
  // A minute before the timeout, it looks next at the timeout.
  const late = Date.parse(row.state.own_call.timeout_at) - 60_000;
  await resumeWaitingRuns({ supabase: db, now: late });
  assert.deepEqual(db.updated.filter(u => u.table === 'agent_routine_runs').at(-1).patch, { resume_at: row.state.own_call.timeout_at });
});

test('no answer in 24 hours: the run fails and says how to start the runner', async () => {
  const row = await parkedRun();
  const later = Date.parse(row.state.own_call.timeout_at) + 60_000;
  const db = fakeDb({
    agent_routine_runs: [{ id: 'run1', workspace_id: 'ws1', routine_id: 'wf1', status: 'waiting', step_index: 0, resume_at: row.resume_at, state: row.state, step_log: row.step_log }],
    own_model_calls: [{ id: row.state.own_call.id, status: 'pending' }],
  });
  const out = await resumeWaitingRuns({ supabase: db, now: later });
  assert.equal(out.resumed, 0);
  const patch = db.updated.filter(u => u.table === 'agent_routine_runs').at(-1).patch;
  assert.equal(patch.status, 'error');
  assert.match(patch.error, /24 hours/);
  assert.match(patch.error, /root runner install/);
  assert.equal(patch.step_log[0].status, 'failed');
  assert.ok(db.deleted.some(d => d.table === 'own_model_calls'));
});

test("the runner's error fails the run with its reason", async () => {
  const row = await parkedRun();
  const db = fakeDb({
    agent_routine_runs: [{ id: 'run1', workspace_id: 'ws1', routine_id: 'wf1', status: 'waiting', step_index: 0, resume_at: new Date(Date.now() - 1000).toISOString(), state: row.state, step_log: row.step_log }],
    own_model_calls: [{ id: row.state.own_call.id, status: 'failed', error: 'claude exited 1' }],
  });
  await resumeWaitingRuns({ supabase: db, now: Date.now() });
  const patch = db.updated.filter(u => u.table === 'agent_routine_runs').at(-1).patch;
  assert.equal(patch.status, 'error');
  assert.match(patch.error, /claude exited 1/);
});

test('the context pack stays within its limits, items cut and the rest left out with a count', () => {
  const big = 'x'.repeat(CONTEXT_ITEM_CHARS * 3);
  const parts = [{ label: 'Closed deals', items: Array.from({ length: 40 }, () => big) }];
  const text = fitContextPack(parts);
  assert.ok(text.length <= CONTEXT_PACK_CHARS + 80, `pack is ${text.length} chars`);
  assert.match(text, /^## Closed deals/);
  assert.match(text, /…\(cut to fit\)/);
  assert.match(text, /\(\d+ more left out to keep this short\.\)$/);
  assert.equal(fitContextPack([{ label: 'Empty', items: [] }]), null);
  assert.equal(fitContextPack([{ label: 'Small', items: ['one', 'two'] }]), '## Small\n\none\n\ntwo');
  // A tighter budget holds too.
  assert.ok(fitContextPack(parts, { maxChars: 5000, itemChars: 1000 }).length <= 5080);
});

test('the context spec: what a step may ask for, cleaned', () => {
  assert.equal(contextPackSpec(null), null);
  assert.equal(contextPackSpec({ deal: false, people: false }), null, 'the part toggles are not a pack');
  assert.deepEqual(contextPackSpec({ closed_deals: { since: 'quarter' } }), { closed_deals: { since: 'quarter', outcome: 'both', limit: 10 } });
  assert.deepEqual(contextPackSpec({ closed_deals: { outcome: 'lost', limit: 500 } }).closed_deals, { since: 'quarter', outcome: 'lost', limit: CONTEXT_MAX_DEALS });
  assert.deepEqual(contextPackSpec({ account: '{{trigger.account_id}}' }), { account: '{{trigger.account_id}}' });
  const now = Date.parse('2026-11-16T00:00:00Z');
  assert.equal(sinceOf('quarter', now).slice(0, 10), '2026-08-16');
  assert.equal(sinceOf('30d', now).slice(0, 10), '2026-10-17');
  assert.equal(sinceOf('2026-01-01', now).slice(0, 10), '2026-01-01');
});

test('own plan is the default; ask answers from the runner, or throws to park', async () => {
  assert.equal(aiSourceOf(undefined), 'own_plan');
  assert.equal(aiSourceOf('credits'), 'credits');
  assert.equal(aiSourceOf('nonsense'), 'own_plan');
  const msg = await ownAsk({ answer: 'hi', model: 'm' })({ system: 's', messages: [{ role: 'user', content: 'q' }] });
  assert.equal(msg.content[0].text, 'hi');
  assert.equal(msg.own_plan, true, 'marked so it is not metered');
  await assert.rejects(ownAsk(null)({ feature: 'f', system: [{ type: 'text', text: 'a' }, 'b'], messages: [{ role: 'user', content: [{ type: 'text', text: 'q' }] }] }), (err) => {
    assert.ok(isAwaitingRunner(err));
    assert.deepEqual(err.request, runnerRequest({ feature: 'f', system: 'a\n\nb', messages: [{ role: 'user', content: 'q' }] }));
    assert.equal(err.request.system, 'a\n\nb');
    assert.equal(err.request.messages[0].content, 'q');
    return true;
  });
});

test('closed_deals packs each deal with its stated reason and its account, on the server', async () => {
  const { buildContextPack } = await import('../dist/services/automationRun.mjs');
  const db = fakeDb({
    deal_outcomes: [{ workspace_id: 'ws1', entity_id: 'co1', outcome: 'lost', closed_at: '2026-10-20T00:00:00Z', deal_id: 'd1' }],
    companies: [{ id: 'co1', name: 'Acme Freight', domain: 'acme.example' }],
    claims: [
      { workspace_id: 'ws1', entity_id: 'd1', property: 'name', value: { value: 'Acme renewal' } },
      { workspace_id: 'ws1', entity_id: 'd1', property: 'lost_reason_stated', value: { value: 'Price' } },
    ],
  });
  const text = await buildContextPack(db, 'ws1', contextPackSpec({ closed_deals: { since: '2026-01-01', outcome: 'lost' } }), { now: Date.parse('2026-11-16T00:00:00Z') });
  assert.match(text, /^## Closed deals since 2026-01-01/);
  assert.match(text, /Lost on 2026-10-20: Acme renewal/);
  assert.match(text, /Stated reason: lost reason stated: Price/);
  assert.match(text, /Account: Acme Freight \(acme\.example\)/);
  assert.ok(text.length <= CONTEXT_PACK_CHARS + 80);
  // Won only: this lost deal is not in it.
  const won = await buildContextPack(db, 'ws1', contextPackSpec({ closed_deals: { since: '2026-01-01', outcome: 'won' } }), { now: Date.parse('2026-11-16T00:00:00Z') });
  assert.match(won, /None closed in this period/);
});

test('own plan needs a runner: a workspace that never connected one runs on our models (GET-1470)', () => {
  assert.equal(effectiveAiSource('own_plan', false), 'credits');
  assert.equal(effectiveAiSource('own_plan', true), 'own_plan');
  assert.equal(effectiveAiSource('credits', true), 'credits');
});
