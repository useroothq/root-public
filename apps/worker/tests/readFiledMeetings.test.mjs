// Backfill after a sync is extraction only (GET-1087): no pull, no scan, no new people, and a read
// fetches only the words the sync did not keep.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFiledMeetings, meetingIsTheirs, meetingText, transcriptOf, actionItemsOf, groupAccountLanes, backfillReadConcurrency } from '../src/workers/readFiledMeetings.mjs';
import { fillMissingBodies, bodySourceOf } from '../src/noema/missingBodies.mjs';
import { plainTextPart } from '../src/webhooks/handlers/gmailBody.mjs';
import { runOwnBackfill } from '../src/ownBackfillRun.mjs';
import { sweepWorkspace } from '../src/workers/readLedger.mjs';
import { meetingAlreadyRead } from '../src/signals/index.mjs';

const C = 'aaaaaaaa-2222-3333-4444-555555555555';
const row = (over = {}) => ({ id: 'o1', entity_id: 'e1', source: 'fireflies', external_id: `ff_M1_${C}`, observed_at: '2026-10-01T10:00:00Z', owner_user_id: 'u', title: 'Intro', ...over });
const TRANSCRIPT = `Rep: hello\nBuyer: ${'we need this soon. '.repeat(20)}`;
const docDb = (content) => {
  const b = { select: () => b, eq: () => b, like: () => b, is: () => b, limit: async () => ({ data: content ? [{ value: { content } }] : [] }) };
  return { from: () => b };
};
const reader = ({ rows, read = new Set(), ...over }) => ({
  loadRows: async () => rows, loadRead: async () => read, fetchText: async () => TRANSCRIPT,
  room: async () => ({ externals: [{ contactId: 'e1', activityId: 'o1', name: 'Bea', companyId: 'co' }], internals: [{ id: 'i', name: 'Rep' }], contacts: [{ id: 'e1', email: 'b@a.example' }] }),
  extract: async () => [], score: async () => null, summarize: async () => true, ...over,
});

test('one read per meeting, with the room from the rows, onceOnly, and nobody created', async () => {
  const calls = [];
  const stats = await readFiledMeetings(docDb(TRANSCRIPT), 'w', {
    days: 90,
    deps: reader({ rows: [row(), row({ id: 'o2', entity_id: 'e2', external_id: `ff_M1_${C.replace('a', 'b')}` })], extract: async (a) => { calls.push(a); return []; } }),
  });
  assert.equal(stats.read, 1);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].onceOnly, true);
  assert.equal(calls[0].sourceRef, 'source://fireflies/M1');
  assert.deepEqual(calls[0].ourNames, ['Rep']);
});

test('a stopped job carries on: what was read is not read again', async () => {
  let reads = 0;
  const stats = await readFiledMeetings(docDb(TRANSCRIPT), 'w', { deps: reader({ rows: [row()], read: new Set(['source://fireflies/M1']), extract: async () => { reads++; } }) });
  assert.equal(reads, 0);
  assert.equal(stats.total, 0);
});

test('history reviews a call but fires no after-call run', async () => {
  let scored;
  await readFiledMeetings(docDb(TRANSCRIPT), 'w', { deps: reader({ rows: [row()], score: async (a) => { scored = a; } }) });
  assert.equal(scored.dispatch, false);
  assert.equal(scored.meetingId, 'M1');
});

test('an internal call gets its summary, not extraction', async () => {
  let summary = 0, extract = 0;
  await readFiledMeetings(docDb(TRANSCRIPT), 'w', { deps: reader({ rows: [row()], room: async () => ({ externals: [], internals: [{ id: 'i', name: 'Rep' }], contacts: [] }), summarize: async () => { summary++; }, extract: async () => { extract++; } }) });
  assert.deepEqual([summary, extract], [1, 0]);
});

test('a guard that stops the job stops the read, and throws to pause it', async () => {
  const rows = Array.from({ length: 30 }, (_, i) => row({ external_id: `ff_M${i}_${C}` }));
  let reads = 0;
  await assert.rejects(readFiledMeetings(docDb(TRANSCRIPT), 'w', { concurrency: 1, guard: async () => { throw new Error('out of credits'); }, deps: reader({ rows, extract: async () => { reads++; } }) }), /out of credits/);
  assert.equal(reads, 10);
});

test("a person's read keeps a teammate's call out", () => {
  const own = new Set(['fireflies']);
  assert.equal(meetingIsTheirs([row({ owner_user_id: 'u' })], 'u', new Set()), true);
  assert.equal(meetingIsTheirs([row({ owner_user_id: 'teammate' })], 'u', own), false);
  assert.equal(meetingIsTheirs([row({ owner_user_id: null })], 'u', own), true, 'unplaced, on their notetaker');
  assert.equal(meetingIsTheirs([row({ owner_user_id: null })], 'u', new Set()), false);
  assert.equal(meetingIsTheirs([row({ owner_user_id: 'teammate' })], null, new Set()), true, 'the workspace job');
});

test('the document is what gets read, and the source is asked only when there is none', async () => {
  let asked = 0;
  const fetchText = async () => { asked++; return TRANSCRIPT; };
  assert.equal(await meetingText(docDb(TRANSCRIPT), 'w', 'r', [row()], { fetchText }), TRANSCRIPT);
  assert.equal(asked, 0);
  assert.equal(await meetingText(docDb(null), 'w', 'r', [row()], { fetchText }), TRANSCRIPT);
  assert.equal(asked, 1);
  assert.equal(await meetingText(docDb(null), 'w', 'r', [row({ summary: 'the recap' })], { fetchText: async () => null }), 'the recap');
});

test('the transcript under the digest, and the action items in it', () => {
  const doc = 'Overview\n\nAction items:\nBea: send the sheet\n\nKeywords: a, b\n\n———— Transcript ————\n\nRep: hi';
  assert.equal(transcriptOf(doc), 'Rep: hi');
  assert.equal(transcriptOf('Rep: hi'), 'Rep: hi');
  assert.equal(actionItemsOf(doc), 'Bea: send the sheet');
  assert.equal(actionItemsOf('Rep: hi'), null);
});

test('after a sync the own-plan run pulls nothing; without one it files first', async () => {
  const run = async (state) => {
    const job = { job_id: 'j', workspace_id: 'w', contacts: [], window_days: 90, state: { own_model: { owner_user_id: 'u' }, ...state } };
    const b = { select: () => b, eq: () => b, maybeSingle: async () => ({ data: job }), update: () => b, delete: () => b, then: (r) => r({}) };
    const seen = { enrich: 0, meetings: 0, email: null };
    await runOwnBackfill({ from: () => b }, 'j', { sleep: async () => {}, ask: async () => ({ text: '' }), flushSummaries: async () => {},
      enrich: async () => { seen.enrich++; }, readMeetings: async () => { seen.meetings++; return { read: 2, failed: 0 }; }, readEmail: async (_s, _j, { progress, ...o }) => { seen.email = o; seen.counted = typeof progress; } });
    // The read's progress rides along (GET-1208); what matters here is what is read.
    assert.equal(seen.counted, 'function');
    delete seen.counted;
    return seen;
  };
  assert.deepEqual(await run({ filed_only: true }), { enrich: 0, meetings: 1, email: { meetings: { read: 2, failed: 0 } } });
  assert.deepEqual(await run({}), { enrich: 1, meetings: 0, email: { meetings: null } });
});

test('a body the sync kept is left alone; a missing one is fetched for this read only', async () => {
  const fetched = [];
  const tables = {
    workflow_provider_connections: [{ id: 'c', owner_user_id: 'u' }],
    observations: [{ id: 'm2', source: 'gmail', owner_user_id: 'u', message_id: 'G2', copies: [{ message_id: 'G2', owner_user_id: 'u' }] }],
  };
  const db = { from: (t) => { const b = { select: () => b, eq: () => b, in: () => b, then: (r) => r({ data: tables[t] }) }; return b; } };
  const units = [{ messages: [{ id: 'm1', body: 'kept' }, { id: 'm2', body: '' }] }];
  const n = await fillMissingBodies(db, 'w', units, { fetchBody: async (_s, conn, id) => { fetched.push([conn.id, id]); return 'the whole email'; } });
  assert.equal(n, 1);
  assert.deepEqual(fetched, [['c', 'G2']]);
  assert.equal(units[0].messages[1].body, 'the whole email');
  assert.equal(units[0].chars, 'kept'.length + 'the whole email'.length);
});

test("a body is fetched from the mailbox that holds it, and a row with no mailbox is left", () => {
  const conns = [{ id: 'a', owner_user_id: 'a' }, { id: 'b', owner_user_id: 'b' }];
  assert.equal(bodySourceOf({ copies: [{ message_id: 'X', owner_user_id: 'b' }] }, conns).conn.id, 'b');
  assert.equal(bodySourceOf({ message_id: 'Y', owner_user_id: 'gone' }, conns), null);
});

test('a raw Gmail message gives its text part', () => {
  const data = Buffer.from('plain words').toString('base64url');
  assert.equal(plainTextPart({ mimeType: 'multipart/alternative', parts: [{ mimeType: 'text/html', body: { data: 'x' } }, { mimeType: 'text/plain', body: { data } }] }), 'plain words');
});

test('the sweep neither bills a filed document nor stamps its meeting as read', async () => {
  const written = [];
  const claims = [{ entity_id: 'e', valid_from: 't', ref: 'source://fireflies/M1', meta: { filed_unread: true } }];
  const db = { from: (t) => {
    const b = { select: () => b, eq: () => b, gte: () => b, not: () => b, order: () => b, range: async () => ({ data: t === 'claims' ? claims : [] }), limit: async () => ({ data: [] }), insert: (r) => { written.push(r); return b; }, upsert: (r) => { written.push(r); return b; }, maybeSingle: async () => ({ data: null }) };
    return b;
  } };
  assert.equal(await sweepWorkspace(db, 'w', { since: '2026-10-01' }), 0);
  assert.equal(written.length, 0);
});

// The ledger's read_ stamp is there in every case below; read_done_ only where `done` says.
const readDb = (citedByRead, filedDoc, done = false) => ({ from: (t) => {
  let filter = 'real', ext = null;
  const b = { select: () => b, eq: (c, v) => { if (c === 'external_id') ext = v; return b; }, is: () => b, not: () => { filter = 'filed'; return b; },
    limit: async () => ({ data: t === 'observations' ? (String(ext).startsWith('read_done_') ? (done ? [{ id: 'done' }] : []) : [{ id: 's' }])
      : (filter === 'filed' ? filedDoc : citedByRead) }) };
  return b;
} });

test('a stamp the old sweep wrote over a filed document does not count as a read', async () => {
  assert.equal(await meetingAlreadyRead(readDb([], [{ id: 'd' }]), 'w', 'r'), false);
  assert.equal(await meetingAlreadyRead(readDb([], []), 'w', 'r'), true, 'a real stamp');
  assert.equal(await meetingAlreadyRead(readDb([{ id: 'c' }], [{ id: 'd' }]), 'w', 'r'), true);
});

// GET-1174: a read that ran to the end is stamped, so it is read even when it found nothing.
test('a finished read is read even when it found nothing', async () => {
  assert.equal(await meetingAlreadyRead(readDb([], [{ id: 'd' }], true), 'w', 'r'), true);
});

// GET-1307: a call of someone reading on their own plan is their runner's, not the hosted read's.
test("the hosted read leaves out the calls of the people reading on their own plan", async () => {
  const rows = [row(), row({ id: 'o2', external_id: `ff_M2_${C}`, owner_user_id: 'v' })];
  const counted = await readFiledMeetings(docDb(TRANSCRIPT), 'w', { dryRun: true, excludeOwners: new Set(['u']),
    deps: { ...reader({ rows }), ownNotetakers: async () => new Set() } });
  assert.equal(counted.total, 1, "only v's call");
  const all = await readFiledMeetings(docDb(TRANSCRIPT), 'w', { dryRun: true, deps: reader({ rows }) });
  assert.equal(all.total, 2);
});

test('per-account lanes run different accounts in parallel while keeping one account sequential oldest-first', async () => {
  assert.equal(backfillReadConcurrency('8'), 8);
  assert.equal(backfillReadConcurrency('99'), 16);
  const rows = [
    row({ id: 'a2', entity_id: 'ea1', external_id: `ff_A2_${C}`, observed_at: '2026-10-10T10:00:00Z' }),
    row({ id: 'a1', entity_id: 'ea2', external_id: `ff_A1_${C}`, observed_at: '2026-10-01T10:00:00Z' }),
    row({ id: 'b1', entity_id: 'eb1', external_id: `ff_B1_${C}`, observed_at: '2026-10-05T10:00:00Z' }),
  ];
  const companyByEntity = new Map([['ea1', 'coA'], ['ea2', 'coA'], ['eb1', 'coB']]);
  const lanes = groupAccountLanes(
    [['source://fireflies/A2', [rows[0]]], ['source://fireflies/A1', [rows[1]]], ['source://fireflies/B1', [rows[2]]]],
    companyByEntity,
  );
  assert.equal(lanes.length, 2);
  assert.deepEqual(lanes[0].items.map(([r]) => r), ['source://fireflies/A1', 'source://fireflies/A2'], 'oldest first inside coA');

  const activeByCo = { coA: 0, coB: 0 };
  let maxConcurrent = 0;
  let current = 0;
  const orderA = [];
  await readFiledMeetings(docDb(TRANSCRIPT), 'w', {
    concurrency: 4,
    deps: reader({
      rows,
      loadCompanyByEntity: async () => companyByEntity,
      extract: async ({ sourceRef }) => {
        const co = sourceRef.includes('/A') ? 'coA' : 'coB';
        activeByCo[co]++;
        assert.equal(activeByCo[co], 1, `never overlap calls for ${co}`);
        current++;
        if (current > maxConcurrent) maxConcurrent = current;
        if (co === 'coA') orderA.push(sourceRef);
        await new Promise((r) => setTimeout(r, 20));
        current--;
        activeByCo[co]--;
        return [];
      },
    }),
  });
  assert.deepEqual(orderA, ['source://fireflies/A1', 'source://fireflies/A2']);
  assert.equal(maxConcurrent, 2, 'independent accounts ran concurrently');
});
