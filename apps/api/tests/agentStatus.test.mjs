import { test } from 'node:test';
import assert from 'node:assert/strict';
import { agentStatusFrom } from '../src/routes/api/connect.mjs';

test('no used OAuth key: not connected', () => {
  assert.deepEqual(agentStatusFrom([], []), { connected: false, client: null, last_used_at: null });
  assert.equal(agentStatusFrom([{ oauth_client_id: 'c1', last_used_at: null }], []).connected, false);
  assert.equal(agentStatusFrom([{ oauth_client_id: null, last_used_at: '2026-11-18T10:00:00Z' }], []).connected, false);
  assert.equal(agentStatusFrom([{ oauth_client_id: 'c1', last_used_at: '2026-11-18T10:00:00Z', revoked_at: '2026-11-18T11:00:00Z' }], []).connected, false);
});

test('the newest used agent wins, with its client name', () => {
  const s = agentStatusFrom(
    [{ oauth_client_id: 'a', last_used_at: '2026-11-18T09:00:00Z' }, { oauth_client_id: 'b', last_used_at: '2026-11-18T10:00:00Z' }],
    [{ client_id: 'a', client_name: 'ChatGPT' }, { client_id: 'b', client_name: 'Claude' }],
  );
  assert.deepEqual(s, { connected: true, client: 'Claude', last_used_at: '2026-11-18T10:00:00Z' });
});

test('home status (GET-1772): the audit ticks on a saved reading; an uncountable table says null, not false', async () => {
  const { homeStatusFrom } = await import('../src/routes/api/connect.mjs');
  const agent = { connected: true, client: 'Claude', last_used_at: '2026-12-03T10:00:00Z' };
  assert.deepEqual(homeStatusFrom(agent, 0), { agent, audit: { done: false } });
  assert.deepEqual(homeStatusFrom(agent, 2), { agent, audit: { done: true } });
  assert.deepEqual(homeStatusFrom(agent, null), { agent, audit: { done: null } });
});
