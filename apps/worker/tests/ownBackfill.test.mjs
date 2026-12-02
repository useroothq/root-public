// An own-plan backfill (GET-1085): every call goes to the person's model and none reaches ours, a
// long wait stops the run instead of failing the read, and a teammate's mail stays out.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createMessage, withOwnModel, ownModelActive, ModelUnavailableError } from '@useroothq/core';
import { ownModelAsk } from '../src/lib/ownModelBridge.mjs';
import { threadIsTheirs, heldForOwnBackfill, threadAsReadBy } from '../src/workers/emailThreadsDaily.mjs';
import { readValue } from '../src/workers/readLedger.mjs';
import { mayReadWorkspace } from '../src/lib/creditGate.mjs';
import { runOwnBackfill } from '../src/ownBackfillRun.mjs';

const door = (extra = {}) => createMessage({ feature: 'f', max_tokens: 10, system: 'sys', messages: [{ role: 'user', content: 'hi' }], ...extra });

test('inside a run the door asks the person, at no cost, and outside it does not', async () => {
  const seen = [];
  const msg = await withOwnModel(async (call) => { seen.push(call); return { text: 'yes', model: 'their-model', usage: { input_tokens: 3, output_tokens: 1 } }; }, () => door());
  assert.equal(msg.content[0].text, 'yes');
  assert.equal(msg.cost_usd, 0);
  assert.equal(seen[0].system, 'sys');
  assert.equal(seen.length, 1);
  await assert.rejects(door({ fallback: false }), (e) => !/their-model/.test(e.message));
});

test('a failed own call never falls back to our models', async () => {
  const fetched = globalThis.fetch;
  globalThis.fetch = () => { throw new Error('reached a provider'); };
  try {
    await assert.rejects(withOwnModel(async () => { throw new Error('plan said no'); }, () => door()), (e) => e instanceof ModelUnavailableError && /plan said no/.test(e.message));
  } finally { globalThis.fetch = fetched; }
});

function fakeCalls() {
  const rows = [];
  const q = (name) => {
    const filters = {};
    let patch = null, del = false;
    const b = {
      insert(row) { const r = { id: `c${rows.length}`, status: 'pending', ...row }; rows.push(r); return { select: () => ({ single: async () => ({ data: r, error: null }) }) }; },
      select() { return b; }, eq(k, v) { filters[k] = v; return b; },
      delete() { del = true; return b; }, update(p) { patch = p; return b; },
      async maybeSingle() { return { data: rows.find(r => r.id === filters.id) ?? null }; },
      then(res) { if (del) rows.splice(rows.findIndex(r => r.id === filters.id), 1); return res({ data: null }); },
    };
    return b;
  };
  return { rows, from: q };
}
const JOB = { job_id: 'j', workspace_id: 'w', state: { own_model: { owner_user_id: 'u' } } };

test('a call waits for its answer, and the conversation text does not stay', async () => {
  const db = fakeCalls();
  const ask = ownModelAsk(db, JOB, { sleep: async () => { db.rows[0].status = 'done'; db.rows[0].answer = 'ok'; } });
  const a = await ask({ feature: 'f', system: 's', messages: [], max_tokens: 1, temperature: 0 });
  assert.equal(a.text, 'ok');
  assert.equal(db.rows.length, 0);
});

test('nobody coming back stops the run rather than failing the read', async () => {
  const db = fakeCalls();
  let t = 0, away = 0;
  const ask = ownModelAsk(db, JOB, { waitLimitMs: 10, now: () => (t += 6), sleep: async () => {}, onAway: async () => { away++; throw new Error('stopped'); } });
  await assert.rejects(ask({ feature: 'f', messages: [] }), /stopped/);
  assert.equal(away, 1);
});

test('the run reads this person only, and finishes the job', async () => {
  const updates = [];
  const job = { job_id: 'j', workspace_id: 'w', contacts: [{ id: 'a' }], window_days: 180, state: { own_model: { owner_user_id: 'u' } } };
  const cleared = [];
  const supabase = { from: (t) => {
    const b = { select: () => b, eq: () => b, maybeSingle: async () => ({ data: job }), update: (p) => { updates.push(p); return b; }, delete: () => { cleared.push(t); return b; }, then: (r) => r({}) };
    return b;
  } };
  let enrichOpts, flushed = false, flushedOwn = false;
  const r = await runOwnBackfill(supabase, 'j', { sleep: async () => {}, ask: async () => ({ text: '' }), enrich: async (_s, _w, _i, _j, o) => { enrichOpts = o; }, readEmail: async () => {}, flushSummaries: async () => { flushed = true; flushedOwn = ownModelActive(); } });
  assert.equal(r, 'done');
  assert.equal(enrichOpts.ownerUserId, 'u');
  assert.equal(enrichOpts.windowDays, 180);
  assert.equal(enrichOpts.ownPlan, true);
  assert.ok(flushed && flushedOwn, "the last summaries go on the person's plan, not ours");
  assert.deepEqual(cleared, ['own_model_calls']);
  assert.equal(updates.at(-1).status, 'done');
});

test('the run waits for a read still in flight before it ends', async () => {
  const job = { job_id: 'j', workspace_id: 'w', contacts: [], state: { own_model: { owner_user_id: 'u' } } };
  const b = { select: () => b, eq: () => b, maybeSingle: async () => ({ data: job }), update: () => b, delete: () => b, then: (r) => r({}) };
  const order = [];
  let release;
  const slow = new Promise(r => { release = r; });
  let sleeps = 0;
  await runOwnBackfill({ from: () => b }, 'j', {
    ask: async () => { await slow; order.push('answered'); return { text: 'x' }; },
    enrich: async () => {}, flushSummaries: async () => {},
    // Background work a read set going, not awaited by the read.
    readEmail: async () => { door().catch(() => {}); },
    sleep: async () => { if (++sleeps === 5) release(); await new Promise(r => setImmediate(r)); },
  });
  order.push('ended');
  assert.deepEqual(order, ['answered', 'ended']);
});

test('the hourly reader leaves an open job its history, and keeps new mail', () => {
  const holds = [{ ownerUserId: 'u', startedAt: Date.parse('2026-11-01T12:00:00Z') }];
  const thread = (at, owner = 'u') => ({ messages: [{ owner_user_id: owner, observedAt: at }] });
  assert.equal(heldForOwnBackfill(thread('2026-11-01T09:00:00Z'), holds), true);
  assert.equal(heldForOwnBackfill(thread('2026-11-01T13:00:00Z'), holds), false);
  assert.equal(heldForOwnBackfill(thread('2026-11-01T09:00:00Z', 'teammate'), holds), false);
  assert.equal(heldForOwnBackfill(thread('2026-11-01T09:00:00Z'), []), false);
});

test("a conversation read on the person's plan goes in the ledger unbilled", () => {
  const bill = { kind: 'meeting', credits: 3 };
  assert.equal(readValue({ ref: 'r', valid_from: 't', meta: { own_model: true } }, bill).own_model, true);
  assert.equal('own_model' in readValue({ ref: 'r', valid_from: 't', meta: {} }, bill), false);
});

test('inside a run the credit gate does not ask: nothing of ours is spent', async () => {
  const fetched = globalThis.fetch;
  process.env.WORKER_INTERNAL_SECRET = 's'; process.env.API_INTERNAL_URL = 'http://nothing.example';
  globalThis.fetch = () => { throw new Error('asked the api'); };
  try {
    assert.equal(await withOwnModel(async () => ({}), () => mayReadWorkspace('own-run-ws')).then(g => g.allowed), true);
  } finally { globalThis.fetch = fetched; }
});

test("a teammate's thread is not this person's to read", () => {
  assert.equal(threadIsTheirs({ messages: [{ owner_user_id: 'teammate' }, { owner_user_id: 'u' }] }, 'u'), true);
  assert.equal(threadIsTheirs({ messages: [{ owner_user_id: 'teammate' }, { owner_user_id: null }] }, 'u'), false);
});

test("a job that is not an own-plan backfill is refused", async () => {
  const b = { select: () => b, eq: () => b, maybeSingle: async () => ({ data: { job_id: 'j', state: {} } }) };
  await assert.rejects(runOwnBackfill({ from: () => b }, 'j', { enrich: async () => {}, readEmail: async () => {} }), /not an own-plan/);
});

test("the person's held Slack is read in the run, on their plan, and counted in the last line (GET-1087)", async () => {
  const job = { job_id: 'j', workspace_id: 'w', contacts: [], state: { own_model: { owner_user_id: 'u' }, filed_only: true } };
  const b = { select: () => b, eq: () => b, maybeSingle: async () => ({ data: job }), update: () => b, delete: () => b, then: (r) => r({}) };
  const order = [];
  let asked, emailMeetings;
  await runOwnBackfill({ from: () => b }, 'j', {
    sleep: async () => {}, ask: async () => ({ text: '' }), flushSummaries: async () => {},
    readMeetings: async () => { order.push('meetings'); return { read: 2, failed: 0 }; },
    readSlack: async (_s, q) => { order.push('slack'); asked = { ...q, own: ownModelActive() }; return { total: 3, done: 3, read: 3, failed: 1 }; },
    readEmail: async (_s, _j, { meetings }) => { order.push('email'); emailMeetings = meetings; },
  });
  assert.deepEqual(order, ['meetings', 'slack', 'email']);
  assert.equal(asked.workspaceId, 'w');
  assert.equal(asked.ownerUserId, 'u');
  assert.equal(asked.own, true, "Slack is read on the person's plan");
  assert.deepEqual(emailMeetings, { read: 5, failed: 1 });
});

// GET-1211: what a person's own read files says whose read it was, so the top bar can count it.
import { ownModelOwner, recordObservation } from '@useroothq/core';

test("a task filed inside a person's own read is stamped own_model and theirs; outside, untouched", async () => {
  const rows = [];
  const sb = { from: () => ({ insert: (row) => { rows.push(row); return { select: () => ({ single: async () => ({ data: { id: 'o', ...row }, error: null }) }) }; } }) };
  const task = (property) => recordObservation(sb, { workspaceId: 'w', entityId: 'e', kind: 'state', property, value: { title: 'Send the order form', status: 'open' }, source: 'gmail', method: 'extraction' });
  assert.equal(await withOwnModel(async () => ({}), () => ownModelOwner(), { ownerUserId: 'u' }), 'u');
  assert.equal(ownModelOwner(), null);
  await withOwnModel(async () => ({}), () => task('action_item.gmail_t_0'), { ownerUserId: 'u' });
  await withOwnModel(async () => ({}), () => task('interaction.email_sent'), { ownerUserId: 'u' });
  await task('action_item.gmail_t_1');
  assert.deepEqual(rows[0].value, { title: 'Send the order form', status: 'open', own_model: true, own_owner_user_id: 'u' });
  assert.deepEqual(rows[1].value, { title: 'Send the order form', status: 'open' }, 'only tasks');
  assert.deepEqual(rows[2].value, { title: 'Send the order form', status: 'open' }, 'not inside a read');
});

// GET-1269: a backfill on Avery's own plan reads only the messages Avery may read.
test("a thread read on someone's own plan leaves out a teammate's message they weren't on", () => {
  const avery = { userId: 'u-avery', emails: new Set(['avery@harborline.example']) };
  const thread = { messages: [
    { id: 'm1', owner_user_id: 'u-avery', from: 'rowan@fernpoint.example', to: 'avery@harborline.example' },
    { id: 'm2', owner_user_id: 'u-theo', from: 'Theo <theo@harborline.example>', to: 'rowan@fernpoint.example' },
    { id: 'm3', owner_user_id: 'u-theo', from: 'rowan@fernpoint.example', to: 'theo@harborline.example, Avery <avery@harborline.example>' },
    { id: 'm4', owner_user_id: null, from: 'seq@harborline.example', to: 'rowan@fernpoint.example' },
    { id: 'm5', owner_user_id: 'u-theo', from: 'rowan@fernpoint.example', to: 'theo@harborline.example', cc: '["avery@harborline.example"]' },
    { id: 'm6', owner_user_id: 'u-theo', from: 'rowan@fernpoint.example', to: 'ops@harborline.example', mailboxOwners: ['u-avery'] },
  ] };
  // m5: Avery was cc'd. m6: a copy sits in Avery's mailbox (a bcc, or another seat filed it first).
  // m4: a sequencer's email nobody owns opens to its participants only (G14), and Avery was not on it.
  assert.deepEqual(threadAsReadBy(thread, avery).messages.map(m => m.id), ['m1', 'm3', 'm5', 'm6']);
  assert.equal(threadAsReadBy({ messages: [thread.messages[1]] }, avery), null, 'nothing of theirs: no read');
  assert.equal(threadAsReadBy(thread, null), thread, 'a system read keeps the thread');
});

// GET-1289: a runner's live read is the day's new conversations. It reads and files like a backfill,
// on the person's plan, but the memory cold start is a backfill's, once.
test("a live read skips the memory cold start; a backfill runs it", async () => {
  for (const live of [true, false]) {
    const job = { job_id: 'j', workspace_id: 'w', contacts: [], state: { own_model: { owner_user_id: 'u' }, filed_only: true, ...(live ? { live: true } : {}) } };
    const b = { select: () => b, eq: () => b, maybeSingle: async () => ({ data: job }), update: () => b, delete: () => b, then: (r) => r({}) };
    let cold = false, flushed = false;
    await runOwnBackfill({ from: () => b }, 'j', {
      sleep: async () => {}, ask: async () => ({ text: '' }), readSlack: null,
      flushSummaries: async () => { flushed = true; },
      relationshipPhase: async () => {}, topicsPhase: async () => ({}),
      readMeetings: async () => ({ read: 0, failed: 0 }), readEmail: async () => {},
      memoryColdStart: async () => { cold = true; },
    });
    assert.equal(flushed, true, 'summaries still refresh on the plan');
    assert.equal(cold, !live);
  }
});

// GET-1316: a workspace reading on its people's plans never let the hourly pass write its pages (that
// would spend our model), so About you froze. The read writes them for its own person, on their plan.
test("a read on someone's plan keeps their Company and About you pages, for that person", async () => {
  for (const live of [true, false]) {
    const job = { job_id: 'j', workspace_id: 'w', contacts: [], state: { own_model: { owner_user_id: 'u-avery' }, filed_only: true, ...(live ? { live: true } : {}) } };
    const b = { select: () => b, eq: () => b, maybeSingle: async () => ({ data: job }), update: () => b, delete: () => b, then: (r) => r({}) };
    const calls = [];
    await runOwnBackfill({ from: () => b }, 'j', {
      sleep: async () => {}, ask: async () => ({ text: '' }), readSlack: null, flushSummaries: async () => {},
      relationshipPhase: async () => {}, topicsPhase: async () => ({}), memoryColdStart: async () => {},
      readMeetings: async () => ({ read: 0, failed: 0 }), readEmail: async () => {},
      selfPages: async (_sb, ws, owner) => { calls.push([ws, owner]); return 1; },
    });
    assert.deepEqual(calls, [['w', 'u-avery']]);
  }
  // A page that fails never fails the read.
  const job = { job_id: 'j', workspace_id: 'w', contacts: [], state: { own_model: { owner_user_id: 'u' }, filed_only: true, live: true } };
  const b = { select: () => b, eq: () => b, maybeSingle: async () => ({ data: job }), update: () => b, delete: () => b, then: (r) => r({}) };
  const out = await runOwnBackfill({ from: () => b }, 'j', {
    sleep: async () => {}, ask: async () => ({ text: '' }), readSlack: null, flushSummaries: async () => {},
    relationshipPhase: async () => {}, topicsPhase: async () => ({}), memoryColdStart: async () => {},
    readMeetings: async () => ({ read: 0, failed: 0 }), readEmail: async () => {},
    selfPages: async () => { throw new Error('model down'); },
  });
  assert.equal(out, 'done');
});
