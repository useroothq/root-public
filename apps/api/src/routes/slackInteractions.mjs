// Slack interactivity — POST /slack/interactions.
//
// Where a click on a Send / Discard button lands, and on Approve / Deny of a job's approval
// layout (GET-858, lib/slackRunApprovals.mjs). This is the ONLY path from a
// Slack button to a real send: approving here calls the same sendProposedAction as
// the in-app Approve button, and nothing the model does can reach it (a click only
// ever comes from a person). Mounted with express.raw (see index.mjs) so the raw
// body is available for signature verification.

import { getSupabaseClient, decideAutomationRun } from '@useroothq/core';
import { canWrite } from '../lib/authz.mjs';
import { boxJobRefusal } from '../lib/retiredBoxJobs.mjs';
import { sendProposedAction } from '../services/actionSend.mjs';
import {
  verifySlackSignature,
  findWorkspaceByTeam,
  resolveAsker,
  updateSlackMessage,
  respondToSlack,
} from '../lib/slack.mjs';
import { handleRunApprovalClick } from '../lib/slackRunApprovals.mjs';

// FAIL CLOSED (pre-ship finding 7, GET-858). With SLACK_SIGNING_SECRET set, every request must carry
// a valid signature from the last 5 minutes (verifySlackSignature's replay window). Without it, a
// job's Approve / Deny is always refused (nothing unsigned ever decides a run), and in production so
// is everything else; only outside production do the older Send / Discard buttons still work
// unsigned, for local development. Read per request, so a secret set later applies at once.
if (!process.env.SLACK_SIGNING_SECRET) {
  console.warn(`[SLACK_INTERACT] SLACK_SIGNING_SECRET is not set: Slack approvals are refused${process.env.NODE_ENV === 'production' ? ', and so is every Slack interaction' : ''}.`);
}

export async function slackInteractionsHandler(req, res) {
  const secret = process.env.SLACK_SIGNING_SECRET;
  if (secret && !verifySlackSignature({
    signingSecret: secret,
    rawBody: req.body, // Buffer, from express.raw
    timestamp: req.headers['x-slack-request-timestamp'],
    signature: req.headers['x-slack-signature'],
  })) {
    return res.status(401).send('bad_signature');
  }
  if (!secret && process.env.NODE_ENV === 'production') return res.status(401).send('signing_secret_not_set');

  // Slack posts interactions form-encoded, with the whole thing JSON in `payload`.
  let payload;
  try {
    const params = new URLSearchParams(Buffer.isBuffer(req.body) ? req.body.toString('utf8') : String(req.body ?? ''));
    payload = JSON.parse(params.get('payload') || '{}');
  } catch {
    return res.status(400).send('bad_payload');
  }
  // Unsigned (development only): a run's Approve / Deny is never taken.
  if (!secret && (payload?.actions ?? []).some(a => /^revbox_/.test(String(a?.action_id ?? '')) || /^revbox_/.test(String(a?.value ?? '')))) {
    return res.status(401).send('signing_secret_not_set');
  }

  // Ack within Slack's 3s window; the send runs after this returns.
  res.status(200).send('');

  if (payload.type !== 'block_actions') return;
  processInteraction(payload).catch((err) =>
    console.error('[SLACK_INTERACT] failed:', err?.message));
}

async function processInteraction(payload) {
  const btn = payload.actions?.[0];
  // A job's approval layout (GET-858): Approve / Deny continue the run's approval step.
  if (String(btn?.action_id ?? '').startsWith('revbox_')) {
    await handleRunApprovalClick(payload, {
      supabase: getSupabaseClient(), findWorkspaceByTeam, resolveAsker, isWorkspaceMember: canWrite, boxJobRefusal, decideAutomationRun, respond: respondToSlack,
    });
    return;
  }
  const decision = btn?.action_id;
  if (decision !== 'root_approve' && decision !== 'root_discard') return;
  const actionId = btn.value;
  const responseUrl = payload.response_url;
  const clickerSlackId = payload.user?.id;

  const supabase = getSupabaseClient();
  const tenant = await findWorkspaceByTeam(supabase, payload.team?.id);
  if (!tenant) return;
  const { workspaceId, botToken } = tenant;

  // Who clicked — must be a member of this workspace (mirrors the in-app button authz).
  const asker = await resolveAsker(supabase, botToken, clickerSlackId);
  if (!asker.internalUserId || !(await canWrite(supabase, workspaceId, asker.internalUserId))) {
    await updateSlackMessage(responseUrl, { text: '🔒 You don’t have access to approve this in Root.' });
    return;
  }

  const { data: pa } = await supabase
    .from('pending_actions').select('*').eq('id', actionId).eq('workspace_id', workspaceId).maybeSingle();
  if (!pa) {
    await updateSlackMessage(responseUrl, { text: 'This draft is no longer available.' });
    return;
  }
  // The status IS the lock — approving/discarding twice must be a no-op.
  if (pa.status !== 'pending') {
    await updateSlackMessage(responseUrl, { text: `Already *${pa.status}*. Nothing more to do here.` });
    return;
  }

  const who = pa.recipient || pa.recipient_email || 'the contact';

  if (decision === 'root_discard') {
    await supabase.from('pending_actions')
      .update({ status: 'rejected', decided_at: new Date().toISOString() })
      .eq('id', pa.id).eq('status', 'pending');
    await updateSlackMessage(responseUrl, { text: `🗑️ Discarded the draft for *${who}*. Nothing was sent.` });
    return;
  }

  // Approve = SEND. The one true path, shared with routes/api/actions.mjs.
  try {
    const result = await sendProposedAction(supabase, pa);
    await supabase.from('pending_actions')
      .update({ status: 'sent', result, decided_at: new Date().toISOString() })
      .eq('id', pa.id);
    const label = pa.kind === 'email' ? 'Email sent' : 'Message sent';
    await updateSlackMessage(responseUrl, { text: `✅ *${label}* to *${who}* — approved by <@${clickerSlackId}>.` });
  } catch (err) {
    // A failed send stays visible and actionable, exactly as in the app.
    await supabase.from('pending_actions')
      .update({ status: 'failed', error: String(err.message ?? err).slice(0, 500) })
      .eq('id', pa.id);
    await updateSlackMessage(responseUrl, {
      text: `⚠️ Couldn’t send to *${who}*: ${String(err.message ?? err).slice(0, 140)}. It’s still in your Root approvals.`,
    });
  }
}
