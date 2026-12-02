// The account summary — the "Summary" line in the account page's AI Overview (GET-223).
//
// People had a memory summary; companies never did, so every account read "No summary yet".
// It is written from the same facts the account record shows (listAccountNotes: the
// company's own claims + its people's deal claims) and its recent activity.
//
// When it is written, and nothing else:
//   1. new facts land on the company or its people  → scheduleCompanySummary (extraction)
//   2. an account's stage changes                   → runCompanySummaryStageSweep (every 15 min,
//                                                     acts only on accounts whose stage moved)
//   3. someone presses refresh on the account page  → POST /internal/company-summary
// Nothing rewrites a summary on a timer when nothing changed.
//
// Storage: state observations on the company entity (memory_summary, summary_generated_at,
// summary_stage), projected to claims like every other company field. The companies view
// has no column for it; applyCompanyOverlay reads the claims.

import { teamReadContext } from '@useroothq/core';
import { listAccountNotes, listActivities, recordObservation, activityDirection,
  normalizeStage, stageRank, getSupabaseClient } from '@useroothq/core';
import { read, parseProse, acceptsProse } from '../noema/read.mjs';
import { loadOurSide, ourSideLabel } from './extractionText.mjs';
import { openDealsOf, refreshDealOverview } from './dealOverview.mjs';
import { summaryFacts, factLine, accountsBehind, pulseFor } from './summaryInputs.mjs';

// Facts arriving from one conversation come in bursts (a transcript persists part by part).
// Wait this long after the first so the summary reads the whole conversation.
const COALESCE_MS = 2 * 60_000;
// Two rewrites of one account are at least this far apart unless the stage moved or a
// person asked. A later trigger inside the window is deferred to its end, never dropped.
const MIN_INTERVAL_MS = 10 * 60_000;

const pending = new Map();   // companyId → { timer, workspaceId }

/** Queue a summary refresh after new facts. Coalesces bursts; never throws. */
export function scheduleCompanySummary(workspaceId, companyId, delayMs = COALESCE_MS) {
  if (!workspaceId || !companyId || pending.has(companyId)) return;
  const timer = setTimeout(async () => {
    pending.delete(companyId);
    try {
      const r = await refreshCompanySummary(getSupabaseClient(), workspaceId, companyId, { reason: 'facts' });
      if (r?.deferMs) scheduleCompanySummary(workspaceId, companyId, r.deferMs);
    } catch (err) {
      console.warn('[COMPANY_SUMMARY_ERROR]', err.message);
    }
  }, delayMs);
  timer.unref?.();
  pending.set(companyId, { timer, workspaceId });
}

/**
 * Write every summary still waiting, now. A process about to end calls this: an own-plan backfill
 * (GET-1085) does, or its last accounts would get no summary, and its summaries belong on its plan.
 */
export async function flushCompanySummaries(supabase = getSupabaseClient()) {
  const waiting = [...pending];
  pending.clear();
  for (const [companyId, { timer, workspaceId }] of waiting) {
    clearTimeout(timer);
    await refreshCompanySummary(supabase, workspaceId, companyId, { reason: 'manual' })
      .catch(err => console.warn('[COMPANY_SUMMARY_ERROR]', err.message));
  }
}

async function currentSummaryState(supabase, companyId) {
  const { data } = await supabase.from('claims')
    .select('property, value')
    .eq('entity_id', companyId)
    .in('property', ['memory_summary', 'summary_generated_at', 'summary_stage'])
    .is('invalid_at', null);
  const by = Object.fromEntries((data || []).map(r => [r.property, r.value]));
  return { summary: by.memory_summary ?? null, generatedAt: by.summary_generated_at ?? null, stage: by.summary_stage ?? null };
}

/** The account's stage: the furthest any of its people has reached. */
function accountStage(contacts) {
  let best = null;
  for (const c of contacts) {
    const s = normalizeStage(c.pipeline_stage);
    if (s && stageRank(s) > stageRank(best)) best = s;
  }
  return best;
}

const personName = (c) => [c.first_name, c.last_name].filter(Boolean).join(' ') || c.email || 'a contact';

/**
 * Write (or rewrite) one account's summary.
 * reason: 'facts' | 'stage' | 'manual'. 'manual' always writes.
 * Returns { summary } when written, { skipped } when not, { deferMs } when too soon.
 */
export async function refreshCompanySummary(supabase, workspaceId, companyId, { reason = 'facts' } = {}) {
  const { data: company } = await supabase.from('companies')
    .select('id, name, domain, industry').eq('workspace_id', workspaceId).eq('id', companyId).maybeSingle();
  if (!company?.name) return { skipped: 'no company' };

  const { data: contactRows } = await supabase.from('contacts')
    .select('id, first_name, last_name, email, job_title, pipeline_stage')
    .eq('workspace_id', workspaceId).eq('company_id', companyId);
  const contacts = contactRows || [];
  const stage = accountStage(contacts);

  const prev = await currentSummaryState(supabase, companyId);
  if (reason !== 'manual') {
    // A stage change REWRITES a summary; it never writes a first one. CRM syncs re-send
    // unchanged stages for every contact, and a first summary for each would be a paid
    // backfill nobody approved. First summaries come from new facts or a person asking.
    if (reason === 'stage' && !prev.summary) return { skipped: 'no summary yet' };
    if (reason === 'stage' && prev.stage === stage) return { skipped: 'stage unchanged' };
    const age = prev.generatedAt ? Date.now() - new Date(prev.generatedAt).getTime() : Infinity;
    if (reason === 'facts' && age < MIN_INTERVAL_MS) return { deferMs: MIN_INTERVAL_MS - age + 1000 };
  }

  const contactIds = contacts.map(c => c.id);
  const nameById = new Map(contacts.map(c => [c.id, personName(c)]));
  const since = new Date(Date.now() - 30 * 86_400_000).toISOString();
  const [notes, acts, ourSide] = await Promise.all([
    // Shown to the whole team → built from what the whole team may read (GET-253).
    listAccountNotes(supabase, workspaceId, companyId, contactIds, {}, teamReadContext(workspaceId)),
    contactIds.length ? listActivities(supabase, { contactIds, since, limit: 15 }, teamReadContext(workspaceId)) : Promise.resolve([]),
    loadOurSide(supabase, workspaceId),
  ]);
  // Every writer's facts, newest first (GET-1255): a meeting reader's, an agent's, a person's.
  const facts = summaryFacts(notes, 25);
  if (!facts.length && !acts.length) return { skipped: 'nothing to summarize' };

  const we = ourSideLabel(ourSide);
  const factLines = facts.map(f => factLine(f, nameById)).join('\n');
  const actLines = acts.slice(0, 10).map(a => {
    const person = nameById.get(a.contact_id) || 'someone at the company';
    const from = activityDirection(a) === 'sent' ? `${we} → ${person}` : `${person} → ${we}`;
    const when = new Date(a.occurred_at).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
    return `- ${from}: ${a.activity_type}${a.description ? `: ${String(a.description).slice(0, 200)}` : ''} (${when})`;
  }).join('\n');
  const people = contacts.slice(0, 8).map(c => `${personName(c)}${c.job_title ? ` (${c.job_title})` : ''}`).join(', ');

  // ONE SUMMARY, 3–5 SENTENCES (GET-792, GET-797): the account page's AI Overview is this paragraph
  // and nothing else, so it carries what the "what we know / what they want / key concerns" lists did.
  // A portrait of the company, not a log (GET-1281): what they are, what they are to us, who
  // matters there, what they want and what worries them, then one line on where it stands.
  const pulse = await pulseFor(supabase, workspaceId, companyId).catch(() => []);
  const pulseLines = pulse.map(p => `- ${p.topic}: ${p.text}`).join('\n');
  const prompt = `Write a short portrait of ${company.name} for anyone at ${ourSide?.companyName || 'our company'}: 3 to 5 sentences, one paragraph of plain prose, no markdown, no bullets, no headings.
Say what ${company.name} is (what they do, for whom, how big when known), what they are to us${stage ? ` (stage: ${stage})` : ''}, who matters there, what they want from us and what worries or blocks them. End with one sentence on where things stand now.
It is not a log: never list or count meetings, emails or messages.
Use only what is written below. Do not guess at anything that is not stated. A fact about how they want our product, our reports or our service to work is a request to us: name it as their request.${people ? `\n\nPeople at ${company.name}: ${people}` : ''}${pulseLines ? `\n\nWhat we know about ${company.name}, by topic:\n${pulseLines}` : ''}${factLines ? `\n\nFacts on the account record, newest first:\n${factLines}` : ''}${actLines ? `\n\nRecent activity (for the last sentence only):\n${actLines}` : ''}\n\nSummary:`;

  // A summary has no shape to check, so the only unusable answer is no answer — and 'empty answer'
  // was a string in a return value nobody stores, gone with the next container (GET-320).
  const result = await read({
    supabase, workspaceId,
    feature: 'company-memory-summary',
    meterAs: 'signal-extraction',
    accept: acceptsProse,
    parse: parseProse,
    maxTokens: 360,
    prompt,
  });
  // An outage still throws: the refresh button on the account page answers 502 for it, and a
  // skip there would read to the rep as "there is nothing to say about this account".
  if (!result.ok && result.reason === 'unavailable') throw new Error(`company summary unavailable (${companyId})`);
  if (!result.ok) return { skipped: 'empty answer' };
  const summary = result.value;

  const now = new Date().toISOString();
  const base = { workspaceId, entityId: companyId, kind: 'state', source: 'company_summary', method: 'inference', observedAt: now };
  await recordObservation(supabase, { ...base, property: 'memory_summary', value: summary });
  await recordObservation(supabase, { ...base, property: 'summary_generated_at', value: now });
  if (stage) await recordObservation(supabase, { ...base, property: 'summary_stage', value: stage });

  console.log(`[COMPANY_SUMMARY] ${reason} — ${company.name} (${companyId})`);
  // What the account learned changes its deals too (GET-1170): their summaries are rewritten now,
  // from the same facts, so a deal page never waits for one. After new facts only, never on a stage
  // sweep or a refresh press; a failure leaves the account's summary standing.
  if (reason === 'facts') {
    try {
      for (const dealId of await openDealsOf(supabase, workspaceId, companyId)) {
        await refreshDealOverview(supabase, workspaceId, companyId, dealId)
          .catch(err => console.warn('[DEAL_OVERVIEW_ERROR]', dealId, err.message));
      }
    } catch (err) { console.warn('[DEAL_OVERVIEW_ERROR]', err.message); }
  }
  return { summary, generated_at: now };
}

/** The accounts the given people or companies belong to. */
export async function companyIdsFor(supabase, workspaceId, entityIds) {
  const ids = [...new Set(entityIds.filter(Boolean))];
  if (!ids.length) return [];
  const [{ data: cos }, { data: people }] = await Promise.all([
    supabase.from('companies').select('id').eq('workspace_id', workspaceId).in('id', ids),
    supabase.from('contacts').select('company_id').eq('workspace_id', workspaceId).in('id', ids).not('company_id', 'is', null),
  ]);
  return [...new Set([...(cos || []).map(c => c.id), ...(people || []).map(p => p.company_id)])];
}

// Reaches back a little past the cron interval so a slow tick never leaves a gap.
const STAGE_SWEEP_WINDOW_MS = 16 * 60_000;
const STAGE_SWEEP_MAX = 50;

/**
 * Stage changes come from many writers (stage derivation, CRM sync, lifecycle rules, a rep's
 * edit), so this reads the result — recent pipeline_stage observations — instead of hooking
 * each writer. Only accounts whose stage actually moved are rewritten.
 */
/**
 * Entities whose facts were retired since `since` (a supersede, a re-sort, a manual review), by
 * workspace. Their account's summary describes facts that are no longer true (2026-10-08).
 */
export async function entitiesWithRetiredFacts(supabase, since) {
  const { data, error } = await supabase.from('claims')
    .select('workspace_id, entity_id')
    .like('property', 'note.%')
    .gte('invalid_at', since)
    .limit(1000);
  if (error) { console.warn('[COMPANY_SUMMARY_SWEEP]', error.message); return new Map(); }
  const byWs = new Map();
  for (const r of data || []) {
    if (!byWs.has(r.workspace_id)) byWs.set(r.workspace_id, new Set());
    byWs.get(r.workspace_id).add(r.entity_id);
  }
  return byWs;
}

export async function runCompanySummaryStageSweep() {
  const supabase = getSupabaseClient();
  const since = new Date(Date.now() - STAGE_SWEEP_WINDOW_MS).toISOString();
  const { data, error } = await supabase.from('observations')
    .select('workspace_id, entity_id')
    .eq('property', 'pipeline_stage')
    .gte('ingested_at', since)
    .limit(1000);
  if (error) { console.warn('[COMPANY_SUMMARY_SWEEP]', error.message); return; }

  const byWs = new Map();
  for (const r of data || []) {
    if (!byWs.has(r.workspace_id)) byWs.set(r.workspace_id, new Set());
    byWs.get(r.workspace_id).add(r.entity_id);
  }
  // Accounts whose facts were retired in the window too: the summary must stop describing them.
  for (const [ws, ids] of await entitiesWithRetiredFacts(supabase, since)) {
    if (!byWs.has(ws)) byWs.set(ws, new Set());
    for (const id of ids) byWs.get(ws).add(id);
  }
  let written = 0, seen = 0;
  for (const [ws, entities] of byWs) {
    const companyIds = await companyIdsFor(supabase, ws, [...entities]);
    for (const cid of companyIds) {
      if (seen++ >= STAGE_SWEEP_MAX) break;
      try {
        const r = await refreshCompanySummary(supabase, ws, cid, { reason: 'stage' });
        if (r?.summary) written++;
      } catch (err) {
        console.warn('[COMPANY_SUMMARY_SWEEP]', cid, err.message);
      }
    }
  }
  if (written) console.log(`[COMPANY_SUMMARY_SWEEP] ${written} account(s) rewritten after a stage change or retired facts`);
}

// ── Catch-up: accounts whose facts are newer than their summary (GET-1255) ──────────────────
// The 2-minute wait after new facts is a timer in this process, so a deploy or a restart drops every
// summary still waiting, and an account whose first facts landed on its people (not a rollup
// category) was never queued at all. This reads the data instead: every account with a live fact
// written in the window that is newer than its summary gets one. Capped per run, so a first deploy
// writes the missing ones over a few runs instead of all at once.
const CATCH_UP_WINDOW_MS = 14 * 86_400_000;
const CATCH_UP_MAX = 20;

/** The accounts behind their facts, newest first. Exported for the tests. */
export async function accountsNeedingSummary(supabase, since) {
  const { data: rows, error } = await supabase.from('claims')
    .select('workspace_id, entity_id, computed_at')
    .like('property', 'note.%')
    .is('invalid_at', null)
    .gte('computed_at', since)
    .limit(5000);
  if (error) { console.warn('[ACCOUNT_SUMMARY_CATCHUP]', error.message); return []; }
  if (!rows?.length) return [];
  const ids = [...new Set(rows.map(r => r.entity_id))];
  const companyOf = new Map();
  const companyIds = new Set();
  for (let i = 0; i < ids.length; i += 200) {
    const chunk = ids.slice(i, i + 200);
    const [{ data: cos }, { data: people }] = await Promise.all([
      supabase.from('companies').select('id').in('id', chunk),
      supabase.from('contacts').select('id, company_id').in('id', chunk).not('company_id', 'is', null),
    ]);
    for (const c of cos || []) companyIds.add(c.id);
    for (const p of people || []) companyOf.set(p.id, p.company_id);
  }
  const accounts = [...new Set([...companyIds, ...companyOf.values()])];
  const summaryAt = new Map();
  for (let i = 0; i < accounts.length; i += 200) {
    const { data } = await supabase.from('claims')
      .select('entity_id, value')
      .in('entity_id', accounts.slice(i, i + 200))
      .eq('property', 'summary_generated_at')
      .is('invalid_at', null);
    for (const r of data || []) if (typeof r.value === 'string') summaryAt.set(r.entity_id, r.value);
  }
  return accountsBehind(rows, { companyOf, companyIds, summaryAt });
}

// An account tried once for its newest fact is not tried again for the same fact: an answer the
// model keeps returning empty would otherwise be bought every 15 minutes.
const triedFor = new Map();   // companyId → newestFactAt

export async function runAccountSummaryCatchUp({ supabase = getSupabaseClient(), max = CATCH_UP_MAX } = {}) {
  const since = new Date(Date.now() - CATCH_UP_WINDOW_MS).toISOString();
  const behind = (await accountsNeedingSummary(supabase, since)).filter(a => triedFor.get(a.companyId) !== a.newestFactAt);
  let written = 0;
  for (const { workspaceId, companyId, newestFactAt } of behind.slice(0, max)) {
    try {
      triedFor.set(companyId, newestFactAt);
      // 'facts': the same rules as the timer path, the 10-minute spacing included.
      const r = await refreshCompanySummary(supabase, workspaceId, companyId, { reason: 'facts' });
      if (r?.summary) written++;
      if (r?.deferMs) triedFor.delete(companyId);   // too soon after the last one: the next run writes it
    } catch (err) {
      triedFor.delete(companyId);                   // an outage: try again next run
      console.warn('[ACCOUNT_SUMMARY_CATCHUP]', companyId, err.message);
    }
  }
  if (written) console.log(`[ACCOUNT_SUMMARY_CATCHUP] ${written} of ${behind.length} account(s) behind their facts written`);
  return { behind: behind.length, written };
}
