// The read of a meeting ran to the end (GET-1174): stamp it read, whatever it found, so the retry
// sweep leaves it alone. Not when nothing was read: a sync files now and reads later, a workspace
// out of credits reads nothing until it has them again, and a read whose model call failed (the
// provider out of credit, down) is no read: the door logs it as an `unavailable` or `unparseable`
// pipeline event, and any such event in the workspace since the read began leaves it unstamped, for
// the sweep to try again.
import { isSyncOnly, stampMeetingRead } from '@useroothq/core';
import { mayReadWorkspace } from '../lib/creditGate.mjs';

export async function readFinished(supabase, workspaceId, { ref, entityId, source, since = null }) {
  if (isSyncOnly() || !entityId || !ref) return;
  const gate = await mayReadWorkspace(workspaceId).catch(() => ({ allowed: true }));
  if (gate?.allowed === false) return;
  if (since) {
    const { data: failed } = await supabase.from('pipeline_events').select('id').eq('workspace_id', workspaceId)
      .in('kind', ['unavailable', 'unparseable']).gte('occurred_at', since).limit(1);
    if (failed?.length) return;
  }
  await stampMeetingRead(supabase, workspaceId, { ref, entityId, source });
}
