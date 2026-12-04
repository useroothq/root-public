// Billing API — where this team stands: its level, the trial, and the two meters (GET-1446).
//
//   GET  /api/billing/state  → { level, trial, period, usage, credits, aiSource, levels, portalAvailable }
//
//   usage    dollars of our model work at list price (5x what it cost us): included, top-ups,
//            used, remaining, when the oldest balance expires, paused, and by category.
//   credits  data credits (providers, signals): the same, in credits.
//   aiSource 'subscription' when the workspace's workflows run on the owner's own Claude or Codex
//            (workflow_ai_source), else 'ours'. readingSource (additive) is the same for reading.
//
// Buying and paying (top-ups, changing level, invoices, the Stripe customer portal) are Cloud's,
// in src/hosted/routes/api/billing.mjs, mounted on the same /api/billing prefix (GET-754).
//
// Self-hosted, an open-source build, or STRIPE_SECRET_KEY unset: the same shape, both meters
// unlimited (nothing pauses), no levels, and `billing_disabled: true`.

import { Router } from 'express';
import { getSupabaseClient, blockedReason, dataDeletionAt, inCancelGrace, cancelGraceEnds } from '@useroothq/core';
import { verifySupabaseAuth } from '../../middleware/supabaseAuth.mjs';
import { resolveRequestTeam } from '../../lib/access.mjs';
import { billingEnabled } from '../../lib/billingHooks.mjs';
import { isSelfHosted } from '../../lib/plans.mjs';
import { workspaceInTeam } from '../../lib/auth.mjs';
import { teamMeters, aiSourceOf, readingSourceOf, billingStateBody } from '../../lib/meters.mjs';

export const billingRouter = Router();

/** The workspace the AI source is read for: the one asked for if it is this team's, else its first. */
async function stateWorkspace(supabase, req, teamId) {
  const asked = req.workspaceId ?? req.query?.workspace_id ?? req.query?.workspaceId;
  if (asked) return workspaceInTeam(supabase, asked, teamId);
  const { data } = await supabase.from('workspaces').select('id').eq('team_id', teamId)
    .order('created_at', { ascending: true }).limit(1).maybeSingle();
  return data?.id ?? null;
}

// ── GET /api/billing/state ─────────────────────────────────────────────────
/** Where this workspace stands on access: blocked (and why), the 7 more days, the deletion date. */
export function accessState(sub, now = Date.now()) {
  if (!sub || isSelfHosted()) return { blocked: null, graceUntil: null, deleteAfter: null };
  return {
    blocked: blockedReason(sub, now),
    graceUntil: inCancelGrace(sub, now) ? new Date(cancelGraceEnds(sub)).toISOString() : null,
    deleteAfter: dataDeletionAt(sub, now),
  };
}

billingRouter.get('/state', verifySupabaseAuth, async (req, res) => {
  try {
    const supabase = getSupabaseClient();
    const { team } = await resolveRequestTeam(req);
    const on = billingEnabled();
    const [meters, workspaceId] = await Promise.all([
      // Fresh: this is the page someone opens right after buying a top-up.
      teamMeters(supabase, team.id, { fresh: true }),
      stateWorkspace(supabase, req, team.id),
    ]);
    const [aiSource, readingSource] = await Promise.all([aiSourceOf(supabase, workspaceId), readingSourceOf(supabase, workspaceId)]);
    const body = billingStateBody(meters, {
      aiSource,
      // The portal makes the Stripe customer when there is none (GET-1451).
      portalAvailable: on,
      // Every level shows with billing off too (GET-1449); buying one needs Stripe.
      levels: true,
    });
    return res.json({
      ...body,
      // Additive: who reads calls and email (PUT /api/reading), beside who runs workflows (aiSource).
      readingSource,
      billing_disabled: !on,
      self_hosted: isSelfHosted(),
      // A canceled plan's 7 more days, then the block and when the data goes (GET-1455).
      access: accessState(meters.subscription),
      subscription: meters.subscription
        ? {
            status: meters.subscription.status,
            cancel_at_period_end: !!meters.subscription.cancel_at_period_end,
            current_period_end: meters.subscription.current_period_end ?? null,
            has_stripe_subscription: !!meters.subscription.stripe_subscription_id,
          }
        : null,
    });
  } catch (err) {
    console.error('[GET /api/billing/state]', err);
    return res.status(500).json({ error: 'internal_error' });
  }
});
