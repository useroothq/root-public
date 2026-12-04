// Approve / Deny on a job's approval layout in Slack (GET-858). The buttons slackBlocks.mjs puts on
// an `approval` message carry `revbox_approve:<runId>:<stepId>:<index>.<nonce>` / `revbox_deny:…`;
// the last part is the pause token (pre-ship finding 3): the card is posted when the run pauses, and
// the run keeps that token as state.slack_card. A click whose token is not the run's current pause (a
// card from an earlier pause, or one decided since in Root) decides nothing. A click lands on
// POST /slack/interactions, which hands it here. Approving continues the run exactly as the in-app
// Approve does (core decideAutomationRun: claimed atomically, so a double click or a click racing
// the app decides once); denying ends it as rejected.
//
// Who may: the Slack user, matched to a Root member by email (resolveAsker), who is a member
// of the workspace, on a run that is not a retired RevBox job's (boxJobRefusal, the same rule as
// /api/automations/approvals). Anyone else, an unknown Slack user included, gets an
// ephemeral "You can't approve this here" and nothing changes.
//
// Every dependency is injected so the path is tested without Slack or a database.
import { parseApprovalActionId } from './slackBlocks.mjs';

export const CANNOT_APPROVE = "You can't approve this here.";
export const STALE_CARD = 'This approval card is out of date: the run has moved on since it was posted. Check the run in Root, under Approvals.';

const STATUS_WORDS = { running: 'approved and running', done: 'approved', ok: 'approved', rejected: 'denied', error: 'stopped with an error', awaiting_approval: 'waiting for approval' };

/** The original blocks with the buttons gone and who decided in their place. Pure. */
export function decidedBlocks(blocks, line) {
  const kept = (Array.isArray(blocks) ? blocks : []).filter(b => b?.type !== 'actions');
  const note = { type: 'context', elements: [{ type: 'mrkdwn', text: line }] };
  return kept.length ? [...kept.slice(0, 49), note] : [{ type: 'section', text: { type: 'mrkdwn', text: line } }];
}

/**
 * One click. -> { handled: false } when it is not an approval-layout button; else
 * { handled: true, outcome: 'approved'|'denied'|'refused'|'stale'|'already'|'missing'|'failed' }.
 * deps: { supabase, findWorkspaceByTeam, resolveAsker, isWorkspaceMember, boxJobRefusal,
 *         decideAutomationRun, respond(responseUrl, body) }
 */
export async function handleRunApprovalClick(payload, deps) {
  const btn = payload?.actions?.[0];
  const parsed = parseApprovalActionId(btn?.action_id) ?? parseApprovalActionId(btn?.value);
  if (!parsed) return { handled: false };
  const { decision, runId, stepId, pause } = parsed;
  const responseUrl = payload.response_url;
  const slackUser = payload.user?.id ?? null;
  const ephemeral = (text) => deps.respond(responseUrl, { response_type: 'ephemeral', replace_original: false, text });
  const refuse = async () => { await ephemeral(CANNOT_APPROVE); return { handled: true, outcome: 'refused' }; };

  const { supabase } = deps;
  const tenant = await deps.findWorkspaceByTeam(supabase, payload.team?.id);
  if (!tenant || !slackUser) return refuse();
  const { workspaceId, botToken } = tenant;

  // The clicker: a Slack user we can match to a member of this workspace.
  const asker = await deps.resolveAsker(supabase, botToken, slackUser);
  const userId = asker?.internalUserId ?? null;
  if (!userId || !(await deps.isWorkspaceMember(supabase, workspaceId, userId))) return refuse();

  const { data: run } = await supabase.from('agent_routine_runs').select('id, routine_id, status, step_index, state')
    .eq('workspace_id', workspaceId).eq('id', runId).maybeSingle();
  if (!run) { await ephemeral('This run is no longer available.'); return { handled: true, outcome: 'missing' }; }
  // The button belongs to this run's job: its step must be one of the job's steps.
  if (stepId) {
    const { data: routine } = await supabase.from('agent_routines').select('id, steps').eq('workspace_id', workspaceId).eq('id', run.routine_id).maybeSingle();
    if (!routine || !(Array.isArray(routine.steps) ? routine.steps : []).some(s => s?.id === stepId)) return refuse();
  }
  // A retired RevBox job's run is nobody's to act on (GET-1763).
  if (await deps.boxJobRefusal(supabase, workspaceId, userId, run.routine_id)) return refuse();

  // The card of this pause only (pre-ship finding 3): its token is the one the run kept for it.
  const card = run.state?.slack_card ?? null;
  const current = !!(pause && card && card.nonce === pause.nonce && card.index === pause.index && (card.step_id ?? null) === (stepId ?? null));
  const stale = async () => { await ephemeral(STALE_CARD); return { handled: true, outcome: 'stale' }; };
  // Decided already (here, in the app, or by a double click): say so, change nothing.
  if (run.status !== 'awaiting_approval') {
    if (!current) return stale();
    await ephemeral(`Already ${STATUS_WORDS[run.status] ?? run.status}. Nothing more to do here.`);
    return { handled: true, outcome: 'already' };
  }
  if (!current || Number(run.step_index ?? 0) !== pause.index) return stale();
  const approve = decision === 'approve';
  const out = await deps.decideAutomationRun(supabase, workspaceId, runId, { approve, userId, via: 'slack', pause: { index: pause.index, nonce: pause.nonce } });
  if (!out?.ok) {
    if (out?.error === 'stale_card') return stale();
    if (out?.error === 'already_decided' || out?.error === 'not_waiting') {
      await ephemeral('Someone already decided this one. Nothing more to do here.');
      return { handled: true, outcome: 'already' };
    }
    await ephemeral(`Couldn't ${approve ? 'approve' : 'deny'} it: ${String(out?.message ?? out?.error ?? 'unknown error').slice(0, 200)}`);
    return { handled: true, outcome: 'failed' };
  }
  const who = `<@${slackUser}>`;
  let line = approve ? `✅ Approved by ${who}` : `🚫 Denied by ${who}. Nothing after it was sent.`;
  if (approve && out.status === 'error') line += ` · the job then stopped: ${String(out.message ?? 'see the run in Root').slice(0, 160)}`;
  if (approve && out.status === 'awaiting_approval') line += ' · the next step waits for approval';
  await deps.respond(responseUrl, { replace_original: true, text: line, blocks: decidedBlocks(payload.message?.blocks, line) });
  return { handled: true, outcome: approve ? 'approved' : 'denied' };
}
