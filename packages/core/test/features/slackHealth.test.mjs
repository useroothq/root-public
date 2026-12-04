// GET-901: Slack trouble named. What a failed Slack post means: the connection or the channel.
import test from 'node:test';
import assert from 'node:assert/strict';
import { classifySlackFailure } from '../../dist/features/index.js';

test('classifier: reason codes, raw Slack errors and the words older step logs kept', () => {
  assert.deepEqual(classifySlackFailure('slack_not_connected'), { kind: 'disconnected', connection: true, error: 'not_connected' });
  for (const e of ['invalid_auth', 'account_inactive', 'token_revoked', 'not_authed', 'missing_scope', 'slack_invalid_auth', 'app_uninstalled', 'tokens_revoked']) {
    const c = classifySlackFailure(e);
    assert.equal(c.kind, 'broken', e);
    assert.equal(c.connection, true, e);
  }
  assert.equal(classifySlackFailure('slack_not_in_channel').kind, 'not_in_channel');
  assert.equal(classifySlackFailure('channel_not_found').kind, 'channel_not_found');
  assert.equal(classifySlackFailure('slack_is_archived').kind, 'archived');
  assert.equal(classifySlackFailure('slack_channel_not_found').connection, false);
  // Words, from step logs written before the reason code was kept.
  assert.equal(classifySlackFailure("Slack isn't connected").kind, 'disconnected');
  assert.equal(classifySlackFailure("Slack can't find that channel").kind, 'channel_not_found');
  assert.equal(classifySlackFailure("Slack can't see that channel. If it's private, invite the Root app: type /invite @Root in the channel").kind, 'channel_not_found');
  assert.equal(classifySlackFailure("the Root app isn't in that channel. In Slack, type /invite @Root in it").kind, 'not_in_channel');
  assert.equal(classifySlackFailure('the Slack connection expired. Reconnect Slack in Sources').kind, 'broken');
  assert.equal(classifySlackFailure('that channel is archived').kind, 'archived');
  assert.equal(classifySlackFailure('slack_rate_limited').kind, 'other');
  assert.equal(classifySlackFailure(''), null);
  assert.equal(classifySlackFailure(null), null);
});
