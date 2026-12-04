// Keep private / Share memory on a call (GET-1390): the card's choice wins, only the owner changes it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { meetingMemory } from '../src/routes/api/meetings.mjs';

const call = (meta, extra = {}) => ({ refs: ['source://wispr/c1'], rows: [{ meta: { owner_user_id: 'u-theo', ...meta } }], ...extra });

test('auto follows the call: a business call\'s memory is shared, any other is not', () => {
  assert.deepEqual(meetingMemory(call({ conversation_class: 'business' }), new Map(), { userId: 'u-theo' }), { choice: 'auto', shared: true, can_change: true });
  assert.equal(meetingMemory(call({ conversation_class: 'partner' }), new Map(), { userId: 'u-theo' }).shared, false);
});

test('Keep private and Share memory win; only the person whose call it is may change it', () => {
  const kept = meetingMemory(call({ conversation_class: 'business' }), new Map([['source://wispr/c1', 'private']]), { userId: 'u-theo' });
  assert.deepEqual([kept.choice, kept.shared], ['private', false]);
  assert.equal(meetingMemory(call({ conversation_class: 'partner' }), new Map([['source://wispr/c1', 'shared']]), { userId: 'u-theo' }).shared, true);
  assert.equal(meetingMemory(call({ conversation_class: 'business' }), new Map(), { userId: 'u-rhea' }).can_change, false);
  assert.equal(meetingMemory(call({ conversation_class: 'business' }, { byShare: true }), new Map(), { userId: 'u-theo' }).can_change, false);
});
