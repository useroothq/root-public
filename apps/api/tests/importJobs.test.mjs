// A CSV import is its own job (GET-1197): the import modal reads only import rows, never the
// Gmail history sync or the workspace backfill that share contact_enrichment_jobs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { activeImportJob, importJobState, CSV_IMPORT } from '../src/lib/importJobs.mjs';

// Filters on `state->>key` read the key from the row's state, as Postgres does.
const valueOf = (row, col) => {
  const m = col.match(/^state->>(.+)$/);
  if (!m) return row[col];
  const v = row.state?.[m[1]];
  return v == null ? null : String(v);
};

function fake(rows) {
  return {
    from() {
      const filters = [];
      const q = {
        select() { return q; },
        eq(c, v) { filters.push(r => valueOf(r, c) === v); return q; },
        in(c, v) { filters.push(r => v.includes(valueOf(r, c))); return q; },
        order() { return q; }, limit() { return q; },
        async maybeSingle() {
          const hits = rows.filter(r => filters.every(f => f(r))).sort((a, b) => b.created_at.localeCompare(a.created_at));
          return { data: hits[0] ?? null };
        },
      };
      return q;
    },
  };
}

const sync = { job_id: 'sync', workspace_id: 'w', status: 'running', created_at: '2026-11-08T10:00:00Z', state: { sync_only: true, reason: 'connect:gmail_oauth' } };
const backfill = { job_id: 'backfill', workspace_id: 'w', status: 'running', created_at: '2026-11-08T10:05:00Z', state: { started_at: '2026-11-08T10:05:00Z' } };
const untagged = { job_id: 'old', workspace_id: 'w', status: 'pending', created_at: '2026-11-08T10:06:00Z', state: null };

test('a running history sync or backfill is not an import', async () => {
  assert.equal(await activeImportJob(fake([sync, backfill, untagged]), 'w'), null);
});

test('a running CSV import is found, and only in its own workspace', async () => {
  const csv = { job_id: 'csv', workspace_id: 'w', status: 'pending', created_at: '2026-11-08T09:00:00Z', state: importJobState() };
  assert.equal((await activeImportJob(fake([sync, backfill, csv]), 'w'))?.job_id, 'csv');
  assert.equal(await activeImportJob(fake([csv]), 'other'), null);
});

test('a finished CSV import is not active', async () => {
  const done = { job_id: 'csv', workspace_id: 'w', status: 'done', created_at: '2026-11-08T09:00:00Z', state: { ...importJobState(), contacts: [] } };
  assert.equal(await activeImportJob(fake([done]), 'w'), null);
});

test('an import job is tagged so the worker keeps the tag beside its progress', () => {
  assert.deepEqual(importJobState(), { import: CSV_IMPORT });
});

test('no workspace, no lookup', async () => {
  assert.equal(await activeImportJob(fake([sync]), ''), null);
});
