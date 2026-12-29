// The Brief tab's written briefs as a viewer gets them (GET-1800): a brief whose facts the viewer
// cannot all read keeps its title and loses its text; a brief the facts call for but nobody has
// written yet comes back as "writing"; and a page load asks for a rewrite instead of waiting on one.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { recordBriefsFor, factLinksAmong, plainBriefBody, briefForViewer, dossierForViewer } from '../src/lib/recordBriefs.mjs';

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
  // Current state + companion working_style brief (once >= 3 external facts exist); topics no longer get briefs of their own.
  assert.deepEqual(all.map(b => [b.key, b.status]), [['where_it_stands', 'ok'], ['working_style', 'writing']]);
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

test('dossierForViewer returns clean working_style dossier and null when absent', async () => {
  const db = fakeDb({
    record_briefs: [
      { key: 'where_it_stands', title: 'Current state', question: 'q', body: 'Status [[f:f-a]]', fact_ids: ['f-a'], status: 'ok', entities: {}, refreshed_at: '2026-12-04T00:00:00Z' },
      { key: 'working_style', title: 'How they communicate', question: 'q', body: 'Direct and concise [[f:f-a]]', fact_ids: ['f-a'], status: 'ok', entities: {}, refreshed_at: '2026-12-05T00:00:00Z' },
    ],
  });
  const d = await dossierForViewer(db, 'ws', 'e1', { object: 'person' });
  assert.equal(d?.title, 'How they communicate');
  assert.equal(d?.body, 'Direct and concise');
  assert.equal(await dossierForViewer(fakeDb({}), 'ws', 'e1', { object: 'person' }), null);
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

// ── On arrival (GET-1812) ─────────────────────────────────────────────────────
import { settledRecords, refreshSettledBriefs, SETTLE_MS } from '../src/lib/recordBriefs.mjs';

const NOW = Date.parse('2026-12-05T12:00:00Z');
const ago = (min) => new Date(NOW - min * 60_000).toISOString();

test('a brief is due ten minutes after the last new fact, once, and a person\'s fact moves their account', () => {
  const people = new Map([['mia', 'harborline'], ['tom', 'fernpoint']]);
  const companies = new Set(['harborline', 'fernpoint']);
  const facts = [
    { workspace_id: 'ws', entity_id: 'mia', computed_at: ago(25) },
    { workspace_id: 'ws', entity_id: 'mia', computed_at: ago(12) },
    { workspace_id: 'ws', entity_id: 'tom', computed_at: ago(4) },    // still arriving
    { workspace_id: 'ws', entity_id: 'lead', computed_at: ago(30) },  // not on People
  ];
  const due = settledRecords({ facts, people, companies, briefs: new Map(), now: NOW });
  assert.deepEqual(due.map((d) => [d.entityId, d.object]).sort(), [['harborline', 'company'], ['mia', 'person']]);
  assert.equal(due[0].newest, Date.parse(ago(12)), 'the last fact, not the first');
  assert.equal(SETTLE_MS, 10 * 60_000);

  // A brief written after the last fact, or a record already looked at for it: not due again.
  const written = settledRecords({ facts, people, companies, briefs: new Map([['mia', ago(5)]]), now: NOW });
  assert.deepEqual(written.map((d) => d.entityId), ['harborline']);
  const done = settledRecords({ facts, people, companies, briefs: new Map(), now: NOW, done: new Map([['mia', Date.parse(ago(12))], ['harborline', Date.parse(ago(12))]]) });
  assert.deepEqual(done, []);
});

test('a pass rewrites each settled record once and leaves the rest', async () => {
  const tables = {
    claims: [
      { workspace_id: 'ws', entity_id: 'mia', computed_at: ago(15) },
      { workspace_id: 'ws', entity_id: 'tom', computed_at: ago(2) },
    ],
    contacts: [{ id: 'mia', company_id: 'harborline' }, { id: 'tom', company_id: 'harborline' }],
    companies: [{ id: 'harborline' }],
    record_briefs: [],
  };
  // The fake answers by table and filters `in` on id/entity_id, enough for the pass's lookups.
  const db = {
    from: (t) => {
      let rows = tables[t] ?? [];
      const api = {
        select: () => api, eq: () => api, is: () => api, like: () => api, gte: () => api, order: () => api, limit: () => api,
        in: (k, vs) => { rows = rows.filter((r) => vs.includes(r[k === 'entity_id' && t !== 'claims' ? 'entity_id' : k])); return api; },
        then: (res, rej) => Promise.resolve({ data: rows, error: null }).then(res, rej),
      };
      return api;
    },
  };
  const rewritten = [];
  const n = await refreshSettledBriefs(db, {
    now: NOW,
    inputs: async (_db, ws, id, object) => ({ object, name: id, loadNotes: async () => [], loadEntities: async () => [] }),
    rewrite: async (_db, ws, id, opts) => { rewritten.push([id, opts.object]); return 1; },
  });
  // Tom's fact is two minutes old, so Harborline waits for it; Mia's brief is due.
  assert.deepEqual(rewritten, [['mia', 'person']]);
  assert.equal(n, 1);
  // The same pass again: nothing new, nothing written.
  rewritten.length = 0;
  await refreshSettledBriefs(db, { now: NOW, inputs: async () => ({}), rewrite: async (_d, _w, id) => { rewritten.push(id); return 1; } });
  assert.deepEqual(rewritten, []);
});

test('plainBriefBody resolves entity markers and strips fact markers for MCP/API callers', () => {
  const clean = plainBriefBody(
    '[[p:p1]] at [[c:c1]] owns [[d:d1]] [[f:f1]]. Next call is Tuesday [[f:f2]].',
    { p1: { name: 'Mia' }, c1: { name: 'Harborline' }, d1: { name: 'Annual Plan' } },
  );
  assert.equal(clean, 'Mia at Harborline owns Annual Plan. Next call is Tuesday.');
});

test('briefForViewer returns clean brief for workspace scope', async () => {
  const db = fakeDb({
    record_briefs: [{
      key: 'where_it_stands', title: 'Current state', status: 'ok',
      body: '[[p:p1]] approved the pilot [[f:f1]].',
      fact_ids: ['f1'], entities: { p1: { name: 'Mia' } },
      refreshed_at: '2026-12-05T10:00:00Z',
    }],
  });
  const brief = await briefForViewer(db, 'ws', 'c1', { object: 'company', readCtx: { scope: 'workspace' } });
  assert.deepEqual(brief, {
    title: 'Current state',
    body: 'Mia approved the pilot.',
    refreshed_at: '2026-12-05T10:00:00Z',
  });
});

test('recordBriefsFor hydrates live person photo_url/email and company domain onto stored entity snapshots', async () => {
  const db = fakeDb({
    record_briefs: [{
      key: 'where_it_stands', title: 'Current state', question: 'q',
      body: '[[p:p1]] at [[c:c1]] owns [[d:d1]] [[f:f1]].',
      fact_ids: ['f1'], status: 'ok',
      entities: {
        p1: { kind: 'person', name: 'Mia', detail: 'VP CS', photo_url: null },
        c1: { kind: 'company', name: 'Harborline', detail: null, domain: null },
        d1: { kind: 'deal', name: 'Annual Plan', detail: 'Proposal' },
      },
      refreshed_at: '2026-12-05T10:00:00Z',
    }],
    contacts: [{ id: 'p1', email: 'mia@harborline.example', photo_url: 'https://cdn.example/mia.jpg' }],
    companies: [{ id: 'c1', domain: 'harborline.example' }],
  });
  const out = await recordBriefsFor(db, 'ws', 'p1', {
    object: 'person', name: 'Mia',
    visibleNotes: [note('f1', 'Owns onboarding')],
    loadNotes: async () => [], loadEntities: async () => [], schedule: () => {},
  });
  assert.deepEqual(out[0].entities, {
    p1: { kind: 'person', name: 'Mia', detail: 'VP CS', photo_url: 'https://cdn.example/mia.jpg', email: 'mia@harborline.example' },
    c1: { kind: 'company', name: 'Harborline', detail: null, domain: 'harborline.example' },
    d1: { kind: 'deal', name: 'Annual Plan', detail: 'Proposal' },
  });
});

test('settledRecords also marks open deals belonging to an account with new settled facts', () => {
  const facts = [{ workspace_id: 'ws', entity_id: 'harborline', computed_at: ago(15) }];
  const due = settledRecords({
    facts,
    people: new Map(),
    companies: new Set(['harborline']),
    deals: new Map([['harborline', ['deal-1']]]),
    briefs: new Map(),
    now: NOW,
  });
  assert.deepEqual(due.map((d) => [d.entityId, d.object]), [['harborline', 'company'], ['deal-1', 'deal']]);
});

test('recordBriefsFor falls back to interaction observations when a record has no note claims yet', async () => {
  const db = {
    from: (t) => {
      const rows = t === 'observations'
        ? [{ id: 'obs-1', source: 'gmail', property: 'interaction.email_received', value: { subject: 'Q1 rollout timeline', snippet: 'Confirmed kickoff for January 15 with the ops team.' }, observed_at: '2026-12-20T10:00:00Z' }]
        : t === 'contact_relationships'
          ? [{ contact_id: 'p1', group_key: 'network', status: 'set' }]
          : [];
      const api = {
        select: () => api, eq: () => api, in: () => api, like: () => api, is: () => api, order: () => api, limit: () => api,
        maybeSingle: async () => ({ data: rows[0] ?? null, error: null }),
        then: (res, rej) => Promise.resolve({ data: rows, error: null }).then(res, rej),
      };
      return api;
    },
  };
  let scheduledOpts = null;
  const out = await recordBriefsFor(db, 'ws', 'p1', {
    object: 'person', name: 'Aron Gunarsson', visibleNotes: [],
    loadNotes: async () => [], loadEntities: async () => [],
    schedule: (_sb, _ws, _id, opts) => { scheduledOpts = opts; },
  });
  assert.deepEqual(out.map((b) => [b.key, b.status]), [['where_it_stands', 'writing']]);
  assert.match(out[0].question, /network/i);
  assert.equal(scheduledOpts?.relationship, 'network');
});

test('recordBriefsFor does not falsely restrict a Network contact brief when teamReadContext returns empty', async () => {
  const db = fakeDb({
    record_briefs: [{
      key: 'where_it_stands', title: 'Current state', question: 'q',
      body: 'Nadia runs Harborline Ops [[f:old-retired-id]].',
      fact_ids: ['old-retired-id'], fact_hash: 'stale-hash', status: 'ok',
      entities: {}, refreshed_at: '2026-12-23T10:00:00Z',
    }],
    contact_relationships: [{ contact_id: 'p-nadia', group_key: 'network', status: 'set' }],
  });
  const out = await recordBriefsFor(db, 'ws', 'p-nadia', {
    object: 'person', name: 'Nadia Novak',
    visibleNotes: [note('f-live-1', 'Nadia runs Harborline Ops'), note('f-live-2', 'Met for founder sync'), note('f-live-3', 'Shared outbound ideas')],
    loadNotes: async () => [], // teamReadContext returns empty for personal/network contacts
    loadEntities: async () => [],
    schedule: () => {},
  });
  assert.equal(out[0].status, 'ok');
  assert.equal(out[0].refreshing, true);
  assert.ok(out[0].body);
});
