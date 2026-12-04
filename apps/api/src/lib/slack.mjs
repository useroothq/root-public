// Slack bot helpers — the plumbing behind the Events endpoint and the /root
// slash command (see routes/slackEvents.mjs).
//
// Multi-tenant by design: Slack sends every event to ONE URL and identifies the
// workspace only by the team_id in the payload. So the first thing every inbound
// event does is findWorkspaceByTeam() — team_id -> our workspace + that team's
// bot token — and everything after is scoped to that workspace.
//
// The bot's answer runs the same Sonnet agent as the in-app Threads surface
// (runPlaygroundTurn), so it gates on the SAME feature: inAppAgent (Custom plan).

import crypto from 'crypto';
import { getSupabaseClient } from '@useroothq/core';
import { decrypt } from '../utils/crypto.mjs';
import { getPlanFromSubscription, hasFeature, isSelfHosted } from './plans.mjs';
import { toSlackMrkdwn } from './slackBlocks.mjs';

const SLACK_API = 'https://slack.com/api';

// ── Signature verification ────────────────────────────────────────────────────
// Slack signs the RAW request body: v0=HMAC_SHA256(signing_secret, `v0:${ts}:${body}`).
// The route must hand us the raw Buffer (mounted before express.json) or this fails.
export function verifySlackSignature({ signingSecret, rawBody, timestamp, signature }) {
  if (!signingSecret || !rawBody || !timestamp || !signature) return false;
  // Reject anything older than 5 minutes — replay protection.
  if (Math.abs(Date.now() / 1000 - Number(timestamp)) > 300) return false;
  const base = `v0:${timestamp}:${rawBody.toString('utf8')}`;
  const expected = `v0=${crypto.createHmac('sha256', signingSecret).update(base).digest('hex')}`;
  try {
    return crypto.timingSafeEqual(Buffer.from(signature), Buffer.from(expected));
  } catch {
    return false;
  }
}

// ── Tenant resolution ─────────────────────────────────────────────────────────
// team_id (from the Slack payload) -> our workspace + decrypted bot token.
// The Slack connection lives in workflow_provider_connections; team_id is stored
// in plaintext inside encrypted_credentials (only the tokens are encrypted), so we
// can filter on it directly.
export async function findWorkspaceByTeam(supabase, teamId) {
  if (!teamId) return null;
  const { data: provider } = await supabase
    .from('workflow_providers')
    .select('id')
    .eq('name', 'slack')
    .maybeSingle();
  if (!provider) return null;

  // A Slack team maps to ONE Root workspace, but a user can accidentally connect the
  // same team to a second workspace. maybeSingle() then errors and the mention dies
  // silently — so take the most recent connection instead of assuming uniqueness.
  const { data: conns } = await supabase
    .from('workflow_provider_connections')
    .select('id, workspace_id, encrypted_credentials')
    .eq('provider_id', provider.id)
    .eq('encrypted_credentials->>slack_team_id', teamId)
    .order('created_at', { ascending: false })
    .limit(1);
  const conn = conns?.[0];
  if (!conn) return null;

  const creds = conn.encrypted_credentials || {};
  const botToken = creds.bot_token ? decrypt(creds.bot_token) : null;
  return {
    connectionId: conn.id,
    workspaceId: conn.workspace_id,
    botToken,
    botUserId: creds.bot_user_id || null,
  };
}

// The bot's answer is the Sonnet agent surface, so it gates like the in-app agent.
// Returns { allowed, plan }. A self-hosted install runs it on its own keys, unmetered (GET-1722),
// as requireFeature passes it.
export async function checkAgentAccess(supabase, workspaceId, feature = 'inAppAgent') {
  if (isSelfHosted()) return { allowed: true, plan: { id: 'self_hosted', name: 'Self-hosted' } };
  const { data: ws } = await supabase
    .from('workspaces')
    .select('team_id')
    .eq('id', workspaceId)
    .maybeSingle();
  if (!ws) return { allowed: false, plan: null };
  const { data: subscription } = await supabase
    .from('subscriptions')
    .select('*')
    .eq('team_id', ws.team_id)
    .maybeSingle();
  const plan = getPlanFromSubscription(subscription);
  return { allowed: hasFeature(plan.id, feature), plan };
}

// ── Slack Web API calls (per-workspace bot token) ─────────────────────────────
async function slackPost(botToken, method, body) {
  const res = await fetch(`${SLACK_API}/${method}`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${botToken}`,
      'Content-Type': 'application/json; charset=utf-8',
    },
    body: JSON.stringify(body),
  });
  return res.json();
}

export function postMessage(botToken, { channel, thread_ts, text, blocks = null }) {
  // Omit thread_ts when absent so a top-level answer lands in the channel, not a thread. With
  // blocks (GET-858), `text` is the notification and accessibility fallback.
  return slackPost(botToken, 'chat.postMessage', { channel, ...(thread_ts ? { thread_ts } : {}), text, ...(Array.isArray(blocks) && blocks.length ? { blocks } : {}), unfurl_links: false });
}

export async function addReaction(botToken, { channel, timestamp, name }) {
  try {
    await slackPost(botToken, 'reactions.add', { channel, timestamp, name });
  } catch {
    /* best-effort */
  }
}

export async function getChannelName(botToken, channelId) {
  try {
    const res = await fetch(`${SLACK_API}/conversations.info?channel=${channelId}`, {
      headers: { Authorization: `Bearer ${botToken}` },
    });
    const data = await res.json();
    return data.channel?.name || null;
  } catch {
    return null;
  }
}

// Slack user -> our internal user (users.id) via their Slack email. Used to
// attribute the turn to the right person; null when we can't match (the agent
// still answers, just unattributed).
export async function resolveAsker(supabase, botToken, slackUserId) {
  try {
    const res = await fetch(`${SLACK_API}/users.info?user=${slackUserId}`, {
      headers: { Authorization: `Bearer ${botToken}` },
    });
    const data = await res.json();
    const email = data.user?.profile?.email || null;
    if (!email) return { internalUserId: null, email: null };
    const { data: user } = await supabase
      .from('users')
      .select('id')
      .eq('email', email)
      .maybeSingle();
    return { internalUserId: user?.id ?? null, email };
  } catch {
    return { internalUserId: null, email: null };
  }
}

// Channel -> the bound account's focus string (if the team ran `/root link`). Null
// when unmapped — the agent then infers the account from the channel name + question.
// account_ref is a free-text focus (domain / name / email / entity id), exactly what
// get_context accepts, so the caller can hand it straight to the agent.
export async function resolveChannelAccount(supabase, workspaceId, channelId) {
  const { data } = await supabase
    .from('slack_channel_map')
    .select('account_ref')
    .eq('workspace_id', workspaceId)
    .eq('slack_channel_id', channelId)
    .maybeSingle();
  return data?.account_ref ?? null;
}

// ── Markdown -> Slack mrkdwn ──────────────────────────────────────────────────
// Lives with the Block Kit layouts (slackBlocks.mjs, GET-858), which need it without this file's imports.
export { toSlackMrkdwn };

// ── Interactive approvals (Block Kit) ─────────────────────────────────────────
// A drafted action (a pending_actions row) posted into Slack with Send / Discard
// buttons. The button's value carries the action id; the click lands on
// POST /slack/interactions (routes/slackInteractions.mjs), which is the ONLY path
// from a Slack click to a real send — the model can never trigger it, exactly like
// the in-app Approve button.

function clip(s, n) {
  const t = String(s ?? '');
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
}

// The card's blocks. `action` is a pending_actions row.
export function buildApprovalBlocks(action, { accountName } = {}) {
  const isEmail = action.kind === 'email';
  const who = action.recipient || action.recipient_email || 'this contact';
  const kindLabel = isEmail ? 'Email' : action.kind === 'linkedin_invite' ? 'LinkedIn invite' : 'LinkedIn message';
  const headline = `*${kindLabel} draft* → *${who}*${accountName ? `   ·   ${accountName}` : ''}`;

  const meta = [];
  if (isEmail && action.recipient_email) meta.push(`*To* ${action.recipient_email}`);
  if (isEmail && action.subject) meta.push(`*Subject* ${action.subject}`);

  const blocks = [{ type: 'section', text: { type: 'mrkdwn', text: headline } }];
  if (meta.length) blocks.push({ type: 'context', elements: [{ type: 'mrkdwn', text: meta.join('      ') }] });
  blocks.push({ type: 'section', text: { type: 'mrkdwn', text: clip(toSlackMrkdwn(action.body), 2900) } });
  if (action.rationale) blocks.push({ type: 'context', elements: [{ type: 'mrkdwn', text: `_${clip(action.rationale, 300)}_` }] });
  blocks.push({
    type: 'actions',
    block_id: `root_action:${action.id}`,
    elements: [
      {
        type: 'button', style: 'primary', action_id: 'root_approve', value: String(action.id),
        text: { type: 'plain_text', text: isEmail ? 'Send email' : 'Send' },
        confirm: {
          title: { type: 'plain_text', text: 'Send this now?' },
          text: { type: 'mrkdwn', text: isEmail ? 'It goes out from your own Gmail, in your name.' : 'It goes out from your own LinkedIn.' },
          confirm: { type: 'plain_text', text: 'Send' },
          deny: { type: 'plain_text', text: 'Cancel' },
        },
      },
      { type: 'button', style: 'danger', action_id: 'root_discard', value: String(action.id), text: { type: 'plain_text', text: 'Discard' } },
    ],
  });
  return blocks;
}

// Post the approval card into a channel/thread/DM.
export function postApprovalCard(botToken, { channel, thread_ts, action, accountName }) {
  return slackPost(botToken, 'chat.postMessage', {
    channel,
    ...(thread_ts ? { thread_ts } : {}),
    text: `Draft ready for ${action.recipient || 'a contact'} — approve in Slack`, // notification fallback
    blocks: buildApprovalBlocks(action, { accountName }),
    unfurl_links: false,
  });
}

// Replace the card in place after a decision, using the interaction's response_url
// (no token needed). Leaves a plain confirmation line where the buttons were.
export async function updateSlackMessage(responseUrl, { text }) {
  if (!responseUrl) return;
  try {
    await fetch(responseUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ replace_original: true, text, blocks: [{ type: 'section', text: { type: 'mrkdwn', text } }] }),
    });
  } catch {
    /* best-effort */
  }
}

// Any reply through an interaction's response_url (GET-858): an ephemeral note to the clicker
// ({ response_type: 'ephemeral', replace_original: false, text }) or the message replaced in place.
export async function respondToSlack(responseUrl, body) {
  if (!responseUrl) return;
  try {
    await fetch(responseUrl, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  } catch {
    /* best-effort */
  }
}

// workspace -> its Slack bot token (the reverse of findWorkspaceByTeam). Used when a
// server-side event (autopilot drafting) needs to post into that team's Slack.
export async function getWorkspaceSlackBot(supabase, workspaceId) {
  const { data: provider } = await supabase
    .from('workflow_providers').select('id').eq('name', 'slack').maybeSingle();
  if (!provider) return null;
  const { data: conns } = await supabase
    .from('workflow_provider_connections')
    .select('id, is_verified, encrypted_credentials')
    .eq('provider_id', provider.id)
    .eq('workspace_id', workspaceId)
    .order('created_at', { ascending: false })
    .limit(1);
  const creds = conns?.[0]?.encrypted_credentials;
  if (!creds?.bot_token) return null;
  // connectionId, scope and verified (GET-901): which connection a Slack refusal marks broken, whether
  // the bot may join a public channel (channels:join), and whether it was marked broken before.
  return { botToken: decrypt(creds.bot_token), teamId: creds.slack_team_id || null, botUserId: creds.bot_user_id || null,
    connectionId: conns[0].id ?? null, scope: typeof creds.bot_scope === 'string' ? creds.bot_scope : null, verified: conns[0].is_verified !== false };
}

// An account's linked Slack channel, if the team ran `/root link` for it. account_ref
// is a free-text focus (domain / name / entity id), so match any of the account's
// identifiers against it. Best-effort — returns a channel id or null.
export async function channelForAccount(supabase, workspaceId, identifiers) {
  const needles = (identifiers || []).filter(Boolean).map((s) => String(s).toLowerCase().trim());
  if (!needles.length) return null;
  const { data: rows } = await supabase
    .from('slack_channel_map').select('slack_channel_id, account_ref').eq('workspace_id', workspaceId);
  if (!rows?.length) return null;
  for (const row of rows) {
    const ref = String(row.account_ref || '').toLowerCase().trim();
    if (!ref) continue;
    if (needles.some((n) => n === ref || (n.length > 3 && (ref.includes(n) || n.includes(ref))))) {
      return row.slack_channel_id;
    }
  }
  return null;
}

// Autopilot → Slack: post a just-created draft into the account's linked channel with
// Send / Discard buttons. Best-effort and silent — a workspace with no Slack, or an
// account with no linked channel, simply gets nothing here (the draft still lives in
// the app's approval surface). Returns true iff a card was posted.
export async function notifyActionToSlack(supabase, workspaceId, actionId) {
  try {
    const bot = await getWorkspaceSlackBot(supabase, workspaceId);
    if (!bot) return false;
    const { data: action } = await supabase
      .from('pending_actions')
      .select('id, kind, entity_id, recipient, recipient_email, subject, body, rationale, status')
      .eq('id', actionId).eq('workspace_id', workspaceId).maybeSingle();
    if (!action || action.status !== 'pending') return false;

    // The draft entity is usually a CONTACT; resolve its company + domain to find the
    // linked channel and to name the card.
    const { data: contact } = await supabase
      .from('contacts').select('company_id, domain').eq('id', action.entity_id).maybeSingle();
    const identifiers = [action.entity_id, contact?.company_id, contact?.domain];
    const channel = await channelForAccount(supabase, workspaceId, identifiers);
    if (!channel) return false;
    await postApprovalCard(bot.botToken, { channel, action, accountName: action.recipient || null });
    return true;
  } catch (err) {
    console.error('[SLACK] notifyActionToSlack failed:', err?.message);
    return false;
  }
}

export { getSupabaseClient };
