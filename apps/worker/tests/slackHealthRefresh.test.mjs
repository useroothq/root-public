// A Slack read rescores the accounts it touched, once each, without failing the read (GET-976).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { refreshTouchedAccounts } from '../src/workers/slackIngestion.mjs';

test('each touched account is rescored once, account and deals, and a failure is not fatal', async () => {
  const calls = [];
  await refreshTouchedAccounts({}, 'ws', new Set(['acct-1', null, 'acct-2']), {
    account: async (_db, ws, id) => { calls.push(['account', ws, id]); if (id === 'acct-1') throw new Error('boom'); },
    deals: async (_db, ws, id) => { calls.push(['deals', ws, id]); },
  });
  assert.deepEqual(calls, [['account', 'ws', 'acct-1'], ['deals', 'ws', 'acct-1'], ['account', 'ws', 'acct-2'], ['deals', 'ws', 'acct-2']]);
});
