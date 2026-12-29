// What's set up inside the app, in one call (GET-1087): the `setup` block of GET /v2/workspace/whoami,
// which the /start skill opens with. Each piece reuses the read that already answers it elsewhere,
// and a piece that fails is left out rather than failing whoami.
//
// SCOPE. A member key sees the workspace's connections and its own, never a teammate's personal
// mailbox, and the sync it gets is its own. Admin and workspace keys see the workspace.
// SECRETS. Provider names, booleans and counts only: no account address, no credential, no member
// name or email, no webhook URL. The selects below are the guarantee: nothing else is read.
//
// LEFT OUT because they cost: whether a webhook is really delivering (hasLiveWebhook), CRM hygiene
// proposals, the ICP file's drift against the model, which ICP sections are missing (needs the
// document) and counts at the source (live Gmail and notetaker calls). /v2/workspace/status has
// them, except the source counts.

import { isNoCardTrial, gtmBrain } from '@useroothq/core';
import { backfillOwnerFor } from './backfillStart.mjs';
import { syncStatus } from './syncStatus.mjs';
import { planName, automationLimit } from './plans.mjs';
import { CRM_PROVIDERS, MAIL_PROVIDERS, NOTES_PROVIDERS } from '../routes/api/onboarding.mjs';

const PERSONAL = 'personal';

export function workspaceAutomationLimit(workspaceId, planId, raw = process.env.AUTOMATION_UNLIMITED_WORKSPACES) {
  const unlimited = String(raw ?? '').split(',').map(x => x.trim()).filter(Boolean);
  if (workspaceId && unlimited.includes(workspaceId)) return null;
  return automationLimit(planId);
}

async function routinesInPool(supabase, workspaceId, { excludeId = null, personalOf = null } = {}) {
  const query = (split) => {
    let q = supabase.from('agent_routines').select('id', { count: 'exact', head: true }).eq('workspace_id', workspaceId);
    if (split) q = personalOf ? q.eq('visibility', PERSONAL).eq('user_id', personalOf) : q.neq('visibility', PERSONAL);
    if (excludeId) q = q.neq('id', excludeId);
    return q;
  };
  let { count, error } = await query(true);
  if (error && ['42703', 'PGRST204'].includes(error.code)) {
    if (personalOf) return 0;
    ({ count } = await query(false));
  }
  return count ?? 0;
}

// The foundations /v2/workspace/status tracks. ICP only since 2026-08-22.
const FOUNDATION_KINDS = ['icp'];

/** The connections this key may know about. Pure. */
export function visibleConnections(conns, { scope, memberUserId }) {
  if (scope !== 'member') return conns ?? [];
  return (conns ?? []).filter(c => !c.owner_user_id || c.owner_user_id === memberUserId);
}

/** The block, from what was read. Pure. */
export function setupBlock({ conns, crmConfigs, foundationKinds, sync, webhooks, revPlays, personalRevPlays = 0, revPlayLimit, members, plan, subscription, creditsLeft, brainRun = undefined, auditReadings = null, auditRoadmaps = null, website = undefined, onboardingProgress = undefined }, key) {
  const names = [...new Set(visibleConnections(conns, key).map(c => c?.provider?.name).filter(Boolean))].sort();
  const has = (list) => names.some(n => list.includes(n));
  const kinds = foundationKinds ?? [];
  return {
    integrations: names,
    email_connected: has(MAIL_PROVIDERS),
    notetaker_connected: has(NOTES_PROVIDERS),
    crm_connected: (crmConfigs ?? []).length > 0 || has(CRM_PROVIDERS),
    sync: sync ? { state: sync.state, counts: sync.counts, finished_at: sync.finished_at } : null,
    foundations: { done: FOUNDATION_KINDS.filter(k => kinds.includes(k)), missing: FOUNDATION_KINDS.filter(k => !kinds.includes(k)) },
    webhooks,
    rev_plays: { used: revPlays, used_personal: personalRevPlays, limit: revPlayLimit },
    members,
    // The GTM Brain's setup (GET-1666): none (never run), queued, running, waiting or done. Absent
    // when it could not be read.
    ...(brainRun === undefined ? {} : { brain: { setup: brainRun ? gtmBrain.runStatus(gtmBrain.runSteps(brainRun.steps)) : 'none' } }),
    // The company website the Brain research reads (GET-1675): null when not set yet. Absent when it
    // could not be read.
    ...(website === undefined ? {} : { website }),
    // Saved audit readings (GET-1670): null where they can't be counted (a build without the table).
    audit_readings: auditReadings,
    // Readings that carry a roadmap (GET-1672): null where they can't be counted.
    audit_roadmaps: auditRoadmaps,
    // workspaces.onboarding_progress as stored (GET-1865), for setupSteps and onboardingProgress. whoami
    // answers with the derived `onboarding` block, not this. Absent when it could not be read.
    ...(onboardingProgress === undefined ? {} : { onboarding_progress: onboardingProgress }),
    plan: plan ? { name: planName(plan.id), trial_ends_at: isNoCardTrial(subscription) ? subscription.trial_ends_at : null, credits_left: creditsLeft ?? null } : null,
  };
}

const counted = async (q) => (await q).count ?? null;

/** Read it all, cheaply, in parallel. `usage` is what whoami already loaded for its budget line. */
export async function loadWhoamiSetup(supabase, { workspaceId, scope, memberUserId, usage = null, teamUsage = null }) {
  const head = { count: 'exact', head: true };
  const owner = memberUserId ? await backfillOwnerFor(supabase, workspaceId, memberUserId).catch(() => null) : null;
  const [{ data: conns }, { data: crmConfigs }, { data: found }, sync, webhooks, revPlays, mine, members, brainRun, auditReadings, website, auditRoadmaps, onboardingProgress] = await Promise.all([
    supabase.from('workflow_provider_connections').select('owner_user_id, provider:workflow_providers(name)').eq('workspace_id', workspaceId),
    supabase.from('crm_sync_configs').select('provider').eq('workspace_id', workspaceId),
    supabase.from('foundations').select('kind').eq('workspace_id', workspaceId),
    syncStatus(supabase, workspaceId, owner, memberUserId ?? null).catch(() => null),
    counted(supabase.from('workspace_webhook_subscriptions').select('id', head).eq('workspace_id', workspaceId)),
    routinesInPool(supabase, workspaceId),
    memberUserId ? routinesInPool(supabase, workspaceId, { personalOf: memberUserId }) : 0,
    counted(supabase.from('workspace_members').select('user_id', head).eq('workspace_id', workspaceId)),
    gtmBrain.latestRun(supabase, workspaceId).catch(() => undefined),
    // A failed count (no such table) reads as null, so whoami never asks for an audit it can't see.
    supabase.from('gtm_audit_readings').select('id', head).eq('workspace_id', workspaceId)
      .then(r => (r.error ? null : r.count ?? 0), () => null),
    supabase.from('workspaces').select('website').eq('id', workspaceId).maybeSingle()
      .then(r => (r.error ? undefined : r.data?.website ?? null), () => undefined),
    // Before the roadmap column exists this errors and reads as null: no roadmap step.
    supabase.from('gtm_audit_readings').select('id', head).eq('workspace_id', workspaceId).not('roadmap', 'is', null)
      .then(r => (r.error ? null : r.count ?? 0), () => null),
    // Onboarding's skipped steps and when it was done (GET-1865). Read on its own: before the column
    // exists this errors and reads as undefined (nothing stored), without losing the website.
    supabase.from('workspaces').select('onboarding_progress').eq('id', workspaceId).maybeSingle()
      .then(r => (r.error ? undefined : r.data?.onboarding_progress ?? {}), () => undefined),
  ]);
  const plan = teamUsage?.plan ?? null;
  return setupBlock({
    conns, crmConfigs, foundationKinds: (found ?? []).map(f => f.kind), sync, webhooks, revPlays, personalRevPlays: mine, members,
    revPlayLimit: plan ? workspaceAutomationLimit(workspaceId, plan.id) : null,
    plan, subscription: teamUsage?.subscription ?? null, creditsLeft: usage?.credits_left, brainRun, auditReadings, auditRoadmaps, website,
    onboardingProgress,
  }, { scope, memberUserId });
}
