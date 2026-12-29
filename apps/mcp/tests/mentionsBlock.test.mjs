import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mentionsBlock, buildFindQuery } from '../src/server.js';

test('mentionsBlock formats second-hand mentions with kind, summary, quote, and provenance', () => {
  const lines = mentionsBlock([
    {
      kind: 'vendor_tool',
      summary: 'Used for waterfall enrichment.',
      quote: 'We pipe everything through Clay before HubSpot.',
      mentioned_by: 'Daniel Murray',
      source: 'Fireflies',
      occurred_at: new Date().toISOString(),
    },
  ]);
  assert.match(lines[0], /MENTIONED IN CONVERSATIONS \(1 — second-hand\):/);
  assert.match(lines[1], /\[vendor tool\] Used for waterfall enrichment\./);
  assert.match(lines[1], /by Daniel Murray · Fireflies/);
  assert.match(lines[2], /"We pipe everything through Clay before HubSpot\."/);
});

test('mentionsBlock returns empty array when no mentions exist', () => {
  assert.deepEqual(mentionsBlock([]), []);
  assert.deepEqual(mentionsBlock(null), []);
});

test('buildFindQuery routes kind=mentions to /v2/accounts/mentions with mention filters', () => {
  const out = buildFindQuery({
    kind: 'mentions',
    search: 'Clay',
    filters: { mention_kind: 'vendor_tool', entity_type: 'company', status: 'parked' },
    limit: 25,
  });
  assert.equal(out.path, '/v2/accounts/mentions');
  assert.deepEqual(out.query, {
    search: 'Clay',
    mention_kind: 'vendor_tool',
    entity_type: 'company',
    status: 'parked',
    limit: 25,
  });
});
