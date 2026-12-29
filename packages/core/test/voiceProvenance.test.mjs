import test from 'node:test';
import assert from 'node:assert/strict';
import {
  loadClaimProvenance,
  loadActiveEntityArr,
  loadLiveNoteClaim,
  updateVoiceEvidenceProvenance,
} from '../dist/db/voiceProvenance.js';

function makeFakeSupabase(handlers) {
  return {
    from(table) {
      const state = { table, selectCols: null, filters: [], updatePayload: null };
      const chain = {
        select(cols) { state.selectCols = cols; return chain; },
        update(payload) { state.updatePayload = payload; return chain; },
        eq(col, val) { state.filters.push(['eq', col, val]); return chain; },
        in(col, vals) { state.filters.push(['in', col, vals]); return chain; },
        is(col, val) { state.filters.push(['is', col, val]); return chain; },
        like(col, val) { state.filters.push(['like', col, val]); return chain; },
        order() { return chain; },
        limit() { return chain; },
        maybeSingle() { return Promise.resolve(handlers(state, true)); },
        then(resolve, reject) { return Promise.resolve(handlers(state, false)).then(resolve, reject); },
      };
      return chain;
    },
  };
}

test('loadClaimProvenance never queries non-existent claims.source and hydrates source from observations', async () => {
  const seenSelects = [];
  const db = makeFakeSupabase((state) => {
    seenSelects.push({ table: state.table, cols: state.selectCols });
    if (state.table === 'claims') {
      return {
        data: [
          {
            id: 'c1',
            epistemic_class: 'asserted',
            freshness: 'fresh',
            supporting_observation_ids: ['obs-1'],
            value: { metadata: { confirmed: true, confirmed_by: 'Avery' } },
          },
        ],
        error: null,
      };
    }
    if (state.table === 'observations') {
      return {
        data: [{ id: 'obs-1', source: 'fireflies', source_ref: 'source://fireflies/abc123' }],
        error: null,
      };
    }
    return { data: [], error: null };
  });

  const map = await loadClaimProvenance(db, 'ws-1', ['c1']);
  const claimsQuery = seenSelects.find((s) => s.table === 'claims');
  assert.ok(claimsQuery);
  assert.ok(!/\bsource\b/.test(claimsQuery.cols), 'must not select non-existent claims.source column');
  assert.equal(map.get('c1')?.source, 'fireflies');
  assert.equal(map.get('c1')?.source_ref, 'source://fireflies/abc123');
  assert.equal(map.get('c1')?.epistemic_class, 'asserted');
});

test('loadActiveEntityArr filters invalid_at IS NULL and chunks queries over 200 ids', async () => {
  const calls = [];
  const db = makeFakeSupabase((state) => {
    calls.push(state.filters);
    const ids = state.filters.find((f) => f[0] === 'in' && f[1] === 'entity_id')?.[2] ?? [];
    return {
      data: ids.slice(0, 1).map((id) => ({ entity_id: id, property: 'arr', value: { value: 50000 } })),
      error: null,
    };
  });

  const ids = Array.from({ length: 250 }, (_, i) => `e-${i}`);
  const arr = await loadActiveEntityArr(db, 'ws-1', ids);
  assert.equal(calls.length, 2, 'must chunk 250 entity ids into 2 batches of <=200');
  for (const filters of calls) {
    assert.ok(filters.some((f) => f[0] === 'is' && f[1] === 'invalid_at' && f[2] === null), 'must filter invalid_at IS NULL');
  }
  assert.equal(arr.get('e-0'), 50000);
  assert.equal(arr.get('e-200'), 50000);
});

test('loadLiveNoteClaim guards property LIKE note.% and invalid_at IS NULL and rejects non-UUIDs', async () => {
  let captured = null;
  let queries = 0;
  const db = makeFakeSupabase((state) => {
    queries++;
    captured = state.filters;
    return { data: null, error: null };
  });

  // Non-UUID id returns null without hitting Postgres (avoids 22P02 500)
  const invalid = await loadLiveNoteClaim(db, 'ws-1', 'not-a-uuid');
  assert.equal(invalid, null);
  assert.equal(queries, 0);

  await loadLiveNoteClaim(db, 'ws-1', '11111111-1111-4111-8111-111111111111');
  assert.equal(queries, 1);
  assert.ok(captured.some((f) => f[0] === 'like' && f[1] === 'property' && f[2] === 'note.%'));
  assert.ok(captured.some((f) => f[0] === 'is' && f[1] === 'invalid_at' && f[2] === null));
});

test('updateVoiceEvidenceProvenance surfaces missingMetadataColumn cleanly instead of faking ok', async () => {
  const db = makeFakeSupabase(() => ({
    data: null,
    error: { code: '42703', message: 'column voice_evidence.metadata does not exist' },
  }));

  const res = await updateVoiceEvidenceProvenance(db, 'ws-1', 'ev-1', { metadata: { confirmed: true } });
  assert.equal(res.ok, false);
  assert.equal(res.missingMetadataColumn, true);
});
