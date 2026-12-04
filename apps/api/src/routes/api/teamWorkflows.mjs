// In-app workflows on the Team plan (GET-1438): the app's routes to list, build, test and run them.
//
//   GET    /api/team-workflows/models        the model picker (config/teamWorkflowModels.mjs)
//   GET    /api/team-workflows                every workflow the viewer may see, in-app and agent-made,
//                                              with owner, model, runs in 30 days, last run, this month's usage
//   POST   /api/team-workflows                { name, description?, visibility: company|personal } -> a draft
//   GET    /api/team-workflows/:id            one in-app workflow with its run history and usage
//   PATCH  /api/team-workflows/:id            name, description, instructions, model, trigger, live, channels, memory, brain
//   POST   /api/team-workflows/:id/duplicate
//   DELETE /api/team-workflows/:id
//   POST   /api/team-workflows/:id/test       run it now (202 with the run id; the page polls GET /:id)
//
// Mounted on every plan (src/index.mjs, GET-1445); a self-hosted install runs them on its own
// OPENROUTER_API_KEY (GET-1722). Agent-made workflows are listed here and
// opened on that read-only page; only rows with runtime = 'team' are edited here.
//
// Who may change one: a Personal workflow, its owner; a Company workflow, any member who is not a
// viewer ("Everyone in the workspace can run and edit it"). A run always acts as the OWNER.
import { Router } from 'express';
import { getSupabaseClient, nextRunAt, workflowAiSource, runnerAgents, playSourceOf, playModelLabel, writingModel, pipelineModel } from '@useroothq/core';
import { viewerOf } from '../../lib/routineVisibility.mjs';
import { resolveAgentModel } from '../../lib/model.mjs';
import { ownsRoutine, onlyOrdinaryRoutines } from '../../lib/routineAccess.mjs';
import { modelsForApp, isTeamWorkflowModel, teamWorkflowModel, DEFAULT_TEAM_WORKFLOW_MODEL, MONTHLY_SPEND_CAP_USD } from '../../config/teamWorkflowModels.mjs';
import { TEAM_RUNTIME, isTeamWorkflow, claimTeamRun, executeTeamRun, defaultDeps, monthStart, mayReadRunOutput } from '../../lib/teamWorkflowRun.mjs';

const COMPANY = 'company';
const PERSONAL_WORD = 'personal';
/** The app says Company and Personal; the table says shared and personal. */
const toVisibility = (v) => (v === COMPANY ? 'shared' : v === PERSONAL_WORD ? 'personal' : null);
const fromVisibility = (v) => (v === 'personal' ? PERSONAL_WORD : COMPANY);

// ── Pure rules ───────────────────────────────────────────────────────────────

/** May this person see the row? Pure. */
export const canSeeTeam = (row, viewer) => row?.visibility !== 'personal' || (!!viewer.userId && row.user_id === viewer.userId);

/** May this person change (and test) the row? Pure. */
export function canEditTeam(row, viewer) {
  if (!viewer.userId || viewer.role === 'viewer') return false;
  if (row?.visibility === 'personal') return row.user_id === viewer.userId;
  return true;
}

const FREQUENCIES = new Set(['daily', 'weekly', 'monthly']);
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;

/**
 * The trigger as table columns. `manual` runs only on Test; `clock` is the schedule. Returns
 * { cols } or { error }. Pure.
 */
export function triggerColumns(t) {
  const kind = t?.kind ?? 'manual';
  if (kind === 'manual') return { cols: { trigger_kind: 'manual', frequency: null, at_time: null, offset_minutes: null, day_of_week: null, day_of_month: null, next_run_at: null, trigger_config: {} } };
  if (kind !== 'clock') return { error: 'unsupported_trigger', detail: 'A schedule for now. After a call, deal won or lost, before a meeting and new email come next.' };
  const frequency = String(t.frequency ?? 'daily');
  if (!FREQUENCIES.has(frequency)) return { error: 'invalid_frequency', supported: [...FREQUENCIES] };
  const at = String(t.at ?? '08:00');
  if (!HHMM.test(at)) return { error: 'invalid_time', detail: 'at is HH:MM, e.g. 08:00' };
  const dow = frequency === 'weekly' ? Number(t.day_of_week ?? 1) : null;
  if (dow != null && !(Number.isInteger(dow) && dow >= 0 && dow <= 6)) return { error: 'invalid_day_of_week' };
  const dom = frequency === 'monthly' ? Number(t.day_of_month ?? 1) : null;
  if (dom != null && !(Number.isInteger(dom) && dom >= 1 && dom <= 28)) return { error: 'invalid_day_of_month', detail: '1 to 28' };
  let timezone = 'UTC';
  try { if (t.timezone) { new Intl.DateTimeFormat('en', { timeZone: String(t.timezone) }); timezone = String(t.timezone); } } catch { return { error: 'invalid_timezone' }; }
  return { cols: { trigger_kind: 'clock', frequency, at_time: at, offset_minutes: null, day_of_week: dow, day_of_month: dom, timezone, trigger_config: { frequency, at, ...(dow != null ? { day_of_week: dow } : {}), ...(dom != null ? { day_of_month: dom } : {}), timezone }, next_run_at: null } };
}

const text = (v, n) => String(v ?? '').trim().slice(0, n);

/** The channels setting as stored. Only Slack today; posting is not wired yet (stored only). Pure. */
export function channelsOf(input, current = {}) {
  const s = input?.slack ?? {};
  const prev = current?.slack ?? {};
  const avatar = s.avatar === null ? null : typeof s.avatar === 'string' && /^data:image\/(png|jpeg|webp|gif);base64,/.test(s.avatar) && s.avatar.length <= 200_000 ? s.avatar : prev.avatar ?? null;
  return { slack: { on: s.on === undefined ? prev.on === true : s.on === true, identity_name: s.identity_name === undefined ? prev.identity_name ?? null : text(s.identity_name, 80) || null, avatar } };
}

/**
 * The model a Play an agent made runs on (GET-1473, GET-1517), named: the model its AI steps resolve to
 * for whoever pays. On own plan that is the owner's runner (Claude or Codex); on credits our model,
 * with the deploy's writing model as the default. Null when the Play has no AI step. Pure.
 */
export function agentModelOf(r, aiSource, { runnerAgent = null, writing = null, reading = null } = {}) {
  const source = playSourceOf(aiSource, runnerAgent);
  // An ICP check's model counts too (GET-1527): the reading model unless it names one.
  const named = playModelLabel(r?.steps, source, { writingModel: writing, readingModel: reading });
  // Own plan, but its owner has no runner: the run waits for one, so the list says so.
  if (named && aiSource === 'own_plan' && !runnerAgent && (r?.steps ?? []).some((s) => s?.type === 'agent')) return { ...named, label: `${named.label} (no runner connected)`, source_label: "the owner's Claude or ChatGPT subscription, not connected" };
  if (named) return named;
  // No AI step but a prompt: the oldest kind of Play, run as one in-app agent turn on our chat model
  // (routineRunner.mjs), never on a runner.
  if ((Array.isArray(r?.steps) && r.steps.length) || !String(r?.prompt ?? '').trim()) return null;
  const chat = resolveAgentModel();
  return { id: chat.modelId, label: chat.label, vendor: chat.vendor, logo: VENDOR_LOGO[chat.vendor] ?? null, source: 'credits', source_label: 'Root models', effort: null };
}
const VENDOR_LOGO = { Anthropic: 'anthropic', 'Z.ai': 'zai', 'Moonshot AI': 'moonshot', DeepSeek: 'deepseek', Alibaba: 'qwen', MiniMax: 'minimax', Meta: 'meta', OpenAI: 'openai' };

/** One row as the list and the page read it. Pure. */
export function rowOut(r, { viewer, owners = new Map(), stats = new Map(), aiSource = 'credits', runners = new Map(), writing = null, reading = null }) {
  const st = stats.get(r.id) ?? {};
  const team = isTeamWorkflow(r);
  const model = team ? teamWorkflowModel(r.model) : null;
  const agentModel = team ? null : agentModelOf(r, aiSource, { runnerAgent: runners.get(r.user_id) ?? null, writing, reading });
  return {
    id: r.id, name: r.name, description: r.description ?? null, runtime: team ? TEAM_RUNTIME : 'agent',
    status: r.enabled ? 'live' : 'draft', enabled: !!r.enabled,
    visibility: fromVisibility(r.visibility),
    owner: r.user_id ? { id: r.user_id, name: owners.get(r.user_id) ?? null } : null,
    model: model ? { id: model.id, label: model.label, vendor: model.vendor, logo: model.logo } : agentModel,
    trigger: { kind: r.trigger_kind, frequency: r.frequency ?? null, at: r.at_time ? String(r.at_time).slice(0, 5) : null, day_of_week: r.day_of_week ?? null, day_of_month: r.day_of_month ?? null, timezone: r.timezone ?? 'UTC' },
    next_run_at: r.next_run_at ?? null,
    runs_30d: st.runs_30d ?? 0, last_run_at: st.last_run_at ?? r.last_run_at ?? null, last_status: st.last_status ?? null,
    // null, not 0: a Play that saves no rows (a draft, a report) has no record count, and a dash
    // says that honestly where a 0 would read as "it found nothing".
    records_30d: st.records?.size ? st.records.size : null,
    can_edit: team && canEditTeam(r, viewer),
    // Deleting isn't editing (GET-1562): a Play the agent made is the person's to remove from the app.
    can_delete: canEditTeam(r, viewer),
  };
}


// ── Routes ───────────────────────────────────────────────────────────────────

const viewerFrom = (req) => ({ ...viewerOf(req), role: req.workspaceRole ?? null });

async function ownerNames(supabase, ids) {
  const list = [...new Set(ids.filter(Boolean))];
  if (!list.length) return new Map();
  const { data } = await supabase.from('users').select('id, name, email').in('id', list);
  return new Map((data ?? []).map((u) => [u.id, u.name || u.email]));
}

export async function runStats(supabase, workspaceId, ids, now = Date.now()) {
  const stats = new Map();
  if (!ids.length) return stats;
  const since = new Date(now - 30 * 864e5).toISOString();
  const { data, error } = await supabase.from('agent_routine_runs').select('routine_id, status, started_at, step_log')
    .eq('workspace_id', workspaceId).in('routine_id', ids).gte('started_at', since).order('started_at', { ascending: false }).limit(5000);
  if (error) throw error;
  for (const r of data ?? []) {
    const s = stats.get(r.routine_id) ?? { runs_30d: 0, last_run_at: null, last_status: null, records: new Set() };
    if (r.status !== 'skipped') s.runs_30d += 1;
    if (!s.last_run_at) { s.last_run_at = r.started_at; s.last_status = r.status; }
    // How many records this Play HAS, not how many it wrote (GET-1516). A living table upserts, so
    // the same account comes back run after run; summing per-run counts would print 612 for a table
    // holding 400. The ids are deduplicated instead, which is the number a person means by "how
    // many accounts are in this Play".
    for (const line of Array.isArray(r.step_log) ? r.step_log : []) {
      for (const id of Array.isArray(line?.record_ids) ? line.record_ids : []) if (id) s.records.add(id);
    }
    stats.set(r.routine_id, s);
  }
  return stats;
}

export function makeTeamWorkflowsRouter({ supabase: given = null, deps = null } = {}) {
  const router = Router();
  const db = () => given ?? getSupabaseClient();
  const runDeps = async () => deps ?? (await defaultDeps({ supabase: db() }));

  router.use((req, res, next) => (req.workspaceId ? next() : res.status(400).json({ error: 'workspace_id_required' })));

  router.get('/models', (_req, res) => res.json({ models: modelsForApp(), default: DEFAULT_TEAM_WORKFLOW_MODEL }));

  router.param('id', async (req, res, next, id) => {
    try {
      if (!/^[0-9a-f-]{36}$/i.test(id)) return res.status(404).json({ error: 'not_found' });
      if (await ownsRoutine(db(), req.workspaceId, id)) return res.status(404).json({ error: 'not_found' });
      const { data: row, error } = await db().from('agent_routines').select('*').eq('id', id).eq('workspace_id', req.workspaceId).maybeSingle();
      if (error) throw error;
      if (!row || !canSeeTeam(row, viewerFrom(req))) return res.status(404).json({ error: 'not_found' });
      req.routine = row;
      return next();
    } catch (err) {
      console.error('[team-workflows :id]', err?.message ?? err);
      return res.status(500).json({ error: 'internal_error' });
    }
  });
  const editable = (req, res, next) => {
    if (!isTeamWorkflow(req.routine)) return res.status(409).json({ error: 'agent_workflow', message: 'This workflow was made by an agent. Ask your agent to change it.' });
    if (!canEditTeam(req.routine, viewerFrom(req))) return res.status(403).json({ error: 'read_only', message: 'Only its owner can change a personal workflow.' });
    return next();
  };
  // Who may delete (GET-1562): anyone who may edit it, agent-made or not. Its steps stay the agent's to change.
  const deletable = (req, res, next) => {
    if (!canEditTeam(req.routine, viewerFrom(req))) return res.status(403).json({ error: 'read_only', message: 'Only its owner can delete a personal Play.' });
    return next();
  };
  const guarded = (label, fn) => async (req, res) => {
    try { return await fn(req, res); } catch (err) { console.error(`[team-workflows ${label}]`, err?.message ?? err); if (!res.headersSent) res.status(500).json({ error: 'internal_error' }); }
  };

  router.get('/', guarded('list', async (req, res) => {
    const supabase = db();
    const viewer = viewerFrom(req);
    const { data, error } = await onlyOrdinaryRoutines(supabase.from('agent_routines').select('*').eq('workspace_id', req.workspaceId)).order('created_at', { ascending: false }).limit(500);
    if (error) throw error;
    // Built here and made by the person's agent over MCP (GET-1470): both are Plays they own, so both
    // are listed. One an agent made opens on its read-only page.
    const rows = (data ?? []).filter((r) => canSeeTeam(r, viewer));
    const [owners, stats, usage, aiSource, runners] = await Promise.all([
      ownerNames(supabase, rows.map((r) => r.user_id)),
      runStats(supabase, req.workspaceId, rows.map((r) => r.id)),
      supabase.from('workflow_run_usage').select('cost_usd').eq('workspace_id', req.workspaceId).gte('created_at', monthStart(new Date())).limit(10000),
      workflowAiSource(supabase, req.workspaceId).catch(() => 'credits'),
      runnerAgents(supabase, req.workspaceId).catch(() => new Map()),
    ]);
    const writing = writingModel(), reading = pipelineModel();
    const out = rows.map((r) => rowOut(r, { viewer, owners, stats, aiSource, runners, writing, reading }));
    res.json({
      workflows: out,
      counts: { all: out.length, company: out.filter((w) => w.visibility === COMPANY).length, personal: out.filter((w) => w.visibility === PERSONAL_WORD).length },
      // Only whether runs are stopped by the monthly limit: usage totals are billing's to show.
      usage: { cap_reached: (usage.data ?? []).reduce((s, r) => s + (Number(r.cost_usd) || 0), 0) >= MONTHLY_SPEND_CAP_USD },
      can_build: viewer.role !== 'viewer' && !!viewer.userId,
    });
  }));

  router.post('/', guarded('create', async (req, res) => {
    const viewer = viewerFrom(req);
    if (!viewer.userId || viewer.role === 'viewer') return res.status(403).json({ error: 'read_only' });
    const name = text(req.body?.name, 120);
    if (!name) return res.status(400).json({ error: 'name_required' });
    const visibility = toVisibility(req.body?.visibility ?? COMPANY);
    if (!visibility) return res.status(400).json({ error: 'invalid_visibility', supported: [COMPANY, PERSONAL_WORD] });
    const { data, error } = await db().from('agent_routines').insert({
      workspace_id: req.workspaceId, user_id: viewer.userId, name, description: text(req.body?.description, 500) || null,
      runtime: TEAM_RUNTIME, model: DEFAULT_TEAM_WORKFLOW_MODEL, prompt: null, enabled: false, trigger_kind: 'manual',
      visibility, channels: {}, memory_enabled: false, brain_enabled: true,
    }).select('*').single();
    if (error) throw error;
    res.status(201).json(rowOut(data, { viewer, owners: await ownerNames(db(), [viewer.userId]) }));
  }));

  router.get('/:id', guarded('get', async (req, res) => {
    const supabase = db();
    const r = req.routine;
    const viewer = viewerFrom(req);
    const [owners, stats, runs, usage, slack, aiSource, runners] = await Promise.all([
      ownerNames(supabase, [r.user_id]),
      runStats(supabase, req.workspaceId, [r.id]),
      supabase.from('agent_routine_runs').select('id, status, error, started_at, finished_at, document_id, state').eq('routine_id', r.id).order('started_at', { ascending: false }).limit(25),
      supabase.from('workflow_run_usage').select('run_id, model, input_tokens, output_tokens, cost_usd, billable_usd').eq('routine_id', r.id).order('created_at', { ascending: false }).limit(25),
      import('../../lib/slack.mjs').then((m) => m.getWorkspaceSlackBot(supabase, req.workspaceId)).catch(() => null),
      isTeamWorkflow(r) ? 'credits' : workflowAiSource(supabase, req.workspaceId).catch(() => 'credits'),
      isTeamWorkflow(r) ? new Map() : runnerAgents(supabase, req.workspaceId).catch(() => new Map()),
    ]);
    const byRun = new Map((usage.data ?? []).map((u) => [u.run_id, u]));
    res.json({
      ...rowOut(r, { viewer, owners, stats, aiSource, runners, writing: writingModel(), reading: pipelineModel() }),
      instructions: r.prompt ?? '',
      channels: { slack: { on: r.channels?.slack?.on === true, identity_name: r.channels?.slack?.identity_name ?? null, avatar: r.channels?.slack?.avatar ?? null, connected: !!slack } },
      memory: { on: r.memory_enabled === true, note: r.memory_md ?? '' },
      brain: { on: r.brain_enabled !== false },
      runs: (runs.data ?? []).map((x) => ({
        id: x.id, status: x.status, error: x.error ?? null, trigger: x.state?.trigger ?? null,
        started_at: x.started_at, finished_at: x.finished_at ?? null,
        duration_ms: x.finished_at ? Date.parse(x.finished_at) - Date.parse(x.started_at) : null,
        document_id: x.document_id ?? null, usage: byRun.get(x.id) ?? null,
        // A Personal run's output is on the run, readable by its owner only (GET /:id/runs/:runId/output).
        output: x.document_id ? 'page' : x.state?.output ? (mayReadRunOutput(x, viewer.userId) ? 'private' : 'hidden') : null,
      })),
    });
  }));

  router.get('/:id/runs/:runId/output', guarded('output', async (req, res) => {
    const { data: run, error } = await db().from('agent_routine_runs').select('id, routine_id, document_id, state')
      .eq('id', req.params.runId).eq('routine_id', req.routine.id).eq('workspace_id', req.workspaceId).maybeSingle();
    if (error) throw error;
    if (!run) return res.status(404).json({ error: 'not_found' });
    if (!mayReadRunOutput(run, viewerFrom(req).userId)) return res.status(404).json({ error: 'not_found', message: 'This output is private to the workflow\'s owner.' });
    if (run.document_id) return res.json({ document_id: run.document_id });
    const o = run.state?.output;
    return o ? res.json({ title: o.title ?? null, headline: o.headline ?? null, markdown: o.markdown ?? '', private: true }) : res.status(404).json({ error: 'no_output' });
  }));

  router.patch('/:id', editable, guarded('patch', async (req, res) => {
    const b = req.body ?? {};
    const r = req.routine;
    const viewer = viewerFrom(req);
    const patch = { updated_at: new Date().toISOString() };
    if (b.name !== undefined) { const n = text(b.name, 120); if (!n) return res.status(400).json({ error: 'name_required' }); patch.name = n; }
    if (b.description !== undefined) patch.description = text(b.description, 500) || null;
    if (b.instructions !== undefined) patch.prompt = String(b.instructions ?? '').slice(0, 20000) || null;
    if (b.model !== undefined) { if (!isTeamWorkflowModel(b.model)) return res.status(400).json({ error: 'invalid_model', supported: modelsForApp().map((m) => m.id) }); patch.model = b.model; }
    if (b.visibility !== undefined) {
      const v = toVisibility(b.visibility);
      if (!v) return res.status(400).json({ error: 'invalid_visibility' });
      // Making it Personal takes it from everyone else: only its owner may.
      if (v === 'personal' && r.user_id !== viewer.userId) return res.status(403).json({ error: 'owner_only', message: 'Only its owner can make it personal.' });
      patch.visibility = v;
    }
    if (b.trigger !== undefined) {
      const t = triggerColumns(b.trigger);
      if (t.error) return res.status(400).json(t);
      Object.assign(patch, t.cols);
    }
    if (b.channels !== undefined) {
      // Slack goes on only when the workspace has Slack connected.
      if (b.channels?.slack?.on === true && r.channels?.slack?.on !== true) {
        const bot = await import('../../lib/slack.mjs').then((m) => m.getWorkspaceSlackBot(db(), req.workspaceId)).catch(() => null);
        if (!bot) return res.status(409).json({ error: 'slack_not_connected', message: 'Connect Slack in Integrations first.' });
      }
      patch.channels = channelsOf(b.channels, r.channels);
    }
    if (b.brain?.on !== undefined) patch.brain_enabled = b.brain.on === true;
    if (b.memory !== undefined) {
      if (b.memory?.on !== undefined) patch.memory_enabled = b.memory.on === true;
      if (typeof b.memory?.note === 'string') patch.memory_md = b.memory.note.slice(0, 8000);
    }
    if (b.live !== undefined) {
      const live = b.live === true;
      if (live && !String(patch.prompt ?? r.prompt ?? '').trim()) return res.status(400).json({ error: 'no_instructions', message: 'Add agent instructions before you make it live.' });
      patch.enabled = live;
    }
    const merged = { ...r, ...patch };
    if (merged.enabled && merged.trigger_kind === 'clock') patch.next_run_at = nextRunAt(merged, new Date())?.toISOString() ?? null;
    const { data, error } = await db().from('agent_routines').update(patch).eq('id', r.id).eq('workspace_id', req.workspaceId).select('*').single();
    if (error) throw error;
    res.json(rowOut(data, { viewer, owners: await ownerNames(db(), [data.user_id]) }));
  }));

  router.post('/:id/duplicate', guarded('duplicate', async (req, res) => {
    const viewer = viewerFrom(req);
    const r = req.routine;
    if (!isTeamWorkflow(r)) return res.status(409).json({ error: 'agent_workflow', message: 'Ask your agent to copy a workflow it made.' });
    if (!viewer.userId || viewer.role === 'viewer') return res.status(403).json({ error: 'read_only' });
    const { data, error } = await db().from('agent_routines').insert({
      workspace_id: req.workspaceId, user_id: viewer.userId, name: `${r.name} (copy)`.slice(0, 120), description: r.description ?? null,
      runtime: TEAM_RUNTIME, model: r.model, prompt: r.prompt, enabled: false, trigger_kind: 'manual',
      visibility: r.visibility === 'personal' ? 'personal' : 'shared', channels: r.channels ?? {}, memory_enabled: r.memory_enabled === true, brain_enabled: r.brain_enabled !== false,
    }).select('*').single();
    if (error) throw error;
    res.status(201).json(rowOut(data, { viewer, owners: await ownerNames(db(), [viewer.userId]) }));
  }));

  router.delete('/:id', deletable, guarded('delete', async (req, res) => {
    const { error } = await db().from('agent_routines').delete().eq('id', req.routine.id).eq('workspace_id', req.workspaceId);
    if (error) throw error;
    res.json({ deleted: true });
  }));

  router.post('/:id/test', editable, guarded('test', async (req, res) => {
    const d = await runDeps();
    const claimed = await claimTeamRun(req.routine, { trigger: 'test', deps: d });
    if (claimed.refused) return res.status(409).json({ error: claimed.refused.code, message: claimed.refused.message, run_id: claimed.run?.id ?? null });
    if (!claimed.run) return res.status(409).json({ error: 'busy' });
    // Runs on after the answer: a run reads and writes for up to a minute or two; the page polls.
    executeTeamRun(req.routine, claimed.run, { trigger: 'test', deps: d }).catch((e) => console.error('[team-workflows test]', e?.message ?? e));
    res.status(202).json({ run_id: claimed.run.id, status: 'running' });
  }));

  return router;
}

export const teamWorkflowsRouter = makeTeamWorkflowsRouter();
