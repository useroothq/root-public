// Running an in-app workflow on the Team plan (GET-1438).
//
// A workflow built in the app is an agent_routines row with runtime = 'team': a name, the agent
// instructions, a model from config/teamWorkflowModels.mjs and a trigger. A run hands the
// instructions to that model through OpenRouter (the same OpenAI-compatible loop the harness runs,
// harness.mjs), with Root's READ-ONLY tools acting as the workflow's owner
// (teamWorkflowTools.mjs), and files what it writes as a page. We pay OpenRouter and charge usage:
// every run writes one workflow_run_usage row (model, tokens, our cost, the billable amount).
//
// Before any model call: the owner is still a member, and the workspace is under its monthly spend
// cap. A run past the cap is logged as skipped, not run.
//
// Everything with a side effect is injected (`deps`), so the tests drive a whole run with a scripted
// model and an in-memory store. defaultDeps() wires the real ones.
import { randomUUID } from 'node:crypto';
import {
  teamWorkflowModel, MONTHLY_SPEND_CAP_USD, USAGE_MARKUP, RUN_LIMITS, OPENROUTER_BASE_URL, OPENROUTER_KEY_ENV,
} from '../config/teamWorkflowModels.mjs';

export const TEAM_RUNTIME = 'team';
export const isTeamWorkflow = (row) => row?.runtime === TEAM_RUNTIME;
/** A Personal workflow's run: its output is the owner's only. Pure. */
export const isPersonalRun = (row) => row?.visibility === 'personal';

/**
 * May this viewer read a run's output? A run made while the workflow was Personal stays its owner's,
 * whatever the workflow is now. Pure.
 */
export const mayReadRunOutput = (run, viewerId) => !run?.state?.private_to || (!!viewerId && run.state.private_to === viewerId);

const MEMORY_MAX = 8000;

// ── Usage ────────────────────────────────────────────────────────────────────

/** Add one model call's usage into a running total. Pure. */
export function addUsage(total, u) {
  const t = total ?? { input_tokens: 0, output_tokens: 0, cached_input_tokens: 0, reported_cost: 0, calls: 0, unreported: 0 };
  const cached = (Number(u?.cache_read_input_tokens) || 0) + (Number(u?.cache_creation_input_tokens) || 0);
  const out = {
    input_tokens: t.input_tokens + (Number(u?.input_tokens) || 0) + cached,
    output_tokens: t.output_tokens + (Number(u?.output_tokens) || 0),
    cached_input_tokens: t.cached_input_tokens + (Number(u?.cache_read_input_tokens) || 0),
    reported_cost: t.reported_cost,
    calls: t.calls + 1,
    unreported: t.unreported,
  };
  if (Number.isFinite(Number(u?.cost))) out.reported_cost += Number(u.cost);
  else out.unreported += 1;
  return out;
}

const round6 = (n) => Math.round(n * 1e6) / 1e6;

/**
 * What a run cost us and what it bills. OpenRouter's own figure when every call reported one; else the
 * config price per million tokens. Pure.
 */
export function costOf(model, total, markup = USAGE_MARKUP) {
  const t = total ?? { input_tokens: 0, output_tokens: 0, reported_cost: 0, unreported: 0, calls: 0 };
  const priced = (t.input_tokens * model.inPerMTok + t.output_tokens * model.outPerMTok) / 1e6;
  const cost = t.calls > 0 && t.unreported === 0 ? t.reported_cost : priced;
  return { cost_usd: round6(cost), billable_usd: round6(cost * markup) };
}

/** The usage row billing reads. Pure. */
export function usageRow({ routine, runId, model, total, now }) {
  const { cost_usd, billable_usd } = costOf(model, total);
  return {
    workspace_id: routine.workspace_id, routine_id: routine.id, run_id: runId, user_id: routine.user_id ?? null,
    model: model.id, provider_model: model.openrouterId, source: 'openrouter',
    input_tokens: total?.input_tokens ?? 0, output_tokens: total?.output_tokens ?? 0, cached_input_tokens: total?.cached_input_tokens ?? 0,
    cost_usd, billable_usd, created_at: now.toISOString(),
  };
}

/** The first moment of this calendar month, UTC. Pure. */
export const monthStart = (now) => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString();

// ── The prompt ───────────────────────────────────────────────────────────────

/** The system prompt for one run. Pure. */
export function systemPrompt(routine, { now, memory = null, trigger = 'test', brain = true } = {}) {
  return [
    `You run the workflow "${routine.name}" for a sales team, inside Root, their customer context graph.`,
    routine.description ? `What it is for: ${routine.description}` : null,
    `Today is ${now.toISOString().slice(0, 10)}. This run was started by ${trigger === 'schedule' ? 'its schedule' : 'a test'}.`,
    '',
    brain
      ? 'You can only READ records and conversations. Your tools look up accounts, search what customers said on calls and in emails, read one conversation, and read the Brain (the team\'s positioning, ICP, competitors, objections and playbooks). Nothing you do changes a record or contacts anyone; a Brain suggestion waits for a person.'
      : 'You can only READ. Your tools look up accounts, search what customers said on calls and in emails, and read one conversation. Nothing you do changes a record or contacts anyone.',
    brain ? 'When what you read shows something the Brain is missing or has wrong (a new objection, a competitor, a change in what customers say), call suggest_brain_update with the file, the change and the quotes or calls behind it. A person accepts or dismisses each suggestion; never suggest without evidence.' : null,
    'Look things up before you write. Name the accounts and the calls you used. If something is not there, say so plainly: never invent a fact, a name, a number or a quote.',
    '',
    'When you are done, answer with the finished output in markdown: a short headline line starting with "# ", then sections under "## " headings. Write it for the person who reads it, in plain business words. It is saved as a page.',
    memory != null ? [
      '',
      'This workflow keeps one memory note across runs. Read it first. Before you finish, call update_memory once with the whole note rewritten: what the next run should know (what you saw, what changed, what to watch). Keep it short.',
      '--- MEMORY NOTE ---',
      memory.trim() || '(empty: this is the first run with memory on)',
      '--- END MEMORY NOTE ---',
    ].join('\n') : null,
  ].filter((l) => l != null).join('\n');
}

/** "# Headline" off the top of the answer, and the rest. Pure. */
export function splitHeadline(markdown) {
  const text = String(markdown ?? '').trim();
  const m = /^#\s+(.+)\n?/.exec(text);
  return m ? { headline: m[1].trim(), body: text.slice(m[0].length).trim() } : { headline: null, body: text };
}

// ── The run ──────────────────────────────────────────────────────────────────

/**
 * Claim a run: checks that may refuse it, then the run row. Returns { run } or { refused }.
 * A refusal is logged as a skipped run, so Run history says why nothing happened.
 */
export async function claimTeamRun(routine, { trigger = 'test', dedupeKey = null, now = new Date(), deps }) {
  const key = dedupeKey ?? `${trigger}|${randomUUID()}`;
  const refuse = async (code, message) => {
    const run = await deps.insertRun({ routine, dedupeKey: `${key}|skipped|${randomUUID()}`, status: 'skipped', error: message, trigger, now });
    return { refused: { code, message }, run };
  };
  if (!String(routine.prompt ?? '').trim()) return refuse('no_instructions', 'Add agent instructions first.');
  if (!routine.user_id || !(await deps.ownerIsMember(routine))) return refuse('owner_left', 'The owner of this workflow is no longer in the workspace.');
  if (!(await deps.onTeamPlan(routine))) return refuse('not_team', 'This workspace has no plan, so workflows do not run. Pick a level to run them.');
  if (!deps.modelConfigured()) return refuse('model_not_configured', 'Workflow models are not set up on this server: set OPENROUTER_API_KEY.');
  const spent = await deps.monthSpend(routine.workspace_id, monthStart(now));
  if (spent >= MONTHLY_SPEND_CAP_USD) {
    return refuse('spend_cap', `This workspace reached its monthly workflow limit ($${MONTHLY_SPEND_CAP_USD}). Runs start again next month.`);
  }
  const run = await deps.insertRun({ routine, dedupeKey: key, status: 'running', trigger, now });
  if (!run) return { duplicate: true };
  return { run };
}

/**
 * Run a claimed run to the end. Never throws: a failure is the run's status and error, and the
 * usage spent before it is still recorded.
 */
export async function executeTeamRun(routine, run, { trigger = 'test', now = new Date(), deps }) {
  const model = teamWorkflowModel(routine.model);
  const memoryOn = routine.memory_enabled === true;
  const brainOn = routine.brain_enabled !== false;
  let suggested = 0;
  let total = null;
  let newMemory = null;
  const toolLog = [];
  const started = Date.now();
  try {
    const readTool = await deps.toolsFor(routine);
    const tools = [
      ...readTool.defs.filter((d) => brainOn || d.name !== 'gtm_brain'),
      ...(brainOn ? [SUGGEST_BRAIN_TOOL] : []),
      ...(memoryOn ? [UPDATE_MEMORY_TOOL] : []),
    ];
    const runTool = async (name, input) => {
      if (name === 'gtm_brain' && !brainOn) return { error: 'unknown_tool' };
      if (name === SUGGEST_BRAIN_TOOL.name) {
        if (!brainOn) return { error: 'unknown_tool' };
        if (suggested >= MAX_BRAIN_SUGGESTIONS) return { error: 'limit', message: `At most ${MAX_BRAIN_SUGGESTIONS} suggestions per run.` };
        const r = await deps.suggestBrain(routine, input ?? {}).catch((e) => ({ error: e?.code ?? 'failed', message: String(e?.message ?? e).slice(0, 200) }));
        if (!r?.error) suggested++;
        return r;
      }
      if (name === UPDATE_MEMORY_TOOL.name) {
        if (!memoryOn) return { error: 'unknown_tool' };
        newMemory = String(input?.markdown ?? '').slice(0, MEMORY_MAX);
        return { saved: true };
      }
      return readTool.run(name, input);
    };
    let content = '';
    for await (const ev of deps.runTurns({
      model: { provider: 'openai-compatible', modelId: model.openrouterId, baseURL: OPENROUTER_BASE_URL, apiKeyEnv: OPENROUTER_KEY_ENV, context: model.context },
      system: systemPrompt(routine, { now, memory: memoryOn ? routine.memory_md ?? '' : null, trigger, brain: brainOn }),
      tools,
      seedMessages: [{ role: 'user', content: String(routine.prompt).trim() }],
      maxTurns: RUN_LIMITS.maxTurns,
      maxTokens: RUN_LIMITS.maxTokens,
      runTool,
      onUsage: (u) => { total = addUsage(total, u); },
    })) {
      if (ev.type === 'tool_end') toolLog.push({ name: ev.name, status: ev.status, ms: ev.duration_ms });
      if (ev.type === 'error') throw new Error(ev.message || ev.error || 'model error');
      if (ev.type === 'done') content = ev.content ?? '';
    }
    const { headline, body } = splitHeadline(content);
    if (!body && !headline) throw new Error('The model returned nothing.');
    const title = `${routine.name} · ${now.toISOString().slice(0, 10)}`;
    // Company: a page the whole workspace reads. Personal: the output stays on the run, private to
    // the owner (it is never a page), and stays theirs if the workflow is later made Company.
    const personal = isPersonalRun(routine);
    const doc = personal ? null : await deps.saveDocument(routine, { title, headline, markdown: body || headline });
    if (memoryOn && newMemory != null) await deps.saveMemory(routine, newMemory);
    const usage = await deps.recordUsage(usageRow({ routine, runId: run.id, model, total, now }));
    await deps.finishRun(run, {
      status: 'ok', document_id: doc?.id ?? null, error: null,
      ...(personal ? { state: { trigger, private_to: routine.user_id, output: { title, headline, markdown: body || headline } } } : {}),
      step_log: [{ type: 'agent', model: model.id, tools: toolLog, ms: Date.now() - started, usage: pickUsage(usage) }],
    });
    return { status: 'ok', run_id: run.id, document_id: doc?.id ?? null, usage: pickUsage(usage) };
  } catch (err) {
    const message = String(err?.message ?? err).slice(0, 500);
    const usage = total ? await deps.recordUsage(usageRow({ routine, runId: run.id, model, total, now })).catch(() => null) : null;
    await deps.finishRun(run, {
      status: 'error', error: message,
      step_log: [{ type: 'agent', model: model.id, tools: toolLog, ms: Date.now() - started, usage: pickUsage(usage) }],
    }).catch(() => {});
    return { status: 'error', run_id: run.id, error: message, usage: pickUsage(usage) };
  }
}

const pickUsage = (u) => (u ? { model: u.model, input_tokens: u.input_tokens, output_tokens: u.output_tokens, cost_usd: u.cost_usd, billable_usd: u.billable_usd } : null);

export const MAX_BRAIN_SUGGESTIONS = 5;

export const SUGGEST_BRAIN_TOOL = Object.freeze({
  name: 'suggest_brain_update',
  description: 'Suggest a change to one Brain file (a person accepts or dismisses it in the Brain). path: the file, e.g. brain/objections/price.md (a new path makes a new file). title: its title for a new file. body: the new or added text in markdown. reason: one line on why. evidence: quotes from customers and the calls they came from.',
  input_schema: { type: 'object', properties: {
    path: { type: 'string' }, title: { type: 'string' }, body: { type: 'string' }, reason: { type: 'string' },
    evidence: { type: 'object', properties: { quotes: { type: 'array', items: { type: 'string' } }, sources: { type: 'array', items: { type: 'string' } }, accounts: { type: 'array', items: { type: 'string' } } } },
  }, required: ['path', 'body', 'evidence'] },
});

export const UPDATE_MEMORY_TOOL = Object.freeze({
  name: 'update_memory',
  description: 'Rewrite this workflow\'s memory note: the whole note, in markdown. The next run reads it. Call it once, at the end.',
  input_schema: { type: 'object', properties: { markdown: { type: 'string', description: 'The whole note, rewritten.' } }, required: ['markdown'] },
});

/** Claim and run in one go: what the scheduler calls. */
export async function runTeamWorkflow(routine, { trigger = 'schedule', dedupeKey = null, now = new Date(), deps = null } = {}) {
  const d = deps ?? (await defaultDeps());
  const claimed = await claimTeamRun(routine, { trigger, dedupeKey, now, deps: d });
  if (claimed.duplicate) return { status: 'skipped' };
  if (claimed.refused) return { status: 'skipped', reason: claimed.refused.code, run_id: claimed.run?.id ?? null };
  return executeTeamRun(routine, claimed.run, { trigger, now, deps: d });
}

// ── The real wiring ──────────────────────────────────────────────────────────

/** The store and the model, against Supabase and OpenRouter. */
export async function defaultDeps({ supabase: given = null } = {}) {
  const core = await import('@useroothq/core');
  const { runOpenAICompatTurns } = await import('./harness.mjs');
  const { teamToolsFor } = await import('./teamWorkflowTools.mjs');
  const supabase = given ?? core.getSupabaseClient();
  const must = ({ data, error }) => { if (error) throw error; return data; };
  return {
    runTurns: runOpenAICompatTurns,
    modelConfigured: () => Boolean(process.env[OPENROUTER_KEY_ENV]),
    // Every plan runs them (GET-1445: one plan at levels); a workspace with no live plan keeps its
    // workflows but runs none of them. A self-hosted install runs them on its own OPENROUTER_API_KEY
    // (GET-1722); without one, modelConfigured() refuses the run. The name is kept for the callers and tests.
    async onTeamPlan(routine) {
      const { isSelfHosted, planIsLive } = await import('./plans.mjs');
      if (isSelfHosted()) return true;
      const ws = must(await supabase.from('workspaces').select('team_id').eq('id', routine.workspace_id).maybeSingle());
      if (!ws?.team_id) return false;
      const sub = must(await supabase.from('subscriptions').select('*').eq('team_id', ws.team_id).maybeSingle());
      return planIsLive(sub ?? null);
    },
    toolsFor: (routine) => teamToolsFor(supabase, routine),
    // A suggestion to the Brain, as the workflow's owner through an agent: it waits in the Brain for a
    // person to accept or dismiss it. Evidence is required, as for every agent suggestion.
    async suggestBrain(routine, input) {
      const r = await core.gtmBrain.propose(supabase, routine.workspace_id,
        { path: input.path, title: input.title, body: input.body, evidence: input.evidence },
        { userId: routine.user_id, kind: 'agent', name: routine.name },
        { origin: 'agent', reason: input.reason ?? `From the workflow "${routine.name}"` });
      if (r.skipped) return { skipped: r.skipped };
      return { suggested: true, merged: !!r.merged };
    },
    async ownerIsMember(routine) {
      const row = must(await supabase.from('workspace_members').select('role').eq('workspace_id', routine.workspace_id).eq('user_id', routine.user_id).maybeSingle());
      return !!row;
    },
    async monthSpend(workspaceId, since) {
      const rows = must(await supabase.from('workflow_run_usage').select('cost_usd').eq('workspace_id', workspaceId).gte('created_at', since).limit(10000)) ?? [];
      return rows.reduce((s, r) => s + (Number(r.cost_usd) || 0), 0);
    },
    async insertRun({ routine, dedupeKey, status, error = null, trigger, now }) {
      const { data, error: err } = await supabase.from('agent_routine_runs').insert({
        routine_id: routine.id, workspace_id: routine.workspace_id, dedupe_key: dedupeKey, status, error,
        state: { trigger }, started_at: now.toISOString(), ...(status === 'skipped' ? { finished_at: now.toISOString() } : {}),
      }).select('id, status, started_at').single();
      if (err) { if (err.code === '23505') return null; throw err; }
      if (status !== 'skipped') await supabase.from('agent_routines').update({ last_run_at: now.toISOString() }).eq('id', routine.id);
      return data;
    },
    async finishRun(run, patch) {
      must(await supabase.from('agent_routine_runs').update({ ...patch, finished_at: new Date().toISOString() }).eq('id', run.id));
    },
    async recordUsage(row) {
      return must(await supabase.from('workflow_run_usage').insert(row).select('*').single());
    },
    async saveMemory(routine, markdown) {
      must(await supabase.from('agent_routines').update({ memory_md: markdown }).eq('id', routine.id).eq('workspace_id', routine.workspace_id));
    },
    async saveDocument(routine, { title, headline, markdown }) {
      return core.writeDocument(supabase, routine.workspace_id, {
        kind: 'report', title, headline, sections: core.sectionsFromMarkdown(markdown),
        authorUserId: routine.user_id ?? null, writtenBy: 'automation', supersede: false,
        series: `workflow:${routine.id}`,
      });
    },
  };
}
