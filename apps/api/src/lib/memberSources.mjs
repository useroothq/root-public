// Removing a member disconnects their mail (GET-1359). Taking someone out of a workspace used to delete
// the membership and revoke their keys, and leave their own Gmail, Calendar and note-taker connected:
// their mail kept being read into a workspace they had left. Their PERSONAL sources there (sourceScope:
// mailbox, calendar, note-taker) are disconnected the same way Settings → Integrations does it, the
// Composio side included, and their own-plan runners are removed. Company sources they happened to
// connect (the CRM, Slack) stay: they are the team's.

import { disconnectProvider } from '../providers/connect.mjs';
import { sourceScope } from '../providers/sourceScope.mjs';

/**
 * Disconnect a removed member's personal sources and runners in these workspaces. Never throws for one
 * connection: the rest still go. Returns { disconnected, kept, runners, failed }.
 * `deps.disconnect` is for tests.
 */
export async function disconnectMemberSources(supabase, userId, { workspaceIds, actor = null, deps = {} } = {}) {
  const out = { disconnected: 0, kept: 0, runners: 0, failed: 0 };
  const ids = [...new Set((workspaceIds ?? []).filter(Boolean))];
  if (!userId || !ids.length) return out;
  const disconnect = deps.disconnect ?? disconnectProvider;
  const { data: conns, error } = await supabase.from('workflow_provider_connections')
    .select('id, workspace_id, provider:workflow_providers(name, category)')
    .in('workspace_id', ids).eq('owner_user_id', userId);
  if (error) throw error;
  for (const c of conns ?? []) {
    if (sourceScope(c.provider?.name, c.provider?.category) !== 'personal') { out.kept++; continue; }
    try {
      await disconnect({ supabase, connectionId: c.id, via: 'member_removed', actor });
      out.disconnected++;
    } catch (err) {
      out.failed++;
      console.warn('[MEMBER_REMOVED] disconnect failed:', c.id, err.message);
    }
  }
  const { data: runners, error: rErr } = await supabase.from('own_model_runners').delete()
    .in('workspace_id', ids).eq('user_id', userId).select('id');
  if (rErr) console.warn('[MEMBER_REMOVED] runners:', rErr.message);
  else out.runners = (runners ?? []).length;
  return out;
}
