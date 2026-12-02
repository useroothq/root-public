// Has this person's history been read since their sync (GET-1205): the top bar's Sync done button.
// Run: node --test apps/api/tests/historyRead.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { historyReadState } from '../src/lib/historyRead.mjs';

const own = (status, extra = {}) => ({ status, done: status === 'done', created_at: '2026-11-05T00:00:00Z', owner: 'u', own_owner: 'u', ...extra });
const hosted = (status, extra = {}) => ({ status, done: status === 'done', created_at: '2026-11-05T00:00:00Z', owner: null, own_owner: null, ...extra });
const founder = { userId: 'u', ownerUserId: null };

test('nothing read yet is none', () => {
  assert.equal(historyReadState([], founder), 'none');
  assert.equal(historyReadState(null, founder), 'none');
});

test("a founder's own-plan read counts, though the workspace's jobs are owner-less", () => {
  assert.equal(historyReadState([own('own_model_pending')], founder), 'running');
  assert.equal(historyReadState([own('own_model_running')], founder), 'running');
  assert.equal(historyReadState([own('done')], founder), 'done');
});

test('an own-plan read nobody answers is paused, not running', () => {
  assert.equal(historyReadState([own('paused_own_model')], founder), 'paused');
});

test("a teammate's own-plan read is not mine", () => {
  assert.equal(historyReadState([own('done', { owner: 'x', own_owner: 'x' })], founder), 'none');
});

test("a read we run is the seat's: the workspace's for a founder, the member's own for a member", () => {
  assert.equal(historyReadState([hosted('running')], founder), 'running');
  assert.equal(historyReadState([hosted('done')], founder), 'done');
  assert.equal(historyReadState([hosted('done')], { userId: 'm', ownerUserId: 'm' }), 'none');
  assert.equal(historyReadState([hosted('done', { owner: 'm' })], { userId: 'm', ownerUserId: 'm' }), 'done');
});

test('waiting for a yes, failed or cancelled has not run', () => {
  for (const s of ['paused_awaiting_confirmation', 'failed', 'cancelled']) assert.equal(historyReadState([hosted(s)], founder), 'none', s);
});

test('a read from before the latest sync finished does not cover it', () => {
  const since = '2026-11-06T00:00:00Z';
  assert.equal(historyReadState([own('done')], { ...founder, since }), 'none');
  assert.equal(historyReadState([own('done', { created_at: '2026-11-07T00:00:00Z' })], { ...founder, since }), 'done');
});

test('running wins over an earlier finished read', () => {
  assert.equal(historyReadState([own('own_model_running'), own('done')], founder), 'running');
});

// ── GET-1208: Backfilling 34%, its time left, then Backfill done until the report is opened ──
import { backfillProgress, etaSeconds, historyReadDetail, ETA_MIN_MS } from '../src/lib/historyRead.mjs';

const T0 = Date.parse('2026-11-08T10:00:00Z');
const at = (min) => new Date(T0 + min * 60_000).toISOString();
const rp = (extra = {}) => ({
  phases: { meetings: { done: 100, total: 100, finished: true }, slack: { done: 0, total: 0, finished: true }, email: { done: 1140, total: 3500 } },
  percent: 34, run_started_at: at(0), run_done_start: 100, updated_at: at(60), ...extra,
});

test('the percent is of every phase, never back, and 99 at most', () => {
  const p = backfillProgress(rp(), { status: 'own_model_running', now: T0 + 60 * 60_000 });
  assert.equal(p.done, 1240);
  assert.equal(p.total, 3600);
  assert.equal(p.percent, 34);
  assert.equal(p.unit, 'conversations');
  assert.equal(backfillProgress(rp({ percent: 40 }), { status: 'own_model_running' }).percent, 40, 'the most it has shown');
  const all = rp({ phases: { meetings: { done: 1, total: 1 }, slack: { done: 0, total: 0 }, email: { done: 9, total: 9 } } });
  assert.equal(backfillProgress(all, { status: 'own_model_running' }).percent, 99);
});

test('no percent until every phase has a size, and nothing at all before a count', () => {
  assert.equal(backfillProgress(null), null);
  assert.equal(backfillProgress({ phases: {} }), null);
  const p = backfillProgress({ phases: { meetings: { done: 3, total: 10 } } }, { status: 'own_model_running' });
  assert.equal(p.percent, null);
  assert.equal(p.total, null);
  assert.equal(p.eta_seconds, null);
});

test("time left is this run's real rate: 1,140 read in an hour, 2,360 to go is about two hours", () => {
  const p = backfillProgress(rp(), { status: 'own_model_running', now: T0 + 60 * 60_000 });
  assert.equal(p.eta_seconds, Math.round(2360 / (1140 / 3600_000) / 1000));
  assert.ok(p.eta_seconds > 7000 && p.eta_seconds < 7600);
});

test('no time left without enough signal, when stale, or when the run is not running', () => {
  // 10 read of 3,600 in 2 minutes: under 2% and under 5 minutes.
  assert.equal(etaSeconds({ done: 110, total: 3600, runDoneStart: 100, runStartedAt: at(0), updatedAt: at(2), now: T0 + 2 * 60_000 }), null);
  // Same reads, but 5 minutes in: enough.
  assert.ok(etaSeconds({ done: 110, total: 3600, runDoneStart: 100, runStartedAt: at(0), updatedAt: at(5), now: T0 + ETA_MIN_MS }) > 0);
  // No count for 20 minutes: maybe gone, so no estimate.
  assert.equal(etaSeconds({ done: 1240, total: 3600, runDoneStart: 100, runStartedAt: at(0), updatedAt: at(40), now: T0 + 60 * 60_000 }), null);
  // Nothing read this run: no rate, no estimate. Never a timer.
  assert.equal(etaSeconds({ done: 100, total: 3600, runDoneStart: 100, runStartedAt: at(0), updatedAt: at(59), now: T0 + 60 * 60_000 }), null);
  assert.equal(backfillProgress(rp(), { status: 'paused_own_model', now: T0 + 60 * 60_000 }).eta_seconds, null);
});

test('a running own-plan read carries its progress; a done one offers its report until opened', () => {
  const running = own('own_model_running', { job_id: 'j', read_progress: rp() });
  const d = historyReadDetail([running], founder, T0 + 60 * 60_000);
  assert.equal(d.state, 'running');
  assert.equal(d.progress.percent, 34);
  assert.equal(d.report, null);
  const done = own('done', { job_id: 'j', updated_at: at(0) });
  assert.deepEqual(historyReadDetail([done], founder, T0).report, { job_id: 'j', seen: false, artifact_id: null });
  assert.deepEqual(historyReadDetail([{ ...done, report_seen_at: at(1) }], founder, T0).report, { job_id: 'j', seen: true, artifact_id: null });
  // GET-1340: the backfill report under Artifacts, once the read wrote one.
  assert.equal(historyReadDetail([{ ...done, report_artifact_id: 'r1' }], founder, T0).report.artifact_id, 'r1');
  assert.equal(historyReadDetail([done], founder, T0 + 30 * 86_400_000).report, null, 'an old backfill does not offer one');
  assert.equal(historyReadDetail([hosted('done', { job_id: 'h', updated_at: at(0) })], founder, T0).report, null, 'a read we ran is not their model reading for them');
});

// ── What the running backfill has filed so far (GET-1211) ────────────────────────────────────────
import { shapeReadCounts, runningOwnRead, readCounts, cachedReadCounts } from '../src/lib/historyRead.mjs';

test('the three counts are whole numbers, signals never more than facts, and all or none', () => {
  assert.deepEqual(shapeReadCounts({ facts: 42, signals: 7, commitments: 5 }), { facts: 42, signals: 7, commitments: 5 });
  assert.deepEqual(shapeReadCounts({ facts: 3, signals: 9, commitments: 0 }), { facts: 3, signals: 3, commitments: 0 });
  assert.equal(shapeReadCounts({ facts: 42, signals: null, commitments: 5 }), null, 'a count that failed hides the row');
  assert.equal(shapeReadCounts({ facts: -1, signals: 0, commitments: 0 }), null);
  assert.equal(shapeReadCounts(null), null);
});

test('the counts are for the running own-plan read, not a done one or one we ran', () => {
  const running = own('own_model_running', { job_id: 'r' });
  assert.equal(runningOwnRead([running, own('done', { job_id: 'd' })], founder).job_id, 'r');
  assert.equal(runningOwnRead([own('done')], founder), null);
  assert.equal(runningOwnRead([hosted('running')], founder), null);
  assert.equal(runningOwnRead([own('own_model_running', { owner: 'x', own_owner: 'x' })], founder), null, "someone else's");
});

/** A Supabase stand-in that records each count query's filters and answers from `answer`. */
function fakeSupabase(answer) {
  const queries = [];
  return {
    queries,
    from(table) {
      const q = { table, filters: [], opts: null };
      queries.push(q);
      const b = {
        select: (_c, opts) => { q.opts = opts; return b; },
        then: (ok, bad) => Promise.resolve(answer(q)).then(ok, bad),
      };
      for (const m of ['eq', 'like', 'is', 'gte', 'in', 'or']) b[m] = (...a) => { q.filters.push([m, ...a]); return b; };
      return b;
    },
  };
}
const has = (q, ...f) => q.filters.some(x => JSON.stringify(x) === JSON.stringify(f));

test("facts, signals and commitments are cheap head counts of what this person's read filed since it began", async () => {
  const sb = fakeSupabase((q) => {
    if (has(q, 'like', 'property', 'action_item.%')) return { count: 5 };
    return { count: q.filters.some(f => f[0] === 'in') ? 7 : 42 };
  });
  const job = { job_id: 'j', created_at: '2026-11-08T09:00:00Z', own_owner: 'u' };
  assert.deepEqual(await readCounts(sb, 'ws', job), { facts: 42, signals: 7, commitments: 5 });
  assert.equal(sb.queries.length, 3);
  for (const q of sb.queries) {
    assert.equal(q.table, 'claims');
    assert.deepEqual(q.opts, { count: 'exact', head: true });
    assert.ok(has(q, 'eq', 'workspace_id', 'ws') && has(q, 'is', 'invalid_at', null) && has(q, 'gte', 'computed_at', job.created_at));
  }
  const [facts, signals, tasks] = sb.queries;
  assert.ok(has(facts, 'like', 'property', 'note.%') && has(facts, 'eq', 'value->metadata->>own_model', 'true'));
  assert.ok(has(facts, 'or', 'value->metadata->>own_owner_user_id.eq.u,value->metadata->>own_owner_user_id.is.null'));
  assert.ok(has(signals, 'in', 'value->>category', ['buying_signal', 'expansion_signal']));
  assert.ok(has(tasks, 'eq', 'value->>own_owner_user_id', 'u') && has(tasks, 'or', 'value->>status.is.null,value->>status.eq.open'));
});

test('a count that errors says nothing rather than zero', async () => {
  const sb = fakeSupabase((q) => (has(q, 'like', 'property', 'action_item.%') ? { count: null, error: { message: 'timeout' } } : { count: 1 }));
  assert.equal(await readCounts(sb, 'ws', { job_id: 'j', created_at: '2026-11-08T09:00:00Z', own_owner: 'u' }), null);
  assert.equal(await readCounts(sb, 'ws', { job_id: 'j', created_at: null, own_owner: 'u' }), null);
});

test('the counts are cached for 30 seconds per job, and a failed count keeps the last', async () => {
  let calls = 0;
  const count = async () => { calls++; return calls === 3 ? null : { facts: calls, signals: 0, commitments: 0 }; };
  const job = { job_id: `cache-${Date.now()}` };
  assert.equal((await cachedReadCounts(null, 'ws', job, { now: 0, count })).facts, 1);
  assert.equal((await cachedReadCounts(null, 'ws', job, { now: 10_000, count })).facts, 1, 'cached');
  assert.equal((await cachedReadCounts(null, 'ws', job, { now: 31_000, count })).facts, 2);
  assert.equal((await cachedReadCounts(null, 'ws', job, { now: 62_000, count })).facts, 2, 'a failure keeps the last');
});
