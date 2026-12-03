// The run log behind Settings → Inference → Logs (GET-1752), and names from subdomains.
// Run: node --test packages/core/test/modelRuns.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { liveRun, finishedRun, runPurpose, STUCK_WAITING_MS } from '../dist/db/modelRuns.mjs';
import { companyNameFromDomain } from '../dist/utils/identity.js';
import { createMessage, registerRunSink, registerWorkspaceRouter } from '../dist/llm/modelDoor.mjs';

const NOW = Date.parse('2026-12-03T12:00:00Z');
const runners = [
  { user_id: 'u1', host: 'Mac', agent: 'codex', last_seen_at: '2026-12-03T11:59:00Z' },
  { user_id: 'u2', host: 'Box', agent: 'claude', last_seen_at: '2026-12-03T11:59:00Z' },
];
const call = (over) => ({ id: 'c1', owner_user_id: 'u1', feature: 'ai:call_scoring', status: 'pending', model: null, error: null, created_at: '2026-12-03T11:58:00Z', leased_until: null, ...over });

test('what a run was for, in words', () => {
  assert.equal(runPurpose('ai:call_scoring'), 'call scoring');
  assert.equal(runPurpose('brain:match-topic'), 'match topic');
  assert.equal(runPurpose(''), 'model call');
});

test('a queued call waits on its owner’s runner, and is stuck past the limit', () => {
  const r = liveRun(call(), runners, NOW);
  assert.equal(r.status, 'waiting');
  assert.equal(r.ran_on, 'codex');
  assert.equal(r.runner_host, 'Mac');
  assert.equal(r.duration_ms, 120_000);
  assert.equal(r.stuck, false);
  const old = liveRun(call({ created_at: new Date(NOW - STUCK_WAITING_MS - 1000).toISOString() }), runners, NOW);
  assert.equal(old.stuck, true);
});

test('a leased call is running, and stuck once its lease ran out', () => {
  assert.equal(liveRun(call({ status: 'leased', leased_until: new Date(NOW + 60_000).toISOString() }), runners, NOW).status, 'running');
  assert.equal(liveRun(call({ status: 'leased', leased_until: new Date(NOW - 1000).toISOString() }), runners, NOW).stuck, true);
});

test('a failed call shows its error and is never stuck', () => {
  const r = liveRun(call({ status: 'failed', error: 'limit', owner_user_id: 'u2', feature: 'meeting' }), runners, NOW);
  assert.equal(r.status, 'failed');
  assert.equal(r.ran_on, 'claude');
  assert.equal(r.error, 'limit');
  assert.equal(r.stuck, false);
});

test('a finished run keeps where it ran and how long it took', () => {
  const r = finishedRun({ id: 7, feature: 'ai:chat', ran_on: 'server', runner_host: null, model: 'm', status: 'done', error: null, started_at: 'a', finished_at: 'b', duration_ms: 900 });
  assert.equal(r.id, 'run:7');
  assert.equal(r.purpose, 'chat');
  assert.equal(r.duration_ms, 900);
});

test('the door logs a Codex run with the runner that answered, and a failure with its error', async () => {
  const rows = [];
  registerRunSink((row) => { rows.push(row); });
  const ask = async () => ({ text: 'ok', model: 'gpt-5-codex' });
  ask.runner = { agent: 'codex', host: 'Mac' };
  registerWorkspaceRouter(async () => ask);
  try {
    await createMessage({ feature: 'chat', max_tokens: 10, messages: [{ role: 'user', content: 'hi' }], meter: false, workspaceId: 'ws1' });
    assert.equal(rows.length, 1);
    assert.equal(rows[0].ran_on, 'codex');
    assert.equal(rows[0].runner_host, 'Mac');
    assert.equal(rows[0].status, 'done');
    assert.equal(rows[0].workspace_id, 'ws1');
    const bad = async () => { throw new Error('no runner'); };
    bad.runner = { agent: 'codex', host: null };
    registerWorkspaceRouter(async () => bad);
    await assert.rejects(createMessage({ feature: 'chat', max_tokens: 10, messages: [{ role: 'user', content: 'hi' }], meter: false, workspaceId: 'ws1' }));
    assert.equal(rows[1].status, 'failed');
    assert.match(rows[1].error, /no runner/);
  } finally {
    registerRunSink(null);
    registerWorkspaceRouter(null);
  }
});

test('a subdomain that is someone else takes no company name from its parent', () => {
  assert.equal(companyNameFromDomain('harborline.bench.useroothq.com'), null);
  assert.equal(companyNameFromDomain('mail.fernpoint.com'), 'Fernpoint');
  assert.equal(companyNameFromDomain('saltmerecap.co.uk'), 'Saltmerecap');
});
