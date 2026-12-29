// Automatic post-import derived passes (Gap #5): once a workspace's history import finishes
// filing and reading calls, emails, and CRM records, run the workspace-level derived passes so
// win/loss reasons, close records, promise checks, and complaint themes are populated out of the
// box without waiting for the overnight cron or manual CLI backfills.
//
// Idempotent:
//   - runCloseRecords skips closed deals that already have a current deal.close_record and
//     skips lost deals already judged at the current LOSS_JUDGE_VERSION + facts_hash.
//   - checkPromisesForWorkspace skips promises already checked at the current version + inputs hash.
//   - backfillReaderThemes skips facts that already have a theme link.
//
// Never throws: each pass is isolated and records its status + any provider/credit error so
// callers (e.g. contactEnrichmentJobs) can persist clear status on the job state.

import { withWorkspace, withBackfillLock, lockHolder, LockHeldError, themeCatalog, gtmBrain } from '@useroothq/core';
import { runCloseRecords } from './closeRecords.mjs';
import { lossJudgeFor } from './lossJudgeLive.mjs';
import { promiseCheckFor, checkPromisesForWorkspace } from './promiseCheck.mjs';
import { generateIntelligenceReport } from './intelligenceReport.mjs';
import { themesAsker } from '../lib/themesAsker.mjs';
import { mayReadWorkspace } from '../lib/creditGate.mjs';

/**
 * Run closeRecords (+ lossJudge), promise_check, and reader themes for a single workspace after a
 * history import. Dependencies are injectable for unit testing.
 */
export async function runPostImportDerivedPasses(supabase, workspaceId, {
  jobId = null,
  patchState = null,
  runClose = runCloseRecords,
  judgeFor = (ws) => lossJudgeFor(supabase, ws),
  promiseOptsFor = (ws) => promiseCheckFor(supabase, ws),
  runPromises = (db, ws, opts) => withWorkspace(ws, () => checkPromisesForWorkspace(db, ws, opts)),
  canRead = (ws) => mayReadWorkspace(ws),
  runThemes = (db, ws, asker, opts) => withWorkspace(ws, () => themeCatalog.backfillReaderThemes(db, ws, asker, opts)),
  runBrainLearn = (db, ws) => withWorkspace(ws, () => gtmBrain.learnFromMemory(db, ws)),
  runReport = (db, ws, opts) => withWorkspace(ws, () => generateIntelligenceReport(db, ws, opts)),
  makeThemesAsker = (ws, opts) => themesAsker(ws, opts),
  withLock = (ws, key, fn) => withBackfillLock(supabase, ws, key, { holder: lockHolder(key), leaseMinutes: 60 }, fn),
  log = (msg) => console.log(`[POST_IMPORT] ${msg}`),
} = {}) {
  const startedAt = new Date().toISOString();
  const report = {
    started_at: startedAt,
    completed_at: null,
    close_records: { status: 'pending' },
    promise_check: { status: 'pending' },
    themes: { status: 'pending' },
    brain_learn: { status: 'pending' },
    intelligence_report: { status: 'pending' },
  };

  // 1. Close records + loss judge (builds deal.close_record, deal.primary_reason, deal.loss_reason_stated.judge)
  try {
    const counts = await runClose({ supabase, workspaceId, judgeFor });
    report.close_records = {
      status: counts?.failed > 0 && !(counts?.written > 0) ? 'failed' : counts?.failed > 0 ? 'partial' : 'ok',
      closed: counts?.closed ?? 0,
      todo: counts?.todo ?? 0,
      written: counts?.written ?? 0,
      explained: counts?.explained ?? 0,
      unexplained: counts?.unexplained ?? 0,
      failed: counts?.failed ?? 0,
    };
    log(`ws=${workspaceId} close_records=${report.close_records.status} written=${report.close_records.written}/${report.close_records.todo}`);
  } catch (err) {
    report.close_records = { status: 'failed', error: err?.message || String(err) };
    log(`ws=${workspaceId} close_records=failed error=${report.close_records.error}`);
  }

  // 2. Promise check (populates metadata.promise_check: logged, known_to_delivery, on_roadmap, delivered)
  try {
    const opts = await promiseOptsFor(workspaceId);
    if (!opts) {
      report.promise_check = { status: 'skipped', reason: String(process.env.PROMISE_CHECK ?? '').toLowerCase() === 'off' ? 'disabled' : 'credit_gate' };
      log(`ws=${workspaceId} promise_check=skipped reason=${report.promise_check.reason}`);
    } else {
      const c = await withLock(workspaceId, 'postImportPromiseCheck', () =>
        runPromises(supabase, workspaceId, opts),
      );
      const checked = c?.checked ?? 0;
      const current = c?.current ?? 0;
      const failed = c?.failed ?? 0;
      const status = failed > 0
        ? (checked > 0 || current > 0 ? 'partial' : 'failed')
        : 'ok';
      report.promise_check = {
        status,
        promises: c?.promises ?? 0,
        checked,
        current,
        failed,
      };
      log(`ws=${workspaceId} promise_check=${status} checked=${checked} current=${current} failed=${failed}`);
    }
  } catch (err) {
    if (err instanceof LockHeldError) {
      report.promise_check = { status: 'skipped', reason: 'lock_held' };
      log(`ws=${workspaceId} promise_check=skipped reason=lock_held`);
    } else {
      report.promise_check = { status: 'failed', error: err?.message || String(err) };
      log(`ws=${workspaceId} promise_check=failed error=${report.promise_check.error}`);
    }
  }

  // 3. Reader themes (builds theme catalog + assigns unthemed pain/objection/competitor/risk facts)
  try {
    const gate = await canRead(workspaceId).catch(() => ({ allowed: true }));
    if (gate?.allowed === false) {
      report.themes = { status: 'skipped', reason: gate.reason || 'credit_gate' };
      log(`ws=${workspaceId} themes=skipped reason=${report.themes.reason}`);
    } else {
      const providerErrors = [];
      const asker = makeThemesAsker(workspaceId, {
        onError: (e) => providerErrors.push({ step: e.step, status: e.status ?? null, message: e.message }),
      });
      const r = await withLock(workspaceId, 'postImportThemes', () =>
        runThemes(supabase, workspaceId, asker, { write: true, consolidate: true, log: (m) => log(`ws=${workspaceId} ${m}`) }),
      );
      const assigned = r?.counts?.assigned ?? 0;
      const failedBatches = r?.failed_batches ?? 0;
      const status = failedBatches > 0 || providerErrors.length > 0
        ? (assigned > 0 ? 'partial' : 'failed')
        : 'ok';
      report.themes = {
        status,
        assigned,
        unthemed: r?.unthemed ?? 0,
        failed_batches: failedBatches,
        ...(providerErrors.length ? { provider_errors: providerErrors.slice(0, 5) } : {}),
      };
      log(`ws=${workspaceId} themes=${status} assigned=${assigned} unthemed=${report.themes.unthemed} failed_batches=${failedBatches}`);
    }
  } catch (err) {
    if (err instanceof LockHeldError) {
      report.themes = { status: 'skipped', reason: 'lock_held' };
      log(`ws=${workspaceId} themes=skipped reason=lock_held`);
    } else {
      report.themes = { status: 'failed', error: err?.message || String(err) };
      log(`ws=${workspaceId} themes=failed error=${report.themes.error}`);
    }
  }

  // 4. Brain learning loops (roll grouped objections, pain points, competitors, product feedback, customer language into GTM Brain)
  try {
    const r = await withLock(workspaceId, 'postImportBrainLearn', () => runBrainLearn(supabase, workspaceId));
    report.brain_learn = {
      status: 'ok',
      proposed: r?.proposed ?? 0,
      merged: r?.merged ?? 0,
      logged: r?.logged ?? 0,
      by: r?.by ?? {},
    };
    log(`ws=${workspaceId} brain_learn=ok proposed=${report.brain_learn.proposed} logged=${report.brain_learn.logged}`);
  } catch (err) {
    if (err instanceof LockHeldError) {
      report.brain_learn = { status: 'skipped', reason: 'lock_held' };
    } else {
      report.brain_learn = { status: 'failed', error: err?.message || String(err) };
      log(`ws=${workspaceId} brain_learn=failed error=${report.brain_learn.error}`);
    }
  }

  // 5. Post-backfill Founder Intelligence Report (saved in brain/reports/ + emailed to founder)
  try {
    const gate = await canRead(workspaceId).catch(() => ({ allowed: true }));
    if (gate?.allowed === false) {
      report.intelligence_report = { status: 'skipped', reason: gate.reason || 'credit_gate' };
    } else {
      const r = await withLock(workspaceId, 'postImportIntelligenceReport', () =>
        runReport(supabase, workspaceId, { periodLabel: 'Historical Backfill', sendEmailReport: true }),
      );
      report.intelligence_report = {
        status: r?.status ?? 'ok',
        path: r?.path ?? null,
        emailed: r?.emailed ?? 0,
        ...(r?.reason ? { reason: r.reason } : {}),
      };
      log(`ws=${workspaceId} intelligence_report=${report.intelligence_report.status} path=${report.intelligence_report.path} emailed=${report.intelligence_report.emailed}`);
    }
  } catch (err) {
    if (err instanceof LockHeldError) {
      report.intelligence_report = { status: 'skipped', reason: 'lock_held' };
    } else {
      report.intelligence_report = { status: 'failed', error: err?.message || String(err) };
      log(`ws=${workspaceId} intelligence_report=failed error=${report.intelligence_report.error}`);
    }
  }

  report.completed_at = new Date().toISOString();

  if (jobId && typeof patchState === 'function') {
    await patchState(supabase, jobId, { derived_passes: report }).catch((err) => {
      log(`ws=${workspaceId} failed to save derived_passes state: ${err?.message || err}`);
    });
  }

  return report;
}
