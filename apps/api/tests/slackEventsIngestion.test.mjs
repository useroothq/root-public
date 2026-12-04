import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';

process.env.SLACK_SIGNING_SECRET = 'slack-ingestion-test-only';
const { slackEventsHandler } = await import('../src/routes/slackEvents.mjs');

function request(overrides = {}, signed = true) {
  const body = Buffer.from(JSON.stringify({ type: 'event_callback', team_id: 'T1', event: {
    type: 'message', channel_type: 'channel', channel: 'C1', user: 'U2', ts: '1792497600.000001', text: 'A customer message', ...overrides,
  } }));
  const timestamp = String(Math.floor(Date.now() / 1000));
  return { body, headers: { 'x-slack-request-timestamp': timestamp,
    'x-slack-signature': signed ? `v0=${createHmac('sha256', process.env.SLACK_SIGNING_SECRET).update(`v0:${timestamp}:${body}`).digest('hex')}` : 'bad' } };
}
function response(trace) {
  return { code: null, status(code) { this.code = code; return this; }, send(body) { trace.push(['send', this.code, body]); return this; } };
}

test('a signed public-channel event is stored before Slack receives its success acknowledgement', async () => {
  const trace = [];
  await slackEventsHandler(request(), response(trace), null, { db: () => ({}),
    receive: async () => { trace.push(['stored']); } });
  assert.deepEqual(trace, [['stored'], ['send', 200, '']]);
});

test('a failed inbox write asks Slack to retry instead of acknowledging lost work', async () => {
  const trace = [];
  await slackEventsHandler(request(), response(trace), null, { db: () => ({}),
    receive: async () => { throw new Error('storage unavailable'); } });
  assert.deepEqual(trace, [['send', 503, 'slack_ingestion_unavailable']]);
});

test('an unsigned event never reaches ingestion storage', async () => {
  const trace = [];
  await slackEventsHandler(request({}, false), response(trace), null, { receive: async () => { throw new Error('must not run'); } });
  assert.deepEqual(trace, [['send', 401, 'bad_signature']]);
});

test('private-channel messages stay outside the public-channel ingestion path', async () => {
  const trace = [];
  await slackEventsHandler(request({ channel_type: 'group' }), response(trace), null, { receive: async () => { throw new Error('must not run'); } });
  assert.deepEqual(trace, [['send', 200, '']]);
});
