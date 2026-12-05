// API-plan notifications (GET-635): webhook failures and credits running low.
//
// Same shape as the ops-limit emails (routes/opsEmails.mjs): the api decides WHO is due an
// alert and RESERVES the send in team_ops_email_log, the worker cron does the sending. The log's
// primary key (team_id, kind, period_start) is the de-duplication, so no new table or column:
//
//   webhook_failures  kind 'webhook_failures:<subscription id>', period_start = the UTC day.
//                     Plus a lookback: never within 24h of the last alert for that subscription,
//                     and only again if it has failed since that alert.
//   credits_low       kind 'api_credits_low', period_start = the billing period's start. Data credits
//                     are counted per team (creditsAlertView in lib/meters.mjs, GET-1447), so this
//                     is once per billing period per team. Never usage dollars: that is usage_low.
//   conversations_low kinds 'conversations_80' and 'conversations_100', period_start = the billing
//                     month's start (the trial's start on a trial), GET-1799: once when this month's
//                     conversations reach 80% of the allowance, once when reading pauses at 100%.
//                     Read through db.conversations (teamConversationsForAlert); null where nothing
//                     is limited (Managed, Enterprise, self-host, billing off). Never dollars: the
//                     usage meter is a hidden ceiling since GET-1795 (it replaced usage_low).
//
// Who gets them: the members of the workspace, read from workspace_members.notification_prefs.
// A member who never set the key gets webhook failures when they are an owner or admin,
// conversations running low when they are an owner, and credits running low whatever their role; a member who set it gets what they set. The API plan has no in-app inbox, so email is the channel, and a
// row reads as on when either stored channel is (the same rule the Settings switch shows).
//
// Only metered plans (every level and the trial; not Enterprise) are alerted (GET-1446).
// Delivery itself is never touched: the webhook check reads webhook_deliveries/outbound_events
// after the fact, on a schedule, so it cannot slow or fail a delivery.

import { getPlanFromSubscription, planIsLive } from './plans.mjs';
import { teamCreditsAlertView, teamConversationsForAlert } from './meters.mjs';

export const API_ALERT_KEYS = ['webhook_failures', 'conversations_low', 'credits_low'];

export const WEBHOOK_FAILURE_THRESHOLD = 3;
export const WEBHOOK_ALERT_COOLDOWN_MS = 24 * 60 * 60 * 1000;
export const CREDITS_LOW_PCT = 80;

const ADMIN_ROLES = new Set(['owner', 'admin']);
/** Alerts on for every member who never set them, not just owners and admins. */
const ON_FOR_EVERYONE = new Set(['credits_low']);
/** Alerts on, when never set, for the workspace's owners only: the plan is theirs to change. */
const OWNERS_ONLY = new Set(['conversations_low']);
const BATCH = 100; // PostgREST .in() stays well under the URL limit at this size

// ── The preference model ────────────────────────────────────────────────────

/** Does this member want this alert? Stored value wins; unset means on for owners/admins (credits: everyone). */
export function wantsAlert(prefs, key, role) {
  const v = prefs && typeof prefs === 'object' ? prefs[key] : undefined;
  if (v && typeof v === 'object') return !!(v.email || v.app);
  if (typeof v === 'boolean') return v;
  const r = String(role ?? '').toLowerCase();
  if (OWNERS_ONLY.has(key)) return r === 'owner' || r === 'founder';
  return ON_FOR_EVERYONE.has(key) || ADMIN_ROLES.has(r);
}

/** Unique emails of the members who want `key`. members: [{ role, notification_prefs, email }] */
export function alertRecipients(members, key) {
  const out = new Set();
  for (const m of members ?? []) {
    if (!m?.email) continue;
    if (wantsAlert(m.notification_prefs, key, m.role)) out.add(m.email);
  }
  return [...out];
}

// ── The thresholds ──────────────────────────────────────────────────────────

/** Failed attempts in a row, counting back from the newest. attempts: newest first. */
export function consecutiveFailures(attempts) {
  let n = 0;
  for (const a of attempts ?? []) {
    if (a?.ok) break;
    n++;
  }
  return n;
}

/** Three failures in a row, or an event the outbox gave up on. */
export function webhookAlertDue({ attempts, deadLettered = false }) {
  return deadLettered || consecutiveFailures(attempts) >= WEBHOOK_FAILURE_THRESHOLD;
}

/**
 * The 24h rule. No earlier alert → due. An earlier one → only once 24h have passed AND the
 * endpoint has failed again since it (a subscription that failed once, a day ago, and has had no
 * traffic since is not news twice).
 */
export function webhookCooldownClear({ lastAlertAt, lastFailureAt, now = Date.now() }) {
  if (!lastAlertAt) return true;
  const last = Date.parse(lastAlertAt);
  if (Number.isNaN(last)) return true;
  if (now - last < WEBHOOK_ALERT_COOLDOWN_MS) return false;
  return !!lastFailureAt && Date.parse(lastFailureAt) > last;
}

/**
 * 80% of a real data-credits allowance and not yet over it. A view in 'warn' state is skipped (kept
 * for any caller still passing a meter the ops 90% email covers); creditsAlertView never says
 * 'warn', since no ops email covers credits. Unlimited plans never warn.
 */
export function creditsLowDue(credits) {
  if (!credits || credits.unlimited) return false;
  if (!(Number(credits.included) > 0)) return false;
  if (credits.state === 'warn') return false;
  const pct = Number(credits.percentUsed) || 0;
  return pct >= CREDITS_LOW_PCT && pct < 100;
}

/** The two moments a team hears about its conversations (GET-1799): 80%, and the pause at 100%. */
export const CONVERSATIONS_LOW_PCT = 80;

/**
 * Which conversations alert is due: 100 once reading has paused, 80 from 80% of the allowance,
 * else null. view: teamConversationsForAlert's { included, used, paused }.
 */
export function conversationsAlertDue(view) {
  if (!view || !(Number(view.included) > 0)) return null;
  const used = Number(view.used) || 0;
  if (view.paused || used >= view.included) return 100;
  return used / view.included * 100 >= CONVERSATIONS_LOW_PCT ? 80 : null;
}

/** Start of the UTC day — the webhook alert's period_start. */
export function dayBucket(now = Date.now()) {
  const d = new Date(now);
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate())).toISOString();
}

// ── The sweep ───────────────────────────────────────────────────────────────

/**
 * Work out every alert due now and reserve it. Returns the queue the worker sends from.
 * `db` is the data access (supabaseDb below in production, a fake in the tests).
 */
export async function sweepApiNotifications(db, { kinds = API_ALERT_KEYS, now = Date.now() } = {}) {
  const want = new Set(kinds.filter((k) => API_ALERT_KEYS.includes(k)));
  const queued = [];
  if (want.has('webhook_failures')) {
    try { queued.push(...await sweepWebhooks(db, now)); }
    catch (e) { console.error('[api-notifications] webhooks:', e?.message); }
  }
  if (want.has('credits_low') || want.has('conversations_low')) {
    try { queued.push(...await sweepBalances(db, want)); }
    catch (e) { console.error('[api-notifications] balances:', e?.message); }
  }
  return queued;
}

/**
 * Walks the API plan's active subscriptions and reads each one's last few attempts (and its
 * newest dead letter in the window): bounded by the number of subscriptions, not by how many
 * failed rows exist across every plan.
 */
async function sweepWebhooks(db, now) {
  const since = new Date(now - WEBHOOK_ALERT_COOLDOWN_MS).toISOString();
  const apiTeams = (await db.allSubscriptions())
    .filter(({ sub }) => !!getPlanFromSubscription(sub)?.metered)
    .map((t) => t.team_id);
  if (!apiTeams.length) return [];
  const workspaces = await db.workspacesByTeams(apiTeams);
  if (!workspaces.size) return [];
  const subs = (await db.activeSubscriptions([...workspaces.keys()])).filter((s) => s.active);
  const out = [];

  for (const s of subs) {
    const ws = workspaces.get(s.workspace_id);
    if (!ws) continue;

    const [attempts, deadAt] = await Promise.all([
      db.recentAttempts(s.id, WEBHOOK_FAILURE_THRESHOLD),
      db.lastDeadLetter(s.id, since),
    ]);
    if (!webhookAlertDue({ attempts, deadLettered: !!deadAt })) continue;

    // Only news while it is failing now: the newest failure must fall inside the window.
    const failedAt = attempts.find((a) => !a.ok)?.created_at ?? null;
    const lastFailureAt = [failedAt, deadAt].filter(Boolean).sort().at(-1) ?? null;
    if (!lastFailureAt || lastFailureAt < since) continue;

    const kind = `webhook_failures:${s.id}`;
    const lastAlertAt = await db.lastAlert(ws.team_id, kind);
    if (!webhookCooldownClear({ lastAlertAt, lastFailureAt, now })) continue;

    const to = alertRecipients(await db.members([s.workspace_id]), 'webhook_failures');
    if (!to.length) continue;
    if (!(await db.reserve(ws.team_id, kind, dayBucket(now)))) continue;

    const last = attempts[0] ?? null;
    out.push({
      kind: 'webhook_failures', to, workspace_id: s.workspace_id, workspaceName: ws.name,
      subscriptionName: s.name, url: s.url ?? (s.github_repo ? `github.com/${s.github_repo}` : null),
      failures: consecutiveFailures(attempts), deadLettered: !!deadAt,
      lastStatus: last?.status_code ?? null, lastError: last?.error ?? null,
    });
  }
  return out;
}

/** The balance alerts: conversations (GET-1799), once per threshold per billing month per team, and credits. */
async function sweepBalances(db, want) {
  const out = [];
  for (const { team_id: teamId, sub } of await db.allSubscriptions()) {
    // Paying and on the API plan. An unpaid team has an allowance of zero (GET-554).
    if (!planIsLive(sub) || !getPlanFromSubscription(sub)?.metered) continue;
    let workspaces = null;
    const recipients = async (key) => {
      workspaces ??= await db.teamWorkspaces(teamId);
      return workspaces.length ? alertRecipients(await db.members(workspaces.map((w) => w.id)), key) : [];
    };

    if (want.has('conversations_low') && db.conversations) {
      let view = null;
      try { view = await db.conversations(teamId, sub); }
      catch (e) { console.error('[api-notifications] conversations failed for team', teamId, e?.message); }
      const threshold = conversationsAlertDue(view);
      if (threshold) {
        const to = await recipients('conversations_low');
        // One send per threshold per month, reserved in team_ops_email_log. A team that went past 80%
        // and paused between two sweeps hears only about the pause, so the 80 is reserved with it.
        if (to.length && await db.reserve(teamId, `conversations_${threshold}`, view.periodStart)) {
          if (threshold === 100) await db.reserve(teamId, 'conversations_80', view.periodStart);
          out.push({ kind: 'conversations_low', threshold, to, team_id: teamId, used: view.used, included: view.included, resetsAt: view.resetsAt });
        }
      }
    }

    if (want.has('credits_low')) {
      let credits;
      try { credits = await db.credits(teamId, sub); }
      catch (e) { console.error('[api-notifications] credits failed for team', teamId, e?.message); continue; }
      if (!creditsLowDue(credits)) continue;
      const to = await recipients('credits_low');
      if (!to.length) continue;
      if (!(await db.reserve(teamId, 'api_credits_low', credits.periodStart))) continue;
      out.push({
        kind: 'credits_low', to, team_id: teamId,
        used: credits.used, included: credits.included, percentUsed: credits.percentUsed,
      });
    }
  }
  return out;
}

// ── Supabase-backed data access ─────────────────────────────────────────────

function chunks(arr) {
  const out = [];
  for (let i = 0; i < arr.length; i += BATCH) out.push(arr.slice(i, i + BATCH));
  return out;
}

function must({ data, error }, what) {
  if (error) throw new Error(`${what}: ${error.message}`);
  return data ?? [];
}

export function supabaseDb(supabase) {
  return {
    async workspacesByTeams(teamIds) {
      const map = new Map();
      for (const c of chunks(teamIds)) {
        for (const w of must(await supabase.from('workspaces').select('id, team_id, name').in('team_id', c), 'workspaces by team')) {
          map.set(w.id, w);
        }
      }
      return map;
    },
    async activeSubscriptions(workspaceIds) {
      const out = [];
      for (const c of chunks(workspaceIds)) {
        out.push(...must(await supabase.from('trigger_subscriptions')
          .select('id, workspace_id, name, url, github_repo, active').eq('active', true).in('workspace_id', c), 'subscriptions'));
      }
      return out;
    },
    // The newest dead letter since `since`, or null. A dead letter for an inactive subscription is
    // the subscription being switched off, not the endpoint failing.
    async lastDeadLetter(subscriptionId, since) {
      const rows = must(await supabase.from('outbound_events')
        .select('dead_lettered_at').eq('subscription_id', subscriptionId).gte('dead_lettered_at', since)
        .or('last_error.is.null,last_error.neq.subscription_inactive')
        .order('dead_lettered_at', { ascending: false }).limit(1), 'dead letters');
      return rows[0]?.dead_lettered_at ?? null;
    },
    async recentAttempts(subscriptionId, n) {
      return must(await supabase.from('webhook_deliveries')
        .select('ok, status_code, error, created_at').eq('subscription_id', subscriptionId)
        .order('created_at', { ascending: false }).limit(n), 'recent attempts');
    },
    async teamWorkspaces(teamId) {
      return must(await supabase.from('workspaces').select('id, team_id, name').eq('team_id', teamId), 'team workspaces');
    },
    async allSubscriptions() {
      return must(await supabase.from('subscriptions').select('*'), 'subscriptions')
        .map((sub) => ({ team_id: sub.team_id, sub }));
    },
    async members(workspaceIds) {
      const rows = [];
      for (const c of chunks(workspaceIds)) {
        rows.push(...must(await supabase.from('workspace_members')
          .select('workspace_id, user_id, role, notification_prefs').in('workspace_id', c), 'members'));
      }
      const userIds = [...new Set(rows.map((r) => r.user_id))];
      const emails = new Map();
      for (const c of chunks(userIds)) {
        for (const u of must(await supabase.from('users').select('id, email').in('id', c), 'users')) emails.set(u.id, u.email);
      }
      return rows.map((r) => ({ ...r, email: emails.get(r.user_id) ?? null }));
    },
    async lastAlert(teamId, kind) {
      const rows = must(await supabase.from('team_ops_email_log').select('sent_at')
        .eq('team_id', teamId).eq('kind', kind).order('sent_at', { ascending: false }).limit(1), 'alert log');
      return rows[0]?.sent_at ?? null;
    },
    async reserve(teamId, kind, periodStart) {
      const { error } = await supabase.from('team_ops_email_log').insert({ team_id: teamId, kind, period_start: periodStart });
      if (!error) return true;
      if (error.code !== '23505') console.error('[api-notifications] reserve failed:', error.message);
      return false;
    },
    credits(teamId, sub) {
      // The data-credits meter (GET-1447): credits_low follows data credits, never usage dollars.
      return teamCreditsAlertView(supabase, teamId, sub);
    },
    // The conversations meter for the conversations_low alert (GET-1799): { included, used, paused,
    // periodStart, resetsAt }, null where nothing is limited.
    conversations(teamId, sub) {
      return teamConversationsForAlert(supabase, teamId, sub);
    },
  };
}
