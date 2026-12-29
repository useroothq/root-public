// The history sync as the app sees it (GET-1087): the top-right button's "Syncing…" and the
// Sync done pop-up. Read from the sync's job rows; what landed is counted from the graph, so the
// numbers are what the workspace actually holds, not what one job reported.
import { READABLE_MEETING_SOURCES } from '@useroothq/core';
import { countConversationsInWindow, countMeetingsInWindow, distinctMeetingCount, MESSAGES_PER_THREAD, SYNC_SOURCES, SYNC_WINDOW_DAYS } from './historyBackfill.mjs';

const ACTIVE = new Set(['pending', 'running']);

/** Running, done or failed, from the job rows, newest first. Pure. */
export function syncStateOf(jobs) {
  if (!jobs?.length) return 'none';
  if (jobs.some(j => ACTIVE.has(j.status))) return 'running';
  if (jobs.some(j => j.status === 'paused_trial_ended')) return 'stopped';
  return jobs.some(j => j.status === 'done') ? 'done' : 'failed';
}

// The tools whose history can be read. A later sync of anything else says nothing: there is nothing
// on offer. Provider names, as the connect flow writes them in a job's reason (`connect:<provider>`).
const READ_TOOLS = new Set(['gmail_oauth', 'gmail', ...READABLE_MEETING_SOURCES]);
const toolOf = (reason) => String(reason ?? '').match(/^connect:(.+)$/)?.[1] ?? null;

/**
 * What the pop-up has to say, from the job rows, newest first. Pure.
 *   The first time: the whole Sync done, however many syncs finished before anyone looked.
 *   After that: each finished sync nobody has seen, once, naming its tool. Seen means seen by this
 *   sync, not by this person: `unseen` is what the close marks, so the next sync can speak again.
 *   A later sync of a tool with no history to read is silent.
 */
export function syncNews(jobs) {
  const done = (jobs ?? []).filter(j => j.status === 'done');
  // import_history jobs read automatically on the server; never show the legacy local-runner Sync complete dialog for them.
  const unseen = done.filter(j => !j.sync_seen_at && j.reason !== 'import_history');
  const first = !done.some(j => j.sync_seen_at || j.reason === 'import_history');
  const tools = [...new Set(unseen.map(j => toolOf(j.reason)).filter(t => READ_TOOLS.has(t)))];
  return { first, unseen, tools, seen: !unseen.length || (!first && !tools.length) };
}

/** The tools a running sync is pulling from. A miss is an empty list: this is detail, never a failure. */
async function syncSources(supabase, workspaceId, ownerUserId) {
  try {
    let q = supabase.from('workflow_provider_connections')
      .select('name, account_email, workflow_providers!inner(name)')
      .eq('workspace_id', workspaceId).eq('is_verified', true)
      .in('workflow_providers.name', SYNC_SOURCES);
    if (ownerUserId) q = q.eq('owner_user_id', ownerUserId);
    const { data } = await q;
    return (data ?? []).map(c => ({ tool: c.workflow_providers?.name, account: c.account_email ?? null }));
  } catch { return []; }
}

/**
 * How many of a running sync's sources are finished (GET-1087), from the job's lanes: every source the
 * run reads, pending until it is done or failed. A source a run skips is not one of them. Lanes are
 * per account, but a whole-mailbox source moves them together, so the first account's lanes are the
 * run's. Null when the run has none to count: then there is no bar, not a guess. Pure.
 */
export function sourcesFinished(jobs) {
  const running = (jobs ?? []).find(j => j.status === 'running' && j.lanes && typeof j.lanes === 'object');
  if (!running) return null;
  const lanes = Object.values(running.lanes).filter(l => l && l.status !== 'skipped');
  if (!lanes.length) return null;
  return { done: lanes.filter(l => l.status === 'done' || l.status === 'failed').length, total: lanes.length };
}

const FINISHED = new Set(['done', 'failed']);
const clamp01 = (x) => (Number.isFinite(x) ? Math.min(1, Math.max(0, x)) : 0);

/** How much of one source is filed, 0 to 1, from what the worker wrote (GET-1196). Pure. */
export function sourceShare(s) {
  if (!s || FINISHED.has(s.status)) return s ? 1 : 0;
  const total = Number(s.total), done = Number(s.done);
  if (!(total > 0) || !(done >= 0)) return 0;
  const parts = Math.max(1, Number(s.parts) || 1);
  const part = Math.min(parts - 1, Math.max(0, Number(s.part) || 0));
  return clamp01((part + clamp01(done / total)) / parts);
}

/**
 * How far a running sync is, out of 100 (GET-1196). Every source the run reads is an equal part:
 * a finished one is all of its part, a running one the share of what it listed that is filed (the
 * mailbox's messages, the calendar's events, the notetaker's meetings), and one that has not
 * listed yet nothing. So the number only moves on work done, never on time. 99 at most until the
 * job itself is done. A worker that predates state.progress: finished lanes of all lanes. Null when
 * there is nothing to count. `done`/`total` are the running source's own count, when it has one. Pure.
 */
export function runProgress(job) {
  if (!job || job.status !== 'running') return null;
  const sources = job.progress?.sources && typeof job.progress.sources === 'object'
    ? Object.entries(job.progress.sources).filter(([, s]) => s && s.status !== 'skipped') : [];
  if (sources.length) {
    const share = sources.reduce((sum, [, s]) => sum + sourceShare(s), 0) / sources.length;
    const [source, now] = sources.find(([, s]) => s.status === 'running' && Number(s.total) > 0) ?? [];
    return {
      percent: Math.min(99, Math.floor(share * 100)),
      ...(now ? { done: Math.min(Number(now.done) || 0, Number(now.total)), total: Number(now.total), unit: now.unit ?? null, source } : {}),
    };
  }
  const lanes = sourcesFinished([job]);
  if (!lanes) return null;
  return { percent: Math.min(99, Math.floor((lanes.done / lanes.total) * 100)) };
}

/** What the Syncing… button opens. Waiting in line, or running, and since when. Pure. */
export function syncProgress(jobs, { email_threads, meetings, sources }) {
  const active = (jobs ?? []).filter(j => ACTIVE.has(j.status));
  if (!active.length) return null;
  const queued = !active.some(j => j.status === 'running');
  const current = active.find(j => j.status === 'running') ?? active[0];
  return {
    queued,
    started_at: active[active.length - 1].created_at ?? null,
    read_from: current?.read_from ?? null,
    window_days: current?.window_days ?? null,
    email_threads, meetings, sources,
    // Kept for older clients: the bar used to be finished sources of the run's sources.
    finished: sourcesFinished(active),
    // The bar (GET-1196): percent, and the running source's own count when it has one.
    percent: null, done: null, total: null, unit: null, source: null,
    ...(queued ? {} : runProgress(current)),
  };
}

/** The conversations a set of syncs filed, by when they landed. A read's quote says what is unread. */
async function newConversations(supabase, workspaceId, jobs) {
  const starts = jobs.map(j => j.sync_started_at).filter(Boolean).sort();
  const ends = jobs.map(j => j.sync_finished_at).filter(Boolean).sort();
  if (!starts.length || !ends.length) return 0;
  const landed = (q) => q.eq('workspace_id', workspaceId).gte('ingested_at', starts[0]).lte('ingested_at', ends[ends.length - 1]);
  const { count: emails } = await landed(supabase.from('observations').select('id', { count: 'exact', head: true }))
    .in('property', ['interaction.email_sent', 'interaction.email_received']);
  const { data: rows } = await landed(supabase.from('observations').select('id, source_ref, external_id'))
    .eq('property', 'interaction.meeting_held').in('source', READABLE_MEETING_SOURCES).limit(5000);
  return Math.round((emails ?? 0) / MESSAGES_PER_THREAD) + distinctMeetingCount(rows);
}

async function syncJobs(supabase, workspaceId, ownerUserId, viewerUserId = null) {
  const { data } = await supabase.from('contact_enrichment_jobs')
    .select('job_id, status, window_days, created_at, updated_at, owner_user_id:state->>owner_user_id, scope:state->approval->>scope, read_from:state->approval->>readFrom, lanes:state->contacts->0->sources, progress:state->progress, reason:state->>reason, sync_seen_at:state->>sync_seen_at, sync_started_at:state->>sync_started_at, sync_finished_at:state->>sync_finished_at')
    .eq('workspace_id', workspaceId)
    .or('state->>sync_only.eq.true,state->>reason.eq.import_history')
    .order('created_at', { ascending: false })
    .limit(20);
  // import_history jobs always stamp state.owner_user_id with the actor's id (even for founders),
  // whereas workspace sync_only jobs leave owner_user_id null. Filter in JS so founders see both.
  return (data ?? []).filter(j => {
    const owner = j.owner_user_id ?? null;
    if (ownerUserId) return owner === ownerUserId;
    if (j.reason === 'import_history') return !owner || j.scope !== 'personal' || (viewerUserId && owner === viewerUserId);
    return !owner;
  });
}

export async function syncStatus(supabase, workspaceId, ownerUserId = null, viewerUserId = null) {
  const jobs = await syncJobs(supabase, workspaceId, ownerUserId, viewerUserId);
  const state = syncStateOf(jobs);
  if (state === 'none') return { state, counts: null, seen: false, finished_at: null };

  const since = new Date(Date.now() - SYNC_WINDOW_DAYS * 86400_000).toISOString();
  const [{ count: accounts }, { count: people }, conv, meetings] = await Promise.all([
    supabase.from('entities').select('id', { count: 'exact', head: true })
      .eq('workspace_id', workspaceId).eq('type', 'company').eq('status', 'active'),
    supabase.from('contacts').select('id', { count: 'exact', head: true }).eq('workspace_id', workspaceId),
    countConversationsInWindow(supabase, workspaceId, since),
    countMeetingsInWindow(supabase, workspaceId, since),
  ]);
  const news = syncNews(jobs);
  const fresh = news.seen || news.first ? 0 : await newConversations(supabase, workspaceId, news.unseen);
  const sources = state === 'running' ? await syncSources(supabase, workspaceId, ownerUserId) : [];
  return {
    state,
    counts: { accounts: accounts ?? 0, people: people ?? 0, conversations: (conv.email_thread ?? 0) + (conv.call ?? 0) + meetings },
    // Once per sync, not once per person: a tool connected later has its own pop-up.
    seen: news.seen || (!news.first && !fresh),
    // A later connection: the tools and what they brought. Null on the first sync, which says it all.
    latest: news.first || news.seen || !fresh ? null : { tools: news.tools, new_conversations: fresh },
    finished_at: jobs.find(j => j.sync_finished_at)?.sync_finished_at ?? null,
    progress: syncProgress(jobs, { email_threads: conv.email_thread ?? 0, meetings: meetings ?? 0, sources }),
  };
}

export async function markSyncSeen(supabase, workspaceId, ownerUserId = null, viewerUserId = null) {
  const { unseen } = syncNews(await syncJobs(supabase, workspaceId, ownerUserId, viewerUserId));
  for (const job of unseen) {
    const { data: row } = await supabase.from('contact_enrichment_jobs').select('state').eq('job_id', job.job_id).maybeSingle();
    await supabase.from('contact_enrichment_jobs')
      .update({ state: { ...(row?.state ?? {}), sync_seen_at: new Date().toISOString() } })
      .eq('job_id', job.job_id);
  }
  return unseen.length > 0;
}
