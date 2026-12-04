// Pre-ship finding 7 (GET-858): POST /slack/interactions fails closed. With SLACK_SIGNING_SECRET
// set, an unsigned, wrongly signed or stale (over 5 minutes, the replay window) request is a 401.
// Without it, a job's Approve / Deny is always a 401 (nothing unsigned decides a run), and in
// production every interaction is; outside production the older Send / Discard buttons still reach
// their handler, for local development. No Slack, no database: nothing here gets past the ack.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { slackInteractionsHandler } from '../src/routes/slackInteractions.mjs';

const RUN = '33333333-3333-4333-8333-333333333333';
const body = (actionId, type = 'block_actions') => Buffer.from(`payload=${encodeURIComponent(JSON.stringify({ type, team: { id: 'T1' }, user: { id: 'U1' }, actions: [{ action_id: actionId, value: actionId }] }))}`);
const sign = (secret, raw, ts = Math.floor(Date.now() / 1000)) => ({
  'x-slack-request-timestamp': String(ts),
  'x-slack-signature': `v0=${crypto.createHmac('sha256', secret).update(`v0:${ts}:${raw.toString('utf8')}`).digest('hex')}`,
});
function call(raw, headers = {}) {
  const res = { code: null, sent: null, status(c) { this.code = c; return this; }, send(x) { this.sent = x; return this; } };
  return slackInteractionsHandler({ body: raw, headers }, res).then(() => res);
}
async function withEnv(env, fn) {
  const keep = { SLACK_SIGNING_SECRET: process.env.SLACK_SIGNING_SECRET, NODE_ENV: process.env.NODE_ENV };
  for (const [k, v] of Object.entries(env)) { if (v == null) delete process.env[k]; else process.env[k] = v; }
  try { return await fn(); } finally { for (const [k, v] of Object.entries(keep)) { if (v == null) delete process.env[k]; else process.env[k] = v; } }
}
// An action no handler acts on: a 200 here means the request got past the signature gate, and nothing ran.
const INERT = 'not_a_known_button';

test('no signing secret: a run approval click is refused with 401, in development too', () => withEnv({ SLACK_SIGNING_SECRET: null, NODE_ENV: 'development' }, async () => {
  for (const id of [`revbox_approve:${RUN}:ask:0.abcdef12`, `revbox_deny:${RUN}:ask`]) {
    const res = await call(body(id));
    assert.equal(res.code, 401, id);
  }
}));

test('no signing secret in production: every interaction is refused', () => withEnv({ SLACK_SIGNING_SECRET: null, NODE_ENV: 'production' }, async () => {
  assert.equal((await call(body(INERT))).code, 401);
  assert.equal((await call(body('root_approve'))).code, 401);
}));

test('no signing secret outside production: other buttons still get through (local development)', () => withEnv({ SLACK_SIGNING_SECRET: null, NODE_ENV: 'development' }, async () => {
  assert.equal((await call(body(INERT))).code, 200);
}));

test('with a secret: unsigned, badly signed and stale requests are 401; a fresh signature is accepted', () => withEnv({ SLACK_SIGNING_SECRET: 'shh', NODE_ENV: 'production' }, async () => {
  const raw = body(INERT);
  assert.equal((await call(raw)).code, 401);
  assert.equal((await call(raw, sign('wrong', raw))).code, 401);
  assert.equal((await call(raw, sign('shh', raw, Math.floor(Date.now() / 1000) - 301))).code, 401, 'outside the replay window');
  assert.equal((await call(raw, sign('shh', raw))).code, 200);
}));
