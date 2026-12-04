// The automation step that posts to Slack (GET-543): Slack's bot token is
// decrypted only in this process. hosted/index.mjs registers it as core's 'slack' step handler and
// as the poster behind POST /internal/automation-steps/slack (lib/automationSteps.mjs), which is
// how a run that started in the worker reaches it.
import { getWorkspaceSlackBot, postMessage, toSlackMrkdwn } from './slack.mjs';
import { renderSlackMessage, TEMPLATES } from './slackBlocks.mjs';
import { classifySlackFailure } from '@useroothq/core/features';
import { reportSlackTrouble } from './slackHealth.mjs';

const appUrl = () => (process.env.APP_URL || 'https://app.useroothq.com').replace(/\/$/, '');

/**
 * The message a step posts (GET-858): its layout's blocks when the step names one and the AI wrote
 * its content, else today's plain mrkdwn text. Ready `blocks` from the caller are used as they are.
 * `markdownBlocks: false` renders tables without Slack's markdown block. Pure. -> { blocks, text }
 */
export function automationSlackMessage({ text = '', format = null, content = null, blocks = null, runId = null, stepId = null, accountId = null, markdownBlocks = true }) {
  if (Array.isArray(blocks) && blocks.length) return { blocks: blocks.slice(0, 50), text: toSlackMrkdwn(String(text ?? '').slice(0, 3000)) || 'New message from Root' };
  if (format && TEMPLATES[format] && format !== 'plain' && content && typeof content === 'object') {
    return renderSlackMessage(format, content, { text: String(text ?? ''), runId, stepId, accountId, appUrl: appUrl(), markdownBlocks });
  }
  return { blocks: [], text: toSlackMrkdwn(String(text ?? '').slice(0, 39000)) };
}

// Slack refused the blocks themselves: try again without markdown blocks, then as plain text, so a
// layout Slack cannot render never costs the message.
const BLOCKS_REFUSED = /^(invalid_blocks|invalid_blocks_format|invalid_arguments|msg_blocks_too_long|too_many_blocks)$/;

/**
 * Post an automation's message with the workspace's Slack bot (GET-771): to a channel (its id, or
 * a #name from older steps) or as a direct message to a person (their Slack user id). With a
 * layout (GET-858: `format` + `content`, or ready `blocks`) it posts Block Kit, `text` the fallback.
 * { ok, channel } | { ok: false, reason }: the reason names what to fix (see describeStop).
 *
 * `update: { channel, ts }` (pre-ship finding 3) replaces that message instead of posting: a run's
 * approval card closed after a decision in Root, `text` (plain, no buttons) in its place.
 */
export async function postAutomationSlack({ supabase, workspaceId, channel = '', channelId = null, userId = null, text, format = null, content = null, blocks = null, runId = null, stepId = null, accountId = null, update = null, post = postMessage, getBot = getWorkspaceSlackBot, api = slackApi, trouble = reportSlackTrouble }) {
  const bot = await getBot(supabase, workspaceId);
  // Every answer goes through settle (GET-901): a connection Slack refuses, or one that is gone, is
  // told to the workspace's owners/admins and ops once per incident; a post that works again on a
  // connection marked broken marks it working.
  const settle = async (out) => {
    try {
      if (out?.ok) {
        if (bot?.verified === false && bot.connectionId && supabase) {
          await supabase.from('workflow_provider_connections').update({ is_verified: true }).eq('id', bot.connectionId).then(() => null, () => null);
        }
        return out;
      }
      const why = classifySlackFailure(out?.reason);
      if (why?.connection) await trouble({ supabase, workspaceId, problem: why.kind, source: 'run', error: why.error, connectionId: bot?.connectionId ?? null });
    } catch { /* telling never fails the post */ }
    return out;
  };
  if (!bot?.botToken) return settle({ ok: false, reason: 'slack_not_connected' });
  if (update) {
    if (!update.channel || !update.ts) return { ok: false, reason: 'slack_no_message' };
    const line = String(text ?? '').slice(0, 2900) || 'Decided in Root.';
    const r = await api(bot.botToken, 'chat.update', { channel: String(update.channel), ts: String(update.ts), text: line,
      blocks: [{ type: 'header', text: { type: 'plain_text', text: 'Approval needed', emoji: false } }, { type: 'section', text: { type: 'plain_text', text: line, emoji: false } }] });
    return settle(r?.ok ? { ok: true, channel: r.channel ?? update.channel, ts: r.ts ?? update.ts } : { ok: false, reason: `slack_${r?.error ?? 'failed'}` });
  }
  let target = channelId || String(channel ?? '').trim().replace(/^#/, '');
  if (userId) {
    // A direct message: open (or find) the bot's DM with that person, then post there.
    const im = await slackApi(bot.botToken, 'conversations.open', { users: userId });
    if (!im?.ok) return settle({ ok: false, reason: `slack_${im?.error ?? 'dm_failed'}` });
    target = im.channel?.id;
  }
  if (!target) return { ok: false, reason: 'slack_no_channel' };
  const args = { text, format, content, blocks, runId, stepId, accountId };
  let msg = automationSlackMessage(args);
  let r = await post(bot.botToken, { channel: target, text: msg.text, blocks: msg.blocks });
  if (!r?.ok && msg.blocks.length && BLOCKS_REFUSED.test(String(r?.error ?? ''))) {
    console.warn(`[automation-slack] Slack refused the ${format ?? 'custom'} layout (${r.error}); retrying simpler`);
    if (msg.blocks.some(b => b.type === 'markdown')) {
      msg = automationSlackMessage({ ...args, markdownBlocks: false });
      r = await post(bot.botToken, { channel: target, text: msg.text, blocks: msg.blocks });
    }
    if (!r?.ok && BLOCKS_REFUSED.test(String(r?.error ?? ''))) r = await post(bot.botToken, { channel: target, text: toSlackMrkdwn(String(text ?? '').slice(0, 39000)) });
  }
  if (r?.ok) return settle({ ok: true, channel: r.channel ?? target, ts: r.ts ?? null });
  // Not in the channel, or cannot see it (GET-879, GET-901): ask Slack about the channel once. A
  // public channel the bot is not in is joined (conversations.join, when the install granted
  // channels:join) and the post retried once. A private one still needs /invite @Root, and says so.
  if ((r?.error === 'channel_not_found' || r?.error === 'not_in_channel') && !userId && CHANNEL_ID.test(String(target))) {
    const ch = await channelInfo(bot.botToken, target, api);
    if (ch && !ch.is_archived && !ch.is_private && ch.is_member === false && canJoin(bot.scope)) {
      const joined = await Promise.resolve(api(bot.botToken, 'conversations.join', { channel: target })).catch(() => null);
      if (joined?.ok) {
        console.log(`[automation-slack] joined public channel ${target} for ws=${workspaceId}; retrying the post`);
        const again = await post(bot.botToken, { channel: target, text: msg.text, blocks: msg.blocks });
        if (again?.ok) return settle({ ok: true, channel: again.channel ?? target, ts: again.ts ?? null, joined: true });
        if (again?.error && again.error !== 'not_in_channel' && again.error !== 'channel_not_found') return settle({ ok: false, reason: `slack_${again.error}` });
      } else {
        console.warn(`[automation-slack] could not join ${target} for ws=${workspaceId}: ${joined?.error ?? 'no answer'}`);
      }
    }
    return settle({ ok: false, reason: channelReason(ch, r.error) });
  }
  return settle({ ok: false, reason: `slack_${r?.error ?? 'failed'}` });
}

const CHANNEL_ID = /^[CG][A-Z0-9]{6,}$/;

/** Did the install grant this scope? `scope` is the bot's comma-separated scope string; unknown = no. */
export function canJoin(scope) {
  return typeof scope === 'string' && scope.split(/[\s,]+/).includes('channels:join');
}

/** conversations.info's channel, or null when Slack will not say (private and not invited, deleted, an error). */
async function channelInfo(token, target, api) {
  const info = await Promise.resolve(api(token, `conversations.info?channel=${encodeURIComponent(target)}`)).catch(() => null);
  return info?.ok && info.channel ? info.channel : null;
}

/** The step reason for a channel Slack would not post to, from what conversations.info said. Pure. */
export function channelReason(ch, error = 'channel_not_found') {
  if (ch?.is_archived) return 'slack_is_archived';
  if (ch?.is_member === false || error === 'not_in_channel') return 'slack_not_in_channel';
  return 'slack_channel_not_found';
}

/**
 * channel_not_found from chat.postMessage, narrowed (GET-879) with one conversations.info call on a
 * channel id: a channel the app can see but is not in, or one that is archived, says so. A private
 * channel the app was never invited to and a deleted one look the same to Slack (channel_not_found
 * again), so those stay slack_channel_not_found, whose words lead with the invite. Never throws.
 */
export async function whyNotFound(token, target, api = slackApi) {
  if (!CHANNEL_ID.test(String(target ?? ''))) return 'slack_channel_not_found';
  return channelReason(await channelInfo(token, target, api), 'channel_not_found');
}

/** A Slack Web API call with the bot token: GET with a query string, or POST a JSON body. */
async function slackApi(token, method, body = null) {
  const r = await fetch(`https://slack.com/api/${method}`, body
    ? { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json; charset=utf-8' }, body: JSON.stringify(body) }
    : { headers: { Authorization: `Bearer ${token}` } });
  return r.json().catch(() => ({ ok: false, error: 'bad_response' }));
}

/**
 * Where a Slack step can post (GET-771): the connected Slack's channels (public, and the private
 * ones the bot was added to), whether the bot is in each, and the people a direct message can go to.
 */
export async function slackTargets({ supabase, workspaceId, api = slackApi, getBot = getWorkspaceSlackBot }) {
  const bot = await getBot(supabase, workspaceId);
  if (!bot?.botToken) return { connected: false, team: null, channels: [], people: [] };
  // The connected Slack workspace (GET-872), named and with its icon, for the destination dialog.
  const team = await slackTeam(bot, api);
  const channels = [];
  let cursor = '';
  for (let page = 0; page < 10; page++) {
    const r = await api(bot.botToken, `conversations.list?types=public_channel,private_channel&exclude_archived=true&limit=500${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`);
    if (!r?.ok) return { connected: true, team, error: r?.error ?? 'list_failed', channels, people: [] };
    for (const c of r.channels ?? []) channels.push({ id: c.id, name: c.name, private: !!c.is_private, member: !!c.is_member });
    cursor = r.response_metadata?.next_cursor ?? '';
    if (!cursor) break;
  }
  const people = [];
  const u = await api(bot.botToken, 'users.list?limit=500');
  for (const m of u?.members ?? []) {
    if (m.deleted || m.is_bot || m.id === 'USLACKBOT' || m.is_app_user) continue;
    people.push({ id: m.id, name: m.profile?.real_name || m.real_name || m.name, email: m.profile?.email ?? null });
  }
  channels.sort((a, b) => Number(b.member) - Number(a.member) || a.name.localeCompare(b.name));
  people.sort((a, b) => String(a.name).localeCompare(String(b.name)));
  return { connected: true, team, bot_user_id: bot.botUserId ?? null, channels, people };
}

/** { id, name, icon } of the bot's Slack workspace (team.info), or just its id when Slack will not say. */
export async function slackTeam(bot, api = slackApi) {
  const r = await api(bot.botToken, 'team.info').catch(() => null);
  const t = r?.ok ? r.team ?? {} : {};
  const icon = t.icon && !t.icon.image_default ? (t.icon.image_88 || t.icon.image_68 || t.icon.image_44 || t.icon.image_132 || null) : null;
  const id = t.id ?? bot.teamId ?? null;
  return id || t.name ? { id, name: t.name ?? null, icon } : null;
}
