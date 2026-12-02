// Routing's re-read sweep (GET-1157): calls queued from the Routing tab (a person's relationship set,
// a failed read retried) are run through the ingest they came from, and the request is cleared only
// if it is still the one taken. A workspace that may not read keeps its queue.
//
// Run: cd apps/worker && node --test tests/routingRereads.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runRoutingRereads, parseSourceRef } from '../src/workers/routingRereads.mjs';
import { alreadyReadSameText } from '../src/signals/index.mjs';

function fakeDb(rows) {
  return {
    rows,
    from() {
      const q = {
        select: () => q, not: () => q, order: () => q,
        limit: async () => ({ data: rows.filter(r => r.reread_requested_at), error: null }),
        eq(k, v) { (q.f ??= {})[k] = v; return q; },
        maybeSingle: async () => ({ data: rows.find(r => Object.entries(q.f ?? {}).every(([a, b]) => r[a] === b)) ?? null, error: null }),
        update(patch) {
          const f = {};
          const chain = { eq(k, v) { f[k] = v; if (Object.keys(f).length === 3) { for (const r of rows) if (Object.entries(f).every(([a, b]) => r[a] === b)) Object.assign(r, patch); return Promise.resolve({ error: null }); } return chain; } };
          return chain;
        },
      };
      return q;
    },
  };
}

const AT = '2026-11-04T09:00:00Z';
const queue = () => [
  { workspace_id: 'ws', source_ref: 'source://granola/n1', reread_requested_at: AT },
  { workspace_id: 'ws', source_ref: 'source://gmail/t2', reread_requested_at: AT },
  { workspace_id: 'ws', source_ref: 'source://fathom/f3', reread_requested_at: AT },
  { workspace_id: 'paused', source_ref: 'source://granola/n4', reread_requested_at: AT },
];

test('meetings go back through their note-taker, email through the thread reader; the rest are cleared', async () => {
  const db = fakeDb(queue());
  const ran = [];
  const stats = await runRoutingRereads({
    supabase: db, now: Date.parse(AT) + 60000,
    deps: {
      mayRead: async (ws) => ({ allowed: ws !== 'paused' }),
      reingest: { granola: (id) => [async (_db, ws, body) => { ran.push([ws, body.data.id]); }, { data: { id } }] },
      rereadThreadsByRef: async (_db, ws, refs) => { ran.push([ws, ...refs]); return { read: refs, missing: [] }; },
    },
  });
  assert.deepEqual(ran, [['ws', 'n1'], ['ws', 'source://gmail/t2']]);
  assert.deepEqual(db.rows.map(r => r.reread_requested_at), [null, null, null, AT], 'a paused workspace keeps its queue');
  assert.deepEqual([stats.read, stats.held], [2, 1]);
});

test('a re-read that throws stays queued, for a day at most', async () => {
  const db = fakeDb([{ workspace_id: 'ws', source_ref: 'source://granola/n1', reread_requested_at: AT }]);
  const deps = { mayRead: async () => ({ allowed: true }), reingest: { granola: () => [async () => { throw new Error('provider down'); }, {}] } };
  await runRoutingRereads({ supabase: db, now: Date.parse(AT) + 60000, deps });
  assert.equal(db.rows[0].reread_requested_at, AT);
  await runRoutingRereads({ supabase: db, now: Date.parse(AT) + 2 * 86400000, deps });
  assert.equal(db.rows[0].reread_requested_at, null);
});

test('source refs', () => {
  assert.deepEqual(parseSourceRef('source://granola/abc/def'), { tool: 'granola', id: 'abc/def' });
  assert.equal(parseSourceRef('nonsense'), null);
});

test('the same text is read again while a re-read is asked for', async () => {
  const tables = { claims: [{ id: 1 }], pipeline_events: [], call_relationships: { reread_requested_at: AT } };
  const db = { from: (t) => {
    const q = { select: () => q, eq: () => q, in: () => q, limit: async () => ({ data: tables[t], error: null }), maybeSingle: async () => ({ data: tables[t], error: null }) };
    return q;
  } };
  assert.equal(await alreadyReadSameText(db, 'ws', 'source://granola/n1', 'h'), false);
  tables.call_relationships = { reread_requested_at: null };
  assert.equal(await alreadyReadSameText(db, 'ws', 'source://granola/n1', 'h'), true);
});

test('after a re-read, what the call filed that its new groups do not allow is retired; a read that failed again retires nothing', async () => {
  const rows = [
    { workspace_id: 'ws', source_ref: 'source://granola/n1', reread_requested_at: AT, contact_ids: ['c1'], people: ['friend'], read_key: 'friend', decided_by: 'agent' },
    { workspace_id: 'ws', source_ref: 'source://granola/n2', reread_requested_at: AT, contact_ids: ['c2'], people: ['prospect'], read_key: null, read_failed: true, decided_by: 'agent' },
  ];
  const db = fakeDb(rows);
  const retired = [];
  const stats = await runRoutingRereads({
    supabase: db, now: Date.parse(AT) + 60000,
    deps: {
      mayRead: async () => ({ allowed: true }), loadGroups: async () => [],
      reingest: { granola: () => [async () => {}, {}] },
      retire: async (_db, ws, ref, args) => { retired.push([ref, args.contactIds, args.people]); return { claims: 2, about_us: 1 }; },
    },
  });
  assert.deepEqual(retired, [['source://granola/n1', ['c1'], ['friend']]]);
  assert.equal(stats.retired, 3);
});
