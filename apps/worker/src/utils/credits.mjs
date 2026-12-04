// Worker-side gate for a history backfill (GET-699; the usage meter since GET-1446).
//
// A backfill is never free. It runs either on the person's own Claude or Codex subscription
// (`root backfill` / `root runner`, own-plan: 0 usage, not gated here) or on our models, paid from
// the workspace's usage like any other read, and shown as the backfill category. There is no
// separate backfill allowance and no backfill window any more: the one question is the usage gate
// (lib/creditGate.mjs → /internal/credits/read-allowed), which a paid backfill holds open.
//
// Fails OPEN on a transient error: a gate read that hiccups must not wedge a backfill.

import { mayReadWorkspace } from '../lib/creditGate.mjs';
import { isSelfHosted } from '../lib/hosted.mjs';

const OPEN = Object.freeze({ gated: false, remaining: Infinity, allowance: null, used: 0, kind: null });

/**
 * { gated, remaining, allowance, used, kind } for one enrichment job. `gated` false means do not
 * stop it. `remaining` is 0 when usage is paused, else Infinity (usage is dollars, not threads).
 */
export async function backfillCreditState(supabase, job, deps = {}) {
  const gate = deps.mayReadWorkspace ?? mayReadWorkspace;
  if (!job?.workspace_id) return { ...OPEN };
  if ((deps.selfHosted ?? isSelfHosted())) return { ...OPEN, kind: 'self_hosted' };
  try {
    const g = await gate(job.workspace_id, { fresh: true });
    if (!g.allowed) return { gated: true, remaining: 0, allowance: null, used: 0, kind: 'usage', reason: g.reason ?? null };
    return { ...OPEN, kind: 'usage' };
  } catch (e) {
    console.warn('[credits.backfill] gate failed, not gating:', e?.message || e);
    return { ...OPEN };
  }
}

// The floor at which we stop starting/continuing a backfill. A small buffer above zero
// so we don't push a wallet negative on the batch that tips it over.
export const BACKFILL_CREDIT_FLOOR = 5;

// Thrown by the credit guard mid-run so the job runner can mark the job paused (not failed).
export class CreditsExhausted extends Error {
  constructor(phase) { super('credits_exhausted'); this.name = 'CreditsExhausted'; this.phase = phase || null; }
}
