// "Root memory" (GET-1375): a workflow step that opens memory for the AI step after it.
//
// Calls, emails, meetings and note-taker notes are already in Root memory, so this step fetches
// nothing new. It does two things:
//   1. It says what memory holds for this run (the deal and its account, a period's closed deals, or
//      a table's rows) and counts it: "12 calls, 40 emails, 3 objections". That line is the step's
//      result on the diagram, like a count on an edge.
//   2. It opens memory to the next AI step. On the owner's own Claude or Codex, the runner gives the
//      model Root's read-only tools, so it looks up whatever it needs; what this step gathered
//      goes with it as a primer (and is all a model without tools gets).
//
// Config, all optional:
//   deals: { since: 'quarter' | 'year' | '365d' | a date, outcome: won | lost | both, limit: 1-20,
//            skip_table: 'Win/loss' }      the deals closed since then, without a row in that table yet;
//                                         left out, the run's own deal and account
//   table: { name: 'Win/loss', since: 'quarter' }   that table's rows, for a report
//   objections: { since: 'quarter' }               the period's objections from memory, grouped (GET-1383)
//   pages: ['objection-playbook']                  pages kept current, their current text (GET-1383); the
//                                                   Objection playbook reads the GTM Brain's Objections (GET-1409)
//   brain: ['objections']                          GTM Brain sections, their items (GET-1409)
//   tools: false                                    primer only, no tools for the AI step
// Pure helpers here; the engine (automationRun.mjs) reads.

import { sinceOf } from './workflowOwnPlan.mjs';
import { REASON_BATCH } from './winLoss.mjs';

/** The GTM Brain sections a memory step may read (GET-1409, widened GET-1513): every section there
 *  is. Reading your own Brain is safe. Writing it is not — that stays WORKFLOW_BRAIN_SECTIONS.
 *  Taken from sections.mjs, which is the section list itself; importing brain/workflow.mjs here
 *  would drag the embedding module into this pure helper and break every test that loads it. */
import { SECTIONS } from '../brain/sections.mjs';
const BRAIN_SECTIONS = SECTIONS.map(x => x.key);

/** What the runner gives the AI step after a memory step: Root's read-only MCP tools. */
export const MEMORY_TOOLS = 'revgraph_read';

const clip = (s, n) => String(s ?? '').trim().slice(0, n);

/** The step's settings, cleaned. Pure. */
export function memorySpec(config = {}) {
  const c = config && typeof config === 'object' ? config : {};
  const out = { tools: c.tools !== false };
  const d = c.deals ?? c.closed_deals;
  if (d && typeof d === 'object') {
    const limit = Number(d.limit);
    out.deals = {
      since: d.since ?? 'quarter',
      outcome: ['won', 'lost'].includes(d.outcome) ? d.outcome : 'both',
      limit: Number.isInteger(limit) && limit >= 1 ? Math.min(limit, REASON_BATCH) : REASON_BATCH,
      skip_table: clip(d.skip_table, 40) || null,
    };
  }
  // Objections from memory (GET-1383): { since } or true for this quarter.
  const o = c.objections;
  if (o === true || (o && typeof o === 'object')) out.objections = { since: (o === true ? null : o.since) || 'quarter' };
  // Pages kept current to read (GET-1383): their keys, e.g. ['objection-playbook'].
  const pages = (Array.isArray(c.pages) ? c.pages : typeof c.pages === 'string' ? [c.pages] : []).map(k => clip(k, 80).toLowerCase()).filter(k => /^[a-z0-9][a-z0-9:_-]*$/.test(k));
  if (pages.length) out.pages = [...new Set(pages)].slice(0, 3);
  // GTM Brain sections to read (GET-1409): ['objections'], the one source for objections and answers.
  const brain = (Array.isArray(c.brain) ? c.brain : typeof c.brain === 'string' ? [c.brain] : []).map(k => clip(k, 40).toLowerCase()).filter(k => BRAIN_SECTIONS.includes(k));
  if (brain.length) out.brain = [...new Set(brain)];
  const t = c.table;
  if (t && (typeof t === 'string' || typeof t === 'object')) {
    const name = clip(typeof t === 'string' ? t : t.name ?? t.table, 40);
    if (name) out.table = { name, since: (typeof t === 'object' && t.since) || 'quarter' };
  }
  return out;
}

/** The period a memory step reads and the one before it, as ISO dates. Pure. */
export function periodOf(since, now = Date.now()) {
  const from = sinceOf(since, now);
  const span = Math.max(1, now - Date.parse(from));
  return { from, before: new Date(Date.parse(from) - span).toISOString(), to: new Date(now).toISOString() };
}

const OBJECTION = /objection|concern|blocker|risk|pushback/i;
const COMPETITOR = /competitor|comparison|alternative|vs\.?\s/i;

/**
 * What memory holds, counted: from an account's history (gatherAccount's) and its facts. Sums when
 * given several. Pure.
 */
export function memoryCounts(accounts = []) {
  const out = { calls: 0, emails: 0, meetings: 0, notes: 0, objections: 0, competitors: 0 };
  for (const a of accounts) {
    const h = a?.history ?? {};
    out.calls += Number(h.calls) || 0;
    out.emails += Number(h.emails) || 0;
    out.meetings += Number(h.meetings) || 0;
    out.notes += Number(h.notes) || 0;
    for (const f of a?.facts ?? []) {
      const tag = `${f.category ?? ''} ${f.label ?? ''}`;
      if (OBJECTION.test(tag)) out.objections++;
      else if (COMPETITOR.test(tag)) out.competitors++;
    }
  }
  return out;
}

const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** "12 calls, 40 emails, 3 objections": what the step found, the counts that aren't zero. Pure. */
export function memoryFound(counts = {}, { deals = null, rows = null } = {}) {
  const parts = [];
  if (deals != null) parts.push(plural(deals, 'deal'));
  if (rows != null) parts.push(plural(rows, 'row'));
  for (const [k, one] of [['calls', 'call'], ['emails', 'email'], ['meetings', 'meeting'], ['notes', 'note'], ['objections', 'objection'], ['competitors', 'competitor']]) {
    if (counts[k]) parts.push(plural(counts[k], one));
  }
  return parts.length ? parts.join(', ') : 'Nothing on file yet';
}

/** One account's evidence in a few words for the run table (GET-1381): "6 calls, 14 emails". Pure. */
export function evidenceWords(history) {
  const h = history ?? {};
  const parts = [];
  for (const [k, one] of [['calls', 'call'], ['meetings', 'meeting'], ['emails', 'email'], ['notes', 'note']]) {
    const n = Number(h[k]) || 0;
    if (n) parts.push(plural(n, one));
  }
  return parts.length ? parts.join(', ') : 'Nothing on file';
}

/** Is there a memory step above step `i`, with only non-AI steps between? Then it feeds that AI step. Pure. */
export function memoryAbove(steps = [], i) {
  for (let j = i - 1; j >= 0; j--) {
    if (steps[j]?.type === 'memory') return j;
    if (steps[j]?.type === 'agent') return -1;
  }
  return -1;
}

/** The runner's tools for the AI step at `i`: Root's read-only tools when a memory step feeds it. Pure. */
export function toolsFor(steps = [], i) {
  const j = memoryAbove(steps, i);
  return j >= 0 && steps[j]?.config?.tools !== false ? MEMORY_TOOLS : null;
}
