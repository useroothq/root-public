// Topics keep up with new calls (GET-1276).
//
// The topics layer (GET-1275, core memory/topics.mjs) is built from facts. A new call files new
// facts, so the records they are on are behind until their topics read them. Two ways they catch up:
//
//   1. queueTopics: engine v2 just filed facts on these records. Each record is consolidated once
//      the burst settles (3 minutes), so a call that files twenty facts is one topics run.
//   2. runTopicCatchUp: every 15 minutes, records with facts no topic covers yet, said in the last
//      45 days, in workspaces that use topics. Restart-proof: it reads memory_consolidated, not a
//      timer, so a deploy that drops (1) loses nothing.
//
// Older history is the backfill command's (backfillMemoryTopics.mjs), never the sweep's, so a
// workspace's first topics never quietly spend credits on years of calls.

import { createMessage, getSupabaseClient, memoryTopics, factThemes } from '@useroothq/core';
import { mayReadWorkspace } from '../lib/creditGate.mjs';

const { consolidateRecord, pendingRecords, topicWorkspaces } = memoryTopics;

const COALESCE_MS = 3 * 60_000;
const SWEEP_WINDOW_MS = 45 * 86_400_000;
const SWEEP_RECORDS = 6;
const pending = new Map();   // entityId → timer
const running = new Set();

/** The model call the topics layer makes. MEMORY_TOPICS_MODEL picks the model, else the extraction tier. */
export function topicsAsker(workspaceId) {
  const model = (process.env.MEMORY_TOPICS_MODEL || '').trim() || undefined;
  return async (prompt, feature) => {
    try {
      const msg = await createMessage({
        meter: { workspaceId }, feature, model, max_tokens: 8000,
        accept: (t) => t.includes('{'),
        messages: [{ role: 'user', content: prompt }],
      });
      return msg.content?.find?.(b => b.type === 'text')?.text || null;
    } catch (err) {
      console.warn(`[MEMORY_TOPICS] ${feature} failed:`, err.message);
      return null;
    }
  };
}

async function run(supabase, workspaceId, entityId) {
  if (running.has(entityId)) return null;
  running.add(entityId);
  try {
    const c = await consolidateRecord(supabase, workspaceId, entityId, { ask: topicsAsker(workspaceId) });
    if (c.facts || c.failed_batches) console.log(`[MEMORY_TOPICS] ${workspaceId} ${entityId}`, JSON.stringify(c));
    // The record's facts under the Pulse tags its points now carry (friction, bug, ...) join those themes
    // too (GET-1840). Never throws.
    if (c.facts) await factThemes.themeRecordTags(supabase, workspaceId, entityId);
    return c;
  } finally {
    running.delete(entityId);
  }
}

/** Facts were filed on these records: consolidate each once the burst settles. Never throws. */
export async function queueTopics(supabase, workspaceId, entityIds, deps = {}) {
  const ids = [...new Set((entityIds ?? []).filter(Boolean))];
  if (!workspaceId || !ids.length) return 0;
  if (!deps.allowBootstrap) {
    try {
      // Only where topics are in use: the first build is a person's choice (a Profile, the command).
      const used = await (deps.topicWorkspaces ?? topicWorkspaces)(supabase);
      if (!used.includes(workspaceId)) return 0;
    } catch (err) {
      console.warn('[MEMORY_TOPICS] queue:', err.message);
      return 0;
    }
  }
  for (const id of ids) {
    if (pending.has(id)) continue;
    const timer = setTimeout(() => {
      pending.delete(id);
      run(getSupabaseClient(), workspaceId, id).catch(err => console.warn('[MEMORY_TOPICS]', id, err.message));
    }, deps.delayMs ?? COALESCE_MS);
    timer.unref?.();
    pending.set(id, timer);
  }
  return ids.length;
}

/** Every 15 minutes: records behind their recent facts, in workspaces that use topics. */
export async function runTopicCatchUp({ supabase = getSupabaseClient(), deps = {} } = {}) {
  const since = new Date(Date.now() - SWEEP_WINDOW_MS).toISOString();
  let done = 0;
  for (const ws of await (deps.topicWorkspaces ?? topicWorkspaces)(supabase)) {
    const gate = await (deps.mayRead ?? mayReadWorkspace)(ws).catch(() => ({ allowed: false }));
    if (!gate?.allowed) continue;
    const behind = await (deps.pendingRecords ?? pendingRecords)(supabase, ws, { since, limit: SWEEP_RECORDS });
    let here = 0;
    for (const r of behind) {
      if (pending.has(r.entity_id)) continue;
      const c = await (deps.run ?? run)(supabase, ws, r.entity_id).catch(err => { console.warn('[MEMORY_TOPICS_CATCHUP]', r.entity_id, err.message); return null; });
      if (c) { done++; here++; }
    }
    if (here) await (deps.splitBig ?? splitBigTopics)(supabase, ws, topicsAsker(ws)).catch(err => console.warn('[MEMORY_TOPICS_SPLIT]', ws, err.message));
    // Points written from shared and private facts before 2026-11-17 (GET-1392): a few per sweep, split
    // into the team's layer and their owner's. A cheap read when there are none, so after the first
    // sweeps that cleared them this does nothing.
    await (deps.splitMixed ?? splitMixed)(supabase, ws).catch(err => console.warn('[MEMORY_TOPICS_MIXED]', ws, err.message));
  }
  return done;
}

/**
 * Topics inside an own-plan backfill (`root backfill`, GET-1276): every record with facts no topic
 * covers yet, said in the backfill's window, then the page of every topic that moved. Run inside
 * withOwnModel, so each model call is answered by the person's own Claude or ChatGPT plan, never
 * the workspace's credits. This is also how a workspace starts using topics.
 */
export async function topicsPhase(supabase, workspaceId, { windowDays = 180, onProgress = () => {}, deps = {} } = {}) {
  for (const t of pending.values()) clearTimeout(t);   // queued by this run's reads: read here instead
  pending.clear();
  const since = new Date(Date.now() - Math.max(1, windowDays) * 86_400_000).toISOString();
  const records = await (deps.pendingRecords ?? pendingRecords)(supabase, workspaceId, { since, limit: 1000 });
  const ask = deps.ask ?? topicsAsker(workspaceId);
  const total = { records: records.length, done: 0, facts: 0, beliefs_created: 0, beliefs_updated: 0, failed_batches: 0, pages: 0 };
  onProgress(total);
  for (const r of records) {
    const c = await (deps.consolidate ?? ((db, ws, id) => consolidateRecord(db, ws, id, { ask, maxFacts: 2000 })))(supabase, workspaceId, r.entity_id)
      .catch(err => { console.warn('[MEMORY_TOPICS_BACKFILL]', r.entity_id, err.message); return null; });
    total.done++;
    if (c) { total.facts += c.facts; total.beliefs_created += c.beliefs_created; total.beliefs_updated += c.beliefs_updated; total.failed_batches += c.failed_batches; }
    onProgress(total);
  }
  // A topic that grew past reading splits into sub-topics first (GET-1304), then each page is written.
  if (records.length) total.split = await (deps.splitBig ?? splitBigTopics)(supabase, workspaceId, ask).catch(() => 0);
  // Each topic's page, where a belief changed since it was written.
  if (records.length) total.pages = await (deps.refreshPages ?? refreshStalePages)(supabase, workspaceId, ask);
  onProgress(total);
  return total;
}

/** Up to `limit` mixed points of a workspace, split by audience (GET-1392). Returns splitMixedPoints' counts. */
export const MIXED_PER_SWEEP = 10;
export async function splitMixed(supabase, workspaceId, { apply = true, limit = MIXED_PER_SWEEP, ask = null } = {}) {
  const r = await memoryTopics.splitMixedPoints(supabase, workspaceId, { apply, limit, ask: ask ?? topicsAsker(workspaceId),
    log: (m) => console.log(`[MEMORY_TOPICS_MIXED] ${workspaceId} ${m}`) });
  if (r.points) console.log(`[MEMORY_TOPICS_MIXED] ${workspaceId}`, JSON.stringify({ ...r, results: undefined }));
  return r;
}

/** Split every company topic holding SPLIT_AT points or more (GET-1304). Returns how many split. */
export async function splitBigTopics(supabase, workspaceId, ask) {
  const { splitTopic, SPLIT_AT } = memoryTopics;
  const [{ data: topics }, { data: beliefs }] = await Promise.all([
    supabase.from('memory_topics').select('id, kind').eq('workspace_id', workspaceId).limit(2000),
    supabase.from('memory_beliefs').select('topic_id').eq('workspace_id', workspaceId).eq('status', 'current').limit(50000),
  ]);
  const count = new Map();
  for (const b of beliefs ?? []) count.set(b.topic_id, (count.get(b.topic_id) ?? 0) + 1);
  let n = 0;
  for (const t of topics ?? []) {
    if (t.kind === 'record' || (count.get(t.id) ?? 0) < SPLIT_AT) continue;
    const r = await splitTopic(supabase, workspaceId, t.id, { ask, log: m => console.log(`[MEMORY_TOPICS_SPLIT] ${m}`) }).catch(() => null);
    if (r?.topics?.length) n++;
  }
  return n;
}

async function refreshStalePages(supabase, workspaceId, ask) {
  const { refreshTopicSummary } = memoryTopics;
  const [topics, beliefs, people, companies] = await Promise.all([
    supabase.from('memory_topics').select('id, summary_at').eq('workspace_id', workspaceId).limit(2000),
    supabase.from('memory_beliefs').select('topic_id, updated_at').eq('workspace_id', workspaceId).eq('status', 'current').limit(50000),
    supabase.from('contacts').select('id, first_name, last_name, email').eq('workspace_id', workspaceId).limit(10000),
    supabase.from('companies').select('id, name, domain').eq('workspace_id', workspaceId).limit(10000),
  ]);
  const names = new Map([
    ...(people.data ?? []).map(p => [p.id, [p.first_name, p.last_name].filter(Boolean).join(' ') || p.email]),
    ...(companies.data ?? []).map(c => [c.id, c.name || c.domain]),
  ]);
  const changed = new Map();
  for (const b of beliefs.data ?? []) if (!changed.has(b.topic_id) || b.updated_at > changed.get(b.topic_id)) changed.set(b.topic_id, b.updated_at);
  let n = 0;
  for (const t of topics.data ?? []) {
    const last = changed.get(t.id);
    if (!last || (t.summary_at && t.summary_at >= last)) continue;
    if (await refreshTopicSummary(supabase, workspaceId, t.id, { ask, names }).catch(() => false)) n++;
  }
  return n;
}
