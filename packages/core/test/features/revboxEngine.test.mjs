// The RevBox half of the engine review findings (GET-868), moved from
// test/automationWebhookSsrf.test.mjs in GET-910:
//   7. a RevBox job always runs on the step engine (box context, box delivery), including an
//      AI-only job and a before_meeting job, which runs with the meeting as its context.
//   pre-ship 4 (GET-858): a box webhook follows no redirect and gives up after 8s.
//
// Run: pnpm --filter @useroothq/core build && node --test packages/core/test/features/revboxEngine.test.mjs

import test from 'node:test';
import assert from 'node:assert/strict';
// Registers the engine's RevBox extension, as '@useroothq/core/features' does in the apps.
import '../../dist/features/index.js';
import { runStepsForTest as runSteps, registerStepHandler, flowRunsSteps, runScheduledFlow } from '../../dist/services/automationRun.mjs';

const doc = { id: 'd1', title: 'Won: Acme', headline: null, sections: [{ label: 'Summary', body: 'Acme signed.' }] };

test('finding 7: a RevBox job always runs its steps, an ordinary AI-only routine still does not', () => {
  const aiOnly = [{ id: 'a', type: 'agent', config: { prompt: 'x' } }];
  assert.equal(flowRunsSteps({ steps: aiOnly }), false);
  assert.equal(flowRunsSteps({ revbox_id: 'box', steps: aiOnly }), true);
  assert.equal(flowRunsSteps({ revbox_id: 'box', steps: [] }), true);
});

function database(seed = {}) {
  const tables = {
    workspace_members: [{ workspace_id: 'ws', user_id: 'owner', role: 'admin' }],
    revboxes: [{ id: 'box', workspace_id: 'ws', owner_id: 'owner', shared: true, name: 'CS', objective: 'Keep CS ahead.', blocks: [],
      delivery: [{ id: 'd-w', kind: 'webhook', target: 'https://hooks.example/cs' }] }],
    revbox_members: [], revbox_context: [], agent_routines: [], documents: [],
    ...seed,
  };
  class Query {
    constructor(table) { this.table = table; this.filters = []; }
    select() { return this; } order() { return this; } limit() { return this; } gte() { return this; } not() { return this; } is() { return this; }
    eq(k, v) { this.filters.push(r => r[k] === v); return this; }
    neq(k, v) { this.filters.push(r => r[k] !== v); return this; }
    in(k, vs) { this.filters.push(r => vs.includes(r[k])); return this; }
    insert() { return this; } update() { return this; }
    result(single) {
      const values = (tables[this.table] ??= []).filter(r => this.filters.every(f => f(r)));
      return { data: structuredClone(single ? values[0] ?? null : values), error: null };
    }
    maybeSingle() { return Promise.resolve(this.result(true)); }
    single() { return this.maybeSingle(); }
    then(ok, bad) { return Promise.resolve(this.result(false)).then(ok, bad); }
  }
  return { tables, from: t => new Query(t) };
}

test('finding 7: a before_meeting box job runs on the step engine with the meeting as its context', async () => {
  const hooks = [];
  registerStepHandler('safe_fetch', async (url, init) => { hooks.push({ url, body: JSON.parse(init.body) }); return { ok: true, status: 200 }; });
  try {
    const routine = { id: 'r1', name: 'Prep', user_id: 'owner', revbox_id: 'box', trigger_kind: 'before_meeting',
      steps: [{ id: 'box_delivery', type: 'revbox_delivery', config: {} }] };
    const meeting = { title: 'Acme renewal', when: '2026-10-15 09:00', with: 'Dana', company: 'Acme', entity_id: 'acme' };
    const row = await runScheduledFlow(database(), 'ws', routine, { runId: 'run-1', meeting, entityId: 'acme' });
    assert.equal(row.status, 'ok', row.error);
    assert.equal(hooks.length, 1);
    assert.equal(hooks[0].url, 'https://hooks.example/cs');
    assert.equal(hooks[0].body.revbox_id, 'box');
    assert.match(hooks[0].body.text, /Acme renewal/);
    assert.match(hooks[0].body.text, /Dana/);
  } finally { registerStepHandler('safe_fetch', null); }
});

test('pre-ship 4: a box webhook asks safe_fetch for no redirect and 8s', async () => {
  const seen = [];
  registerStepHandler('safe_fetch', async (url, init, opts) => { seen.push({ url, opts }); return { ok: true, status: 200 }; });
  try {
    const sb = database();
    const r = await runSteps({ id: 'r1', name: 'Box', user_id: 'owner', revbox_id: 'box', steps: [{ id: 'box_delivery', type: 'revbox_delivery', config: {} }] },
      doc, { stage: 'scheduled', ctx: { supabase: sb, workspaceId: 'ws', runId: 'run-9' } });
    assert.equal(r.failed, undefined, r.message);
    assert.deepEqual(seen.map(x => [x.url, x.opts]), [['https://hooks.example/cs', { maxRedirects: 0, timeoutMs: 8_000 }]]);
  } finally { registerStepHandler('safe_fetch', null); }
});
