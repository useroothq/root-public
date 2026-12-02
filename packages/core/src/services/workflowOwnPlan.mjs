// A workflow's AI steps on the customer's own Claude or Codex (GET-1374).
//
// WHO PAYS. A workspace's workflows write on its people's own AI subscriptions by default
// (`workspaces.workflow_ai_source = 'own_plan'`): the step's model call is queued for the workflow
// owner's `root runner`, the same queue a person's reading uses (own_model_calls), and the run parks
// until it is answered. 'credits' keeps the server-side model, as before.
//
// THE RUNNER HAS NO TOOLS, unless a memory step feeds the AI step (GET-1375): then it gets
// Root's read-only tools and nothing else (it reads other people's words, so it is sandboxed).
// Everything a step needs is put in the prompt here, on the server: the step's
// instructions with its {{...}} filled in, what the steps above it read, the account it is about,
// and its declared `context` (contextPack below).
//
// HOW A RUN WAITS. The step's writer asks the model through `ask`. With no answer yet, `ask` throws
// AwaitingRunner with the request; the step loop queues the call and returns a `waiting` run (the
// same status a Wait step parks in) with `state.own_call`. The runner's answer moves the run's
// resume_at to now; the worker's minute pass (resumeWaitingRuns) picks the run up AT that step,
// whose writer now gets the answer from `ask` and files it exactly as a server answer would be.
// No answer in OWN_CALL_TIMEOUT_MS and the run fails, saying how to start the runner.

import { runnerModelsFor } from './playModels.mjs';

/** How long a run waits for the owner's runner before it fails. */
export const OWN_CALL_TIMEOUT_MS = 24 * 60 * 60_000;
/**
 * How often a waiting run looks at its call anyway. The answer wakes it at once; this catches an
 * answer that came before the run was saved as waiting.
 */
export const OWN_CALL_RECHECK_MS = 5 * 60_000;

/** When a run waiting on `ownCall` looks next: in OWN_CALL_RECHECK_MS, never past its timeout. Pure. */
export function ownCallRecheckAt(ownCall, now = Date.now()) {
  const until = Date.parse(ownCall?.timeout_at ?? '');
  const next = now + OWN_CALL_RECHECK_MS;
  return new Date(Number.isFinite(until) ? Math.min(until, next) : next).toISOString();
}
/** The most a context pack adds to a prompt, in characters (about 10k tokens). */
export const CONTEXT_PACK_CHARS = 40_000;
/** The most one item (an account, a deal) of a pack takes. */
export const CONTEXT_ITEM_CHARS = 6_000;
/** The most closed deals a pack reads. */
export const CONTEXT_MAX_DEALS = 20;
export const AI_SOURCES = ['own_plan', 'credits'];
export const RUNNER_HOW = 'Start it on your computer with `root runner install`.';

/** Thrown by `ask` when the step's answer is not in yet: the step loop queues `request` and parks. */
export class AwaitingRunner extends Error {
  constructor(request) {
    super('Waiting for your Claude or Codex');
    this.name = 'AwaitingRunner';
    this.awaitingRunner = true;
    this.request = request;
  }
}
export const isAwaitingRunner = (err) => !!err?.awaitingRunner;

/** The stored setting, whatever was stored. Unset or unknown is own plan. Pure. */
export function aiSourceOf(raw) {
  return AI_SOURCES.includes(raw) ? raw : 'own_plan';
}

/**
 * Who pays for this workspace's workflow AI steps. A database without the column yet (the migration
 * not applied) runs on credits, as before: its call queue can't take a workflow's call either.
 */
export async function workflowAiSource(supabase, workspaceId) {
  const { data, error } = await supabase.from('workspaces').select('workflow_ai_source').eq('id', workspaceId).maybeSingle();
  if (error) return 'credits';
  const source = aiSourceOf(data?.workflow_ai_source);
  if (source !== 'own_plan') return source;
  // Own plan is the stored default, but a workspace that never connected a Claude or Codex has nothing
  // to run it on: its steps run on our models until a runner connects (GET-1470). Once one has, a run
  // waits for it as before and never moves to our models without asking.
  const runners = await supabase.from('own_model_runners').select('id').eq('workspace_id', workspaceId).limit(1);
  if (runners.error) return source;
  return effectiveAiSource(source, (runners.data ?? []).length > 0);
}

/**
 * Which subscription each person's runner answers on (GET-1517): Map user_id -> 'claude' | 'codex', the
 * most recently seen machine winning. An empty map when the table can't be read.
 */
export async function runnerAgents(supabase, workspaceId) {
  const { data, error } = await supabase.from('own_model_runners').select('user_id, agent, last_seen_at')
    .eq('workspace_id', workspaceId).order('last_seen_at', { ascending: false }).limit(200);
  const out = new Map();
  if (error) return out;
  for (const r of data ?? []) if (r.user_id && !out.has(r.user_id)) out.set(r.user_id, r.agent === 'codex' ? 'codex' : 'claude');
  return out;
}

/** Own plan only once someone has connected a runner; until then, our models. Pure. */
export function effectiveAiSource(source, hasRunner) {
  return source === 'own_plan' && !hasRunner ? 'credits' : source;
}

/**
 * A model call the way a step's writer makes it, answered from what the runner said. The answer is
 * shaped like the model door's, so messageText reads it and nothing after it changes. `answer`:
 * { answer, model, usage } or null. Throws AwaitingRunner with no answer. Pure.
 */
export function ownAsk(answer, runner = null) {
  return async (req) => {
    if (answer && typeof answer.answer === 'string') {
      return { content: [{ type: 'text', text: answer.answer }], model: answer.model ?? null, usage: answer.usage ?? null, own_plan: true };
    }
    throw new AwaitingRunner(runnerRequest({ ...req, ...(runner ?? {}) }));
  };
}

// ── What the runner answers with (GET-1375) ──────────────────────────────────
// A step may ask for a stronger model than the runner's default (Haiku, low effort): its `model`
// ('haiku' | 'sonnet' | 'opus') and `effort` ('low' | 'medium' | 'high'). The call carries the model
// for each CLI, and the runner uses it instead of its own. A step fed by a memory step also carries
// `tools: 'revgraph_read'`: the runner gives the model Root's read-only tools.

/**
 * The models a step asks the runner for, per CLI, or null for the runner's own (GET-1517: a step may
 * name a model id from playModels.mjs, or a legacy tier; `effort` low | medium | high). Pure.
 */
export function runnerModels(model, effort = null) {
  return runnerModelsFor({ model, effort });
}

/** What a step adds to its runner call: { models?, tools? }, or null for nothing. Pure. */
export function runnerOptions({ model = null, effort = null, tools = null } = {}) {
  const models = runnerModels(model, effort);
  const out = { ...(models ? { models } : {}), ...(tools ? { tools } : {}) };
  return Object.keys(out).length ? out : null;
}

/** What the runner is handed: the system prompt and the messages as plain text, and the model and tools a step asks for. Pure. */
export function runnerRequest({ feature = 'workflow', system = null, messages = [], max_tokens = null, temperature = null, models = null, tools = null } = {}) {
  const text = (c) => (typeof c === 'string' ? c : Array.isArray(c) ? c.map(b => (typeof b === 'string' ? b : b?.text ?? '')).join('\n') : String(c ?? ''));
  const sys = Array.isArray(system) ? system.map(b => (typeof b === 'string' ? b : b?.text ?? '')).filter(Boolean).join('\n\n') : (system ?? null);
  return { feature, system: sys, messages: (messages ?? []).map(m => ({ role: m.role === 'assistant' ? 'assistant' : 'user', content: text(m.content) })), max_tokens, temperature,
    ...(models ? { models } : {}), ...(tools ? { tools } : {}) };
}

/**
 * Queue a workflow step's call for its owner's runner. The run waits on it.
 * -> { id, owner_user_id, timeout_at } | { error }
 */
export async function enqueueWorkflowCall(supabase, { workspaceId, ownerUserId, runId, stepIndex, request, now = Date.now }) {
  if (!ownerUserId) return { error: 'no_owner' };
  const { data, error } = await supabase.from('own_model_calls').insert({
    job_id: null, automation_run_id: runId ?? null, workspace_id: workspaceId, owner_user_id: ownerUserId,
    feature: `workflow:${request?.feature ?? 'step'}`, request: { ...request, step_index: stepIndex },
  }).select('id').single();
  if (error || !data?.id) return { error: error?.message ?? 'not_queued' };
  return { id: data.id, owner_user_id: ownerUserId, timeout_at: new Date(now() + OWN_CALL_TIMEOUT_MS).toISOString() };
}

/**
 * Where a parked run's call stands. `ownCall`: the run's state.own_call.
 * -> { state: 'answered', answer } | { state: 'failed', error } | { state: 'timed_out' } | { state: 'pending' } | { state: 'missing' }
 */
export async function ownCallStatus(supabase, ownCall, { now = Date.now() } = {}) {
  const { data: row } = await supabase.from('own_model_calls').select('id, status, answer, model, usage, error').eq('id', ownCall?.id).maybeSingle();
  if (row?.status === 'done') return { state: 'answered', answer: { answer: row.answer ?? '', model: row.model ?? null, usage: row.usage ?? null } };
  if (row?.status === 'failed') return { state: 'failed', error: row.error ?? 'no answer' };
  const until = Date.parse(ownCall?.timeout_at ?? '');
  if (Number.isFinite(until) && until <= now) return { state: 'timed_out' };
  return row ? { state: 'pending' } : { state: 'missing' };
}

/** The call is done with: its row goes, so the prompt (other people's words) sits nowhere. */
export async function dropWorkflowCall(supabase, id) {
  if (!id) return;
  await supabase.from('own_model_calls').delete().eq('id', id).then(() => null, () => null);
}

/** Why a run waiting on a runner failed, in words for the run's page. Pure. */
export function ownCallFailure(state, error = null) {
  if (state === 'timed_out') return `No answer from your Claude or Codex in 24 hours, so the run stopped. ${RUNNER_HOW}`;
  if (state === 'missing') return `The call to your Claude or Codex was lost, so the run stopped. Run the workflow again.`;
  return `Your Claude or Codex couldn't answer this step: ${String(error ?? 'no answer').slice(0, 300)}`;
}

/** What the waiting step's line says. Pure. */
export const WAITING_LINE = 'Waiting for your Claude or Codex';

// ── The context pack ────────────────────────────────────────────────────────
//
// An AI step may declare what it reads beyond the steps above it, in `config.context`:
//   account: '<id>' | '{{trigger.account_id}}'      one account: its record, deals (with the stated
//                                                  won/lost reasons), people, recent conversations and
//                                                  emails, and what memory holds on it
//   closed_deals: { since, outcome, limit }         the deals closed since `since` ('month', 'quarter',
//                                                  'year', '<n>d' or a date; 'quarter' by default),
//                                                  'won' | 'lost' | 'both' (both), up to `limit` (10, at most 20),
//                                                  each with its stated reason and its account's notes
// The part toggles (deal: false, people: false, ...) mean what they always did.

/** The keys a step's `context` may declare (documented in the workflow docs). */
export const CONTEXT_PACK_KEYS = ['account', 'closed_deals'];

/** `since` as an ISO date. Pure. */
export function sinceOf(v, now = Date.now()) {
  const DAY = 86_400_000;
  const s = String(v ?? 'quarter').trim().toLowerCase();
  const back = { week: 7, month: 31, quarter: 92, year: 365 }[s];
  if (back) return new Date(now - back * DAY).toISOString();
  const d = /^(\d{1,4})\s*d(ays?)?$/.exec(s);
  if (d) return new Date(now - Math.min(730, Number(d[1])) * DAY).toISOString();
  const t = Date.parse(String(v ?? ''));
  return Number.isFinite(t) ? new Date(t).toISOString() : new Date(now - 92 * DAY).toISOString();
}

/** What a step's context asks to be packed, cleaned; null when it asks for nothing. Pure. */
export function contextPackSpec(context) {
  if (!context || typeof context !== 'object') return null;
  const out = {};
  if (typeof context.account === 'string' && context.account.trim()) out.account = context.account.trim();
  const cd = context.closed_deals;
  if (cd === true || (cd && typeof cd === 'object')) {
    const o = cd === true ? {} : cd;
    const limit = Number(o.limit);
    out.closed_deals = {
      since: o.since ?? 'quarter',
      outcome: ['won', 'lost'].includes(o.outcome) ? o.outcome : 'both',
      limit: Number.isInteger(limit) && limit >= 1 ? Math.min(limit, CONTEXT_MAX_DEALS) : 10,
    };
  }
  return Object.keys(out).length ? out : null;
}

/** Text cut to n characters, saying it was cut. Pure. */
function cut(t, n) {
  const s = String(t ?? '');
  return s.length <= n ? s : `${s.slice(0, Math.max(0, n - 20))}\n…(cut to fit)`;
}

/**
 * The pack's parts as one text within the limits: each item at most `itemChars`, the whole at most
 * `maxChars`, later items dropped first (they come newest or most relevant first). Pure.
 * `parts`: [{ label, items: [string] }]
 */
export function fitContextPack(parts, { maxChars = CONTEXT_PACK_CHARS, itemChars = CONTEXT_ITEM_CHARS } = {}) {
  const blocks = [];
  let used = 0;
  let dropped = 0;
  for (const p of parts ?? []) {
    const items = (p.items ?? []).map(i => cut(i, itemChars)).filter(Boolean);
    if (!items.length) continue;
    const head = `## ${p.label}`;
    const kept = [];
    for (const it of items) {
      const add = it.length + 2 + (kept.length ? 0 : head.length + 2);
      if (used + add > maxChars) { dropped++; continue; }
      kept.push(it);
      used += add;
    }
    if (kept.length) blocks.push([head, ...kept].join('\n\n'));
  }
  if (!blocks.length) return null;
  return blocks.join('\n\n') + (dropped ? `\n\n(${dropped} more left out to keep this short.)` : '');
}
