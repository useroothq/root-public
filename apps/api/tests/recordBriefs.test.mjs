// The Brief tab's written briefs as a viewer gets them (GET-1800): a brief whose facts the viewer
// cannot all read keeps its title and loses its text; a brief the facts call for but nobody has
// written yet comes back as "writing"; and a page load asks for a rewrite instead of waiting on one.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { recordBriefsFor, factLinksAmong } from '../src/lib/recordBriefs.mjs';

function fakeDb(tables) {
  const q = (rows) => {
    const api = {
      select: () => api, eq: () => api, in: () => api, limit: () => api, is: () => api, or: () => api,
      maybeSingle: async () => ({ data: rows[0] ?? null, error: null }),
      then: (res, rej) => Promise.resolve({ data: rows, error: null }).then(res, rej),
    };
    return api;
  };
  return { from: (t) => q(tables[t] ?? []) };
}

const note = (id, content) => ({ id, content, category: 'pain', intel: true, created_at: '2026-11-20T10:00:00Z', metadata: {} });
const topics = [{ label: 'Security Review', kind: 'blocker', summary: '', facts: [['f-a'], ['f-b']] }];

test('the brief comes back; hidden facts hide the text; a rewrite is asked for', async () => {
  const db = fakeDb({
    intel_topics: [{ topics, fact_hash: 'x' }],
    record_briefs: [
      { key: 'where_it_stands', title: 'Where it stands', question: 'q', body: 'All good [[f:f-a]]', fact_ids: ['f-a', 'f-b', 'f-c'], status: 'ok', entities: { a: 1 }, refreshed_at: '2026-12-04T00:00:00Z' },
    ],
  });
  let asked = 0;
  const base = { object: 'company', name: 'Harborline', loadNotes: async () => [], loadEntities: async () => [], schedule: () => { asked += 1; } };

  const all = await recordBriefsFor(db, 'ws', 'e1', { ...base, visibleNotes: [note('f-a', 'a'), note('f-b', 'b'), note('f-c', 'c')] });
  // One brief per record (GET-1811): the topic no longer gets a brief of its own.
  assert.deepEqual(all.map(b => [b.key, b.status]), [['where_it_stands', 'ok']]);
  assert.equal(all[0].body, 'All good [[f:f-a]]');
  assert.equal(asked, 1);

  const some = await recordBriefsFor(db, 'ws', 'e1', { ...base, visibleNotes: [note('f-a', 'a'), note('f-b', 'b')] });
  assert.equal(some[0].status, 'restricted');
  assert.equal(some[0].body, null);
  assert.deepEqual(some[0].entities, {});
});

test('a brief the facts call for but nobody has written yet says writing', async () => {
  const out = await recordBriefsFor(fakeDb({}), 'ws', 'e1', {
    object: 'company', name: 'Harborline', visibleNotes: [note('f-a', 'a')], loadNotes: async () => [], loadEntities: async () => [], schedule: () => {},
  });
  assert.deepEqual(out.map(b => [b.key, b.title, b.status]), [['where_it_stands', 'Current state', 'writing']]);
});

test('a record with no facts and no briefs gets none, and asks for nothing', async () => {
  let asked = 0;
  const out = await recordBriefsFor(fakeDb({}), 'ws', 'e1', {
    object: 'person', name: 'Dana', visibleNotes: [], loadNotes: async () => [], loadEntities: async () => [], schedule: () => { asked += 1; },
  });
  assert.deepEqual(out, []);
  assert.equal(asked, 0);
});

test('a viewer gets only the cause links whose both facts they can read', async () => {
  const A = '11111111-1111-4111-8111-111111111111', B = '22222222-2222-4222-8222-222222222222', HIDDEN = '33333333-3333-4333-8333-333333333333';
  const db = fakeDb({ claim_links: [
    { id: 'l1', from_claim_id: B, to_claim_id: A, kind: 'caused_by', archived_at: null },
    { id: 'l2', from_claim_id: HIDDEN, to_claim_id: A, kind: 'caused_by', archived_at: null },
  ] });
  const out = await factLinksAmong(db, 'ws', [note(A, 'a'), note(B, 'b')]);
  assert.deepEqual(out, [{ from: B, to: A }]);
  assert.deepEqual(await factLinksAmong(db, 'ws', []), []);
});
