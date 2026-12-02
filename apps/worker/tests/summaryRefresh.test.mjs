// Person and company summaries after a read (GET-1273). Engine v2 never asked for either, so a
// person's summary stayed what it was before their newest calls. Invented world: Harborline (us),
// Fernpoint (them), Rowan Hale at Fernpoint.
//
// Run: node --test apps/worker/tests/summaryRefresh.test.mjs

import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { queueSummaries, flushSummaries, schedulePersonSummary, pendingPersonSummaries,
  peopleNeedingSummary, runPersonSummaryCatchUp, resetPersonCatchUp } from '../src/signals/summaryRefresh.mjs';

beforeEach(() => resetPersonCatchUp());

const path = (row, col) => col.split(/->>?/).reduce((o, k) => o?.[k], row);
function fakeDb(tables) {
  return {
    from(table) {
      const f = [];
      let lim = Infinity, ord = null;
      const q = {
        select() { return q; }, limit(n) { lim = n; return q; }, order(c, o) { ord = [c, o?.ascending !== false]; return q; },
        eq(c, v) { f.push((r) => path(r, c) === v); return q; },
        in(c, vs) { f.push((r) => vs.includes(path(r, c))); return q; },
        is(c, v) { f.push((r) => (path(r, c) ?? null) === v); return q; },
        gte(c, v) { f.push((r) => path(r, c) >= v); return q; },
        like(c, pat) { const re = new RegExp('^' + pat.replace(/[.]/g, '\\.').replace(/%/g, '.*') + '$'); f.push((r) => re.test(path(r, c))); return q; },
        not() { return q; },
        then(res, rej) {
          let data = (tables[table] ?? []).filter((r) => f.every((fn) => fn(r)));
          if (ord) data = [...data].sort((a, b) => (a[ord[0]] < b[ord[0]] ? -1 : 1) * (ord[1] ? 1 : -1));
          return Promise.resolve({ data: data.slice(0, lim), error: null }).then(res, rej);
        },
      };
      return q;
    },
  };
}

test('a read queues the summary of each person among the entities, and of every company they are or work at', async () => {
  const people = [], companies = [];
  const db = fakeDb({ contacts: [{ id: 'p-rowan', workspace_id: 'ws' }, { id: 'p-other', workspace_id: 'other-ws' }] });
  const r = await queueSummaries(db, 'ws', ['p-rowan', 'c-fern', null, 'p-rowan', 'p-other'], {
    companyIdsFor: async (_s, _w, ids) => { assert.deepEqual(ids.sort(), ['c-fern', 'p-other', 'p-rowan']); return ['c-fern']; },
    schedulePerson: (_w, id) => people.push(id), scheduleCompany: (_w, id) => companies.push(id),
  });
  assert.deepEqual(people, ['p-rowan'], 'a person in another workspace is not queued here');
  assert.deepEqual(companies, ['c-fern']);
  assert.deepEqual(r, { people: 1, companies: 1 });
  assert.deepEqual(await queueSummaries(db, 'ws', []), { people: 0, companies: 0 });
});

test('a burst on one person is queued once', () => {
  schedulePersonSummary('ws', 'p-rowan', 60_000, { refreshPerson: async () => {} });
  schedulePersonSummary('ws', 'p-rowan', 60_000, { refreshPerson: async () => {} });
  assert.deepEqual(pendingPersonSummaries(), ['p-rowan']);
});

test('a backfill ending writes every waiting person now, past the 30-minute spacing, then the companies', async () => {
  schedulePersonSummary('ws', 'p-rowan', 60_000);
  const order = [];
  await flushSummaries({}, {
    refreshPerson: async (_s, id, ws, opts) => { order.push(['person', id, ws, opts]); return { summary: 'x' }; },
    flushDeferred: async () => { order.push(['deferred']); },
    flushCompanies: async () => { order.push(['companies']); },
  });
  assert.deepEqual(order, [['person', 'p-rowan', 'ws', { force: true, defer: false }], ['deferred'], ['companies']],
    'the people the 30-minute spacing pushed back are written too: their timers die with the process');
  assert.deepEqual(pendingPersonSummaries(), []);
});

const now = Date.now();
const iso = (minAgo) => new Date(now - minAgo * 60_000).toISOString();

test('the catch-up finds people whose newest fact is newer than their summary, or who have none', async () => {
  const db = fakeDb({
    claims: [
      { workspace_id: 'ws', entity_id: 'p-rowan', property: 'note.a', invalid_at: null, computed_at: iso(40) },
      { workspace_id: 'ws', entity_id: 'p-doc', property: 'note.t', invalid_at: null, computed_at: iso(50), value: { metadata: { doc_type: 'transcript', filed_unread: true } } },
      { workspace_id: 'ws', entity_id: 'p-fresh', property: 'note.f', invalid_at: null, computed_at: iso(5) },
      { workspace_id: 'ws', entity_id: 'p-rowan', property: 'summary_generated_at', invalid_at: null, computed_at: iso(5000), value: iso(5000) },
      { workspace_id: 'ws', entity_id: 'p-avery', property: 'note.b', invalid_at: null, computed_at: iso(60) },
      { workspace_id: 'ws', entity_id: 'p-avery', property: 'summary_generated_at', invalid_at: null, computed_at: iso(50), value: iso(50) },
      { workspace_id: 'ws', entity_id: 'p-sam', property: 'note.c', invalid_at: null, computed_at: iso(45) },
      { workspace_id: 'ws', entity_id: 'c-fern', property: 'note.d', invalid_at: null, computed_at: iso(5) },
      { workspace_id: 'ws', entity_id: 'p-old', property: 'note.e', invalid_at: iso(1), computed_at: iso(3) },
    ],
    contacts: [{ id: 'p-rowan' }, { id: 'p-avery' }, { id: 'p-sam' }, { id: 'p-old' }, { id: 'p-doc' }, { id: 'p-fresh' }],
  });
  const behind = await peopleNeedingSummary(db, iso(14 * 24 * 60));
  assert.deepEqual(behind.map((p) => p.contactId), ['p-rowan', 'p-sam'], 'newest first; Avery is current, a company is not a person, a retired fact counts for nothing, a filed document is not a fact, and a fact under 35 minutes old is still the reader\'s to queue');
});

test('the catch-up tries a person once per newest fact, and again after an outage or a too-soon', async () => {
  const behind = [{ workspaceId: 'ws', contactId: 'p-rowan', newestFactAt: iso(10) }, { workspaceId: 'ws', contactId: 'p-sam', newestFactAt: iso(20) },
    { workspaceId: 'ws', contactId: 'p-kit', newestFactAt: iso(30) }];
  const calls = [];
  const answers = { 'p-rowan': async () => ({ summary: 'ok' }), 'p-sam': async () => { throw new Error('unavailable'); }, 'p-kit': async () => ({ deferMs: 1000 }) };
  const deps = { ownBackfillRunning: async () => false, mayRead: async () => ({ allowed: true }), peopleNeedingSummary: async () => behind, refreshPerson: async (_s, id, _w, opts) => { calls.push([id, opts]); return answers[id](); } };
  const first = await runPersonSummaryCatchUp({ supabase: {}, deps });
  assert.deepEqual(first, { behind: 3, written: 1 });
  assert.deepEqual(calls[0], ['p-rowan', { defer: false }], 'no timer of its own: the next run picks a too-soon person up');
  calls.length = 0;
  await runPersonSummaryCatchUp({ supabase: {}, deps });
  assert.deepEqual(calls.map((c) => c[0]), ['p-sam', 'p-kit'], 'Rowan is not bought twice for the same fact');
});

test('the catch-up honours its cap', async () => {
  const behind = Array.from({ length: 30 }, (_, i) => ({ workspaceId: 'ws', contactId: `p-${i}`, newestFactAt: iso(i) }));
  let n = 0;
  await runPersonSummaryCatchUp({ supabase: {}, max: 20, deps: { ownBackfillRunning: async () => false, mayRead: async () => ({ allowed: true }), peopleNeedingSummary: async () => behind, refreshPerson: async () => { n++; return { summary: 'x' }; } } });
  assert.equal(n, 20);
});

test('the catch-up leaves a workspace a backfill is reading on its own plan, and one out of credits', async () => {
  const behind = [{ workspaceId: 'ws-backfill', contactId: 'p-1', newestFactAt: iso(40) }, { workspaceId: 'ws-broke', contactId: 'p-2', newestFactAt: iso(41) },
    { workspaceId: 'ws-ok', contactId: 'p-3', newestFactAt: iso(42) }];
  const wrote = [];
  await runPersonSummaryCatchUp({ supabase: {}, max: 1, deps: {
    peopleNeedingSummary: async () => behind,
    ownBackfillRunning: async (_s, ws) => ws === 'ws-backfill',
    mayRead: async (ws) => ({ allowed: ws !== 'ws-broke' }),
    refreshPerson: async (_s, id) => { wrote.push(id); return { summary: 'x' }; },
  } });
  assert.deepEqual(wrote, ['p-3'], 'skipped workspaces do not use up the cap');
});
