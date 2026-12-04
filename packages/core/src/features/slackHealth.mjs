// What a failed Slack post means (GET-901): the connection (alert the workspace and ops, reconnect)
// or the channel (invite the bot, pick another). Pure. The API's automation Slack step reads it.

// The Slack Web API errors that mean the connection itself no longer works: a reconnect is the fix.
export const SLACK_CONNECTION_ERRORS = new Set([
  'invalid_auth', 'account_inactive', 'token_revoked', 'not_authed', 'missing_scope', 'token_expired',
  'app_uninstalled', 'tokens_revoked', 'team_access_not_granted', 'org_login_required', 'ekm_access_denied',
]);

/**
 * What a Slack failure means. Takes a step reason ('slack_invalid_auth'), Slack's own error
 * ('not_in_channel'), or the words an older step log kept ("Slack isn't connected").
 * -> { kind: 'disconnected' | 'broken' | 'not_in_channel' | 'channel_not_found' | 'archived' | 'other', connection, error } | null
 * `connection`: the connection is the problem (alert the workspace and ops), not the channel.
 */
export function classifySlackFailure(reason) {
  const r = String(reason ?? '').trim();
  if (!r) return null;
  const code = r.replace(/^slack_/, '');
  if (code === 'not_connected') return { kind: 'disconnected', connection: true, error: 'not_connected' };
  if (SLACK_CONNECTION_ERRORS.has(code)) return { kind: 'broken', connection: true, error: code };
  if (code === 'not_in_channel') return { kind: 'not_in_channel', connection: false, error: code };
  if (code === 'channel_not_found') return { kind: 'channel_not_found', connection: false, error: code };
  if (code === 'is_archived') return { kind: 'archived', connection: false, error: code };
  // The words a step log kept before it kept the reason (automationRun REASON_TEXT, older wording too).
  if (/isn't connected|not connected/i.test(r)) return { kind: 'disconnected', connection: true, error: 'not_connected' };
  if (/connection expired|missing a permission|stopped working|revoked|uninstalled/i.test(r)) return { kind: 'broken', connection: true, error: null };
  if (/isn't in that channel|not in that channel/i.test(r)) return { kind: 'not_in_channel', connection: false, error: 'not_in_channel' };
  if (/can't see that channel|can't find that channel|invite the root app/i.test(r)) return { kind: 'channel_not_found', connection: false, error: 'channel_not_found' };
  if (/archived/i.test(r)) return { kind: 'archived', connection: false, error: 'is_archived' };
  return { kind: 'other', connection: false, error: null };
}
