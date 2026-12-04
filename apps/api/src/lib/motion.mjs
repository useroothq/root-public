// The revenue-motion engine — durable, multi-step plays that run ON the context graph.
//
// Durability lives in Postgres (workflow_runs + workflow_node_runs), not a separate
// engine. A play is a small DAG defined in CODE here (the thin, replaceable driver); the
// lasting primitive is the durable journal + the closed loop. Node handlers are
// engine-agnostic — `async (ctx) => { status, output, journal }` — so the conductor can
// later be swapped for a Postgres-native durable-execution library (DBOS/Restate) without
// touching the nodes or the data model.
//
// Statuses: a node is 'pending' → 'running' → terminal ('succeeded'/'failed'/'skipped'/
// 'cached'), OR 'waiting' — the durable pause that keeps a run alive across days (e.g.
// wait-for-reply) and is re-checked every tick until it resolves.

import { createHash } from 'node:crypto';
import { getSupabaseClient, recordObservation } from '@useroothq/core';
import { streamAgentTurn } from './playgroundAgent.mjs';
import { requireUsage } from './meters.mjs';
import { notifyActionToSlack } from './slack.mjs';

const DAY = 86_400_000;
const TERMINAL_OK = new Set(['succeeded', 'cached', 'skipped']);

// The closed loop: write what the play DECIDED and DID, and later what HAPPENED, onto the
// account's graph timeline as observations. Source 'motion' so the reply detector can tell
// our own footprint apart from a real interaction, and so the claim engine + RI can learn
// from what our autonomous plays did and whether it worked. externalId keeps re-runs from
// duplicating the same step.
async function recordMotionEvent(ctx, property, value) {
  if (!ctx.entityId) return;
  try {
    await recordObservation(ctx.supabase, {
      workspaceId: ctx.workspaceId,
      entityId:    ctx.entityId,
      kind:        'event',
      property,
      value:       { ...value, run_id: ctx.runId, play: ctx.run.play_key },
      source:      'motion',
      method:      'inference',
      externalId:  `motion:${ctx.runId}:${ctx.node.key}:${property}`,
    });
  } catch { /* the loop is best-effort; never fail a play over its own telemetry */ }
}

// ── Plays: the code-defined drivers (deliberately thin) ─────────────────────
// Every play shares the same durable shape — draft → wait for a reply → resolve — and
// differs only in the draft's ANGLE and the wait PACE. New motions are a few lines here.
const PLAYS = {
  // General re-engage: draft the next move, wait for a reply, escalate on silence.
  nurture: {
    key: 'nurture', label: 'Nurture',
    nodes: [
      { key: 'draft',      type: 'agent_draft',    deps: [],            config: { instruction: 'Draft the single best next outreach for this account to move it forward.', tier: 'reason' } },
      { key: 'wait_reply', type: 'wait_for_reply', deps: ['draft'],     config: { days: 5 } },
      { key: 'resolve',    type: 'resolve_reply',  deps: ['wait_reply'], config: {} },
    ],
  },
  // Unstick a stalling / cooling deal — name the blocker, offer one concrete next step. Deals
  // move faster than a cold nurture, so the reply window is tighter.
  'deal-rescue': {
    key: 'deal-rescue', label: 'Deal rescue',
    nodes: [
      { key: 'draft',      type: 'agent_draft',    deps: [],            config: { tier: 'reason', instruction: 'This deal is stalling or cooling. From the record, name the LIKELY BLOCKER (an open objection, a lapsed commitment, the thing that went quiet), offer ONE concrete next step to unstick it, and give a real reason to respond now — direct and useful, never pushy.' } },
      { key: 'wait_reply', type: 'wait_for_reply', deps: ['draft'],     config: { days: 3 } },
      { key: 'resolve',    type: 'resolve_reply',  deps: ['wait_reply'], config: {} },
    ],
  },
  // Widen the account beyond the single person we already talk to — reach a SECOND stakeholder.
  'multi-thread': {
    key: 'multi-thread', label: 'Multi-thread',
    nodes: [
      { key: 'draft',      type: 'agent_draft',    deps: [],            config: { tier: 'reason', instruction: 'Widen this account beyond the one person we already talk to. Find a SECOND stakeholder at the company — a different decision-maker or influencer we have NOT engaged — and draft a first outreach to THAT person (not the primary contact), grounded in what the account cares about. If there is no distinct second stakeholder on record, say so plainly instead of drafting.' } },
      { key: 'wait_reply', type: 'wait_for_reply', deps: ['draft'],     config: { days: 5 } },
      { key: 'resolve',    type: 'resolve_reply',  deps: ['wait_reply'], config: {} },
    ],
  },
};

const PLAY_LABEL = Object.fromEntries(Object.values(PLAYS).map(p => [p.key, p.label]));

export function getPlay(key) { return PLAYS[key] ?? null; }

/** Runs on one account (for the account view / Studio row). Newest first. */
export async function listAccountRuns(supabase, workspaceId, entityId, limit = 10) {
  const { data } = await supabase.from('workflow_runs')
    .select('id, play_key, status, trigger, started_at, finished_at')
    .eq('workspace_id', workspaceId).eq('entity_id', entityId)
    .order('started_at', { ascending: false }).limit(limit);
  return data ?? [];
}

// Friendly labels for the node the run is parked on — what Studio shows as its step.
const STEP_LABEL = { draft: 'Drafting outreach', wait_reply: 'Waiting for a reply', resolve: 'Following up' };

// A node → one line in the account's autopilot timeline. `state` is normalized for the UI
// (done / active / failed / pending); `label` reads like what the engine actually did.
function timelineEntry(nodeKey, nodeStatus, output) {
  const state = ['succeeded', 'cached', 'skipped'].includes(nodeStatus) ? 'done'
    : nodeStatus === 'failed' ? 'failed'
    : ['running', 'waiting'].includes(nodeStatus) ? 'active' : 'pending';
  let label = nodeKey;
  if (nodeKey === 'draft') {
    label = state === 'done' ? 'Drafted the outreach'
      : state === 'failed' ? 'Couldn’t draft — no reachable contact'
      : state === 'active' ? 'Drafting the outreach' : 'Draft the outreach';
  } else if (nodeKey === 'wait_reply') {
    label = state === 'active' ? 'Waiting for a reply'
      : state === 'done' ? (output?.replied ? 'They replied' : 'No reply in the window')
      : 'Wait for a reply';
  } else if (nodeKey === 'resolve') {
    label = state === 'done' ? (output?.outcome === 'replied' ? 'Advanced after their reply' : 'Drafted a re-engage on silence')
      : state === 'active' ? 'Following up' : 'Follow up on the result';
  }
  return { key: nodeKey, label, state };
}

/** For Studio's "On autopilot" board: every live run + any that failed in the last day,
 *  enriched with the account name, the current step (or the fail reason), and the pending
 *  draft to approve if the play produced one. */
export async function listActiveRuns(supabase, workspaceId, limit = 200) {
  const since = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
  const [{ data: running }, { data: failed }] = await Promise.all([
    supabase.from('workflow_runs').select('id, play_key, entity_id, status, started_at')
      .eq('workspace_id', workspaceId).eq('status', 'running')
      .order('started_at', { ascending: false }).limit(limit),
    supabase.from('workflow_runs').select('id, play_key, entity_id, status, started_at')
      .eq('workspace_id', workspaceId).eq('status', 'failed').gte('finished_at', since)
      .order('finished_at', { ascending: false }).limit(50),
  ]);
  const runs = [...(running ?? []), ...(failed ?? [])];
  if (!runs.length) return [];
  const ids = [...new Set(runs.map(r => r.entity_id).filter(Boolean))];
  // A run's entity can be a COMPANY or a PERSON (a contact). Resolve each to its ACCOUNT (the
  // company) for the row label, and match drafts on the account OR any of its contacts.
  const [{ data: coRows }, { data: ctById }, { data: ctByCompany }] = await Promise.all([
    ids.length ? supabase.from('companies').select('id, name, domain').in('id', ids) : Promise.resolve({ data: [] }),
    ids.length ? supabase.from('contacts').select('id, first_name, last_name, company_id, domain').in('id', ids) : Promise.resolve({ data: [] }),
    ids.length ? supabase.from('contacts').select('id, company_id').eq('workspace_id', workspaceId).in('company_id', ids) : Promise.resolve({ data: [] }),
  ]);
  const ctCompanyIds = [...new Set((ctById ?? []).map(c => c.company_id).filter(Boolean))];
  const { data: ctCompanies } = ctCompanyIds.length
    ? await supabase.from('companies').select('id, name, domain').in('id', ctCompanyIds)
    : { data: [] };
  const companyById = new Map([...(coRows ?? []), ...(ctCompanies ?? [])].map(c => [c.id, c]));
  const contactById = new Map((ctById ?? []).map(c => [c.id, c]));
  const contactToAccount = new Map((ctByCompany ?? []).map(c => [c.id, c.company_id]));
  const accountFor = (entityId) => {
    const co = companyById.get(entityId);
    if (co) return { name: co.name ?? 'Account', domain: co.domain ?? null };
    const ct = contactById.get(entityId);
    if (ct) {
      const co2 = companyById.get(ct.company_id);
      if (co2?.name) return { name: co2.name, domain: co2.domain ?? null };
      return { name: [ct.first_name, ct.last_name].filter(Boolean).join(' ') || 'Account', domain: ct.domain ?? null };
    }
    return { name: 'Account', domain: null };
  };
  const draftTargets = [...ids, ...(ctByCompany ?? []).map(c => c.id)];
  const [{ data: nodes }, { data: pending }] = await Promise.all([
    supabase.from('workflow_node_runs').select('run_id, node_key, status, error, output, started_at, finished_at').in('run_id', runs.map(r => r.id)),
    draftTargets.length ? supabase.from('pending_actions').select('id, entity_id, kind, recipient, recipient_email, linkedin_url, subject, body, rationale, created_at')
      .eq('workspace_id', workspaceId).eq('status', 'pending').in('entity_id', draftTargets)
      .order('created_at', { ascending: false }) : Promise.resolve({ data: [] }),
  ]);
  const stepByRun = new Map(), failByRun = new Map(), nodesByRun = new Map();
  for (const n of nodes ?? []) {
    if (n.status === 'running' || n.status === 'waiting') stepByRun.set(n.run_id, STEP_LABEL[n.node_key] ?? n.node_key);
    if (n.status === 'failed' && n.error) failByRun.set(n.run_id, n.error);
    (nodesByRun.get(n.run_id) ?? nodesByRun.set(n.run_id, []).get(n.run_id)).push(n);
  }
  const draftByEntity = new Map();
  for (const d of pending ?? []) {
    const account = ids.includes(d.entity_id) ? d.entity_id : contactToAccount.get(d.entity_id);
    if (account && !draftByEntity.has(account)) draftByEntity.set(account, d);
  }
  // Play node order = the account's autopilot timeline, oldest first.
  const ORDER = { draft: 0, wait_reply: 1, resolve: 2 };
  return runs.map(r => {
    const rn = (nodesByRun.get(r.id) ?? []).slice().sort((a, b) => (ORDER[a.node_key] ?? 9) - (ORDER[b.node_key] ?? 9));
    const timeline = rn.map(n => ({ ...timelineEntry(n.node_key, n.status, n.output), at: n.finished_at ?? n.started_at ?? null }));
    const acct = accountFor(r.entity_id);
    return {
      id: r.id, play_key: r.play_key, play_label: PLAY_LABEL[r.play_key] ?? r.play_key, entity_id: r.entity_id, status: r.status, started_at: r.started_at,
      name: acct.name,
      domain: acct.domain,
      step: r.status === 'failed' ? null : (stepByRun.get(r.id) ?? 'Working'),
      fail_reason: r.status === 'failed' ? (failByRun.get(r.id) ?? 'stopped') : null,
      draft: draftByEntity.get(r.entity_id) ?? null,
      timeline,
    };
  });
}

// ── Node handlers (graph-native, engine-agnostic) ───────────────────────────
// Motion is the high-volume path, so its agent nodes run a cheaper TIER by default (Haiku,
// or an open/local model via ROOT_MODEL_DRAFT) — the drafts are reviewed before they send,
// and the hard reasoning that needs Claude stays in the interactive chat. A node can override
// with config.tier ('reason' for a step that genuinely needs it).
async function runAgent(ctx, question, tier = 'draft') {
  // Credit gate — autopilot is a full agent entry point and every motion model call
  // funnels through here. Out of credits ⇒ throw so the node executor marks the run
  // failed with reason 'out_of_credits' rather than silently running unbilled work.
  // Unlimited plans always pass.
  const gate = await requireUsage(ctx.supabase, ctx.workspaceId);
  if (!gate.ok) throw new Error('out_of_credits');
  let content = '';
  for await (const ev of streamAgentTurn({
    supabase: ctx.supabase, workspaceId: ctx.workspaceId, history: [], userMessage: question, userId: ctx.userId ?? null,
    // The person who started the run, so its tools hold to their seat. A run nobody started is the
    // workspace's own.
    ownerUserId: ctx.userId ?? null, systemTurn: !ctx.userId, tier,
  })) {
    if (ev.type === 'done') content = ev.content ?? '';
  }
  return content;
}

const NODES = {
  // Let the same agent draft the next move; its propose_email / propose_linkedin_message
  // tools land a draft in the operator's approval inbox (pending_actions).
  async agent_draft(ctx) {
    const startedAt = new Date().toISOString();
    await runAgent(ctx,
      `${ctx.node.config.instruction}\n\n(Account entity id: ${ctx.entityId}. Start with get_account to read the account AND its people. Then draft the next move for the operator to approve: if this account is a COMPANY, draft to its primary CONTACT — a person on the account who has an email or a LinkedIn URL — using propose_email with THAT PERSON as the focus (their email), or propose_linkedin_message (their LinkedIn). Then remember_account what you drafted. Only say there is no reachable contact if NO person on the account has an email or a LinkedIn — never bail just because the company itself has no direct email.)`,
      ctx.node.config.tier);
    // Verify a real draft actually landed. A draft on a COMPANY lands on one of its CONTACTS
    // (a different entity), so check the account AND its contacts — not just the company.
    const { data: contactRows } = await ctx.supabase.from('contacts')
      .select('id').eq('workspace_id', ctx.workspaceId).eq('company_id', ctx.entityId);
    const targetIds = [ctx.entityId, ...(contactRows ?? []).map(c => c.id)];
    const { data: drafts } = await ctx.supabase.from('pending_actions')
      .select('id').eq('workspace_id', ctx.workspaceId).in('entity_id', targetIds)
      .gte('created_at', startedAt).order('created_at', { ascending: false }).limit(1);
    if (!drafts?.length) {
      await ctx.supabase.from('account_memory').insert({
        workspace_id: ctx.workspaceId, entity_id: ctx.entityId, source: 'agent', created_by: ctx.userId ?? null,
        text: 'Autopilot could not draft: no reachable contact (email or LinkedIn) on record — add a contact to run outreach.',
      }).then(() => {}, () => {});
      await recordMotionEvent(ctx, 'motion.blocked', { reason: 'no_contact' });
      throw new Error('no reachable contact to draft to — add a contact, then retry');
    }
    await recordMotionEvent(ctx, 'motion.action', { action: 'draft', action_id: drafts[0].id });
    // Autopilot drafted this on its own — if the account has a linked Slack channel,
    // post it there with Send / Discard so the team can approve where they work.
    // Best-effort: no channel, no Slack → the draft still waits in the app's approvals.
    notifyActionToSlack(ctx.supabase, ctx.workspaceId, drafts[0].id).catch(() => {});
    return { status: 'succeeded', output: { drafted: true, action_id: drafts[0].id }, journal: 'draft ready' };
  },

  // The durable pause. Did the account engage since we drafted? If yes → succeed and carry
  // it; if the window elapsed → succeed as a timeout; else → stay 'waiting' (the run parks
  // in Postgres and this is re-checked next tick).
  async wait_for_reply(ctx) {
    const days = Number(ctx.node.config.days) > 0 ? Number(ctx.node.config.days) : 5;
    const { data: dep } = await ctx.supabase.from('workflow_node_runs')
      .select('finished_at').eq('run_id', ctx.runId).eq('node_key', ctx.node.deps[0]).maybeSingle();
    const since = dep?.finished_at ?? ctx.run.started_at;
    const { data: ev } = await ctx.supabase.from('observations')
      .select('observed_at').eq('workspace_id', ctx.workspaceId).eq('entity_id', ctx.entityId)
      .eq('kind', 'event').neq('source', 'motion')   // ignore our own play footprint
      .gt('observed_at', since).order('observed_at', { ascending: false }).limit(1);
    if (ev?.[0]) return { status: 'succeeded', output: { replied: true, at: ev[0].observed_at } };
    if (Date.now() - new Date(since).getTime() >= days * DAY) {
      return { status: 'succeeded', output: { replied: false, timedout: true } };
    }
    return { status: 'waiting', output: { waiting_since: since } };
  },

  // Branch inside the node: they engaged → remember and advance; silence → draft a re-engage.
  async resolve_reply(ctx) {
    const { data: wait } = await ctx.supabase.from('workflow_node_runs')
      .select('output').eq('run_id', ctx.runId).eq('node_key', ctx.node.deps[0]).maybeSingle();
    if (wait?.output?.replied) {
      await ctx.supabase.from('account_memory').insert({
        workspace_id: ctx.workspaceId, entity_id: ctx.entityId, source: 'agent', created_by: ctx.userId ?? null,
        text: 'Nurture play: the account re-engaged after our outreach — advance the conversation.',
      });
      // Outcome: the outreach worked. Recorded on the graph and tied to the action by run_id,
      // so the closed loop knows this decision → action → reply.
      await recordMotionEvent(ctx, 'motion.outcome', { outcome: 'replied', worked: true });
      return { status: 'succeeded', output: { outcome: 'replied' }, journal: 'resolved: replied → advance' };
    }
    const content = await runAgent(ctx,
      `The nurture outreach on this account got no reply in the window. Draft a re-engage on a fresh angle for the operator to approve. (Account entity id: ${ctx.entityId}. Read get_account and its memory first, and remember_account the angle so we don't repeat it.)`,
      ctx.node.config.tier);
    await recordMotionEvent(ctx, 'motion.outcome', { outcome: 'no_reply', worked: false, action: 'reengage' });
    return { status: 'succeeded', output: { outcome: 'reengaged' }, journal: `resolved: silence → re-engage: ${content.slice(0, 120)}` };
  },
};

// ── Conductor ───────────────────────────────────────────────────────────────
function hashInput(nodeKey, input) {
  return createHash('sha256').update(`${nodeKey}:${JSON.stringify(input ?? {})}`).digest('hex').slice(0, 32);
}

/** Start a play on an account. Creates the run + its node journal, then advances once. */
export async function startPlay(supabase, { workspaceId, playKey, entityId, userId = null, trigger = {} }) {
  const play = getPlay(playKey);
  if (!play) return { error: 'unknown_play' };
  const { data: run, error } = await supabase.from('workflow_runs')
    .insert({ workspace_id: workspaceId, play_key: playKey, entity_id: entityId, created_by: userId, trigger })
    .select('*').single();
  if (error) return { error: 'start_failed', detail: error.message };
  const rows = play.nodes.map(n => ({ run_id: run.id, workspace_id: workspaceId, node_key: n.key, status: 'pending' }));
  await supabase.from('workflow_node_runs').insert(rows);
  await advanceRun(supabase, run.id).catch(() => {});
  return { run_id: run.id, play: playKey };
}

/**
 * Advance one run: drain every ready node (deps satisfied), park on 'waiting', finish when
 * all nodes are terminal. Called immediately on start and again every tick — so a run
 * resumes from wherever the journal left it, which is the whole point of durability.
 */
export async function advanceRun(supabase, runId) {
  const { data: run } = await supabase.from('workflow_runs').select('*').eq('id', runId).maybeSingle();
  if (!run || run.status !== 'running') return { status: run?.status ?? 'gone' };
  const play = getPlay(run.play_key);
  if (!play) return { status: 'unknown_play' };

  const ctxBase = { supabase, workspaceId: run.workspace_id, runId: run.id, entityId: run.entity_id, userId: run.created_by, run };

  // Drain ready non-waiting nodes; bounded so a bug can never spin.
  for (let i = 0; i < play.nodes.length + 2; i++) {
    const { data: nrs } = await supabase.from('workflow_node_runs').select('*').eq('run_id', runId);
    const byKey = new Map((nrs ?? []).map(r => [r.node_key, r]));

    if ((nrs ?? []).some(r => r.status === 'failed')) {
      await finishRun(supabase, runId, 'failed');
      return { status: 'failed' };
    }
    if (play.nodes.every(n => TERMINAL_OK.has(byKey.get(n.key)?.status))) {
      await finishRun(supabase, runId, 'succeeded');
      return { status: 'succeeded' };
    }

    // A node is runnable when its deps all succeeded and it is pending or waiting.
    const node = play.nodes.find(n => {
      const nr = byKey.get(n.key);
      if (!nr || !['pending', 'waiting'].includes(nr.status)) return false;
      return n.deps.every(d => TERMINAL_OK.has(byKey.get(d)?.status));
    });
    if (!node) break;   // only waiting/blocked nodes remain — park until next tick

    const nr = byKey.get(node.key);
    const now = new Date().toISOString();
    // Claim it (concurrency guard): only one advance can move it out of its current state.
    const { data: claimed } = await supabase.from('workflow_node_runs')
      .update({ status: 'running', started_at: nr.started_at ?? now, attempts: (nr.attempts ?? 0) + 1, updated_at: now })
      .eq('id', nr.id).eq('status', nr.status).select('id');
    if (!claimed?.length) break;   // another tick took it

    try {
      const input = node.config ?? {};
      const res = await NODES[node.type]({ ...ctxBase, node, nodeRun: nr, input });
      const terminal = res.status !== 'waiting';
      await supabase.from('workflow_node_runs').update({
        status: res.status, output: res.output ?? null, input_hash: hashInput(node.key, input),
        finished_at: terminal ? new Date().toISOString() : null, updated_at: new Date().toISOString(),
      }).eq('id', nr.id);
      if (res.journal) await appendJournal(supabase, run, `${node.key}: ${res.journal}`);
      if (res.status === 'waiting') break;   // parked — stop this pass
    } catch (err) {
      await supabase.from('workflow_node_runs').update({
        status: 'failed', error: String(err?.message ?? err).slice(0, 500), finished_at: new Date().toISOString(), updated_at: new Date().toISOString(),
      }).eq('id', nr.id);
      await finishRun(supabase, runId, 'failed');
      return { status: 'failed' };
    }
  }
  return { status: 'running' };
}

async function finishRun(supabase, runId, status) {
  await supabase.from('workflow_runs')
    .update({ status, finished_at: new Date().toISOString(), updated_at: new Date().toISOString() })
    .eq('id', runId).eq('status', 'running');
}

// The closed loop, lightweight: append each committed step to the run's trajectory so the
// whole play reads back as a legible decision → action journal.
async function appendJournal(supabase, run, line) {
  const journal = Array.isArray(run.context?.journal) ? run.context.journal : [];
  journal.push({ at: new Date().toISOString(), line });
  run.context = { ...(run.context ?? {}), journal };
  await supabase.from('workflow_runs').update({ context: run.context, updated_at: new Date().toISOString() }).eq('id', run.id);
}

/** The tick: advance every live run. Called from the worker on a cron, like routines. */
export async function tickMotion() {
  const supabase = getSupabaseClient();
  const { data: runs } = await supabase.from('workflow_runs').select('id').eq('status', 'running').limit(500);
  let advanced = 0, done = 0, failed = 0;
  for (const r of runs ?? []) {
    try {
      const out = await advanceRun(supabase, r.id);
      if (out.status === 'succeeded') done++;
      else if (out.status === 'failed') failed++;
      else advanced++;
    } catch (err) {
      console.error('[MOTION]', r.id, err.message);
    }
  }
  return { live: (runs ?? []).length, done, failed, advanced };
}
