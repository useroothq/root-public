// A note-taker that gives addresses without names (GET-1174): the person on the call is still created,
// named after the one speaker whose name is in their address. Invented names only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { speakerNameFor } from '../src/utils/resolveMeeting.mjs';

const own = { names: new Set(['ravenholt', 'ravenholtco']) };

test('an address with digits takes the one speaker whose name is in it', () => {
  assert.equal(speakerNameFor('tamsinvale0100@example.com', ['Rav Enholt', 'Tamsin Vale'], [], own), 'Tamsin Vale');
  assert.equal(speakerNameFor('t.vale88@example.com', ['Tamsin Vale', 'Rav Enholt'], [], own), 'Tamsin Vale');
});

test('never us, never someone already matched, never a guess between two', () => {
  assert.equal(speakerNameFor('ravenholt7@example.com', ['Raven Holt'], [], own), null);
  assert.equal(speakerNameFor('tamsinvale1@example.com', ['Tamsin Vale'], [{ first_name: 'Tamsin', last_name: 'Vale' }], own), null);
  assert.equal(speakerNameFor('vale2@example.com', ['Tamsin Vale', 'Orrin Vale'], [], own), null);
  assert.equal(speakerNameFor('qx99@example.com', ['Tamsin Vale'], [], own), null);
  assert.equal(speakerNameFor('tamsin1@example.com', ['Tamsin', 'Speaker 2'], [], own), null);
});

test('the only unnamed address and the only unmatched speaker are one person', () => {
  assert.equal(speakerNameFor('qx99@example.com', ['Rav Enholt', 'Tamsin Vale'], [], own, { alone: true }), 'Tamsin Vale');
  assert.equal(speakerNameFor('qx99@example.com', ['Tamsin Vale', 'Orrin Pike'], [], own, { alone: true }), null);
  assert.equal(speakerNameFor('qx99@example.com', ['Tamsin Vale'], [], own, { alone: false }), null);
});

test('a stand-in label never names a new person (GET-1808)', () => {
  assert.equal(speakerNameFor('x7@example.com', ['Unknown Speaker'], [], own, { alone: true }), null);
  assert.equal(speakerNameFor('x7@example.com', ['Speaker B'], [], own, { alone: true }), null);
  assert.equal(speakerNameFor('x7@example.com', ['Tamsin Vale'], [], own, { alone: true }), 'Tamsin Vale');
});
