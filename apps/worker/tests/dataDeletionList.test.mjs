// The list-only data deletion pass (GET-1455). Since GET-1869 an ended trial or plan drops to Free and
// keeps its data, so nothing is ever due.
// Run: cd apps/worker && node --test tests/dataDeletionList.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { listDueForDeletion } from '../src/workers/dataDeletionList.mjs';
import { memDb } from '../../../packages/core/test/helpers/memDb.mjs';

const DAY = 86_400_000;
const now = Date.parse('2027-01-20T00:00:00Z');
const iso = (ms) => new Date(ms).toISOString();

test('nothing is due: ended trials and plans are on Free and keep their data (GET-1869)', async () => {
  const db = memDb({
    subscriptions: [
      { team_id: 't-old-cancel', status: 'canceled', plan_id: 'level_1', current_period_end: iso(now - 40 * DAY) },
      { team_id: 't-new-cancel', status: 'canceled', plan_id: 'level_1', current_period_end: iso(now - 20 * DAY) },
      { team_id: 't-grace', status: 'canceled', plan_id: 'level_1', current_period_end: iso(now - 2 * DAY) },
      { team_id: 't-old-trial', status: 'trialing', trial_ends_at: iso(now - 31 * DAY) },
      { team_id: 't-trial', status: 'trialing', trial_ends_at: iso(now + 2 * DAY) },
      { team_id: 't-paying', status: 'active', plan_id: 'level_2', stripe_subscription_id: 's' },
    ],
    workspaces: [{ id: 'w1', name: 'Harborline', team_id: 't-old-cancel' }, { id: 'w2', name: 'Tallyline', team_id: 't-old-trial' }],
  });
  const due = await listDueForDeletion(db, now);
  assert.deepEqual(due, []);
  assert.equal(db.tables.workspaces.length, 2, 'nothing deleted');
});
