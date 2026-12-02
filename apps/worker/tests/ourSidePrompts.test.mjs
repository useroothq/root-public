// Our own people stay out of the account's world (GET-761): the workspace's members and company,
// read through loadOurSide, are named once each.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ourSideNamesList } from '../src/signals/extractionText.mjs';

test('our side names each person and the company once', () => {
  assert.equal(ourSideNamesList({ teamNames: ['A B', 'A B'], companyName: 'A B' }), '"A B"');
});
