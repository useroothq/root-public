// GET-875: a context file marked ICP is what the scorecard is built from; without one, the notes.
import test from 'node:test';
import assert from 'node:assert/strict';
import { seedScorecardFromMemory } from '../src/lib/scorecardSeed.mjs';
import { icpScoringFromFile } from '../src/lib/icpContextFile.mjs';

const WS = '00000000-0000-0000-0000-000000000001';
// Any chain of query methods; resolves to the table's rows filtered by eq(). Writes are recorded.
function database(tables) {
  const writes = [];
  const chain = (table) => {
    const filters = []; let op = null; let value = null;
    const run = (single) => {
      if (op) { writes.push({ table, op, value }); return { data: single ? (Array.isArray(value) ? value[0] : value) : value ?? [], error: null }; }
      const rows = (tables[table] ?? []).filter(r => filters.every(([k, v]) => r[k] === undefined || r[k] === v));
      return { data: single ? rows[0] ?? null : rows, error: null };
    };
    const q = new Proxy({}, {
      get(_, prop) {
        if (prop === 'then') return (res, rej) => Promise.resolve(run(false)).then(res, rej);
        if (prop === 'maybeSingle' || prop === 'single') return () => Promise.resolve(run(true));
        if (prop === 'eq') return (k, v) => { filters.push([k, v]); return q; };
        if (['insert', 'update', 'upsert', 'delete'].includes(prop)) return (v) => { op = prop; value = v ?? null; return q; };
        return () => q;
      },
    });
    return q;
  };
  return { writes, from: chain };
}
const reply = JSON.stringify([
  { key: 'saas', label: 'B2B SaaS', weight: 5, rule: { feature: 'industry', op: 'in', value: ['software'] } },
  { key: 'size', label: '100-1000 staff', weight: 4, rule: { feature: 'employees', op: 'between', value: [100, 1000] } },
]);

test('the scorecard seed reads the ICP file, ahead of the ICP notes', async () => {
  const sb = database({
    workspaces: [{ id: WS, icp_scorer: 'root', team_id: null }],
    scorecard_signals: [],
    claims: [{ workspace_id: WS, property: 'note.1', value: { category: 'ICP', content: 'OLD ICP NOTE' } }],
    workspace_context_files: [{ id: 'f1', workspace_id: WS, kind: 'icp', title: 'ICP', body: 'FILE ICP: logistics, 200+ staff', document_id: null, visibility: 'workspace', updated_at: 't1' }],
  });
  const prompts = [];
  const out = await seedScorecardFromMemory(sb, WS, { force: true, generate: async (p) => { prompts.push(p); return reply; } });
  assert.equal(prompts.length, 1);
  assert.match(prompts[0], /\[ICP\] FILE ICP: logistics, 200\+ staff/);
  assert.equal(out.status, 'created');
});

test('without an ICP file nothing changes: no ICP context means no build', async () => {
  const sb = database({ workspaces: [{ id: WS, icp_scorer: 'root', team_id: null }], scorecard_signals: [], claims: [], workspace_context_files: [] });
  let called = false;
  const out = await seedScorecardFromMemory(sb, WS, { generate: async () => { called = true; return reply; } });
  assert.equal(out.status, 'no_icp_memory'); assert.equal(called, false);
});

test('marking never forces a rebuild; the explicit action does', async () => {
  const calls = [];
  const model = { seedScorecardFromMemory: async (_sb, _ws, opts) => { calls.push(opts); return { status: opts.force ? 'created' : 'exists', signals: [1, 2] }; } };
  assert.deepEqual(await icpScoringFromFile({}, WS, { model }), { status: 'exists', signals: 2 });
  assert.deepEqual(await icpScoringFromFile({}, WS, { rebuild: true, model }), { status: 'created', signals: 2 });
  assert.deepEqual(calls, [{ force: false }, { force: true }]);
  // An open-source build says so plainly (GET-878).
  const none = await icpScoringFromFile({}, WS, { model: null });
  assert.equal(none.status, 'not_available'); assert.match(none.message, /Root Cloud only/);
  assert.deepEqual(await icpScoringFromFile({}, WS, { model: { seedScorecardFromMemory: async () => { throw new Error('boom'); } } }), { status: 'build_failed' });
});
