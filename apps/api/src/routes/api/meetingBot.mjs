// /api/meeting-bot — the meeting bot's settings and the calls it's on (GET-1096).
//
// An admin turns it on for the workspace; a seat can turn itself off and skip one call. Sending a bot
// to a pasted link is the admin's test path: real customers get theirs from the calendar scan.
// Workspace-scoped and auth'd like the rest of /api. The Recall key stays on the server.

import { Router } from 'express';
import { getSupabaseClient } from '@useroothq/core';
import { recallClient, recallConfig, meetingBotStore, sendBotToLink, skipCall, removeBooked, isMeetingUrl, botConfig, BOT_DEFAULTS, MEETING_BOT_CREDITS_PER_HOUR, botRecordingCredits } from '@useroothq/core/features';
import { verifySupabaseAuth } from '../../middleware/supabaseAuth.mjs';
import { isWorkspaceAdmin, isWorkspaceMember } from '../../lib/authz.mjs';
import { getPlanFromSubscription, planIsLive, isNoCardTrial } from '../../lib/plans.mjs';
import { isAdminEmail } from '../../utils/adminAccess.js';
import { logView } from '../../lib/viewLog.mjs';

/** An async handler on Express 4: a rejection answers 503 rather than leaving the request hanging. */
export const guarded = (handler) => async (req, res, next) => {
  try {
    await handler(req, res, next);
  } catch (err) {
    console.error('[meeting-bot]', String(err?.message).slice(0, 200));
    if (!res.headersSent) res.status(503).json({ error: 'meeting_bot_unavailable' });
  }
};

/** The Meeting Bot's price per recorded hour (GET-1164): credits from the plan, about $0.75 at Solo's
 *  rate. People see this number only, never how it is made up. The count is botRecordingCredits in core. */
export function botPricing() {
  return { credits_per_hour: MEETING_BOT_CREDITS_PER_HOUR };
}

/** Hours recorded since `since` (calls that reached transcribing or done), and the credits they took. Pure. */
export function botUsage(calls, { since }) {
  const from = Date.parse(since);
  const recorded = (calls ?? []).filter((c) => (c.status === 'done' || c.status === 'transcribing') && Date.parse(c.start_at) >= from);
  const hours = Math.round(recorded.reduce((n, c) => n + (Number(c.duration_minutes) || 0), 0) / 60 * 100) / 100;
  const credits = recorded.reduce((n, c) => n + botRecordingCredits(c.duration_minutes), 0);
  return { since, calls: recorded.length, hours, credits };
}

const monthStart = (now = new Date()) => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString();

/** Every level (GET-1445), the same rule as botPlanAllowed in core: not the trial, not no plan. */
export function meetingBotAllowed(subscription, { operator = false } = {}) {
  if (operator) return true;
  if (!planIsLive(subscription) || isNoCardTrial(subscription)) return false;
  return getPlanFromSubscription(subscription)?.kind === 'level';
}

export async function teamSubscription(supabase, workspaceId) {
  const { data: ws } = await supabase.from('workspaces').select('team_id').eq('id', workspaceId).maybeSingle();
  if (!ws?.team_id) return null;
  const { data: sub } = await supabase.from('subscriptions').select('*').eq('team_id', ws.team_id).maybeSingle();
  return sub ?? null;
}

export function meetingBotRouter({ config = recallConfig, client = recallClient, db = getSupabaseClient } = {}) {
  const router = Router();
  const workspaceOf = (req) => req.query.workspaceId ?? req.body?.workspaceId;

  const member = guarded(async (req, res, next) => {
    const workspaceId = workspaceOf(req);
    if (typeof workspaceId !== 'string') return res.status(400).json({ error: 'workspaceId_required' });
    if (!await isWorkspaceMember(db(), workspaceId, req.internalUserId)) return res.status(403).json({ error: 'not_a_member' });
    req.workspaceId = workspaceId;
    next();
  });
  const onPlan = async (req) => meetingBotAllowed(await teamSubscription(db(), req.workspaceId), { operator: isAdminEmail(req.user?.email) });
  // Turning it on or sending a bot needs the plan. Stopping never does: a customer who has left
  // Custom can always read what's booked, switch it off and skip a call.
  const planned = guarded(async (req, res, next) => {
    if (!await onPlan(req)) return res.status(403).json({ error: 'plan_not_allowed' });
    next();
  });
  const admin = guarded(async (req, res, next) => {
    if (!await isWorkspaceAdmin(db(), req.workspaceId, req.internalUserId)) return res.status(403).json({ error: 'admin_required' });
    next();
  });
  const recallOrNull = () => { const recall = config(); return recall ? client(recall) : null; };

  router.get('/', verifySupabaseAuth, member, guarded(async (req, res) => {
    const store = meetingBotStore(db());
    const [settings, calls, isAdmin, allowed] = await Promise.all([
      store.settings(req.workspaceId), store.list(req.workspaceId),
      isWorkspaceAdmin(db(), req.workspaceId, req.internalUserId), onPlan(req),
    ]);
    // Every plan sees the page (GET-1144); on_plan says whether this one can switch the bot on.
    const pricing = botPricing();
    return res.json({
      configured: !!config(), enabled: settings.enabled, is_admin: isAdmin, on_plan: allowed,
      seat_enabled: !settings.optedOut.includes(req.internalUserId),
      calls: isAdmin ? calls : calls.filter(c => c.owner_user_id === req.internalUserId),
      // Settings › Apps (GET-1161): installed or not, its bot settings, and what it costs.
      installed: settings.installed, installed_at: settings.installedAt,
      config: settings.config, defaults: BOT_DEFAULTS,
      pricing, usage: botUsage(calls, { since: monthStart() }),
    });
  }));

  router.put('/settings', verifySupabaseAuth, member, admin, guarded(async (req, res) => {
    if (typeof req.body?.enabled !== 'boolean') return res.status(400).json({ error: 'enabled_required' });
    if (req.body.enabled && !await onPlan(req)) return res.status(403).json({ error: 'plan_not_allowed' });
    const store = meetingBotStore(db());
    await store.saveSettings(req.workspaceId, { enabled: req.body.enabled });
    const recall = recallOrNull();
    if (!req.body.enabled && recall) await removeBooked({ store, client: recall, workspaceId: req.workspaceId });
    return res.json({ enabled: req.body.enabled });
  }));

  // Install from Settings › Apps (GET-1161): an admin, on a plan that has the bot. It switches it on.
  router.post('/install', verifySupabaseAuth, member, planned, admin, guarded(async (req, res) => {
    await meetingBotStore(db()).saveSettings(req.workspaceId, {
      installed_at: new Date().toISOString(), installed_by: req.internalUserId, enabled: true,
    });
    return res.status(201).json({ installed: true, enabled: true });
  }));

  // Uninstall: off for everyone, and every bot still booked is called off. Its settings are kept.
  router.post('/uninstall', verifySupabaseAuth, member, admin, guarded(async (req, res) => {
    const store = meetingBotStore(db());
    await store.saveSettings(req.workspaceId, { installed_at: null, enabled: false });
    const recall = recallOrNull();
    if (recall) await removeBooked({ store, client: recall, workspaceId: req.workspaceId });
    return res.json({ installed: false, enabled: false });
  }));

  // Configuration: the bot's name, when it leaves, the notice it posts. Applies to bots booked from now on.
  router.put('/config', verifySupabaseAuth, member, admin, guarded(async (req, res) => {
    if (!req.body?.config || typeof req.body.config !== 'object') return res.status(400).json({ error: 'config_required' });
    const clean = botConfig(req.body.config);
    await meetingBotStore(db()).saveSettings(req.workspaceId, { config: clean });
    return res.json({ config: clean });
  }));

  router.put('/seat', verifySupabaseAuth, member, guarded(async (req, res) => {
    if (typeof req.body?.enabled !== 'boolean') return res.status(400).json({ error: 'enabled_required' });
    const store = meetingBotStore(db());
    const { optedOut } = await store.settings(req.workspaceId);
    const others = optedOut.filter(id => id !== req.internalUserId);
    await store.saveSettings(req.workspaceId, { opted_out_user_ids: req.body.enabled ? others : [...others, req.internalUserId] });
    const recall = recallOrNull();
    if (!req.body.enabled && recall) {
      await removeBooked({ store, client: recall, workspaceId: req.workspaceId, userId: req.internalUserId });
    }
    return res.json({ enabled: req.body.enabled });
  }));

  router.post('/test', verifySupabaseAuth, member, planned, admin, guarded(async (req, res) => {
    const meetingUrl = String(req.body?.meetingUrl ?? '').trim();
    if (!isMeetingUrl(meetingUrl)) return res.status(400).json({ error: 'invalid_meeting_url' });
    const recall = recallOrNull();
    if (!recall) return res.status(503).json({ error: 'not_configured' });
    const out = await sendBotToLink({
      store: meetingBotStore(db()), client: recall, workspaceId: req.workspaceId,
      userId: req.internalUserId, meetingUrl,
    });
    return res.status(out.ok ? 201 : 502).json(out);
  }));

  router.post('/calls/:id/skip', verifySupabaseAuth, member, guarded(async (req, res) => {
    const store = meetingBotStore(db());
    const row = await store.byId(req.workspaceId, req.params.id);
    if (!row) return res.status(404).json({ error: 'not_found' });
    const allowed = row.owner_user_id === req.internalUserId || await isWorkspaceAdmin(db(), req.workspaceId, req.internalUserId);
    if (!allowed) return res.status(403).json({ error: 'forbidden' });
    const recall = recallOrNull();
    if (!recall) return res.status(503).json({ error: 'not_configured' });
    const skipped = await skipCall({ store, client: recall, row });
    return skipped ? res.json({ ok: true }) : res.status(409).json({ error: 'already_joined' });
  }));

  // Only a call that matched nobody keeps its words on the row: the test path's output.
  router.get('/calls/:id/transcript', verifySupabaseAuth, member, planned, admin, guarded(async (req, res) => {
    const row = await meetingBotStore(db()).byId(req.workspaceId, req.params.id);
    if (!row) return res.status(404).json({ error: 'not_found' });
    logView(req, 'meeting', `recording:${row.id ?? req.params.id}`);
    return res.json({ transcript: row.transcript_text ?? null });
  }));

  return router;
}
