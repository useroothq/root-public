// PATCH /api/users/me forgets the cached signed-in user (GET-1160). lib/auth caches ensureUserAndTeam
// for 30s, so without this the /me right after a picture or name save answers with the old row and
// the upload looks like it did nothing.
//
// Run: node --test apps/api/tests/usersMeCache.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const src = readFileSync(new URL('../src/routes/api/users.mjs', import.meta.url), 'utf8');

test('PATCH /me clears the auth cache after the update, before it answers', () => {
  const patch = src.slice(src.indexOf("usersRouter.patch('/me'"), src.indexOf('// POST /api/users/me/default-signature'));
  const update = patch.indexOf(".from('users').update(updateData)");
  const forget = patch.indexOf('invalidateAuthCache(req.user?.id)');
  const answer = patch.indexOf('res.json({ user: updatedUser })');
  assert.ok(update > 0 && forget > update && answer > forget, 'update, then invalidateAuthCache, then the response');
});
