// What a workflow run costs (GET-1446): an estimate before it goes live, and a cap on each run.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { aiStepCount, workflowEstimate, runSpentUsd } from '../dist/services/workflowCost.mjs';
import { runStepsForTest as runSteps, describeStop } from '../dist/services/automationRun.mjs';

// Enough of the client for these reads: eq / like / order / limit, and nothing written matters.
function fakeDb(tables) {
  return {
    from(name) {
      const filters = [];
      const q = {
        select: () => q, order: () => q, limit: () => q, in: () => q, is: () => q, not: () => q, gte: () => q, or: () => q,
        eq: (k, v) => { filters.push((r) => !(k in r) || r[k] === v); return q; },
        like: (k, pat) => { const pre = pat.replace(/%$/, ''); filters.push((r) => String(r[k] ?? '').startsWith(pre)); return q; },
        insert: () => q, update: () => q, upsert: () => q,
        maybeSingle: async () => ({ data: null, error: null }),
        single: async () => ({ data: null, error: null }),
        then: (ok) => Promise.resolve({ data: (tables[name] ?? []).filter((r) => filters.every((f) => f(r))), error: null }).then(ok),
      };
      return q;
    },
  };
}

const RUN = '11111111-1111-1111-1111-111111111111';

test('AI steps are what a run spends on', () => {
  assert.equal(aiStepCount({ steps: [{ type: 'agent' }, { type: 'slack' }, { type: 'agent' }] }), 2);
  assert.equal(aiStepCount({ steps: [], prompt: 'Summarise' }), 1);
  assert.equal(aiStepCount({ steps: [{ type: 'webhook' }] }), 0);
});

test('a run\'s usage is its rows at 5x; a run on the owner\'s own plan is 0', async () => {
  const db = fakeDb({ llm_usage: [
    { workspace_id: 'ws', request_id: `automation-run:${RUN}:step:1`, cost_usd: 0.02, model: 'kimi-k2' },
    { workspace_id: 'ws', request_id: `automation-run:${RUN}:step:2`, cost_usd: 0.5, model: 'own-model' },
    { workspace_id: 'ws', request_id: 'automation-run:other:step:1', cost_usd: 9, model: 'kimi-k2' },
  ] });
  assert.equal(await runSpentUsd(db, 'ws', RUN), 0.1);
});

test('the estimate: past runs when there are some, else the AI steps; the cap follows', async () => {
  const fresh = await workflowEstimate(fakeDb({}), 'ws', { id: 'wf', steps: [{ type: 'agent' }, { type: 'agent' }] });
  assert.deepEqual(fresh, { estimateUsd: 0.5, capUsd: 2.5, basis: 'steps', runs: 0 });
  const db = fakeDb({
    agent_routine_runs: [{ id: 'r1', workspace_id: 'ws', routine_id: 'wf', status: 'ok' }, { id: 'r2', workspace_id: 'ws', routine_id: 'wf', status: 'ok' }, { id: 'r3', workspace_id: 'ws', routine_id: 'wf', status: 'ok' }],
    llm_usage: [
      { workspace_id: 'ws', request_id: 'automation-run:r1:step:1', cost_usd: 0.1, model: 'm' },
      { workspace_id: 'ws', request_id: 'automation-run:r2:step:1', cost_usd: 0.3, model: 'm' },
    ],
  });
  const seen = await workflowEstimate(db, 'ws', { id: 'wf', steps: [{ type: 'agent' }], run_cap_usd: 5 });
  assert.equal(seen.basis, 'history');
  assert.equal(seen.estimateUsd, 1, 'r3 spent nothing (own plan) and is left out of the average');
  assert.equal(seen.capUsd, 5, 'the workflow\'s own cap wins');
});

test('a run past its cap stops before its next AI step', async () => {
  const db = fakeDb({ llm_usage: [{ workspace_id: 'ws', request_id: `automation-run:${RUN}:step:1`, cost_usd: 0.2, model: 'kimi-k2' }] });
  const automation = { id: 'wf', name: 'Cap test', workspace_id: 'ws', run_cap_usd: 0.5,
    steps: [{ id: 'a', type: 'agent', config: { prompt: 'One' } }, { id: 'b', type: 'agent', config: { prompt: 'Two' } }] };
  const doc = { id: null, title: 'T', headline: 'H', sections: [{ heading: 'x', body: 'y' }] };
  const out = await runSteps(automation, doc, { ctx: { supabase: db, workspaceId: 'ws', runId: RUN, aiSource: 'credits' } });
  assert.equal(out.reason, 'run_cap_reached');
  assert.match(describeStop({ type: 'agent' }, 1, 'run_cap_reached'), /cost cap/);
});

test('a run on the owner\'s own plan is never capped', async () => {
  const db = fakeDb({ llm_usage: [{ workspace_id: 'ws', request_id: `automation-run:${RUN}:step:1`, cost_usd: 5, model: 'kimi-k2' }] });
  const automation = { id: 'wf', name: 'Own plan', workspace_id: 'ws', run_cap_usd: 0.5,
    steps: [{ id: 'a', type: 'agent', config: { prompt: 'One' } }, { id: 'b', type: 'webhook', config: { url: 'https://93.184.216.34/x' } }] };
  const doc = { id: null, title: 'T', headline: 'H', sections: [] };
  const out = await runSteps(automation, doc, { ctx: { supabase: db, workspaceId: 'ws', runId: RUN, aiSource: 'own_plan' } }).catch((e) => ({ reason: `threw: ${e.message}` }));
  assert.notEqual(out?.reason, 'run_cap_reached');
});
