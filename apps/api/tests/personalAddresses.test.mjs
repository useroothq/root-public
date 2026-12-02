// "Personal addresses" values (GET-1346).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PERSONAL_ADDRESSES, personalAddressesOf } from '../src/lib/personalAddresses.mjs';

test('Keep private, Share or Skip; the old track and nothing read as private', () => {
  assert.deepEqual(PERSONAL_ADDRESSES, ['private', 'share', 'skip']);
  assert.equal(personalAddressesOf('share'), 'share');
  assert.equal(personalAddressesOf('skip'), 'skip');
  assert.equal(personalAddressesOf('private'), 'private');
  assert.equal(personalAddressesOf('track'), 'private');
  assert.equal(personalAddressesOf(null), 'private');
});
