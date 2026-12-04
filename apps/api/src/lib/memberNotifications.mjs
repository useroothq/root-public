// Member notification emails: the daily digest and account signals (Settings → Notifications).
//
// Same shape as the API-plan alerts (lib/apiNotifications.mjs): the api decides who is due an
// email and RESERVES it in team_ops_email_log (primary key team_id, kind, period_start), the
// worker cron writes and sends it (workers/memberNotificationEmails.mjs).
//
//   daily_digest     kind 'daily_digest:<workspace>:<user>', period_start = the UTC day. Today's
//                    meetings, the follow-ups owed and the accounts to look at: a member's own
//                    book, an owner's or admin's whole workspace. Nothing to say, no email.
//   account_signals  kind 'account_signals:<workspace>', period_start = the UTC hour. The team-
//                    readable signals the signal pass sent on in the hour before it: a member
//                    gets the accounts they own, an owner or admin every account.
//
// Both go to the address the member signed up with (users.email), and only when the member's
// email channel for the key is on. Both are off until the member turns them on in Settings.

import { shownAsSignal, SIGNAL_LABEL } from '@useroothq/core';
import { entityNames, loadWorklist, ownersOf, scopeWorklist } from './worklist.mjs';

export const MEMBER_EMAIL_KEYS = ['daily_digest', 'account_signals'];
const ADMIN_ROLES = new Set(['owner', 'admin']);
const HOUR = 3_600_000;
const LIST_CAP = 8;

/** Does this member want this email? A stored value wins; unset is off. */
export function wantsEmail(prefs, key) {
  const v = prefs && typeof prefs === 'object' ? prefs[key] : undefined;
  if (v && typeof v === 'object') return !!v.email;
  if (typeof v === 'boolean') return v;
  return false;
}

export const isAdmin = (role) => ADMIN_ROLES.has(String(role ?? '').toLowerCase());

export function dayBucket(now = Date.now()) {
  const d = new Date(now);
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate())).toISOString();
}

export function hourBucket(now = Date.now()) {
  return new Date(Math.floor(now / HOUR) * HOUR).toISOString();
}

/** The digest's three lists, capped, or null when all three are empty. Pure. */
export function digestBody(w) {
  const body = {
    meetings: w.meetings.slice(0, LIST_CAP).map((m) => ({ account: m.account, when: m.when })),
    followUps: w.followUps.slice(0, LIST_CAP).map((f) => ({ title: f.title, account: f.account, due: f.due })),
    flags: w.flags.slice(0, LIST_CAP).map((f) => ({ account: f.account, reason: f.reason, entity_id: f.entity_id })),
    totals: { meetings: w.meetings.length, followUps: w.followUps.length, flags: w.flags.length },
  };
  return body.totals.meetings + body.totals.followUps + body.totals.flags ? body : null;
}

/** The signals one member should see: every one for an owner/admin, else the accounts they own. Pure. */
export function signalsFor(member, signals, owners) {
  if (isAdmin(member.role)) return signals;
  return signals.filter((s) => owners.get(s.account_id ?? s.entity_id) === member.user_id);
}

// ── The sweep ───────────────────────────────────────────────────────────────

export async function sweepMemberNotifications(db, { kinds = MEMBER_EMAIL_KEYS, now = Date.now() } = {}) {
  const want = new Set(kinds.filter((k) => MEMBER_EMAIL_KEYS.includes(k)));
  const queued = [];
  for (const ws of await db.workspaces()) {
    try {
      if (want.has('daily_digest')) queued.push(...await sweepDigest(db, ws, now));
      if (want.has('account_signals')) queued.push(...await sweepSignals(db, ws, now));
    } catch (e) {
      console.error('[member-notifications]', ws.id, e?.message);
    }
  }
  return queued;
}

async function sweepDigest(db, ws, now) {
  const members = (await db.members(ws.id)).filter((m) => m.email && wantsEmail(m.notification_prefs, 'daily_digest'));
  if (!members.length) return [];
  const w = await db.worklist(ws.id);
  const out = [];
  for (const m of members) {
    const body = digestBody(scopeWorklist(w, isAdmin(m.role) ? null : m.user_id));
    if (!body) continue;
    if (!(await db.reserve(ws.team_id, `daily_digest:${ws.id}:${m.user_id}`, dayBucket(now)))) continue;
    out.push({ kind: 'daily_digest', to: [m.email], workspace_id: ws.id, workspaceName: ws.name, ...body });
  }
  return out;
}

async function sweepSignals(db, ws, now) {
  const until = hourBucket(now);
  const since = new Date(Date.parse(until) - HOUR).toISOString();
  const signals = (await db.signals(ws.id, since, until)).filter((s) => shownAsSignal(s.kind));
  if (!signals.length) return [];
  const members = (await db.members(ws.id)).filter((m) => m.email && wantsEmail(m.notification_prefs, 'account_signals'));
  if (!members.length) return [];
  // One reservation per workspace and hour: a second sweep of the same hour sends nothing.
  if (!(await db.reserve(ws.team_id, `account_signals:${ws.id}`, since))) return [];

  const ids = [...new Set(signals.map((s) => s.account_id ?? s.entity_id))];
  const [owners, names] = await Promise.all([db.owners(ws.id, ids), db.names(ws.id, ids)]);
  const out = [];
  for (const m of members) {
    const mine = signalsFor(m, signals, owners);
    if (!mine.length) continue;
    out.push({
      kind: 'account_signals', to: [m.email], workspace_id: ws.id, workspaceName: ws.name,
      signals: mine.slice(0, LIST_CAP * 2).map((s) => ({
        account_id: s.account_id ?? s.entity_id, account: names.get(s.account_id ?? s.entity_id) ?? null,
        label: SIGNAL_LABEL[s.kind] ?? s.kind, title: s.title ?? null, text: s.content ?? null,
        quote: s.quote ?? null, said_by: s.speaker ?? null,
      })),
      total: mine.length,
    });
  }
  return out;
}

// ── Supabase-backed data access ─────────────────────────────────────────────

function must({ data, error }, what) {
  if (error) throw new Error(`${what}: ${error.message}`);
  return data ?? [];
}

export function supabaseDb(supabase) {
  return {
    async workspaces() {
      return must(await supabase.from('workspaces').select('id, team_id, name'), 'workspaces');
    },
    async members(workspaceId) {
      const rows = must(await supabase.from('workspace_members')
        .select('user_id, role, notification_prefs').eq('workspace_id', workspaceId), 'members');
      if (!rows.length) return [];
      const users = must(await supabase.from('users').select('id, email').in('id', rows.map((r) => r.user_id)), 'users');
      const email = new Map(users.map((u) => [u.id, u.email]));
      return rows.map((r) => ({ ...r, email: email.get(r.user_id) ?? null }));
    },
    worklist: (workspaceId) => loadWorklist(supabase, workspaceId, { meetingDays: 0 }),
    // Sent on by the signal pass in [since, until), and readable by the whole team (GET-253).
    async signals(workspaceId, since, until) {
      return must(await supabase.from('account_signals')
        .select('id, kind, entity_id, account_id, title, content, quote, speaker, occurred_at')
        .eq('workspace_id', workspaceId).eq('team_readable', true)
        .gte('processed_at', since).lt('processed_at', until)
        .order('occurred_at', { ascending: false }).limit(200), 'signals');
    },
    owners: (workspaceId, ids) => ownersOf(supabase, workspaceId, ids),
    names: (workspaceId, ids) => entityNames(supabase, workspaceId, ids),
    async reserve(teamId, kind, periodStart) {
      const { error } = await supabase.from('team_ops_email_log').insert({ team_id: teamId, kind, period_start: periodStart });
      if (!error) return true;
      if (error.code === '23505') return false; // already sent
      throw new Error(`reserve: ${error.message}`);
    },
  };
}
