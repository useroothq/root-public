// Slack inbound — the two endpoints a distributed Slack app needs.
//
//   POST /slack/events    — Events API. @mention -> cited answer in-thread.
//   POST /slack/commands  — the /root slash command (channel<->account mapping).
//
// Both are mounted with express.raw (see index.mjs) because Slack's request
// signature is computed over the RAW body. We verify that signature, then ack
// within Slack's 3-second window and do the slow agent work afterwards.
//
// Multi-tenant: every request carries a team_id; findWorkspaceByTeam resolves it
// to the right workspace + bot token, and nothing runs without that scope.

import { runPlaygroundTurn } from '../lib/playgroundAgent.mjs';
import { receiveSlackIngestionEvent } from '@useroothq/core/features';
import { slackLifecycleEvent } from '../lib/slackHealth.mjs';
import { requireUsage } from '../lib/meters.mjs';
import { viewerVisibleAccountSet } from '../lib/visibility.mjs';
import {
  getSupabaseClient,
  verifySlackSignature,
  findWorkspaceByTeam,
  checkAgentAccess,
  resolveChannelAccount,
  resolveAsker,
  getChannelName,
  postMessage,
  postApprovalCard,
  addReaction,
  toSlackMrkdwn,
} from '../lib/slack.mjs';

const SIGNING_SECRET = process.env.SLACK_SIGNING_SECRET;

function signatureOk(req) {
  return verifySlackSignature({
    signingSecret: SIGNING_SECRET,
    rawBody: req.body, // Buffer, from express.raw
    timestamp: req.headers['x-slack-request-timestamp'],
    signature: req.headers['x-slack-signature'],
  });
}

// Strip the leading "<@BOTID>" mention(s) out of the message text.
function cleanMention(text) {
  return (text || '').replace(/<@[A-Z0-9]+>/g, '').trim();
}

// ── POST /slack/events ────────────────────────────────────────────────────────
export async function slackEventsHandler(req, res, _next, { receive = receiveSlackIngestionEvent, db = getSupabaseClient } = {}) {
  let payload;
  try {
    payload = JSON.parse(req.body.toString('utf8'));
  } catch {
    return res.status(400).send('bad_json');
  }

  // Slack's one-time endpoint verification handshake — must echo the challenge.
  if (payload.type === 'url_verification') {
    return res.json({ challenge: payload.challenge });
  }

  if (SIGNING_SECRET && !signatureOk(req)) {
    return res.status(401).send('bad_signature');
  }

  // Passive ingestion must be durable BEFORE acknowledgement. Slack retries a
  // failed write. The bot's interactive work remains independent of this path.
  if (payload.event?.type === 'message' && payload.event?.channel_type === 'channel') {
    if (!SIGNING_SECRET) return res.status(503).send('slack_signing_not_configured');
    try {
      await receive(db(), payload);
    } catch (error) {
      console.error('[SLACK_INGEST] enqueue failed:', error?.code || 'storage_error');
      return res.status(503).send('slack_ingestion_unavailable');
    }
  }

  // Ack immediately so Slack doesn't retry; the real work runs after this returns.
  res.status(200).send('');

  if (payload.type !== 'event_callback') return;
  const event = payload.event || {};
  // The app was uninstalled, or its bot token revoked (GET-901): every workspace on that Slack team
  // is told once, and its connection reads as not working until it is reconnected.
  if (event.type === 'app_uninstalled' || event.type === 'tokens_revoked') {
    void slackLifecycleEvent(getSupabaseClient(), payload);
    return;
  }
  if (event.bot_id || event.subtype) return;   // ignore the bot's own posts + edits
  // Answer explicit @mentions in channels, and every message in a DM (a private line to the
  // agent = the person scope — no @mention needed there).
  const isMention = event.type === 'app_mention';
  const isDM = event.type === 'message' && event.channel_type === 'im';
  if (!isMention && !isDM) return;

  processMention(payload, event, { isDM }).catch((err) => {
    console.error('[SLACK_EVENTS] processMention failed:', err?.message);
  });
}

async function processMention(payload, event, { isDM = false } = {}) {
  const supabase = getSupabaseClient();
  const teamId = payload.team_id;

  const tenant = await findWorkspaceByTeam(supabase, teamId);
  if (!tenant || !tenant.botToken) {
    console.warn('[SLACK_EVENTS] no connected workspace for team', teamId);
    return;
  }
  const { workspaceId, botToken, botUserId } = tenant;

  // Don't answer a message the bot itself sent.
  if (event.user && botUserId && event.user === botUserId) return;

  const channel = event.channel;
  // Channel: threaded only if the mention was already in a thread; convoTs keys the memory.
  // DM (person scope): the whole DM is one conversation, keyed by the DM channel, replied
  // un-threaded.
  const convoTs = isDM ? channel : (event.thread_ts || event.ts);
  const thread_ts = isDM ? undefined : event.thread_ts;
  const question = cleanMention(event.text);

  if (!question) {
    await postMessage(botToken, {
      channel,
      thread_ts,
      text: 'Ask me about an account and I’ll pull it from Root. Try “what’s the latest on acme.com?”',
    });
    return;
  }

  // Plan gate: the answer runs Sonnet, so it lives on the same feature as the
  // in-app agent (Custom plan). Say so plainly instead of going silent.
  const access = await checkAgentAccess(supabase, workspaceId);
  if (!access.allowed) {
    await postMessage(botToken, {
      channel,
      thread_ts,
      text: 'Answering in Slack is part of the Root Custom plan. Ask your workspace admin to enable it.',
    });
    return;
  }

  await addReaction(botToken, { channel, timestamp: event.ts, name: 'eyes' });

  // Channel -> account context. A linked channel names its account; otherwise the
  // channel name is a hint the agent can use (e.g. #deal-acme-corp -> Acme).
  const [accountRef, channelName, asker] = await Promise.all([
    resolveChannelAccount(supabase, workspaceId, channel),
    getChannelName(botToken, channel),
    resolveAsker(supabase, botToken, event.user),
  ]);

  const hintParts = [];
  if (channelName) hintParts.push(`Slack channel #${channelName}`);
  if (accountRef) hintParts.push(`bound to Root account "${accountRef}" — call get_context with that as the focus`);
  const hint = hintParts.length
    ? `\n\n[Context: asked in ${hintParts.join(', ')}. Prefer this account unless the question clearly names someone else. Answer for Slack: short, and end with a *Sources* line citing the facts and dates you used.]`
    : `\n\n[Answer for Slack: short, and end with a *Sources* line citing the facts and dates you used.]`;

  // Conversation memory: replay what's already been said with the bot in THIS
  // Slack thread, so a back-and-forth carries context the way the in-app Threads
  // agent does. We persist our own turns per thread (below), which needs no extra
  // Slack scope and captures exactly the conversation the bot is part of.
  const { data: prior } = await supabase
    .from('slack_thread_messages')
    .select('role, content, account_entity_ids')
    .eq('workspace_id', workspaceId)
    .eq('slack_channel_id', channel)
    .eq('slack_thread_ts', convoTs)
    .order('created_at', { ascending: true })
    .limit(40); // ~20 exchanges

  // Audience-filtered transcript: a channel's history is shared, but earlier turns may
  // be about accounts THIS asker can't see. Substitute those turns (redact, don't drop)
  // so the replayed conversation stays coherent without leaking another rep's account.
  // Resolved once for the asker; admins / open workspaces see everything (unrestricted).
  let askerIsAdmin = false;
  if (asker.internalUserId) {
    const { data: mem } = await supabase
      .from('workspace_members').select('role')
      .eq('workspace_id', workspaceId).eq('user_id', asker.internalUserId).maybeSingle();
    askerIsAdmin = mem?.role === 'owner' || mem?.role === 'admin';
  }
  const scope = await viewerVisibleAccountSet(
    supabase, workspaceId, asker.internalUserId, { isAdmin: askerIsAdmin },
  );
  const hiddenToAsker = (ids) =>
    !scope.unrestricted && Array.isArray(ids) && ids.length > 0 && ids.some((id) => !scope.ids.has(id));
  const history = (prior || []).map((m) => ({
    role: m.role,
    content: hiddenToAsker(m.account_entity_ids)
      ? '[An earlier message in this channel about an account you don’t have access to — hidden.]'
      : m.content,
  }));

  // Anything the agent drafts this turn is a pending_actions row tagged to the asker;
  // stamp the start so we can find exactly those and put a Send/Discard card in front
  // of them right here — the approval loop closes in Slack, not only in the app.
  const draftsSince = new Date().toISOString();

  // Credit gate — Slack is a full agent entry point and must respect the wallet /
  // trial cap the same as the web app, or an out-of-credits team keeps running the
  // agent (and the trial cap) for free here. Unlimited plans always pass.
  const slackGate = await requireUsage(supabase, workspaceId);
  if (!slackGate.ok) {
    await postMessage(botToken, { channel, thread_ts, text: "You're out of Root credits. Top up in the app (Settings → Billing) and I'll be right back." });
    return;
  }

  let answer;
  let answered = false;
  let touchedEntities = [];
  try {
    const out = await runPlaygroundTurn({
      supabase,
      workspaceId,
      history,
      userMessage: question + hint,
      internalUserId: asker.internalUserId,
      // A Slack user we cannot link to a member reads no one's email or message content — the
      // answer lands in a shared channel. They used to fall back to the system scope (GET-244).
      anonymousViewer: !asker.internalUserId,
    });
    answer = out.content;
    touchedEntities = Array.isArray(out.touchedEntities) ? out.touchedEntities : [];
    answered = true;
  } catch (err) {
    console.error('[SLACK_EVENTS] agent error:', err?.message);
    answer = 'I hit an error reaching your Root graph. Try again in a moment.';
  }

  await postMessage(botToken, { channel, thread_ts, text: toSlackMrkdwn(answer) });

  // Did the agent draft an email / LinkedIn message this turn? If so, post an approval
  // card (Send / Discard) in the same conversation. Only for a matched asker — an
  // unattributed user can't approve anyway.
  if (answered && asker.internalUserId) {
    try {
      const { data: fresh } = await supabase
        .from('pending_actions')
        .select('id, kind, entity_id, recipient, recipient_email, subject, body, rationale, status')
        .eq('workspace_id', workspaceId)
        .eq('user_id', asker.internalUserId)
        .eq('status', 'pending')
        .gte('created_at', draftsSince)
        .order('created_at', { ascending: true })
        .limit(3);
      for (const action of fresh || []) {
        await postApprovalCard(botToken, { channel, thread_ts, action, accountName: accountRef || null });
      }
    } catch (e) {
      console.error('[SLACK_EVENTS] approval card failed:', e?.message);
    }
  }

  // Remember this exchange so the next mention in the thread has it as context.
  // Store the raw question (not the hint), and only a real answer — never an error.
  // Tag BOTH turns with the accounts this exchange touched, so a later viewer who can't
  // see those accounts gets this pair redacted on replay (audience-filtered transcript).
  if (answered) {
    const accountTags = touchedEntities.length ? touchedEntities : null;
    supabase
      .from('slack_thread_messages')
      .insert([
        { workspace_id: workspaceId, slack_channel_id: channel, slack_thread_ts: convoTs, role: 'user', content: question, slack_user_id: event.user, account_entity_ids: accountTags },
        { workspace_id: workspaceId, slack_channel_id: channel, slack_thread_ts: convoTs, role: 'assistant', content: answer, account_entity_ids: accountTags },
      ])
      .then(() => {}, (e) => console.error('[SLACK_EVENTS] history save failed:', e?.message));
  }

  // Usage visibility — mirror the in-app agent's activity log, tagged source 'slack'.
  supabase
    .from('workspace_system_log')
    .insert({
      workspace_id: workspaceId,
      user_id: asker.internalUserId ?? null,
      source: 'slack',
      event_type: 'agent.chat',
      summary: question.slice(0, 200),
      metadata: { channel, channel_name: channelName, account_ref: accountRef },
    })
    .then(() => {}, () => {});
}

// ── POST /slack/commands  (/root …) ───────────────────────────────────────────
// Channel<->account administration. Synchronous (just a DB write), so it answers
// inside Slack's 3s window with an ephemeral message.
export async function slackCommandHandler(req, res) {
  if (SIGNING_SECRET && !signatureOk(req)) {
    return res.status(401).send('bad_signature');
  }

  const params = new URLSearchParams(req.body.toString('utf8'));
  const teamId = params.get('team_id');
  const channelId = params.get('channel_id');
  const channelName = params.get('channel_name');
  const userId = params.get('user_id');
  const text = (params.get('text') || '').trim();

  const ephemeral = (t) => res.json({ response_type: 'ephemeral', text: t });

  const supabase = getSupabaseClient();
  const tenant = await findWorkspaceByTeam(supabase, teamId);
  if (!tenant) {
    return ephemeral('This Slack workspace isn’t connected to Root yet. Connect it in Root → Settings → Integrations.');
  }
  const { workspaceId } = tenant;

  const [sub, ...rest] = text.split(/\s+/);
  const arg = rest.join(' ').trim();

  switch ((sub || '').toLowerCase()) {
    case 'link': {
      if (!arg) return ephemeral('Usage: `/root link acme.com` (a company domain, name, or email).');
      const asker = await resolveAsker(supabase, tenant.botToken, userId);
      const { error } = await supabase
        .from('slack_channel_map')
        .upsert(
          {
            workspace_id: workspaceId,
            slack_team_id: teamId,
            slack_channel_id: channelId,
            slack_channel_name: channelName,
            account_ref: arg,
            created_by: asker.internalUserId ?? null,
          },
          { onConflict: 'workspace_id,slack_channel_id' },
        );
      if (error) {
        console.error('[SLACK_CMD] link upsert failed:', error.message);
        return ephemeral('Couldn’t save that link. Try again.');
      }
      return ephemeral(`Linked this channel to *${arg}*. Mentions here will default to that account.`);
    }
    case 'unlink': {
      await supabase
        .from('slack_channel_map')
        .delete()
        .eq('workspace_id', workspaceId)
        .eq('slack_channel_id', channelId);
      return ephemeral('Unlinked this channel. Mentions will infer the account from context.');
    }
    case 'status':
    case 'who': {
      const ref = await resolveChannelAccount(supabase, workspaceId, channelId);
      return ephemeral(
        ref
          ? `This channel is linked to *${ref}*.`
          : 'This channel isn’t linked. Use `/root link <company>` to bind it to an account.',
      );
    }
    default:
      return ephemeral(
        '*Root commands*\n' +
          '• `/root link <company>` — bind this channel to an account\n' +
          '• `/root unlink` — remove the binding\n' +
          '• `/root status` — show what this channel is linked to\n' +
          'To ask a question, just @mention me: `@Root what’s the latest on acme.com?`',
      );
  }
}
