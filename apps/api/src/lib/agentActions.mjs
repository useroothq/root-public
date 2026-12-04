// What the agent CHANGED — recorded with the state to put back.
//
// Citations answer "where did that come from". Once an agent can change things rather than
// only read them, that stops being the whole trust question. The other half is: what did it
// do, why, and can I undo it. A product that writes to a workspace and cannot answer that is
// asking for a kind of trust nobody should extend to software.
//
// ── Why this is a short list and not a generic wrapper ──
//
// The obvious design is to log every mutating tool. It is also the wrong one, because a row
// in `agent_actions` renders an Undo button, and an Undo button PROMISES something. Half of
// what the agent writes cannot honestly be reversed: `record` folds an observation into a
// derived claim that other claims now rest on, `train_icp_model` rescores nine hundred
// accounts, `save_note` becomes an input to the next extraction. "Undo" on any of those
// means "put back something that looks like the old value", and the first time a user finds
// out that is what it meant, every other honest thing in the product is worth less.
//
// So the registry holds only actions whose previous state is a clean snapshot and whose
// restore is genuinely the inverse: the workspace's configuration. Those are also, not by
// coincidence, the changes people are actually afraid of — the stage ladder rewritten, the
// ICP replaced, a recurring automation created that nobody remembers agreeing to.
//
// Everything else the agent does still shows in the turn's trace. It just does not claim to
// be reversible.

import { getSupabaseClient, getWorkspaceStages, saveWorkspaceStages, getWorkspacePipelines, saveWorkspacePipelines } from '@useroothq/core';
import { writeIcp } from './icp.mjs';

/**
 * The reversible set.
 *
 * `snapshot` reads the current state; `restore` puts a snapshot back; `describe` names the
 * change the way the operator would. A tool absent from here is simply not recorded — the
 * default is silence, not a half-promise.
 */
const REVERSIBLE = {
  set_workspace_stages: {
    label: 'Changed the pipeline stages',
    snapshot: (supabase, ws) => getWorkspaceStages(supabase, ws),
    restore:  (supabase, ws, before) => saveWorkspaceStages(supabase, ws, before ?? []),
    describe: (before, after) => {
      const b = (before ?? []).map(s => s.label).join(' → ');
      const a = (after ?? []).map(s => s.label).join(' → ');
      return { from: b || 'no stages', to: a || 'no stages' };
    },
  },

  set_workspace_pipelines: {
    label: 'Changed the lifecycle phases',
    snapshot: async (supabase, ws) => (await getWorkspacePipelines(supabase, ws)).pipelines,
    restore:  (supabase, ws, before) => saveWorkspacePipelines(supabase, ws, before ?? []),
    describe: (before, after) => ({
      from: (before ?? []).map(p => p.label).join(' → ') || 'the defaults',
      to:   (after ?? []).map(p => p.label).join(' → ') || 'the defaults',
    }),
  },

  write_icp: {
    label: 'Rewrote the ICP',
    snapshot: async (supabase, ws) => {
      const { data } = await supabase
        .from('foundations').select('body_md')
        .eq('workspace_id', ws).eq('kind', 'icp').maybeSingle();
      return data?.body_md ?? null;
    },
    restore: async (supabase, ws, before) => {
      // Nothing to put back is a real state and a real refusal. The ICP gates onboarding and
      // feeds scoring; deleting it to "undo" a first write would break more than it fixes,
      // and quietly. Say so instead.
      if (!before) throw new Error('There was no ICP before this — undoing would leave the workspace without one.');
      await writeIcp(supabase, ws, { body_md: before, source: 'root' });
    },
    // The ICP is long. The card shows the shape of the change, not two walls of markdown —
    // the full previous text is in before_state for anyone who wants it.
    describe: (before, after) => ({
      from: before ? `${String(before).length} characters` : 'no ICP on file',
      to:   after  ? `${String(after).length} characters`  : 'no ICP on file',
    }),
  },

  schedule_automation: {
    label: 'Created a recurring automation',
    // A creation has no previous state; the inverse is deletion, and that IS clean here
    // because the row did not exist a moment ago. Snapshotting the id it created is what
    // makes the undo precise rather than "delete the newest automation and hope".
    snapshot: async () => null,
    after:    async (_supabase, _ws, output) => (output?.automation_id ? { automation_id: output.automation_id, name: output.name ?? null } : null),
    restore:  async (supabase, ws, _before, after) => {
      if (!after?.automation_id) throw new Error('No automation id was recorded, so this cannot be undone safely.');
      await supabase.from('agent_routines').delete().eq('id', after.automation_id).eq('workspace_id', ws);
    },
    describe: (_before, after) => ({ from: 'no automation', to: after?.name ?? 'a new automation' }),
  },
};

export const isReversible = (tool) => Object.prototype.hasOwnProperty.call(REVERSIBLE, tool);

/**
 * Run a consequential tool and record what it changed.
 *
 * Returns the tool's own output, untouched. Recording must never change what the agent gets
 * back or the agent starts working around the audit trail, and it must never throw: a failed
 * log is a gap in the record, while a failed tool is a broken product. So the write is
 * best-effort and loud in the server log, exactly like `auditLog`.
 */
export async function withAgentAction(tool, run, meta = {}) {
  const spec = REVERSIBLE[tool];
  if (!spec) return run();

  const supabase = meta.supabase ?? getSupabaseClient();
  const { workspaceId } = meta;

  // Snapshot BEFORE. If reading the previous state fails we still run the tool — refusing to
  // change anything because we could not write a log entry would be the audit trail holding
  // the product hostage — but we record that the before-state is unknown rather than null,
  // because "there was nothing" and "we could not read it" are different facts and only one
  // of them is safe to restore.
  let before = null;
  let beforeKnown = true;
  try {
    before = await spec.snapshot(supabase, workspaceId);
  } catch (e) {
    beforeKnown = false;
    console.warn('[agent_actions] snapshot failed for', tool, e?.message);
  }

  const output = await run();

  // A tool that refused did not change anything, so there is nothing to record and nothing
  // to undo. Logging it would fill the list with non-events and teach people to ignore it.
  if (!output || output.error) return output;

  try {
    const after = spec.after
      ? await spec.after(supabase, workspaceId, output)
      : await spec.snapshot(supabase, workspaceId);

    const { from, to } = spec.describe(before, after) ?? {};
    await supabase.from('agent_actions').insert({
      workspace_id:  workspaceId,
      thread_id:     meta.threadId ?? null,
      message_id:    meta.messageId ?? null,
      tool,
      summary:       spec.label,
      reason:        meta.reason ?? null,
      before_state:  beforeKnown ? { value: before, from } : { unknown: true },
      after_state:   { value: after, to },
      actor_user_id: meta.userId ?? null,
    });
  } catch (e) {
    console.warn('[agent_actions] log failed for', tool, e?.message);
  }

  return output;
}

/** The workspace's recent agent actions, newest first. */
export async function listAgentActions(supabase, workspaceId, { limit = 50, messageId = null } = {}) {
  let q = supabase
    .from('agent_actions')
    .select('id, thread_id, message_id, tool, summary, reason, before_state, after_state, actor_user_id, undone_at, created_at')
    .eq('workspace_id', workspaceId)
    .order('created_at', { ascending: false })
    .limit(Math.min(limit, 200));
  if (messageId) q = q.eq('message_id', messageId);
  const { data, error } = await q;
  if (error) throw error;
  return data ?? [];
}

/**
 * Put it back.
 *
 * Marks the row undone only after the restore actually succeeded. The other order — mark,
 * then restore — leaves a row claiming a reversal that never happened, which is the one
 * failure this whole table exists to make impossible.
 */
export async function undoAgentAction(supabase, workspaceId, actionId, userId) {
  const { data: action } = await supabase
    .from('agent_actions')
    .select('id, tool, before_state, after_state, undone_at')
    .eq('id', actionId)
    .eq('workspace_id', workspaceId)
    .maybeSingle();

  if (!action) return { error: 'not_found' };
  if (action.undone_at) return { error: 'already_undone' };

  const spec = REVERSIBLE[action.tool];
  if (!spec) return { error: 'not_reversible' };
  if (action.before_state?.unknown) {
    return { error: 'before_state_unknown', message: 'We could not read the previous state when this ran, so there is nothing safe to restore.' };
  }

  try {
    await spec.restore(supabase, workspaceId, action.before_state?.value ?? null, action.after_state?.value ?? null);
  } catch (e) {
    return { error: 'restore_failed', message: e?.message ?? 'The previous state could not be restored.' };
  }

  await supabase
    .from('agent_actions')
    .update({ undone_at: new Date().toISOString(), undone_by: userId ?? null })
    .eq('id', actionId);

  return { undone: true, tool: action.tool };
}
