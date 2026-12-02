// One own-plan backfill, in its own process (GET-1085). This run lasts as long as a person's plan
// takes, and its model calls wait on that person, so it stays out of the hosted jobs' queue.
//
// Usage: node apps/worker/src/ownBackfillRun.mjs <job id>

import './bootEnv.mjs';
import { getSupabaseClient, backfillReport } from '@useroothq/core';
import { withOwnModel } from './lib/llm.mjs';
import { ownModelAsk } from './lib/ownModelBridge.mjs';
import { readOwnBackfilledEmail, readJobMeetings, patchJobState } from './workers/contactEnrichmentJobs.mjs';
import { loadCloud } from './lib/cloud.mjs';
import { flushSummaries } from './signals/summaryRefresh.mjs';   // people and companies (GET-1273)
import { topicsPhase } from './signals/topicRefresh.mjs';
import { selfPagesForOwner } from './workers/selfPages.mjs';   // who we are (GET-1316)   // topics (GET-1276)
import { drainMemoryWrites, pendingMemoryWrites } from './memory/pending.mjs';   // memory (GET-1152)
import { relationshipPhase } from './workers/relationshipPhase.mjs';
import { readProgressTracker } from './lib/readProgress.mjs';   // the top bar's percent and time left (GET-1208)

const HEARTBEAT_MS = 60_000;
const QUIET_CHECKS = 3;
export const LIVE_WAIT_MS = 10 * 60_000;

export async function runOwnBackfill(supabase, jobId, deps = {}) {
  const readMeetings = deps.readMeetings ?? readJobMeetings;
  const readEmail = deps.readEmail ?? readOwnBackfilledEmail;
  // Slack is Cloud's (GET-1087): an open-source build has none to read.
  const readSlack = deps.readSlack ?? (await loadCloud())?.slackBackfill?.readHeld ?? null;
  const flush = deps.flushSummaries ?? flushSummaries;
  const sleep = deps.sleep ?? ((ms) => new Promise(r => setTimeout(r, ms)));
  const { data: job } = await supabase.from('contact_enrichment_jobs')
    .select('job_id, workspace_id, contacts, contact_ids, window_days, state').eq('job_id', jobId).maybeSingle();
  const owner = job?.state?.own_model?.owner_user_id;
  if (!owner) throw new Error(`job ${jobId} is not an own-plan backfill`);

  const heartbeat = setInterval(() => {
    supabase.from('contact_enrichment_jobs').update({ locked_at: new Date().toISOString() }).eq('job_id', jobId).then(() => {}, () => {});
  }, HEARTBEAT_MS);
  heartbeat.unref?.();
  const update = (patch) => supabase.from('contact_enrichment_jobs').update({ ...patch, updated_at: new Date().toISOString() }).eq('job_id', jobId);
  // Nobody came back: pause for the next `root backfill`, and end the process with the read open.
  const away = deps.onAway ?? (async () => {
    await update({ status: 'paused_own_model', paused_reason: 'away', paused_at: new Date().toISOString() });
    process.exit(0);
  });
  try {
    const input = Array.isArray(job.contacts) && job.contacts.length ? job.contacts : (job.contact_ids ?? []);
    // A run that died left calls nobody is waiting on. Answering them would spend the plan on nothing.
    await supabase.from('own_model_calls').delete().eq('job_id', jobId);
    // A live read (GET-1289) waits ten minutes, not hours: its runner starts it again when it is back,
    // and a closed laptop must not hold one of the few run slots for the night.
    const ask = deps.ask ?? ownModelAsk(supabase, job, { onAway: away, ...(job.state?.live ? { waitLimitMs: LIVE_WAIT_MS } : {}) });
    // How far the read is, across its phases and runs (GET-1208). Written now, so the clock of the
    // run before (and the time nobody was here) is never read as this run's rate.
    const progress = readProgressTracker(job.state?.read_progress, job.state?.read_plan);
    const track = (kind) => (p) => progress.patch(kind, p);
    const finished = (kind) => patchJobState(supabase, jobId, progress.finish(kind)).catch(() => {});
    await patchJobState(supabase, jobId, { read_progress: progress.current }).catch(() => {});
    let open = 0;
    const counted = async (call) => { open++; try { return await ask(call); } finally { open--; } };
    await withOwnModel(counted, async () => {
      // After a sync this is extraction only (GET-1087): nothing is pulled, scanned or created. The
      // api sets filed_only. Without a sync behind the job there is nothing to read yet, so it files.
      let meetings = null;
      if (job.state?.filed_only) {
        // Phase 1 (GET-1159): who each person is, once per person, before anything is extracted;
        // with --confirm, held here until the owner has looked. On this person's plan.
        // A phase 1 that fails reads as before: each call is placed by its own read.
        await (deps.relationshipPhase ?? relationshipPhase)(supabase, job, {
          patch: (p) => patchJobState(supabase, jobId, p), block: true,
        }).catch(err => console.warn(`[OWN_BACKFILL] ${jobId} who's-who phase failed, reading per call:`, err?.message || err));
        meetings = await readMeetings(supabase, job, { progress: track('meetings') });
      } else {
        const enrich = deps.enrich ?? (await import('./services/contactHistoryEnricher.mjs')).enrichContactHistory;
        await enrich(supabase, job.workspace_id, input, jobId, { windowDays: job.window_days ?? null, ownerUserId: owner, ownPlan: true, allowEmpty: input.length === 0 });
      }
      await finished('meetings');
      // The person's held Slack DMs (GET-1087), before email: the email read's last line counts it in.
      if (readSlack) {
        const slack = await readSlack(supabase, { workspaceId: job.workspace_id, ownerUserId: owner,
          onProgress: (p) => patchJobState(supabase, jobId, { reading: { ...p, kind: 'slack', at: new Date().toISOString() }, ...track('slack')(p) }) });
        if (slack?.total) meetings = { read: (meetings?.read ?? 0) + slack.read, failed: (meetings?.failed ?? 0) + slack.failed };
      }
      await finished('slack');
      await readEmail(supabase, job, { meetings, progress: track('email') });
      await finished('email');
      // Work a read set going in the background runs here, inside the run, so it lands on this
      // person's plan. Ending the process now would drop it, or leave it for us to pay for.
      await flush(supabase);
      // memory (GET-1152): a mention write runs after its judge answered, when nothing is open any
      // more, and ending the process would cut it off. So the run waits for every one of them too.
      for (let quiet = 0; quiet < QUIET_CHECKS;) {
        if (pendingMemoryWrites()) { await drainMemoryWrites(); quiet = 0; continue; }
        await sleep(1000);
        quiet = open || pendingMemoryWrites() ? 0 : quiet + 1;
      }
      // A runner's live read (GET-1289) is the day's new conversations: the cold start is a backfill's, once.
      // A workflow's read of one account's history (GET-1381) is a few people's months, not a person's history: no cold start, no report.
      const narrow = !!job.state?.live || job.state?.reason === 'workflow_history';
      if (!narrow) await (deps.memoryColdStart ?? (await import('./memory/coldStart.mjs')).afterOwnBackfill)(supabase, job, { jobId });   // memory cold start (GET-1152): re-resolve + review groups, on this person's plan
      // Topics (GET-1276): what we talk about with each person, from the facts this read filed and
      // any the window holds that no topic covers yet, with each topic's page. On this person's plan.
      // A topics phase that fails never fails the read: the sweep and the next backfill pick it up.
      await (deps.topicsPhase ?? topicsPhase)(supabase, job.workspace_id, {
        windowDays: job.window_days ?? 180,
        onProgress: (t) => { patchJobState(supabase, jobId, { topics: { ...t, at: new Date().toISOString() } }).catch(() => {}); },
      }).then(t => console.log(`[OWN_BACKFILL] ${jobId} topics`, JSON.stringify(t)))
        .catch(err => console.warn(`[OWN_BACKFILL] ${jobId} topics failed:`, err?.message || err));
      // Who we are (GET-1316): the Company page and this person's About you page, on their plan, when
      // calls came in since they last changed. Every read of a call starts from them. Never fails the read.
      await (deps.selfPages ?? selfPagesForOwner)(supabase, job.workspace_id, owner)
        .then(n => { if (n) console.log(`[OWN_BACKFILL] ${jobId} self pages written: ${n}`); })
        .catch(err => console.warn(`[OWN_BACKFILL] ${jobId} self pages failed:`, err?.message || err));
      // The backfill report (GET-1340): what this read found, saved as their private report under
      // Artifacts, Reports. A history read's, never a live read's. On their plan. Never fails the read.
      if (!narrow) {
        await (deps.writeReport ?? backfillReport.writeBackfillReport)(supabase, job)
          .then(id => { if (id) console.log(`[OWN_BACKFILL] ${jobId} report ${id}`); })
          .catch(err => console.warn(`[OWN_BACKFILL] ${jobId} report failed:`, err?.message || err));
      }
    }, { ownerUserId: owner });   // whose read: stamped on what it files, for the top bar's counts (GET-1211)
    await update({ status: 'done', done: true });
    return 'done';
  } finally {
    clearInterval(heartbeat);
  }
}

if (process.argv[1]?.endsWith('ownBackfillRun.mjs')) {
  runOwnBackfill(getSupabaseClient(), process.argv[2]).then(
    (r) => { console.log(`[OWN_BACKFILL] ${process.argv[2]} ${r}`); process.exit(0); },
    async (err) => {
      console.error(`[OWN_BACKFILL] ${process.argv[2]} failed:`, err?.message || err);
      await getSupabaseClient().from('contact_enrichment_jobs').update({ status: 'failed', error: String(err?.message || err).slice(0, 500) }).eq('job_id', process.argv[2]);
      process.exit(1);
    });
}
