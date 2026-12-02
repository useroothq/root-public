/**
 * How much of each source a backfill has read (GET-1087). The source cards say "Backfill n%", so a
 * tool connected later shows what is left to read. Measured over the window a backfill reads, from
 * what is filed and what the reader marked, so no job has to be running and it never guesses.
 *
 * Email is per mailbox: a filed message names its connection in gmail_copies. One filed before that
 * belongs to its owner's oldest mailbox, the only one anyone could have had then. A meeting is per
 * tool. Slack messages are per connection: its held history (Cloud's). A source a backfill does not
 * read (a CRM, the Slack bot) has no line.
 */
import { READABLE_MEETING_SOURCES, filedMeetingRef, loadFiledMeetingRows, loadReadMeetingRefs } from '@useroothq/core';
import { withDeadline } from './lastSynced.mjs';
import { loadCloud } from '../lib/cloud.mjs';

export const READ_WINDOW_DAYS = 180;
const MAILBOX_PROVIDERS = new Set(['gmail_oauth', 'gmail']);
const PAGE = 1000;
const MAX_ROWS = 20_000;

const providerOf = (c) => c?.provider?.name;
const line = (read, total) => ({ percent: total ? Math.floor((read / total) * 100) : 0, read, total });
const oldestFirst = (a, b) => String(a.created_at ?? '').localeCompare(String(b.created_at ?? ''));

/** The thread a read marker is about, from its external id. Pure. */
export const markedThread = (externalId) => String(externalId ?? '').replace(/^gmail_(skip_)?/, '');

/**
 * Connection id → { percent, read, total }, or nothing for a source a backfill doesn't read. Total 0
 * is a source with nothing filed to read. A thread in two mailboxes counts for the first. Pure.
 */
export function readProgressFor(conns, { emails = [], marked = new Set(), meetings = [], readRefs = new Set() } = {}) {
  const mailboxes = conns.filter(c => MAILBOX_PROVIDERS.has(providerOf(c))).sort(oldestFirst);
  const ids = new Set(mailboxes.map(c => c.id));
  const threads = new Map();
  for (const m of mailboxes) threads.set(m.id, new Set());
  const placed = new Set();
  for (const row of emails) {
    if (!row.thread || placed.has(row.thread)) continue;
    const box = ids.has(row.connection) ? row.connection
      : (mailboxes.find(m => m.owner_user_id && m.owner_user_id === row.owner_user_id) ?? mailboxes[0])?.id;
    if (!box) continue;
    placed.add(row.thread);
    threads.get(box).add(row.thread);
  }

  const out = new Map();
  for (const [id, set] of threads) out.set(id, line([...set].filter(t => marked.has(t)).length, set.size));
  for (const c of conns) {
    const source = providerOf(c);
    if (!READABLE_MEETING_SOURCES.includes(source)) continue;
    const refs = new Set(meetings.filter(r => r.source === source).map(filedMeetingRef).filter(Boolean));
    out.set(c.id, line([...refs].filter(r => readRefs.has(r)).length, refs.size));
  }
  return out;
}

async function pagedRows(query) {
  const rows = [];
  for (let from = 0; from < MAX_ROWS; from += PAGE) {
    const { data, error } = await query().order('id', { ascending: true }).range(from, from + PAGE - 1);
    if (error) throw error;
    rows.push(...(data ?? []));
    if ((data ?? []).length < PAGE) break;
  }
  return rows;
}

/** Map connection id → { percent, read, total }. A miss is an empty map, never an error. */
export async function readProgressByConnection(supabase, workspaceId, conns, { deadlineMs = 4000, now = Date.now(), slack = slackHeldByConnection } = {}) {
  const slackLines = await withDeadline(slack(supabase, workspaceId, conns), deadlineMs) ?? new Map();
  const wanted = conns?.some(c => MAILBOX_PROVIDERS.has(providerOf(c)) || READABLE_MEETING_SOURCES.includes(providerOf(c)));
  if (!wanted) return slackLines;
  const since = new Date(now - READ_WINDOW_DAYS * 86_400_000).toISOString();
  const load = Promise.all([
    pagedRows(() => supabase.from('observations').select('id, owner_user_id, thread:raw->>thread_id, connection:raw->gmail_copies->0->>connection_id')
      .eq('workspace_id', workspaceId).in('property', ['interaction.email_sent', 'interaction.email_received']).gte('observed_at', since)),
    pagedRows(() => supabase.from('observations').select('id, external_id')
      .eq('workspace_id', workspaceId).in('property', ['noema.read', 'noema.skip']).eq('source', 'gmail')),
    loadFiledMeetingRows(supabase, workspaceId, since),
    loadReadMeetingRefs(supabase, workspaceId),
  ]);
  const loaded = await withDeadline(load, deadlineMs);
  if (!loaded) return new Map();
  const [emails, markers, meetings, readRefs] = loaded;
  const out = readProgressFor(conns, { emails, marked: new Set(markers.map(m => markedThread(m.external_id))), meetings, readRefs });
  for (const [id, p] of slackLines) out.set(id, p);
  return out;
}

/** Slack messages connection id → { percent, read, total } of its held history. Empty without Cloud. */
export async function slackHeldByConnection(supabase, workspaceId, conns) {
  const out = new Map();
  const counts = (await loadCloud())?.slackBackfill?.heldCounts;
  if (!counts) return out;
  for (const c of (conns ?? []).filter(c => providerOf(c) === 'slack_personal')) {
    const { total, read } = await counts(supabase, { workspaceId, connectionId: c.id }).catch(() => ({ total: 0, read: 0 }));
    out.set(c.id, line(read, total));
  }
  return out;
}
