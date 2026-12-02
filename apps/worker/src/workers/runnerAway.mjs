// A runner away for a day (GET-1303). In own-plan reading nothing reads a person's new calls and
// email but their runner (GET-1289), so when it has not checked in for 24 hours they get one email:
// what's waiting, and how to bring it back. One per away stretch: a heartbeat after the email
// re-arms it for the next time.

import { getSupabaseClient, sendEmail, readingOf } from '@useroothq/core';

export const AWAY_MS = 24 * 3_600_000;
/** Past this, a runner is a machine long gone, not a reading that stopped: no email. */
export const FORGOTTEN_MS = 30 * 86_400_000;
const RUNNER_COMMAND = 'npx @useroothq/cli@latest runner install';

/**
 * The runners whose person should hear about it: per person, the newest runner (another machine
 * still checking in means reading goes on), away a day, not yet emailed for this stretch. Pure.
 */
export function awayToNotify(runners, now = Date.now()) {
  const newest = new Map();
  for (const r of runners ?? []) {
    const key = `${r.workspace_id}:${r.user_id}`;
    const had = newest.get(key);
    if (!had || Date.parse(r.last_seen_at) > Date.parse(had.last_seen_at)) newest.set(key, r);
  }
  return [...newest.values()].filter((r) => {
    const seen = Date.parse(r.last_seen_at);
    if (!Number.isFinite(seen) || now - seen < AWAY_MS || now - seen > FORGOTTEN_MS) return false;
    const told = r.away_notified_at ? Date.parse(r.away_notified_at) : NaN;
    return !(Number.isFinite(told) && told >= seen);
  });
}

/** The email. Pure. */
export function awayEmail(runner, { appUrl = '' } = {}) {
  const since = new Date(runner.last_seen_at).toUTCString().replace(/:\d\d GMT$/, ' UTC');
  const link = appUrl ? `${appUrl.replace(/\/$/, '')}/settings?section=ai-subscription` : null;
  return {
    subject: 'Your reading is waiting',
    text: [
      `Your runner on ${runner.host} hasn't checked in since ${since}.`,
      'Your new calls and email wait unread until it does. Nothing is lost.',
      '',
      'Open that computer, or run this where you want reading to happen:',
      RUNNER_COMMAND,
      ...(link ? ['', `See it in Settings: ${link}`] : []),
    ].join('\n'),
  };
}

export async function runRunnerAway({ supabase = getSupabaseClient(), send = sendEmail, now = Date.now, appUrl = process.env.APP_URL ?? '' } = {}) {
  const { data: runners, error } = await supabase.from('own_model_runners')
    .select('id, workspace_id, user_id, host, last_seen_at, away_notified_at').limit(5000);
  if (error) throw error;
  const due = awayToNotify(runners, now());
  if (!due.length) return { emailed: 0 };
  // Only where reading waits on the runners: a hosted workspace reads on its own.
  const { data: wss } = await supabase.from('workspaces').select('id, reading').in('id', [...new Set(due.map((r) => r.workspace_id))]);
  const ownPlan = new Set((wss ?? []).filter((w) => readingOf(w.reading).mode === 'own_plan').map((w) => w.id));
  let emailed = 0;
  for (const r of due.filter((x) => ownPlan.has(x.workspace_id))) {
    const { data: user } = await supabase.from('users').select('email').eq('id', r.user_id).maybeSingle();
    const res = await send({ to: user?.email ?? null, tag: 'RUNNER_AWAY', ...awayEmail(r, { appUrl }) });
    // Not sent for good (no address) counts as told too, so it isn't tried every hour.
    if (res?.sent || res?.reason === 'no_recipient') {
      await supabase.from('own_model_runners').update({ away_notified_at: new Date(now()).toISOString() }).eq('id', r.id);
      if (res?.sent) emailed++;
    }
  }
  return { emailed };
}
