import { getSupabaseClient, getInternalEmails, loadOwnDomains, isOwnEmail, slackCardBase, slackThreadText, writeThreadCard } from '@useroothq/core';
import { threadCardAsk } from './threadCards.mjs';
import { resolveSlackIdentity, slackIdentityContext, slackIngestionSources, slackIngestionConnection, slackIngestionContact, slackIngestionMessages, slackPersonalConnections,
  claimSlackIngestionRead, finishSlackIngestionRead, invalidateSlackIngestionOutput, slackIngestionReadConversations, isHeldSlackConversation } from '@useroothq/core/features';
import { decrypt } from '../utils/encryption.mjs';
import { mayReadWorkspace } from '../lib/creditGate.mjs';
import { prepareSlackConversation, extractSlackConversation } from '../signals/slack.mjs';
import { refreshAccountHealth } from './healthRefresh.mjs';
import { refreshAccountDealHealth } from './dealHealthRefresh.mjs';
import { apiInternalBase } from '../lib/apiInternal.mjs';
import { isSelfHosted } from '../lib/hosted.mjs';

/**
 * New evidence moves health now, not at the next sweep (GET-976): each account a read touched is
 * rescored through the same code the scheduled jobs run. Scores are computed from each event's own
 * time, so a historical message never reads as fresh activity. A failure leaves it to the sweep.
 */
export async function refreshTouchedAccounts(db, workspaceId, companyIds, { account = refreshAccountHealth, deals = refreshAccountDealHealth } = {}) {
  for (const id of new Set([...companyIds].filter(Boolean))) {
    await account(db, workspaceId, id).catch(e => console.warn(`[SLACK_INGEST] health ${id}: ${e.message}`));
    await deals(db, workspaceId, id).catch(e => console.warn(`[SLACK_INGEST] deal health ${id}: ${e.message}`));
  }
}

export async function slackIngestionApi(token, method, params = {}) {
  const response = await fetch(`https://slack.com/api/${method}?${new URLSearchParams(params)}`, {
    headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(10_000),
  });
  if (response.status === 429) throw new Error(`slack_rate_limited_retry_after_${response.headers.get('retry-after') ?? 'unknown'}`);
  if (!response.ok) throw new Error(`slack_http_${response.status}`);
  const body = await response.json();
  if (!body.ok) throw new Error(`slack_${body.error ?? 'request_failed'}`);
  return body;
}

export async function resolveSlackAuthors({ db, source, messages, token, api = slackIngestionApi, dryRun = false, identity = resolveSlackIdentity, identityContext = slackIdentityContext }) {
  const internalEmails = new Set(await getInternalEmails(db, source.workspace_id));
  const ownDomains = await loadOwnDomains(db, source.workspace_id);
  const context = source.identity_mode === 'auto' ? await identityContext(db, source.workspace_id) : null;
  const authors = new Map();
  const authorIds = new Set(messages.map(m => m.author_id).filter(Boolean));
  const userIds = new Set(authorIds);
  for (const message of messages) for (const match of String(message.body ?? "").matchAll(/<@([UW][A-Z0-9]+)(?:\|[^>]*)?>/g)) userIds.add(match[1]);
  for (const userId of userIds) {
    let user;
    try { ({ user } = await api(token, 'users.info', { user: userId })); } catch (error) {
      if (authorIds.has(userId)) throw error;
      continue; // Unavailable mention metadata must not block its author's message.
    }
    if (context) {
      const resolved = await identity({ db, workspaceId: source.workspace_id, teamId: source.slack_team_id, user, context, dryRun });
      // Research status must not enter the conversation fingerprint: persisting a
      // first match changes its reason, not its evidence or identity.
      if (resolved.side !== 'unknown') authors.set(userId, { side: resolved.side, name: resolved.name,
        ...(resolved.side === 'external' ? { contactId: resolved.contactId, companyId: resolved.companyId } : {}) });
      continue;
    }
    if (!user || user.is_bot || user.is_app_user || user.deleted) continue;
    const email = user.profile?.email?.trim().toLowerCase();
    if (email && (internalEmails.has(email) || isOwnEmail(email, ownDomains))) {
      authors.set(userId, { side: 'internal', name: user.real_name || user.name || userId });
      continue;
    }
    // An admin explicitly maps external authors, including guests and hidden-email
    // Slack Connect members. Not known internal is never interpreted as external.
    const contactId = source.external_authors?.[userId];
    if (!contactId) continue;
    const contact = await slackIngestionContact(db, source.workspace_id, contactId);
    if (!contact?.name) continue;
    if (internalEmails.has(contact.email?.trim().toLowerCase()) || isOwnEmail(contact.email, ownDomains)) continue;
    if (email && contact.email && email !== contact.email.trim().toLowerCase()) continue;
    authors.set(userId, { side: 'external', name: contact.name, contactId, companyId: contact.company_id ?? null });
  }
  return authors;
}

export function assertSlackSourceChannel({ source, channel, scope }) {
  if (!channel || channel.is_archived || channel.is_im || channel.is_mpim || !channel.is_member) throw new Error('slack_channel_membership_required');
  if ((source.channel_visibility ?? 'public') !== (channel.is_private ? 'private' : 'public')) throw new Error('slack_channel_visibility_changed_reconfigure');
  if (!String(scope ?? '').split(',').includes(channel.is_private ? 'groups:history' : 'channels:history')) throw new Error('slack_reconnect_required');
}

/**
 * The token and checks for one source. A channel is read with the workspace bot; a teammate's DM
 * (GET-985) or group DM (GET-1012) with that teammate's own token, only while their connection
 * still owns it and the conversation is still theirs. `group` says it may have more than two people.
 */
export async function slackSourceToken({ db, source, api = slackIngestionApi, personal = slackPersonalConnections, connection: shared = slackIngestionConnection }) {
  if (source.channel_visibility === 'dm') {
    const [connection] = await personal(db, { connectionId: source.connection_id });
    const creds = connection?.encrypted_credentials ?? {};
    if (!connection || connection.owner_user_id !== source.owner_user_id || connection.workspace_id !== source.workspace_id
      || creds.slack_team_id !== source.slack_team_id) throw new Error('slack_personal_connection_unavailable');
    const token = decrypt(creds.user_token);
    if (!token) throw new Error('slack_personal_connection_unavailable');
    const { channel } = await api(token, 'conversations.info', { channel: source.slack_channel_id });
    if (!channel?.is_im && !channel?.is_mpim) throw new Error('slack_dm_unavailable');
    return { token, group: !!channel.is_mpim };
  }
  const connection = await shared(db, source.workspace_id, source.slack_team_id);
  const token = decrypt(connection?.encrypted_credentials?.bot_token);
  if (!token) throw new Error('slack_connection_unavailable');
  const { channel } = await api(token, 'conversations.info', { channel: source.slack_channel_id });
  assertSlackSourceChannel({ source, channel, scope: connection.encrypted_credentials.bot_scope });
  return { token, group: false };
}

/**
 * Does this workspace hold DM history for a backfill (GET-1087)? Self-serve takes its history as a
 * sync and reads it when someone chooses to; Custom reads it as it comes in, as it always has. The
 * same answer the mail sync gets.
 */
export async function historyHeld(db, workspaceId) {
  const { historySyncOnly } = await import('../services/contactHistoryEnricher.mjs');
  return historySyncOnly(db, workspaceId);
}

let running = false;
export async function slackIngestionAllowed(workspaceId) {
  // A self-hosted install is never metered: its own Slack is always read.
  if (isSelfHosted()) return true;
  const base = apiInternalBase();
  const secret = process.env.WORKER_INTERNAL_SECRET;
  if (!base || !secret) throw new Error('slack_ingestion_internal_access_not_configured');
  const response = await fetch(`${base}/internal/credits/slack-ingestion-allowed?workspaceId=${encodeURIComponent(workspaceId)}`, {
    headers: { 'X-Internal-Secret': secret }, signal: AbortSignal.timeout(5000),
  });
  if (!response.ok) throw new Error('slack_ingestion_access_check_failed');
  return (await response.json()).allowed === true;
}

/** A Slack conversation's card, with its summary and tags (GET-1813). -> 'read' | 'failed' | 'empty' */
export async function writeSlackCard(db, workspaceId, prepared, ownerUserId = null, { ask = threadCardAsk } = {}) {
  const card = slackCardBase({ ref: prepared.sourceBase, evidence: prepared.evidence, ownerUserId });
  if (!card) return 'empty';
  const { data: ws } = await db.from('workspaces').select('name').eq('id', workspaceId).maybeSingle();
  return writeThreadCard(db, workspaceId, card, { text: slackThreadText(prepared.evidence), ask: (p) => ask(p, workspaceId), company: ws?.name ?? null });
}

export async function runSlackIngestion({ db = getSupabaseClient(), sourceId = null, preview = false,
  api = slackIngestionApi, extract = extractSlackConversation, allowed = slackIngestionAllowed, now = Date.now(),
  refreshHealth = refreshTouchedAccounts, sourceToken = slackSourceToken, held = historyHeld,
  authorsOf = resolveSlackAuthors, mayRead = mayReadWorkspace, writeCard = writeSlackCard } = {}) {
  if (running) return [];
  running = true;
  const results = [];
  try {
    for (const source of await slackIngestionSources(db)) {
      if (sourceId && source.id !== sourceId) continue;
      try {
        if (!await allowed(source.workspace_id)) throw new Error('slack_ingestion_not_in_plan');
        const { token, group } = await sourceToken({ db, source, api });
        const owner = source.channel_visibility === 'dm' ? { userId: source.owner_user_id, group } : null;
        // A DM's history from before it was set up waits for a backfill on self-serve (GET-1087).
        const holding = !preview && owner ? await held(db, source.workspace_id) : false;
        const messages = await slackIngestionMessages(db, source.id);
        if (!messages.length) continue;
        const authors = await authorsOf({ db, source, messages, token, api, dryRun: preview });
        const groups = new Map();
        for (const message of messages) {
          if (!groups.has(message.conversation_id)) groups.set(message.conversation_id, []);
          groups.get(message.conversation_id).push(message);
        }
        // A root moved into a thread can leave its former hourly segment empty.
        // Reconcile its previous output too, rather than leaving orphan findings.
        for (const id of await slackIngestionReadConversations(db, source.id)) if (!groups.has(id)) groups.set(id, []);
        const touched = new Set();
        for (const [conversationId, group] of groups) {
          // A quiet window prevents one model pass per keystroke/thread reply.
          if (!preview && group.some(m => now - Date.parse(m.received_at) < 60_000)) continue;
          if (holding && isHeldSlackConversation(group, source)) continue;
          const prepared = prepareSlackConversation({ source, messages: group, authors, conversationId });
          if (preview) {
            results.push({ sourceId: source.id, conversationId, messages: group.length,
              externalMessages: prepared.external.length, authors: [...authors], fingerprint: prepared.fingerprint });
            continue;
          }
          if (!(await mayRead(source.workspace_id)).allowed) continue;
          if (!await claimSlackIngestionRead(db, source.id, conversationId, prepared.fingerprint)) continue;
          try {
            await invalidateSlackIngestionOutput(db, source.workspace_id, prepared.sourceBase, prepared.sourceRef);
            const out = await extract({ supabase: db, source, messages: group, authors, conversationId, ...(owner ? { owner } : {}) });
            await finishSlackIngestionRead(db, source.id, conversationId, prepared.fingerprint);
            // Its card, read now: the quiet window above already let it settle (GET-1813).
            await writeCard(db, source.workspace_id, prepared, owner?.userId ?? null)
              .catch((error) => console.warn(`[SLACK_INGEST] card ${prepared.sourceBase}: ${error.message}`));
            for (const m of prepared.external) touched.add(m.companyId);
            results.push({ sourceId: source.id, conversationId, facts: out.facts.length, skipped: out.skipped ?? null });
          } catch (error) {
            await finishSlackIngestionRead(db, source.id, conversationId, prepared.fingerprint, error);
            throw error;
          }
        }
        if (touched.size) await refreshHealth(db, source.workspace_id, touched);
      } catch (error) {
        console.warn(`[SLACK_INGEST] source=${source.id}: ${error.message}`);
        results.push({ sourceId: source.id, error: error.message });
      }
    }
    return results;
  } finally { running = false; }
}
