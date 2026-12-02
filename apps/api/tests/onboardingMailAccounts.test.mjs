// The checklist names each of a person's inboxes (GET-1204): the first run lists them and offers another.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mailAccounts } from '../src/routes/api/onboarding.mjs';

const row = (owner, name, email) => ({ owner_user_id: owner, account_email: email, provider: { name } });

test("only this person's mailboxes, each address once, in the order they were connected", () => {
  const conns = [
    row('me', 'gmail_oauth', 'Theo@Work.example'),
    row('me', 'google_calendar', 'theo@work.example'),
    row('someone-else', 'gmail_oauth', 'lena@work.example'),
    row('me', 'fireflies', 'theo@work.example'),
    row('me', 'gmail_oauth', 'theo.private@mail.example'),
    row('me', 'gmail_oauth', 'theo@work.example'),
    row('me', 'gmail_oauth', null),
  ];
  assert.deepEqual(mailAccounts(conns, 'me'), ['theo@work.example', 'theo.private@mail.example']);
  assert.deepEqual(mailAccounts(conns, 'nobody'), []);
  assert.deepEqual(mailAccounts(null, 'me'), []);
});
