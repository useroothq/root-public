// Workflow OpenAI model support & Email / Webhook destinations (GET-1944).
// Run: node --test apps/api/tests/teamWorkflowDestinations.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import {
  TEAM_WORKFLOW_MODELS,
  defaultTeamWorkflowModel,
  resolveRunnableModel,
  modelsForApp,
  OPENAI_BASE_URL,
  OPENAI_KEY_ENV,
  OPENROUTER_BASE_URL,
  OPENROUTER_KEY_ENV,
} from '../src/config/teamWorkflowModels.mjs';
import {
  normalizeEmailRecipients,
  validateWebhookUrl,
  markdownToEmailHtml,
  deliverWorkflowEmail,
  deliverWorkflowWebhook,
  deliverWorkflowOutputs,
} from '../src/lib/teamWorkflowDeliver.mjs';
import { executeTeamRun, claimTeamRun, usageRow } from '../src/lib/teamWorkflowRun.mjs';
import { runOpenAIResponsesTurns } from '../src/lib/harness.mjs';
import { readFile } from 'node:fs/promises';
import { channelsOf, makeTeamWorkflowsRouter } from '../src/routes/api/teamWorkflows.mjs';

const NOW = new Date('2026-12-16T20:00:00Z');

test('resolveRunnableModel never silently switches vendors and falls back OpenAI -> OpenRouter for the same model (GET-1944)', () => {
  const oaiOnly = { OPENAI_API_KEY: 'sk-test' };
  assert.equal(defaultTeamWorkflowModel(oaiOnly), 'gpt-6.1-tera');
  // Never silently swaps kimi-k2.6 to OpenAI when only OPENAI_API_KEY is set:
  assert.equal(resolveRunnableModel('kimi-k2.6', oaiOnly), null);

  const explicitOai = resolveRunnableModel('gpt-6-luna', oaiOnly);
  assert.equal(explicitOai.id, 'gpt-6-luna');
  assert.equal(explicitOai.provider, 'openai');
  assert.equal(explicitOai.baseURL, OPENAI_BASE_URL);
  assert.equal(explicitOai.apiKeyEnv, OPENAI_KEY_ENV);

  // When only OPENROUTER_API_KEY is set, OpenAI models route through their same openrouterId (same vendor):
  const orOnly = { OPENROUTER_API_KEY: 'or-test' };
  const viaOr = resolveRunnableModel('gpt-6.1-sol', orOnly);
  assert.equal(viaOr.id, 'gpt-6.1-sol');
  assert.equal(viaOr.provider, 'openrouter');
  assert.equal(viaOr.apiModelId, 'openai/gpt-6.1-sol');
  assert.equal(viaOr.baseURL, OPENROUTER_BASE_URL);
  assert.equal(viaOr.apiKeyEnv, OPENROUTER_KEY_ENV);

  assert.equal(resolveRunnableModel('kimi-k2.6', {}), null);

  const appModels = modelsForApp(oaiOnly);
  assert.equal(appModels.find((m) => m.id === 'gpt-6.1-tera').configured, true);
  assert.equal(appModels.find((m) => m.id === 'gpt-6.1-tera').default, true);
  assert.equal(appModels.find((m) => m.id === 'kimi-k2.6').configured, false);
});

test('normalizeEmailRecipients validates, deduplicates, rejects header/HTML chars, and caps at 10 (GET-1944)', () => {
  assert.deepEqual(normalizeEmailRecipients(['Bennet@Example.com', 'bennet@example.com', 'ops@example.com']), {
    emails: ['bennet@example.com', 'ops@example.com'],
  });
  for (const bad of ['not-an-email', 'a@b.com,c@d.com', '"x"<y>@z.com', 'a@b.com\r\nbcc:evil@x.com']) {
    assert.equal(normalizeEmailRecipients([bad]).error, 'invalid_email_recipient', bad);
  }
  assert.equal(normalizeEmailRecipients('a@b.com').error, 'invalid_email_recipients');
  const eleven = Array.from({ length: 11 }, (_, i) => `u${i}@example.com`);
  assert.equal(normalizeEmailRecipients(eleven).error, 'too_many_email_recipients');
});

test('validateWebhookUrl blocks private/loopback/internal hosts, HTTP, credentials, and allows public HTTPS (GET-1944)', async () => {
  for (const bad of [
    'http://127.0.0.1:3000/hook', 'http://169.254.169.254/latest', 'http://localhost/x',
    'http://api.internal/x', 'ftp://example.com/x', 'https://198.18.0.1/x', 'https://[64:ff9b::1]/x',
  ]) {
    const res = await validateWebhookUrl(bad);
    assert.equal(res.error, 'invalid_webhook_url', bad);
  }
  const plainHttp = await validateWebhookUrl('http://hooks.example.com/brief', {
    assertPublicUrlFn: async (u) => new URL(u),
  });
  assert.equal(plainHttp.error, 'invalid_webhook_url', 'plain http:// rejected');
  const withCreds = await validateWebhookUrl('https://user:pass@hooks.example.com/brief', {
    assertPublicUrlFn: async (u) => new URL(u),
  });
  assert.equal(withCreds.error, 'invalid_webhook_url', 'embedded credentials rejected');
  const ok = await validateWebhookUrl('https://hooks.example.com/brief', {
    assertPublicUrlFn: async (u) => new URL(u),
  });
  assert.equal(ok.url, 'https://hooks.example.com/brief');
  assert.deepEqual(await validateWebhookUrl(''), { url: null });
});

test('markdownToEmailHtml escapes raw HTML to prevent XSS in workflow emails (GET-1944)', () => {
  const html = markdownToEmailHtml({
    title: 'Post-Meeting Brief <script>alert(1)</script>',
    headline: 'Summary',
    markdown: '## Decisions\n- Ship **now** <img src=x onerror=alert(1)>',
    docUrl: 'https://app.useroothq.com/documents/doc-1',
  });
  assert.ok(!html.includes('<script>'));
  assert.ok(!html.includes('<img'));
  assert.ok(html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
  assert.ok(html.includes('<strong>now</strong>'));
  assert.ok(html.includes('Open in Root'));
});

test('deliverWorkflowEmail falls back to owner email and deliverWorkflowWebhook posts structured payload (GET-1944)', async () => {
  const sentEmails = [];
  const webhookCalls = [];
  const routine = {
    id: 'wf-1',
    name: 'Post-Meeting Brief',
    visibility: 'personal',
    channels: {
      email: { on: true, to: [] },
      webhook: { on: true, url: 'https://hooks.example.com/root' },
    },
  };
  const out = await deliverWorkflowOutputs({
    routine,
    runId: 'run-1',
    trigger: 'call_ended',
    title: 'Post-Meeting Brief · Product Sync',
    headline: '3 commitments agreed',
    markdown: '## Commitments\n- Ship PR 4',
    documentId: 'doc-1',
    ownerEmail: 'owner@example.com',
    callContext: { title: 'Product Sync', scope: 'internal', topics: ['product_dev'], occurredAt: '2026-12-16T18:00:00Z' },
    now: NOW,
    sendEmailFn: async (msg) => { sentEmails.push(msg); return { sent: true, id: 'em-1' }; },
    fetchFn: async (url, init) => { webhookCalls.push({ url, body: JSON.parse(init.body) }); return { ok: true, status: 200 }; },
  });
  assert.equal(out.email.ok, true);
  assert.equal(out.email.sent, 1);
  assert.equal(sentEmails.length, 1);
  assert.equal(sentEmails[0].to, 'owner@example.com');
  assert.equal(out.webhook.ok, true);
  assert.equal(webhookCalls.length, 1);
  assert.equal(webhookCalls[0].url, 'https://hooks.example.com/root');
  assert.equal(webhookCalls[0].body.event, 'workflow.completed');
  assert.equal(webhookCalls[0].body.document_id, 'doc-1');
  assert.equal(webhookCalls[0].body.call.scope, 'internal');

  // When Resend is not configured, sendEmail returns { sent: false, reason: 'not_configured' } -> skipped, not failed:
  const skippedOut = await deliverWorkflowEmail({
    routine,
    title: 'Brief',
    headline: 'Summary',
    markdown: 'Body',
    ownerEmail: 'owner@example.com',
    sendEmailFn: async () => ({ sent: false, reason: 'not_configured' }),
  });
  assert.equal(skippedOut.skipped, true);
  assert.equal(skippedOut.reason, 'not_configured');
});

test('executeTeamRun closes run & records usage BEFORE delivering outputs, then persists deliveries (GET-1944)', async () => {
  let seenModel = null;
  const order = [];
  const recordedStepLogs = [];
  const deps = {
    modelConfigured: () => true,
    resolveModel: () => resolveRunnableModel('gpt-6.1-sol', { OPENAI_API_KEY: 'sk-test' }),
    onTeamPlan: async () => true,
    ownerIsMember: async () => true,
    monthSpend: async () => 0,
    insertRun: async (r) => ({ id: 'run-oai-1', ...r }),
    finishRun: async () => { order.push('finishRun'); },
    recordUsage: async (row) => { order.push('recordUsage'); return row; },
    saveDocument: async () => ({ id: 'doc-oai-1' }),
    saveMemory: async () => {},
    deliverOutput: async () => { order.push('deliverOutput'); return { email: { ok: true, sent: 1, total: 1 } }; },
    recordDeliveries: async (_run, stepLog) => { order.push('recordDeliveries'); recordedStepLogs.push(stepLog); },
    toolsFor: async () => ({ defs: [], run: async () => ({}) }),
    runTurns: async function* ({ model, onUsage }) {
      seenModel = model;
      onUsage({ input_tokens: 400, output_tokens: 100 });
      yield { type: 'done', content: '# Product Sync Brief\n\n## Next steps\n- Deploy destinations' };
    },
  };
  const wf = {
    id: 'wf-oai', workspace_id: 'ws-1', user_id: 'u-1', name: 'Post-Meeting Brief',
    runtime: 'team', model: 'gpt-6.1-sol', prompt: 'Summarize the call.', enabled: true,
    visibility: 'personal', channels: { email: { on: true, to: [] } },
  };
  const claimed = await claimTeamRun(wf, { trigger: 'test', now: NOW, deps });
  assert.ok(claimed.run);
  const res = await executeTeamRun(wf, claimed.run, { trigger: 'test', now: NOW, deps });
  assert.equal(res.status, 'ok');
  assert.equal(seenModel.modelId, 'gpt-6.1-sol');
  assert.equal(seenModel.baseURL, OPENAI_BASE_URL);
  assert.equal(seenModel.apiKeyEnv, OPENAI_KEY_ENV);
  assert.deepEqual(order, ['recordUsage', 'finishRun', 'deliverOutput', 'recordDeliveries']);
  assert.deepEqual(res.deliveries, { email: { ok: true, sent: 1, total: 1 } });
  assert.deepEqual(recordedStepLogs[0][0].deliveries, { email: { ok: true, sent: 1, total: 1 } });
});

test('PATCH /api/team-workflows/:id validates email/webhook destinations and clears them when sharing Personal -> Company (GET-1944)', async () => {
  const WF_ID = '00000000-0000-4000-8000-000000000194';
  let row = {
    id: WF_ID, workspace_id: 'ws-1', user_id: 'u-1', name: 'Post-Meeting Brief',
    runtime: 'team', model: 'gpt-6.1-sol', prompt: 'Summarize', enabled: true,
    trigger_kind: 'call_ended', trigger_config: { call_scope: 'all', topics: [], tools: [] },
    visibility: 'personal', memory_enabled: true, memory_md: 'private note', brain_enabled: true,
    channels: {
      slack: { on: false, identity_name: null, avatar: null },
      linear: { on: true, mode: 'product_dev', create_issues: true, team_id: null },
      email: { on: true, to: ['me@example.com'] },
      webhook: { on: true, url: 'https://hooks.example.com/secret-token' },
    },
  };
  const fakeDb = {
    from(table) {
      if (table === 'agent_routines') {
        return {
          select: () => ({
            eq: () => ({
              eq: () => ({ maybeSingle: async () => ({ data: { ...row }, error: null }) }),
            }),
          }),
          update: (patch) => ({
            eq: () => ({
              eq: () => ({
                select: () => ({
                  single: async () => { row = { ...row, ...patch }; return { data: { ...row }, error: null }; },
                }),
              }),
            }),
          }),
        };
      }
      if (table === 'workspace_playbooks') {
        return {
          select: () => ({
            eq: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: null }) }) }),
          }),
        };
      }
      return {
        select: () => ({
          eq: () => ({
            maybeSingle: async () => ({ data: null, error: null }),
            in: async () => ({ data: [], error: null }),
            eq: () => ({ maybeSingle: async () => ({ data: null, error: null }) }),
          }),
          in: async () => ({ data: [{ id: 'u-1', name: 'Bennet' }], error: null }),
        }),
      };
    },
  };
  const router = makeTeamWorkflowsRouter({ supabase: fakeDb });
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { req.workspaceId = 'ws-1'; req.internalUserId = 'u-1'; req.workspaceRole = 'owner'; req.viewerScope = 'admin'; next(); });
  app.use('/api/team-workflows', router);
  const srv = await new Promise((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  const base = `http://127.0.0.1:${srv.address().port}`;
  try {
    // Rejects private/loopback webhook URL
    const badHook = await fetch(`${base}/api/team-workflows/${WF_ID}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ channels: { webhook: { on: true, url: 'http://127.0.0.1:8080/steal' } } }),
    });
    assert.equal(badHook.status, 400);
    assert.equal((await badHook.json()).error, 'invalid_webhook_url');

    // Rejects malformed email recipient
    const badEmail = await fetch(`${base}/api/team-workflows/${WF_ID}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ channels: { email: { on: true, to: ['not-an-email'] } } }),
    });
    assert.equal(badEmail.status, 400);
    assert.equal((await badEmail.json()).error, 'invalid_email_recipient');

    // Switching Personal -> Company strips memory_md, linear.create_issues, email, and webhook URL
    const shared = await fetch(`${base}/api/team-workflows/${WF_ID}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ visibility: 'company' }),
    });
    assert.equal(shared.status, 200);
    assert.equal(row.memory_md, null);
    assert.equal(row.channels.linear.create_issues, false);
    assert.deepEqual(row.channels.email, { on: false, to: [] });
    assert.deepEqual(row.channels.webhook, { on: false, url: null });

    // Switching Company -> Personal ALSO clears teammate-configured email & webhook destinations:
    row.channels.email = { on: true, to: ['teammate@example.com'] };
    row.channels.webhook = { on: true, url: 'https://hooks.example.com/teammate' };
    const personal = await fetch(`${base}/api/team-workflows/${WF_ID}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ visibility: 'personal' }),
    });
    assert.equal(personal.status, 200);
    assert.deepEqual(row.channels.email, { on: false, to: [] });
    assert.deepEqual(row.channels.webhook, { on: false, url: null });

    // Clearing webhook URL without explicitly passing on:false disables webhook automatically:
    row.channels.webhook = { on: true, url: 'https://hooks.example.com/mine' };
    const cleared = await fetch(`${base}/api/team-workflows/${WF_ID}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ channels: { webhook: { url: null } } }),
    });
    assert.equal(cleared.status, 200);
    assert.deepEqual(row.channels.webhook, { on: false, url: null });
  } finally {
    srv.close();
  }
});

test('channelsOf preserves email and webhook defaults cleanly (GET-1944)', () => {
  const out = channelsOf({ email: { on: true, to: ['A@B.com'] }, webhook: { on: true, url: 'https://hooks.example.com/a' } }, {});
  assert.deepEqual(out.email, { on: true, to: ['a@b.com'] });
  assert.deepEqual(out.webhook, { on: true, url: 'https://hooks.example.com/a' });
});

test('usageRow().source matches workflow_run_usage_source_check in supabase/schema.sql for every model (GET-1944)', async () => {
  const schema = await readFile(new URL('../../../supabase/schema.sql', import.meta.url), 'utf8');
  const match = schema.match(/workflow_run_usage_source_check\s+CHECK\s*\(\(source\s*=\s*ANY\s*\(ARRAY\[([^\]]+)\]\)\)\)/);
  assert.ok(match, 'workflow_run_usage_source_check constraint must exist in supabase/schema.sql');
  const allowed = new Set([...match[1].matchAll(/'([^']+)'::text/g)].map((m) => m[1]));
  assert.ok(allowed.has('openai'), 'openai must be allowed by workflow_run_usage_source_check');
  assert.ok(allowed.has('openrouter'), 'openrouter must be allowed by workflow_run_usage_source_check');
  for (const model of TEAM_WORKFLOW_MODELS) {
    const row = usageRow({
      routine: { workspace_id: 'ws-1', id: 'wf-1', user_id: 'u-1' },
      runId: 'run-1',
      model,
      total: { input_tokens: 100, output_tokens: 50, reported_cost: 0, unreported: 1, calls: 1 },
      now: NOW,
    });
    assert.ok(allowed.has(row.source), `model ${model.id} produced disallowed source "${row.source}"`);
  }
});

test('runOpenAIResponsesTurns executes stateless multi-turn tool calls on /v1/responses and normalizes usage (GET-1944)', async () => {
  const requests = [];
  const usages = [];
  let turn = 0;
  const fetchFn = async (url, init) => {
    requests.push({ url, body: JSON.parse(init.body) });
    turn += 1;
    if (turn === 1) {
      return {
        ok: true,
        json: async () => ({
          id: 'resp_1',
          status: 'completed',
          output: [
            { type: 'reasoning', id: 'rs_1', encrypted_content: 'enc_blob_1' },
            { type: 'reasoning', id: 'rs_unencrypted' },
            { type: 'function_call', call_id: 'call_1', name: 'linear_list_issues', arguments: '{"state":"open"}' },
          ],
          usage: { input_tokens: 120, output_tokens: 20, input_tokens_details: { cached_tokens: 20 } },
        }),
      };
    }
    return {
      ok: true,
      json: async () => ({
        id: 'resp_2',
        status: 'completed',
        output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '# Post-Meeting Brief\n\nAll caught up.' }] }],
        usage: { input_tokens: 200, output_tokens: 40, input_tokens_details: { cached_tokens: 50 } },
      }),
    };
  };
  let finalContent = '';
  for await (const ev of runOpenAIResponsesTurns({
    model: { modelId: 'gpt-6.1-sol', baseURL: OPENAI_BASE_URL, apiKeyEnv: null, context: 400000 },
    system: 'Write a concise brief.',
    tools: [{ name: 'linear_list_issues', description: 'List issues', input_schema: { type: 'object', properties: {} } }],
    seedMessages: [{ role: 'user', content: 'Run the brief.' }],
    maxTurns: 4,
    maxTokens: 2000,
    runTool: async () => ({ issues: [{ id: 'GET-1944' }] }),
    onUsage: (u) => usages.push(u),
    fetchFn,
  })) {
    if (ev.type === 'done') finalContent = ev.content;
  }
  assert.equal(requests.length, 2);
  assert.equal(requests[0].url, `${OPENAI_BASE_URL}/responses`);
  assert.equal(requests[0].body.store, false);
  assert.deepEqual(requests[0].body.include, ['reasoning.encrypted_content']);
  assert.equal(requests[0].body.tools[0].strict, false);
  assert.equal(requests[1].body.input.some((x) => x.type === 'reasoning' && x.id === 'rs_1'), true);
  assert.equal(requests[1].body.input.some((x) => x.type === 'reasoning' && x.id === 'rs_unencrypted'), false);
  assert.equal(requests[1].body.input.some((x) => x.type === 'function_call_output' && x.call_id === 'call_1'), true);
  assert.match(finalContent, /Post-Meeting Brief/);
  assert.equal(usages.length, 2);
  assert.deepEqual(usages[0], { input_tokens: 100, output_tokens: 20, cache_read_input_tokens: 20, cache_creation_input_tokens: 0 });
});
