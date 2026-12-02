// GET-1353: an own-plan history read takes 6 meetings and threads at once; hosted reads keep their pace.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ownReadConcurrency, readJobMeetings } from '../src/workers/contactEnrichmentJobs.mjs';

test('six at once by default, 1 to 8 when set', () => {
  assert.equal(ownReadConcurrency(undefined), 6);
  assert.equal(ownReadConcurrency('3'), 3);
  assert.equal(ownReadConcurrency('99'), 8);
  assert.equal(ownReadConcurrency('nope'), 6);
});

test('an own-plan job reads its meetings 6 at a time; a hosted job keeps the default', async () => {
  const seen = [];
  const read = async (_s, _w, opts) => { seen.push(opts.concurrency); return {}; };
  const sb = { from: () => ({ update: () => ({ eq: async () => ({}) }), select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null }) }) }) }) };
  await readJobMeetings(sb, { job_id: 'j', workspace_id: 'w', state: { own_model: { owner_user_id: 'u' } } }, { read });
  await readJobMeetings(sb, { job_id: 'h', workspace_id: 'w', state: {} }, { read });
  assert.deepEqual(seen, [ownReadConcurrency(), undefined]);
});
