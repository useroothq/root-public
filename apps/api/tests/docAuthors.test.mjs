// Created by in Artifacts > Pages and Reports (GET-1386): the person whose agent or workflow wrote the
// page, read from documents.author_user_id. Nothing on file: blank, never a guess.
import { test } from 'node:test';
import assert from 'node:assert/strict';

process.env.SUPABASE_URL ??= 'http://fake-supabase.test';
process.env.SUPABASE_SERVICE_ROLE_KEY ??= 'service-role-test';
const { authorsOf } = await import('../src/routes/api/docs.mjs');

const users = [{ id: 'u1', name: 'Olive Owner', email: 'olive@harborline.example', profile_picture_url: 'o.png' }, { id: 'u2', name: null, email: 'rep@harborline.example' }];
const db = { from: () => ({ select() { return this; }, in: (_k, ids) => Promise.resolve({ data: users.filter(u => ids.includes(u.id)), error: null }) }) };

test('a page names who wrote it, and an unknown author stays blank', async () => {
  const m = await authorsOf(db, ['u1', 'u2', null, 'u1']);
  assert.deepEqual(m.get('u1'), { id: 'u1', name: 'Olive Owner', avatar: 'o.png' });
  assert.equal(m.get('u2').name, 'rep@harborline.example');
  assert.equal(m.get(null), undefined);
  assert.equal((await authorsOf(db, [null])).size, 0);
});
