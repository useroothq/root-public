// Opt-in, separate from ingestion. Never file observations, message content, names or addresses.
import { googleClientFor } from '../utils/googleClient.mjs';
import { isNativeGoogle } from '../utils/googleNative.mjs';
import { calendarListArgs } from '../utils/calendarEvent.mjs';
import { workspaceTrialLapsed } from '../lib/trialGate.mjs';

const must = ({ data, error }) => { if (error) throw error; return data; };
const addresses = value => String(value ?? '').toLowerCase().match(/[\w.+%-]+@[\w.-]+\.[a-z]{2,}/g) ?? [];

export async function countRelationships(conns, clientFor, heartbeat, now = new Date()) {
  const start = new Date(now);
  start.setUTCFullYear(start.getUTCFullYear() - 5);
  const contacts = new Set(), meetings = new Set();
  const own = new Set(conns.flatMap(c => addresses(c.account_email)));
  for (const conn of conns) {
    const client = await clientFor(conn);
    if (!client) throw Error('Unavailable connection');
    const mail = conn.workflow_providers.name === 'gmail_oauth';
    let pageToken;
    do {
      if (!await heartbeat()) return null;
      const args = mail ? {
        query: 'in:sent after:' + Math.floor(+start / 1000) + ' before:' + Math.ceil(+now / 1000),
        max_results: 100, include_payload: false,
        ...(isNativeGoogle(conn) ? { metadataOnly: true } : {}),
        ...(pageToken ? { page_token: pageToken } : {}),
      } : calendarListArgs({ timeMin: start.toISOString(), timeMax: now.toISOString(), pageToken, showDeleted: false });
      const response = await client.tools.execute(mail ? 'GMAIL_FETCH_EMAILS' : 'GOOGLECALENDAR_EVENTS_LIST', {
        userId: String(conn.owner_user_id), connectedAccountId: conn.composio_connection_id, arguments: args,
      });
      const page = response?.data ?? response?.response_data;
      if (!page || response.successful === false || page.unreadable) throw Error('Incomplete import');
      for (const item of page.messages ?? page.items ?? page.events ?? []) {
        if (mail) {
          for (const email of addresses([item.to ?? item.recipients, item.cc])) contacts.add(email);
          for (const email of addresses(item.sender ?? item.from)) own.add(email);
        } else {
          if (item.status === 'cancelled') continue;
          const guests = (item.attendees ?? []).filter(a => !a.self && !a.resource && a.email);
          if (!guests.length) continue;
          meetings.add(item.iCalUID ? item.iCalUID + ':' + (item.start?.dateTime ?? item.start?.date) : item.id);
          for (const guest of guests) contacts.add(guest.email.toLowerCase());
        }
      }
      const next = page.nextPageToken || page.next_page_token;
      if (next && next === pageToken) throw Error('Repeated cursor');
      pageToken = next;
    } while (pageToken);
  }
  for (const email of own) contacts.delete(email);
  return { contacts: contacts.size, meetings: meetings.size };
}

let running = false;
export async function runRelationshipImports(db) {
  if (running) return;
  running = true;
  try {
    const stale = new Date(Date.now() - 15 * 60000).toISOString();
    const jobs = must(await db.from('relationship_imports').select('*')
      .or('status.eq.pending,and(status.eq.running,updated_at.lt.' + stale + ')').order('requested_at').limit(3));
    for (const job of jobs) {
      const { workspace_id, user_id, requested_at } = job;
      const update = async (values, condition = { status: 'running' }) => must(await db.from('relationship_imports')
        .update({ ...values, updated_at: new Date().toISOString() })
        .match({ workspace_id, user_id, requested_at, ...condition }).select('status').maybeSingle());
      if (!await update({ status: 'running' }, { status: job.status, updated_at: job.updated_at })) continue;
      try {
        if (await workspaceTrialLapsed(db, workspace_id)) throw Error('Inactive workspace');
        const conns = must(await db.from('workflow_provider_connections')
          .select('id,workspace_id,owner_user_id,account_email,managed_by,composio_connection_id,workflow_providers!inner(name)')
          .match({ workspace_id, owner_user_id: user_id, is_verified: true })
          .in('workflow_providers.name', ['gmail_oauth', 'google_calendar']));
        const approved = conns.filter(c=>job.connection_ids?.includes(c.id));
        if (!approved.length) throw Error('No supported connections');
        const counts = await countRelationships(approved, c => googleClientFor(db, c), () => update({}));
        if (counts) await update({ ...counts, status: 'done' });
      } catch {
        await update({ status: 'failed' });
      }
    }
  } finally { running = false; }
}
