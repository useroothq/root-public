// A first look at a new person (GET-1322): seconds after Google connects, a written profile of them,
// the way Fyxer greets a new user. It reads their mail's headers and short previews (never a body)
// and their calendar, counts in code (core firstLookDigest), and has one model call write it up as
// their About you page, marked as a draft. The hourly page writer (selfPages.mjs) later updates that
// same page from their calls, keeping what is still true.
//
// A person who already has an About you page gets that page back: nothing is rewritten.

import { createMessage, firstLookDigest, buildFirstLookPrompt, pageTitle, asDraft, withoutDraft, PROFILE_FOLDER, recordContextVersion } from '@useroothq/core';
import { googleClientFor } from '../utils/googleClient.mjs';
import { gmailMessageToData } from '../services/gmailSync.mjs';
import { historyStart, importPolicy } from '../services/importPolicy.mjs';
import { listEvents } from '../services/calendarSync.mjs';

const DAY = 86_400_000;
const PAGE = 25;
const must = ({ data, error }) => { if (error) throw error; return data ?? []; };

/** This person's About you page, or null. */
export async function aboutYouPage(sb, ws, userId) {
  return must(await sb.from('workspace_context_files').select('id, title, body, updated_at').eq('workspace_id', ws).eq('folder', PROFILE_FOLDER)
    .contains('shared_user_ids', [userId]).limit(1))[0] ?? null;
}

/** Headers and previews, newest first: a few pages of what they sent, and of what came in. */
async function mailHeaders(sb, conn, { pages = 3, since = 0 } = {}) {
  const client = await googleClientFor(sb, conn);
  if (!client) return [];
  const read = async (query) => {
    const out = [];
    let token = null;
    for (let p = 0; p < pages; p++) {
      const res = await client.tools.execute('GMAIL_FETCH_EMAILS', {
        userId: String(conn.owner_user_id ?? ''), connectedAccountId: conn.composio_connection_id,
        arguments: { query: query + ' after:' + Math.floor(since / 1000), max_results: PAGE, include_payload: false, ...(token ? { page_token: token } : {}) },
      });
      if (res?.successful === false) break;
      const data = res?.data || res?.response_data || {};
      out.push(...(data.messages || data.items || []));
      token = data.nextPageToken || data.next_page_token || null;
      if (!token) break;
    }
    return out;
  };
  const [sent, received] = await Promise.all([read('in:sent newer_than:90d'), read('newer_than:30d -in:sent')]);
  return [...sent, ...received].map((m) => {
    const d = gmailMessageToData(m);
    // Headers and the short preview only: the body never reaches the model here.
    const preview = m.preview && typeof m.preview === 'object' ? m.preview.body : m.preview;
    const at = d.messageTimestamp;
    return { from: d.from, to: d.to, cc: d.cc, subject: d.subject, snippet: String(m.snippet ?? preview ?? '').slice(0, 160),
      date: /^\d{12,}$/.test(String(at ?? '')) ? new Date(Number(at)).toISOString() : (at ?? null) };
  });
}

async function calendarEvents(sb, conn, now, since) {
  const client = await googleClientFor(sb, conn);
  if (!client) return [];
  return listEvents(client, conn, { timeMin: new Date(Math.max(now - 90 * DAY, since)).toISOString(), timeMax: new Date(now).toISOString() });
}

/**
 * Write (or return) this person's first look. { body, existing?, empty? }. `deps` for tests:
 * mailHeaders, calendarEvents, write (system, user) → markdown.
 */
export async function firstLook(sb, ws, userId, { now = Date.now(), deps = {} } = {}) {
  const have = await aboutYouPage(sb, ws, userId);
  if (have) return { body: withoutDraft(have.body), existing: true };
  const conns = must(await sb.from('workflow_provider_connections')
    .select('id, workspace_id, owner_user_id, managed_by, composio_connection_id, account_email, workflow_providers!inner(name)')
    .eq('workspace_id', ws).eq('owner_user_id', userId).in('workflow_providers.name', ['gmail_oauth', 'google_calendar']));
  const policy = await importPolicy(sb, ws);
  const since = historyStart(policy, new Date(now));
  const gmail = conns.filter((c) => c.workflow_providers?.name === 'gmail_oauth');
  const cal = conns.find((c) => c.workflow_providers?.name === 'google_calendar') ?? null;
  const user = must(await sb.from('users').select('name, email').eq('id', userId).limit(1))[0] ?? {};
  const [messages, events] = await Promise.all([
    policy.mail !== false && gmail[0] ? (deps.mailHeaders ?? mailHeaders)(sb, gmail[0], { since }).catch((err) => { console.warn('[FIRST_LOOK] mail:', err?.message || err); return []; }) : [],
    policy.calendar !== false && cal ? (deps.calendarEvents ?? calendarEvents)(sb, cal, now, since).catch((err) => { console.warn('[FIRST_LOOK] calendar:', err?.message || err); return []; }) : [],
  ]);
  const me = { name: user.name ?? null, email: gmail[0]?.account_email ?? user.email ?? null, emails: [user.email, ...gmail.map((g) => g.account_email)].filter(Boolean) };
  const digest = firstLookDigest({ me, messages, events, now });
  if (!digest.people.length && !digest.recurring.length) return { body: null, empty: true };
  const p = buildFirstLookPrompt({ name: me.name, email: me.email, digest });
  const md = await (deps.write ?? write)(p.system, p.user, { workspaceId: ws, userId });
  const title = pageTitle(md);
  const body = asDraft(md, `a first look from your email headers and calendar, not your emails' text. Only you can see it.`);
  const file = must(await sb.from('workspace_context_files').insert({ workspace_id: ws, title, body, kind: 'reference', folder: PROFILE_FOLDER,
    visibility: 'people', shared_user_ids: [userId], created_by: userId, updated_by: userId }).select('*').single());
  await recordContextVersion(sb, ws, file, { kind: 'root', name: 'Root', changelog: `First look from ${digest.counted.messages} emails and ${digest.counted.events} meetings` }).catch(() => {});
  console.log(`[FIRST_LOOK] ${ws} ${userId}: ${digest.people.length} people, ${digest.recurring.length} recurring meetings`);
  return { body: md };
}

async function write(system, user, meter) {
  // The writing model, before any runner is connected: one call, about a cent (GET-1322).
  const msg = await createMessage({ meter, feature: 'first-look', tier: 'writing',
    max_tokens: 1800, system, messages: [{ role: 'user', content: user }] });
  const text = (msg.content?.find?.((b) => b.type === 'text')?.text ?? '').trim();
  if (!pageTitle(text)) throw new Error('no page in the answer');
  return text;
}
