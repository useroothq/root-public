// The meeting bot (GET-1092, GET-1095). Recall joins the call and transcribes it; everything after
// the transcript is the note-taker pipeline we already have (worker cloud/webhooks/handlers/recall.mjs).
//
// One Recall account serves every workspace, so customers connect nothing and never see the name.
// Cloud only, and optional: with RECALL_API_KEY or RECALL_REGION unset, recallConfig() is null and
// every caller does nothing.
//
// ⭐ THE ROW COMES FIRST. A meeting_recordings row is written before Create Bot, and Recall has no
// idempotency key. A create whose answer was lost may have worked, so it is never simply retried:
// the row goes to `unconfirmed` and the next scan looks the bot up by the row's id in its metadata.
//
// ⭐ A CALL SOMEONE CALLED OFF IS NEVER RECORDED. `cancelled` and `skipped` are only written once the
// bot is confirmed gone. Until then the row is `removing`, with the end state in `drop_to`: each scan
// tries again, the bot's own webhooks remove it if it reaches the call (worker handlers/recall.mjs),
// and that handler refuses to transcribe or ingest a row in any of the three.

import { isNoCardTrial } from '../services/trialGate.mjs';
import { normalizePlanId } from '../planLevels.mjs';

/**
 * WHAT A RECORDED HOUR COSTS (GET-1164): credits from the plan, like a conversation read. Fifteen is
 * about $0.75 at Solo's rate. It pays for the recording; reading the transcript into memory is billed
 * on top as the meeting it becomes (2 credits per 10 minutes). Rounded up per call, to the minute.
 */
export const MEETING_BOT_CREDITS_PER_HOUR = 15;
export const botRecordingCredits = (minutes) => {
  const m = Number(minutes);
  return Number.isFinite(m) && m > 0 ? Math.ceil((Math.ceil(m) * MEETING_BOT_CREDITS_PER_HOUR) / 60) : 0;
};

/** A workspace's recorded calls between two times, as `{ at, credits }` for the credit count. */
export async function botRecordingCreditRows(db, workspaceId, since, until = null) {
  let q = db.from('meeting_recordings').select('start_at, duration_minutes')
    .eq('workspace_id', workspaceId).in('status', ['done', 'transcribing']).gte('start_at', since);
  if (until) q = q.lt('start_at', until);
  const { data, error } = await q.order('start_at').range(0, 4999);
  // The table is Cloud's and may not exist yet on a database: no recordings is the honest answer.
  if (error) return [];
  return (data ?? []).map((r) => ({ at: r.start_at, credits: botRecordingCredits(r.duration_minutes) })).filter((r) => r.credits > 0);
}

const RECALL_REGIONS = new Set(['us-east-1', 'us-west-2', 'eu-central-1', 'ap-northeast-1']);
const MAX_ATTEMPTS = 4;
const BASE_BACKOFF_MS = 1_000;
const MAX_WAIT_MS = 30_000;
const TIMEOUT_MS = 20_000;

export const BOT_NAME = 'Root Notetaker';
export const BOT_JOIN_MESSAGE = `${BOT_NAME} is recording this call to take notes.`;
/** Recall keeps media this long. Seven days are free, and our copy is the transcript. */
export const RETENTION_HOURS = 168;
/** Inside this window Recall won't promise an on-time join or accept a change to a scheduled bot. */
export const SCHEDULE_LEAD_MS = 10 * 60_000;
/** How far ahead a bot is booked. The scan reads 30 days; further out a call is still likely to move. */
export const BOT_HORIZON_MS = 7 * 86_400_000;

/** Note-takers that make a bot redundant on a seat's calls. */
const NOTE_TAKERS = ['fireflies', 'fathom', 'granola', 'wispr', 'fellow'];
/** A bot in one of these has not reached a call yet, so it can still be moved or removed. */
const NOT_JOINED = new Set(['scheduling', 'unconfirmed', 'scheduled']);
const TERMINAL = new Set(['done', 'failed', 'cancelled', 'skipped']);
/** The call was called off: whatever the bot captured is refused and deleted. */
const REFUSED = new Set(['cancelled', 'skipped', 'removing']);
/** Longer than a create can take (four tries at 20s, waits of up to 30s), so a live launch isn't "lost". */
const SETTLED_MS = 5 * 60_000;
/** How long after its start a `removing` row is still worth another try. Then its bot's webhooks finish it. */
const REMOVAL_WINDOW_MS = 6 * 3_600_000;
const PAST_DUE_GRACE_MS = 7 * 86_400_000;
/** Every level (GET-1445), and every old id that became one (planLevels.mjs). Not the trial, not no plan. */
const onALevel = (subscription) => {
  const id = normalizePlanId(subscription.plan_id ?? subscription.plan_name);
  return !!id && id !== 'trial' && id !== 'free';
};

export const isRefused = (status) => REFUSED.has(status);

const clip = (s, n = 300) => String(s ?? '').slice(0, n);

/** { region, apiKey } from the environment, or null when the bot isn't set up on this install. */
export function recallConfig(env = process.env) {
  const region = String(env.RECALL_REGION ?? '').trim();
  const apiKey = String(env.RECALL_API_KEY ?? '').trim();
  if (!region || !apiKey || !RECALL_REGIONS.has(region)) return null;
  return { region, apiKey };
}

/**
 * May this workspace use the bot? Every paid plan (GET-1164; Custom only before, GET-1099): its
 * recorded hours are counted in the plan's credits. Not Free, and not the no-card trial, whose
 * credits would be spent on a cost we pay before anyone has. The same rule as the API's
 * meetingBotAllowed: the worker has no apps/api/src/lib/plans.mjs, so it is here too.
 */
export function botPlanAllowed(subscription, { operator = false, now = Date.now() } = {}) {
  if (operator) return true;
  if (!subscription) return false;
  if (!onALevel(subscription)) return false;
  if (isNoCardTrial(subscription)) return false;
  // A comp is live whatever its status says, as in planIsLive (apps/api/src/lib/plans.mjs).
  if (subscription.is_comp) return true;
  const status = subscription.status;
  if (status === 'canceled' || status === 'incomplete_expired') return false;
  if (subscription.is_comp || status === 'active' || status === 'trialing' || status === 'trial') return true;
  if (status !== 'past_due') return false;
  const from = Date.parse(subscription.past_due_since ?? subscription.current_period_end ?? '');
  return Number.isFinite(from) && now <= from + PAST_DUE_GRACE_MS;
}

/** A create that may have worked: the bot could exist, so the caller must reconcile, not retry. */
export class RecallAmbiguousError extends Error {}
/** Recall answered and refused. `status` is its HTTP status. */
export class RecallRequestError extends Error {
  constructor(message, status) { super(message); this.status = status; }
}

/** How long to wait before try `attempt` (1-based): Recall's Retry-After, else backoff with jitter. */
export function retryDelay(attempt, retryAfter, random = Math.random) {
  const seconds = retryAfter == null || retryAfter === '' ? NaN : Number(retryAfter);
  if (Number.isFinite(seconds) && seconds >= 0) return Math.min(seconds * 1000, MAX_WAIT_MS);
  const backoff = BASE_BACKOFF_MS * 2 ** (attempt - 1);
  return Math.min(backoff + random() * backoff, MAX_WAIT_MS);
}

export function recallClient({ region, apiKey }, { fetch: fetchFn = globalThis.fetch, sleep = (ms) => new Promise(r => setTimeout(r, ms)) } = {}) {
  const base = `https://${region}.recall.ai/api/v1`;

  async function request(method, path, body, { ambiguousOnLoss = false } = {}) {
    for (let attempt = 1; ; attempt++) {
      let res;
      try {
        res = await fetchFn(`${base}${path}`, {
          method,
          headers: { Authorization: `Token ${apiKey}`, Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}) },
          ...(body ? { body: JSON.stringify(body) } : {}),
          signal: AbortSignal.timeout(TIMEOUT_MS),
        });
      } catch (e) {
        if (ambiguousOnLoss) throw new RecallAmbiguousError(`recall_connection_lost: ${clip(e?.message)}`);
        throw e;
      }
      // 429, 503 and 507 are refusals, so even a create is safe to send again.
      if ((res.status === 429 || res.status === 503 || res.status === 507) && attempt < MAX_ATTEMPTS) {
        await sleep(retryDelay(attempt, res.headers?.get?.('retry-after')));
        continue;
      }
      if (ambiguousOnLoss && res.status >= 500 && res.status !== 503 && res.status !== 507) {
        throw new RecallAmbiguousError(`recall_${res.status}`);
      }
      if (!res.ok) throw new RecallRequestError(`recall_${res.status}: ${clip(await res.text().catch(() => ''))}`, res.status);
      if (res.status === 204) return null;
      // The create worked and its answer is unreadable: same as an answer that never came.
      if (ambiguousOnLoss) {
        return res.json().catch(e => { throw new RecallAmbiguousError(`recall_bad_response: ${clip(e?.message)}`); });
      }
      return res.json();
    }
  }

  return {
    createBot: (body) => request('POST', '/bot/', body, { ambiguousOnLoss: true }),
    updateBot: (id, body) => request('PATCH', `/bot/${encodeURIComponent(id)}/`, body),
    deleteBot: (id) => request('DELETE', `/bot/${encodeURIComponent(id)}/`),
    leaveCall: (id) => request('POST', `/bot/${encodeURIComponent(id)}/leave_call/`),
    deleteBotMedia: (id) => request('POST', `/bot/${encodeURIComponent(id)}/delete_media/`),
    getBot: (id) => request('GET', `/bot/${encodeURIComponent(id)}/`),
    findBots: async (intentId) => (await request('GET', `/bot/?metadata__intent_id=${encodeURIComponent(intentId)}`))?.results ?? [],
    createTranscript: (recordingId) => request('POST', `/recording/${encodeURIComponent(recordingId)}/create_transcript/`,
      { provider: { recallai_async: { language_code: 'auto' } } }),
    getRecording: (id) => request('GET', `/recording/${encodeURIComponent(id)}/`),
  };
}

/** What a workspace starts with (GET-1161), and what an unset or invalid field falls back to.
 *  Recall's own defaults for the leave timeouts: 1200s alone or in the waiting room, 2s after the last person goes. */
export const BOT_DEFAULTS = Object.freeze({
  bot_name: BOT_NAME,
  send_notice: true,
  notice: BOT_JOIN_MESSAGE,
  noone_joined_timeout: 1200,
  waiting_room_timeout: 1200,
  everyone_left_timeout: 2,
});

const clampInt = (v, min, max, dflt) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, Math.round(n))) : dflt;
};

/**
 * A workspace's bot settings, cleaned (GET-1161): only the known fields, the timeouts clamped, the
 * notice cut to Google Meet's 500 characters. Pure, so the API, the worker and the tests agree.
 */
export function botConfig(raw) {
  const r = raw && typeof raw === 'object' ? raw : {};
  const name = typeof r.bot_name === 'string' ? r.bot_name.trim().slice(0, 100) : '';
  const notice = typeof r.notice === 'string' ? r.notice.trim().slice(0, 500) : '';
  return {
    bot_name: name || BOT_DEFAULTS.bot_name,
    send_notice: typeof r.send_notice === 'boolean' ? r.send_notice : BOT_DEFAULTS.send_notice,
    notice: notice || BOT_DEFAULTS.notice,
    noone_joined_timeout: clampInt(r.noone_joined_timeout, 60, 3600, BOT_DEFAULTS.noone_joined_timeout),
    waiting_room_timeout: clampInt(r.waiting_room_timeout, 60, 3600, BOT_DEFAULTS.waiting_room_timeout),
    everyone_left_timeout: clampInt(r.everyone_left_timeout, 2, 3600, BOT_DEFAULTS.everyone_left_timeout),
  };
}

/** The Create Bot body. No `join_at` makes it an ad-hoc bot, for a call booked too late to schedule.
 *  `config` is the workspace's bot settings (GET-1161); none means the defaults. */
export function botRequest({ intentId, workspaceId, meetingUrl, joinAt = null, config = null }) {
  const c = botConfig(config);
  return {
    meeting_url: meetingUrl,
    bot_name: c.bot_name,
    ...(joinAt ? { join_at: joinAt } : {}),
    ...(c.send_notice ? { chat: { on_bot_join: { send_to: 'everyone', message: c.notice } } } : {}),
    automatic_leave: {
      noone_joined_timeout: c.noone_joined_timeout,
      everyone_left_timeout: { timeout: c.everyone_left_timeout },
      waiting_room_timeout: c.waiting_room_timeout,
    },
    // Transcribed after the call (recording.done → create_transcript), so no provider here.
    recording_config: { retention: { type: 'timed', hours: RETENTION_HOURS } },
    metadata: { intent_id: String(intentId), workspace_id: String(workspaceId) },
  };
}

/** Zoom, Meet and Teams only, over https: what the pasted-link form accepts. */
export function isMeetingUrl(url) {
  let u;
  try { u = new URL(String(url)); } catch { return false; }
  if (u.protocol !== 'https:') return false;
  const host = u.hostname.toLowerCase();
  return host === 'meet.google.com' || /(^|\.)zoom\.us$/.test(host)
    || host === 'teams.microsoft.com' || host === 'teams.live.com';
}

/**
 * Should this calendar event get a bot? Pure. `event` is a normalizeCalendarEvent() event and
 * `externalCount` how many outside people are on it.
 * -> { book: true, adHoc } | { book: false, reason }
 */
export function botDecision(event, { externalCount, now = Date.now() }) {
  if (event.allDay) return { book: false, reason: 'all_day' };
  if (event.status === 'cancelled') return { book: false, reason: 'cancelled' };
  const start = Date.parse(event.start);
  if (!(start > now)) return { book: false, reason: 'past' };
  if (start - now > BOT_HORIZON_MS) return { book: false, reason: 'too_far_ahead' };
  if (!event.meetingUrl) return { book: false, reason: 'no_link' };
  if (!externalCount) return { book: false, reason: 'no_external_attendees' };
  const own = event.attendees?.find(a => a.self);
  if (own?.responseStatus === 'declined') return { book: false, reason: 'declined' };
  // An outsider's invite is only ours to record once the rep has said yes to it. A call our side
  // organised needs no answer: the organiser's calendar often has none.
  const ourCall = event.organizerIsOurs ?? (!!own && own.email === event.organizerEmail);
  if (!ourCall && own?.responseStatus !== 'accepted' && own?.responseStatus !== 'tentative') {
    return { book: false, reason: 'not_accepted' };
  }
  return { book: true, adHoc: start - now < SCHEDULE_LEAD_MS };
}

/** Our status for a bot.* webhook. Null for an event that changes nothing here. */
export function statusForBotEvent(event) {
  return ({
    'bot.joining_call': 'joining',
    'bot.in_waiting_room': 'waiting_room',
    'bot.in_call_not_recording': 'joining',
    'bot.in_call_recording': 'recording',
    'bot.call_ended': 'processing',
    'bot.recording_permission_denied': 'failed',
    'bot.fatal': 'failed',
  })[event] ?? null;
}

/** May `to` overwrite `from`? Webhooks can arrive out of order, and an end state is final. */
export function statusMayMove(from, to) {
  if (TERMINAL.has(from)) return false;
  // `transcribing` is reached by the recording webhook; a late bot event must not undo it.
  return !(from === 'transcribing' && to !== 'done' && to !== 'failed');
}

/** meeting_recordings and meeting_bot_settings, for the worker and the API. */
export function meetingBotStore(db) {
  const rows = () => db.from('meeting_recordings');
  return {
    async settings(workspaceId) {
      let { data, error } = await db.from('meeting_bot_settings')
        .select('enabled, opted_out_user_ids, installed_at, config').eq('workspace_id', workspaceId).maybeSingle();
      // Before 2026_11_05_meeting_bot_app.sql is applied the two new columns are missing: read the
      // old ones, so an install mid-migration keeps working with the defaults.
      if (error) ({ data } = await db.from('meeting_bot_settings')
        .select('enabled, opted_out_user_ids').eq('workspace_id', workspaceId).maybeSingle());
      const enabled = data?.enabled === true;
      return {
        enabled,
        optedOut: data?.opted_out_user_ids ?? [],
        // Installed from Settings › Apps (GET-1161). A workspace that had it on before Apps counts as installed.
        installed: !!data?.installed_at || enabled,
        installedAt: data?.installed_at ?? null,
        config: botConfig(data?.config),
      };
    },
    async saveSettings(workspaceId, patch) {
      const { error } = await db.from('meeting_bot_settings')
        .upsert({ workspace_id: workspaceId, ...patch, updated_at: new Date().toISOString() });
      if (error) throw new Error(error.message);
    },
    async hasNoteTaker(workspaceId, userId) {
      const { data } = await db.from('workflow_provider_connections')
        .select('id, owner_user_id, workflow_providers!inner(name)')
        .eq('workspace_id', workspaceId).eq('is_verified', true)
        .in('workflow_providers.name', NOTE_TAKERS);
      return (data ?? []).some(c => !c.owner_user_id || c.owner_user_id === userId);
    },
    async byEvent(workspaceId, eventId) {
      const { data } = await rows().select('*').eq('workspace_id', workspaceId).eq('calendar_event_id', eventId)
        .order('created_at', { ascending: false }).limit(1);
      return data?.[0] ?? null;
    },
    /** The new row, or null when another rep's scan already planned this call. */
    async insertIntent(row) {
      const { data, error } = await rows().insert(row).select('*').single();
      if (error?.code === '23505') return null;
      if (error) throw new Error(error.message);
      return data;
    },
    async update(id, patch) {
      const { error } = await rows().update({ ...patch, updated_at: new Date().toISOString() }).eq('id', id);
      if (error) throw new Error(error.message);
    },
    /** Patch the row only while it's in one of `from`. False when something else moved it first. */
    async moveFrom(id, from, patch) {
      const { data, error } = await rows().update({ ...patch, updated_at: new Date().toISOString() })
        .eq('id', id).in('status', from).select('id');
      if (error) throw new Error(error.message);
      return !!data?.length;
    },
    /** Take the row for one scan. Overlapping scans read it alike; only one of them gets past this. */
    async claim(row) {
      const { data, error } = await rows().update({ updated_at: new Date().toISOString() })
        .eq('id', row.id).eq('status', row.status).eq('updated_at', row.updated_at).select('id');
      if (error) throw new Error(error.message);
      return !!data?.length;
    },
    /** Rows whose bot still has to go, while that can still matter. */
    async removals(workspaceId) {
      const since = new Date(Date.now() - REMOVAL_WINDOW_MS).toISOString();
      const { data, error } = await rows().select('*').eq('workspace_id', workspaceId)
        .eq('status', 'removing').gte('start_at', since).limit(50);
      if (error) throw new Error(error.message);
      return data ?? [];
    },
    /** Bots not yet on a call, for one seat or the whole workspace. */
    async booked(workspaceId, { userId = null } = {}) {
      let q = rows().select('*').eq('workspace_id', workspaceId).in('status', [...NOT_JOINED]);
      if (userId) q = q.eq('owner_user_id', userId);
      const { data, error } = await q.limit(500);
      if (error) throw new Error(error.message);
      return data ?? [];
    },
    /** Whether the worker may book for this workspace. Throws on a failed read: an outage is no lapse. */
    async planAllowed(workspaceId, userId = null, env = process.env) {
      const { data: ws, error } = await db.from('workspaces').select('team_id').eq('id', workspaceId).maybeSingle();
      if (error) throw new Error(error.message);
      const { data: sub, error: subError } = ws?.team_id
        ? await db.from('subscriptions').select('*').eq('team_id', ws.team_id).maybeSingle()
        : { data: null, error: null };
      if (subError) throw new Error(subError.message);
      const operators = String(env.ADMIN_EMAILS ?? '').split(',').map(e => e.trim().toLowerCase()).filter(Boolean);
      let operator = false;
      if (userId && operators.length) {
        const { data: user } = await db.from('users').select('email').eq('id', userId).maybeSingle();
        operator = operators.includes(String(user?.email ?? '').toLowerCase());
      }
      return botPlanAllowed(sub ?? null, { operator });
    },
    async unconfirmed(workspaceId) {
      // `scheduling` too, once it's old enough to mean the process died between the row and the call.
      const settled = new Date(Date.now() - SETTLED_MS).toISOString();
      const { data } = await rows().select('*').eq('workspace_id', workspaceId)
        .in('status', ['unconfirmed', 'scheduling']).lt('updated_at', settled).limit(50);
      return data ?? [];
    },
    async byId(workspaceId, id) {
      const { data } = await rows().select('*').eq('workspace_id', workspaceId).eq('id', id).maybeSingle();
      return data ?? null;
    },
    async list(workspaceId, { limit = 50 } = {}) {
      const { data, error } = await rows()
        .select('id, owner_user_id, origin, title, meeting_url, start_at, status, failure_reason, duration_minutes, processed_at, transcript_text')
        .eq('workspace_id', workspaceId).order('start_at', { ascending: false }).limit(limit);
      if (error) throw new Error(error.message);
      return (data ?? []).map(({ transcript_text, ...r }) => ({ ...r, has_transcript: !!transcript_text }));
    },
  };
}

const LAUNCHING = ['scheduling', 'unconfirmed'];

/** Send the bot for a row already written. Never throws: the row says what happened. */
export async function launchBot({ store, client, row, joinAt }) {
  const park = (status, error) => store.moveFrom(row.id, LAUNCHING, { status, failure_reason: clip(error) }).catch(() => {});
  let bot;
  try {
    // The workspace's bot settings (GET-1161); a store without them (tests, a failed read) sends the defaults.
    const config = (await store.settings?.(row.workspace_id).catch(() => null))?.config ?? null;
    bot = await client.createBot(botRequest({
      intentId: row.id, workspaceId: row.workspace_id, meetingUrl: row.meeting_url, joinAt, config,
    }));
  } catch (e) {
    const ambiguous = e instanceof RecallAmbiguousError;
    await park(ambiguous ? 'unconfirmed' : 'failed', e.message);
    return { ok: false, ambiguous, error: clip(e.message) };
  }
  // Recall has a bot from here on: nothing below may read as a refused create.
  if (!bot?.id) {
    await park('unconfirmed', 'recall_bot_id_missing');
    return { ok: false, ambiguous: true, error: 'recall_bot_id_missing' };
  }
  try {
    const wanted = await store.moveFrom(row.id, LAUNCHING, { status: 'scheduled', recall_bot_id: bot.id, failure_reason: null });
    if (wanted) return { ok: true, botId: bot.id };
    // Called off while the create was in flight. If this removal fails, the bot's webhooks do it.
    await store.update(row.id, { recall_bot_id: bot.id });
    await removeBot(client, bot.id);
    return { ok: false, error: 'called_off' };
  } catch (e) {
    await park('unconfirmed', e.message);
    return { ok: false, ambiguous: true, error: clip(e.message) };
  }
}

/** Is this bot confirmed gone? Delete works until it joins; past that Recall says 405, so it leaves. */
export async function removeBot(client, botId) {
  try {
    await client.deleteBot(botId);
    return true;
  } catch (e) {
    if (e?.status === 404) return true;
    if (e?.status !== 405) return false;
  }
  try {
    await client.leaveCall(botId);
    return true;
  } catch (e) {
    return e?.status === 404;
  }
}

/**
 * Take a bot off a call and end the row. A row with no bot id may still have a bot, from a create
 * whose answer was lost, so it is looked up by the row's id. Only a confirmed removal ends the row.
 */
async function dropBot({ store, client, row, status, reason = null }) {
  let gone = true;
  let bots = row.recall_bot_id ? [row.recall_bot_id] : [];
  if (!row.recall_bot_id) {
    try { bots = (await client.findBots(row.id)).map(b => b.id); } catch { gone = false; }
  }
  for (const id of bots) gone = (await removeBot(client, id)) && gone;
  await store.update(row.id, gone
    ? { status, failure_reason: reason, drop_to: null }
    : { status: 'removing', drop_to: status, failure_reason: reason, recall_bot_id: row.recall_bot_id ?? bots[0] ?? null });
  return gone;
}

/** Take every bot not yet on a call off a seat or a workspace, for an off switch or a lapsed plan. */
export async function removeBooked({ store, client, workspaceId, userId = null, reason = 'turned_off' }) {
  const rows = await store.booked(workspaceId, { userId });
  for (const row of rows) await dropBot({ store, client, row, status: 'cancelled', reason });
  return rows.length;
}

/** An `unconfirmed` create either reached Recall or it didn't: its metadata says which. */
async function reconcile({ store, client, row }) {
  if (!await store.claim(row)) return;
  const [bot, ...extra] = await client.findBots(row.id);
  if (bot) {
    for (const other of extra) await removeBot(client, other.id);
    await store.moveFrom(row.id, LAUNCHING, { status: 'scheduled', recall_bot_id: bot.id, failure_reason: null });
    return;
  }
  if (!await store.moveFrom(row.id, LAUNCHING, { status: 'scheduling' })) return;
  if (Date.parse(row.start_at) > Date.now()) {
    const adHoc = Date.parse(row.start_at) - Date.now() < SCHEDULE_LEAD_MS;
    await launchBot({ store, client, row, joinAt: adHoc ? null : row.start_at });
  } else {
    await store.moveFrom(row.id, LAUNCHING, { status: 'failed', failure_reason: 'recall_create_unconfirmed' });
  }
}

/** Recall's short failure codes in words, for the failure a rep reads. */
const FAILURE_LABEL = {
  timeout_exceeded_waiting_room: 'Not admitted',
  bot_kicked_from_waiting_room: 'Not admitted',
  bot_kicked_from_call: 'Removed from the call',
  meeting_requires_sign_in: 'Needs sign-in',
  google_meet_bot_blocked: 'Blocked by Google Meet',
  zoom_obf_user_not_in_meeting: 'Rep not on the call',
  zoom_anonymous_join_not_allowed: 'Needs Zoom sign-in',
  recording_permission_denied: 'Recording refused',
  no_recording: 'Nothing recorded',
};
export function failureLabel(code) {
  return FAILURE_LABEL[code] ?? 'Missed';
}

/** One event already on a row: follow a moved call. Same call, same bot where Recall allows it. */
async function followEvent({ store, client, row, event, now }) {
  const startMs = Date.parse(event.start);
  const moved = Date.parse(row.start_at) !== startMs;
  const relinked = row.meeting_url !== event.meetingUrl;
  if ((!moved && !relinked) || !NOT_JOINED.has(row.status) || row.status === 'unconfirmed') return 'unchanged';

  const lead = (t) => t - now >= SCHEDULE_LEAD_MS;
  if (!relinked && row.recall_bot_id && lead(startMs) && lead(Date.parse(row.start_at))) {
    await client.updateBot(row.recall_bot_id, { join_at: event.start });
    await store.update(row.id, { start_at: event.start, title: event.summary });
    return 'moved';
  }
  // Never two bots: a first one that won't go keeps the row as it is, and the next scan tries again.
  if (!await store.claim(row)) return 'unchanged';
  if (row.recall_bot_id && !await removeBot(client, row.recall_bot_id)) return 'unchanged';
  await store.update(row.id, { start_at: event.start, meeting_url: event.meetingUrl, title: event.summary, recall_bot_id: null, status: 'scheduling' });
  await launchBot({
    store, client, row: { ...row, meeting_url: event.meetingUrl, start_at: event.start },
    joinAt: lead(startMs) ? event.start : null,
  });
  return 'replaced';
}

/**
 * Reconcile one seat's calendar scan with its bots (GET-1095). `events` are normalized events with
 * `externalCount`; `cancelledIds` the ids Google says are gone. Respects the opt-in: nothing happens
 * unless the workspace is on and the seat hasn't opted out, and a scan that finds either switched off
 * takes the booked bots with it. `planAllowed` false does the same. Returns counts by outcome.
 */
export async function scheduleBots({ store, client, workspaceId, userId, events, cancelledIds = [], planAllowed = true, now = Date.now() }) {
  const out = { booked: 0, moved: 0, removed: 0, skipped: {} };
  const skip = (why) => { out.skipped[why] = (out.skipped[why] || 0) + 1; };

  // Cancelled comes before the opt-in: a bot already booked must not join a call that's gone.
  // Only the owner's calendar speaks for the row: a colleague taken off the invite sees `cancelled` too.
  for (const id of cancelledIds) {
    const row = await store.byEvent(workspaceId, id);
    if (row && NOT_JOINED.has(row.status) && (!row.owner_user_id || row.owner_user_id === userId)) {
      await dropBot({ store, client, row, status: 'cancelled' });
      out.removed++;
    }
  }
  for (const row of await store.removals(workspaceId)) {
    await dropBot({ store, client, row, status: row.drop_to ?? 'cancelled', reason: row.failure_reason });
  }

  if (!planAllowed) {
    out.removed += await removeBooked({ store, client, workspaceId, reason: 'plan' });
    skip('plan');
    return out;
  }
  const { enabled, optedOut } = await store.settings(workspaceId);
  if (!enabled) {
    out.removed += await removeBooked({ store, client, workspaceId });
    skip('workspace_off');
    return out;
  }
  if (!userId) { skip('seat_off'); return out; }
  if (optedOut.includes(userId)) {
    out.removed += await removeBooked({ store, client, workspaceId, userId });
    skip('seat_off');
    return out;
  }

  for (const row of await store.unconfirmed(workspaceId)) await reconcile({ store, client, row }).catch(() => {});

  const hasNoteTaker = await store.hasNoteTaker(workspaceId, userId);
  for (const event of events) {
    try {
      const verdict = botDecision(event, { externalCount: event.externalCount, now });
      let row = await store.byEvent(workspaceId, event.id);
      // Cancelled isn't a ruling on the call, unlike a skip: back on, or back on the calendar, it books again.
      if (row?.status === 'cancelled' && verdict.book) row = null;
      if (row) {
        // A call that no longer qualifies loses its bot: the rep declined, or the link came off.
        if (!verdict.book && NOT_JOINED.has(row.status) && row.owner_user_id === userId
            && (verdict.reason === 'declined' || verdict.reason === 'no_link')) {
          await dropBot({ store, client, row, status: 'cancelled' });
          out.removed++;
          continue;
        }
        if (verdict.book || verdict.reason === 'too_far_ahead') {
          const moved = await followEvent({ store, client, row, event, now });
          if (moved !== 'unchanged') out.moved++;
        }
        continue;
      }
      if (!verdict.book) { skip(verdict.reason); continue; }
      if (hasNoteTaker) { skip('has_note_taker'); continue; }

      const intent = await store.insertIntent({
        workspace_id: workspaceId, owner_user_id: userId, origin: 'calendar', calendar_event_id: event.id,
        title: event.summary, meeting_url: event.meetingUrl, start_at: event.start,
        organizer_email: event.organizerEmail ?? null, attendees: event.attendeesForBot ?? [],
      });
      if (!intent) { skip('already_planned'); continue; }
      const sent = await launchBot({ store, client, row: intent, joinAt: verdict.adHoc ? null : event.start });
      if (sent.ok) out.booked++;
      else skip(sent.ambiguous ? 'unconfirmed' : 'recall_refused');
    } catch (e) {
      skip('error');
      console.warn(`[MEETING_BOT] event failed: ${clip(e?.message, 120)}`);
    }
  }
  return out;
}

/** A bot sent to a pasted link: the admin's test path, through the same row and the same client. */
export async function sendBotToLink({ store, client, workspaceId, userId, meetingUrl, title = null, now = Date.now() }) {
  const intent = await store.insertIntent({
    workspace_id: workspaceId, owner_user_id: userId, origin: 'manual', title: title || 'Test call',
    meeting_url: meetingUrl, start_at: new Date(now).toISOString(),
  });
  if (!intent) return { ok: false, error: 'already_sent' };
  const sent = await launchBot({ store, client, row: intent, joinAt: null });
  return { ...sent, id: intent.id };
}

/** Skip one call. The row stays, so the next scan doesn't book it again. */
export async function skipCall({ store, client, row }) {
  if (!NOT_JOINED.has(row.status)) return false;
  await dropBot({ store, client, row, status: 'skipped' });
  return true;
}

/**
 * Recall's transcript file as lines and speakers. Pure.
 * [{ participant: { name, is_host }, words: [{ text, start_timestamp: { relative }, end_timestamp }] }]
 * -> { text, speakerNames, durationMinutes }
 */
export function transcriptLines(segments) {
  const lines = [];
  const names = new Set();
  for (const seg of Array.isArray(segments) ? segments : []) {
    const name = String(seg?.participant?.name ?? '').trim();
    const said = (seg?.words ?? []).map(w => String(w?.text ?? '').trim()).filter(Boolean).join(' ');
    if (!said) continue;
    if (name) names.add(name);
    const line = name ? `${name}: ${said}` : said;
    // Recall splits one speaker's turn across segments: read as one turn.
    const last = lines[lines.length - 1];
    if (name && last?.startsWith(`${name}: `)) lines[lines.length - 1] = `${last} ${said}`;
    else lines.push(line);
  }
  return { text: lines.join('\n').slice(0, 100_000) || null, speakerNames: [...names] };
}

/** Whole minutes between Recall's recording stamps, or null. */
export function recordingMinutes(recording) {
  const ms = Date.parse(recording?.completed_at ?? '') - Date.parse(recording?.started_at ?? '');
  return Number.isFinite(ms) && ms > 0 ? Math.max(1, Math.round(ms / 60_000)) : null;
}
