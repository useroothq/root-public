// Drains the contact_enrichment_jobs queue.
//
// The API enqueues a job ({ workspace_id, contact_ids }) on CSV import and returns
// immediately; this claims a pending job and runs the history backfill HERE, in the
// worker, off the API request path — a 50-account × 5-integration import is minutes
// of provider I/O that must not sit on the API event loop.
//
// Resumable: a job whose lock goes stale (the worker died mid-run) is reclaimed, and
// external_id dedup in logActivity makes the re-run free. One job per tick; the
// `running` guard skips overlapping ticks while a long job is in flight.
//
// TWO LANES (GET-1087). A twelve-month sync can run for hours, and a queue of one would hold every
// other workspace's paid read behind it. So syncs have their own lane: one sync at a time, beside
// one of everything else. A sync waits only on another sync. Each lane claims only its own rows, so
// a long run in one can never be reclaimed as stale by the other.

import { getSupabaseClient, sendEmail, withBackfillLock, lockHolder, LockHeldError, withSyncOnly, enterUsageTag } from '@useroothq/core';
import { backfillCreditState, BACKFILL_CREDIT_FLOOR, CreditsExhausted } from '../utils/credits.mjs';
import { holdPaidBackfill, releasePaidBackfill } from '../lib/creditGate.mjs';
import { providerFailures, probeProvider, ProviderUnavailable, PROVIDER_FAIL_THRESHOLD, PROBE_EVERY_MS, providerPauseLine } from '../lib/providerHealth.mjs';
import { createMessage, modelEndpoint } from '../lib/llm.mjs';
import { apiInternalBase } from '../lib/apiInternal.mjs';
import { runPostImportDerivedPasses } from './postImportDerivedPasses.mjs';
import { workspaceTrialLapsed, TrialEnded } from '../lib/trialGate.mjs';

const LOCK_STALE_MS = 20 * 60_000; // a 'running' job locked longer than this is reclaimable
const MAX_ATTEMPTS = 3;
let running = false;
let syncRunning = false;

// Resolve the team that owns a workspace (for the credit wallet lookup).
/** Merge into a job's state without clobbering what the enricher wrote there. */
export async function patchJobState(supabase, jobId, patch) {
  const { data } = await supabase.from('contact_enrichment_jobs').select('state').eq('job_id', jobId).maybeSingle();
  await supabase.from('contact_enrichment_jobs')
    .update({ state: { ...(data?.state ?? {}), ...patch }, updated_at: new Date().toISOString() })
    .eq('job_id', jobId);
}

/**
 * READ WHAT THE BACKFILL FILED (GET-557).
 *
 * The enricher files a mailbox's history into the timeline; that part is free. Reading a thread
 * into account facts and tasks is the model's work, and for email it only ran from the twice-daily
 * reader, over the last three days. So a 90-day backfill filed three months of email and read
 * three days of it: the backfill credits were never spent, and the history never became facts.
 *
 * Now the job reads the window it filed, newest first, while there is usage left (GET-1446: a
 * backfill on our models is paid from usage, shown as the backfill category). Under the same lock as the daily reader, so the two never read one thread
 * twice; if the daily run holds it, the job says so and the next daily run catches up.
 */
export async function readBackfilledEmail(supabase, job, { meetings = null } = {}) {
  const approval = job.state?.approved_history;
  if (approval) {
    const { importPolicy } = await import('../services/importPolicy.mjs');
    if (!approval.providers.includes('gmail_oauth') || (await importPolicy(supabase,job.workspace_id)).mail === false) return;
  }
  const days = approval ? (Date.now()-Date.parse(approval.start))/86400000 : job.window_days ?? 90;
  // What is LEFT of the backfill's allowance after filing (GET-699), not the whole of it: the
  // filing phase already read meetings and calls inside the same window.
  const budget = await backfillCreditState(supabase, job);
  if (budget.gated && budget.remaining <= BACKFILL_CREDIT_FLOOR) {
    await patchJobState(supabase, job.job_id, { reading: { finished: true, paused: 'backfill_allowance' } });
    console.log(`[CONTACT_ENRICH_JOB] email read job=${job.job_id} skipped — backfill allowance spent (${budget.used}/${budget.allowance})`);
    return;
  }
  // Usage is dollars now (GET-1446), not a count of threads: an open gate reads the window, a closed
  // one has already returned above.
  const maxThreads = 5000;
  const { readWorkspace } = await import('./emailThreadsDaily.mjs');
  const { backfillReadConcurrency } = await import('./readFiledMeetings.mjs');
  try {
    const stats = await withBackfillLock(supabase, job.workspace_id, 'emailThreads',
      { holder: lockHolder('backfillEmailRead'), leaseMinutes: 240 },
      () => readWorkspace(supabase, job.workspace_id, {
        days, maxThreads, concurrency: backfillReadConcurrency(), fetchMissingBodies: true,
        ...(approval ? {ownerUserId:job.state.owner_user_id,ownBefore:Date.parse(approval.end)} : {}),
        // A backfill on our models is paid from usage like any read (GET-1446).
        countsAgainstMonth: true,
        onProgress: (p) => patchJobState(supabase, job.job_id, { reading: { ...p, at: new Date().toISOString() } }),
      }));
    await noteReadFinished(supabase, job, stats, days, meetings);
  } catch (err) {
    if (err instanceof LockHeldError) {
      await patchJobState(supabase, job.job_id, { reading: { deferred: true } });
      console.log(`[CONTACT_ENRICH_JOB] email read job=${job.job_id} deferred — ${err.message}`);
    } else {
      console.error(`[CONTACT_ENRICH_JOB] email read job=${job.job_id} failed:`, err?.message || err);
    }
  }
}

/**
 * How many meetings or threads an own-plan read takes at once (GET-1353): the runner answers 6 calls
 * at a time, so 3 left half of it idle. OWN_READ_CONCURRENCY overrides (1 to 8). Pure.
 */
export function ownReadConcurrency(value = process.env.OWN_READ_CONCURRENCY) {
  const n = Math.floor(Number(value));
  return Number.isFinite(n) && n >= 1 ? Math.min(n, 8) : 6;
}

/**
 * THE MEETINGS OF A FILED-ONLY JOB (GET-1087): reading, under the job's own stops, with the job's
 * bar. Its email comes after, through the read above. See readFiledMeetings.mjs.
 */
export async function readJobMeetings(supabase, job, { guard = async () => {}, read = null, progress = null } = {}) {
  const readMeetings = read ?? (await import('./readFiledMeetings.mjs')).readFiledMeetings;
  return readMeetings(supabase, job.workspace_id, {
    days: job.window_days ?? 90, ownerUserId: job.state?.owner_user_id ?? null, guard,
    // On the person's own plan their runner answers 6 at a time (GET-1353); hosted reads keep their pace.
    ...(job.state?.own_model ? { concurrency: ownReadConcurrency() } : {}),
    // progress: the own-plan run's overall count (GET-1208), written with the same patch.
    onProgress: (p) => patchJobState(supabase, job.job_id, { reading: { ...p, kind: 'meetings', at: new Date().toISOString() }, ...(progress?.(p) ?? {}) }),
  });
}

/**
 * A SYNC (GET-1087): contacts, accounts and activities over twelve months, no model. It starts by
 * itself when email or a notetaker connects, so nothing about it may wait on a person, a plan or
 * credits, and it spends none of them. It stops at filing: no reading, no reports, and above all no
 * watermark, because the watermark says history is covered and a later backfill would then skip
 * exactly the conversations this filed without reading.
 */
const SYNC_TRIAL_ENDED = 'paused_trial_ended';
const CRMS = new Set(['hubspot', 'pipedrive']);

/**
 * The one tool a sync is for, from why it started, or null for the workspace. `connect:<tool>`: only
 * that tool is new. A CRM is the exception: it brings accounts every other source has history for. Pure.
 */
export function syncProviderOf(reason) {
  const provider = /^connect:(.+)$/.exec(reason ?? '')?.[1] ?? null;
  return provider && !CRMS.has(provider) ? provider : null;
}

/** A sync the trial's end stopped goes back in the queue once the workspace is paying. */
async function resumeTrialStoppedSyncs(supabase) {
  const { data: stopped } = await supabase.from('contact_enrichment_jobs')
    .select('job_id, workspace_id').eq('status', SYNC_TRIAL_ENDED).limit(25);
  for (const job of stopped ?? []) {
    if (await workspaceTrialLapsed(supabase, job.workspace_id, { fresh: true })) continue;
    await supabase.from('contact_enrichment_jobs')
      .update({ status: 'pending', paused_at: null, locked_at: null, updated_at: new Date().toISOString() })
      .eq('job_id', job.job_id).eq('status', SYNC_TRIAL_ENDED);
  }
}

export async function runSyncJob(supabase, job, input, { attempts = 1, enrich = null, lapsed = workspaceTrialLapsed } = {}) {
  const startedAt = new Date().toISOString();
  const store = { onlyProvider: syncProviderOf(job.state?.reason) };
  // A trial that ended stops the sync and keeps its place; paying resumes it (dedup makes that free).
  const stopForTrial = () => supabase.from('contact_enrichment_jobs')
    .update({ status: SYNC_TRIAL_ENDED, paused_at: new Date().toISOString(), updated_at: new Date().toISOString() })
    .eq('job_id', job.job_id);
  if (await lapsed(supabase, job.workspace_id, { fresh: true })) {
    await stopForTrial();
    console.log(`[SYNC_JOB] stopped job=${job.job_id} — trial ended`);
    return;
  }
  try {
    const enrichContactHistory = enrich ?? (await import('../services/contactHistoryEnricher.mjs')).enrichContactHistory;
    const result = await withSyncOnly(store, () => enrichContactHistory(supabase, job.workspace_id, input, job.job_id, {
      ownerUserId: job.state?.owner_user_id ?? null,
      allowEmpty: true,
      // Between sources, the same place a backfill checks its credits.
      creditGuard: async () => { if (await lapsed(supabase, job.workspace_id)) throw new TrialEnded(); },
    }));
    await patchJobState(supabase, job.job_id, {
      sync_started_at: startedAt, sync_finished_at: new Date().toISOString(),
      sync_failed_sources: result?.failedSources ?? [],
      // Should stay empty: a call site the entry points missed, stopped at the door.
      sync_refused_model_calls: store.refused,
    });
    await supabase.from('contact_enrichment_jobs')
      .update({ status: 'done', done: true, updated_at: new Date().toISOString() })
      .eq('job_id', job.job_id);
    if (store.refused.length) console.warn(`[SYNC_JOB] job=${job.job_id} refused model calls: ${[...new Set(store.refused)].join(', ')}`);
    console.log(`[SYNC_JOB] done job=${job.job_id} activities=${result?.activitiesLogged ?? 0} failed=${(result?.failedSources ?? []).join(',') || 'none'}`);
  } catch (e) {
    if (e instanceof TrialEnded) { await stopForTrial(); return; }
    const giveUp = attempts >= MAX_ATTEMPTS;
    console.error(`[SYNC_JOB] job=${job.job_id} failed (attempt ${attempts}${giveUp ? ', giving up' : ''}):`, e?.message || e);
    await supabase.from('contact_enrichment_jobs')
      .update({ status: giveUp ? 'failed' : 'pending', error: String(e?.message || e).slice(0, 500), updated_at: new Date().toISOString() })
      .eq('job_id', job.job_id);
  }
}

async function noteReadFinished(supabase, job, stats, days, meetings = null) {
  const seen = stats.read + stats.failed + stats.skipped;
  await patchJobState(supabase, job.job_id, { reading: {
    total: seen, done: seen, finished: true, paused: stats.paused ?? null,
    // What this job read, meetings included: the CLI's last line.
    read: stats.read + (meetings?.read ?? 0), failed: stats.failed + (meetings?.failed ?? 0),
  } });
  console.log(`[CONTACT_ENRICH_JOB] email read job=${job.job_id} ${days}d ${JSON.stringify(stats)}`);
}

/**
 * The same read for an own-plan backfill (GET-1085): this person's threads from before the job
 * started, on their plan. No lock, no allowance. The hourly reader leaves exactly these threads
 * alone (heldForOwnBackfill), so the two cannot read one twice, and a read that lasts days must not
 * stop a workspace's new mail. An error stops the job: unlike the hosted read, nothing catches up.
 */
export async function readOwnBackfilledEmail(supabase, job, { meetings = null, progress = null } = {}) {
  const days = job.window_days ?? 90;
  const { readWorkspace } = await import('./emailThreadsDaily.mjs');
  const stats = await readWorkspace(supabase, job.workspace_id, {
    days, maxThreads: 5000, countsAgainstMonth: false, fetchMissingBodies: true, concurrency: ownReadConcurrency(),
    ownerUserId: job.state.own_model.owner_user_id, ownBefore: Date.parse(job.state.own_model.started_at),
    // progress: the run's overall count (GET-1208), written with the same patch.
    onProgress: (p) => patchJobState(supabase, job.job_id, { reading: { ...p, at: new Date().toISOString() }, ...(progress?.(p) ?? {}) }),
  });
  await noteReadFinished(supabase, job, stats, days, meetings);
}

// Pause the job (not fail) and tell the operator their backfill stalled on credits.
// The in-app status (paused_no_credits + paused_reason) is the primary signal; the email
// is best-effort and no-ops without RESEND_API_KEY.
async function pauseForCredits(supabase, job, phase) {
  await supabase.from('contact_enrichment_jobs').update({
    status: 'paused_no_credits',
    paused_reason: 'no_credits',
    paused_at: new Date().toISOString(),
    ...(phase ? { processed_phase: phase } : {}),
    updated_at: new Date().toISOString(),
  }).eq('job_id', job.job_id);
  console.log(`[CONTACT_ENRICH_JOB] paused job=${job.job_id} — out of credits${phase ? ` (after ${phase})` : ''}`);
  try {
    const { data: m } = await supabase
      .from('workspace_members').select('users:user_id(email)')
      .eq('workspace_id', job.workspace_id).order('created_at', { ascending: true }).limit(1).maybeSingle();
    const to = m?.users?.email;
    if (to) {
      await sendEmail({
        to, tag: 'BACKFILL_PAUSED',
        subject: 'Your Root history backfill paused',
        text: 'Your history backfill has read as much as your plan covers and paused. Everything it read is saved, and it resumes from where it stopped if more allowance becomes available.',
      });
    }
  } catch (e) { console.warn('[CONTACT_ENRICH_JOB] pause email failed:', e?.message || e); }
}

// The provider's name for the operator: what the reading model runs on.
function providerName() {
  try { const ep = modelEndpoint(); return ep.openRouter ? 'OpenRouter' : ep.host; } catch { return 'your AI provider'; }
}

// Pause (not fail) a backfill whose AI provider keeps failing: out of credit, a bad key, a rate
// limit or an outage (GET-852). Everything read so far is saved; the resume sweep probes the
// provider every few minutes and continues the job once it answers. Reads are deduped (email by
// noema.read, meetings by the claims that cite them), so continuing does not re-read.
async function pauseForProvider(supabase, job, err) {
  const failure = err.failure ?? { message: err.message, reason: 'outage' };
  const now = new Date().toISOString();
  await supabase.from('contact_enrichment_jobs').update({
    status: 'paused_provider',
    paused_reason: failure.reason,
    paused_at: now,
    ...(err.phase ? { processed_phase: err.phase } : {}),
    updated_at: now,
  }).eq('job_id', job.job_id);
  await patchJobState(supabase, job.job_id, {
    provider_error: { reason: failure.reason, message: failure.message, provider: providerName(), phase: err.phase, at: now },
    last_probe_at: now,
  });
  console.log(`[CONTACT_ENRICH_JOB] paused job=${job.job_id} — AI provider ${failure.reason}: ${failure.message}`);
  try {
    const { data: m } = await supabase
      .from('workspace_members').select('users:user_id(email)')
      .eq('workspace_id', job.workspace_id).order('created_at', { ascending: true }).limit(1).maybeSingle();
    const to = m?.users?.email;
    if (to) {
      await sendEmail({
        to, tag: 'BACKFILL_PAUSED_PROVIDER',
        subject: 'Your history backfill paused',
        text: `${providerPauseLine(failure.reason, providerName())} Your history backfill paused so nothing is skipped. Everything it read is saved. Fix it (for example, top up your credit) and the backfill continues by itself within a few minutes, from where it stopped.\n\nThe provider said: ${failure.message}`,
      });
    }
  } catch (e) { console.warn('[CONTACT_ENRICH_JOB] pause email failed:', e?.message || e); }
}

// Continue backfills paused on the provider once it answers again (GET-852). At most one probe a
// tick, and per job only every PROBE_EVERY_MS unless the operator pressed Resume (resume_requested).
async function resumeProviderPausedBackfills(supabase) {
  const { data: paused, error } = await supabase
    .from('contact_enrichment_jobs')
    .select('job_id, paused_at, state')
    .eq('status', 'paused_provider')
    .limit(25);
  if (error || !paused?.length) return;
  const now = Date.now();
  const due = paused.filter((j) => j.state?.resume_requested
    || now - Date.parse(j.state?.last_probe_at ?? j.paused_at ?? 0) >= PROBE_EVERY_MS);
  if (!due.length) return;
  const probe = await probeProvider(createMessage);
  const at = new Date().toISOString();
  for (const job of due) {
    if (probe.ok) {
      await supabase.from('contact_enrichment_jobs')
        .update({ status: 'pending', paused_reason: null, paused_at: null, locked_at: null, attempts: 0, updated_at: at })
        .eq('job_id', job.job_id).eq('status', 'paused_provider');
      await patchJobState(supabase, job.job_id, { provider_error: null, resume_requested: false, last_probe_at: at, provider_resumed_at: at });
      console.log(`[CONTACT_ENRICH_JOB] resumed job=${job.job_id} — AI provider answers again`);
    } else {
      await patchJobState(supabase, job.job_id, {
        resume_requested: false, last_probe_at: at,
        provider_error: { ...(job.state?.provider_error ?? {}), reason: probe.reason, message: probe.message, at },
      });
    }
  }
}

// Resume backfills that paused on credits, once the wallet has recovered (a top-up:
// purchase, auto-top-up, onboarding grant, monthly grant). Runs at the head of every tick,
// so a top-up resumes the backfill within one worker cycle — no separate cron. Idempotent.
async function resumePausedBackfills(supabase) {
  const { data: paused, error } = await supabase
    .from('contact_enrichment_jobs')
    .select('job_id, workspace_id, window_days, state')
    .eq('status', 'paused_no_credits')
    .limit(25);
  if (error) throw error;
  for (const job of paused ?? []) {
    const w = await backfillCreditState(supabase, job);
    if (!w.gated || w.remaining > BACKFILL_CREDIT_FLOOR) {
      await supabase.from('contact_enrichment_jobs')
        .update({ status: 'pending', paused_reason: null, paused_at: null, locked_at: null, updated_at: new Date().toISOString() })
        .eq('job_id', job.job_id).eq('status', 'paused_no_credits');
      console.log(`[CONTACT_ENRICH_JOB] resumed job=${job.job_id} — credits topped up`);
    }
  }
}

/** The sync lane: one sync a tick, next to whatever the other lane is running. */
export async function processSyncJobs({ db = null, run = runSyncJob } = {}) {
  if (syncRunning) return;
  syncRunning = true;
  try {
    const supabase = db ?? getSupabaseClient();
    const staleLock = new Date(Date.now() - LOCK_STALE_MS).toISOString();
    const { data: jobs, error } = await supabase.from('contact_enrichment_jobs')
      .select('job_id, workspace_id, contacts, status, attempts, window_days, state')
      .or(`status.eq.pending,and(status.eq.running,locked_at.lt.${staleLock})`)
      .eq('state->>sync_only', 'true')
      .order('created_at', { ascending: true })
      .limit(1);
    if (['42P01', 'PGRST205', '42703', 'PGRST204'].includes(error?.code)) return;
    if (error) throw error;
    const job = jobs?.[0];
    if (!job) return;
    const attempts = (job.attempts ?? 0) + 1;
    const { data: claimed } = await supabase.from('contact_enrichment_jobs')
      .update({ status: 'running', locked_at: new Date().toISOString(), attempts })
      .eq('job_id', job.job_id).eq('status', job.status).select('job_id').maybeSingle();
    if (!claimed) return;
    // A sync spends no credits, so none of the backfill's gates are its business.
    await run(supabase, job, Array.isArray(job.contacts) ? job.contacts : [], { attempts });
  } catch (e) {
    console.error('[SYNC_JOB] tick failed:', e?.message || e);
  } finally {
    syncRunning = false;
  }
}

export async function processContactEnrichmentJobs() {
  if (running) return;
  running = true;
  const supabase = getSupabaseClient();
  let heldWorkspace = null;
  try {
    await resumePausedBackfills(supabase).catch((e) => console.warn('[CONTACT_ENRICH_JOB] resume sweep:', e?.message || e));
    await resumeProviderPausedBackfills(supabase).catch((e) => console.warn('[CONTACT_ENRICH_JOB] provider resume sweep:', e?.message || e));
    await resumeTrialStoppedSyncs(supabase).catch((e) => console.warn('[CONTACT_ENRICH_JOB] trial resume sweep:', e?.message || e));

    const staleLock = new Date(Date.now() - LOCK_STALE_MS).toISOString();
    const { data: jobs, error } = await supabase
      .from('contact_enrichment_jobs')
      .select('job_id, workspace_id, contact_ids, contacts, status, attempts, locked_at, phase, window_days, state')
      .or(`status.eq.pending,and(status.eq.running,locked_at.lt.${staleLock})`)
      .is('state->>sync_only', null)
      .order('created_at', { ascending: true })
      .limit(1);
    // Migration not (fully) applied yet: table missing (42P01/PGRST205) or the
    // `contacts` column missing (42703/PGRST204). No-op quietly until it's run.
    if (['42P01', 'PGRST205', '42703', 'PGRST204'].includes(error?.code)) return;
    if (error) throw error;
    const job = jobs?.[0];
    if (!job) return;

    // Claim it — optimistic on the status we just read, so a concurrent tick can't
    // double-run the same job.
    const attempts = (job.attempts ?? 0) + 1;
    const { data: claimed } = await supabase
      .from('contact_enrichment_jobs')
      .update({ status: 'running', locked_at: new Date().toISOString(), attempts })
      .eq('job_id', job.job_id)
      .eq('status', job.status)
      .select('job_id')
      .maybeSingle();
    if (!claimed) return;
    if (job.state?.paid_backfill) { heldWorkspace = job.workspace_id; holdPaidBackfill(heldWorkspace); }
    // Every model call this job makes is backfill usage (GET-1446): the door stamps the tag on it.
    enterUsageTag(`backfill:${job.job_id}`);

    // ── Usage gate (GET-1446) ── A backfill on our models is paid from usage. Pre-flight: no usage
    // left → pause before spending anything. The creditGuard re-checks between the enricher's
    // source phases so a job stops cleanly mid-run. A paid backfill and no limit are not gated.
    const preflight = await backfillCreditState(supabase, job);
    if (preflight.gated && preflight.remaining <= BACKFILL_CREDIT_FLOOR) {
      await pauseForCredits(supabase, job, null);
      return;
    }
    // The provider guard (GET-852): reads that could not reach the model since this job started
    // (or last resumed). Past the threshold the job pauses with the provider's words instead of
    // skipping the rest of the history in silence.
    const providerSince = job.state?.provider_resumed_at ?? job.state?.started_at ?? new Date().toISOString();
    const providerGuard = async (phase) => {
      const f = await providerFailures(supabase, job.workspace_id, providerSince);
      if (f.count >= PROVIDER_FAIL_THRESHOLD) throw new ProviderUnavailable(phase, f.last);
    };
    const creditGuard = async (phase) => {
      const w = await backfillCreditState(supabase, job);
      if (w.gated && w.remaining <= BACKFILL_CREDIT_FLOOR) throw new CreditsExhausted(phase);
      await providerGuard(phase);
    };

    // Prefer the rich payload the import handed over ({id,email,name,...}); it's the
    // only source that covers freshly imported COLD LEADS (not yet in the contacts
    // view). Fall back to bare ids for older jobs.
    const payload = Array.isArray(job.contacts) ? job.contacts : [];
    const contactIds = Array.isArray(job.contact_ids) ? job.contact_ids : (job.contact_ids?.ids || []);
    const input = payload.length ? payload : contactIds;

    try {
      // A read bought after a sync is reading and nothing else (GET-1087): everything is filed, so
      // no source is scanned and nobody new appears. Without a sync behind it (`filed_only` unset,
      // set by the api) the job files first, as every confirmed backfill does.
      const filedOnly = !!job.state?.filed_only;
      let meetings = null;
      if (filedOnly) {
        await patchJobState(supabase, job.job_id, { filed_at: new Date().toISOString() });
        // Phase 1 (GET-1159): who each person is, once per person, before anything is extracted.
        // The hosted queue runs one job at a time, so it never waits on a person: it proceeds with
        // the proposals (Routing shows them as Proposed; a fix re-reads that person's calls).
        const { relationshipPhase } = await import('./relationshipPhase.mjs');
        await relationshipPhase(supabase, { ...job, state: { ...job.state, confirm: job.state?.confirm === 'yes' ? 'yes' : 'proceed' } },
          { patch: (p) => patchJobState(supabase, job.job_id, p), block: false })
          .catch(err => console.warn(`[CONTACT_ENRICH_JOB] ${job.job_id} who's-who phase failed, reading per call:`, err?.message || err));
        meetings = await readJobMeetings(supabase, job, { guard: creditGuard });
      }
      // Dynamic import isolates the heavy enricher (googleapis / imapflow / unipile)
      // from worker BOOT: a problem loading it fails THIS job, not the whole process.
      const { enrichContactHistory } = filedOnly ? {} : await import('../services/contactHistoryEnricher.mjs');
      const result = filedOnly ? null : await enrichContactHistory(supabase, job.workspace_id, input, job.job_id, {
        approved: job.state?.approved_history,
        windowDays: job.window_days ?? null,
        // Bought by the day (GET-1087): the window paid for, past the plan's and the watermark.
        paidWindow: !!job.state?.paid_backfill,
        // The plan went up (GET-1796): read the plan's longer window, past the watermark.
        deepen: !!job.state?.deepen,
        // A member's own backfill (GET-571): their connections only, no workspace watermark.
        ownerUserId: job.state?.owner_user_id ?? null,
        creditGuard,
        // A job with no contacts was enqueued deliberately: the graph is empty and a notetaker
        // is connected, so the replay discovers the accounts rather than enriching them. The
        // enqueue side is the only thing that creates such a job, so honouring it here cannot
        // resurrect the old "scan nothing, slowly" path.
        allowEmpty: input.length === 0,
      });
      // Filed; now read it (GET-557). Before the job says done, so the bar and the backfill
      // credits cover the reading, not just the filing.
      if (!filedOnly) await patchJobState(supabase, job.job_id, {
        filed_at: new Date().toISOString(), sync_failed_sources: result?.failedSources ?? [],
      });
      await providerGuard('filing');
      await readBackfilledEmail(supabase, job, { meetings });
      // Email that could not be read is left unmarked (the hourly reader retries it), but a job
      // that ran into a dead provider pauses here rather than saying done.
      await providerGuard('reading');
      await supabase.from('contact_enrichment_jobs')
        .update({ status: 'done', done: true, updated_at: new Date().toISOString() })
        .eq('job_id', job.job_id);
      // Advance the backfill watermark: history is covered up to now, so the next run only
      // fetches what's newer than this instead of re-scanning the whole window. Only on a
      // FULL completion — a paused/failed run leaves the watermark where it was.
      //
      // And only when every source READ (GET-552). A run whose Gmail threw still finishes, and it
      // used to stamp the watermark anyway: the next run started from today, so the history that
      // failed could never be read by running the backfill again.
      const failed = result?.failedSources ?? [];
      if (job.state?.owner_user_id) {
        // A member's backfill never moves the workspace watermark (GET-571).
      } else if (failed.length) {
        console.warn(`[CONTACT_ENRICH_JOB] job=${job.job_id} ${failed.join(', ')} failed — watermark not advanced, a re-run reads the whole window`);
      } else {
        await supabase.from('workspaces')
          .update({ history_backfilled_at: new Date().toISOString() })
          .eq('id', job.workspace_id)
          .then(() => {}, () => {});
      }
      console.log(`[CONTACT_ENRICH_JOB] done job=${job.job_id} contacts=${input.length}`);

      // Run post-import derived passes (closeRecords + lossJudge + reader themes) BEFORE
      // triggering the onboarding reports, so win/loss reasons, close paths, and complaint
      // themes are populated right away instead of waiting for overnight crons or manual backfills.
      // Idempotent and best-effort; never fails the enrichment job.
      try {
        await runPostImportDerivedPasses(supabase, job.workspace_id, {
          jobId: job.job_id,
          patchState: patchJobState,
        });
      } catch (e) {
        console.error('[CONTACT_ENRICH_JOB] post-import derived passes failed:', e?.message || e);
      }

      // The onboarding payoff. The graph is whole for the first time, so the AGENT writes the
      // two reports — the revenue retrospective and the win/loss read — as documents in their
      // own threads, using the same skills the plugin runs. They used to arrive as an email
      // from a separate code path with its own idea of what a revenue report is; a document in
      // the product can be opened, cited, replied to, and is still there next week.
      //
      // Fire-and-forget: the API returns immediately and runs the agent behind it. Best-effort,
      // and it must never fail the enrichment job.
      try {
        const secret = process.env.WORKER_SECRET;
        if (!secret) {
          console.warn('[CONTACT_ENRICH_JOB] onboarding reports skipped — WORKER_SECRET unset');
        } else {
          const resp = await fetch(`${apiInternalBase()}/api/onboarding/reports`, {
            method: 'POST',
            headers: { 'x-worker-secret': secret, 'content-type': 'application/json' },
            // No user on an enrichment job — the API resolves the workspace's founder as owner.
            body: JSON.stringify({ workspaceId: job.workspace_id }),
          });
          if (!resp.ok) throw new Error(`reports failed: ${resp.status}`);
          console.log(`[CONTACT_ENRICH_JOB] onboarding reports started ws=${job.workspace_id}`);
        }
      } catch (e) {
        console.error('[CONTACT_ENRICH_JOB] onboarding reports failed:', e?.message || e);
      }

      // Rebuild the revenue-concept graph for THIS workspace now that a batch of claims
      // just landed — so the graph's VIEW lenses (Pains, Objections, Stack, …) light up
      // as soon as the enrichment run finishes, not only on the nightly cron. Concept
      // building is cross-account (a concept is shared across ≥2 accounts), so it runs
      // once over the workspace here rather than per-claim. Best-effort; never fails the job.
      try {
        const { computeClaimPatterns } = await import('../computeClaimPatterns.mjs');
        await computeClaimPatterns(supabase, job.workspace_id);
      } catch (e) {
        console.error('[CONTACT_ENRICH_JOB] claim-pattern rebuild failed:', e?.message || e);
      }
    } catch (e) {
      // Out of credits mid-run is a PAUSE, not a failure — save the place and wait for a
      // top-up (the resume sweep re-queues it). Dedup makes the re-run continue, not restart.
      if (e instanceof CreditsExhausted) {
        await pauseForCredits(supabase, job, e.phase);
        return;
      }
      if (e instanceof ProviderUnavailable) {
        await pauseForProvider(supabase, job, e);
        return;
      }
      const giveUp = attempts >= MAX_ATTEMPTS;
      console.error(`[CONTACT_ENRICH_JOB] job=${job.job_id} failed (attempt ${attempts}${giveUp ? ', giving up' : ''}):`, e?.message || e);
      await supabase.from('contact_enrichment_jobs')
        .update({
          status: giveUp ? 'failed' : 'pending',
          error: String(e?.message || e).slice(0, 500),
          updated_at: new Date().toISOString(),
        })
        .eq('job_id', job.job_id);
    }
  } catch (e) {
    console.error('[CONTACT_ENRICH_JOB]', e?.message || e);
  } finally {
    if (heldWorkspace) releasePaidBackfill(heldWorkspace);
    running = false;
  }
}
