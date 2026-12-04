// A person's held Slack history, read in their backfill (GET-1087).
//
// On a self-serve workspace a member's DM history is copied in when Slack connects and then waits
// (isHeldSlackConversation): the live reader takes only what arrives after. This reads what waited,
// through the same read as live Slack and the same claim ledger, so the two can never read one
// conversation twice. Inside `root backfill` every model call goes to the person's own plan and the
// read marker says so, so it costs no credits.
import { slackHeldConversations, claimSlackIngestionRead, finishSlackIngestionRead, invalidateSlackIngestionOutput } from '@useroothq/core/features';
import { prepareSlackConversation, extractSlackConversation } from '../signals/slack.mjs';
import { slackIngestionApi, slackSourceToken, resolveSlackAuthors, refreshTouchedAccounts } from './slackIngestion.mjs';

/** How far a held read is: { total, done, read, failed }. Unread held conversations only. */
export async function readHeldSlack(db, { workspaceId, ownerUserId, onProgress = () => {} }, {
  held = slackHeldConversations, extract = extractSlackConversation, sourceToken = slackSourceToken,
  authorsOf = resolveSlackAuthors, api = slackIngestionApi, refreshHealth = refreshTouchedAccounts,
} = {}) {
  const todo = (await held(db, { workspaceId, ownerUserId })).filter(c => !c.read);
  const stats = { total: todo.length, done: 0, read: 0, failed: 0 };
  if (!todo.length) return stats;
  await onProgress({ ...stats });
  const bySource = new Map();
  for (const c of todo) {
    if (!bySource.has(c.source.id)) bySource.set(c.source.id, []);
    bySource.get(c.source.id).push(c);
  }
  const touched = new Set();
  for (const conversations of bySource.values()) {
    const { source } = conversations[0];
    let token, group, authors;
    try {
      ({ token, group } = await sourceToken({ db, source, api }));
      authors = await authorsOf({ db, source, messages: conversations.flatMap(c => c.messages), token, api });
    } catch (error) {
      // A DM that is gone, or a connection that was removed: its conversations stay held.
      console.warn(`[SLACK_BACKFILL] source=${source.id}: ${error.message}`);
      stats.failed += conversations.length;
      stats.done += conversations.length;
      await onProgress({ ...stats });
      continue;
    }
    for (const { conversationId, messages } of conversations) {
      const prepared = prepareSlackConversation({ source, messages, authors, conversationId });
      if (await claimSlackIngestionRead(db, source.id, conversationId, prepared.fingerprint)) {
        try {
          await invalidateSlackIngestionOutput(db, source.workspace_id, prepared.sourceBase, prepared.sourceRef);
          await extract({ supabase: db, source, messages, authors, conversationId, owner: { userId: source.owner_user_id, group } });
          await finishSlackIngestionRead(db, source.id, conversationId, prepared.fingerprint);
          for (const m of prepared.external) touched.add(m.companyId);
          stats.read++;
        } catch (error) {
          await finishSlackIngestionRead(db, source.id, conversationId, prepared.fingerprint, error);
          // The person's plan is gone or away: stop, as the email read does. The rest stays held.
          if (error?.name === 'ModelUnavailableError') throw error;
          console.warn(`[SLACK_BACKFILL] ${source.id}/${conversationId}: ${error.message}`);
          stats.failed++;
        }
      }
      stats.done++;
      await onProgress({ ...stats });
    }
  }
  if (touched.size) await refreshHealth(db, workspaceId, touched);
  return stats;
}

