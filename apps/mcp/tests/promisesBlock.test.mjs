// brief lists what our side promised them first, with whether each is logged, known to whoever delivers
// it and on the roadmap, and the source of each answer (GET-1856). Invented names only.
//
// Run: node --test apps/mcp/tests/promisesBlock.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { promisesLines } from '../src/server.js';

test('a checked promise: what, by when, who to whom on which call, and each answer with its source', () => {
  const lines = promisesLines([{
    deliverable: 'Jira sync: tickets and status, both ways', due_phrase: 'before your renewal', due_at: '2027-03-31',
    promised_by: 'Theo Lind', promised_to: 'Mara Fenwick', source_title: 'Pricing call', said_at: '2026-08-20T10:00:00Z', quote: 'live before your renewal',
    check: { logged: 'no', known_to_delivery: 'no', on_roadmap: 'no', delivered: 'unknown',
      evidence: { logged: [], known_to_delivery: [{ fact_id: 'f-2', at: '2026-10-02T10:05:00Z', source_title: 'Check-in' }], on_roadmap: [{ brain_path: 'brain/objections/integrations.md' }], delivered: [] } },
  }]);
  assert.deepEqual(lines, [
    'PROMISES WE MADE (1):',
    '  Jira sync: tickets and status, both ways  ·  due before your renewal (2027-03-31)',
    '    promised by Theo Lind to Mara Fenwick on Pricing call (2026-08-20): "live before your renewal"',
    '    not logged in the CRM · the people delivering it did not know (Check-in 2026-10-02) · not on the roadmap (brain/objections/integrations.md)',
    '',
  ]);
});

test('no promises print nothing; one not yet checked says so', () => {
  assert.deepEqual(promisesLines([]), []);
  assert.deepEqual(promisesLines(undefined), []);
  const lines = promisesLines([{ deliverable: 'First two months free', promised_by: 'Theo Lind', check: null }]);
  assert.equal(lines[1], '  First two months free  ·  no date said');
  assert.match(lines[3], /not checked yet/);
});
