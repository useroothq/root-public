// Root Worker — background signal ingestion and scheduled pollers.
//
// Runs two things:
//   1. A lightweight HTTP server for inbound webhooks (LinkedIn, Fireflies, RB2B, etc.)
//   2. Scheduled pollers using node-cron for predictable timing

import { keepSelfPages } from './workers/selfPages.mjs';
import { advanceBrainSetups, kickBrainSetup } from './workers/brainSetup.mjs';
import { logDueForDeletion } from './workers/dataDeletionList.mjs';
import { learnBrains } from './workers/brainLearn.mjs';
import { retryUnreadMeetings } from './workers/retryUnreadMeetings.mjs';
import './bootEnv.mjs'; // first — normalizes APP_URL/API_URL from domains before any module reads them
import express from 'express';
import cron from 'node-cron';
import { runAutomationDailyPoll, emitDealEventsPoll, emitStalledDealsPoll, emitIcpEventsPoll, emitPeopleAddedPoll, pruneWebhookDeliveries, reconcileAfterCallWebhooks, processAccountSignals, detectNextStepSignalsPoll, processHubspotFieldChanges, processPostHogEvents, registerStepHandler, resumeWaitingRuns, tickMonitors, workflowAiSource } from '@useroothq/core';

import { fileRecentConversationCards } from '@useroothq/core';
import { runThreadCards } from './workers/threadCards.mjs';
import { getSupabaseClient, sweepSupportAccess, registerCrmPushHandler, pushActivityToAllCrms, logWorkerRun, registerActivityHook, pipelineStageHook, crmAgentHook, registerCommitteeProvider, loadBuyingCommittee } from '@useroothq/core';
import { registerEvidenceLayer } from './lib/evidence/index.mjs';
import { registerEngineStepHandlers } from './lib/engineStepHandlers.mjs';
import { mayReadWorkspace, mayUseDataCredits } from './lib/creditGate.mjs';
// Gmail and Google Calendar are scheduled scans through Composio (services/gmailSync.mjs,
// services/calendarSync.mjs); their push triggers only get new items in sooner — GET-221, GET-234.
import { syncAllCalendars } from './services/calendarSync.mjs';
import { syncAllGmail } from './services/gmailSync.mjs';
import { pollAllSmtpWorkspaces } from './pollers/smtp.mjs';
import { pollAllGranolaWorkspaces } from './pollers/granola.mjs';
import { pollAllWisprWorkspaces } from './pollers/wispr.mjs';
import { pollAllFellowWorkspaces } from './pollers/fellow.mjs';
import { pollAllRingCentralWorkspaces } from './pollers/ringcentral.mjs';
import { pollPostHogUsage } from './pollers/posthog.mjs';
import { pollNotetakers } from './pollers/notetakers.mjs';
import { backfillComposioConnection } from './services/composioBackfill.mjs';
import { webhookRouter } from './webhooks/index.mjs';
import { loadHosted, isSelfHosted } from './lib/hosted.mjs';
import { handleWhatsAppWebhook } from '@useroothq/core/features';
import { runSlackPersonalDms } from './workers/slackPersonalDms.mjs';
import { runSlackIngestion } from './workers/slackIngestion.mjs';
import { runFollowUpBuilder } from './workers/followUpBuilder.mjs';
import { runCsSnapshots } from './workers/csSnapshots.mjs';
import { scoreEntities } from './workers/scoreEntities.mjs';
import { runScorecardLoop } from './workers/scorecardLoop.mjs';
import { runWinModelFit } from './workers/winModelFit.mjs';
import { runIcpBacktests } from './workers/icpBacktest.mjs';
import { runForecastSnapshots } from './workers/forecastSnapshot.mjs';
import { runMemberNotificationEmails } from './workers/memberNotificationEmails.mjs';
import { brainMeetingHooks } from './workers/brainInsights.mjs';
import { bookBotsAfterScan } from './workers/meetingBots.mjs';
import { reprocessLinkedIn } from './webhooks/handlers/linkedin.mjs';
import { handleRecallEvent } from './webhooks/handlers/recall.mjs';
import { registerReprocessor, processWebhookInbox } from './workers/webhookRetry.mjs';
import { registerMeetingHooks } from './lib/meetingHooks.mjs';
import { registerCalendarHooks } from './lib/calendarHooks.mjs';
import { deliverTriggers } from './workers/triggerDelivery.mjs';
import { deliverGithubDispatches } from './workers/githubDispatch.mjs';
import { resolveOutcomes } from './workers/mindOutcomes.mjs';
import { runActionItemClosure } from './workers/actionItemClosure.mjs';
import { runCloseRecords } from './workers/closeRecords.mjs';
import { processClaimJobs } from './workers/claimEngine.mjs';
import { writeHeartbeat } from './workers/heartbeat.mjs';
import { processInvariants } from './workers/invariants.mjs';
import { processContactEnrichmentJobs, processSyncJobs } from './workers/contactEnrichmentJobs.mjs';
import { startOwnBackfills } from './workers/ownBackfillJobs.mjs';
import { scoreIntentCron } from './intentScore.mjs';
import { runPipelineStageStats } from './workers/pipelineStageStats.mjs';
import { runEmailThreadsDaily } from './workers/emailThreadsDaily.mjs';
import { REINGEST } from './webhooks/reingest.mjs';
import { runRoutingRereads } from './workers/routingRereads.mjs';
import { matchUnresolvedByName } from './workers/unmatchedByName.mjs';
import { runReadLedger } from './workers/readLedger.mjs';
import { computeClaimPatternsCron } from './computeClaimPatterns.mjs';
import { runCrmAutoSync, runCrmDealSync } from './workers/crmSync.mjs';
import { runCrmHygieneSweep } from './workers/crmHygiene.mjs';
import { runRuleChecks } from './workers/ruleChecks.mjs';
import { runStageDerivation } from './workers/stageDerivation.mjs';
import { runMemoryNightly } from './memory/coldStart.mjs';
import { runApiNotificationEmails } from './workers/apiNotificationEmails.mjs';
import { runAuditSweep } from './workers/auditSweep.mjs';
import { runHealthRefresh } from './workers/healthRefresh.mjs';
import { refreshCompanySummary, runCompanySummaryStageSweep, runAccountSummaryCatchUp } from './signals/companySummary.mjs';
import { runPersonSummaryCatchUp } from './signals/summaryRefresh.mjs';
import { runTopicCatchUp } from './signals/topicRefresh.mjs';
import { runReconcileSweep } from './signals/reconcileAccount.mjs';
import { refreshDealOverview, ACCOUNT_DEAL_ID } from './signals/dealOverview.mjs';
import { opsAlert } from './lib/opsAlert.mjs';
import { initSentry, captureException as sentryCapture } from './lib/sentry.mjs';
import { runAdoptOwnership } from './workers/adoptOwnership.mjs';
import { runListRowsRefresh } from './workers/listRowsRefresh.mjs';
import { runDealHealthRefresh } from './workers/dealHealthRefresh.mjs';
import { runApiRequestLogRetention } from './workers/apiRequestLogRetention.mjs';
import { runViewLogRetention } from './workers/viewLogRetention.mjs';
import { apiInternalBase } from './lib/apiInternal.mjs';
initSentry('worker'); // no-op unless SENTRY_DSN is set

// Wire webhook-driven activity logging → CRM push at module load.
// Worker is where most logActivity() calls originate (Gmail replies,
// Fireflies/Fathom meetings, LinkedIn messages, Calendly bookings, etc.)
// CRM push is OFF — Root is read-only. We pull the CRM into the substrate and
// never write back. Unregistered handler = notifyCrmPush() is a no-op, so every
// logActivity() call path is unchanged. Re-enable by uncommenting (same in
// apps/api/src/index.mjs).
// registerCrmPushHandler(pushActivityToAllCrms);
void registerCrmPushHandler; void pushActivityToAllCrms;

// Automation steps that need the API's connections (GET-543): a Slack step in a run that started
// here (a signal, a finished call, a deal) is posted by the API, which holds the bot token.
const viaApi = (path, failed) => async ({ supabase: _s, ...args }) => {
  const secret = process.env.WORKER_SECRET;
  const base = apiInternalBase();
  if (!secret || !base) return failed('not_available_here');
  const resp = await fetch(`${base}/internal/automation-steps/${path}`, {
    method: 'POST',
    headers: { 'x-worker-secret': secret, 'content-type': 'application/json' },
    body: JSON.stringify(args),
  });
  return resp.ok ? resp.json() : failed(`api_${resp.status}`);
};
registerStepHandler('slack', viaApi('slack', (r) => ({ ok: false, reason: `slack_${r}` })));
registerStepHandler('gmail_draft', viaApi('gmail-draft', (r) => ({ status: 'failed', error: r })));
registerStepHandler('meter', viaApi('meter', () => ({ ok: false })));
registerStepHandler('smtp_send', viaApi('smtp-send', (r) => ({ ok: false, reason: `smtp_${r}` })));
// Records are written by the API, through the same edit policies as a person's edit (GET-1215).
registerStepHandler('record_write', viaApi('record-write', (r) => ({ ok: false, reason: `record_write_${r}` })));
// The daily deal pass asks before each run (GET-881): the same cached, fail-open gate extraction uses.
registerStepHandler('credit_gate', ({ workspaceId }) => mayReadWorkspace(workspaceId));
// Signals on tracked accounts spend data credits (GET-1446): monitors ask before they file.
registerStepHandler('data_credit_gate', ({ workspaceId }) => mayUseDataCredits(workspaceId));
// Who pays for a workflow's AI steps (GET-1374): the owner's own Claude or Codex by default.
registerStepHandler('workflow_ai_source', ({ supabase, workspaceId }) => workflowAiSource(supabase ?? getSupabaseClient(), workspaceId));
// Every webhook a run posts to goes through the SSRF guard, and what a run reads about an account on
// its owner's behalf is what its owner may see (GET-868).
registerEngineStepHandlers(registerStepHandler);

// Pipeline-stage advancement + outcome resolution are a PRODUCT hook on the substrate's activity
// seam (context-graph decouple #1). MUST be registered here too — the worker logs the bulk of
// activities (webhooks, pollers), so a missing registration silently freezes stage advancement.
registerActivityHook(pipelineStageHook);
// The CRM agent (same registration as apps/api): which deal was this activity about.
// Off unless crm_sync_configs.crm_agent_enabled is true for the workspace.
registerActivityHook(crmAgentHook);
// Evidence layer — file the raw of every connector touch into the owning member's
// personal vault (accounts/ + people/). Registered here so both live webhooks/pollers
// AND the historical backfill (which all flow through logActivity) materialize evidence.
registerEvidenceLayer();
// Buying committee provider (decouple #4) — register here too so worker-side getAccountRecord
// calls also return the committee.
registerCommitteeProvider((sb, ws, eid) => loadBuyingCommittee(sb, ws, eid, 'buying_group'));

// ── Validate required env vars ────────────────────────────────────────────────
const REQUIRED = ['SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY'];
for (const key of REQUIRED) {
  if (!process.env[key]) {
    console.error(`[WORKER] Missing required env var: ${key}`);
    process.exit(1);
  }
}

// ── Process-level safety net ───────────────────────────────────────────────────
// The worker runs long-lived pollers; an unhandled rejection must not silently kill
// the loop with only docker restart to notice. Log loudly + page, don't exit on a
// rejection (individual tick catches already isolate expected failures).
process.on('unhandledRejection', (reason) => {
  console.error('[worker unhandledRejection]', reason);
  sentryCapture(reason instanceof Error ? reason : new Error(String(reason)), { kind: 'unhandledRejection' });
  opsAlert('Worker unhandledRejection', reason?.stack || String(reason), { key: 'worker-unhandledRejection' });
});
process.on('uncaughtException', (err) => {
  console.error('[worker uncaughtException]', err);
  sentryCapture(err, { kind: 'uncaughtException' });
  opsAlert('Worker uncaughtException', err?.stack || String(err), { key: 'worker-uncaughtException' });
});

// ── Shutdown: hand back the locks ────────────────────────────────────────────
// A deploy stops this container with SIGTERM, often mid-job. A lock it still held would keep that
// workspace's next run (nightly board, backfill) out for the rest of its lease — an hour. Released
// here, the next run starts straight away and picks up where this one stopped. Docker allows ten
// seconds; a handful of deletes takes well under one.
for (const sig of ['SIGTERM', 'SIGINT']) {
  process.once(sig, async () => {
    const { releaseHeldLocks } = await import('@useroothq/core');
    const n = await releaseHeldLocks().catch(() => 0);
    console.log(`[WORKER] ${sig}: released ${n} lock${n === 1 ? '' : 's'}, exiting`);
    process.exit(0);
  });
}

// ── Inbound webhook server ────────────────────────────────────────────────────
const app = express();
app.use(express.json({
  limit: '5mb',
  // Preserve raw body bytes so webhook handlers can verify signatures
  // (Calendly, Stripe, etc.) against exactly what the sender hashed.
  verify: (req, _res, buf) => { req.rawBody = buf; },
}));

app.get('/health', (_req, res) => res.json({ ok: true, service: 'root-worker' }));
app.use('/inbound', webhookRouter);

// Internal: run the history backfill for a just-connected Composio account, so a member's
// existing inbox/calendar flows in on connect, not just new events. Called by the API side
// (finalizeComposioConnection) after a connection goes ACTIVE. Secret-guarded and dormant
// unless WORKER_SECRET is set (same gate as the other internal worker routes).
// The native Google callback (GET-765, self-host) calls /internal/google/backfill: same handler,
// same scans, the connection row says which transport reads it.
const connectionBackfillHandler = async (req, res) => {
  const secret = process.env.WORKER_SECRET;
  if (!secret || req.get('x-worker-secret') !== secret) return res.status(403).json({ error: 'forbidden' });
  const connectionId = req.body?.connectionId;
  if (!connectionId) return res.status(400).json({ error: 'connection_id_required' });
  // Ack immediately; do the work fire-and-forget so a slow fetch never blocks connect.
  res.json({ ok: true, queued: true });
  try {
    const supabase = getSupabaseClient();
    const { data: conn } = await supabase
      .from('workflow_provider_connections')
      .select('id, workspace_id, owner_user_id, account_email, managed_by, composio_connection_id, workflow_providers!inner(name)')
      .eq('id', connectionId)
      .maybeSingle();
    if (!conn) { console.warn('[composio/backfill] connection not found:', connectionId); return; }
    const r = await backfillComposioConnection(supabase, conn);
    console.log(`[composio/backfill] connection=${connectionId} ok=${r.ok} logged=${r.logged ?? 0}${r.error ? ` err=${r.error}` : ''}`);
  } catch (err) {
    console.warn('[composio/backfill] failed:', err?.message || err);
  }
};
app.post('/internal/composio/backfill', connectionBackfillHandler);
app.post('/internal/google/backfill', connectionBackfillHandler);

// Internal: a new person's first look (GET-1322), the onboarding's "Here's your profile". Answers
// with the page: their About you page when there is one, else one written now from their mail's
// headers and their calendar. Called by the API over the compose network (ROOT_WORKER_URL).
app.post('/internal/first-look', async (req, res) => {
  const secret = process.env.WORKER_SECRET;
  if (!secret || req.get('x-worker-secret') !== secret) return res.status(403).json({ error: 'forbidden' });
  const { workspaceId, userId } = req.body || {};
  if (!workspaceId || !userId) return res.status(400).json({ error: 'workspace_and_user_required' });
  try {
    const { firstLook } = await import('./workers/firstLook.mjs');
    return res.json(await firstLook(getSupabaseClient(), workspaceId, userId));
  } catch (err) {
    console.warn('[first-look] failed:', err?.message || err);
    return res.status(500).json({ error: 'first_look_failed' });
  }
});

// Internal: start a GTM Brain research run now (GET-1508). Called by the API (POST /api/brain/setup)
// over the compose network (ROOT_WORKER_URL) right after it creates the run, so the onboarding screen
// shows the research begin within a second instead of at the next 15 second pass. Acks at once; the
// run is worked in the background, and the 15 second pass skips it while it is.
app.post('/internal/brain-setup/kick', (req, res) => {
  const secret = process.env.WORKER_SECRET;
  if (!secret || req.get('x-worker-secret') !== secret) return res.status(403).json({ error: 'forbidden' });
  const runId = req.body?.runId;
  if (!runId) return res.status(400).json({ error: 'run_id_required' });
  res.status(202).json({ ok: true, queued: true });
  kickBrainSetup(getSupabaseClient(), runId)
    .then((n) => { if (n) console.log(`[BRAIN_SETUP] kick ${runId}: worked ${n} step(s)`); })
    .catch((err) => console.error('[BRAIN_SETUP] kick failed', err.message));
});

// Internal: rewrite one account's summary now — the refresh button on the account page.
// Called by the API over the compose network (ROOT_WORKER_URL). Answers with the new text,
// because the claim it writes is projected a moment later and a re-fetch would miss it.
app.post('/internal/company-summary', async (req, res) => {
  const secret = process.env.WORKER_SECRET;
  if (!secret || req.get('x-worker-secret') !== secret) return res.status(403).json({ error: 'forbidden' });
  const { workspaceId, companyId } = req.body || {};
  if (!workspaceId || !companyId) return res.status(400).json({ error: 'workspace_and_company_required' });
  try {
    const r = await refreshCompanySummary(getSupabaseClient(), workspaceId, companyId, { reason: 'manual' });
    return res.json(r?.summary ? { summary: r.summary, generated_at: r.generated_at } : { summary: null, skipped: r?.skipped ?? null });
  } catch (err) {
    console.warn('[company-summary] failed:', err?.message || err);
    return res.status(502).json({ error: 'summary_failed' });
  }
});

// Internal: write one deal's "How to win this deal" now (GET-793) — the deal page asks on first
// open and on refresh. Same door and secret as the account summary above.
app.post('/internal/deal-overview', async (req, res) => {
  const secret = process.env.WORKER_SECRET;
  if (!secret || req.get('x-worker-secret') !== secret) return res.status(403).json({ error: 'forbidden' });
  const { workspaceId, companyId, dealId } = req.body || {};
  if (!workspaceId || !companyId || !dealId) return res.status(400).json({ error: 'workspace_company_and_deal_required' });
  if (dealId !== ACCOUNT_DEAL_ID && !/^[0-9a-f-]{36}$/i.test(String(dealId))) return res.status(400).json({ error: 'invalid_deal' });
  try {
    const r = await refreshDealOverview(getSupabaseClient(), workspaceId, companyId, dealId);
    return res.json(r?.overview ? { overview: r.overview, generated_at: r.generated_at } : { overview: null, skipped: r?.skipped ?? null });
  } catch (err) {
    console.warn('[deal-overview] failed:', err?.message || err);
    return res.status(502).json({ error: 'overview_failed' });
  }
});

// Internal: re-run one already-received meeting through the ingest pipeline, attached to a
// contact the agent chose (POST /v2/unresolved/:id/resolve). NOT the /inbound door: that one is
// public and signature-checked, and an internal re-fire carries no provider signature. Caddy
// proxies only /inbound/*, so /internal/* is reachable on the compose network alone — plus the
// same x-worker-secret every internal route uses.
//
// Each note-taker's reprocessor takes the id in its own shape: webhooks/reingest.mjs.

app.post('/internal/reingest', async (req, res) => {
  const secret = process.env.WORKER_SECRET;
  if (!secret || req.get('x-worker-secret') !== secret) return res.status(403).json({ error: 'forbidden' });
  const { source, workspaceId, externalId, resolveToEntityId } = req.body || {};
  const build = REINGEST[String(source || '').toLowerCase()];
  if (!build) return res.status(400).json({ error: `unsupported_source_${source}` });
  if (!workspaceId || !externalId) return res.status(400).json({ error: 'workspace_and_external_id_required' });
  try {
    const [run, body] = build(externalId, resolveToEntityId ?? null);
    const result = await run(getSupabaseClient(), workspaceId, body);
    return res.json({ ok: true, ...(result ?? {}) });
  } catch (err) {
    console.warn(`[reingest/${source}] failed:`, err?.message || err);
    return res.status(502).json({ error: 'reingest_failed', message: err?.message || String(err) });
  }
});

// The hosted layer (GET-1722): src/hosted/index.mjs when this checkout has it, else null (the
// open-source build). Only pricing, billing and running Root Cloud live there; every feature is
// scheduled below. It adds its cron jobs here, before the server listens.
const hosted = await loadHosted();
hosted?.register?.({ cron, app });

// The GTM brain's half of an internal meeting's summary (GET-839), and the retry paths and the
// meeting-bot hook for the inbound sources mounted in webhooks/index.mjs.
registerMeetingHooks(brainMeetingHooks);
registerReprocessor('linkedin', reprocessLinkedIn);
registerReprocessor('whatsapp', (db, workspaceId, body) => handleWhatsAppWebhook(db, body, { workspaceId }));
// The meeting bot (GET-1092). Off until RECALL_* is set: the scan hook then does nothing.
registerReprocessor('recall', handleRecallEvent);
registerCalendarHooks({ afterScan: bookBotsAfterScan });

const PORT = process.env.WORKER_PORT ?? 3001;
app.listen(PORT, () => console.log(`[WORKER] Webhook server on :${PORT}`));

// ── Support-access sweeper — every 15 minutes ────────────────────────────────
//
// Operator support access is a real, expiring workspace membership. Access we have to
// remember to remove is access nobody removes, so the clock removes it. Frequent on purpose:
// the window between expiry and sweep is time we can still read a customer's data after we
// said we would stop.
cron.schedule('3,18,33,48 * * * *', async () => {
  try { await sweepSupportAccess(getSupabaseClient()); } catch (e) { console.error('[WORKER] support sweep:', e?.message || e); }
});
console.log('[WORKER] Support-access sweeper — every 15 minutes');

// ── SMTP/IMAP poller — every hour ────────────────────────────────────────────
async function runSmtpPoller() {
  try { await pollAllSmtpWorkspaces(); }
  catch (err) { console.error('[WORKER] SMTP poll error:', err.message); }
}
runSmtpPoller();
cron.schedule('35 * * * *', runSmtpPoller);
console.log('[WORKER] SMTP/IMAP poller — hourly at :35');

// ── Google Calendar scan — every 30 min ───────────────────────────────────────
// The calendar is state: the scan reconciles [-1d, +30d] of every connected calendar, so moved
// and cancelled meetings land too, and a trigger only brings the next scan forward. Runs at boot
// so a deploy never leaves upcoming meetings stale. One Composio read per calendar per run.
async function runCalendarSync() {
  try { await syncAllCalendars(); }
  catch (err) { console.error('[WORKER] Calendar sync error:', err.message); }
}
runCalendarSync();
cron.schedule('6,36 * * * *', runCalendarSync);
console.log('[WORKER] Google Calendar scan — every 30 min, at :06 and :36');

// ── Account summaries after a stage change — every 15 min ─────────────────────
// Rewrites only the accounts whose stage moved since the last tick (GET-223). New facts
// refresh a summary from the extractor; this covers stage writers that aren't extraction.
cron.schedule('9,24,39,54 * * * *', () => runCompanySummaryStageSweep().catch(err =>
  console.error('[WORKER] Company summary sweep error:', err.message)));
console.log('[WORKER] Account summary stage sweep — every 15 min');

// ── Account summaries behind their facts — every 15 min (GET-1255) ────────────
// Restart-proof: the after-facts timer lives in memory and a deploy drops it.
cron.schedule('4,19,34,49 * * * *', () => runAccountSummaryCatchUp().catch(err =>
  console.error('[WORKER] Account summary catch-up error:', err.message)));
console.log('[WORKER] Account summary catch-up — every 15 min');
// ── Person summaries behind their facts — every 15 min (GET-1273) ─────────────
cron.schedule('9,24,39,54 * * * *', () => runPersonSummaryCatchUp().catch(err =>
  console.error('[WORKER] Person summary catch-up error:', err.message)));
console.log('[WORKER] Person summary catch-up — every 15 min');
// ── Topics behind their recent facts — every 15 min (GET-1276) ────────────────
cron.schedule('12,27,42,57 * * * *', () => runTopicCatchUp().catch(err =>
  console.error('[WORKER] Topics catch-up error:', err.message)));
console.log('[WORKER] Topics catch-up — every 15 min');

// ── Gmail scan — every 30 min ─────────────────────────────────────────────────
// Every connected mailbox, last day, received and sent. Filed only against people already in
// the graph, deduped on the message id. Offset from the calendar scan so they don't stack.
async function runGmailSync() {
  try { await syncAllGmail(); }
  catch (err) { console.error('[WORKER] Gmail sync error:', err.message); }
}
runGmailSync();
cron.schedule('15,45 * * * *', runGmailSync);
console.log('[WORKER] Gmail scan — every 30 min');

// ── Granola poller — every 15 min ─────────────────────────────────────────────
// No env gate: Granola is per-connection BYOK, so this is a cheap no-op when no
// workspace has connected it. 15-min cadence because webhooks are plan-gated and
// this is the primary ingest path for most Granola users.
async function runGranolaPoller() {
  try { await pollAllGranolaWorkspaces(); }
  catch (err) { console.error('[WORKER] Granola poll error:', err.message); }
}
runGranolaPoller();
cron.schedule('11,26,41,56 * * * *', runGranolaPoller);
console.log('[WORKER] Granola poller — every 15 min, offset');

// ── Wispr Flow poller — every 15 min (GET-1136) ──────────────────────────────
// Wispr sends no webhooks, so on every install this is how its meetings arrive. A no-op with no
// connection. Started on the schedule only: a restart must not race a token refresh in flight.
async function runWisprPoller() {
  try { await pollAllWisprWorkspaces(); }
  catch (err) { console.error('[WORKER] Wispr poll error:', err.message); }
}
cron.schedule('7,22,37,52 * * * *', runWisprPoller);
console.log('[WORKER] Wispr Flow poller — every 15 min, offset');

// ── Reads cut short — every 15 min (GET-1174) ─────────────────────────────────
// A call's read runs after its transcript is saved; a restart in those minutes lost it for good.
// This reads those calls again, once.
async function runReadRetry() {
  try { const n = await retryUnreadMeetings(getSupabaseClient()); if (n) console.log(`[READ_RETRY] read ${n} call(s)`); }
  catch (err) { console.error('[WORKER] Read retry error:', err.message); }
}
cron.schedule('12,27,42,57 * * * *', runReadRetry);
console.log('[WORKER] Reads cut short — every 15 min, offset');

// ── A card for every filed conversation (GET-1746) ──────────────────
// A sync files emails and calls and reads nothing; `conversations` and `search` read cards. So each
// conversation filed in the last few hours gets an unread card (and a call's transcript is indexed
// for search) until a read writes the full one.
async function runFiledCards() {
  try {
    const n = await fileRecentConversationCards(getSupabaseClient(), { since: new Date(Date.now() - 3 * 3600_000).toISOString() });
    if (n.emails || n.calls) console.log(`[FILED_CARDS] ${JSON.stringify(n)}`);
  } catch (err) { console.error('[WORKER] Filed cards error:', err.message); }
}
// Every 5 minutes since GET-1813, so an email thread has its card within minutes and is read 10
// minutes after its last message (below).
cron.schedule('*/5 * * * *', runFiledCards);
console.log('[WORKER] Filed conversation cards — every 5 min');

// ── Email thread cards, read — every 2 min (GET-1813) ────────────────────────
// An unread email card whose last message is 10 minutes old is read: summary, next step, who owes
// the reply, tags. A new message puts it back to unread and it is read again once that settles.
async function runThreadCardReads() {
  try {
    const n = await runThreadCards(getSupabaseClient());
    if (n && (n.read || n.failed || n.bulk)) console.log(`[THREAD_CARDS] ${JSON.stringify(n)}`);
  } catch (err) { console.error('[WORKER] Thread cards error:', err.message); }
}
cron.schedule('*/2 * * * *', runThreadCardReads);
console.log('[WORKER] Email thread cards — every 2 min');

// ── Who we are — hourly (GET-1174) ───────────────────────────────────────────
// Every workspace's Company page and every person's About you page, written from the website and the
// calls without anyone setting them up, and kept current (at most once a day per page, only when
// something new came in).
async function runSelfPages() {
  try { const n = await keepSelfPages(getSupabaseClient()); if (n) console.log(`[SELF_PAGES] wrote ${n} page(s)`); }
  catch (err) { console.error('[WORKER] Self pages error:', err.message); }
}
cron.schedule('33 * * * *', runSelfPages);
console.log('[WORKER] Who we are pages — hourly');

// The GTM Brain's research setup (GET-1400): open server runs work their next steps; results are proposals.
// Every 15 seconds since GET-1418: a new person watches it run during onboarding. A new run is also
// kicked the moment it is created (/internal/brain-setup/kick, GET-1508). Passes may overlap: each run
// is worked by one pass at a time (advanceBrainSetups skips a run already in flight), so a long run no
// longer holds up a new one.
cron.schedule('*/15 * * * * *', () => {
  advanceBrainSetups(getSupabaseClient())
    .then((n) => { if (n) console.log(`[BRAIN_SETUP] worked ${n} step(s)`); })
    .catch((err) => console.error('[BRAIN_SETUP] failed', err.message));
});
console.log('[WORKER] GTM Brain setup — every 15 seconds');

// Data due to be deleted (GET-1455): blocked 30 days. LIST ONLY, daily; nothing is deleted yet.
if (!isSelfHosted()) {
  cron.schedule('15 5 * * *', () => logDueForDeletion(getSupabaseClient())
    .catch((err) => console.error('[DATA_DELETION_DUE] failed', err.message)), { timezone: 'UTC' });
  console.log('[WORKER] Data deletion list (list only) — daily at 05:15 UTC');
}

// The GTM Brain's update loop (GET-1400): shared buyer evidence becomes suggested updates, daily.
cron.schedule('40 4 * * *', () => learnBrains(getSupabaseClient())
  .then((r) => { if (r.proposed) console.log(`[BRAIN_LEARN] ${r.proposed} suggested update(s) across ${r.workspaces} workspace(s)`); })
  .catch((err) => console.error('[BRAIN_LEARN] failed', err.message)), { timezone: 'UTC' });
console.log('[WORKER] GTM Brain updates — daily');

// ── Fireflies + Fathom pollers — every 15 min, self-host (GET-854) ───────────
// Cloud gets these meetings by webhook. A self-hosted install usually has no public address
// for the webhook to reach, so it polls instead. NOTETAKER_POLLING=true turns it on anywhere
// (a safety net beside the webhook: reads are read-once), =false turns it off.
const notetakerPolling = process.env.NOTETAKER_POLLING
  ? process.env.NOTETAKER_POLLING === 'true'
  : isSelfHosted();
if (notetakerPolling) {
  const runNotetakerPoller = () => pollNotetakers()
    .catch(err => console.error('[WORKER] Notetaker poll error:', err.message));
  cron.schedule('14,29,44,59 * * * *', runNotetakerPoller);
  console.log('[WORKER] Fireflies + Fathom poller — every 15 min');
}

// ── Fellow poller — every 15 min, offset from Granola ────────────────────────
// Only reads Fellow connections with NO webhook (webhooks switched off on their Fellow
// workspace); connections with one are fed by the webhook. No-op when there are none.
async function runFellowPoller() {
  try { await pollAllFellowWorkspaces(); }
  catch (err) { console.error('[WORKER] Fellow poll error:', err.message); }
}
cron.schedule('7,22,37,52 * * * *', runFellowPoller);
console.log('[WORKER] Fellow poller — every 15 min');

// ── RingCentral poller — every 5 min ─────────────────────────────────────────
// The company call log is RingCentral's only feed (no account-level "call ended" event), so this
// is the ingest path for every RingCentral connection (GET-289). No-op when there are none; a run
// that outlasts the tick is skipped, not doubled.
async function runRingCentralPoller() {
  try { await pollAllRingCentralWorkspaces(); }
  catch (err) { console.error('[WORKER] RingCentral poll error:', err.message); }
}
cron.schedule('2,7,12,17,22,27,32,37,42,47,52,57 * * * *', runRingCentralPoller);
console.log('[WORKER] RingCentral poller — every 5 min');

// ── PostHog usage — hourly, each connection once a day (GET-751) ──────────────
// Hourly so a new connection gets its first pull within the hour; a connection pulled in the
// last 20 hours is skipped. No-op when nobody has PostHog connected.
cron.schedule('41 * * * *', () => pollPostHogUsage().catch(err =>
  console.error('[WORKER] PostHog usage error:', err.message)));
console.log('[WORKER] PostHog usage — hourly at :41, once a day per connection');

// ── Pipeline stage decay — daily at 03:00 UTC ────────────────────────────────
async function runPipelineDecay() {
  const supabase = getSupabaseClient();
  const startedAt = new Date();
  try {
    const { error } = await supabase.rpc('decay_pipeline_stages');
    if (error) throw error;
    console.log('[WORKER] Pipeline stage decay complete');
    await logWorkerRun(supabase, {
      worker: 'pipeline_decay',
      status: 'success',
      summary: 'pipeline stage decay complete',
      startedAt,
    });
  } catch (err) {
    console.error('[WORKER] Pipeline decay error:', err.message);
    await logWorkerRun(supabase, {
      worker: 'pipeline_decay',
      status: 'error',
      summary: 'pipeline decay failed',
      error: err.message,
      startedAt,
    });
  }
}

cron.schedule('0 3 * * *', runPipelineDecay, { timezone: 'UTC' });
console.log('[WORKER] Pipeline decay — daily at 03:00 UTC');

// ── Task closure — daily at 03:40 UTC ───────────────────────────────────────
// `autoCloseActionItems` only ever ran as a side effect of opening the Tasks page, so a workspace
// nobody opened never closed a task: one customer had nearly every task still open while worker_runs
// held no closure job at all, because there was none (GET-384). The engine was never broken — GET-357
// made it capable of closing items and nothing invoked it.
//
// Rules-first and bounded: rule closures are free, the model path caps at 12 per workspace per run
// and skips items with no activity after the promise. Daily is deliberate — a follow-up closing a
// day late costs nothing, and it keeps the ceiling at one bounded pass per workspace per day.
cron.schedule('40 3 * * *', () => runActionItemClosure().catch(err =>
  console.error('[ACTION_ITEM_CLOSURE]', err?.message ?? err)), { timezone: 'UTC' });
console.log('[WORKER] Task closure — daily at 03:40 UTC');

// ── Close records — daily at 04:10 UTC ──────────────────────────────────────
// Every deal the CRM closed gets a record of why, as a dated path of the evidence that was on
// it while it was live (GET-405). No model calls; a deal that closed today gets its record
// tomorrow. Bounded per workspace per run.
cron.schedule('10 4 * * *', () => runCloseRecords().catch(err =>
  console.error('[CLOSE_RECORDS]', err?.message ?? err)), { timezone: 'UTC' });
console.log('[WORKER] Close records — daily at 04:10 UTC');

// ── Own-people recognition — every hour at :20 ───────────────────────────────
// Which people belong to the workspace ITSELF, from the domains its seats and connected sources
// authenticate on (GET-291). Marks them internal, which is the fact `isEntityInternal` reports and
// the whole codebase already reads — team insights, message privacy, who counts as a buyer.
//
// Hourly rather than once, because the answer goes stale by being used: the count moved by one in
// the minutes between resolving one customer's staff and writing them, when live ingest met somebody
// new. Every backfill that resolves people — meetings, Gmail, the CRM import — is another chance to
// file a colleague as a customer, and this closes that gap for all of them at once instead of each
// ingest path learning it separately.
//
// Almost always a no-op: it reads seats and connections, and writes only for a person it has not
// seen before.
async function runOwnDomainSweep() {
  try {
    const { sweepOwnDomains } = await import('./services/ownDomains.mjs');
    const { workspaces, marked } = await sweepOwnDomains(getSupabaseClient());
    if (marked) console.log(`[OWN_DOMAINS] swept ${workspaces} workspace(s) — ${marked} newly internal`);
  } catch (err) {
    console.warn('[OWN_DOMAINS] sweep failed:', err?.message || err);
  }
}

cron.schedule('20 * * * *', runOwnDomainSweep);
console.log('[WORKER] Own-people recognition — hourly at :20');

// ── Live reads (GET-1306) — every 5 minutes ─────────────────────────────────
// In own-plan reading: for each person with a runner online, count what waits with the readers' own
// selection, and start a live read on their plan when anything does.
cron.schedule('*/5 * * * *', () => import('./workers/liveReads.mjs')
  .then(({ runLiveReads }) => runLiveReads())
  .catch(err => console.warn('[LIVE_READS] failed:', err?.message || err)));
console.log('[WORKER] Live reads on own plans — every 5 minutes');

// ── A runner away for a day (GET-1303) — hourly at :50 ───────────────────────
// In own-plan reading only a person's runner reads their new mail; a day without it, they hear.
cron.schedule('50 * * * *', () => import('./workers/runnerAway.mjs')
  .then(({ runRunnerAway }) => runRunnerAway())
  .then(({ emailed }) => { if (emailed) console.log(`[RUNNER_AWAY] emailed ${emailed}`); })
  .catch(err => console.warn('[RUNNER_AWAY] failed:', err?.message || err)));
console.log('[WORKER] Runner away emails — hourly at :50');

// ── Outcome resolution — daily at 03:30 UTC ──────────────────────────────────
// Joins each open `icp_fit` prediction to its realized outcome — reply,
// pipeline advance, closed-won revenue, all read from observations — and
// writes a weighted outcome_value. Runs after pipeline decay so stage claims
// are fresh. See docs/compound-intelligence-mind.md (Phase 2).
async function runMindOutcomes() {
  try {
    await resolveOutcomes();
  } catch (err) {
    console.error('[WORKER] Outcome resolution error:', err.message);
  }
}

cron.schedule('30 3 * * *', runMindOutcomes, { timezone: 'UTC' });
console.log('[WORKER] Mind outcomes — daily at 03:30 UTC');

// ── Pipeline stage medians — daily at 03:45 UTC ──────────────────────────────
// How long a deal typically sits in each stage, per CRM pipeline, from the deals' own
// stage history (Kaplan-Meier, so a deal still sitting there counts as "at least this
// long"). Stored only where the sample is honest; the account page reads it as the
// denominator behind "94 days in Negotiation". Sits late in the nightly window so the
// night's CRM sync has already written the stage history it reads, and it depends on
// nothing else in this file. See workers/pipelineStageStats.mjs.
cron.schedule('45 3 * * *', () => runPipelineStageStats().catch(e => console.error('[PIPELINE_STATS]', e.message)), { timezone: 'UTC' });
console.log('[WORKER] Pipeline stage medians — daily at 03:45 UTC');

// ── Audit sweep — daily at 04:00 UTC ─────────────────────────────────────────
// Runs the data audit for every connected workspace, stores a health snapshot, and
// writes an audit_regression event to the workspace log when a check breaks since
// yesterday (a dead connector, a sharp health drop). Runs after decay + outcomes so
// it audits a settled graph. This is what makes `root audit` self-watching instead of
// something you have to remember to run. See workers/auditSweep.mjs.
async function runAudits() {
  try {
    await runAuditSweep();
  } catch (err) {
    console.error('[WORKER] Audit sweep error:', err.message);
  }
}

cron.schedule('0 4 * * *', runAudits, { timezone: 'UTC' });
console.log('[WORKER] Audit sweep — daily at 04:00 UTC');

// ── Data-quality invariants — daily at 04:30 UTC ─────────────────────────────
// Deterministic SQL assertions over the graph: every active person has an
// identifier, every identifier is canonical, every extracted claim names its
// subject, nothing in the unresolved queue is actually resolved. Each is a number
// that should be zero, and the log reports MOVEMENT rather than level — a large
// steady count is already understood, a small growing one is what nobody has
// noticed yet. Runs after the audit sweep so a fix landing there shows up in the
// same night's counts. The checks live in run_invariants() in the database.
cron.schedule('30 4 * * *', () => processInvariants().catch(err =>
  console.error('[INVARIANTS] failed', err.message)), { timezone: 'UTC' });
console.log('[WORKER] Data-quality invariants — daily at 04:30 UTC');

// ── Insights: retired (GET-1299) ─────────────────────────────────────────────
// The Insights board, its clustering, patterns and interpretations no longer run: Memory (Pulse)
// and its tags (Objection, Feature ask, Bug...) hold what customers say, and a Feature ask, Bug or
// Friction goes to Linear from its point. The workers stay in the tree, unscheduled.
console.log('[WORKER] Insights board, clustering, patterns, interpretations — retired (GET-1299)');

// ── Current state — daily at 02:30 UTC (GET-1027) ────────────────────────────
// Every account whose record changed in the last day is read once more as a whole, and claims a
// later one settled are retired. Before the health and deal-health refreshes, so they read it.
cron.schedule('30 2 * * *', () => runReconcileSweep().catch(err =>
  console.error('[RECONCILE] sweep failed', err.message)), { timezone: 'UTC' });
console.log('[WORKER] Current-state reconcile — daily at 02:30 UTC');

// ── Routing re-reads — every 15 minutes (GET-1157) ───────────────────────────
// Calls queued from the Logs drawer's Routing tab: a person's relationship was set, so what was
// filed from their calls follows it, or a read that failed is retried. Bounded per run.
cron.schedule('8,23,38,53 * * * *', () => runRoutingRereads().catch(err =>
  console.error('[ROUTING_REREAD] failed:', err?.message || err)));
// Unmatched calls whose name is now exactly one contact (GET-1166): linked through the re-ingest.
cron.schedule('11,26,41,56 * * * *', () => matchUnresolvedByName().catch(err =>
  console.error('[UNMATCHED_BY_NAME] failed:', err?.message || err)));

// ── Deal-health refresh — daily at 03:40 UTC ─────────────────────────────────
// Health is a function of TIME as much as of evidence: a reply from three days ago becomes a
// 40-day silence on its own. It used to be recomputed only when someone opened the account, so
// an unvisited deal kept a stale number and the account page had no history to draw. Nightly,
// writing only the accounts whose score actually moved — so the trend carries moves, not
// heartbeats. Runs before the scorecard loop (04:00) so learning sees fresh numbers.
async function runHealthRefreshJob() {
  try {
    await runHealthRefresh();
  } catch (err) {
    console.error('[WORKER] Health refresh error:', err.message);
  }
}

cron.schedule('40 3 * * *', runHealthRefreshJob, { timezone: 'UTC' });

// A rep's own records find them (GET-284). Joining claims what is already addressed to them;
// this catches the rest — a mailbox connected later, a seat added by hand, a re-sync that brought
// in deals for somebody who joined yesterday.
// The lists every page reads, rebuilt from the facts behind them (GET-296). Hourly.
//
// This was OFF unless LIST_ROWS_REFRESH=1 (GET-301), for a reason that no longer holds: the old
// rebuild deleted a workspace's rows and re-inserted them, and a timeout between the two left the
// workspace with no rows at all. Since GET-297 the sweep upserts in chunks that fit the statement
// budget, writes only rows that changed, and resumes from a persisted cursor — a failure leaves a
// row stale, never missing. Left off, it did the opposite of safe: after one customer's import the
// lists were a one-off snapshot that nothing refreshed, while their claims kept changing
// underneath. On by default; LIST_ROWS_REFRESH=0 turns it off.
if (process.env.LIST_ROWS_REFRESH !== '0') {
  // Every 3 hours (was hourly; GET-1478: on the smallest database the hourly sweep was a steady CPU
  // cost). 03:25 and 15:25 still land before the deal health refresh at 03:35 / 15:35.
  cron.schedule('25 */3 * * *', () => runListRowsRefresh().catch(e => console.error('[LIST_ROWS]', e.message)));
  console.log('[WORKER] List rows refresh — every 3 hours at :25, chunked, resumable');
}

// Root deal health on every open deal row, so a list of deals can show it without computing it.
// Twice a day, trailing each CRM auto-sync (02:00 / 14:00) by the hour-and-a-half the list sweep
// (:25) needs to land the synced deals on their rows, since the score is written onto those rows.
// There is no post-sync hook to hang this on: the sync writes claims, and the rows only follow at
// the next sweep. Bounded per run and per workspace (dealHealthRefresh.mjs).
// DEAL_HEALTH_REFRESH=0 turns it off.
if (process.env.DEAL_HEALTH_REFRESH !== '0') {
  cron.schedule('35 3,15 * * *', () => runDealHealthRefresh().catch(e => console.error('[DEAL_HEALTH]', e.message)), { timezone: 'UTC' });
  console.log('[WORKER] Deal health on open deals — 03:35 and 15:35 UTC, after each CRM sync');
}

// Per-key request log retention (GET-623): api_request_log keeps 90 days. Batched deletes.
cron.schedule('55 2 * * *', () => runApiRequestLogRetention().catch(e => console.error('[API_REQUEST_LOG]', e.message)), { timezone: 'UTC' });
// The Views log (GET-1220): 180 days, the same off-peak hour.
cron.schedule('58 2 * * *', () => runViewLogRetention().catch(e => console.error('[VIEW_LOG]', e.message)), { timezone: 'UTC' });
console.log('[WORKER] API request log retention (90 days): daily at 02:55 UTC');

// Memory's late binding (GET-1152): every open mention, re-resolved against what memory knows now
// (new records, richer profiles, new aliases), then grouped for review. Hosted model, capped per
// workspace; a mention whose candidates did not change is not asked again.
cron.schedule('5 2 * * *', () => runMemoryNightly(getSupabaseClient()).catch(e => console.error('[MEMORY_NIGHTLY]', e.message)), { timezone: 'UTC' });
console.log('[WORKER] Memory re-resolve and review groups — daily at 02:05 UTC');

cron.schedule('50 3 * * *', () => runAdoptOwnership().catch(e => console.error('[ADOPT_OWNERSHIP]', e.message)), { timezone: 'UTC' });
console.log('[WORKER] Deal-health refresh — daily at 03:40 UTC');

// ── Scorecard learning loop — daily at 04:00 UTC ─────────────────────────────
// Refines the Scorecard from the account record's resolved predictions: propose → test on a
// held-back split → keep only if both gates agree. Runs after outcome resolution (03:30).
cron.schedule('0 4 * * *', () => runScorecardLoop().catch(e => console.error('[WORKER] Scorecard loop error:', e.message)), { timezone: 'UTC' });
console.log('[WORKER] Scorecard learning loop — daily at 04:00 UTC');

// ICP backtest — daily 04:30 UTC, after the learning loop has settled today's rules: how well
// they separate won from lost on every closed deal, contact coverage controlled (GET-1074).
cron.schedule('30 4 * * *', () => runIcpBacktests().catch(e => console.error('[ICP_BACKTEST]', e.message)), { timezone: 'UTC' });
console.log('[WORKER] ICP backtest — daily at 04:30 UTC');

// Customer Success memory (Phase 5): each customer's active users and CS owner, once a day, read
// off the `cs` bag after the 02:00 CRM sync has reached the rows. Feeds the active-users trend and
// files a handoff when the CRM's CS owner changes. CS_SNAPSHOTS=0 turns it off.
if (process.env.CS_SNAPSHOTS !== '0') {
  cron.schedule('20 4 * * *', () => runCsSnapshots().catch(e => console.error('[CS_SNAPSHOTS]', e.message)), { timezone: 'UTC' });
  console.log('[WORKER] CS snapshots (active users, CS owner handoffs): daily at 04:20 UTC');
}

// ── Revenue-concept graph — daily at 04:30 UTC ───────────────────────────────
// Clusters every workspace's extracted claims into typed concept nodes (pain, tool,
// competitor, objection, play, segment, …) shared across ≥2 accounts. This is what
// keeps the graph's VIEW lenses populated as claims accumulate — it was previously a
// manual script, so concepts only existed if someone ran it by hand. Cross-account by
// nature, so it's a scheduled batch, not a per-claim trigger. See computeConcepts.mjs.
async function runComputeConcepts() {
  try {
    await computeClaimPatternsCron();
  } catch (err) {
    console.error('[WORKER] Claim-pattern graph error:', err.message);
  }
}

cron.schedule('30 4 * * *', runComputeConcepts, { timezone: 'UTC' });
console.log('[WORKER] Claim-pattern graph (free, embedding-based) — daily at 04:30 UTC');

// ── Revenue Intelligence Engine: retired (GET-1302) ─────────────────────────────
// It sat idle since Phase 0 (empty registries) and its objection matcher is replaced by Pulse's
// Objection tag. Behaviors, learning, recommendations and decision traces are no longer scheduled.
console.log('[WORKER] Revenue Intelligence Engine — retired (GET-1302)');

// ── Webhook retry queue — every minute ───────────────────────────────────────
// Picks up rows from webhook_inbox whose handlers failed (DB hiccup, Haiku
// timeout, etc.) and reprocesses them with exponential backoff.
cron.schedule('* * * * *', processWebhookInbox);
console.log('[WORKER] Webhook retry queue — every minute');

// ── Triggers delivery (outbound webhooks) — every 30 seconds ────────────────
// Drains outbound_events (filled by logActivity → enqueueOutboundEvent for
// the 6 interaction trigger types). Signs each payload with HMAC-SHA256 and
// POSTs to the subscriber's URL with retry + exponential backoff. The "agent
// gets paged" surface for the Account Record.
cron.schedule('*/30 * * * * *', deliverTriggers);
console.log('[WORKER] Trigger delivery — every 30 seconds');

// ── Webhook delivery log retention (GET-624) — daily 04:40 UTC ───────────────
// webhook_deliveries keeps one row per outbound attempt for the Webhooks page; 30 days is
// enough for the 7-day stats and a month of history. The outbox (outbound_events) is untouched.
cron.schedule('40 4 * * *', async () => {
  try {
    const removed = await pruneWebhookDeliveries(getSupabaseClient());
    if (removed) console.log(`[WEBHOOK_DELIVERIES] pruned ${removed} row(s) older than 30 days`);
  } catch (e) { console.error('[WEBHOOK_DELIVERIES] prune:', e?.message ?? e); }
}, { timezone: 'UTC' });

// ── Event log retention ─────────────────────────────────────────────────────
// None (GET-1032). event_log was pruned at 30 days like Stripe's; an account's events are its
// history, and a customer's are kept for good. What became of a signal is shown beside it instead.

// ── GitHub dispatch delivery (automation layer, GET-74) — every 30 seconds ───
// Drains github_dispatches (filled by logActivity → enqueueGithubDispatches for
// automation-enabled seats). POSTs repository_dispatch to each seat's repo using
// their stored fine-grained token, so their GitHub Action runs the plugin
// headlessly (the after-call / weekly runner). Retry + backoff + dead-letter.
cron.schedule('*/30 * * * * *', deliverGithubDispatches);
console.log('[WORKER] GitHub dispatch delivery — every 30 seconds');
// GET-672: "After every call" now runs through a GitHub webhook per seat. The queue above skips any
// seat that has one and only drains what was already queued; the reconcile below gives every
// enabled seat its webhook (the first run is the migration) and keeps it matching repo and token.

// ── After-call webhooks (GET-672) — every 5 minutes, and once at start ─────────
let reconcilingAfterCall = false;
async function reconcileAfterCall() {
  if (reconcilingAfterCall) return;
  reconcilingAfterCall = true;
  try {
    const r = await reconcileAfterCallWebhooks(getSupabaseClient());
    if (r.created || r.updated || r.removed) console.log(`[AFTER_CALL_WEBHOOKS] created ${r.created} · updated ${r.updated} · removed ${r.removed}`);
  } catch (e) { console.error('[AFTER_CALL_WEBHOOKS] reconcile:', e?.message ?? e); }
  finally { reconcilingAfterCall = false; }
}
cron.schedule('*/5 * * * *', reconcileAfterCall);
setTimeout(reconcileAfterCall, 15_000);
console.log('[WORKER] After-call webhook reconcile — every 5 minutes');

// ── Claim-derivation engine — every minute ───────────────────────────────────
// Drains claim_jobs (filled by a DB trigger on every observation insert) and
// re-derives each affected claim from its observations. The self-healing loop:
// a new observation pulls the belief back toward truth. See docs/v2-build-plan.md.
cron.schedule('* * * * *', processClaimJobs);
console.log('[WORKER] Claim-derivation engine — every minute');

// ── Heartbeat — every minute ─────────────────────────────────────────────────
// One unconditional row in worker_runs saying the process is alive. Every other worker logs
// only when it did something, so a quiet system reads exactly like a stopped one; this is the
// fact that tells them apart. GET /readyz/workers on the API turns it into a 503, and an
// external monitor turns that into someone finding out. See workers/heartbeat.mjs.
cron.schedule('* * * * *', writeHeartbeat);
console.log('[WORKER] Heartbeat — every minute');
writeHeartbeat();   // and once at boot, so a restart is visible immediately

// ── Contact history backfill jobs — every 20 seconds ─────────────────────────
// Drains contact_enrichment_jobs (enqueued by the API on CSV import). Runs the
// bulk, rate-lane'd history backfill off the API request path; resumable.
cron.schedule('*/20 * * * * *', processContactEnrichmentJobs);
cron.schedule('*/20 * * * * *', () => processSyncJobs());
cron.schedule('*/20 * * * * *', () => startOwnBackfills().catch((e) => console.warn('[OWN_BACKFILL] start:', e?.message || e)));
console.log('[WORKER] Contact enrichment jobs — every 20 seconds');

// ── Scorecard prediction-write — every 10 minutes, offset ────────────────────
// Stakes an `icp_fit` prediction on every person-entity that has claims but no open prediction:
// beliefs (claims) become a prediction the outcome job later grades. See workers/scoreEntities.mjs.
cron.schedule('4,14,24,34,44,54 * * * *', scoreEntities);
console.log('[WORKER] Scorecard prediction-write — every 10 minutes, offset');

// ── Intent score — every 6 hours ─────────────────────────────────────────────
// The second axis: stakes a decaying `intent_score`/`intent_band` claim on every
// entity with recent behavioural engagement (the "reach out NOW?" signal, separate
// from ICP fit). Anti-over-prioritized so no single channel fakes readiness. See
// intentScore.mjs.
cron.schedule('15 */6 * * *', () => scoreIntentCron().catch(e => console.error('[INTENT]', e.message)));
console.log('[WORKER] Intent score — every 6 hours');

// ── Win-model fit — weekly, Monday 05:00 UTC ─────────────────────────────────
// Refits each workspace's win-probability coefficients from its closed deals (unfreeze schedule +
// time-ordered holdout inside). Runs BEFORE the weekly forecast snapshot (06:00) so it is taken
// with the freshest fit.
cron.schedule('0 5 * * 1', () => runWinModelFit().catch(e => console.error('[WIN_MODEL]', e.message)), { timezone: 'UTC' });
console.log('[WORKER] Win-model fit — weekly (Mon 05:00 UTC)');
// Forecast snapshots — weekly, Monday 06:00 UTC, after the fit (GET-843). Writes what the forecast
// says (month + quarter) for every workspace with open pipeline: a week without a snapshot is a
// week whose forecast can never be graded.
cron.schedule('0 6 * * 1', () => runForecastSnapshots().catch(e => console.error('[FORECAST_SNAPSHOT]', e.message)), { timezone: 'UTC' });
console.log('[WORKER] Forecast snapshots — weekly (Mon 06:00 UTC)');

// ── CRM auto-sync — twice daily at 02:00 and 14:00 UTC, HubSpot deals hourly ──
// For every workspace with auto_sync=true on a CRM config, pulls what changed since the cursor and
// upserts into the v2 substrate. For HubSpot that is the CRM's verdicts only: deals (open, or closed
// in 24 months), their companies and customers, the people on those deals as identity links. No
// HubSpot conversations unless the workspace turns crm_sync_configs.sync_engagements on. Runs BEFORE
// pipeline decay (03:00) so the calibration chain (decay → outcomes → scorecard) sees fresh CRM state.
// Twice a day (GET-503). See workers/crmSync.mjs.
cron.schedule('0 2,14 * * *', runCrmAutoSync, { timezone: 'UTC' });
console.log('[WORKER] CRM auto-sync — twice daily at 02:00 and 14:00 UTC');
// Deals and in-scope companies move a forecast within the day, and a few thousand deals are cheap to
// poll: HubSpot every hour at :30, the same scope, its own cursor (deals_synced_at). A config still
// syncing from the run before is skipped, never run twice at once.
cron.schedule('30 * * * *', runCrmDealSync, { timezone: 'UTC' });
console.log('[WORKER] HubSpot deal sync — hourly at :30 UTC');

// ── Email threads read — daily at 02:45 UTC ──────────────────────────────────
// The mail syncs pull the day's email; this READS it — each new thread, and each thread with
// a reply since it was last read — into account facts and tasks. Before this, reading email only
// ever happened from a backfill script by hand. After the sync so it reads the night's mail, and
// before the health refresh (03:40) and the summaries so accounts reflect it by morning.
// See workers/emailThreadsDaily.mjs.
// Hourly since GET-557: filing no longer extracts, so this is when new email is read.
cron.schedule('45 * * * *', () => runEmailThreadsDaily().catch(err =>
  console.error('[EMAIL_DAILY] failed', err.message)), { timezone: 'UTC' });
// A run the worker was down for is not lost: every boot reads what is due ten minutes later. A
// deploy at 02:44 used to skip the night. Nothing due costs one read of the thread list, no model.
setTimeout(() => runEmailThreadsDaily().catch(err => console.error('[EMAIL_DAILY] boot run failed', err.message)), 10 * 60 * 1000);
console.log('[WORKER] Email threads read — hourly at :45 UTC, and 10 min after boot');

// ── Read ledger — every 15 minutes ───────────────────────────────────────────
// One noema.read per meeting or call, stamped when a claim first cites it, so a credit is
// consumed when the conversation is READ, not on the day it happened (GET-510). Billing sums
// these. Email writes its own. See workers/readLedger.mjs.
cron.schedule('8,23,38,53 * * * *', () => runReadLedger().catch(err => console.error('[READ_LEDGER] failed', err.message)));
console.log('[WORKER] Read ledger — every 15 minutes');

// ── CRM hygiene — daily tick at 08:00 UTC, runs configs due per their cadence ─
// Propose-only reconciliation: enriches + scores net-new CRM records and queues
// ICP write-backs as proposals for human approval. Per-workspace weekly/monthly
// cadence is enforced inside the sweep (hygiene_last_run_at). Runs after the
// 02:00 pull so it sees fresh CRM state. See workers/crmHygiene.mjs.
cron.schedule('0 8 * * *', runCrmHygieneSweep, { timezone: 'UTC' });
console.log('[WORKER] CRM hygiene — daily tick at 08:00 UTC (per-workspace cadence)');

// ── Pipeline-stage derivation — hourly at :15 ────────────────────────────────
// Walks active person entities and advances pipeline_stage based on observed
// activity (meeting/proposal → evaluating; replies → interested; connect →
// aware). Only promotes — never downgrades; the daily decay worker owns
// regression. Writes a state observation per advancement, so the claim engine
// re-derives the pipeline_stage claim downstream. See workers/stageDerivation.mjs.
// ── Rules — hourly at :25 (GET-846) ───────────────────────────────────────────
// A rep's checked rules against what the graph holds: a broken rule opens a flag and a task on
// the account, a met one resolves them. After the stage derivation (:15), so a stage that just
// moved is read fresh. See workers/ruleChecks.mjs.
async function runRuleChecksSafe() {
  try { await runRuleChecks(); }
  catch (err) { console.error('[WORKER] rule checks error:', err.message); }
}
cron.schedule('25 * * * *', runRuleChecksSafe);
console.log('[WORKER] Rules — hourly at :25');

async function runStageDerivationSafe() {
  try { await runStageDerivation(); }
  catch (err) { console.error('[WORKER] stage derivation error:', err.message); }
}
runStageDerivationSafe();
cron.schedule('15 * * * *', runStageDerivationSafe);
console.log('[WORKER] Pipeline-stage derivation — hourly at :15');

// ── API-plan notifications (GET-635) ─────────────────────────────────────────
// Webhook failures every 15 min (credits running low is Cloud's metering, in hosted/index.mjs). The api
// decides who is due one and de-duplicates; this only sends. Dormant unless
// WORKER_INTERNAL_SECRET is set. See workers/apiNotificationEmails.mjs.
const runApiNotify = (kinds) => () => runApiNotificationEmails(kinds)
  .catch((err) => console.error('[WORKER] api notifications error:', err?.message));
cron.schedule('8,23,38,53 * * * *', runApiNotify(['webhook_failures']));
console.log('[WORKER] API-plan notifications — webhooks every 15 min');

// The automation engine's daily pass (GET-426). Turns a deal changing stage into the
// artifact somebody asked for and sends it where they asked. A poll rather than a webhook
// for now — see automations/dailyPoll.mjs for why, and for the seam a webhook would use.
async function runAutomationPollSafe() {
  try { await runAutomationDailyPoll(); }
  catch (err) { console.error('[WORKER] automation poll error:', err.message); }
}
// THE LEDGER THE DEAL TRIGGERS READ HAS TO BE FRESH, and nothing was refreshing it.
// deal_outcomes is derived, and buildOutcomeLedger was reached only from the revenue report
// and the ICP evidence route — so the table sat as it was left on 2026-09-22 and a deal
// closing tomorrow would never appear in it. Rebuilt at 06:30, half an hour before the poll
// reads it. Same seam as the agent routines: the worker says "now", the API does the work,
// because the builder lives in apps/api and this image does not contain apps/api.
async function runLedgerRebuildSafe() {
  const secret = process.env.WORKER_SECRET;
  if (!secret) {
    console.warn('[WORKER] outcome ledger: WORKER_SECRET unset — rebuild disabled');
    return;
  }
  try {
    const resp = await fetch(`${apiInternalBase()}/internal/automations/rebuild-ledger`, {
      method: 'POST',
      headers: { 'x-worker-secret': secret, 'content-type': 'application/json' },
    });
    const body = await resp.json().catch(() => ({}));
    if (!resp.ok) throw new Error(`${resp.status} ${JSON.stringify(body).slice(0, 200)}`);
    console.log(`[WORKER] outcome ledger rebuilt for ${body.workspaces ?? 0} workspace(s)`);
  } catch (err) {
    // Never throws into the scheduler. A failed rebuild means the poll reads yesterday's
    // ledger, which is stale rather than wrong.
    console.error('[WORKER] outcome ledger rebuild error:', err.message);
  }
}
cron.schedule('30 6 * * *', runLedgerRebuildSafe, { timezone: 'UTC' });
console.log('[WORKER] Outcome ledger — daily at 06:30 UTC');

// 07:30 in New York, when the people it emails are starting their day. The ledger rebuild at
// 06:30 UTC lands well before it in every season.
cron.schedule('30 7 * * *', runAutomationPollSafe, { timezone: 'America/New_York' });
console.log('[WORKER] Automations — daily at 07:30 America/New_York');

// Deal events (GET-559) — won, lost and stage moves pushed to the workspaces subscribed to them.
// Hourly: a close is news the hour the ledger learns of it. Dedupe keys are permanent, so the
// same close read again next hour queues nothing.
cron.schedule('17 * * * *', () => emitDealEventsPoll().catch(err =>
  console.error('[WORKER] deal events error:', err.message)));
console.log('[WORKER] Deal events — hourly at :17');

// deal.stalled (GET-950): an open deal past its stage window with no touch, and no meeting booked.
// Every six hours for every workspace; one event per deal per stage stint, so a re-read sends nothing twice.
cron.schedule('47 */6 * * *', () => emitStalledDealsPoll().catch(err =>
  console.error('[WORKER] deal.stalled error:', err.message)));
console.log('[WORKER] deal.stalled, every 6 hours at :47');

// ICP events (GET-588) — icp.score_changed / icp.tier_changed for the workspaces subscribed to them,
// from any scorer (Root's own, or a workspace's own via /v2/scores). Hourly, off the deal pass.
cron.schedule('37 * * * *', () => emitIcpEventsPoll().catch(err =>
  console.error('[WORKER] ICP events error:', err.message)));
console.log('[WORKER] ICP events — hourly at :37');

// People added (GET-588) — one batched event per workspace for the hour that just ended.
// Account signals (GET-686) — objections, competitors, stakeholders, budget, next steps,
// expansion and churn risk, as the claim trigger records them: sent to webhooks and to the
// automations that listen for them, every few minutes.
cron.schedule('2,7,12,17,22,27,32,37,42,47,52,57 * * * *', () => processAccountSignals().catch(err =>
  console.error('[WORKER] account signals error:', err.message)));
console.log('[WORKER] Account signals — every 5 minutes');

// Next step missed and slipped (GET-954): a next step agreed is a task, but one a day past due with
// nothing on the account, or one the buyer pushed twice, is a signal. Hourly, as account_signals
// rows keyed once per step, so the pass above sends them on like any other kind.
cron.schedule('23 * * * *', () => detectNextStepSignalsPoll().catch(err =>
  console.error('[WORKER] next step signals error:', err.message)));
console.log('[WORKER] Next step missed and slipped — hourly at :23');

// When a HubSpot field changes (GET-781): the watched fields' recent history, every 5 minutes.
cron.schedule('4,9,14,19,24,29,34,39,44,49,54,59 * * * *', () => processHubspotFieldChanges().catch(err =>
  console.error('[WORKER] hubspot field changes error:', err.message)));
console.log('[WORKER] HubSpot field changes — every 5 minutes');

// When a PostHog event fires (GET-751): the product events the PostHog webhook filed, every 2 minutes.
cron.schedule('1,3,5,7,9,11,13,15,17,19,21,23,25,27,29,31,33,35,37,39,41,43,45,47,49,51,53,55,57,59 * * * *', () => processPostHogEvents().catch(err =>
  console.error('[WORKER] posthog events error:', err.message)));
console.log('[WORKER] PostHog events — every 2 minutes');

// A workflow's Wait step (GET-1214): runs whose wait is over carry on at the step after it.
cron.schedule('* * * * *', () => resumeWaitingRuns().catch(err =>
  console.error('[WORKER] waiting runs error:', err.message)));
console.log('[WORKER] Waiting workflow runs — every minute');

// Monitor workflows (GET-1261): each monitor runs on its own cadence (hourly, daily, weekly); this
// only looks for the ones whose slot has passed. Reddit needs REDDIT_CLIENT_ID / REDDIT_CLIENT_SECRET.
let monitorsRunning = false;
cron.schedule('*/5 * * * *', async () => {
  if (monitorsRunning) return;
  monitorsRunning = true;
  try { await tickMonitors(); } catch (err) { console.error('[WORKER] monitors error:', err.message); } finally { monitorsRunning = false; }
});
console.log('[WORKER] Monitor workflows — every 5 minutes');

cron.schedule('7 * * * *', () => emitPeopleAddedPoll().catch(err =>
  console.error('[WORKER] people.added error:', err.message)));
console.log('[WORKER] People added — hourly at :07');

console.log('[WORKER] Started');


// The detector automations draft their follow-ups (GET-685): Stale deal detection, Deal risk
// detection and Expansion signals, nightly at 06:10 UTC (after the health refreshes and the
// intelligence pass, before a US morning). Api-owned like the ticks above: the drafting is a
// model call behind the api's credits gate. The api answers at once and runs the pass itself.
async function runDetectorDraftsTickSafe(body = {}) {
  const secret = process.env.WORKER_SECRET;
  if (!secret) return;
  try {
    const resp = await fetch(`${apiInternalBase()}/internal/detector-drafts/tick`, {
      method: 'POST',
      headers: { 'x-worker-secret': secret, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (!resp.ok) throw new Error(`detector drafts tick failed: ${resp.status}`);
  } catch (err) {
    console.error('[WORKER] detector drafts tick:', err.message);
  }
}
cron.schedule('10 6 * * *', () => runDetectorDraftsTickSafe(), { timezone: 'UTC' });
console.log('[WORKER] Detector automation drafts — daily 06:10 UTC');
// Deal signals (GET-694) draft within the hour, not overnight: an objection or a champion leaving
// is answered while the call is fresh, the way a follow-up after a meeting is. Same gates and caps.
cron.schedule('25 * * * *', () => runDetectorDraftsTickSafe({ only: ['deal_signal'] }));
console.log('[WORKER] Deal signal drafts — hourly at :25');

// Personal-vault poll fallback — every 10 minutes. Ingests connected GitHub sources
// that can't rely on a push webhook (a PAT without the Webhooks permission) or that
// have gone quiet. Sources WITH a live webhook that synced recently are skipped api-side.
// Same api-owned + WORKER_SECRET pattern as the ticks above.
async function runVaultSyncTickSafe() {
  const secret = process.env.WORKER_SECRET;
  if (!secret) return;
  try {
    const resp = await fetch(`${apiInternalBase()}/internal/personal-sync/tick`, {
      method: 'POST',
      headers: { 'x-worker-secret': secret, 'content-type': 'application/json' },
    });
    if (!resp.ok) throw new Error(`vault sync tick failed: ${resp.status}`);
    const r = await resp.json();
    if (r.synced || r.conflicts) {
      console.log(`[WORKER] vault sync — ${r.synced} synced, ${r.conflicts} conflicts (${r.considered} considered)`);
    }
  } catch (err) {
    console.error('[WORKER] vault sync tick:', err.message);
  }
}
cron.schedule('*/10 * * * *', runVaultSyncTickSafe);
console.log('[WORKER] Vault sync (personal) — every 10 minutes');

// ── Agent routines and the revenue-motion engine — every 5 minutes ──────────
// The scheduler for work the agent does unasked (the Monday pipeline review, the brief that lands
// an hour before a call), and the engine that advances every live play one pass. The agent lives in
// the api, so the worker only says "now"; every occurrence is claimed through a unique index on the
// runs table, so an overlapping tick still runs it exactly once. Same api-owned + WORKER_SECRET
// pattern as the ticks above.
async function runApiTickSafe(path, label, summarize) {
  const secret = process.env.WORKER_SECRET;
  if (!secret) return;
  try {
    const resp = await fetch(`${apiInternalBase()}${path}`, {
      method: 'POST',
      headers: { 'x-worker-secret': secret, 'content-type': 'application/json' },
    });
    if (!resp.ok) throw new Error(`tick failed: ${resp.status}`);
    const line = summarize(await resp.json());
    if (line) console.log(`[WORKER] ${label} — ${line}`);
  } catch (err) {
    console.error(`[WORKER] ${label} tick:`, err.message);
  }
}
cron.schedule('*/5 * * * *', () => runApiTickSafe('/internal/routines/tick', 'routines',
  (r) => (r.clock || r.meetings || r.errors ? `${r.clock} scheduled, ${r.meetings} meeting briefs, ${r.errors} errors` : '')));
console.log('[WORKER] Agent routines — every 5 minutes');
cron.schedule('*/5 * * * *', () => runApiTickSafe('/internal/motion/tick', 'motion',
  (r) => (r.done || r.failed || r.advanced ? `${r.done} done, ${r.failed} failed, ${r.advanced} advanced (${r.live} live)` : '')));
console.log('[WORKER] Revenue-motion engine — every 5 minutes');

// ── Slack — every 5 minutes ──────────────────────────────────────────────────
// A teammate's own DMs with customers (GET-985), two minutes before each extraction run so a new
// DM is in the inbox when it reads; then extraction over explicitly enabled public channels. Both
// read only Slack connections a workspace made, so an install without Slack does nothing.
cron.schedule('3,8,13,18,23,28,33,38,43,48,53,58 * * * *', () => runSlackPersonalDms().catch(e => console.error('[SLACK_DMS]', e.message)));
console.log('[WORKER] Slack personal DMs — every 5 min, customer DMs of members who connected their own Slack');
cron.schedule('*/5 * * * *', () => runSlackIngestion().catch(e => console.error('[SLACK_INGEST]', e.message)));
console.log('[WORKER] Slack extraction — every 5 min, explicitly enabled public channels only');

// ── Follow-up engine — every 10 minutes ──────────────────────────────────────
// Turns each customer meeting that ended with real notes into ONE follow-up card (tasks, CRM
// updates, a drafted email, "which deal?"), merging into the account's open card when there is
// one. Off unless a workspace switched it on (follow_up_settings.enabled). A run that outlasts the
// tick is skipped, not doubled.
let followUpsRunning = false;
async function runFollowUps() {
  if (followUpsRunning) return;
  followUpsRunning = true;
  try { await runFollowUpBuilder(); }
  catch (err) { console.error('[WORKER] follow-up engine error:', err.message); }
  finally { followUpsRunning = false; }
}
cron.schedule('4,14,24,34,44,54 * * * *', runFollowUps);
console.log('[WORKER] Follow-up engine — every 10 min (workspaces that switched it on)');

// ── Member emails (Settings → Notifications) ─────────────────────────────────
// The daily digest each morning, and the account signals the signal pass sent on in the hour
// before. Dormant unless WORKER_INTERNAL_SECRET is set. See workers/memberNotificationEmails.mjs.
const runMemberNotify = (kinds) => () => runMemberNotificationEmails(kinds)
  .catch((err) => console.error('[WORKER] member notifications error:', err?.message));
cron.schedule('0 7 * * *', runMemberNotify(['daily_digest']), { timezone: 'UTC' });
cron.schedule('7 * * * *', runMemberNotify(['account_signals']));
console.log('[WORKER] Member emails — digest daily 07:00 UTC, account signals hourly at :07');

// The company repo behind Knowledge (GET-1037): read connections with no webhook, or quiet for an
// hour. Hourly at :06 (GET-1044): Sync now and the webhook cover anything sooner. Same api-owned +
// WORKER_SECRET pattern as the ticks above.
async function runContextRepoTick() {
  const secret = process.env.WORKER_SECRET;
  if (!secret) return;
  const resp = await fetch(`${apiInternalBase()}/internal/context-repo/tick`, {
    method: 'POST', headers: { 'x-worker-secret': secret, 'content-type': 'application/json' },
  });
  if (!resp.ok) throw new Error(`context repo tick failed: ${resp.status}`);
  const r = await resp.json();
  if (r.synced) console.log(`[CONTEXT_REPO] ${r.synced} repo(s) read`);
}
cron.schedule('6 * * * *', () => runContextRepoTick().catch(e => console.error('[CONTEXT_REPO]', e.message)));

// The Brain's pending pushes (GET-1661): every 5 minutes, every brain file changed since its last sync
// goes to the connected repo. Covers this worker's own brain writes (only the API commits as it writes)
// and pushes that failed.
async function runBrainPushTick() {
  const secret = process.env.WORKER_SECRET;
  if (!secret) return;
  const resp = await fetch(`${apiInternalBase()}/internal/context-repo/push-tick`, {
    method: 'POST', headers: { 'x-worker-secret': secret, 'content-type': 'application/json' },
  });
  if (!resp.ok) throw new Error(`brain push tick failed: ${resp.status}`);
  const r = await resp.json();
  if (r.pushed) console.log(`[BRAIN_REPO] ${r.pushed} brain file(s) pushed`);
}
cron.schedule('*/5 * * * *', () => runBrainPushTick().catch(e => console.error('[BRAIN_REPO]', e.message)));

// Intelligence (GET-1039, GET-1044): win/loss and the objection playbook fold in what is new, hourly at :52.
async function runLivingFilesTick() {
  const secret = process.env.WORKER_SECRET;
  if (!secret) return;
  const resp = await fetch(`${apiInternalBase()}/internal/context-repo/living-tick`, {
    method: 'POST', headers: { 'x-worker-secret': secret, 'content-type': 'application/json' },
  });
  if (!resp.ok) throw new Error(`living files tick failed: ${resp.status}`);
  const r = await resp.json();
  if (r.updated) console.log(`[LIVING_FILES] ${r.updated} file(s) updated`);
}
cron.schedule('52 * * * *', () => runLivingFilesTick().catch(e => console.error('[LIVING_FILES]', e.message)));
