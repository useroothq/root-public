// Data that is due to be deleted (GET-1455), LIST ONLY. Since GET-1869 nothing is ever due: an
// ended trial or plan drops to Free and keeps its data, so dataDeletionDue is always false. Once a day this lists every workspace whose
// team is blocked (a lapsed trial, or a canceled plan past its 7 more days) and whose 30 days after
// the block are up. It deletes nothing: real deletion, with an email a few days before, is a separate
// change Bennet turns on. Self-host never runs it.
import { dataDeletionAt, dataDeletionDue } from '@useroothq/core';

/** -> [{ teamId, workspaces: [{ id, name }], reason, deleteAfter }] for every team due now. */
export async function listDueForDeletion(sb, now = Date.now()) {
  const { data: subs, error } = await sb.from('subscriptions')
    .select('team_id, status, plan_id, trial_ends_at, current_period_end, stripe_subscription_id, is_comp')
    .in('status', ['canceled', 'trialing']);
  if (error) throw new Error(error.message);
  const due = [];
  for (const sub of subs ?? []) {
    if (!dataDeletionDue(sub, now)) continue;
    const { data: ws } = await sb.from('workspaces').select('id, name').eq('team_id', sub.team_id);
    due.push({ teamId: sub.team_id, workspaces: ws ?? [], reason: sub.status === 'trialing' ? 'trial_ended' : 'plan_ended',
      deleteAfter: dataDeletionAt(sub, now) });
  }
  return due;
}

export async function logDueForDeletion(sb, now = Date.now()) {
  const due = await listDueForDeletion(sb, now);
  for (const d of due) {
    console.log(`[DATA_DELETION_DUE] team ${d.teamId} (${d.reason}, due ${d.deleteAfter}): ${d.workspaces.map((w) => `${w.name ?? '?'} ${w.id}`).join(', ') || 'no workspaces'}`);
  }
  console.log(`[DATA_DELETION_DUE] ${due.length} team(s) due. List only: nothing was deleted.`);
  return due;
}
