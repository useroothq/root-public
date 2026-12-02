// Person and company summaries after a read (GET-1273).
//
// The old meeting reader queued both summaries after it saved facts. Engine v2 (every live and
// backfilled call) and the Gmail thread reader never did, so a person's summary stayed what it was
// before their newest calls: Dominic gained 27 facts on 2026-11-11 and his summary still described
// a LinkedIn chat from a week earlier. Companies had the 15-minute catch-up; people had nothing.
//
// Three ways a summary is now kept current:
//   1. queueSummaries: a reader that saved facts names the people and companies they are on.
//      Each person is written once the burst settles (2 minutes), each company by its own timer.
//   2. flushSummaries: a process about to end (an own-plan backfill) writes everything waiting.
//   3. runPersonSummaryCatchUp: every 15 minutes, people whose newest fact is newer than their
//      summary. Restart-proof: the timers above live in memory and a deploy drops them.

import { getSupabaseClient } from '@useroothq/core';
import { scheduleCompanySummary, flushCompanySummaries, companyIdsFor } from './companySummary.mjs';
import { mayReadWorkspace } from '../lib/creditGate.mjs';

const COALESCE_MS = 2 * 60_000;
const pendingPeople = new Map();   // contactId → { timer, workspaceId }

// The person summary lives with the old reader (signals/index.mjs), which imports half the worker.
// Loaded when a summary is written, so a reader that only queues one never pays for it.
async function refreshPerson(supabase, contactId, workspaceId, opts) {
  const { refreshContactSummary } = await import('./index.mjs');
  return refreshContactSummary(supabase, contactId, workspaceId, opts);
}

/** Queue one person's summary after new facts. Coalesces bursts; never throws. */
export function schedulePersonSummary(workspaceId, contactId, delayMs = COALESCE_MS, deps = {}) {
  if (!workspaceId || !contactId || pendingPeople.has(contactId)) return;
  const write = deps.refreshPerson ?? refreshPerson;
  const timer = setTimeout(async () => {
    // Still pending while it is written, so a catch-up tick in those seconds does not buy it too.
    try { await write(getSupabaseClient(), contactId, workspaceId); }
    catch (err) { console.warn('[CONTACT_SUMMARY_ERROR]', err.message); }
    finally { if (pendingPeople.get(contactId)?.timer === timer) pendingPeople.delete(contactId); }
  }, delayMs);
  timer.unref?.();
  pendingPeople.set(contactId, { timer, workspaceId });
}

/** For the tests: who is waiting. */
export const pendingPersonSummaries = () => [...pendingPeople.keys()];

/**
 * A reader saved facts on these entities: queue the summary of every person among them and of
 * every company they are, or work at. Returns { people, companies }. Never throws.
 */
export async function queueSummaries(supabase, workspaceId, entityIds, deps = {}) {
  const ids = [...new Set((entityIds ?? []).filter(Boolean))];
  if (!workspaceId || !ids.length) return { people: 0, companies: 0 };
  try {
    const { data: people } = await supabase.from('contacts').select('id').eq('workspace_id', workspaceId).in('id', ids);
    const companies = await (deps.companyIdsFor ?? companyIdsFor)(supabase, workspaceId, ids);
    for (const p of people ?? []) (deps.schedulePerson ?? schedulePersonSummary)(workspaceId, p.id);
    for (const c of companies) (deps.scheduleCompany ?? scheduleCompanySummary)(workspaceId, c);
    return { people: (people ?? []).length, companies: companies.length };
  } catch (err) {
    console.warn('[SUMMARY_QUEUE]', err.message);
    return { people: 0, companies: 0 };
  }
}

/**
 * Write every summary still waiting, now: people first (an account's summary reads its people's
 * facts, not their summaries, so the order is only for the log), then companies. A process about to
 * end calls this, or its last people and accounts would keep their old summaries.
 */
export async function flushSummaries(supabase = getSupabaseClient(), deps = {}) {
  const write = deps.refreshPerson ?? refreshPerson;
  const waiting = [...pendingPeople];
  pendingPeople.clear();
  for (const [contactId, { timer, workspaceId }] of waiting) {
    clearTimeout(timer);
    await write(supabase, contactId, workspaceId, { force: true, defer: false })
      .catch(err => console.warn('[CONTACT_SUMMARY_ERROR]', err.message));
  }
  // And the people the 30-minute spacing pushed back (the Gmail reader's, and repeat calls).
  await (deps.flushDeferred ?? (async (sb) => (await import('./index.mjs')).flushDeferredContactSummaries(sb)))(supabase)
    .catch(err => console.warn('[CONTACT_SUMMARY_ERROR]', err.message));
  await (deps.flushCompanies ?? flushCompanySummaries)(supabase);
}

// ── Catch-up: people whose facts are newer than their summary ─────────────────────────────
const CATCH_UP_WINDOW_MS = 14 * 86_400_000;
const CATCH_UP_MAX = 20;
// A fact this new is still the reader's to queue (2 minutes) or the 30-minute spacing's to write.
// The catch-up is for what those dropped, so it waits them out instead of racing them.
const SETTLE_MS = 35 * 60_000;

/**
 * People with a live fact written since `since` that is newer than their summary (or who have none),
 * newest first: [{ workspaceId, contactId, newestFactAt }]. Pure over what it reads.
 */
export async function peopleNeedingSummary(supabase, since, { settledBy = new Date(Date.now() - SETTLE_MS).toISOString() } = {}) {
  // Facts, not documents: a sync files transcripts and notes as note.* too, unread, and a summary
  // bought for those reads nothing new.
  const { data: rows, error } = await supabase.from('claims')
    .select('workspace_id, entity_id, computed_at')
    .like('property', 'note.%')
    .is('invalid_at', null)
    .is('value->metadata->>doc_type', null)
    .gte('computed_at', since)
    .order('computed_at', { ascending: false })
    .limit(5000);
  if (error) { console.warn('[PERSON_SUMMARY_CATCHUP]', error.message); return []; }
  const newest = new Map();   // entity → { workspaceId, at }
  for (const r of rows ?? []) {
    const cur = newest.get(r.entity_id);
    if (!cur || r.computed_at > cur.at) newest.set(r.entity_id, { workspaceId: r.workspace_id, at: r.computed_at });
  }
  const ids = [...newest.keys()];
  const people = new Set(), summaryAt = new Map();
  for (let i = 0; i < ids.length; i += 200) {
    const chunk = ids.slice(i, i + 200);
    const [{ data: ps }, { data: sums }] = await Promise.all([
      supabase.from('contacts').select('id').in('id', chunk),
      supabase.from('claims').select('entity_id, value').in('entity_id', chunk).eq('property', 'summary_generated_at').is('invalid_at', null),
    ]);
    for (const p of ps ?? []) people.add(p.id);
    for (const s of sums ?? []) if (typeof s.value === 'string') summaryAt.set(s.entity_id, s.value);
  }
  const behind = [];
  for (const id of people) {
    const { workspaceId, at } = newest.get(id);
    const gen = summaryAt.get(id);
    if (new Date(at) > new Date(settledBy)) continue;
    if (!gen || new Date(at) > new Date(gen)) behind.push({ workspaceId, contactId: id, newestFactAt: at });
  }
  return behind.sort((a, b) => (a.newestFactAt < b.newestFactAt ? 1 : -1));
}

// A person tried once for their newest fact is not tried again for the same fact: an answer the
// model keeps returning empty would otherwise be bought every 15 minutes.
const triedFor = new Map();   // contactId → newestFactAt

export async function runPersonSummaryCatchUp({ supabase = getSupabaseClient(), max = CATCH_UP_MAX, deps = {} } = {}) {
  const write = deps.refreshPerson ?? refreshPerson;
  const since = new Date(Date.now() - CATCH_UP_WINDOW_MS).toISOString();
  const behind = (await (deps.peopleNeedingSummary ?? peopleNeedingSummary)(supabase, since))
    .filter(p => triedFor.get(p.contactId) !== p.newestFactAt && !pendingPeople.has(p.contactId));
  // A workspace a backfill is reading on someone's own plan writes its summaries there, at its end;
  // one out of credits gets none until it has them again.
  const skip = new Map();
  const skipped = async (ws) => {
    if (!skip.has(ws)) {
      const own = await (deps.ownBackfillRunning ?? ownBackfillRunning)(supabase, ws).catch(() => true);
      const gate = own ? null : await (deps.mayRead ?? mayReadWorkspace)(ws).catch(() => ({ allowed: false }));
      skip.set(ws, own || !gate?.allowed);
    }
    return skip.get(ws);
  };
  let written = 0, tried = 0;
  for (const { workspaceId, contactId, newestFactAt } of behind) {
    if (tried >= max) break;
    if (await skipped(workspaceId)) continue;
    tried++;
    try {
      triedFor.set(contactId, newestFactAt);
      // The 30-minute spacing holds; a person written moments ago is picked up by a later run.
      const r = await write(supabase, contactId, workspaceId, { defer: false });
      if (r?.summary) written++;
      if (r?.deferMs) triedFor.delete(contactId);
    } catch (err) {
      triedFor.delete(contactId);   // an outage: try again next run
      console.warn('[PERSON_SUMMARY_CATCHUP]', contactId, err.message);
    }
  }
  if (written) console.log(`[PERSON_SUMMARY_CATCHUP] ${written} of ${behind.length} person summar(ies) behind their facts written`);
  return { behind: behind.length, written };
}

/** Whether an own-plan backfill is reading this workspace now. */
async function ownBackfillRunning(supabase, workspaceId) {
  const { data, error } = await supabase.from('contact_enrichment_jobs').select('job_id')
    .eq('workspace_id', workspaceId).eq('status', 'own_model_running').limit(1);
  if (error) throw new Error(error.message);
  return (data ?? []).length > 0;
}

/** For the tests: forget who was tried. */
export const resetPersonCatchUp = () => { triedFor.clear(); for (const { timer } of pendingPeople.values()) clearTimeout(timer); pendingPeople.clear(); };
