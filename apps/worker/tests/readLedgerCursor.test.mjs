// The read ledger sweeps from where it stopped (GET-1555), not from the last billable read.
//
// It used to start each workspace's sweep at its last noema.read, or 60 days back when there was
// none. A workspace whose new claims are not billable (email, notes) never moved that start, so the
// sweep re-read up to 60 days of claims every 15 minutes, which ran the Micro database's CPU out.
// Now each workspace has a cursor: the next sweep starts there, less a 5-minute overlap. Reading
// again is harmless (a conversation bills once: its dedup key). Without the table, nothing changes.
//
// Run: cd apps/worker && node --test tests/readLedgerCursor.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sweepStart, sweepWorkspace, CURSOR_OVERLAP_MS } from '../src/workers/readLedger.mjs';

const WS = 'ws-1';
const NOW = Date.parse('2026-11-24T16:00:00.000Z');

test('the sweep starts at its cursor less the overlap; without one, at the last billable read', () => {
  assert.equal(CURSOR_OVERLAP_MS, 5 * 60_000);
  assert.equal(sweepStart('2026-11-24T15:45:00.000Z', '2026-09-25T00:00:00.000Z'), '2026-11-24T15:40:00.000Z');
  assert.equal(sweepStart(null, '2026-09-25T00:00:00.000Z'), '2026-09-25T00:00:00.000Z');
  assert.equal(sweepStart('not a date', '2026-09-25T00:00:00.000Z'), '2026-09-25T00:00:00.000Z');
});

// A fake: the cursor table (or none), the claims the sweep reads, and what it writes.
function fake({ cursor = null, cursorTable = true, claims = [], lastRead = null } = {}) {
  const log = { claimsFrom: [], upserts: [], inserted: [] };
  const builder = (table) => {
    const q = { table, insert: null, upsert: null, filters: [] };
    const b = new Proxy({}, {
      get(_t, op) {
        if (op === 'then') {
          let res = { data: [], error: null };
          if (q.table === 'read_ledger_cursor') {
            if (!cursorTable) res = { data: null, error: { message: 'relation "public.read_ledger_cursor" does not exist' } };
            else if (q.upsert) { log.upserts.push(q.upsert); res = { data: null, error: null }; }
            else res = { data: cursor ? { swept_to: cursor } : null, error: null };
          }
          if (q.table === 'claims') res = { data: claims, error: null };
          if (q.table === 'observations' && !q.insert) res = { data: lastRead ? [{ observed_at: lastRead }] : [], error: null };
          if (q.table === 'observations' && q.insert) { log.inserted.push(q.insert); res = { data: { id: `o${log.inserted.length}`, ...q.insert }, error: null }; }
          return (ok, ko) => Promise.resolve(res).then(ok, ko);
        }
        if (op === 'insert') return (row) => { q.insert = row; return b; };
        if (op === 'upsert') return (row) => { q.upsert = row; return b; };
        if (op === 'gte') return (col, v) => { if (q.table === 'claims') log.claimsFrom.push(v); return b; };
        return () => b;
      },
    });
    return b;
  };
  return { log, from: builder, rpc: () => Promise.resolve({ data: null, error: null }) };
}

test('a workspace with nothing billable: the next sweep starts where the last one stopped, not 60 days back', async () => {
  const sb = fake({ cursor: '2026-11-24T15:45:00.000Z', claims: [] });
  await sweepWorkspace(sb, WS, { now: NOW });
  assert.deepEqual(sb.log.claimsFrom, ['2026-11-24T15:40:00.000Z']);
  assert.deepEqual(sb.log.upserts.map(u => [u.workspace_id, u.swept_to]), [[WS, new Date(NOW).toISOString()]], 'the cursor moves to when this sweep began');
});

test('the first sweep ever starts at the last billable read (or 60 days back) and then keeps a cursor', async () => {
  const sb = fake({ cursor: null, lastRead: '2026-11-01T00:00:00.000Z' });
  await sweepWorkspace(sb, WS, { now: NOW });
  assert.deepEqual(sb.log.claimsFrom, ['2026-11-01T00:00:00.000Z']);
  assert.equal(sb.log.upserts.length, 1);
});

test('without the cursor table (migration not applied) the sweep works exactly as before', async () => {
  const sb = fake({ cursorTable: false, lastRead: '2026-11-01T00:00:00.000Z', claims: [
    { entity_id: 'e1', valid_from: '2026-11-24T15:50:00.000Z', ref: 'source://justcall/c1', meta: { source_ref: 'source://justcall/c1' } },
  ] });
  const n = await sweepWorkspace(sb, WS, { now: NOW });
  assert.equal(n, 1, 'still bills');
  assert.deepEqual(sb.log.claimsFrom, ['2026-11-01T00:00:00.000Z']);
});

test('a sweep handed `since` (a backfill or a re-run) reads from there and leaves the cursor alone', async () => {
  const sb = fake({ cursor: '2026-11-24T15:45:00.000Z' });
  await sweepWorkspace(sb, WS, { since: '2026-10-01T00:00:00.000Z', now: NOW });
  assert.deepEqual(sb.log.claimsFrom, ['2026-10-01T00:00:00.000Z']);
  assert.equal(sb.log.upserts.length, 0);
});
