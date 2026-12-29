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
import {
  getSupabaseClient, nextRunAt, workflowAiSource, runnerAgents, playSourceOf, playModelLabel, writingModel, pipelineModel,
  CALL_SCOPES, CALL_TOPICS, LINEAR_MODES, POST_MEETING_BRIEF_TEMPLATE,
} from '@useroothq/core';
import { viewerOf } from '../../lib/routineVisibility.mjs';
import { resolveAgentModel } from '../../lib/model.mjs';
import { ownsRoutine, onlyOrdinaryRoutines } from '../../lib/routineAccess.mjs';
import { modelsForApp, isTeamWorkflowModel, teamWorkflowModel, defaultTeamWorkflowModel, resolveRunnableModel, MONTHLY_SPEND_CAP_USD } from '../../config/teamWorkflowModels.mjs';
import { normalizeEmailRecipients, validateWebhookUrl } from '../../lib/teamWorkflowDeliver.mjs';
import { TEAM_RUNTIME, isTeamWorkflow, claimTeamRun, executeTeamRun, defaultDeps, monthStart, mayReadRunOutput } from '../../lib/teamWorkflowRun.mjs';
import { isLinearSyncWorkflow, runLinearSyncWorkflow } from '../../lib/linearWorkflowTemplate.mjs';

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
 * The trigger as table columns. Supports `manual`, `clock` (schedule), and `call_ended` (GET-1942).
 * Returns { cols } or { error }. Pure.
 */
export function triggerColumns(t) {
  const kind = t?.kind ?? 'manual';
  if (kind === 'manual') return { cols: { trigger_kind: 'manual', frequency: null, at_time: null, offset_minutes: null, day_of_week: null, day_of_month: null, next_run_at: null, trigger_config: {} } };
  if (kind === 'call_ended') {
    const call_scope = String(t.call_scope ?? 'all');
    if (!CALL_SCOPES.includes(call_scope)) return { error: 'invalid_call_scope', supported: [...CALL_SCOPES] };
    const rawTopics = Array.isArray(t.topics) ? t.topics.map((x) => String(x).trim()).filter(Boolean) : [];
    const badTopic = rawTopics.find((x) => !CALL_TOPICS.includes(x));
    if (badTopic) return { error: 'invalid_topic', topic: badTopic, supported: [...CALL_TOPICS] };
    const topics = [...new Set(rawTopics)];
    const tools = Array.isArray(t.tools) ? [...new Set(t.tools.map((x) => String(x).toLowerCase().trim()).filter(Boolean))].slice(0, 10) : [];
    return {
      cols: {
        trigger_kind: 'call_ended', frequency: null, at_time: null, offset_minutes: null, day_of_week: null, day_of_month: null, next_run_at: null,
        trigger_config: { call_scope, topics, tools },
      },
    };
  }
  if (kind !== 'clock') return { error: 'unsupported_trigger', detail: 'Schedule and after-a-call are supported today. Deal won or lost, before a meeting and new email come next.' };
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

/** The channels/connectors/destinations setting as stored (Slack, Linear, Email, Webhook; GET-1942, GET-1944). Pure. */
export function channelsOf(input, current = {}) {
  const s = input?.slack ?? {};
  const prevS = current?.slack ?? {};
  const avatar = s.avatar === null ? null : typeof s.avatar === 'string' && /^data:image\/(png|jpeg|webp|gif);base64,/.test(s.avatar) && s.avatar.length <= 200_000 ? s.avatar : prevS.avatar ?? null;
  const l = input?.linear ?? {};
  const prevL = current?.linear ?? {};
  const mode = l.mode === undefined ? (LINEAR_MODES.includes(prevL.mode) ? prevL.mode : 'product_dev') : (LINEAR_MODES.includes(l.mode) ? l.mode : 'product_dev');
  const team_id = l.team_id === undefined ? (prevL.team_id ?? null) : (text(l.team_id, 80) || null);
  const e = input?.email ?? {};
  const prevE = current?.email ?? {};
  const emailTo = e.to !== undefined
    ? (Array.isArray(e.to) ? e.to.map((x) => text(x, 200).toLowerCase()).filter(Boolean).slice(0, 10) : [])
    : (Array.isArray(prevE.to) ? prevE.to : []);
  const w = input?.webhook ?? {};
  const prevW = current?.webhook ?? {};
  const webhookUrl = w.url === undefined ? (prevW.url ?? null) : (text(w.url, 1000) || null);
  return {
    slack: { on: s.on === undefined ? prevS.on === true : s.on === true, identity_name: s.identity_name === undefined ? prevS.identity_name ?? null : text(s.identity_name, 80) || null, avatar },
    linear: {
      on: l.on === undefined ? prevL.on === true : l.on === true,
      mode,
      create_issues: l.create_issues === undefined ? prevL.create_issues === true : l.create_issues === true,
      team_id,
    },
    email: {
      on: e.on === undefined ? prevE.on === true : e.on === true,
      to: emailTo,
    },
    webhook: {
      on: w.on === undefined ? prevW.on === true : (w.on === true && Boolean(webhookUrl)),
      url: webhookUrl,
    },
  };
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
    owner: r.user_id
      ? (() => {
          const info = owners.get(r.user_id);
          if (info && typeof info === 'object') {
            return { id: r.user_id, name: info.name ?? null, email: info.email ?? null, profile_picture_url: info.profile_picture_url ?? null };
          }
          return { id: r.user_id, name: info ?? null };
        })()
      : null,
    model: model ? { id: model.id, label: model.label, vendor: model.vendor, logo: model.logo } : agentModel,
    trigger: {
      kind: r.trigger_kind, frequency: r.frequency ?? null, at: r.at_time ? String(r.at_time).slice(0, 5) : null,
      day_of_week: r.day_of_week ?? null, day_of_month: r.day_of_month ?? null, timezone: r.timezone ?? 'UTC',
      ...(r.trigger_kind === 'call_ended' ? {
        call_scope: CALL_SCOPES.includes(r.trigger_config?.call_scope) ? r.trigger_config.call_scope : 'all',
        topics: Array.isArray(r.trigger_config?.topics) ? r.trigger_config.topics : [],
        tools: Array.isArray(r.trigger_config?.tools) ? r.trigger_config.tools : [],
      } : {}),
    },
    next_run_at: r.next_run_at ?? null,
    runs_30d: st.runs_30d ?? 0, last_run_at: st.last_run_at ?? r.last_run_at ?? null, last_status: st.last_status ?? null,
    // null, not 0: a Play that saves no rows (a draft, a report) has no record count, and a dash
    // says that honestly where a 0 would read as "it found nothing".
    records_30d: st.records?.size ? st.records.size : null,
    can_edit: team && canEditTeam(r, viewer),
    // Deleting isn't editing (GET-1562): a Play the agent made is the person's to remove from the app.
    can_delete: canEditTeam(r, viewer),
    action_kind: r.action?.kind ?? null,
    prompt: r.prompt ?? null,
    channels: r.channels ?? {},
    graph: r.draft?.graph ?? null,
  };
}


// ── Routes ───────────────────────────────────────────────────────────────────

const viewerFrom = (req) => ({ ...viewerOf(req), role: req.workspaceRole ?? null });

async function ownerNames(supabase, ids) {
  const list = [...new Set(ids.filter(Boolean))];
  if (!list.length) return new Map();
  const { data } = await supabase.from('users').select('id, name, email, profile_picture_url').in('id', list);
  return new Map((data ?? []).map((u) => [u.id, { name: u.name || u.email, email: u.email ?? null, profile_picture_url: u.profile_picture_url ?? null }]));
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

  router.get('/models', (_req, res) => res.json({ models: modelsForApp(), default: defaultTeamWorkflowModel() }));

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

  // Recent run history across every visible workflow in the workspace (for /workflows?tab=history).
  router.get('/runs', guarded('runs', async (req, res) => {
    const supabase = db();
    const viewer = viewerFrom(req);
    const { data: routines, error: rErr } = await onlyOrdinaryRoutines(
      supabase.from('agent_routines').select('id, name, visibility, user_id, trigger_kind').eq('workspace_id', req.workspaceId),
    ).limit(500);
    if (rErr) throw rErr;
    const visible = (routines ?? []).filter((r) => canSeeTeam(r, viewer));
    if (!visible.length) return res.json({ runs: [] });
    const byId = new Map(visible.map((r) => [r.id, r]));
    const { data: runs, error } = await supabase
      .from('agent_routine_runs')
      .select('id, routine_id, status, error, started_at, finished_at, state, step_log')
      .eq('workspace_id', req.workspaceId)
      .in('routine_id', [...byId.keys()])
      .order('started_at', { ascending: false })
      .limit(100);
    if (error) throw error;
    return res.json({
      runs: (runs ?? []).map((x) => {
        const wf = byId.get(x.routine_id);
        return {
          id: x.id,
          workflow_id: x.routine_id,
          workflow_name: wf?.name ?? 'Workflow',
          trigger: x.state?.trigger ?? wf?.trigger_kind ?? 'manual',
          status: x.status,
          error: x.error ?? null,
          summary: x.state?.summary ?? null,
          step_log: Array.isArray(x.step_log) ? x.step_log : [],
          started_at: x.started_at,
          finished_at: x.finished_at ?? null,
          duration_ms: x.finished_at ? Math.max(0, Date.parse(x.finished_at) - Date.parse(x.started_at)) : null,
        };
      }),
    });
  }));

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
    const tpl = req.body?.template === POST_MEETING_BRIEF_TEMPLATE.id ? POST_MEETING_BRIEF_TEMPLATE : null;
    const name = text(req.body?.name ?? tpl?.name, 120);
    if (!name) return res.status(400).json({ error: 'name_required' });
    const visibility = toVisibility(req.body?.visibility ?? (tpl ? tpl.visibility : COMPANY));
    if (!visibility) return res.status(400).json({ error: 'invalid_visibility', supported: [COMPANY, PERSONAL_WORD] });
    const linearConn = tpl
      ? await import('../../providers/linear.mjs').then((m) => m.getLinearClient(db(), req.workspaceId)).catch(() => null)
      : null;
    const insertRow = {
      workspace_id: req.workspaceId,
      user_id: viewer.userId,
      name,
      description: text(req.body?.description ?? tpl?.description, 500) || null,
      runtime: TEAM_RUNTIME,
      model: defaultTeamWorkflowModel(),
      prompt: tpl ? tpl.instructions : null,
      enabled: false,
      trigger_kind: tpl ? tpl.trigger.kind : 'manual',
      trigger_config: tpl ? { call_scope: tpl.trigger.call_scope, topics: tpl.trigger.topics, tools: tpl.trigger.tools } : {},
      visibility,
      channels: tpl ? {
        linear: { on: Boolean(linearConn), mode: 'product_dev', create_issues: false, team_id: linearConn?.defaultTeamId ?? null },
        email: { on: Boolean(process.env.RESEND_API_KEY), to: [] },
        webhook: { on: false, url: null },
      } : {},
      memory_enabled: tpl ? tpl.memory_enabled : false,
      brain_enabled: tpl ? tpl.brain_enabled : true,
    };
    const { data, error } = await db().from('agent_routines').insert(insertRow).select('*').single();
    if (error) throw error;
    res.status(201).json(rowOut(data, { viewer, owners: await ownerNames(db(), [viewer.userId]) }));
  }));

  router.get('/:id', guarded('get', async (req, res) => {
    const supabase = db();
    const r = req.routine;
    const viewer = viewerFrom(req);
    const [owners, stats, runs, usage, slack, linearConn, aiSource, runners] = await Promise.all([
      ownerNames(supabase, [r.user_id]),
      runStats(supabase, req.workspaceId, [r.id]),
      supabase.from('agent_routine_runs').select('id, status, error, started_at, finished_at, document_id, state, step_log').eq('routine_id', r.id).order('started_at', { ascending: false }).limit(25),
      supabase.from('workflow_run_usage').select('run_id, model, input_tokens, output_tokens, cost_usd, billable_usd').eq('routine_id', r.id).order('created_at', { ascending: false }).limit(25),
      import('../../lib/slack.mjs').then((m) => m.getWorkspaceSlackBot(supabase, req.workspaceId)).catch(() => null),
      import('../../providers/linear.mjs').then((m) => m.getLinearClient(supabase, req.workspaceId)).catch(() => null),
      isTeamWorkflow(r) ? 'credits' : workflowAiSource(supabase, req.workspaceId).catch(() => 'credits'),
      isTeamWorkflow(r) ? new Map() : runnerAgents(supabase, req.workspaceId).catch(() => new Map()),
    ]);
    const byRun = new Map((usage.data ?? []).map((u) => [u.run_id, u]));
    res.json({
      ...rowOut(r, { viewer, owners, stats, aiSource, runners, writing: writingModel(), reading: pipelineModel() }),
      instructions: r.prompt ?? '',
      channels: {
        slack: { on: r.channels?.slack?.on === true, identity_name: r.channels?.slack?.identity_name ?? null, avatar: r.channels?.slack?.avatar ?? null, connected: !!slack },
        linear: {
          on: r.channels?.linear?.on === true,
          mode: LINEAR_MODES.includes(r.channels?.linear?.mode) ? r.channels.linear.mode : 'product_dev',
          create_issues: r.channels?.linear?.create_issues === true,
          team_id: r.channels?.linear?.team_id ?? linearConn?.defaultTeamId ?? null,
          connected: !!linearConn,
          teams: linearConn?.teams ?? [],
        },
        email: {
          on: r.channels?.email?.on === true,
          to: canEditTeam(r, viewer) && Array.isArray(r.channels?.email?.to) ? r.channels.email.to : [],
          configured: Boolean(process.env.RESEND_API_KEY),
        },
        webhook: {
          on: r.channels?.webhook?.on === true,
          url: canEditTeam(r, viewer) ? (r.channels?.webhook?.url ?? null) : null,
          configured: Boolean(r.channels?.webhook?.url),
        },
      },
      memory: { on: r.memory_enabled === true, note: r.memory_md ?? '' },
      brain: { on: r.brain_enabled !== false },
      runs: (runs.data ?? []).map((x) => {
        const readable = mayReadRunOutput(x, viewer.userId);
        const hasOutput = Boolean(x.document_id || x.state?.output);
        const rawDel = Array.isArray(x.step_log) ? x.step_log.find((s) => s?.deliveries)?.deliveries : null;
        // Sanitized delivery receipt (no recipient emails or webhook URLs leaked; GET-1946).
        const deliveries = readable && rawDel ? {
          ...(rawDel.email ? { email: { ok: Boolean(rawDel.email.ok), sent: Number(rawDel.email.sent ?? 0), total: Number(rawDel.email.total ?? 0), skipped: Boolean(rawDel.email.skipped) } } : {}),
          ...(rawDel.webhook ? { webhook: { ok: Boolean(rawDel.webhook.ok), status: Number.isFinite(Number(rawDel.webhook.status)) ? Number(rawDel.webhook.status) : null } } : {}),
        } : null;
        return {
          id: x.id, status: x.status, error: x.error ?? null, trigger: x.state?.trigger ?? null,
          started_at: x.started_at, finished_at: x.finished_at ?? null,
          duration_ms: x.finished_at ? Date.parse(x.finished_at) - Date.parse(x.started_at) : null,
          document_id: readable ? (x.document_id ?? null) : null, usage: byRun.get(x.id) ?? null,
          ...(deliveries && Object.keys(deliveries).length ? { deliveries } : {}),
          // A Personal run's output stays hidden from anyone other than its owner even if the workflow
          // is later switched to Company (GET-1941).
          output: !hasOutput ? null : !readable ? 'hidden' : x.document_id ? 'page' : 'private',
        };
      }),
    });
  }));

  router.get('/:id/runs/:runId/output', guarded('output', async (req, res) => {
    const { data: run, error } = await db().from('agent_routine_runs').select('id, routine_id, document_id, state')
      .eq('id', req.params.runId).eq('routine_id', req.routine.id).eq('workspace_id', req.workspaceId).maybeSingle();
    if (error) throw error;
    if (!run) return res.status(404).json({ error: 'not_found' });
    if (!mayReadRunOutput(run, viewerFrom(req).userId)) return res.status(404).json({ error: 'not_found', message: 'This output is private to the workflow\'s owner.' });
    const o = run.state?.output;
    if (run.document_id) {
      return res.json({
        document_id: run.document_id,
        ...(o ? { title: o.title ?? null, headline: o.headline ?? null, markdown: o.markdown ?? '' } : {}),
        ...(run.state?.private_to ? { private: true } : {}),
      });
    }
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
    if (b.graph && typeof b.graph === 'object' && Array.isArray(b.graph.steps)) {
      patch.draft = { ...(r.draft && typeof r.draft === 'object' ? r.draft : {}), graph: b.graph };
    }
    if (b.model !== undefined) {
      if (!isTeamWorkflowModel(b.model)) return res.status(400).json({ error: 'invalid_model', message: 'Unknown model.', supported: modelsForApp().map((m) => m.id) });
      if (b.model !== r.model && !resolveRunnableModel(b.model)) return res.status(400).json({ error: 'model_not_configured', message: 'That model is not configured on this server.' });
      patch.model = b.model;
    }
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
      // Linear goes on only when the workspace has Linear connected (GET-1942).
      if (b.channels?.linear?.on === true && r.channels?.linear?.on !== true) {
        const lin = await import('../../providers/linear.mjs').then((m) => m.getLinearClient(db(), req.workspaceId)).catch(() => null);
        if (!lin) return res.status(409).json({ error: 'linear_not_connected', message: 'Connect Linear in Integrations first.' });
      }
      // Email recipient validation (GET-1944).
      let emailToOverride;
      if (b.channels?.email?.to !== undefined) {
        const checked = normalizeEmailRecipients(b.channels.email.to);
        if (checked.error) {
          const msg = checked.error === 'too_many_email_recipients'
            ? `Up to ${checked.max} email recipients are allowed.`
            : 'Enter valid email addresses separated by commas.';
          return res.status(400).json({ ...checked, message: msg });
        }
        emailToOverride = checked.emails;
      }
      // Webhook URL SSRF validation (GET-1944).
      let webhookUrlOverride;
      if (b.channels?.webhook?.url !== undefined) {
        const checked = await validateWebhookUrl(b.channels.webhook.url);
        if (checked.error) return res.status(400).json(checked);
        webhookUrlOverride = checked.url;
      }
      const nextWebhookOn = webhookUrlOverride === null && b.channels?.webhook?.on !== true
        ? false
        : b.channels?.webhook?.on;
      if (nextWebhookOn === true) {
        const effectiveUrl = webhookUrlOverride !== undefined ? webhookUrlOverride : (r.channels?.webhook?.url ?? null);
        if (!effectiveUrl) return res.status(400).json({ error: 'webhook_url_required', message: 'Add a public https:// webhook URL first.' });
        if (webhookUrlOverride === undefined) {
          const checked = await validateWebhookUrl(effectiveUrl);
          if (checked.error) return res.status(400).json(checked);
        }
      }
      const nextChannelsInput = {
        ...b.channels,
        ...(emailToOverride !== undefined ? { email: { ...b.channels.email, to: emailToOverride } } : {}),
        ...(webhookUrlOverride !== undefined
          ? { webhook: { ...b.channels.webhook, url: webhookUrlOverride, ...(webhookUrlOverride === null ? { on: false } : {}) } }
          : {}),
      };
      patch.channels = channelsOf(nextChannelsInput, r.channels);
    }
    if (b.brain?.on !== undefined) patch.brain_enabled = b.brain.on === true;
    if (b.memory !== undefined) {
      if (b.memory?.on !== undefined) patch.memory_enabled = b.memory.on === true;
      if (typeof b.memory?.note === 'string') patch.memory_md = b.memory.note.slice(0, 8000);
    }
    // Any visibility transition (Personal -> Company OR Company -> Personal) clears email recipients
    // and webhook URLs so private tokens never leak to Company AND teammate-added endpoints never
    // receive Personal outputs (GET-1944). Personal -> Company also clears memory_md and Linear issue creation.
    if (patch.visibility && patch.visibility !== r.visibility) {
      const mergedChannels = channelsOf(patch.channels ?? b.channels, r.channels);
      const sharingPersonal = r.visibility === 'personal' && patch.visibility === 'shared';
      if (sharingPersonal) patch.memory_md = null;
      patch.channels = {
        ...mergedChannels,
        ...(sharingPersonal ? { linear: { ...mergedChannels.linear, create_issues: false } } : {}),
        email: { on: false, to: [] },
        webhook: { on: false, url: null },
      };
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
    const copyChannels = channelsOf(r.channels ?? {}, {});
    const { data, error } = await db().from('agent_routines').insert({
      workspace_id: req.workspaceId, user_id: viewer.userId, name: `${r.name} (copy)`.slice(0, 120), description: r.description ?? null,
      runtime: TEAM_RUNTIME, model: r.model, prompt: r.prompt, enabled: false, trigger_kind: 'manual',
      visibility: r.visibility === 'personal' ? 'personal' : 'shared',
      channels: { ...copyChannels, email: { on: false, to: [] }, webhook: { on: false, url: null } },
      memory_enabled: r.memory_enabled === true, brain_enabled: r.brain_enabled !== false,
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
    if (isLinearSyncWorkflow(req.routine)) {
      const out = await runLinearSyncWorkflow(db(), req.routine, { trigger: 'manual' });
      return res.json(out);
    }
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
