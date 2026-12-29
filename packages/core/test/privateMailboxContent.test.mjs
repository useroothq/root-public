import test from 'node:test';
import assert from 'node:assert/strict';
import { canReadMessage } from '../dist/privacy/messagePrivacy.mjs';
test('account sharing excludes private mailbox copies including legacy BCC', () => {
  const viewer = {userId:'colleague',emails:new Set(),contentOpen:{personal:new Set(),mailboxes:{addresses:new Set(['private@example.org']),owners:new Set(['owner'])}}};
  const row = {entity_id:'company',property:'interaction.email_received',owner_user_id:'owner',raw:{participants:{to:['private@example.org']}}};
  assert.equal(canReadMessage(row,viewer),false);
  assert.equal(canReadMessage(row,{...viewer,userId:'owner'}),true);
  assert.equal(canReadMessage({...row,raw:{}},viewer),false);
  assert.equal(canReadMessage({...row,raw:{source_mailbox:'work@example.org'}},viewer),true);
  assert.equal(canReadMessage({...row,raw:{source_mailbox:'private@example.org'}},viewer),false);
});
