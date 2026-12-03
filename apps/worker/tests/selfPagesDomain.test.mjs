// The Company page's domain (GET-1739): the workspace's website or a domain it owns, never a guess
// from a member's email address.
//
// Run: cd apps/worker && node --test tests/selfPagesDomain.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { websiteOf } from '../src/workers/selfPages.mjs';
import { memDb } from '../../../packages/core/test/helpers/memDb.mjs';

test('the website set in General, then an owned domain, and never a member email domain (GET-1739)', async () => {
  const db = memDb({ workspaces: [{ id: 'ws1', website: 'https://www.Harborline.example/about' }] });
  assert.equal(await websiteOf(db, 'ws1'), 'harborline.example');
  const owned = memDb({ workspaces: [{ id: 'ws2', website: null }], workspace_own_domains: [{ workspace_id: 'ws2', domain: 'fernpoint.example' }] });
  assert.equal(await websiteOf(owned, 'ws2'), 'fernpoint.example');
  const none = memDb({ workspaces: [{ id: 'ws3', website: null }], workspace_members: [{ workspace_id: 'ws3', user_id: 'u1' }], users: [{ id: 'u1', email: 'student@college.example' }] });
  assert.equal(await websiteOf(none, 'ws3'), null);
});
