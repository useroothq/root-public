import { Router } from 'express';
import { getSupabaseClient } from '@useroothq/core';
import { billingEnabled } from '../../lib/billingHooks.mjs';
import { resolveTeamAndPlan } from '../../lib/access.mjs';
import { isSelfHosted } from '../../lib/plans.mjs';
import { ensureReport, writingPrompt, saveWriting } from '../../lib/intelligenceReport.mjs';
import { appUrl } from '../../lib/linearSend.mjs';
import { historyDaysOf } from '../../lib/runner.mjs';
import { OWN_MODELS, DEFAULT_DAYS, ownBackfillEstimate, ownBackfillRefusal, startOwnBackfill, ownJob, leaseOwnCalls, answerOwnCall, readNow } from '../../lib/ownBackfill.mjs';

export const ownBackfillRouter = Router();

// /v2/backfill/own — what `root backfill` talks to (GET-1085).
//
//   POST /v2/backfill/own/estimate   { days }   what it would read
//   POST /v2/backfill/own            { days, confirm? }   start it, or pick up where it stopped.
//                                    confirm (GET-1159): 'proceed' | 'yes' | 'wait' for the relationship proposals
//   POST /v2/backfill/own/:job/read-now          stop waiting for confirmations and read
//   GET  /v2/backfill/own/:job/calls            the job's state, and model calls to answer
//   POST /v2/backfill/own/calls/:id  { answer, model, usage } or { error }
//   POST /v2/backfill/own/:job/report           the Intelligence report (GET-1199), built once the job is
//                                    done; `writing` is what to ask the person's model for its Summary
//                                    and Recommended actions, null when there is nothing to ask
//   POST /v2/backfill/own/:job/report/writing  { answer, model }   the model's answer to `writing`
//
// Per person: a member key, which reads only that member's connections. A workspace key has no
// person, so it can't run one. Trial and paid plans only, asked on every call, so a plan that lapses
// mid-run stops the CLI; the job keeps its place. A read costs no credits, so ops don't apply.

/** A person, on a plan that may read on their own model. `root runner` uses it too (GET-1293). */
export async function ownPlanAccess(req, res, next) {
  if (!req.memberUserId || req.noContent) return res.status(403).json({ error: 'personal_key_required', message: 'Sign in with `root login`: a backfill runs for one person.' });
  try {
    if (isSelfHosted() || !billingEnabled()) return next();
    const { subscription } = await resolveTeamAndPlan(req);
    const reason = ownBackfillRefusal(subscription);
    if (reason) return res.status(402).json({ error: 'plan_required', reason, message: 'Your workspace needs an active trial or plan to run a backfill. Nothing is lost: run this again once it has one.' });
    next();
  } catch (err) { next(err); }
}
ownBackfillRouter.use(ownPlanAccess);

// No days given: the plan's window (GET-1796), 90 on Starter and the trial, 180 on Team. Asked for
// outright (`root backfill --days`), it is the person's own plan reading, which costs us nothing.
const daysOf = async (v, workspaceId) => {
  if (v === undefined || v === null || v === '') return historyDaysOf(getSupabaseClient(), workspaceId).catch(() => DEFAULT_DAYS);
  const n = Number(v);
  return Number.isInteger(n) && n >= 1 && n <= 730 ? n : null;
};

ownBackfillRouter.post('/estimate', async (req, res, next) => {
  try {
    const days = await daysOf(req.body?.days, req.workspaceId);
    if (!days) return res.status(400).json({ error: 'invalid_days' });
    res.json(await ownBackfillEstimate(getSupabaseClient(), req.workspaceId, req.memberUserId, { days }));
  } catch (err) { next(err); }
});

ownBackfillRouter.post('/', async (req, res, next) => {
  try {
    const days = await daysOf(req.body?.days, req.workspaceId);
    if (!days) return res.status(400).json({ error: 'invalid_days' });
    const started = await startOwnBackfill(getSupabaseClient(), req.workspaceId, req.memberUserId, { days, confirm: req.body?.confirm });
    if (started.sync_running) return res.status(409).json({ error: 'sync_running', message: 'Your sync is still running. Run this again when it finishes.' });
    res.status(started.resumed ? 200 : 201).json({ ...started, models: OWN_MODELS });
  } catch (err) { next(err); }
});

ownBackfillRouter.get('/:job/calls', async (req, res, next) => {
  try {
    const supabase = getSupabaseClient();
    const job = await ownJob(supabase, req.workspaceId, req.memberUserId, req.params.job);
    if (!job) return res.status(404).json({ error: 'not_found' });
    const calls = job.status === 'own_model_running' ? await leaseOwnCalls(supabase, job.job_id, { limit: Number(req.query.limit) || undefined }) : [];
    // memory_review: what is left to review once the run's memory pass is done (GET-1152).
    // relationships (GET-1159): phase 1's proposals, the people worth confirming, and whether the read waits.
    const rel = job.state?.relationships ?? null;
    res.json({ status: job.status, error: job.error ?? null, reading: job.state?.reading ?? null, memory_review: job.state?.memory_review ?? null,
      relationships: rel ? { people: rel.people ?? 0, judged: rel.judged ?? 0, to_confirm: rel.to_confirm ?? 0, top: rel.top ?? [], url: rel.url ?? null, mode: rel.mode ?? 'proceed', waiting: !!rel.waiting && !rel.confirmed_at } : null,
      models: OWN_MODELS, calls });
  } catch (err) { next(err); }
});

ownBackfillRouter.post('/:job/read-now', async (req, res, next) => {
  try {
    if (!await readNow(getSupabaseClient(), req.workspaceId, req.memberUserId, req.params.job)) return res.status(404).json({ error: 'not_found' });
    res.json({ ok: true });
  } catch (err) { next(err); }
});

ownBackfillRouter.post('/calls/:id', async (req, res, next) => {
  try {
    const taken = await answerOwnCall(getSupabaseClient(), req.workspaceId, req.memberUserId, req.params.id, req.body ?? {});
    res.json({ taken });   // A late second answer is not an error: the first one stands.
  } catch (err) { next(err); }
});

ownBackfillRouter.post('/:job/report', async (req, res, next) => {
  try {
    const report = await ensureReport(getSupabaseClient(), req.workspaceId, req.memberUserId, { jobId: req.params.job });
    if (!report) return res.status(404).json({ error: 'not_found' });
    // Asked once: a report its model already wrote keeps that writing. An empty one has nothing to write from.
    const writing = report.id && report.written_by !== 'model' && report.data?.totals?.accounts > 0 ? writingPrompt(report.data) : null;
    res.json({ report_id: report.id, url: `${appUrl()}/report${report.id ? `/${report.id}` : ''}`, written_by: report.written_by, writing, models: OWN_MODELS });
  } catch (err) { next(err); }
});

ownBackfillRouter.post('/:job/report/writing', async (req, res, next) => {
  try {
    const ok = await saveWriting(getSupabaseClient(), req.workspaceId, req.memberUserId, req.params.job, req.body?.answer, { model: req.body?.model ?? null });
    res.json({ ok });   // Not usable is not an error: the report keeps the Summary and actions code wrote.
  } catch (err) { next(err); }
});
