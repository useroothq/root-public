// Slack ingestion storage. Only the API/worker service role can access the inbox.
export async function slackIngestionSources(db, { workspaceId = null, teamId = null, channelId = null, enabledOnly = true } = {}) {
  let q = db.from('slack_ingestion_sources').select('*');
  if (workspaceId) q = q.eq('workspace_id', workspaceId);
  if (teamId) q = q.eq('slack_team_id', teamId);
  if (channelId) q = q.eq('slack_channel_id', channelId);
  if (enabledOnly) q = q.eq('enabled', true);
  const { data, error } = await q;
  // Rolling deploy: old databases have no opt-in sources yet.
  if (error?.code === '42P01' || error?.code === 'PGRST205') return [];
  if (error) throw error;
  return data ?? [];
}

export async function saveSlackIngestionSource(db, source) {
  const { data, error } = await db.from('slack_ingestion_sources').upsert(source,
    { onConflict: 'workspace_id,slack_team_id,slack_channel_id' }).select('*').single();
  if (error) throw error;
  return data;
}

export async function disableSlackIngestionSource(db, workspaceId, id) {
  // Never a member's own DM (GET-985): only its owner stops it, by disconnecting.
  const { error } = await db.from('slack_ingestion_sources').update({ enabled: false })
    .eq('workspace_id', workspaceId).eq('id', id).neq('channel_visibility', 'dm');
  if (error) throw error;
}

export async function slackIngestionReadConversations(db, sourceId) {
  const { data, error } = await db.from('slack_ingestion_reads').select('conversation_id').eq('source_id', sourceId);
  if (error) throw error;
  return (data ?? []).map(r => r.conversation_id);
}

export async function slackIngestionConnection(db, workspaceId, teamId = null) {
  const { data: provider, error: pe } = await db.from('workflow_providers').select('id').eq('name', 'slack').maybeSingle();
  if (pe) throw pe;
  if (!provider) return null;
  let q = db.from('workflow_provider_connections').select('id, encrypted_credentials')
    .eq('workspace_id', workspaceId).eq('provider_id', provider.id).eq('is_verified', true);
  if (teamId) q = q.eq('encrypted_credentials->>slack_team_id', teamId);
  const { data, error } = await q;
  if (error) throw error;
  // Never pick an arbitrary installation when there are duplicate/mismatched connections.
  return data?.length === 1 ? data[0] : null;
}

/**
 * A teammate's own Slack connections (GET-985): every verified personal row, or the one named.
 * Each carries its owner, which is whose DMs it reads and who alone may read them back.
 */
export async function slackPersonalConnections(db, { connectionId = null } = {}) {
  const { data: provider, error: pe } = await db.from('workflow_providers').select('id').eq('name', 'slack_personal').maybeSingle();
  if (pe) throw pe;
  if (!provider) return [];
  let q = db.from('workflow_provider_connections').select('id, workspace_id, owner_user_id, encrypted_credentials')
    .eq('provider_id', provider.id).eq('is_verified', true).not('owner_user_id', 'is', null);
  if (connectionId) q = q.eq('id', connectionId);
  const { data, error } = await q;
  if (error) throw error;
  return data ?? [];
}

/** The newest message already stored for a source, as a Slack ts, or null. Where a history read resumes. */
export async function slackIngestionLatestTs(db, sourceId) {
  const { data, error } = await db.from('slack_ingestion_messages').select('slack_ts').eq('source_id', sourceId)
    .order('slack_ts', { ascending: false }).limit(1);
  if (error) throw error;
  return data?.[0]?.slack_ts ?? null;
}

/**
 * Store DM history read with the owner's token into the same inbox channel events land in, so the
 * same worker reads it (GET-985). A DM has no events for us, so an edit shows up as the message's
 * `edited.ts`: that is its version, and the inbox keeps the newest version of each message.
 * Bots, joins and other system subtypes are not conversation.
 */
export async function storeSlackDmMessages(db, source, messages) {
  let stored = 0;
  // A message that became a thread root was stored in its hour before anyone replied: move it into
  // the thread, as a channel event does, so the thread is read as one conversation.
  for (const threadTs of new Set((messages ?? []).map(m => m?.thread_ts).filter(Boolean))) {
    const { error } = await db.from('slack_ingestion_messages').update({ conversation_id: threadTs })
      .eq('source_id', source.id).eq('slack_ts', threadTs);
    if (error) throw error;
  }
  for (const msg of messages ?? []) {
    if (!msg || msg.bot_id || (msg.subtype && msg.subtype !== 'thread_broadcast')) continue;
    const ts = msg.ts;
    const version = msg.edited?.ts ?? msg.ts;
    if (!/^\d+\.\d+$/.test(ts ?? '') || !/^\d+\.\d+$/.test(version ?? '')) continue;
    if (Number(ts) * 1000 < Date.parse(source.enabled_at)) continue;
    const { error } = await db.rpc('receive_slack_ingestion_message', {
      p_source_id: source.id, p_ts: ts,
      p_conversation_id: msg.thread_ts || `hour-${Math.floor(Number(ts) / 3600)}`,
      p_author_id: msg.user ?? null, p_body: String(msg.text ?? ''), p_deleted: false, p_version: version,
      p_occurred_at: new Date(Number(ts) * 1000).toISOString(),
    });
    if (error) throw error;
    stored++;
  }
  return stored;
}

export async function slackIngestionContact(db, workspaceId, contactId) {
  const { data, error } = await db.from('contacts').select('id, first_name, last_name, email, company_id, company')
    .eq('workspace_id', workspaceId).eq('id', contactId).maybeSingle();
  if (error) throw error;
  if (!data) return null;
  const { data: flag, error: fe } = await db.from('claims').select('value')
    .eq('workspace_id', workspaceId).eq('entity_id', contactId).eq('property', 'is_internal').is('invalid_at', null).maybeSingle();
  if (fe) throw fe;
  return flag?.value === true ? null : { ...data, name: [data.first_name, data.last_name].filter(Boolean).join(' ').trim() };
}

export async function receiveSlackIngestionEvent(db, payload) {
  const event = payload?.event;
  // Collect only channels whose visibility an admin explicitly shared with the workspace.
  if (payload?.type !== 'event_callback' || event?.type !== 'message' || !['channel', 'group'].includes(event.channel_type)) return 0;
  if (event.bot_id || (event.subtype && !['message_changed', 'message_deleted'].includes(event.subtype))) return 0;
  const msg = event.subtype === 'message_changed' ? event.message : event;
  if (msg?.bot_id || (event.subtype === 'message_changed' && msg?.subtype)) return 0;
  const ts = event.deleted_ts || msg?.ts;
  const version = event.event_ts || event.ts;
  if (!/^\d+\.\d+$/.test(ts ?? '') || !/^\d+\.\d+$/.test(version ?? '')) return 0;
  const sources = await slackIngestionSources(db, { teamId: payload.team_id, channelId: event.channel });
  let received = 0;
  for (const source of sources) {
    // A DM source is read from its owner's history, never from an event (GET-985).
    if ((source.channel_visibility ?? 'public') !== (event.channel_type === 'group' ? 'private' : 'public')) continue;
    if (Number(ts) * 1000 < Date.parse(source.enabled_at)) continue;
    const original = event.previous_message ?? msg;
    const conversationId = original?.thread_ts || msg?.thread_ts || `hour-${Math.floor(Number(ts) / 3600)}`;
    // A root initially arrives without a thread_ts. Once a reply identifies it,
    // move that root into the same conversation instead of extracting it twice.
    if (msg?.thread_ts || original?.thread_ts) {
      const { error: moveError } = await db.from('slack_ingestion_messages').update({ conversation_id: conversationId })
        .eq('source_id', source.id).eq('slack_ts', msg?.thread_ts || original.thread_ts);
      if (moveError) throw moveError;
    }
    const { error } = await db.rpc('receive_slack_ingestion_message', {
      p_source_id: source.id, p_ts: ts, p_conversation_id: conversationId,
      p_author_id: msg?.user || original?.user || null,
      p_body: event.subtype === 'message_deleted' ? '' : String(msg?.text ?? ''),
      p_deleted: event.subtype === 'message_deleted', p_version: version,
      p_occurred_at: new Date(Number(ts) * 1000).toISOString(),
    });
    if (error) throw error;
    received++;
  }
  return received;
}

/**
 * History a member's DM source copied in when it was set up, before it existed (GET-1087). On a
 * self-serve workspace it waits for a backfill, read on the person's own plan or bought, instead of
 * the live reader spending credits on a year of it the moment Slack connects. A conversation with a
 * message from after that is live: it is read as it comes in. Pure.
 */
export function isHeldSlackConversation(messages, source) {
  const from = Date.parse(source?.created_at ?? '');
  return source?.channel_visibility === 'dm' && Number.isFinite(from) && (messages?.length ?? 0) > 0
    && messages.every(m => Date.parse(m.occurred_at) < from);
}

/**
 * Every held conversation of these DM sources, with whether it was read. One person's, one
 * connection's, or the workspace's. `{ source, conversationId, messages, read }`.
 */
export async function slackHeldConversations(db, { workspaceId, ownerUserId = null, connectionId = null }) {
  const sources = (await slackIngestionSources(db, { workspaceId })).filter(s => s.channel_visibility === 'dm'
    && (!ownerUserId || s.owner_user_id === ownerUserId) && (!connectionId || s.connection_id === connectionId));
  const out = [];
  for (const source of sources) {
    const groups = new Map();
    for (const m of await slackIngestionMessages(db, source.id)) {
      if (!groups.has(m.conversation_id)) groups.set(m.conversation_id, []);
      groups.get(m.conversation_id).push(m);
    }
    const { data: reads, error } = await db.from('slack_ingestion_reads').select('conversation_id, status').eq('source_id', source.id);
    if (error) throw error;
    const read = new Set((reads ?? []).filter(r => r.status === 'complete').map(r => r.conversation_id));
    for (const [conversationId, messages] of groups) {
      if (isHeldSlackConversation(messages, source)) out.push({ source, conversationId, messages, read: read.has(conversationId) });
    }
  }
  return out;
}

export async function slackIngestionMessages(db, sourceId) {
  const out = [];
  for (let start = 0; ; start += 500) {
    const { data, error } = await db.from('slack_ingestion_messages').select('*').eq('source_id', sourceId)
      .order('slack_ts', { ascending: true }).range(start, start + 499);
    if (error) throw error;
    out.push(...(data ?? []));
    if ((data?.length ?? 0) < 500) return out;
  }
}

export async function claimSlackIngestionRead(db, sourceId, conversationId, fingerprint, now = new Date()) {
  const key = { source_id: sourceId, conversation_id: conversationId };
  const { error: ie } = await db.from('slack_ingestion_reads').upsert(key,
    { onConflict: 'source_id,conversation_id', ignoreDuplicates: true });
  if (ie) throw ie;
  const { data: read, error: re } = await db.from('slack_ingestion_reads').select('*')
    .eq('source_id', sourceId).eq('conversation_id', conversationId).single();
  if (re) throw re;
  if (read.status === 'complete' && read.fingerprint === fingerprint) return false;
  if (read.status === 'processing' && Date.parse(read.lease_until) > now.getTime()) return false;
  const { data, error } = await db.from('slack_ingestion_reads').update({ status: 'processing',
    lease_until: new Date(now.getTime() + 30 * 60_000).toISOString(), last_error: null })
    .eq('source_id', sourceId).eq('conversation_id', conversationId)
    .or(`lease_until.is.null,lease_until.lt.${now.toISOString()}`)
    .select('source_id');
  if (error) throw error;
  return !!data?.length;
}

export async function finishSlackIngestionRead(db, sourceId, conversationId, fingerprint, error = null) {
  const { error: e } = await db.from('slack_ingestion_reads').update({ status: error ? 'failed' : 'complete',
    fingerprint: error ? null : fingerprint, lease_until: null,
    processed_at: error ? null : new Date().toISOString(), last_error: error ? String(error.message).slice(0, 200) : null,
  }).eq('source_id', sourceId).eq('conversation_id', conversationId);
  if (e) throw e;
}

// Changed/deleted evidence must stop supporting old output before the updated
// conversation is read; otherwise semantic dedup would corroborate its stale facts.
export async function invalidateSlackIngestionOutput(db, workspaceId, sourceBase, currentRef) {
  const { error } = await db.from('claims').update({ invalid_at: new Date().toISOString() })
    .eq('workspace_id', workspaceId).like('value->metadata->>source_ref', `${sourceBase}/%`)
    .neq('value->metadata->>source_ref', currentRef).is('invalid_at', null);
  if (error) throw error;
  const { error: ie } = await db.from('insight_items').update({ status: 'source_removed',
    quote: null, speaker: null, statement: 'Slack source changed or removed' })
    .eq('workspace_id', workspaceId).like('source_ref', `${sourceBase}/%`).neq('source_ref', currentRef);
  if (ie) throw ie;
  // Clear the old conversation snapshots as well as their derived output.
  const { error: oe } = await db.from('observations').update({ raw: { source_removed: true },
    value: { summary: 'Slack source changed or removed' }, content_hash: null })
    .eq('workspace_id', workspaceId).eq('source', 'slack')
    .like('source_ref', `${sourceBase}/%`).neq('source_ref', currentRef);
  if (oe) throw oe;
  const { error: me } = await db.from('observations').update({ raw: { source_removed: true },
    value: { summary: 'Slack source changed or removed' }, content_hash: null })
    .eq('workspace_id', workspaceId).eq('source', 'slack')
    .like('raw->>source_ref', `${sourceBase}/%`).neq('raw->>source_ref', currentRef);
  if (me) throw me;
}
