// Personal and shared routine visibility rules (GET-1087).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { canEditRoutine, canSeeRoutine, createVisibility, visibilityChange, viewerOf } from '../src/lib/routineVisibility.mjs';

test('the rule, pure', () => {
  const shared = { user_id: 'a' }, mine = { user_id: 'm', visibility: 'personal' };
  const member = { userId: 'm', admin: false }, admin = { userId: 'a', admin: true }, keyOnly = { userId: null, admin: true };
  assert.equal(canSeeRoutine(shared, member), true);
  assert.equal(canEditRoutine(shared, member), false);
  assert.equal(canEditRoutine(shared, admin), true);
  assert.equal(canSeeRoutine(mine, member), true);
  assert.equal(canEditRoutine(mine, member), true);
  assert.equal(canSeeRoutine(mine, admin), false, 'an admin does not see a member\'s personal play');
  assert.equal(canEditRoutine(mine, admin), false);
  assert.equal(canSeeRoutine(mine, keyOnly), false);
  assert.equal(canEditRoutine(shared, keyOnly), true, 'an admin workspace key still runs the shared ones');
  assert.deepEqual(createVisibility(undefined, member), { visibility: 'personal' });
  assert.deepEqual(createVisibility(undefined, keyOnly), { visibility: 'shared' });
  assert.equal(createVisibility('shared', member).fail.status, 403);
  assert.deepEqual(createVisibility('shared', admin), { visibility: 'shared' });
  assert.equal(createVisibility('team', admin).fail.status, 400);
  assert.equal(visibilityChange({ user_id: 'a', visibility: 'personal' }, 'shared', admin), null);
  assert.equal(visibilityChange(mine, 'shared', member).status, 403);
  assert.equal(viewerOf({ viewerScope: 'admin', noContent: true, memberUserId: 'no-content' }).userId, null);
});
