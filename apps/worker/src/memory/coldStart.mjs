// Memory's cold start (GET-1152): re-resolve the mentions a backfill read before their records were
// on file, then group what is still open for one question per group.
//
// Three callers:
//   - the end of an own-plan backfill (ownBackfillRun.mjs, one marked line), inside withOwnModel, so
//     the judge runs on the person's own plan; it leaves "N mentions to review" on the job for the CLI;
//   - nightly, every workspace with open mentions, on the hosted model (index.mjs);
//   - the API after a confirmation or an answered group, code only (routes/api/memory.mjs).
//
// What is left to review (GET-1152): Probably rows and open groups. A mention nothing on file could be
// is "not on file": quiet, never counted, checked again by every later pass.
//
// The pass reads only what memory stored (quote, why, spoken name), never a source again. One judge
// call per source with mentions worth asking about, capped per run; a mention judged against the same
// candidates before is not asked again, so a quiet night costs nothing. Never throws into its caller.

import { resolvePending, groupOpenMentions, countMemoryReview, MAX_JUDGE_CALLS } from '@useroothq/core';
import { meetingJudge } from './meetingMentions.mjs';

/** Judge calls the end of a backfill may make: on the person's own plan, so more than a night's. */
export const BACKFILL_JUDGE_CALLS = 80;
/** Judge calls a night may make per workspace, on our model. */
export const NIGHTLY_JUDGE_CALLS = MAX_JUDGE_CALLS;

const appUrl = () => (process.env.APP_URL || 'https://app.useroothq.com').replace(/\/+$/, '');
/** Where a person reviews their open groups. */
export const reviewUrl = () => `${appUrl()}/review`;

/**
 * One workspace (or one owner in it): resolve again, then regroup each owner's open mentions.
 * @returns {Promise<{ open: number, judgeCalls: number, judgeFailed: number, changed: number, linked: number, probably: number, capped: number, groups: number }>}
 */
export async function runMemoryColdStart(supabase, workspaceId, { ownerUserId = undefined, judge = undefined, maxJudgeCalls = NIGHTLY_JUDGE_CALLS, sinceSource = null } = {}) {
  const res = await resolvePending(supabase, {
    workspaceId, ownerUserId, sinceSource, maxJudgeCalls,
    judge: judge === undefined ? meetingJudge(supabase, workspaceId) : judge,
  });
  // Groups are per owner: the owner's own mentions only.
  const owners = ownerUserId ? [ownerUserId] : await openOwners(supabase, workspaceId);
  let groups = 0;
  for (const owner of owners) groups += (await groupOpenMentions(supabase, workspaceId, { ownerUserId: owner })).open;
  return { ...res, groups };
}

/** Owners with open mentions in a workspace. A row with no owner has nobody to review it. */
async function openOwners(supabase, workspaceId) {
  const { data } = await supabase.from('memory_mentions').select('owner_user_id')
    .eq('workspace_id', workspaceId).in('tier', ['probably', 'unresolved']).not('owner_user_id', 'is', null).limit(5000);
  return [...new Set((data ?? []).map(r => r.owner_user_id).filter(Boolean))];
}

/**
 * The end of an own-plan backfill: this person's open mentions, judged on their plan (the caller is
 * inside withOwnModel), then "N mentions to review" on the job, which `root backfill` prints.
 * Never fails the backfill.
 */
export async function afterOwnBackfill(supabase, job, { jobId = job?.job_id, ownerUserId = job?.state?.own_model?.owner_user_id, judge = undefined, patchState = null } = {}) {
  if (!job?.workspace_id || !ownerUserId) return null;
  try {
    const res = await runMemoryColdStart(supabase, job.workspace_id, { ownerUserId, judge, maxJudgeCalls: BACKFILL_JUDGE_CALLS });
    const c = await countMemoryReview(supabase, job.workspace_id, ownerUserId);
    // `mentions` stays for older CLIs: it is now the decisions to make, not every open mention.
    const review = { mentions: c.toReview, to_review: c.toReview, probably: c.probably, groups: c.groups, not_on_file: c.notOnFile, linked: res.linked, url: reviewUrl() };
    const patch = patchState ?? (await import('../workers/contactEnrichmentJobs.mjs')).patchJobState;
    if (jobId) await patch(supabase, jobId, { memory_review: review });
    console.log(`[MEMORY_COLD_START] backfill ${jobId}: ${res.changed} re-resolved (${res.judgeCalls} judge calls, ${res.judgeFailed} failed), ${res.groups} groups, ${c.toReview} to review, ${c.notOnFile} not on file`);
    return review;
  } catch (err) {
    console.warn(`[MEMORY_COLD_START] backfill ${jobId} failed:`, err?.message ?? err);
    return null;
  }
}

/** Workspaces with open mentions. */
async function openWorkspaces(supabase) {
  const { data } = await supabase.from('memory_mentions').select('workspace_id')
    .in('tier', ['probably', 'unresolved']).not('standing', 'in', '(joke,hypothetical,agenda)').limit(10000);
  return [...new Set((data ?? []).map(r => r.workspace_id).filter(Boolean))];
}

/** Nightly: every workspace with open mentions, on our model, capped per workspace. */
export async function runMemoryNightly(supabase, { judgeFor = (ws) => meetingJudge(supabase, ws), maxJudgeCalls = NIGHTLY_JUDGE_CALLS, workspaces = null } = {}) {
  const list = workspaces ?? await openWorkspaces(supabase);
  const totals = { workspaces: 0, judgeCalls: 0, judgeFailed: 0, changed: 0, groups: 0, failed: 0 };
  for (const ws of list) {
    try {
      const r = await runMemoryColdStart(supabase, ws, { judge: judgeFor(ws), maxJudgeCalls });
      totals.workspaces++; totals.judgeCalls += r.judgeCalls; totals.judgeFailed += r.judgeFailed ?? 0; totals.changed += r.changed; totals.groups += r.groups;
    } catch (err) {
      totals.failed++;
      console.warn(`[MEMORY_NIGHTLY] ${ws} failed:`, err?.message ?? err);
    }
  }
  console.log(`[MEMORY_NIGHTLY] ${totals.workspaces} workspaces, ${totals.changed} re-resolved, ${totals.judgeCalls} judge calls (${totals.judgeFailed} failed), ${totals.groups} open groups, ${totals.failed} failed`);
  return totals;
}
