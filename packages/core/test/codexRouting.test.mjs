// All of a workspace's AI on its Codex subscription (GET-1740).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { codexRouter, aiRunsOnOf, RunnerUnavailableError } from '../dist/llm/runnerRoute.mjs';
import { createMessage, registerWorkspaceRouter, withWorkspace, writingModel, ingestionModel } from '../dist/llm/modelDoor.mjs';
import { memDb } from './helpers/memDb.mjs';

const WS = 'ws-1';
const seed = (aiRunsOn, runners = [{ workspace_id: WS, user_id: 'u-1', agent: 'codex', last_seen_at: '2026-12-02T10:00:00Z' }]) =>
  memDb({ workspaces: [{ id: WS, ai_runs_on: aiRunsOn }], own_model_runners: runners, own_model_calls: [] });

// A runner that answers whatever is queued, on the next look.
const answering = (db, answer = 'from codex') => async () => {
  for (const c of db.tables.own_model_calls) if ((c.status ?? 'pending') === 'pending') Object.assign(c, { status: 'done', answer, model: 'gpt-5-codex', usage: { input_tokens: 3, output_tokens: 2 } });
};

test('the setting reads ours unless it says codex or claude', () => {
  assert.equal(aiRunsOnOf('codex'), 'codex');
  assert.equal(aiRunsOnOf(undefined), 'ours');
  assert.equal(aiRunsOnOf('openrouter'), 'ours');
});

test('a workspace on our models is not routed', async () => {
  const route = codexRouter(seed('ours'));
  assert.equal(await route(WS), null);
  assert.equal(await route(null), null);
});

test('a workspace on Codex queues the call for its runner and gets the answer back', async () => {
  const db = seed('codex');
  const ask = await codexRouter(db, { wait: answering(db), waitMs: 5000 })(WS);
  const got = await ask({ feature: 'thread-title', system: 's', messages: [{ role: 'user', content: 'hi' }], max_tokens: 20 });
  assert.equal(got.text, 'from codex');
  assert.equal(got.model, 'gpt-5-codex');
  assert.equal(db.tables.own_model_calls.length, 0, 'the row is gone once answered');
});

test('the queued call is the runner\'s, marked ai:', async () => {
  const db = seed('codex');
  let seen = null;
  const ask = await codexRouter(db, { wait: async () => { seen = { ...db.tables.own_model_calls[0] }; await answering(db)(); }, waitMs: 5000 })(WS);
  await ask({ feature: 'signal-check', messages: [{ role: 'user', content: 'x' }] });
  assert.equal(seen.feature, 'ai:signal-check');
  assert.equal(seen.owner_user_id, 'u-1');
  assert.equal(seen.workspace_id, WS);
  assert.equal(seen.job_id, null);
});

test('no Codex runner is a failure, never our models', async () => {
  const ask = await codexRouter(seed('codex', []))(WS);
  await assert.rejects(ask({ messages: [] }), RunnerUnavailableError);
});

test('no answer in time is a failure, and the row is cleaned up', async () => {
  const db = seed('codex');
  let t = 0;
  const ask = await codexRouter(db, { now: () => t, wait: async () => { t += 1000; }, waitMs: 3000 })(WS);
  await assert.rejects(ask({ messages: [] }), /No answer from Codex/);
  assert.equal(db.tables.own_model_calls.length, 0);
});

test('a failed answer from the runner is a failure', async () => {
  const db = seed('codex');
  const ask = await codexRouter(db, { wait: async () => { db.tables.own_model_calls[0].status = 'failed'; db.tables.own_model_calls[0].error = 'quota'; } })(WS);
  await assert.rejects(ask({ messages: [] }), /quota/);
});

test('the door sends a workspace\'s call to its router, from the argument or the scope', async () => {
  const asked = [];
  registerWorkspaceRouter(async (ws) => (ws === WS ? async (req) => { asked.push(req.feature); return { text: 'codex says', model: 'gpt-5-codex', usage: null }; } : null));
  try {
    const a = await createMessage({ meter: false, workspaceId: WS, feature: 'one', max_tokens: 10, messages: [{ role: 'user', content: 'q' }] });
    assert.equal(a.provider, 'codex-runner');
    assert.equal(a.content[0].text, 'codex says');
    const b = await withWorkspace(WS, () => createMessage({ meter: false, feature: 'two', max_tokens: 10, messages: [{ role: 'user', content: 'q' }] }));
    assert.equal(b.provider, 'codex-runner');
    assert.deepEqual(asked, ['one', 'two']);
  } finally {
    registerWorkspaceRouter(null);
  }
});

test('a workspace on Claude queues for its Claude runner, never a Codex one (GET-1862)', async () => {
  const runners = [
    { workspace_id: WS, user_id: 'u-codex', agent: 'codex', last_seen_at: '2026-12-08T10:00:00Z' },
    { workspace_id: WS, user_id: 'u-claude', agent: 'claude', last_seen_at: '2026-12-08T09:00:00Z' },
  ];
  const db = seed('claude', runners);
  let seen = null;
  const route = codexRouter(db, { wait: async () => { seen = { ...db.tables.own_model_calls[0] }; await answering(db, 'from claude')(); }, waitMs: 5000 });
  const ask = await route(WS);
  assert.equal(ask.runner.agent, 'claude');
  const got = await ask({ feature: 'email-read', messages: [{ role: 'user', content: 'x' }] });
  assert.equal(got.text, 'from claude');
  assert.equal(seen.owner_user_id, 'u-claude');
  assert.equal(aiRunsOnOf('claude'), 'claude');
});

test('a workspace on Claude with only a Codex runner fails and says Claude', async () => {
  const ask = await codexRouter(seed('claude'))(WS);
  await assert.rejects(ask({ messages: [] }), /runs its AI on Claude, and no Claude runner is connected/);
});

test('ROOT_AI_RUNS_ON=claude (instance: claude) routes workspaces on ours to the Claude runner (GET-1997)', async () => {
  const runners = [{ workspace_id: WS, user_id: 'u-claude', agent: 'claude', last_seen_at: '2026-12-08T09:00:00Z' }];
  const db = seed('ours', runners);
  const ask = await codexRouter(db, { instance: 'claude', wait: answering(db, 'from claude instance'), waitMs: 5000 })(WS);
  assert.ok(ask, 'instance=claude must route even when workspaces.ai_runs_on is ours');
  assert.equal(ask.runner.agent, 'claude');
  const got = await ask({ feature: 'brief', messages: [{ role: 'user', content: 'hi' }] });
  assert.equal(got.text, 'from claude instance');
});

test('writingModel() defaults to Anthropic ingestion model on Anthropic-only installs (GET-1997)', () => {
  const saved = {};
  for (const k of ['OPENROUTER_API_KEY', 'LLM_API_KEY', 'LLM_BASE_URL', 'ANTHROPIC_API_KEY', 'WRITING_MODEL', 'INGESTION_MODEL', 'EXTRACTION_MODEL']) {
    saved[k] = process.env[k];
    delete process.env[k];
  }
  try {
    process.env.ANTHROPIC_API_KEY = 'sk-ant-test';
    assert.equal(writingModel(), ingestionModel());
    assert.match(writingModel(), /^claude-/);
  } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});
