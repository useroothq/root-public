import { getInternalEmails, loadOwnDomains, isOwnEmail } from '@useroothq/core';
import { slackIngestionContact, slackIngestionSources, saveSlackIngestionSource } from '@useroothq/core/features';
import { getWorkspaceSlackBot } from './slack.mjs';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
async function slackGet(token, method, params) {
  const response = await fetch(`https://slack.com/api/${method}?${new URLSearchParams(params)}`, {
    headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(8000),
  });
  if (!response.ok) throw new Error('slack_request_failed');
  const out = await response.json();
  if (!out.ok) throw new Error(`slack_${out.error || 'request_failed'}`);
  return out;
}

export async function configureSlackIngestion({ db, workspaceId, userId, channelId, externalAuthors, shareWithWorkspace, identityMode = externalAuthors === undefined ? 'auto' : 'manual',
  getBot = getWorkspaceSlackBot, api = slackGet, preview = false }) {
  if (!/^[CG][A-Z0-9]+$/.test(channelId ?? '')) throw new Error('channel_id_required');
  if (shareWithWorkspace !== true) throw new Error('workspace_sharing_consent_required');
  if (!['manual', 'auto'].includes(identityMode)) throw new Error('invalid_identity_mode');
  if (identityMode === 'auto') externalAuthors = {};
  if (identityMode === 'manual' && (!externalAuthors || Array.isArray(externalAuthors) || typeof externalAuthors !== 'object'
    || !Object.keys(externalAuthors).length || Object.keys(externalAuthors).length > 100)) throw new Error('external_author_mapping_required');
  for (const [id, contactId] of Object.entries(externalAuthors)) {
    if (!/^[UW][A-Z0-9]+$/.test(id) || typeof contactId !== 'string' || !uuid.test(contactId)) throw new Error('invalid_external_author_mapping');
  }
  const bot = await getBot(db, workspaceId);
  if (!bot?.botToken || !bot.teamId || bot.verified === false) throw new Error('slack_not_connected');
  const { channel } = await api(bot.botToken, 'conversations.info', { channel: channelId });
  if (!channel || channel.is_archived || channel.is_im || channel.is_mpim || !channel.is_member) throw new Error('channel_membership_required');
  const requiredHistory = channel.is_private ? 'groups:history' : 'channels:history';
  if (!String(bot.scope ?? '').split(',').includes(requiredHistory)) throw new Error('slack_reconnect_required');
  const internal = new Set(await getInternalEmails(db, workspaceId));
  const ownDomains = await loadOwnDomains(db, workspaceId);
  for (const [id, contactId] of Object.entries(externalAuthors)) {
    const contact = await slackIngestionContact(db, workspaceId, contactId);
    if (!contact) throw new Error('external_contact_not_found_or_internal');
    if (internal.has(contact.email?.trim().toLowerCase()) || isOwnEmail(contact.email, ownDomains)) throw new Error('external_contact_not_found_or_internal');
    const { user } = await api(bot.botToken, 'users.info', { user: id });
    const email = user?.profile?.email?.trim().toLowerCase();
    if (!user || user.is_bot || user.is_app_user || user.deleted || (email && (internal.has(email) || isOwnEmail(email, ownDomains)))) throw new Error('external_author_is_not_external_human');
    if (email && contact.email && email !== contact.email.trim().toLowerCase()) throw new Error('external_author_contact_mismatch');
  }
  if (preview) return { channel: { id: channel.id, name: channel.name, private: !!channel.is_private }, externalAuthors,
    identityMode, mappedAuthors: Object.keys(externalAuthors).length, liveOnly: true, shareWithWorkspace: true };
  const existing = (await slackIngestionSources(db, { workspaceId, teamId: bot.teamId, channelId, enabledOnly: false }))[0];
  return saveSlackIngestionSource(db, { workspace_id: workspaceId, slack_team_id: bot.teamId,
    slack_channel_id: channelId, channel_visibility: channel.is_private ? 'private' : 'public', identity_mode: identityMode, external_authors: externalAuthors, enabled: true,
    enabled_at: existing?.enabled ? existing.enabled_at : new Date().toISOString(), created_by: userId });
}

// Discovery uses the installation's bot grants; no channel history or model calls.
export async function discoverSlackIngestion({ db, workspaceId, channelId, cursor = '', getBot = getWorkspaceSlackBot, api = slackGet }) {
  const bot = await getBot(db, workspaceId);
  if (!bot?.botToken || !bot.teamId || bot.verified === false) throw new Error('slack_not_connected');
  const missingScopes = ['channels:read', 'channels:history', 'users:read', 'users:read.email']
    .filter(scope => !String(bot.scope ?? '').split(',').includes(scope));
  if (missingScopes.length) return { missingScopes, channels: [], members: [], nextCursor: '' };
  const privateMissingScopes = ['groups:read', 'groups:history'].filter(scope => !String(bot.scope ?? '').split(',').includes(scope));
  if (!channelId) {
    const result = await api(bot.botToken, 'conversations.list', { types: String(bot.scope ?? '').split(',').includes('groups:read') ? 'public_channel,private_channel' : 'public_channel', exclude_archived: 'true', limit: '200', cursor });
    return { missingScopes, privateMissingScopes, channels: (result.channels ?? []).filter(c => !c.is_archived && !c.is_im && !c.is_mpim && (!c.is_private || c.is_member))
      .map(c => ({ id: c.id, name: c.name, joined: !!c.is_member, private: !!c.is_private, missingScopes: c.is_private ? privateMissingScopes : [] })), nextCursor: result.response_metadata?.next_cursor ?? '' };
  }
  if (!/^[CG][A-Z0-9]+$/.test(channelId)) throw new Error('channel_id_required');
  const { channel } = await api(bot.botToken, 'conversations.info', { channel: channelId });
  if (!channel || channel.is_archived || channel.is_im || channel.is_mpim || !channel.is_member) throw new Error('channel_membership_required');
  const result = await api(bot.botToken, 'conversations.members', { channel: channelId, limit: '100', cursor });
  const members = [];
  // Sequential requests avoid a burst against Slack's users.info rate limit.
  for (const id of result.members ?? []) {
    const { user } = await api(bot.botToken, 'users.info', { user: id });
    if (user && !user.is_bot && !user.is_app_user && !user.deleted) members.push({ id,
      name: user.real_name || user.profile?.display_name || user.name || id, email: user.profile?.email || null });
  }
  return { missingScopes, members, nextCursor: result.response_metadata?.next_cursor ?? '' };
}
