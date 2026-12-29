// Closing a task is one edit on every surface (GET-830): the Tasks page, the bulk route and the
// public API all go through statusValue. The pure halves.
//
// Run: node --test packages/core/test/taskStatus.test.mjs   (after `tsc`)

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseTaskId, taskIdOf, statusValue, planBulk, applyBulkStatus,
  parseLinearIssueKey, normalizeLinearIssues, normalizeProgressNote,
  linearIssuesOf, progressNoteOf, planTaskProgress, progressValue, applyTaskProgress,
  MAX_LINEAR_ISSUES, MAX_PROGRESS_NOTE_CHARS,
} from '../dist/services/taskStatus.mjs';
import { derivedSources } from '../dist/privacy/messagePrivacy.mjs';

const ACC = '11111111-1111-4111-8111-111111111111';
const NOW = '2026-10-11T12:00:00.000Z';

test('a task id is <uuid>:action_item.*, nothing else', () => {
  assert.deepEqual(parseTaskId(`${ACC}:action_item.meeting_m1_0`), { entityId: ACC, property: 'action_item.meeting_m1_0' });
  assert.equal(taskIdOf(ACC, 'action_item.x'), `${ACC}:action_item.x`);
  for (const bad of [null, '', 'action_item.x', `${ACC}:title`, `not-a-uuid:action_item.x`, `${ACC}:action_item.${'x'.repeat(300)}`]) {
    assert.equal(parseTaskId(bad), null, String(bad));
  }
});

test('done by hand is the page tick; a reason replaces the stock line', () => {
  const prev = { title: 'Send the deck', status: 'open', quote: 'I will send the deck' };
  assert.deepEqual(statusValue(prev, 'done', NOW), {
    ...prev, status: 'done', completed_at: NOW, completed_reason: 'you marked it done', completed_by: 'user',
    completed_evidence: null, reopened_at: null,
  });
  assert.equal(statusValue(prev, 'done', NOW, { reason: '  deck sent\n10 Oct ' }).completed_reason, 'deck sent 10 Oct');
  assert.equal(statusValue(prev, 'done', NOW, { reason: '   ' }).completed_reason, 'you marked it done');
});

test('reopening a closed task stamps reopened_at and clears the close', () => {
  const v = statusValue({ title: 'x', status: 'done', completed_by: 'auto', completed_evidence: { id: 'e' } }, 'open', NOW);
  assert.equal(v.status, 'open');
  assert.equal(v.reopened_at, NOW);
  assert.equal(v.completed_by, null);
  assert.deepEqual(v.completed_evidence, { id: 'e' });
});

test('planBulk: one result per id, writes only for rows that exist', () => {
  const asked = [`${ACC}:action_item.a`, 'junk', `${ACC}:action_item.missing`].map((id) => ({ id, parsed: parseTaskId(id) }));
  const rows = [{ id: 'c1', entity_id: ACC, property: 'action_item.a', value: { title: 'A', status: 'open' } }];
  const { writes, results } = planBulk(asked, rows, 'done', NOW, { reason: 'sent' });
  assert.equal(writes.length, 1);
  assert.equal(writes[0].value.completed_reason, 'sent');
  assert.deepEqual(results.map((r) => r.error ?? 'ok'), ['ok', 'invalid_id', 'not_found']);
});

test('applyBulkStatus with claimRows touches only those rows and runs the hook', async () => {
  const updates = [];
  const supabase = { from: () => ({ update: (patch) => ({ eq: () => ({ eq: async () => { updates.push(patch.value); return { error: null }; } }) }) }) };
  const hooked = [];
  const asked = [`${ACC}:action_item.a`, `${ACC}:action_item.hidden`].map((id) => ({ id, parsed: parseTaskId(id) }));
  const claimRows = [{ id: 'c1', entity_id: ACC, property: 'action_item.a', value: { title: 'A', status: 'open' } }];
  const results = await applyBulkStatus(supabase, 'ws', asked, 'done', { claimRows, onWritten: async (w) => { hooked.push(w.id); } });
  assert.deepEqual(results.map((r) => r.ok), [true, false]);
  assert.equal(results[1].error, 'not_found');
  assert.equal(updates.length, 1);
  assert.equal(updates[0].status, 'done');
  assert.deepEqual(hooked, [`${ACC}:action_item.a`]);
});

test('parseLinearIssueKey accepts team-number keys and Linear issue URLs only (GET-1943)', () => {
  assert.equal(parseLinearIssueKey('get-1942'), 'GET-1942');
  assert.equal(parseLinearIssueKey('  ENG-42 '), 'ENG-42');
  assert.equal(parseLinearIssueKey('https://linear.app/getassetly/issue/GET-1943/inbox-commitments'), 'GET-1943');
  assert.equal(parseLinearIssueKey('https://linear.app/issue/OPS2-7'), 'OPS2-7');
  for (const bad of [null, '', '1942', 'GET-', '-12', 'https://evil.example/issue/GET-1', 'GET-1942; DROP TABLE', 'A-123456789']) {
    assert.equal(parseLinearIssueKey(bad), null, String(bad));
  }
});

test('normalizeLinearIssues deduplicates, uppercases, and rejects invalid or oversized lists (GET-1943)', () => {
  assert.deepEqual(normalizeLinearIssues(['get-1941', 'GET-1942', 'https://linear.app/team/issue/GET-1941/slug']), {
    issues: ['GET-1941', 'GET-1942'],
  });
  assert.deepEqual(normalizeLinearIssues([]), { issues: [] });
  assert.equal(normalizeLinearIssues('GET-1941').error, 'invalid_linear_issues');
  assert.equal(normalizeLinearIssues(['GET-1941', 'not-a-key']).error, 'invalid_linear_issue');
  const tooMany = Array.from({ length: MAX_LINEAR_ISSUES + 1 }, (_, i) => `GET-${i + 1}`);
  assert.equal(normalizeLinearIssues(tooMany).error, 'too_many_linear_issues');
});

test('normalizeProgressNote trims, preserves newlines, clears on empty, and enforces length cap (GET-1943)', () => {
  assert.deepEqual(normalizeProgressNote(null), { note: null });
  assert.deepEqual(normalizeProgressNote('   '), { note: null });
  assert.deepEqual(normalizeProgressNote('  Shipped PR 1\r\nStarting PR 2  '), { note: 'Shipped PR 1\nStarting PR 2' });
  assert.equal(normalizeProgressNote(123).error, 'invalid_progress_note');
  const long = 'a'.repeat(MAX_PROGRESS_NOTE_CHARS + 50);
  assert.equal(normalizeProgressNote(long).note.length, MAX_PROGRESS_NOTE_CHARS);
});

test('progressValue merges Linear issues, notes, and status while preserving quote and provenance (GET-1943)', () => {
  const prev = { title: 'Ship Post-Meeting Brief', status: 'open', quote: 'Let us ship this natively', linear_issues: ['GET-1941'] };
  const added = progressValue(prev, { addLinearIssues: ['GET-1942', 'GET-1941'], note: 'PR 1 merged' }, NOW);
  assert.deepEqual(added.linear_issues, ['GET-1941', 'GET-1942']);
  assert.equal(added.progress_note, 'PR 1 merged');
  assert.equal(added.progress_updated_at, NOW);
  assert.equal(added.quote, 'Let us ship this natively');
  assert.equal(added.status, 'open');

  const removed = progressValue(added, { removeLinearIssues: ['GET-1941'], status: 'done', reason: 'All shipped' }, NOW);
  assert.deepEqual(removed.linear_issues, ['GET-1942']);
  assert.equal(removed.progress_note, 'PR 1 merged');
  assert.equal(removed.status, 'done');
  assert.equal(removed.completed_reason, 'All shipped');

  assert.deepEqual(linearIssuesOf(removed), ['GET-1942']);
  assert.equal(progressNoteOf(removed), 'PR 1 merged');
});

test('planTaskProgress rejects capacity overflow and applies removals before additions (GET-1943)', () => {
  const full = Array.from({ length: MAX_LINEAR_ISSUES }, (_, i) => `GET-${i + 1}`);
  const prev = { title: 'Full task', status: 'open', linear_issues: full };

  // Adding a 21st key fails explicitly instead of silently dropping it
  const over = planTaskProgress(prev, { addLinearIssues: ['GET-999'] }, NOW);
  assert.equal(over.error, 'too_many_linear_issues');
  assert.equal(over.max, MAX_LINEAR_ISSUES);

  // Removing one and adding one at capacity succeeds
  const swapped = planTaskProgress(prev, { removeLinearIssues: ['GET-1'], addLinearIssues: ['GET-999'] }, NOW);
  assert.equal(swapped.error, undefined);
  assert.equal(swapped.value.linear_issues.length, MAX_LINEAR_ISSUES);
  assert.ok(!swapped.value.linear_issues.includes('GET-1'));
  assert.ok(swapped.value.linear_issues.includes('GET-999'));
});

test('applyTaskProgress retries on concurrent status change without undoing it, and skips hook on conflict (GET-1943)', async () => {
  // Simulate a live claim table where status flipped to 'done' concurrently between initial read and attempt 0 update
  let stored = {
    id: 'c1',
    workspace_id: 'ws',
    entity_id: ACC,
    property: 'action_item.internal_granola_1_0_0',
    invalid_at: null,
    value: { title: 'Ship inbox', status: 'done', completed_reason: 'shipped', quote: 'Private quote' },
  };
  const makeSupabase = ({ alwaysConflict = false } = {}) => ({
    from: () => ({
      select: () => ({
        eq() { return this; },
        is() { return this; },
        maybeSingle: async () => ({ data: stored.invalid_at ? null : { ...stored, value: { ...stored.value } }, error: null }),
      }),
      update: (patch) => {
        const filters = [];
        const q = {
          eq(col, val) { filters.push(['eq', col, val]); return q; },
          is(col, val) { filters.push(['is', col, val]); return q; },
          select: async () => {
            if (alwaysConflict || stored.invalid_at !== null) return { data: [], error: null };
            const match = filters.every(([op, col, val]) => {
              const actual = col === 'value->>status' ? (stored.value?.status ?? null)
                : col === 'value->>progress_rev' ? (stored.value?.progress_rev == null ? null : String(stored.value.progress_rev))
                : stored[col];
              return op === 'is' ? actual === val : actual === val;
            });
            if (!match) return { data: [], error: null };
            stored = { ...stored, value: patch.value };
            return { data: [{ id: stored.id }], error: null };
          },
        };
        return q;
      },
    }),
  });

  // Stale caller snapshot still thought status was 'open'
  const staleRow = {
    id: 'c1',
    entity_id: ACC,
    property: 'action_item.internal_granola_1_0_0',
    value: { title: 'Ship inbox', status: 'open', quote: 'Private quote' },
  };
  let hooked = null;
  const out = await applyTaskProgress(makeSupabase(), 'ws', staleRow, { addLinearIssues: ['GET-1943'], note: 'Linked' }, {
    now: NOW,
    onWritten: async (info) => { hooked = info; },
  });
  assert.equal(out.ok, true);
  // Concurrent status='done' was preserved on retry, not overwritten back to 'open'
  assert.equal(stored.value.status, 'done');
  assert.deepEqual(stored.value.linear_issues, ['GET-1943']);
  assert.equal(stored.value.progress_note, 'Linked');
  assert.equal(stored.value.quote, 'Private quote');
  assert.equal(hooked.id, `${ACC}:action_item.internal_granola_1_0_0`);

  // Exhausted conflict returns error='conflict' and never invokes onWritten
  let conflictHookCalled = false;
  const conflictOut = await applyTaskProgress(makeSupabase({ alwaysConflict: true }), 'ws', staleRow, { note: 'Lost' }, {
    now: NOW,
    maxRetries: 2,
    onWritten: async () => { conflictHookCalled = true; },
  });
  assert.equal(conflictOut.ok, false);
  assert.equal(conflictOut.error, 'conflict');
  assert.equal(conflictHookCalled, false);
});

test('derivedSources recognizes internal meeting source_id refs for privacy filtering (GET-1943)', () => {
  const src = derivedSources({
    property: 'action_item.internal_granola_abc_0_0',
    value: { source_type: 'internal_meeting', source_id: 'source://granola/not_abc', internal_meeting: true },
  });
  assert.equal(src.meetingRef, 'source://granola/not_abc');
});
