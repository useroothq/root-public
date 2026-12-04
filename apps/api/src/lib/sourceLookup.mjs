// Live, READ-ONLY lookup into the operator's personal sources — the mailbox and the
// meeting recorder. Sibling of crmLookup.mjs, same rule and the same reason.
//
// ⚠️ READ-ONLY BY CONSTRUCTION. Every call is a GET (or Fireflies' GraphQL query, which
// is a read). There is deliberately no send, no draft-write, no delete, and none should
// be added: sending email already has a propose/approve path (`propose_email`), and that
// is where a write belongs — behind a human — not in a lookup the agent can call on its
// own initiative.
//
// ⚠️ AND ONLY WHEN ASKED. The graph stays the single source of truth: every skill, every
// automation, every scheduled run reads Root, which is resolved, provenanced and the same
// answer twice. This module exists for the one case the graph cannot serve — the operator
// asking, in the moment, for something the graph has not ingested. It is a window, not a
// second brain.

import { decrypt } from '../providers/crypto.mjs';
import { fellowApiBase } from '../providers/webhooks.mjs';

// ─── Gmail ──────────────────────────────────────────────────────────────────
//
// Gmail runs on COMPOSIO (`managed_by: 'composio'`, toolkit GMAIL) — the reads go through
// `composio.tools.execute('GMAIL_FETCH_EMAILS')` as the member's connected account, exactly
// the way composioBackfill already pulls history. The older `managed_by: 'native'` rows are
// raw Google OAuth from before that migration and are kept as a fallback only; they refresh
// through the legacy helper.
//
// Per-SEAT either way: a mailbox is one person's, and the seat column is `owner_user_id`.

const GMAIL_COLS = 'id, account_email, owner_user_id, managed_by, composio_connection_id, workflow_providers!inner(name)';

// COMPOSIO ONLY. Every pre-Composio `native` connection in production is dead — all four
// verified ones fail refresh with invalid_client, because the OAuth client that issued
// those refresh tokens is not the one configured now. Keeping the branch alive did worse
// than nothing: those dead rows are the only VERIFIED ones, so they shadowed the Composio
// connections and turned "connect Gmail" into "invalid_client", which nobody can act on.
//
// THEIR OWN MAILBOX, or one nobody owns personally (a shared workspace mailbox) — never a
// colleague's. Several people's mailboxes live in one workspace, and answering one person
// out of another's inbox is a privacy incident wearing the costume of a sensible default.
async function gmailConnection(supabase, workspaceId, userId) {
  const q = () => supabase
    .from('workflow_provider_connections').select(GMAIL_COLS)
    .eq('workspace_id', workspaceId).eq('is_verified', true)
    .eq('workflow_providers.name', 'gmail_oauth')
    .eq('managed_by', 'composio')
    .not('composio_connection_id', 'is', null)
    .order('created_at', { ascending: false });
  if (userId) {
    const { data: mine } = await q().eq('owner_user_id', userId).limit(1).maybeSingle();
    if (mine) return mine;
  }
  const { data: shared } = await q().is('owner_user_id', null).limit(1).maybeSingle();
  return shared ?? null;
}

const header = (headers, name) =>
  (headers || []).find(h => h.name?.toLowerCase() === name)?.value ?? null;

/** Normalise Composio's message shape into the one the agent reads. */
const shapeComposio = (m) => ({
  id: m.messageId ?? m.id ?? null,
  thread_id: m.threadId ?? m.thread_id ?? null,
  from: m.sender ?? m.from ?? null,
  to: m.to ?? null,
  subject: m.subject ?? null,
  date: m.messageTimestamp ?? m.date ?? null,
  snippet: m.preview?.body ?? m.snippet ?? null,
  unread: Array.isArray(m.labelIds) ? m.labelIds.includes('UNREAD') : null,
});

/**
 * Recent messages, newest first. `query` takes Gmail's own search syntax
 * (from:marcus, is:unread, newer_than:7d), so we invent no query language of our own.
 * Metadata only — a briefing must not drag whole message bodies into the model's context.
 */
export async function gmailRecent(supabase, workspaceId, userId, { query, limit = 5 } = {}) {
  const conn = await gmailConnection(supabase, workspaceId, userId);
  if (!conn) {
    return {
      error: 'no_gmail_connected',
      message: 'No Gmail connection on this seat. Connect Gmail in Integrations — it connects through Composio.',
    };
  }
  const max = Math.min(Number(limit) || 5, 20);
  // "The last emails I received" is not "everything, including what I sent and promotions".
  const q = query ? String(query) : 'in:inbox -category:promotions -category:social';

  const { loadComposioConfig, getComposioClient } = await import('../providers/composio.mjs');
  const cfg = await loadComposioConfig(supabase, workspaceId);
  if (!cfg?.apiKey) return { error: 'composio_not_configured' };
  const composio = getComposioClient(cfg.apiKey, cfg.baseUrl);
  const res = await composio.tools.execute('GMAIL_FETCH_EMAILS', {
    userId: String(conn.owner_user_id ?? userId ?? ''),
    connectedAccountId: conn.composio_connection_id,
    arguments: { query: q, max_results: max },
  });
  // A failed action returns successful:false with the reason. Reading past it turns
  // "the call was rejected" into "you have no mail", which nobody can see through.
  if (res?.successful === false) {
    return { error: 'gmail_failed', message: String(res?.error || res?.data?.message || 'gmail call rejected').slice(0, 300) };
  }
  const out = res?.data || res?.response_data || res || {};
  const items = out.messages || out.items || out.data || (Array.isArray(out) ? out : []);
  const messages = (Array.isArray(items) ? items : []).slice(0, max).map(shapeComposio);
  return { mailbox: conn.account_email ?? null, via: 'composio', count: messages.length, messages };
}

// ─── Fireflies ──────────────────────────────────────────────────────────────
//
// Workspace-level API key, like the CRM. GraphQL, and a query is a read.

export async function firefliesKey(supabase, workspaceId) {
  const { data: prov } = await supabase.from('workflow_providers').select('id').eq('name', 'fireflies').maybeSingle();
  if (!prov?.id) return null;
  const { data: conn } = await supabase.from('workflow_provider_connections')
    .select('encrypted_credentials')
    .eq('workspace_id', workspaceId).eq('provider_id', prov.id)
    .order('created_at', { ascending: false }).limit(1).maybeSingle();
  if (!conn) return null;
  const creds = {};
  for (const [k, v] of Object.entries(conn.encrypted_credentials || {})) creds[k] = decrypt(v);
  return creds.api_key || creds.access_token || Object.values(creds).find(Boolean) || null;
}

async function ff(apiKey, query, variables = {}) {
  const res = await fetch('https://api.fireflies.ai/graphql', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
    body: JSON.stringify({ query, variables }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`fireflies_${res.status}: ${data?.errors?.[0]?.message || 'request failed'}`);
  if (data?.errors?.length && !data?.data) throw new Error(data.errors[0].message || 'fireflies error');
  return data?.data ?? {};
}

/** The most recent recorded meetings — title, when, who, and the summary. */
export async function firefliesRecent(apiKey, limit = 5) {
  const d = await ff(apiKey, `query Recent($limit: Int) {
    transcripts(limit: $limit) {
      id title date duration participants
      summary { overview action_items keywords }
    }
  }`, { limit: Math.min(Number(limit) || 5, 20) });
  return (d.transcripts ?? []).map(t => ({
    id: t.id,
    title: t.title,
    // Fireflies returns epoch millis on `date`.
    date: t.date ? new Date(Number(t.date)).toISOString() : null,
    duration_min: t.duration ?? null,
    participants: t.participants ?? [],
    overview: t.summary?.overview ?? null,
    action_items: t.summary?.action_items ?? null,
    keywords: t.summary?.keywords ?? null,
  }));
}

/** One meeting's notes in full — the summary and the action items, not the transcript. */
export async function firefliesGet(apiKey, id) {
  const d = await ff(apiKey, `query One($id: String!) {
    transcript(id: $id) {
      id title date duration participants
      summary { overview action_items keywords short_summary }
    }
  }`, { id: String(id) });
  const t = d.transcript;
  if (!t) return null;
  return {
    id: t.id,
    title: t.title,
    date: t.date ? new Date(Number(t.date)).toISOString() : null,
    duration_min: t.duration ?? null,
    participants: t.participants ?? [],
    overview: t.summary?.overview ?? null,
    short_summary: t.summary?.short_summary ?? null,
    action_items: t.summary?.action_items ?? null,
    keywords: t.summary?.keywords ?? null,
  };
}

// ─── Google Calendar ────────────────────────────────────────────────────────
//
// The agent already has a `calendar` tool, but it reads SUPABASE — the synced copy. So a
// meeting booked ten minutes ago is invisible to it, which is exactly when someone asks.
// This reads Google itself, through Composio (toolkit GOOGLECALENDAR), the same wire the
// backfill uses. Per-seat: a calendar is one person's.

// COMPOSIO ONLY, like Gmail — and unlike Gmail there is nothing to migrate: no raw Google
// Calendar call exists anywhere in this codebase, and the only connection in production is
// already Composio-managed. The filter is in the QUERY rather than a post-filter in JS so
// the constraint is visible to anyone reading it, and so a native row can never be picked
// up by accident later.
export async function calendarConnection(supabase, workspaceId, userId) {
  const cols = 'id, account_email, owner_user_id, managed_by, composio_connection_id, workflow_providers!inner(name)';
  const q = () => supabase
    .from('workflow_provider_connections').select(cols)
    .eq('workspace_id', workspaceId).eq('is_verified', true)
    .eq('workflow_providers.name', 'google_calendar')
    .eq('managed_by', 'composio')
    .not('composio_connection_id', 'is', null)
    .order('created_at', { ascending: false });
  if (userId) {
    const { data: mine } = await q().eq('owner_user_id', userId).limit(1).maybeSingle();
    if (mine) return mine;
  }
  const { data: shared } = await q().is('owner_user_id', null).limit(1).maybeSingle();
  return shared ?? null;
}

/** Events in a window, live from Google. `days` looks forward; negative looks back. */
export async function calendarEvents(supabase, workspaceId, userId, { days = 7, limit = 20 } = {}) {
  const conn = await calendarConnection(supabase, workspaceId, userId);
  if (!conn) {
    return {
      error: 'no_calendar_connected',
      message: 'No Google Calendar connection on this seat. Connect it in Integrations — it connects through Composio.',
    };
  }
  const { loadComposioConfig, getComposioClient } = await import('../providers/composio.mjs');
  const cfg = await loadComposioConfig(supabase, workspaceId);
  if (!cfg?.apiKey) return { error: 'composio_not_configured' };

  const n = Number(days) || 7;
  const now = Date.now();
  const composio = getComposioClient(cfg.apiKey, cfg.baseUrl);
  const res = await composio.tools.execute('GOOGLECALENDAR_EVENTS_LIST', {
    userId: String(conn.owner_user_id ?? userId ?? ''),
    connectedAccountId: conn.composio_connection_id,
    arguments: {
      calendarId: 'primary',          // required by the action; omitting it fails the call
      timeMin: new Date(n >= 0 ? now : now + n * 864e5).toISOString(),
      timeMax: new Date(n >= 0 ? now + n * 864e5 : now).toISOString(),
      // Composio's schema is Google's camelCase. The snake_case keys alone were accepted and
      // silently ignored, so recurring meetings came back as one series record (GET-221). Both
      // spellings, as in the worker's calendarListArgs.
      maxResults: Math.min(Number(limit) || 20, 50), max_results: Math.min(Number(limit) || 20, 50),
      singleEvents: true, single_events: true,
      orderBy: 'startTime', order_by: 'startTime',
      alwaysIncludeEmail: true,
    },
  });
  // A failed action returns successful:false with the reason in `error`. Reading straight
  // past that turns "the call was rejected" into "you have no meetings", which is a lie
  // the operator cannot see through.
  if (res?.successful === false) {
    return { error: 'calendar_failed', message: String(res?.error || res?.data?.message || 'calendar call rejected').slice(0, 300) };
  }
  const out = res?.data || res?.response_data || res || {};
  const items = out.items || out.events || (Array.isArray(out) ? out : []);
  const events = (Array.isArray(items) ? items : []).map(e => ({
    id: e.id ?? null,
    title: e.summary ?? null,
    start: e.start?.dateTime ?? e.start?.date ?? null,
    end: e.end?.dateTime ?? e.end?.date ?? null,
    // Who is actually going — the thing a "brief me before this call" needs.
    attendees: (e.attendees ?? []).map(a => a.email).filter(Boolean).slice(0, 20),
    location: e.location ?? null,
    conference: e.hangoutLink ?? null,
    status: e.status ?? null,
  }));
  return { calendar: conn.account_email ?? null, via: 'composio', count: events.length, events };
}

// ─── Fathom ─────────────────────────────────────────────────────────────────
//
// The other meeting recorder, connected on more workspaces than Fireflies. Which
// recorder a call happened to be on is an arbitrary distinction from the operator's
// side — "what did we agree on that call" has to work either way.
//
// Workspace-level API key, `X-Api-Key` header. Field shapes read off a live account.
// The transcript is deliberately NOT returned: a single meeting runs to hundreds of
// segments, and a briefing wants the summary and the action items, not the raw record.

export async function fathomKey(supabase, workspaceId) {
  const { data: prov } = await supabase.from('workflow_providers').select('id').eq('name', 'fathom').maybeSingle();
  if (!prov?.id) return null;
  const { data: conn } = await supabase.from('workflow_provider_connections')
    .select('encrypted_credentials')
    .eq('workspace_id', workspaceId).eq('provider_id', prov.id)
    .order('created_at', { ascending: false }).limit(1).maybeSingle();
  if (!conn) return null;
  const creds = {};
  for (const [k, v] of Object.entries(conn.encrypted_credentials || {})) creds[k] = decrypt(v);
  return creds.api_key || creds.access_token || Object.values(creds).find(Boolean) || null;
}

const fathomShape = (m) => ({
  id: m.recording_id != null ? String(m.recording_id) : null,
  title: m.title || m.meeting_title || null,
  date: m.scheduled_start_time || m.recording_start_time || m.created_at || null,
  // Who was actually on it, which is what a pre-call brief needs.
  attendees: (m.calendar_invitees ?? []).map(a => a.email || a.name).filter(Boolean).slice(0, 20),
  recorded_by: m.recorded_by?.name ?? m.recorded_by?.email ?? null,
  // default_summary is { template_name, markdown_formatted } — hand over the prose, not
  // the wrapper. Both it and action_items only arrive when explicitly asked for below.
  summary: m.default_summary?.markdown_formatted ?? m.default_summary ?? null,
  action_items: m.action_items ?? null,
  url: m.share_url || m.url || null,
});

/** Recent recorded meetings, newest first. */
export async function fathomRecent(apiKey, limit = 5) {
  const n = Math.min(Number(limit) || 5, 20);
  const res = await fetch(`https://api.fathom.ai/external/v1/meetings?limit=${n}&include_summary=true&include_action_items=true`, {
    headers: { 'X-Api-Key': apiKey },
  });
  if (!res.ok) throw new Error(`fathom_${res.status}: ${(await res.text().catch(() => '')).slice(0, 160)}`);
  const d = await res.json();
  return (d.items ?? []).map(fathomShape);
}

/**
 * One meeting. Fathom's list endpoint has no by-id read, so this pages the list looking
 * for the recording — bounded, because an unbounded walk over someone's whole history to
 * answer one question is not a lookup, it is a crawl.
 */
export async function fathomGet(apiKey, id) {
  let cursor = null;
  for (let page = 0; page < 5; page++) {
    const url = `https://api.fathom.ai/external/v1/meetings?limit=20&include_summary=true&include_action_items=true${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`;
    const res = await fetch(url, { headers: { 'X-Api-Key': apiKey } });
    if (!res.ok) throw new Error(`fathom_${res.status}`);
    const d = await res.json();
    const hit = (d.items ?? []).find(m => String(m.recording_id) === String(id));
    if (hit) return fathomShape(hit);
    cursor = d.next_cursor;
    if (!cursor) break;
  }
  return null;
}

// ─── Fellow ─────────────────────────────────────────────────────────────────
//
// Personal keys on the customer's own subdomain (`https://{subdomain}.fellow.app/api/v1`,
// `X-API-KEY`). Per-SEAT like a mailbox: the asking member's own Fellow first, because a
// key only sees the calls its owner was on; any connection on the workspace otherwise.
// Lists are POST-with-a-body (still reads). Like Fathom, the transcript is left out: a
// briefing wants the recap, not hundreds of segments.

export async function fellowConnection(supabase, workspaceId, userId = null) {
  const { data: prov } = await supabase.from('workflow_providers').select('id').eq('name', 'fellow').maybeSingle();
  if (!prov?.id) return null;
  const q = () => supabase.from('workflow_provider_connections')
    .select('encrypted_credentials, owner_user_id')
    .eq('workspace_id', workspaceId).eq('provider_id', prov.id)
    .order('created_at', { ascending: false }).limit(1);
  let conn = null;
  if (userId) ({ data: conn } = await q().eq('owner_user_id', userId).maybeSingle());
  if (!conn) ({ data: conn } = await q().maybeSingle());
  if (!conn) return null;
  const creds = {};
  for (const [k, v] of Object.entries(conn.encrypted_credentials || {})) creds[k] = decrypt(v);
  const base = fellowApiBase(creds.fellow_subdomain || creds.subdomain);
  return creds.api_key && base ? { apiKey: creds.api_key, base } : null;
}

// Fellow's structured recap → the short prose a briefing reads.
const fellowRecapText = (recaps) => (recaps ?? []).flatMap(r => (r.sections ?? []).map(s => {
  const c = s.content;
  const body = typeof c === 'string' ? c
    : (Array.isArray(c) ? c.map(i => i?.text || i?.title || '').filter(Boolean).join('; ') : '');
  return body ? `${s.title}: ${body}` : null;
})).filter(Boolean).join('\n') || null;

const fellowShape = (r) => ({
  id: r.id ?? null,
  note_id: r.note_id ?? null,
  title: r.title ?? null,
  date: r.started_at || r.created_at || null,
  summary: fellowRecapText(r.ai_notes),
  action_items: (r.ai_notes ?? []).flatMap(x => x.sections ?? [])
    .filter(s => s.type === 'action_items' || /action/i.test(s.title || ''))
    .flatMap(s => Array.isArray(s.content) ? s.content.map(i => i?.text).filter(Boolean) : []),
});

/** Recent recordings, with their AI recap. */
export async function fellowRecent(conn, limit = 5) {
  const n = Math.min(Number(limit) || 5, 20);
  const res = await fetch(`${conn.base}/recordings`, {
    method: 'POST',
    headers: { 'X-API-KEY': conn.apiKey, 'Content-Type': 'application/json' },
    body: JSON.stringify({ pagination: { page_size: n }, include: { ai_notes: true } }),
  });
  if (!res.ok) throw new Error(`fellow_${res.status}: ${(await res.text().catch(() => '')).slice(0, 160)}`);
  const d = await res.json();
  return (d.recordings?.data ?? []).map(fellowShape);
}

/** One recording by id. */
export async function fellowGet(conn, id) {
  const res = await fetch(`${conn.base}/recording/${encodeURIComponent(id)}`, { headers: { 'X-API-KEY': conn.apiKey } });
  if (res.status === 404 || res.status === 403) return null;
  if (!res.ok) throw new Error(`fellow_${res.status}`);
  const d = await res.json();
  return d.recording ? fellowShape(d.recording) : null;
}
