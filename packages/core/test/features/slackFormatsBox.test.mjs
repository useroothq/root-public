// Box delivery to Slack (GET-858, GET-872): the destination's layout, or the delivery step's. Moved
// from test/slackFormats.test.mjs (GET-910).
//
// Run: pnpm --filter @useroothq/core build && node --test packages/core/test/features/slackFormatsBox.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runStepsForTest as runSteps, registerStepHandler } from '../../dist/services/automationRun.mjs';
import { registerAnthropicClient } from '../../dist/llm/modelDoor.mjs';


const REPORT = {
  title: 'Daily usage', period: '13 Oct 2026', source: 'HubSpot', summary: 'Pulls up 8% on the day.',
  sections: [{ heading: 'Movers', body: '• Northwind +5' }], table: { columns: ['Account', 'Pulls'], rows: [['Northwind', '12'], ['Globex', '7']] },
  flags: [{ level: 'red', text: 'Globex went quiet' }, { level: 'green', text: 'Northwind best day' }], extra: 'dropped',
};


const auto = (steps, extra = {}) => ({ id: 'r1', name: 'Daily usage', user_id: 'u1', steps, ...extra });
const seed = [{ id: 'read', step: 1, label: 'Stats', text: 'Northwind | 12\nGlobex | 7' }];

/** Run with a scripted model answer; returns what the model was asked and what Slack got. */
async function withModel(answer, fn) {
  const before = process.env.WRITING_MODEL;
  process.env.WRITING_MODEL = 'claude-haiku-4-5-20251001';
  const asks = [];
  const answers = Array.isArray(answer) ? [...answer] : null;
  registerAnthropicClient({ messages: { create: async (a) => { asks.push(a); const t = answers ? answers.shift() ?? '' : answer; return { model: 'm', stop_reason: 'end_turn', usage: {}, content: [{ type: 'text', text: t }] }; } } }, { acceptsFeature: false });
  const posts = [];
  registerStepHandler('slack', async (a) => { posts.push(a); return { ok: true }; });
  try { return await fn({ asks, posts }); } finally {
    if (before === undefined) delete process.env.WRITING_MODEL; else process.env.WRITING_MODEL = before;
    registerAnthropicClient(null);
  }
}
const sys = (a) => (typeof a.system === 'string' ? a.system : JSON.stringify(a.system));

// A RevBox job's box delivery to Slack: the destination's layout (or the delivery step's).
function boxDb(delivery) {
  const tables = {
    workspace_members: [{ workspace_id: 'ws', user_id: 'owner', role: 'admin' }],
    revboxes: [{ id: 'box', workspace_id: 'ws', owner_id: 'owner', shared: true, name: 'CS', objective: 'Keep CS ahead.', blocks: [], delivery }],
    revbox_members: [], revbox_context: [], documents: [], agent_routines: [],
  };
  class Query {
    constructor(table) { this.table = table; this.filters = []; }
    select() { return this; } order() { return this; } limit() { return this; } not() { return this; } contains() { return this; } is() { return this; }
    eq(k, v) { this.filters.push(r => r[k] === v); return this; }
    neq(k, v) { this.filters.push(r => r[k] !== v); return this; }
    in(k, vs) { this.filters.push(r => vs.includes(r[k])); return this; }
    insert(v) { this.insertValue = v; return this; }
    update() { return this; } upsert() { return this; }
    result(single) {
      let values = (tables[this.table] ??= []).filter(r => this.filters.every(f => f(r)));
      if (this.insertValue) { const row = { id: `${this.table}-x`, ...this.insertValue }; tables[this.table].push(row); values = [row]; }
      return { data: structuredClone(single ? values[0] ?? null : values), error: null };
    }
    maybeSingle() { return Promise.resolve(this.result(true)); }
    single() { return this.maybeSingle(); }
    then(ok, bad) { return Promise.resolve(this.result(false)).then(ok, bad); }
  }
  return { tables, from: t => new Query(t) };
}

test('box delivery to Slack posts the destination\'s layout; an approval layout is never used there', () => withModel(JSON.stringify(REPORT), async ({ asks, posts }) => {
  const sb = boxDb([{ id: 'd-s', kind: 'slack', target: 'C0CS', channel: 'cs', format: 'report' }, { id: 'd-a', kind: 'slack', target: 'C0AP', channel: 'ap', format: 'approval' }]);
  const r = await runSteps({ id: 'r1', name: 'Daily usage', user_id: 'owner', revbox_id: 'box', steps: [
    { id: 'summary', type: 'agent', config: { prompt: 'Summarise it.' } },
    { id: 'box_delivery', type: 'revbox_delivery', config: {} },
  ] }, null, { stage: 'scheduled', ctx: { supabase: sb, workspaceId: 'ws', runId: 'run-4', writeAllInLoop: true, seedData: seed } });
  assert.equal(r.delivered, 'revbox_delivery:2/2');
  assert.match(sys(asks[0]), /report layout/);
  assert.equal(posts[0].format, 'report');
  assert.equal(posts[0].content.title, 'Daily usage');
  assert.equal(posts[0].revboxId, 'box');
  assert.equal(posts[1].format, undefined, 'approval is not a box-delivery layout');
  assert.match(posts[1].text, /Daily usage/);
}));
