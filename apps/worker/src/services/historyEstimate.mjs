import { googleClientFor } from '../utils/googleClient.mjs';
import { isNativeGoogle } from '../utils/googleNative.mjs';
import { calendarListArgs } from '../utils/calendarEvent.mjs';
import { dmHistory } from '../workers/slackPersonalDms.mjs';
import { countImap } from '../pollers/smtp.mjs';
import { decrypt } from '../utils/encryption.mjs';
import { listNotes } from '../pollers/granola.mjs';
import { listSince, planScan } from '../pollers/wispr.mjs';
import { wisprClient } from '../lib/wisprClient.mjs';
import { getFellowConnections, fellowApiBase } from '../webhooks/handlers/fellow.mjs';

const required = a => {
  if (!Array.isArray(a)) throw Error('Missing provider result');
  return a;
};
async function json(url, opts) {
  const response = await fetch(url, { ...opts, signal: AbortSignal.timeout(15000) });
  if (!response.ok) throw Error('Provider unavailable');
  return response.json();
}
export async function googleCounts(client, conn, start, end, sentOnly = false) {
  const mail = conn.workflow_providers.name === 'gmail_oauth';
  const native = isNativeGoogle(conn);
  // Bounded O(1) pagination so massive mailboxes (10k–500k+ messages) or Composio connections
  // never time out: sample up to maxPages, then scale using Gmail's resultSizeEstimate.
  const maxPages = mail ? (sentOnly || !native ? 2 : 10) : 10;
  let token, count = 0, lastEstimate = 0;
  const people = new Set(), threads = new Set();
  for (let page = 0; page < maxPages; page++) {
    const args = mail ? {
      query: (sentOnly ? 'in:sent ' : '') + 'after:' + Math.floor(Date.parse(start)/1000) + ' before:' + Math.ceil(Date.parse(end)/1000),
      max_results: native ? 500 : 100, include_payload: false, ...(native ? { idsOnly: true } : {}),
      ...(token ? {page_token: token} : {}),
    } : calendarListArgs({ timeMin:start, timeMax:end, pageToken:token, showDeleted:false, maxResults: 2500 });
    const r = await client.tools.execute(mail ? 'GMAIL_FETCH_EMAILS' : 'GOOGLECALENDAR_EVENTS_LIST', {
      userId: String(conn.owner_user_id ?? ''), connectedAccountId: conn.composio_connection_id, arguments: args,
    });
    const d = r?.data ?? r?.response_data;
    if (!d || r.successful === false || d.unreadable) throw Error('Incomplete Google response');
    const est = Number(d.resultSizeEstimate);
    if (Number.isFinite(est) && est > lastEstimate) lastEstimate = est;
    const items = required(mail ? d.messages ?? d.items ?? (d.resultSizeEstimate === 0 ? [] : null) : d.items ?? d.events);
    for (const m of items) {
      if (!mail && m.status === 'cancelled') continue;
      count++;
      if (mail) threads.add(m.threadId || m.thread_id || m.id || m.messageId || count);
      const addresses = mail ? [m.sender ?? m.from,m.to ?? m.recipients,m.cc] : (m.attendees ?? []).filter(a=>!a.self && !a.resource).map(a=>a.email);
      for (const address of String(addresses).toLowerCase().match(/[\w.+%-]+@[\w.-]+\.[a-z]{2,}/g) ?? []) people.add(address);
    }
    const next = d.nextPageToken || d.next_page_token;
    if (!next) {
      if (mail && lastEstimate > count && page === 0 && items.length >= 100) {
        const estimatedEmails = Math.max(count, Math.round(lastEstimate));
        const estimatedThreads = count > 0 ? Math.max(threads.size, Math.min(estimatedEmails, Math.round(estimatedEmails * (threads.size / count)))) : 0;
        people.delete(conn.account_email?.toLowerCase());
        return { emails: estimatedEmails, threads: estimatedThreads, events: 0, people, sampled: true };
      }
      people.delete(conn.account_email?.toLowerCase());
      return { emails:mail ? count : 0, threads:threads.size, events:mail ? 0 : count, people };
    }
    if (next === token) break;
    token = next;
  }
  people.delete(conn.account_email?.toLowerCase());
  if (mail) {
    const estimatedEmails = Math.max(count, Math.round(lastEstimate));
    const estimatedThreads = count > 0 ? Math.max(threads.size, Math.min(estimatedEmails, Math.round(estimatedEmails * (threads.size / count)))) : 0;
    return { emails: estimatedEmails, threads: estimatedThreads, events: 0, people, sampled: true };
  }
  return { emails: 0, threads: 0, events: count, people, sampled: true };
}

async function meetingCount(db, conn, start, end) {
  const name = conn.workflow_providers.name;
  if (name === 'wispr') return planScan(await listSince(wisprClient(db,conn),start,true)).read.length;
  if (name === 'fellow') {
    const target = (await getFellowConnections(db,conn.workspace_id)).find(c=>c.id === conn.id);
    if (!target?.apiKey) throw Error('Fellow unavailable');
    let cursor, n = 0;
    for (let page=0;page<10;page++) {
      const d = await json(fellowApiBase(target.subdomain)+'/recordings',{method:'POST',headers:{'X-API-KEY':target.apiKey,'Content-Type':'application/json'},
        body:JSON.stringify({pagination:{cursor,page_size:20},filters:{updated_at_start:start}})});
      n += required(d.recordings?.data).length;
      cursor = d.recordings.page_info?.cursor;
      if (!cursor) return n;
      await new Promise(resolve=>setTimeout(resolve,400));
    }
    return n;
  }
  const key = decrypt(conn.encrypted_credentials?.api_key);
  if (!key) throw Error('No credentials');
  let total = 0;
  if (name === 'granola') {
    for await (const notes of listNotes(key,start,40,true)) total += notes.length;
    return total;
  }
  if (name === 'fireflies') {
    for (let skip=0;skip<2000;skip+=50) {
      const d = await json('https://api.fireflies.ai/graphql',{method:'POST',headers:{Authorization:'Bearer '+key,'Content-Type':'application/json'},
        body:JSON.stringify({query:'query T($from: DateTime, $skip: Int) { transcripts(fromDate: $from, limit: 50, skip: $skip) { id } }',variables:{from:start,skip}})});
      if (d.errors?.length) throw Error('Fireflies failed');
      const rows = required(d.data?.transcripts);
      total += rows.length;
      if (rows.length < 50) return total;
    }
    return total;
  }
  if (name === 'fathom') {
    let cursor;
    for (let page=0;page<60;page++) {
      const url = new URL('https://api.fathom.ai/external/v1/meetings');
      url.searchParams.set('created_after',start);
      if (cursor) url.searchParams.set('cursor',cursor);
      const data = await json(url,{headers:{'X-Api-Key':key}});
      total += required(data.items).length;
      cursor = data.next_cursor;
      if (!cursor) return total;
    }
    return total;
  }
  if (name === 'calendly' || name === 'cal_com') {
    const calendly = name === 'calendly';
    const headers = { Authorization:'Bearer '+key, ...(!calendly ? {'cal-api-version':'2026-05-01'} : {}) };
    const url = new URL(calendly ? 'https://api.calendly.com/scheduled_events' : 'https://api.cal.com/v2/bookings');
    if (calendly) {
      const user = await json('https://api.calendly.com/users/me',{headers});
      if (!user.resource?.uri) throw Error('Missing Calendly user');
      url.searchParams.set('user',user.resource.uri);
    }
    url.searchParams.set(calendly?'min_start_time':'afterStart',start);
    url.searchParams.set(calendly?'max_start_time':'beforeEnd',end);
    url.searchParams.set(calendly?'count':'take','100');
    for (let page=0;page<100;page++) {
      const d=await json(url,{headers});
      const rows = required(calendly ? d.collection : d.data?.bookings ?? d.data);
      total+=rows.length;
      if (calendly) {
        if (!d.pagination?.next_page_token) return total;
        url.searchParams.set('page_token',d.pagination.next_page_token);
      } else {
        if (rows.length<100 && !d.pagination?.hasMore) return total;
        url.searchParams.set('skip',String(total));
      }
    }
    return total;
  }
  throw Error('Source cannot be completely counted');
}

// Counts only. Never return addresses, subject lines, recordings or credentials to the API.
export async function estimateHistory(db,{workspaceId,ids,relationshipIds=[],start,end}) {
  const all = [...new Set([...ids,...relationshipIds])];
  const { data, error } = await db.from('workflow_provider_connections')
    .select('id,workspace_id,owner_user_id,account_email,managed_by,composio_connection_id,encrypted_credentials,workflow_providers!inner(name)')
    .eq('workspace_id',workspaceId).eq('is_verified',true).in('id',all);
  if (error || data?.length !== all.length) throw Error('Connections changed');
  const stats = {emails:0,threads:0,events:0,meetings:0,bookings:0,conversations:0,slackSources:[],unavailable:[]};
  const people = new Set();
  const five = new Date(end);
  five.setUTCFullYear(five.getUTCFullYear()-5);
  if (relationshipIds.length) Object.assign(stats,{relationshipEmails:0,relationshipMeetings:0});
  const countConn = async (conn) => {
    const name = conn.workflow_providers.name;
    const tasks = [];
    if (relationshipIds.includes(conn.id)) {
      tasks.push(
        googleClientFor(db, conn)
          .then(client => googleCounts(client, conn, five.toISOString(), end, true))
          .then(older => {
            stats.relationshipEmails += older.emails;
            stats.relationshipMeetings += older.events;
          }),
      );
    }
    if (ids.includes(conn.id)) {
      tasks.push((async () => {
        if (name === 'slack_personal') {
          const slack = await dmHistory(db, conn, start, end);
          stats.conversations += slack.count;
          stats.slackSources.push(...slack.ids);
        } else if (name === 'smtp') {
          const emails = await countImap(conn, start, end);
          stats.emails += emails;
          stats.threads += emails;
        } else if (['gmail_oauth', 'google_calendar'].includes(name)) {
          const counts = await googleCounts(await googleClientFor(db, conn), conn, start, end);
          for (const key of ['emails', 'threads', 'events']) stats[key] += counts[key];
          for (const email of counts.people) people.add(email);
        } else {
          const key = ['cal_com', 'calendly'].includes(name) ? 'bookings' : 'meetings';
          stats[key] += await meetingCount(db, conn, start, end);
        }
      })());
    }
    try {
      await Promise.all(tasks);
    } catch (err) {
      console.warn(`[history-estimate] ${name} (${conn.id}) failed:`, err?.message || err);
      stats.unavailable.push(name);
    }
  };
  await Promise.all(data.map(countConn));
  return {...stats,people:people.size};
}
