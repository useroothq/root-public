// The approval card lists a box delivery by where it goes (pre-ship finding 2, GET-858): its kind,
// its destinations with each URL as its host. Moved from test/slackApprovalCard.test.mjs (GET-910).
//
// Run: pnpm --filter @useroothq/core build && node --test packages/core/test/features/slackApprovalCardBox.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
// Registers the engine's RevBox extension, as '@useroothq/core/features' does in the apps.
import '../../dist/features/index.js';
import { approvalCardContent } from '../../dist/services/slackFormats.mjs';

test('approvalCardContent: a box delivery is listed as one, URL hosts only', () => {
  const c = approvalCardContent({
    job: 'J', summary: 's', token: { index: 1, nonce: 'abcdef012345' },
    bundle: [
      { index: 1, type: 'email', rows: [{ label: 'To', value: 'a@x.example' }] },
      { index: 3, type: 'revbox_delivery', rows: [{ label: 'Destinations', value: 'Webhook: https://h.example.org/x?k=1\nSlack: #cs' }, { label: 'Message', value: 'm' }] },
      { index: 4, type: 'revbox_delivery', rows: [{ label: 'Message', value: 'm' }] },
    ],
  });
  assert.deepEqual(c.actions.map(a => a.kind), ['Email', 'RevBox delivery', 'RevBox delivery']);
  assert.deepEqual(c.actions[1].fields, [{ label: 'Destinations', value: 'Webhook: h.example.org\nSlack: #cs' }]);
  assert.deepEqual(c.actions[2].fields, [{ label: 'Destinations', value: 'None yet' }]);
});
