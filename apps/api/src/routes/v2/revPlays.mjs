// /v2/rev-plays — Workflows for agents (GET-1087), and the MCP `rev_plays` tool's door.
//
// A workflow is an agent_routines row, the same one /v2/workflows and the Workflows page write. This
// adds what an agent needs on top: the templates, the plan's limit counted the way the app counts it
// (every workflow, on or off), and a refusal in words for anything that would save and never deliver.
//
//   GET   /v2/rev-plays/templates        the templates, each saying whether this workspace can create it
//   GET   /v2/rev-plays/playbooks        the playbook library (GET-1376): slug, title, the short prompt, outputs
//   GET   /v2/rev-plays/playbooks/:slug  one playbook whole: the spec and the exact shapes to create
//   GET   /v2/rev-plays                  the caller's workflows (a member's own; an admin's whole workspace)
//   POST  /v2/rev-plays                  { template, to?, name?, enabled? } or { trigger, steps, name?, enabled? }
//   GET   /v2/rev-plays/:id              one workflow whole: trigger, steps, version, and its last runs with what each produced
//   PATCH /v2/rev-plays/:id              { name?, trigger?, steps?, enabled?, visibility? }: checked as a create is (GET-1370)
//   DELETE /v2/rev-plays/:id             removes it and its run history, and frees its slot
//   POST  /v2/rev-plays/:id/test         runs it once on its latest real trigger, sending nothing
//   GET   /v2/rev-plays/:id/runs/:runId  that run, step by step
//
// A workflow runs as a person, so every call but the templates needs one: a member key, which acts as
// that member. A workspace key (no person, GET-248) is refused: a workflow writes account content
// and sends it on. Any member may make a personal one, on a closed workspace too: it fires only on
// what its owner may see. Only an admin shares one with the team, and a shared one is read-only to
// everyone else (lib/routineVisibility.mjs).
import { Router } from 'express';
import { PLAYS, playOf, enabledPlays, setPlayEnabled } from '../../lib/plays.mjs';
import { DATA_STEP_TYPES, dataStepsProblem, dataCreditsMax, playModelMenu, writingModel } from '@useroothq/core';
import { playGuideText, PLAY_RECIPES, NOT_PLAYS } from '../../lib/playGuide.mjs';
import { getSupabaseClient, revPlayTemplateById, listRevPlayTemplates, agentColumnsOf, startTestRun, getAutomationRun, getCrmProfile, confirmCrmProfile, refreshCrmProfile, profileText } from '@useroothq/core';
import { resolveTeamAndPlan } from '../../lib/access.mjs';
import { allowQueryParams } from '../../lib/v2Query.mjs';
import { isApiTier, isSelfHosted, planName } from '../../lib/plans.mjs';
import { requireUsage } from '../../lib/meters.mjs';
import { playModelMenuFor, playModelSetup, stepModelsCheck, storedModels } from '../../lib/playModelCheck.mjs';
import { workflowCostOut, parseRunCap } from '../../lib/automationCredits.mjs';
import { isMissingFlowColumn } from '../../lib/flows.mjs';
import { onlyOrdinaryRoutines, ownerColumnMissing } from '../../lib/routineAccess.mjs';
import {
  insertFlow, automationLimitHit, routinesInPool, workspaceAutomationLimit, LIVE_TRIGGERS, NEEDS_MIGRATION,
} from '../api/automations.mjs';
import {
  buildColumns, loadEditable, loadOwned, stepsIn, storedSteps, triggerIn, triggerOut, withTriggerTools, workflowOut, workflowSummary,
} from './workflows.mjs';
import { loadPlaybooks, playbookBySlug, playbookCard, playbookText, pickShape, checkAgainstPlaybook, playbookProblem } from '../../lib/workflowPlaybooks.mjs';
import { PERSONAL, SHARED, createVisibility, viewerOf, visibilityChange, visibilityFields } from '../../lib/routineVisibility.mjs';

export const revPlaysV2Router = Router();

const CREATE_FIELDS = ['template', 'to', 'name', 'description', 'trigger', 'steps', 'enabled', 'visibility', 'playbook', 'follow_playbook', 'asked'];
const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const MEETING_TOOLS = ['fireflies', 'granola', 'wispr', 'fathom', 'fellow', 'ringcentral', 'otter', 'zoom'];
// A trigger nothing fires yet, and the webhook event that does cover the moment, where there is one.
const WEBHOOK_INSTEAD = { deal_stalled: 'deal.stalled', expansion_signal: 'account.expansion_requested' };

const emailStep = (flow) => flow.steps.find(s => s.type === 'email');

/** Where a template's first send is left blank for the user to fill in. Pure. */
const needsTo = (flow) => { const s = emailStep(flow); return !!s && !String(s.config?.to ?? '').trim(); };

/** Why this workspace cannot create a template, or null. Pure. */
export function templateRefusal(t, { apiTier }) {
  const kind = t.flow.trigger.kind;
  // On the Workspace plan Root runs the defaults itself. The API plan runs none, so a default
  // with a live trigger is one more thing it can have.
  if (t.byDefault && !apiTier) return { error: 'runs_by_default', message: `${t.name} already runs for this workspace.` };
  if (!LIVE_TRIGGERS.has(kind)) {
    const instead = WEBHOOK_INSTEAD[kind];
    return { error: 'trigger_not_live', message: `Nothing fires ${t.name} as a workflow yet.${instead ? ` Subscribe a webhook to ${instead} instead.` : ''}`, ...(instead ? { webhook_event: instead } : {}) };
  }
  return null;
}

/** A template as an agent reads it. Pure. */
export function templateView(t, { apiTier }) {
  const refusal = templateRefusal(t, { apiTier });
  const needs = [...new Set((t.tools ?? []).filter(x => x.slug).map(x => (MEETING_TOOLS.includes(x.slug) ? 'notetaker' : x.slug)))];
  return {
    id: t.id, name: t.name, does: t.does, group: t.group,
    trigger: t.flow.trigger.kind, steps: t.flow.steps.map(s => s.type), needs, needs_to: needsTo(t.flow),
    available: !refusal, ...(refusal ? { why_not: refusal.message, ...(refusal.webhook_event ? { webhook_event: refusal.webhook_event } : {}) } : {}),
  };
}

/** The addresses in `to`, first as To and the rest as Cc, or null when one is not an address. Pure. */
export function parseTo(raw) {
  const all = String(raw ?? '').split(/[,;\s]+/).map(x => x.trim().toLowerCase()).filter(Boolean);
  return all.length && all.every(a => EMAIL.test(a)) ? { to: all[0], cc: all.slice(1).join(', ') } : null;
}

/**
 * The flow to save from a template, or `{ fail }`. An Approval step with nothing after it but a Gmail
 * draft comes out on the API plan: a draft waits in Gmail anyway, and that plan's app has no approvals
 * inbox, so the draft would sit behind a review nobody sees. Pure.
 */
export function flowFromTemplate(t, { apiTier, to = null }) {
  const refusal = templateRefusal(t, { apiTier });
  if (refusal) return { fail: { status: 409, body: refusal } };
  let steps = t.flow.steps;
  if (needsTo(t.flow)) {
    const people = parseTo(to);
    if (!people) return { fail: { status: 400, body: { error: 'to_required', message: `${t.name} emails its result. Pass \`to\`: who gets it (an address, or several separated by commas).` } } };
    steps = steps.map(s => (s === emailStep(t.flow) ? { ...s, config: { ...s.config, ...people } } : s));
  }
  if (apiTier) {
    steps = steps.filter((s, i) => s.type !== 'approval'
      || !steps.slice(i + 1).every(x => x.type === 'gmail' && x.config?.mode === 'draft'));
  }
  return { flow: { ...t.flow, steps } };
}

/** Why a custom flow would save and never deliver, or null (GET-1087). Pure. */
const PAID_SOURCES = new Set(['linkedin_posts', 'linkedin_engagers', 'find_companies', 'company_signals']);
const DELIVERS = new Set(['save_rows', 'slack', 'email', 'gmail', 'webhook', 'hubspot', 'create_record', 'document']);

export function customRefusal({ when, steps }, { slack }) {
  if (!LIVE_TRIGGERS.has(when)) {
    const instead = WEBHOOK_INSTEAD[when];
    return { status: 409, body: { error: 'trigger_not_live', trigger: when, live: [...LIVE_TRIGGERS].filter(k => k !== 'before_meeting'),
      message: `Nothing fires ${when} yet.${instead ? ` Subscribe a webhook to ${instead} instead.` : ''}`, ...(instead ? { webhook_event: instead } : {}) } };
  }
  // The routine runner gives a meeting to the in-app agent, not to the steps, so its delivery steps
  // never run and what it writes lands in a thread the API plan cannot open.
  if (when === 'before_meeting') {
    return { status: 409, body: { error: 'trigger_not_available', trigger: when, message: 'A workflow cannot deliver before a meeting yet. Use a clock trigger, or a webhook on interaction.meeting_scheduled.' } };
  }
  // The same runner takes a schedule with nothing but an AI step: it would write where nobody reads.
  if (when === 'clock' && !steps.some(s => s?.type !== 'agent')) {
    return { status: 400, body: { error: 'needs_delivery', message: 'A scheduled workflow needs a step that delivers: email, gmail, slack, webhook, hubspot, document or save_rows.' } };
  }
  // Data steps (GET-1480): each has its input, outside rows pass the ICP check before they go anywhere,
  // the paid sources run on a schedule (not on every call), and something delivers what they found.
  const data = steps.filter(s => DATA_STEP_TYPES.has(s?.type));
  if (data.length) {
    const p = dataStepsProblem(steps);
    if (p) return { status: 400, body: p };
    if (data.some(s => PAID_SOURCES.has(s.type)) && !['clock', 'manual', 'webhook_in'].includes(when)) {
      return { status: 400, body: { error: 'data_source_needs_schedule', message: 'LinkedIn posts, people on posts, find companies and account signals search outside and cost credits, so they run on a schedule (trigger clock), by hand (manual) or on a webhook, not on every call or deal change.' } };
    }
    if (!steps.some(s => DELIVERS.has(s?.type))) {
      return { status: 400, body: { error: 'needs_delivery', message: 'Data steps find rows; end with save_rows (a table on the Play), or slack, email, gmail or webhook, so someone sees them.' } };
    }
  }
  if (steps.some(s => s?.type === 'slack') && !slack) {
    return { status: 402, body: { error: 'slack_not_in_plan', message: 'Slack is not available here. Deliver by email, Gmail draft, webhook or HubSpot.' } };
  }
  return null;
}

/** The 402 at the plan's limit, in the words an agent repeats to the user. Pure. */
export function revPlayLimitBody(planId, limit, { personal = false } = {}) {
  const whose = personal ? 'personal ' : 'shared ';
  return {
    error: 'automation_limit_reached', limit, current_plan: planName(planId),
    message: limit === 0
      ? 'Workflows need an active plan.'
      : `This plan includes ${limit} ${whose}workflow${limit === 1 ? '' : 's'}, on or off, and ${limit === 1 ? 'it is' : 'all are'} in use. Delete one, or upgrade.`,
    upgrade_url: '/settings?section=billing',
  };
}

/** What will stop a new workflow delivering until the user connects something. Pure. */
export function connectionWarnings({ when, steps }, connected) {
  const has = (slug) => connected.includes(slug);
  const out = [];
  if (steps.some(s => s?.type === 'hubspot') && !has('hubspot')) out.push("HubSpot isn't connected, so the HubSpot step will stop the run.");
  if (steps.some(s => s?.type === 'gmail') && !has('gmail')) out.push("Gmail isn't connected, so the Gmail step will stop the run.");
  if (when === 'call_ended' && !MEETING_TOOLS.some(has)) out.push('No notetaker is connected, so no call will trigger this yet.');
  if (when === 'posthog_event' && !has('posthog')) out.push("PostHog isn't connected, so no event will trigger this yet.");
  if (steps.some(s => s?.type === 'wait')) out.push("A wait step is saved but doesn't run yet.");
  return out;
}

/** Where a run's output landed, from its step log (GET-1370): write-ups, Wiki pages, table rows. Pure. */
export function runOutput(run) {
  const log = Array.isArray(run?.step_log) ? run.step_log.filter(x => x && x.step != null) : [];
  const writeUps = [...new Set([...log.map(x => x.document_id), run?.document_id].filter(Boolean))];
  const pages = log.filter(x => x.file_id).map(x => ({ step: x.step, file_id: x.file_id, title: x.file_title ?? null }));
  const rows = log.filter(x => x.type === 'save_rows' && x.table).map(x => ({ step: x.step, table: x.table, table_label: x.table_label ?? null, count: x.count ?? 0, record_ids: x.record_ids ?? [], held: !!x.held }));
  // A live dashboard the run made or kept (GET-1376).
  const dashboards = log.filter(x => x.type === 'save_dashboard' && (x.dashboard_id || x.dashboard_title)).map(x => ({ step: x.step, dashboard_id: x.dashboard_id ?? null, title: x.dashboard_title ?? null, held: !!x.held }));
  const summary = log.filter(x => x.detail && x.status !== 'skipped').map(x => `${x.step}. ${x.name ?? x.type}: ${x.detail}`).join(' · ').slice(0, 600) || null;
  return { summary, write_ups: writeUps, pages, rows, dashboards };
}

/** A run as the agent and the app read it. Pure. */
export function runView(r) {
  return {
    id: r.id, status: r.status, started_at: r.started_at ?? null, finished_at: r.finished_at ?? null, error: r.error ?? null,
    version: r.version ?? null, test: !!r.state?.test, output: runOutput(r),
  };
}

async function connectedSlugs(supabase, workspaceId) {
  const { data: conns } = await supabase.from('workflow_provider_connections').select('provider_id').eq('workspace_id', workspaceId);
  const ids = [...new Set((conns ?? []).map(c => c.provider_id).filter(Boolean))];
  if (!ids.length) return [];
  const { data: provs } = await supabase.from('workflow_providers').select('name').in('id', ids);
  return [...new Set((provs ?? []).map(p => String(p.name ?? '').toLowerCase().replace(/_oauth$/, '')))];
}


// The person, as /v2/rules asks for one.
const needPerson = (req, res) => {
  const user = req.workspaceId && !req.noContent ? req.memberUserId ?? null : null;
  if (!user) res.status(400).json({ error: 'member_required', message: 'A workflow runs as a person: use a member API key.' });
  return user;
};
const notFound = (res) => res.status(404).json({ error: 'rev_play_not_found' });
const wrap = (label, fn) => async (req, res) => {
  try { return await fn(req, res, getSupabaseClient()); }
  catch (err) {
    console.error(`[${label}]`, err);
    if (!res.headersSent) return res.status(500).json({ error: 'internal_error' });
  }
};

revPlaysV2Router.get('/templates', allowQueryParams([]), wrap('GET /v2/rev-plays/templates', async (req, res, supabase) => {
  const { plan } = await resolveTeamAndPlan(req);
  const apiTier = isApiTier(plan);
  // The ready-made Plays run for every workspace (GET-1477); a paused one comes back with POST / { template: <slug> }.
  const on = new Set(await enabledPlays(supabase, req.workspaceId).catch(() => PLAYS.map(p => p.slug)));
  return res.json({
    templates: listRevPlayTemplates().map(t => templateView(t, { apiTier })),
    ready_plays: PLAYS.map(p => ({ id: p.slug, name: p.name, does: p.summary, trigger: p.trigger, on: on.has(p.slug) })),
  });
}));

// How to build a Play (GET-1480): the rules and a recipe per Play, read before creating one.
revPlaysV2Router.get('/guide', allowQueryParams([]), wrap('GET /v2/rev-plays/guide', async (_req, res) => {
  return res.json({ text: playGuideText(), recipes: PLAY_RECIPES, not_plays: NOT_PLAYS });
}));

// The models this person's Plays can run on (GET-1517): who pays, what is connected, and the menu with
// what each model is for. The agent reads it before it gives an AI step a model.
revPlaysV2Router.get('/models', allowQueryParams([]), wrap('GET /v2/rev-plays/models', async (req, res, supabase) => {
  const user = needPerson(req, res); if (!user) return;
  return res.json(await playModelMenuFor(supabase, req.workspaceId, user));
}));

// The playbook library (GET-1376): what to set up for each gallery prompt, read before creating.
revPlaysV2Router.get('/playbooks', allowQueryParams([]), wrap('GET /v2/rev-plays/playbooks', async (_req, res) => {
  return res.json({ playbooks: loadPlaybooks().map(playbookCard) });
}));
// ?request= is the user's own words (GET-1379): the answer then names the ONE shape to set up for them.
revPlaysV2Router.get('/playbooks/:slug', allowQueryParams(['request']), wrap('GET /v2/rev-plays/playbooks/:slug', async (req, res) => {
  const p = playbookBySlug(req.params.slug);
  if (!p) return res.status(404).json({ error: 'playbook_not_found', playbooks: loadPlaybooks().map(x => x.slug) });
  const request = typeof req.query.request === 'string' ? req.query.request.slice(0, 2000) : null;
  const pick = request != null ? pickShape(p, request) : null;
  return res.json({ playbook: { ...playbookCard(p), spec: p.body, shapes: p.shapes }, ...(pick ? { pick: { name: pick.name, trigger: pick.trigger, steps: pick.steps } } : {}), text: playbookText(p, { request }) });
}));

/**
 * A custom flow against its playbook (GET-1376): a 422 body when it skips a step the playbook requires,
 * plus warnings for send steps the playbook doesn't have and the user didn't ask for. `asked`: the step types the
 * user asked for (an email, a Slack post): add-ons on the foundation, never warned about (GET-1379).
 * `follow_playbook: false` skips the check. Pure.
 */
export function playbookGate({ playbook = null, follow = true, name = '', when, steps, asked = [] }) {
  if (follow === false) return { refuse: null, warnings: [] };
  const check = checkAgainstPlaybook({ playbook, name, when, steps, asked: Array.isArray(asked) ? asked : [] });
  if (!check) return { refuse: null, warnings: [] };
  const warnings = check.extra_sends.map(t => `This adds a ${t} step the user didn't ask for. Remove it, or pass asked: ['${t}'] if they did.`);
  if (!check.missing.length) return { refuse: null, warnings };
  return { refuse: { error: 'playbook_steps_missing', playbook: check.playbook, shape: check.shape, missing: check.missing, extra_sends: check.extra_sends, message: playbookProblem(check) }, warnings };
}

// The team's CRM profile (GET-1381): how they use HubSpot, read on every sync and confirmed once by
// their agent (MCP workflows, action crm_profile). GET reads it (?refresh=1 reads HubSpot now); PUT
// confirms it, as is or with { profile: { pipelines?, properties? } }. Until confirmed the defaults apply.
revPlaysV2Router.get('/crm-profile', allowQueryParams(['refresh']), wrap('GET /v2/rev-plays/crm-profile', async (req, res, supabase) => {
  const user = needPerson(req, res); if (!user) return;
  let row = null;
  if (req.query.refresh === '1' || req.query.refresh === 'true') {
    const r = await refreshCrmProfile(supabase, req.workspaceId);
    if (r.error) return res.status(409).json({ error: 'crm_profile_unavailable', message: r.error });
    row = r.row;
  } else row = await getCrmProfile(supabase, req.workspaceId);
  return res.json({ crm_profile: row ?? null, confirmed: !!row?.confirmed_at, text: profileText(row) });
}));
revPlaysV2Router.put('/crm-profile', allowQueryParams([]), wrap('PUT /v2/rev-plays/crm-profile', async (req, res, supabase) => {
  const user = needPerson(req, res); if (!user) return;
  const edit = req.body?.profile && typeof req.body.profile === 'object' ? req.body.profile : null;
  const r = await confirmCrmProfile(supabase, req.workspaceId, { edit, userId: user });
  if (r.error) return res.status(400).json({ error: 'crm_profile_invalid', message: r.error });
  return res.json({ crm_profile: r.row, confirmed: true, text: profileText(r.row) });
}));

revPlaysV2Router.get('/', allowQueryParams([]), wrap('GET /v2/rev-plays', async (req, res, supabase) => {
  const user = needPerson(req, res); if (!user) return;
  const { plan } = await resolveTeamAndPlan(req);
  const viewer = viewerOf(req);
  const list = (narrow) => {
    let q = supabase.from('agent_routines').select('*').eq('workspace_id', req.workspaceId);
    if (narrow) q = onlyOrdinaryRoutines(q);
    q = q.or(`visibility.neq.personal,user_id.eq.${user}`);
    return q.order('created_at', { ascending: true }).order('id', { ascending: true });
  };
  let { data, error } = await list(true);
  if (error && ownerColumnMissing(error)) ({ data, error } = await list(false));
  if (error) throw error;
  return res.json({
    rev_plays: (data ?? []).map(r => ({ ...workflowSummary(r), ...visibilityFields(r, viewer) })),
    // A pool each: the person's own, and the team's shared ones.
    plan: planName(plan.id), limit: workspaceAutomationLimit(req.workspaceId, plan.id),
    used: await routinesInPool(supabase, req.workspaceId, { personalOf: user }),
    used_shared: await routinesInPool(supabase, req.workspaceId),
  });
}));

revPlaysV2Router.post('/', allowQueryParams([]), wrap('POST /v2/rev-plays', async (req, res, supabase) => {
  const user = needPerson(req, res); if (!user) return;
  const body = req.body || {};
  const extra = Object.keys(body).filter(k => !CREATE_FIELDS.includes(k));
  if (extra.length) return res.status(400).json({ error: 'unknown_field', detail: `unsupported field(s): ${extra.join(', ')}`, supported: CREATE_FIELDS });
  // A ready-made Play is turned on, not built (GET-1475).
  if (body.template != null && playOf(String(body.template))) {
    const slug = String(body.template);
    await setPlayEnabled(supabase, req.workspaceId, slug, true);
    const p = playOf(slug);
    return res.status(201).json({ rev_play: { id: slug, name: p.name, description: p.summary, enabled: true, ready: true, trigger: { type: 'clock', frequency: 'daily' }, steps_count: p.steps.length, href: `/plays/${slug}` }, warnings: [] });
  }
  if (body.template != null && (body.trigger != null || body.steps != null)) return res.status(400).json({ error: 'template_or_custom', message: 'Pass a template, or a trigger and steps, not both.' });
  if (body.enabled !== undefined && typeof body.enabled !== 'boolean') return res.status(400).json({ error: 'invalid_enabled', message: 'enabled must be true or false.' });
  if (body.name !== undefined && typeof body.name !== 'string') return res.status(400).json({ error: 'invalid_name', message: 'name must be a string.' });
  // A Play says what it does in one line (GET-1473): the Plays list shows it. Required for one an agent writes.
  const description = typeof body.description === 'string' ? body.description.trim().slice(0, 240) : '';

  const viewer = viewerOf(req);
  const placed = createVisibility(body.visibility, viewer);
  if (placed.fail) return res.status(placed.fail.status).json(placed.fail.body);
  if (placed.visibility !== SHARED && (body.steps ?? []).some(s => s?.type === 'document')) return res.status(400).json({ error: 'document_needs_shared', message: 'Only a workflow an admin shares with the team can update a document. Pass visibility: shared.' });

  const { plan } = await resolveTeamAndPlan(req);
  const apiTier = isApiTier(plan);
  let name = body.name, trig, steps;
  if (body.template != null) {
    const t = revPlayTemplateById(String(body.template));
    if (!t) return res.status(404).json({ error: 'template_not_found', message: 'List them with GET /v2/rev-plays/templates.' });
    const built = flowFromTemplate(t, { apiTier, to: body.to });
    if (built.fail) return res.status(built.fail.status).json(built.fail.body);
    trig = { when: built.flow.trigger.kind, trigger_config: built.flow.trigger.config };
    steps = built.flow.steps;
    name ??= t.name;
  } else {
    trig = triggerIn(body.trigger);
    if (!trig || !Array.isArray(body.steps)) return res.status(400).json({ error: 'template_or_custom', message: 'Pass a template, or a trigger { type, ... } and steps [{ type, ... }].' });
    steps = stepsIn(body.steps);
  }

  const connected = await connectedSlugs(supabase, req.workspaceId);
  let advice = [];
  if (body.template == null) {
    const refused = customRefusal({ when: trig.when, steps }, { slack: (!!plan.features?.slack && !isSelfHosted()) || connected.includes('slack') });
    if (refused) return res.status(refused.status).json(refused.body);
    // The playbook it should follow (GET-1376): a setup that skips its steps isn't saved.
    const gate = playbookGate({ playbook: body.playbook ?? null, follow: body.follow_playbook, asked: body.asked, name: name ?? '', when: trig.when, steps });
    if (gate.refuse) return res.status(422).json(gate.refuse);
    advice = gate.warnings;
  }
  // Every AI step's model is one that runs here (GET-1517); another source's model saves with a note.
  const setup = await playModelSetup(supabase, req.workspaceId, user);
  const modelCheck = stepModelsCheck(steps, setup.source, { require: body.template == null, menu: playModelMenu({ ...setup, writingModel: writingModel() }).text });
  if (modelCheck.fail) return res.status(400).json(modelCheck.fail);
  if (body.template == null && !description) return res.status(400).json({ error: 'description_required', message: 'Pass description: one short sentence on what this Play does and for whom. The Plays list shows it.' });
  const t = await withTriggerTools(supabase, req.workspaceId, trig);
  const cols = buildColumns(res, { when: t.when, trigger_config: t.trigger_config, steps, ...agentColumnsOf(steps) }, plan);
  if (!cols) return;

  // Counted over every workflow, on or off, as the app counts it: one created switched off still fills a slot.
  const personalOf = placed.visibility === PERSONAL ? user : null;
  const hit = await automationLimitHit(supabase, req.workspaceId, plan.id, { personalOf });
  if (hit !== null) return res.status(402).json(revPlayLimitBody(plan.id, hit, { personal: !!personalOf }));

  const { data, error } = await insertFlow(supabase, {
    // Created OFF unless the person asked for it on (GET-1530): it is tested and seen first, and a
    // scheduled Play never starts spending credits on its schedule before anyone has looked at a run.
    workspaceId: req.workspaceId, userId: user, name: name ?? 'Workflow', cols, enabled: body.enabled === true, visibility: placed.visibility,
  });
  if (error && isMissingFlowColumn(error)) return res.status(409).json(NEEDS_MIGRATION);
  if (error) throw error;
  const desc = description || (body.template != null ? revPlayTemplateById(String(body.template))?.description ?? null : null);
  if (desc) { await supabase.from('agent_routines').update({ description: desc }).eq('workspace_id', req.workspaceId).eq('id', data.id); data.description = desc; }
  // The most data credits one run can spend (GET-1480): the agent says it before the first run.
  const credits = dataCreditsMax(steps);
  return res.status(201).json({ rev_play: { ...workflowOut(data), ...visibilityFields(data, viewer), ...(credits ? { data_credits_max_per_run: credits } : {}) }, warnings: [...connectionWarnings({ when: t.when, steps }, connected), ...advice, ...modelCheck.warnings] });
}));

// One workflow whole (GET-1370): what it is, and its last runs with what each produced.
revPlaysV2Router.get('/:id', allowQueryParams([]), wrap('GET /v2/rev-plays/:id', async (req, res, supabase) => {
  const user = needPerson(req, res); if (!user) return;
  const row = await loadOwned(supabase, req);
  if (!row) return notFound(res);
  const { data: runs, error } = await supabase.from('agent_routine_runs')
    .select('id, status, started_at, finished_at, error, document_id, step_log, version, state')
    .eq('workspace_id', req.workspaceId).eq('routine_id', row.id).order('started_at', { ascending: false }).limit(5);
  if (error) throw error;
  // What one run costs before it goes live, and the cap on each run (GET-1446).
  const cost = await workflowCostOut(supabase, req.workspaceId, row).catch(() => null);
  return res.json({ rev_play: { ...workflowOut(row), ...visibilityFields(row, viewerOf(req)), cost }, recent_runs: (runs ?? []).map(runView) });
}));

const UPDATE_FIELDS = ['name', 'description', 'trigger', 'steps', 'enabled', 'visibility', 'playbook', 'follow_playbook', 'asked', 'run_cap_usd'];

/** What is wrong with an update's body, before anything is read: a 400 body or null. Pure. */
export function updateProblem(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return { error: 'nothing_to_change', supported: UPDATE_FIELDS };
  const extra = Object.keys(body).filter(k => !UPDATE_FIELDS.includes(k));
  if (extra.length) return { error: 'unknown_field', detail: `unsupported field(s): ${extra.join(', ')}`, supported: UPDATE_FIELDS };
  if (!Object.keys(body).length) return { error: 'nothing_to_change', supported: UPDATE_FIELDS };
  if (body.enabled !== undefined && typeof body.enabled !== 'boolean') return { error: 'invalid_enabled', message: 'enabled must be true or false.' };
  if (body.name !== undefined && (typeof body.name !== 'string' || !body.name.trim())) return { error: 'invalid_name', message: 'name must be a non-empty string.' };
  if (body.trigger !== undefined && !triggerIn(body.trigger)) return { error: 'trigger_required', message: 'trigger must be an object with a type, e.g. { type: "clock", frequency: "daily", at: "08:00" }.' };
  if (body.steps !== undefined && !Array.isArray(body.steps)) return { error: 'invalid_steps', message: 'steps must be a list: [{ type, ...settings }].' };
  if (body.run_cap_usd !== undefined && parseRunCap(body.run_cap_usd) === undefined) return { error: 'invalid_run_cap', message: 'run_cap_usd is dollars per run, above 0 and at most 1000, or null for the default.' };
  return null;
}

// Change a workflow (GET-1370). A new trigger or new steps are checked as a create is (live triggers
// only, something that delivers, Slack where Slack exists, the plan's artifacts), and the flow is
// rebuilt whole from what changed plus what the row already says. Any content change is a new
// version: the database numbers it and keeps a snapshot (2026_10_01_automation_versions.sql).
revPlaysV2Router.patch('/:id', allowQueryParams([]), wrap('PATCH /v2/rev-plays/:id', async (req, res, supabase) => {
  const user = needPerson(req, res); if (!user) return;
  const body = req.body ?? {};
  const problem = updateProblem(body);
  if (problem) return res.status(400).json(problem);
  const row = await loadEditable(supabase, req, res, notFound);
  if (!row) return;
  const { visibility } = body;
  if (visibility !== undefined) {
    const refused = visibilityChange(row, visibility, viewerOf(req));
    if (refused) return res.status(refused.status).json(refused.body);
  }

  const patch = {};
  let warnings = [];
  const { plan } = await resolveTeamAndPlan(req);
  if (body.trigger !== undefined || body.steps !== undefined) {
    const trig = body.trigger !== undefined ? triggerIn(body.trigger) : triggerIn(triggerOut(row));
    const steps = body.steps !== undefined ? stepsIn(body.steps) : storedSteps(row);
    if ((visibility ?? row.visibility ?? SHARED) !== SHARED && steps.some(s => s?.type === 'document')) {
      return res.status(400).json({ error: 'document_needs_shared', message: 'Only a workflow an admin shares with the team can update a document. Pass visibility: shared.' });
    }
    const connected = await connectedSlugs(supabase, req.workspaceId);
    const refused = customRefusal({ when: trig.when, steps }, { slack: (!!plan.features?.slack && !isSelfHosted()) || connected.includes('slack') });
    if (refused) return res.status(refused.status).json(refused.body);
    const gate = playbookGate({ playbook: body.playbook ?? null, follow: body.follow_playbook, asked: body.asked, name: body.name ?? row.name ?? '', when: trig.when, steps });
    if (gate.refuse) return res.status(422).json(gate.refuse);
    // The owner's runner runs it, so their setup decides what a model name means (GET-1517).
    const setup = await playModelSetup(supabase, req.workspaceId, row.user_id ?? user);
    // Steps sent now each name a model; a trigger-only change leaves the stored steps as they are.
    const modelCheck = stepModelsCheck(steps, setup.source, { stored: storedModels(storedSteps(row)), require: body.steps !== undefined,
      menu: playModelMenu({ ...setup, writingModel: writingModel() }).text });
    if (modelCheck.fail) return res.status(400).json(modelCheck.fail);
    const t = await withTriggerTools(supabase, req.workspaceId, trig);
    const agent = body.steps !== undefined ? agentColumnsOf(steps) : { artifact: row.artifact ?? null, prompt: row.prompt ?? null };
    const cols = buildColumns(res, { when: t.when, trigger_config: t.trigger_config, steps, ...agent }, plan);
    if (!cols) return;
    Object.assign(patch, cols);
    warnings = [...connectionWarnings({ when: t.when, steps }, connected), ...gate.warnings, ...modelCheck.warnings];
  }
  if (typeof body.name === 'string') patch.name = body.name.trim().slice(0, 120);
  if (typeof body.description === 'string' && body.description.trim()) patch.description = body.description.trim().slice(0, 240);
  const content = Object.keys(patch).length > 0;
  if (body.run_cap_usd !== undefined) patch.run_cap_usd = parseRunCap(body.run_cap_usd);
  if (typeof body.enabled === 'boolean') patch.enabled = body.enabled;
  if (visibility !== undefined) patch.visibility = visibility;

  if (body.enabled === true || visibility === SHARED) {
    const personal = (visibility ?? row.visibility) === PERSONAL;
    const hit = await automationLimitHit(supabase, req.workspaceId, plan.id, { excludeId: row.id, personalOf: personal ? row.user_id : null });
    if (hit !== null) return res.status(402).json(revPlayLimitBody(plan.id, hit, { personal }));
  }
  // Who changed it, on that version's snapshot.
  if (content) patch.edited_by = user;
  const { data, error } = await supabase.from('agent_routines')
    .update({ ...patch, updated_at: new Date().toISOString() })
    .eq('id', row.id).eq('workspace_id', req.workspaceId).select('*').single();
  if (error && isMissingFlowColumn(error)) return res.status(409).json(NEEDS_MIGRATION);
  if (error) throw error;
  // Going live shows what each run is estimated to cost, and its cap (GET-1446).
  const cost = await workflowCostOut(supabase, req.workspaceId, data).catch(() => null);
  return res.json({ rev_play: { ...workflowOut(data), ...visibilityFields(data, viewerOf(req)), cost }, ...(warnings.length ? { warnings } : {}) });
}));

// A disabled workflow still fills a slot, as the app counts it, so this is how one is freed. Its run
// history goes with it, as it does from the app's own delete (agent_routine_runs cascades).
revPlaysV2Router.delete('/:id', allowQueryParams([]), wrap('DELETE /v2/rev-plays/:id', async (req, res, supabase) => {
  const user = needPerson(req, res); if (!user) return;
  const row = await loadEditable(supabase, req, res, notFound);
  if (!row) return;
  const { error } = await supabase.from('agent_routines').delete().eq('id', row.id).eq('workspace_id', req.workspaceId);
  if (error) throw error;
  return res.json({ deleted: true, id: row.id });
}));

// One run on the latest real trigger, with every send held: it writes, and shows what it would send.
revPlaysV2Router.post('/:id/test', allowQueryParams([]), wrap('POST /v2/rev-plays/:id/test', async (req, res, supabase) => {
  const user = needPerson(req, res); if (!user) return;
  const row = await loadEditable(supabase, req, res, notFound);
  if (!row) return;
  const gate = await requireUsage(supabase, req.workspaceId);
  if (!gate.ok) return res.status(gate.status).json(gate.body);
  const out = await startTestRun(supabase, req.workspaceId, row.id, { holdSends: true, startedByKey: req.apiKeyId ?? null });
  if (!out.ok) return res.status(409).json(out);
  return res.status(202).json({ run_id: out.run_id, trigger: out.trigger, sends_held: true });
}));

// A real run of a run-once Play (GET-1530): what Run now on its page does. Full size, rows saved,
// credits charged, sends through their normal approval. Only for a manual Play, because every other
// trigger runs on its own trigger, and its Run now is a test. The agent uses it only when the person
// asks ("do more", "run it for real"), after telling them the most it can cost.
revPlaysV2Router.post('/:id/start', allowQueryParams([]), wrap('POST /v2/rev-plays/:id/start', async (req, res, supabase) => {
  const user = needPerson(req, res); if (!user) return;
  const row = await loadEditable(supabase, req, res, notFound);
  if (!row) return;
  if (row.trigger_kind !== 'manual') {
    return res.status(409).json({ error: 'not_run_once', message: 'Only a Play that runs when you run it can be started now. This one runs on its trigger; use test to try it.' });
  }
  const gate = await requireUsage(supabase, req.workspaceId);
  if (!gate.ok) return res.status(gate.status).json(gate.body);
  const out = await startTestRun(supabase, req.workspaceId, row.id, { holdSends: false, startedByKey: req.apiKeyId ?? null });
  if (!out.ok) return res.status(409).json(out);
  return res.status(202).json({ run_id: out.run_id, trigger: out.trigger, real: true });
}));

revPlaysV2Router.get('/:id/runs/:runId', allowQueryParams([]), wrap('GET /v2/rev-plays/:id/runs/:runId', async (req, res, supabase) => {
  const user = needPerson(req, res); if (!user) return;
  const row = await loadOwned(supabase, req);
  if (!row) return notFound(res);
  const run = await getAutomationRun(supabase, req.workspaceId, req.params.runId);
  if (!run || run.automation?.id !== row.id) return res.status(404).json({ error: 'run_not_found' });
  return res.json({ run });
}));
