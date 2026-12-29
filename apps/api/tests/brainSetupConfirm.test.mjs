// GET-1675: in a chat, setup research goes into the Brain only once the user approved it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setupConfirmGate } from '../src/lib/gtmBrain.mjs';

test('a setup item without the user\'s approval is refused with what to ask', () => {
  const r = setupConfirmGate({ step: 'competitors', section: 'competitors', title: 'Tallyline' });
  assert.equal(r.error, 'confirm_first');
  assert.equal(r.step, 'competitors');
  assert.match(r.detail, /Nothing goes into the Brain before the user approves it/);
  assert.match(r.detail, /Keep the ones you run into in deals/);
  assert.match(r.detail, /confirmed: true/);
  assert.equal(setupConfirmGate({ step: 'competitors', confirmed: 'yes' })?.error, 'confirm_first', 'only true counts');
});

test('an approved setup item, or an ordinary suggestion, goes on', () => {
  assert.equal(setupConfirmGate({ step: 'icp', confirmed: true }), null);
  assert.equal(setupConfirmGate({ section: 'competitors', title: 'Tallyline' }), null, 'no step: a suggestion the user accepts in the app');
  assert.equal(setupConfirmGate({ step: 'bogus' }), null, 'not a setup step');
});
