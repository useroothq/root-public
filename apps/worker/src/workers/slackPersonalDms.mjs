// A teammate's own Slack DMs with customers (GET-985).
//
// Each member who connects "Slack messages" gives us their own user token, read-only on their DMs.
// Every five minutes, for each connection:
//   1. list their DMs, and their group DMs once the connection has the group-DM scopes (GET-1012);
//   2. place the other people with the same resolver channels use: only a conversation with someone
//      resolved as an external person (a customer) is read. One with only teammates, bots, Slackbot,
//      or people the resolver could not place is never read, and its messages never leave Slack;
//   3. give each customer DM a source owned by the member (first time: starting 30 days back, so
//      the conversation already going on comes in), and copy new messages into the inbox.
// The channel worker (slackIngestion.mjs) then reads them exactly like a channel, as the owner's
// private conversation: same identity, quote checks, tasks, health refresh and one credit per read.
//
// Slack sends no events for a person's own DMs to an app that is not in them, so this reads
// history: every run re-reads the last two days, which is how an edit is seen (its `edited.ts` is a
// newer version), and opens the threads that moved in that window. A deleted message is not seen
// here: the inbox keeps the last version it read.
import { getSupabaseClient } from '@useroothq/core';
import { slackPersonalConnections, slackIngestionSources, saveSlackIngestionSource, slackIngestionLatestTs,
  storeSlackDmMessages, slackIdentityContext, slackIdentityStatuses, resolveSlackIdentity } from '@useroothq/core/features';
import { decrypt } from '../utils/encryption.mjs';
import { slackIngestionApi, slackIngestionAllowed } from './slackIngestion.mjs';


export const BACKFILL_DAYS = 30;
// A self-serve workspace syncs a year and reads it only in a backfill (GET-1087): copying costs nothing.
export const SYNC_DAYS = 365;
const DAY = 86_400_000;
// A member the resolver placed as a teammate is not asked about again for a week; one it could not
// place, for a day (their profile may have gained an email or a company since).
const RECHECK_MS = { internal: 7 * DAY, unknown: DAY };
// A year of a busy DM is a few hundred pages at 200 a page.
const MAX_PAGES = 500;
// How far back each run re-reads, so edits and new thread replies are picked up.
const REREAD_MS = 2 * DAY;
// Group DMs need both; a connection made before GET-1012 reads 1:1 DMs until its member reconnects.
const GROUP_SCOPES = ['mpim:read', 'mpim:history'];

/** Which conversation types this connection may list: group DMs only once both scopes were granted. */
export function conversationTypes(scope) {
  const granted = String(scope ?? '').split(',');
  return GROUP_SCOPES.every(s => granted.includes(s)) ? 'im,mpim' : 'im';
}

/** Where a member's DM history starts: 30 days before they first connected, or a year on a sync. */
export function dmStartsAt(connection, now = Date.now(), days = BACKFILL_DAYS) {
  const connected = Date.parse(connection.encrypted_credentials?.connected_at ?? '') || now;
  return new Date(connected - days * DAY).toISOString();
}

/** Should this DM partner be looked up now, given what the resolver last said about them? */
export function needsIdentityCheck(status, now = Date.now()) {
  if (!status) return true;
  if (status.status === 'external') return !status.entityId;
  const wait = RECHECK_MS[status.status] ?? DAY;
  return !status.checkedAt || now - Date.parse(status.checkedAt) >= wait;
}

async function pages(api, token, method, params, pick) {
  const out = [];
  let cursor;
  for (let i = 0; i < MAX_PAGES; i++) {
    const body = await api(token, method, { ...params, limit: 200, ...(cursor ? { cursor } : {}) });
    out.push(...(pick(body) ?? []));
    cursor = body.response_metadata?.next_cursor;
    if (!cursor) return out;
  }
  // History comes newest first. Stopping here with more left would resume after the newest one and
  // skip the rest for good, so a read this large is refused and retried rather than truncated.
  throw new Error(`slack_dm_history_too_large_${method}`);
}

/** Where this run reads from: the last two days of what is stored, never before the source's start. */
export function historyFrom({ latestTs, startsAt, now = Date.now() }) {
  const start = Date.parse(startsAt) / 1000;
  if (!latestTs) return start.toFixed(6);
  return Math.max(start, Math.min(Number(latestTs), (now - REREAD_MS) / 1000)).toFixed(6);
}

export async function syncPersonalConnection({ db, connection, api = slackIngestionApi, now = Date.now(),
  identity = resolveSlackIdentity, identityContext = slackIdentityContext, historyDays = BACKFILL_DAYS } = {}) {
  const creds = connection.encrypted_credentials ?? {};
  const token = decrypt(creds.user_token);
  if (!token) throw new Error('slack_personal_token_unavailable');
  const workspaceId = connection.workspace_id;
  const teamId = creds.slack_team_id;
  const own = creds.slack_user_id;
  const types = conversationTypes(creds.scope);
  const conversations = (await pages(api, token, 'conversations.list', { types, exclude_archived: 'true' }, b => b.channels))
    .filter(c => c?.id && !c.is_archived && (c.is_mpim ? types.includes('mpim')
      : c.user && c.user !== own && c.user !== 'USLACKBOT' && !c.is_user_deleted));
  if (!conversations.length) return { dms: 0, customers: 0, stored: 0 };

  const statuses = await slackIdentityStatuses(db, workspaceId, teamId);
  let context = null;
  // Where the resolver places one person; remembered for the run, so someone in a DM and a group is
  // looked up once.
  const place = async (userId) => {
    if (!needsIdentityCheck(statuses[userId], now)) return statuses[userId];
    let user;
    try { ({ user } = await api(token, 'users.info', { user: userId })); } catch { return null; }
    context ??= await identityContext(db, workspaceId);
    const resolved = await identity({ db, workspaceId, teamId, user, context });
    return (statuses[userId] = { status: resolved.side, entityId: resolved.contactId ?? null, checkedAt: new Date(now).toISOString() });
  };
  const sources = new Map((await slackIngestionSources(db, { workspaceId, teamId, enabledOnly: false }))
    .filter(s => s.channel_visibility === 'dm').map(s => [s.slack_channel_id, s]));
  let customers = 0, stored = 0;
  for (const conversation of conversations) {
    // A group that already has a source from a teammate's connection is theirs: not opened again,
    // so one group is one read.
    let source = sources.get(conversation.id);
    if (source && source.owner_user_id !== connection.owner_user_id) continue;
    let others = [conversation.user];
    if (conversation.is_mpim) {
      // A group whose members can't be listed is skipped this run, not the whole connection.
      try { others = (await pages(api, token, 'conversations.members', { channel: conversation.id }, b => b.members)); } catch { continue; }
      others = others.filter(u => u && u !== own && u !== 'USLACKBOT');
    }
    // Only a conversation with a customer in it is read. Everything else stays in Slack.
    let customer = false;
    for (const userId of others) {
      const status = await place(userId);
      if (status?.status === 'external' && status.entityId) { customer = true; break; }
    }
    if (!customer) continue;
    customers++;
    if (!source) {
      // Private like a DM whether it has two people or five: facts are shared, the words are the
      // member's.
      source = await saveSlackIngestionSource(db, {
        workspace_id: workspaceId, slack_team_id: teamId, slack_channel_id: conversation.id,
        channel_visibility: 'dm', identity_mode: 'auto', enabled: true, enabled_at: dmStartsAt(connection, now, historyDays),
        owner_user_id: connection.owner_user_id, connection_id: connection.id, created_by: connection.owner_user_id,
      });
      sources.set(conversation.id, source);
    }
    if (!source.enabled) continue;
    const oldest = historyFrom({ latestTs: await slackIngestionLatestTs(db, source.id), startsAt: new Date(Math.max(Date.parse(source.enabled_at), Date.parse(dmStartsAt(connection, now, historyDays)))).toISOString(), now });
    const history = await pages(api, token, 'conversations.history', { channel: conversation.id, oldest }, b => b.messages);
    // A thread's replies are not in history; open each thread that moved in this window.
    const replies = [];
    for (const root of history.filter(m => m.thread_ts === m.ts && m.reply_count > 0 && Number(m.latest_reply ?? 0) >= Number(oldest))) {
      replies.push(...(await pages(api, token, 'conversations.replies', { channel: conversation.id, ts: root.ts, oldest }, b => b.messages))
        .filter(m => m.ts !== root.ts));
    }
    stored += await storeSlackDmMessages(db, source, [...history, ...replies]);
  }
  return { dms: conversations.length, customers, stored };
}

let running = false;
export async function runSlackPersonalDms({ db = getSupabaseClient(), allowed = slackIngestionAllowed, sync = syncPersonalConnection, now = Date.now(),
  connections = slackPersonalConnections } = {}) {
  if (running) return [];
  running = true;
  const results = [];
  try {
    for (const connection of await connections(db)) {
      try {
        if (!await allowed(connection.workspace_id)) continue;
        // A connection starts live. Older DMs require a complete estimate first.
        const historyDays = 0;
        results.push({ connectionId: connection.id, ...await sync({ db, connection, now, historyDays }) });
      } catch (error) {
        console.warn(`[SLACK_DMS] connection=${connection.id}: ${error.message}`);
        results.push({ connectionId: connection.id, error: error.message });
      }
    }
    const stored = results.reduce((n, r) => n + (r.stored ?? 0), 0);
    if (stored) console.log(`[SLACK_DMS] ${stored} message(s) from ${results.length} connection(s)`);
    return results;
  } finally { running = false; }
}

// Only DMs already resolved to customers and enabled by this owner. Counting and
// importing use identical conversation boundaries, without changing live cursors.
export async function dmHistory(db, connection, start, end, { store = false, approvedSources = null } = {}) {
  if (!await slackIngestionAllowed(connection.workspace_id)) throw Error('Slack unavailable');
  const token = decrypt(connection.encrypted_credentials.user_token);
  const sources = (await slackIngestionSources(db,{workspaceId:connection.workspace_id}))
    .filter(s=>s.channel_visibility === 'dm' && s.connection_id === connection.id && s.owner_user_id === connection.owner_user_id &&
      (!approvedSources || approvedSources.includes(s.id)));
  if (!sources.length) throw Error('No resolved Slack conversations');
  const window = {oldest:String(Date.parse(start)/1000),latest:String(Date.parse(end)/1000)};
  let count = 0;
  for (const source of sources) {
    const args = {channel:source.slack_channel_id,...window};
    const rows = await pages(slackIngestionApi,token,'conversations.history',args,b=>b.messages);
    for (const root of rows.filter(m=>m.thread_ts===m.ts && m.reply_count>0)) {
      const replies = await pages(slackIngestionApi,token,'conversations.replies',{...args,ts:root.ts},b=>b.messages);
      rows.push(...replies.filter(r=>r.ts!==root.ts));
    }
    const messages=rows.filter(m=>!m.bot_id && (!m.subtype || m.subtype==='thread_broadcast'));
    count+=new Set(messages.map(m=>m.thread_ts || Math.floor(Number(m.ts)/3600))).size;
    if (store) await storeSlackDmMessages(db,{...source,enabled_at:start},messages);
  }
  return {count,ids:sources.map(s=>s.id)};
}
