// From (GET-745): a draft goes out from one of the approver's own Gmail accounts, chosen on the
// card. A colleague's mailbox or an SMTP box is never offered, and a forged id is refused.
//
// Run: node --test apps/api/tests/sendMailboxes.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { sendableMailboxes, chosenMailbox } from '../src/lib/automationMailboxes.mjs';

const rows = [
  { id: 'g1', account_email: 'theo@root.example', owner_user_id: 'me', managed_by: 'composio', composio_connection_id: 'ca1', workflow_providers: { name: 'gmail_oauth' } },
  { id: 'g2', account_email: 'theo.personal@freemail.example', owner_user_id: 'me', managed_by: 'composio', composio_connection_id: 'ca2', workflow_providers: { name: 'gmail_oauth' } },
  { id: 'g3', account_email: 'lena@root.example', owner_user_id: 'someone-else', managed_by: 'composio', composio_connection_id: 'ca3', workflow_providers: { name: 'gmail_oauth' } },
  { id: 's1', encrypted_credentials: { username: 'smtp@x.example' }, owner_user_id: 'me', workflow_providers: { name: 'smtp' } },
];
const db = { from: () => { const q = { select: () => q, eq: () => q, in: () => q, then: (ok) => Promise.resolve({ data: rows }).then(ok) }; return q; } };

test('only my own Gmail accounts are offered', async () => {
  const mine = await sendableMailboxes(db, 'ws', 'me');
  assert.deepEqual(mine.map((m) => m.email), ['theo@root.example', 'theo.personal@freemail.example']);
  assert.deepEqual(await sendableMailboxes(db, 'ws', null), []);
});

test('a chosen mailbox must be mine; nothing chosen falls back to the default', async () => {
  assert.equal((await chosenMailbox(db, 'ws', 'me', 'g2')).email, 'theo.personal@freemail.example');
  assert.equal(await chosenMailbox(db, 'ws', 'me', 'g3'), false, "a colleague's mailbox is refused");
  assert.equal(await chosenMailbox(db, 'ws', 'me', 's1'), false, 'an SMTP box is not a Gmail send');
  assert.equal(await chosenMailbox(db, 'ws', 'me', null), null);
});

test('every send path checks the chosen mailbox before sending', async () => {
  const actions = await readFile(new URL('../src/routes/api/actions.mjs', import.meta.url), 'utf8');
  const followUps = await readFile(new URL('../src/routes/api/followUps.mjs', import.meta.url), 'utf8');
  const automations = await readFile(new URL('../src/routes/api/automations.mjs', import.meta.url), 'utf8');
  for (const src of [actions, followUps, automations]) assert.match(src, /mailbox_not_yours/);
  assert.match(automations, /ownMailboxesOnly\(req, decisions\)/);
});
