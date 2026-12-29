// The promise check, the worker side (GET-1856): for each promise our side made a customer, whether it is
// logged in the CRM, whether the people who must deliver it know, whether it is on the roadmap, and whether
// it was delivered. Reads what is on file (core's loadPromiseEvidence), asks (core's checkPromise), and keeps
// the answer on the promise fact. A check made by this version over the same inputs is not made again.
//
// Daily for workspaces that read on our models (promiseCheckFor), and `node src/backfillPromises.mjs` for one
// workspace on any model door (its own plan included).

import {
  getSupabaseClient, withWorkspace, listPromiseClaims, loadPromiseEvidence, savePromiseCheck,
  brainExcerpts, promiseCheckInputs, checkPromise, promiseCheckValue, promiseCheckCurrent,
} from '@useroothq/core';
import { mayReadWorkspace } from '../lib/creditGate.mjs';
import { makeEngineV2Ask, engineV2Models, engineV2WhoWeAre } from '../signals/engineV2Live.mjs';

/** The ask, model and who we are for a workspace that may read on our models now; null when not (PROMISE_CHECK=off). */
export async function promiseCheckFor(supabase, workspaceId) {
  if (String(process.env.PROMISE_CHECK ?? '').toLowerCase() === 'off') return null;
  const gate = await mayReadWorkspace(workspaceId).catch(() => ({ allowed: false }));
  if (gate?.allowed === false) return null;
  const us = await engineV2WhoWeAre(supabase, workspaceId);
  return { ask: makeEngineV2Ask(), model: engineV2Models().interpret, ourCompany: us.company, whatWeSell: us.sells };
}

/**
 * Check one promise fact. Returns { status: 'current' | 'checked', value, inputs, answers? }. With `apply`,
 * keeps the value on the fact. Throws when the ask or the write fails.
 */
export async function checkOnePromise(sb, ws, claim, { ask, model, ourCompany, whatWeSell, apply = true, force = false, votes } = {}) {
  const ev = await loadPromiseEvidence(sb, ws, claim);
  const inputs = promiseCheckInputs({ promise: ev.promise, facts: ev.facts, crm: ev.crm, brain: brainExcerpts(ev.brainFiles, `${ev.promise.deliverable ?? ''} ${ev.promise.fact ?? ''}`) });
  const prior = claim.value?.metadata?.promise_check ?? null;
  if (!force && promiseCheckCurrent(prior, inputs.hash)) return { status: 'current', value: prior, inputs };
  const { verdict, answers } = await checkPromise({ ask, model, ourCompany, whatWeSell, account: ev.account, promise: ev.promise, inputs, votes });
  const value = promiseCheckValue(verdict, inputs, { model });
  if (apply) await savePromiseCheck(sb, ws, claim.id, value);
  return { status: 'checked', value, inputs, answers, account: ev.account, promise: ev.promise };
}

/** Every promise of one workspace whose check is missing or out of date. Returns counts. */
export async function checkPromisesForWorkspace(sb, ws, opts) {
  const counts = { promises: 0, checked: 0, current: 0, failed: 0 };
  for (const claim of await listPromiseClaims(sb, ws)) {
    counts.promises++;
    try {
      const r = await checkOnePromise(sb, ws, claim, opts);
      counts[r.status]++;
    } catch (err) {
      counts.failed++;
      console.warn(`[PROMISE_CHECK] ${ws} ${claim.id}: ${err?.message ?? err}`);
    }
  }
  return counts;
}

/** The daily pass over every workspace that may read on our models. */
export async function runPromiseChecks({ supabase = getSupabaseClient(), workspaceId = null } = {}) {
  const ws = workspaceId ? [{ id: workspaceId }] : (await supabase.from('workspaces').select('id').order('id')).data ?? [];
  for (const w of ws) {
    try {
      const opts = await promiseCheckFor(supabase, w.id);
      if (!opts) continue;
      const c = await withWorkspace(w.id, () => checkPromisesForWorkspace(supabase, w.id, opts));
      if (c.checked || c.failed) console.log(`[PROMISE_CHECK] ${w.id}: ${c.promises} promises · ${c.checked} checked · ${c.current} current · ${c.failed} failed`);
    } catch (err) {
      console.error(`[PROMISE_CHECK] ${w.id}: ${err?.message ?? err}`);
    }
  }
}
