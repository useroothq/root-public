// Personal is private (GET-1143): the book that is the whole workspace less someone's personal records.
// Run: node --test packages/core/test/privateRecords.test.mjs  (after building core)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ExceptSet, withoutPrivate, privateHiddenIds, forgetPrivateIds, readContextBook } from '../dist/index.js';

test('an ExceptSet has everything but the hidden, and cannot be listed', () => {
  const s = new ExceptSet(['x']);
  assert.equal(s.has('a'), true);
  assert.equal(s.has('x'), false);
  assert.ok(s instanceof Set);
  assert.ok(s.size > 1e9, 'too big for any in-query list');
  assert.throws(() => [...s]);
});

test('withoutPrivate: nothing hidden keeps the book, a whole workspace becomes an ExceptSet, a list loses ids', () => {
  assert.equal(withoutPrivate(null, new Set()), null);
  const all = withoutPrivate(null, new Set(['x']));
  assert.equal(all.has('x'), false);
  assert.equal(all.has('y'), true);
  assert.deepEqual([...withoutPrivate(new Set(['x', 'y']), new Set(['x']))], ['y']);
  const both = withoutPrivate(new ExceptSet(['x']), new Set(['z']));
  assert.equal(both.has('x') || both.has('z'), false);
});

const client = (rows, error = null) => ({ rpc: () => ({ range: async () => ({ data: rows, error }) }) });

test('the hidden ids come from private_entity_ids; a failed read is a 503, never "nothing is private"', async () => {
  forgetPrivateIds();
  const got = await privateHiddenIds(client([{ entity_id: 'x', kind: 'account' }]), 'w1', 'u1');
  assert.equal(got.ids.has('x'), true);
  assert.equal(got.kinds.get('x'), 'account');
  forgetPrivateIds();
  await assert.rejects(privateHiddenIds(client(null, { message: 'boom' }), 'w2', 'u1'), (e) => e.status === 503);
});

test('an admin and an open workspace read the whole workspace less the teammate\'s records; the system reads all', async () => {
  forgetPrivateIds();
  const sb = client([{ entity_id: 'x', kind: 'person' }]);
  const admin = await readContextBook(sb, { workspaceId: 'w3', viewerUserId: 'u1', viewerScope: 'admin' });
  assert.equal(admin.has('x'), false);
  assert.equal(admin.has('y'), true);
  assert.equal(await readContextBook(sb, { workspaceId: 'w3', viewerUserId: null, viewerScope: 'admin' }), null);
});
