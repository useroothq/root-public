// Memory's cold start hooks (GET-1152): the end of an own-plan backfill runs the pass inside the
// person's own model, after the reads and before the job is done, and leaves "N mentions to review"
// on the job; the nightly pass makes one judge call per source with open mentions. Invented names,
// fake judge, the API tests' fake PostgREST (no network, no database).
//
// Run: cd apps/worker && node --test tests/memoryColdStart.test.mjs

import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

process.env.SUPABASE_URL = 'http://fake-supabase.test';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'service-role-test';
process.env.APP_URL = 'https://app.example';

const { db } = await import('../../api/tests/fakeRestTables.mjs');
const { updateMemoryResolution, replaceMemoryReviewGroups } = await import('../../api/tests/memoryFakes.mjs');
const { getSupabaseClient, ownModelActive, forgetPrivateIds, reviewBundleKey, DATA_OPEN, DATA_CLOSE } = await import('@useroothq/core');
const { runOwnBackfill } = await import('../src/ownBackfillRun.mjs');
const { afterOwnBackfill, runMemoryNightly } = await import('../src/memory/coldStart.mjs');

const WS = '11111111-1111-4111-8111-111111111111';
const FERN = 'a0000000-0000-4000-8000-00000000000f';
const ME = '55555555-5555-4555-8555-555555555555';
const M = (n) => `90000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const mention = (id, over) => ({
  id, workspace_id: WS, owner_user_id: ME, source_kind: 'meeting', source_id: 'source://wispr/c1', channel: 'call', source_title: 'Sync',
  spoken_name: 'the London team', mention_kind: 'company', quote: 'the London team wants the pilot next quarter', why: 'Prospect', share: 'main',
  speaker: 'Avery', speaker_uncertain: false, line_start: 1, line_end: 1, said_at: '2026-10-01T10:00:00Z', standing: 'first_hand',
  visibility: 'personal', sensitive: false, resolved_entity_id: null, tier: 'unresolved', method: 'none', rejected_entity_ids: [], retry_key: null,
  created_at: '2026-10-01T10:05:00Z', ...over,
});
const lines = (p) => { const l = p.split('\n'); return l.slice(l.indexOf(DATA_OPEN) + 1, l.indexOf(DATA_CLOSE)).map(x => JSON.parse(x)); };
const judgeFern = () => {
  const prompts = [];
  const fn = async (p) => {
    prompts.push(p);
    return JSON.stringify({ answers: lines(p).filter(x => x.mention).map(it => ({ mention: it.mention, pick: it.candidates.find(c => c.record.includes('Fernway'))?.key ?? 'cant_tell', evidence: it.quote.split(' ').slice(0, 3).join(' '), confidence: 0.9 })) });
  };
  fn.prompts = prompts;
  return fn;
};

beforeEach(() => {
  forgetPrivateIds();
  db.rpc.private_entity_ids = () => [];
  db.rpc.update_memory_resolution = updateMemoryResolution(db);
  db.rpc.replace_memory_review_groups = replaceMemoryReviewGroups(db);
  db.tables = {
    workspaces: [{ id: WS, name: 'Lumen' }],
    workspace_members: [{ workspace_id: WS, user_id: ME, role: 'member' }],
    companies: [{ id: FERN, workspace_id: WS, name: 'Fernway' }],
    contacts: [],
    claims: [{ id: 'c1', workspace_id: WS, entity_id: FERN, property: 'note.1', value: { content: 'Fernway is based in London' }, invalid_at: null }],
    entity_aliases: [], relationships: [], memory_review_groups: [],
    memory_mentions: [
      mention(M(1)),
      mention(M(2), { source_id: 'source://wispr/c2', spoken_name: 'the London folks', quote: 'the London folks sent the deck' }),
      mention(M(3), { source_id: 'source://wispr/c2', spoken_name: 'Fernwey', quote: 'Fernwey asked for the security review' }),
      mention(M(4), { source_id: 'source://wispr/c3', spoken_name: 'Zephyrine', quote: 'Zephyrine may join next time' }),
    ],
    contact_enrichment_jobs: [],
  };
});

test('the backfill runs the memory pass on the person\'s plan, after the reads, before it is done', async () => {
  const job = { job_id: 'j', workspace_id: 'w', contacts: [], state: { own_model: { owner_user_id: 'u' } } };
  const order = [];
  const b = { select: () => b, eq: () => b, maybeSingle: async () => ({ data: job }), update: (p) => { if (p.status) order.push(p.status); return b; }, delete: () => b, then: (r) => r({}) };
  let args = null, own = false;
  await runOwnBackfill({ from: () => b }, 'j', {
    sleep: async () => {}, ask: async () => ({ text: '' }), enrich: async () => {}, readEmail: async () => { order.push('read'); },
    flushSummaries: async () => { order.push('flush'); },
    memoryColdStart: async (...a) => { args = a; own = ownModelActive(); order.push('memory'); },
  });
  assert.deepEqual(order, ['read', 'flush', 'memory', 'done']);
  assert.equal(own, true, 'inside withOwnModel: the judge runs on the person\'s plan');
  assert.equal(args[1], job);
  assert.equal(args[2].jobId, 'j');
});

test('end of backfill: re-resolved, grouped, and "N mentions to review" with the link on the job', async () => {
  const judge = judgeFern();
  const patched = [];
  const job = { job_id: 'j1', workspace_id: WS, state: { own_model: { owner_user_id: ME } } };
  const review = await afterOwnBackfill(getSupabaseClient(), job, { judge, patchState: async (_s, id, p) => patched.push([id, p]) });
  assert.equal(db.tables.memory_mentions.find(m => m.id === M(1)).resolved_entity_id, FERN);
  assert.equal(review.url, 'https://app.example/review');
  // To review: Probably rows and groups with a record (GET-1152), one question per name and record
  // (GET-1157: "the London team" and "the London folks" are one name). The one nobody is on file for
  // is quiet: flagged, counted apart, never to review.
  const rows = db.tables.memory_mentions;
  const groups = (db.tables.memory_review_groups ?? []).filter(g => g.status === 'open' && g.candidate_entity_id).length;
  assert.equal(review.to_review, new Set(rows.filter(m => m.tier === 'probably').map(reviewBundleKey)).size + groups);
  assert.equal(review.mentions, review.to_review);
  assert.ok(review.not_on_file >= 1, 'the mention with no candidate went not on file');
  assert.equal(review.not_on_file, rows.filter(m => m.tier === 'unresolved' && m.not_on_file).length);
  assert.deepEqual(patched, [['j1', { memory_review: review }]]);
  // One judge call per source with a mention worth asking: c1 and c2, not c3 (no candidate).
  assert.equal(judge.prompts.length, 2);
});

test('a failing pass never fails the backfill', async () => {
  db.fail = 'memory_mentions';
  try {
    const r = await afterOwnBackfill(getSupabaseClient(), { job_id: 'j2', workspace_id: WS, state: { own_model: { owner_user_id: ME } } }, { judge: judgeFern(), patchState: async () => {} });
    assert.equal(r, null);
  } finally { db.fail = null; }
});

test('nightly: one judge call per source, and a quiet night asks nothing', async () => {
  const judge = judgeFern();
  const t1 = await runMemoryNightly(getSupabaseClient(), { workspaces: [WS], judgeFor: () => judge });
  assert.equal(t1.judgeCalls, 2);
  const again = judgeFern();
  const t2 = await runMemoryNightly(getSupabaseClient(), { workspaces: [WS], judgeFor: () => again });
  assert.equal(t2.judgeCalls, 0);
  assert.equal(t2.changed, 0);
});
