// A member's held Slack history (GET-1087): what `root backfill` would read of it, and how much of
// it was read. Read by ownBackfill.mjs and providers/readProgress.mjs.
import { slackHeldConversations } from '@useroothq/core/features';

/** { total, read } of the held conversations: one person's, or one connection's. */
export async function heldSlackCounts(db, { workspaceId, ownerUserId = null, connectionId = null }, { held = slackHeldConversations } = {}) {
  const all = await held(db, { workspaceId, ownerUserId, connectionId });
  return { total: all.length, read: all.filter(c => c.read).length };
}
