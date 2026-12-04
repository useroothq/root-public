// Slack trouble, told once per incident (GET-901).
//
// On 2026-10-15 a daily RevBox report could not post because the workspace's Slack connection had
// been removed overnight. The run failed with "Slack isn't connected" and nobody was told. Now, when
// a workspace's Slack connection disappears (a disconnect, an account or workspace erasure) or stops
// working (Slack answers invalid_auth, account_inactive, token_revoked, not_authed, missing_scope, or
// sends app_uninstalled / tokens_revoked), and when a job run fails on either:
//
//   the workspace's owners and admins get one email (the `sync_failures` notification; an owner or
//   admin who switched its email off is skipped), and ops get one opsAlert line (Slack when
//   OPS_ALERT_SLACK_WEBHOOK is set): `[slack-health] ws=… disconnected source=… connection=…`.
//
// One per incident, across processes: the reservation is a team_ops_email_log row (the same table and
// primary key the API-plan alerts use, apps/api/src/lib/apiNotifications.mjs), kind
// `slack_<problem>:<workspace>:<incident>`. The incident is the connection: for a removal the removed
// row's id (from the audit trail), for a broken one its id and when it was last (re)connected, so a
// reconnect that breaks again is a new incident. In-process, the same key is not even looked up
// again for 15 minutes, so a burst of failing runs costs one read.
import { sendEmail } from '@useroothq/core';
import { opsAlert } from './opsAlert.mjs';

export const SLACK_ALERT_WINDOW_MS = 15 * 60 * 1000;
const ADMIN = new Set(['owner', 'admin']);
const EPOCH = '1970-01-01T00:00:00.000Z';

/** Owners and admins who did not switch the Sync failures email off. members: [{ role, notification_prefs, email }]. Pure. */
export function slackAlertRecipients(members) {
  const out = new Set();
  for (const m of members ?? []) {
    if (!m?.email || !ADMIN.has(String(m.role ?? '').toLowerCase())) continue;
    const v = m.notification_prefs && typeof m.notification_prefs === 'object' ? m.notification_prefs.sync_failures : undefined;
    if (v === false || (v && typeof v === 'object' && v.email === false)) continue;
    out.add(m.email);
  }
  return [...out];
}

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

/** Subject, text and html of the owner/admin email. Pure, so the copy can be pinned. */
export function slackTroubleEmail({ problem, workspaceName = null, by = null, jobs = 0, appUrl = 'https://app.useroothq.com' }) {
  const where = workspaceName ? ` in ${workspaceName}` : '';
  const subject = problem === 'disconnected' ? `Slack was disconnected${where}` : `Slack stopped working${where}`;
  const what = problem === 'disconnected'
    ? `The Slack connection${where} was removed${by ? ` by ${by}` : ''}.`
    : `Slack is refusing the connection${where}, so nothing can post to it.`;
  const impact = jobs > 0
    ? `${jobs} job${jobs === 1 ? '' : 's'} post${jobs === 1 ? 's' : ''} to Slack and will fail until it is reconnected.`
    : 'Jobs that post to Slack, and @Root in your channels, stop until it is reconnected.';
  const link = `${appUrl.replace(/\/$/, '')}/company-sources?connect=slack`;
  const text = `${what} ${impact}\n\nReconnect Slack: ${link}\n\nAfter reconnecting, invite @Root to any private channel a job posts to (/invite @Root).\n\nRoot`;
  const html = `<div style="font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;font-size:14px;line-height:1.6;color:#1a1a1a;max-width:520px">`
    + `<p>${esc(what)} ${esc(impact)}</p>`
    + `<p><a href="${esc(link)}" style="display:inline-block;background:#111;color:#fff;text-decoration:none;padding:9px 16px;border-radius:8px;font-weight:600;font-size:13px">Reconnect Slack</a></p>`
    + `<p style="color:#555;font-size:13px">After reconnecting, invite @Root to any private channel a job posts to: <code>/invite @Root</code></p>`
    + `<p style="color:#888;font-size:12px;margin-top:24px">Root</p></div>`;
  return { subject, text, html };
}

/** Is this audit row the removal of a Slack connection? Older rows named only the connection ("Slack 2"). */
const isSlackRemoval = (row) => row?.metadata?.provider_type === 'slack' || /^slack/i.test(String(row?.metadata?.provider ?? ''));

/** The reads and the one write the reporter makes, over Supabase. */
export function slackHealthDb(supabase) {
  return {
    async workspace(id) {
      const { data } = await supabase.from('workspaces').select('id, team_id, name').eq('id', id).maybeSingle();
      return data ?? null;
    },
    /** The newest removal of a Slack connection on the audit trail: its connection id, or null. */
    async lastRemoval(workspaceId) {
      const { data } = await supabase.from('audit_log').select('target_id, metadata, created_at')
        .eq('target_workspace_id', workspaceId).eq('action', 'integration.disconnect').order('created_at', { ascending: false }).limit(20);
      return (data ?? []).find(isSlackRemoval)?.target_id ?? null;
    },
    /** The current Slack connection: { id, last_test_at } or null. */
    async current(workspaceId) {
      const { data } = await supabase.from('workflow_provider_connections').select('id, last_test_at, created_at, workflow_providers!inner(name)')
        .eq('workspace_id', workspaceId).eq('workflow_providers.name', 'slack').order('created_at', { ascending: false }).limit(1);
      return data?.[0] ?? null;
    },
    async members(workspaceId) {
      const { data: rows } = await supabase.from('workspace_members').select('user_id, role, notification_prefs').eq('workspace_id', workspaceId);
      const ids = [...new Set((rows ?? []).map(r => r.user_id).filter(Boolean))];
      if (!ids.length) return [];
      const { data: users } = await supabase.from('users').select('id, email').in('id', ids);
      const emails = new Map((users ?? []).map(u => [u.id, u.email]));
      return (rows ?? []).map(r => ({ ...r, email: emails.get(r.user_id) ?? null }));
    },
    /** Enabled jobs that post to Slack: a Slack step. A retired RevBox job (revbox_id) never runs, so it is not counted. */
    async slackJobs(workspaceId) {
      const { data: routines } = await supabase.from('agent_routines').select('id, steps, revbox_id').eq('workspace_id', workspaceId).eq('enabled', true);
      return (routines ?? []).filter(r => !r.revbox_id && Array.isArray(r.steps) && r.steps.some(s => s?.type === 'slack')).length;
    },
    async userName(userId) {
      if (!userId) return null;
      const { data } = await supabase.from('users').select('name, email').eq('id', userId).maybeSingle();
      return data?.name || data?.email || null;
    },
    /** Reserve the incident: true when this call is the first to claim it (the team_ops_email_log primary key). */
    async reserve(teamId, kind) {
      const { error } = await supabase.from('team_ops_email_log').insert({ team_id: teamId, kind, period_start: EPOCH });
      if (!error) return true;
      if (error.code !== '23505') console.error('[slack-health] reserve failed:', error.message);
      return false;
    },
    /** A connection Slack refuses reads as not working until it is reconnected (OAuth sets it back). */
    async markBroken(connectionId) {
      if (!connectionId) return;
      await supabase.from('workflow_provider_connections').update({ is_verified: false }).eq('id', connectionId);
    },
  };
}

/**
 * -> report({ supabase, workspaceId, problem: 'disconnected' | 'broken', source, error?, connectionId?, actor? })
 *    -> { reported, throttled?, deduped?, recipients? }. Never throws.
 * `source`: what saw it (disconnect_route, account_erasure, workspace_deleted, run, slack_event).
 * `actor`: who removed it ({ user_id?, via }), for the log line and the email.
 */
export function makeSlackTrouble({ send = opsAlert, mail = sendEmail, now = Date.now, windowMs = SLACK_ALERT_WINDOW_MS, log = console.warn, db = null, appUrl = () => process.env.APP_URL || 'https://app.useroothq.com' } = {}) {
  const last = new Map();
  return async function report({ supabase = null, workspaceId, problem, source = 'run', error = null, connectionId = null, actor = null } = {}) {
    try {
      if (!workspaceId || (problem !== 'disconnected' && problem !== 'broken')) return { reported: false };
      const d = db ?? (supabase ? slackHealthDb(supabase) : null);
      if (!d) return { reported: false };
      const pre = `slack:${problem}:${workspaceId}:${connectionId ?? '?'}`;
      const t = now();
      if (connectionId && last.has(pre) && t - last.get(pre) < windowMs) return { reported: false, throttled: true };
      let incident = connectionId;
      if (problem === 'broken') {
        const cur = await d.current(workspaceId);
        if (cur && (!connectionId || cur.id === connectionId)) incident = `${cur.id}@${cur.last_test_at ?? cur.created_at ?? ''}`;
        await d.markBroken(connectionId ?? cur?.id ?? null);
      } else if (!incident) {
        incident = await d.lastRemoval(workspaceId);
      }
      incident = incident ?? 'none';
      const key = `slack:${problem}:${workspaceId}:${incident}`;
      if (last.has(key) && t - last.get(key) < windowMs) return { reported: false, throttled: true };
      last.set(key, t); last.set(pre, t);
      const by = actor?.user_id ? `user=${actor.user_id}` : actor?.via ? `via=${actor.via}` : '-';
      log(`[slack-health] ws=${workspaceId} ${problem} source=${source} error=${error ?? '-'} connection=${incident} by=${by}`);
      const ws = await d.workspace(workspaceId);
      if (!ws?.team_id) return { reported: false };
      if (!(await d.reserve(ws.team_id, `slack_${problem}:${workspaceId}:${incident}`))) return { reported: false, deduped: true };
      const [jobs, members, byName] = await Promise.all([
        d.slackJobs(workspaceId).catch(() => 0), d.members(workspaceId).catch(() => []), d.userName(actor?.user_id).catch(() => null),
      ]);
      void Promise.resolve(send(`Slack ${problem === 'disconnected' ? 'disconnected' : 'stopped working'} for a workspace`,
        `ws=${workspaceId} source=${source} error=${error ?? '-'} connection=${incident} by=${by} slack_jobs=${jobs}`,
        { level: problem === 'broken' || source === 'run' ? 'error' : 'warn', key })).catch(() => {});
      const to = slackAlertRecipients(members);
      if (to.length) {
        const m = slackTroubleEmail({ problem, workspaceName: ws.name ?? null, by: byName, jobs, appUrl: appUrl() });
        await Promise.resolve(mail({ to, subject: m.subject, text: m.text, html: m.html, tag: 'SLACK_HEALTH' })).catch(e => log(`[slack-health] email failed: ${e?.message ?? e}`));
      }
      return { reported: true, recipients: to.length };
    } catch (e) {
      log(`[slack-health] report failed: ${e?.message ?? e}`);
      return { reported: false };
    }
  };
}

export const reportSlackTrouble = makeSlackTrouble();

/**
 * Slack's app_uninstalled / tokens_revoked events (GET-901): every workspace connected to that Slack
 * team is broken now. -> how many were reported. Never throws.
 */
export async function slackLifecycleEvent(supabase, payload, { report = reportSlackTrouble } = {}) {
  try {
    const type = payload?.event?.type;
    if (type !== 'app_uninstalled' && type !== 'tokens_revoked') return 0;
    // tokens_revoked lists the user and bot tokens revoked; only the bot's breaks posting.
    if (type === 'tokens_revoked' && !(payload.event?.tokens?.bot ?? []).length) return 0;
    const teamId = payload.team_id;
    if (!teamId) return 0;
    const { data } = await supabase.from('workflow_provider_connections').select('id, workspace_id, workflow_providers!inner(name)')
      .eq('workflow_providers.name', 'slack').eq('encrypted_credentials->>slack_team_id', teamId);
    let n = 0;
    for (const c of data ?? []) {
      const r = await report({ supabase, workspaceId: c.workspace_id, problem: 'broken', source: 'slack_event', error: type, connectionId: c.id });
      if (r?.reported) n++;
    }
    return n;
  } catch (e) {
    console.warn('[slack-health] lifecycle event failed:', e?.message ?? e);
    return 0;
  }
}

/** A removed connection (lib/audit.mjs recordConnectionRemovals calls this). Slack only. */
export function slackConnectionRemoved({ supabase, workspaceId, connectionId, provider, actor = null, via = null }, { report = reportSlackTrouble } = {}) {
  if (!/^slack/i.test(String(provider ?? ''))) return Promise.resolve({ reported: false });
  return report({ supabase, workspaceId, problem: 'disconnected', source: via ?? 'disconnect', connectionId, actor: actor ? { ...actor, via } : { via } });
}
