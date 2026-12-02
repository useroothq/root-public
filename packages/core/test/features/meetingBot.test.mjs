// The meeting bot's decisions, with a fake Recall and an in-memory row store (GET-1092, GET-1095).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  recallConfig, recallClient, RecallAmbiguousError, botRequest, botDecision, isMeetingUrl, retryDelay, botConfig, BOT_DEFAULTS,
  scheduleBots, sendBotToLink, skipCall, launchBot, statusMayMove, statusForBotEvent, transcriptLines,
  recordingMinutes, removeBooked, removeBot, RecallRequestError, botPlanAllowed,
  botRecordingCredits, botRecordingCreditRows, MEETING_BOT_CREDITS_PER_HOUR,
} from '../../dist/features/meetingBot.mjs';

const NOW = Date.parse('2026-11-02T10:00:00Z');
const inHours = (h) => new Date(NOW + h * 3_600_000).toISOString();
const event = (over = {}) => ({
  id: 'evt1', summary: 'Harborline intro', status: 'confirmed', start: inHours(24), allDay: false,
  attendees: [{ email: 'rep@ours.example', self: true }, { email: 'corin@harborline.example' }],
  organizerEmail: 'rep@ours.example', meetingUrl: 'https://meet.google.com/abc-defg-hij', externalCount: 1,
  attendeesForBot: [{ email: 'corin@harborline.example', external: true }], ...over,
});

function fakeStore({ enabled = true, optedOut = [], noteTaker = false } = {}) {
  const rows = [];
  return {
    rows,
    settings: async () => ({ enabled, optedOut }),
    hasNoteTaker: async () => noteTaker,
    byEvent: async (_w, id) => [...rows].reverse().find(r => r.calendar_event_id === id) ?? null,
    insertIntent: async (row) => {
      const gone = new Set(['cancelled', 'skipped', 'failed']);
      if (rows.some(r => !gone.has(r.status) && r.start_at === row.start_at && r.meeting_url === row.meeting_url)) return null;
      const r = { id: `row${rows.length + 1}`, status: 'scheduling', ...row };
      rows.push(r);
      return r;
    },
    update: async (id, patch) => { Object.assign(rows.find(r => r.id === id), patch); },
    unconfirmed: async () => rows.filter(r => r.status === 'unconfirmed'),
    moveFrom: async (id, from, patch) => {
      const r = rows.find(x => x.id === id);
      if (!from.includes(r.status)) return false;
      Object.assign(r, patch);
      return true;
    },
    claim: async () => true,
    removals: async () => rows.filter(r => r.status === 'removing'),
    booked: async (_w, { userId = null } = {}) =>
      rows.filter(r => ['scheduling', 'unconfirmed', 'scheduled'].includes(r.status) && (!userId || r.owner_user_id === userId)),
  };
}

function fakeClient() {
  const calls = [];
  return {
    calls,
    createBot: async (b) => { calls.push(['create', b]); return { id: `bot${calls.length}` }; },
    updateBot: async (id, b) => { calls.push(['update', id, b]); return {}; },
    deleteBot: async (id) => { calls.push(['delete', id]); return null; },
    findBots: async () => [],
    leaveCall: async (id) => { calls.push(['leave', id]); return null; },
  };
}
const refused = (status) => new RecallRequestError(`recall_${status}`, status);
const run = (store, client, events, extra = {}) =>
  scheduleBots({ store, client, workspaceId: 'w1', userId: 'u1', events, now: NOW, ...extra });

test('the bot is off until both Recall settings are present and the region is real', () => {
  assert.equal(recallConfig({}), null);
  assert.equal(recallConfig({ RECALL_API_KEY: 'k' }), null);
  assert.equal(recallConfig({ RECALL_API_KEY: 'k', RECALL_REGION: 'mars-1' }), null);
  assert.deepEqual(recallConfig({ RECALL_API_KEY: 'k', RECALL_REGION: 'us-east-1' }), { region: 'us-east-1', apiKey: 'k' });
});

test('a future customer call with a link gets one bot, booked for its start', async () => {
  const store = fakeStore(), client = fakeClient();
  const out = await run(store, client, [event()]);
  assert.equal(out.booked, 1);
  const body = client.calls[0][1];
  assert.equal(body.join_at, event().start);
  assert.equal(body.bot_name, 'Root Notetaker');
  assert.equal(body.recording_config.retention.hours, 168);
  assert.equal(store.rows[0].status, 'scheduled');
  assert.equal(store.rows[0].recall_bot_id, 'bot1');
});

for (const [name, over, reason] of [
  ['past', { start: inHours(-1) }, 'past'],
  ['no link', { meetingUrl: null }, 'no_link'],
  ['all day', { allDay: true }, 'all_day'],
  ['no outside attendees', { externalCount: 0 }, 'no_external_attendees'],
  ['a call the rep declined', { attendees: [{ email: 'rep@ours.example', self: true, responseStatus: 'declined' }] }, 'declined'],
  ['too far ahead', { start: inHours(24 * 20) }, 'too_far_ahead'],
]) {
  test(`no bot: ${name}`, async () => {
    const store = fakeStore(), client = fakeClient();
    const out = await run(store, client, [event(over)]);
    assert.equal(out.skipped[reason], 1);
    assert.equal(client.calls.length, 0);
  });
}

test('off by default: a workspace that has not turned it on gets nothing', async () => {
  const store = fakeStore({ enabled: false }), client = fakeClient();
  await run(store, client, [event()]);
  assert.equal(client.calls.length, 0);
});

test('a seat that opted out gets nothing; a teammate on the same workspace still does', async () => {
  const store = fakeStore({ optedOut: ['u1'] }), client = fakeClient();
  await run(store, client, [event()]);
  assert.equal(client.calls.length, 0);
  await run(store, client, [event()], { userId: 'u2' });
  assert.equal(client.calls.length, 1);
});

test('a seat with its own note-taker is left alone', async () => {
  const store = fakeStore({ noteTaker: true }), client = fakeClient();
  const out = await run(store, client, [event()]);
  assert.equal(out.skipped.has_note_taker, 1);
  assert.equal(client.calls.length, 0);
});

test('two reps on one call get one bot, even when Google gives each a different event id', async () => {
  const store = fakeStore(), client = fakeClient();
  await run(store, client, [event()]);
  await run(store, client, [event()], { userId: 'u2' });
  const out = await run(store, client, [event({ id: 'evt2' })], { userId: 'u2' });
  assert.equal(out.skipped.already_planned, 1);
  assert.equal(client.calls.filter(c => c[0] === 'create').length, 1);
});

test('a rescan of an unchanged call changes nothing', async () => {
  const store = fakeStore(), client = fakeClient();
  await run(store, client, [event()]);
  await run(store, client, [event()]);
  assert.equal(client.calls.length, 1);
});

test('a moved call moves its bot', async () => {
  const store = fakeStore(), client = fakeClient();
  await run(store, client, [event()]);
  const out = await run(store, client, [event({ start: inHours(48) })]);
  assert.equal(out.moved, 1);
  assert.deepEqual(client.calls[1], ['update', 'bot1', { join_at: inHours(48) }]);
  assert.equal(store.rows[0].start_at, inHours(48));
});

test('a call moved to minutes from now gets a fresh ad-hoc bot: Recall refuses to update inside the window', async () => {
  const store = fakeStore(), client = fakeClient();
  await run(store, client, [event()]);
  await run(store, client, [event({ start: new Date(NOW + 5 * 60_000).toISOString() })]);
  assert.deepEqual(client.calls.map(c => c[0]), ['create', 'delete', 'create']);
  assert.equal(client.calls[2][1].join_at, undefined);
  assert.equal(store.rows.length, 1);
});

test('a new link replaces the bot', async () => {
  const store = fakeStore(), client = fakeClient();
  await run(store, client, [event()]);
  await run(store, client, [event({ meetingUrl: 'https://zoom.us/j/123' })]);
  assert.deepEqual(client.calls.map(c => c[0]), ['create', 'delete', 'create']);
  assert.equal(client.calls[2][1].meeting_url, 'https://zoom.us/j/123');
});

test('a cancelled call loses its bot, even after the workspace turned the bot off', async () => {
  const store = fakeStore(), client = fakeClient();
  await run(store, client, [event()]);
  const off = { ...store, settings: async () => ({ enabled: false, optedOut: [] }) };
  const out = await run(off, client, [], { cancelledIds: ['evt1'] });
  assert.equal(out.removed, 1);
  assert.deepEqual(client.calls[1], ['delete', 'bot1']);
  assert.equal(store.rows[0].status, 'cancelled');
});

test('a call booked late gets an ad-hoc bot', async () => {
  const store = fakeStore(), client = fakeClient();
  await run(store, client, [event({ start: new Date(NOW + 5 * 60_000).toISOString() })]);
  assert.equal(client.calls[0][1].join_at, undefined);
});

test('a skipped call stays skipped on the next scan', async () => {
  const store = fakeStore(), client = fakeClient();
  await run(store, client, [event()]);
  assert.equal(await skipCall({ store, client, row: store.rows[0] }), true);
  await run(store, client, [event()]);
  assert.equal(store.rows[0].status, 'skipped');
  assert.equal(client.calls.filter(c => c[0] === 'create').length, 1);
});

test('a call already under way cannot be skipped', async () => {
  const store = fakeStore(), client = fakeClient();
  assert.equal(await skipCall({ store, client, row: { id: 'x', status: 'recording' } }), false);
});

test('a lost create is not retried: the row goes unconfirmed, and the next scan finds the bot', async () => {
  const store = fakeStore(), client = fakeClient();
  client.createBot = async () => { throw new RecallAmbiguousError('lost'); };
  await run(store, client, [event()]);
  assert.equal(store.rows[0].status, 'unconfirmed');
  client.findBots = async () => [{ id: 'bot9' }];
  let created = 0;
  client.createBot = async () => { created++; return { id: 'botX' }; };
  await run(store, client, []);
  assert.equal(created, 0);
  assert.equal(store.rows[0].recall_bot_id, 'bot9');
  assert.equal(store.rows[0].status, 'scheduled');
});

test('a lost create that never reached Recall is sent again once the lookup proves it', async () => {
  const store = fakeStore(), client = fakeClient();
  const row = await store.insertIntent({ workspace_id: 'w1', calendar_event_id: 'e', meeting_url: 'https://zoom.us/j/1', start_at: new Date(Date.now() + 86_400_000).toISOString() });
  store.rows[0].status = 'unconfirmed';
  await run(store, client, []);
  assert.equal(client.calls[0][0], 'create');
  assert.equal(store.rows[0].recall_bot_id, 'bot1');
  assert.ok(row);
});

test('a refused create fails the row with its reason', async () => {
  const store = fakeStore(), client = fakeClient();
  client.createBot = async () => { throw new Error('recall_400: bad'); };
  const row = await store.insertIntent({ meeting_url: 'x', start_at: 'y' });
  const out = await launchBot({ store, client, row, joinAt: null });
  assert.equal(out.ok, false);
  assert.equal(store.rows[0].status, 'failed');
});

// ── The client ────────────────────────────────────────────────────────────────

const response = (status, body = {}, headers = {}) => ({
  status, ok: status >= 200 && status < 300,
  headers: { get: (k) => headers[k] ?? null },
  json: async () => body, text: async () => JSON.stringify(body),
});

test('a pasted link goes through the client to Create Bot, with the row saved first', async () => {
  const seen = [];
  const client = recallClient({ region: 'us-east-1', apiKey: 'test-key' }, {
    fetch: async (url, init) => { seen.push({ url, init }); return response(201, { id: 'bot7' }); },
  });
  const store = fakeStore();
  const out = await sendBotToLink({ store, client, workspaceId: 'w1', userId: 'u1', meetingUrl: 'https://meet.google.com/abc-defg-hij', now: NOW });
  assert.equal(out.ok, true);
  assert.equal(seen[0].url, 'https://us-east-1.recall.ai/api/v1/bot/');
  assert.equal(seen[0].init.headers.Authorization, 'Token test-key');
  assert.equal(JSON.parse(seen[0].init.body).join_at, undefined);
  assert.equal(store.rows[0].origin, 'manual');
  assert.equal(store.rows[0].recall_bot_id, 'bot7');
});

test('429 waits for Retry-After; 503 and 507 back off; both then succeed', async () => {
  for (const [status, headers, wait] of [[429, { 'retry-after': '7' }, 7000], [507, {}, null], [503, {}, null]]) {
    const waits = [];
    let n = 0;
    const client = recallClient({ region: 'us-east-1', apiKey: 'k' }, {
      fetch: async () => (n++ === 0 ? response(status, {}, headers) : response(201, { id: 'b' })),
      sleep: async (ms) => { waits.push(ms); },
    });
    assert.equal((await client.createBot({})).id, 'b');
    assert.equal(waits.length, 1);
    if (wait) assert.equal(waits[0], wait);
  }
});

test('a dropped connection on create is ambiguous and is not sent twice', async () => {
  let n = 0;
  const client = recallClient({ region: 'us-east-1', apiKey: 'k' }, { fetch: async () => { n++; throw new Error('reset'); } });
  await assert.rejects(client.createBot({}), RecallAmbiguousError);
  assert.equal(n, 1);
});

test('a 500 on create may have worked, so it is ambiguous too', async () => {
  const client = recallClient({ region: 'us-east-1', apiKey: 'k' }, { fetch: async () => response(500) });
  await assert.rejects(client.createBot({}), RecallAmbiguousError);
});

test('retryDelay caps a long Retry-After and grows without one', () => {
  assert.equal(retryDelay(1, '9999'), 30_000);
  assert.equal(retryDelay(2, null, () => 0), 2_000);
});

// ── Small pure pieces ─────────────────────────────────────────────────────────

// The workspace's bot settings (GET-1161): Settings › Apps › Meeting Bot › Configuration.
test('botConfig keeps what is valid, clamps the timeouts and falls back to the defaults', () => {
  assert.deepEqual(botConfig(undefined), BOT_DEFAULTS);
  const c = botConfig({ bot_name: '  Acme Notes  ', noone_joined_timeout: 5, everyone_left_timeout: 99999, send_notice: false, notice: 'x'.repeat(900), junk: 1 });
  assert.equal(c.bot_name, 'Acme Notes');
  assert.equal(c.noone_joined_timeout, 60, 'at least a minute');
  assert.equal(c.everyone_left_timeout, 3600, 'at most an hour');
  assert.equal(c.send_notice, false);
  assert.equal(c.notice.length, 500, 'Google Meet takes 500 characters');
  assert.equal('junk' in c, false);
  assert.equal(botConfig({ bot_name: '   ' }).bot_name, BOT_DEFAULTS.bot_name, 'a blank name is the default');
});

test('botRequest carries the workspace config: name, leave timeouts, the notice or none', () => {
  const b = botRequest({ intentId: 'r1', workspaceId: 'w1', meetingUrl: 'https://zoom.us/j/1', config: { bot_name: 'Acme Notes', noone_joined_timeout: 600, everyone_left_timeout: 30, waiting_room_timeout: 300, notice: 'Recording for notes.' } });
  assert.equal(b.bot_name, 'Acme Notes');
  assert.deepEqual(b.automatic_leave, { noone_joined_timeout: 600, everyone_left_timeout: { timeout: 30 }, waiting_room_timeout: 300 });
  assert.deepEqual(b.chat, { on_bot_join: { send_to: 'everyone', message: 'Recording for notes.' } });
  assert.equal(botRequest({ intentId: 'r1', workspaceId: 'w1', meetingUrl: 'https://zoom.us/j/1', config: { send_notice: false } }).chat, undefined);
  const plain = botRequest({ intentId: 'r1', workspaceId: 'w1', meetingUrl: 'https://zoom.us/j/1' });
  assert.equal(plain.bot_name, BOT_DEFAULTS.bot_name, 'no config is the defaults');
  assert.equal(plain.chat.on_bot_join.message, BOT_DEFAULTS.notice);
});


test('botRequest has no transcript provider: post-call transcription starts at recording.done', () => {
  const b = botRequest({ intentId: 'r1', workspaceId: 'w1', meetingUrl: 'https://zoom.us/j/1' });
  assert.equal(b.recording_config.transcript, undefined);
  assert.deepEqual(b.metadata, { intent_id: 'r1', workspace_id: 'w1' });
});

test('only Zoom, Meet and Teams links pass the test form', () => {
  assert.ok(isMeetingUrl('https://meet.google.com/abc-defg-hij'));
  assert.ok(isMeetingUrl('https://acme.zoom.us/j/123?pwd=x'));
  assert.ok(isMeetingUrl('https://teams.microsoft.com/l/meetup-join/x'));
  assert.ok(!isMeetingUrl('http://meet.google.com/abc'));
  assert.ok(!isMeetingUrl('https://zoom.us.evil.example/j/1'));
  assert.ok(!isMeetingUrl('not a url'));
});

test('botDecision treats a declined rep and a late booking as such', () => {
  assert.equal(botDecision(event({ start: new Date(NOW + 60_000).toISOString() }), { externalCount: 1, now: NOW }).adHoc, true);
  assert.equal(botDecision(event(), { externalCount: 1, now: NOW }).adHoc, false);
});

test('an end state is final, and a late bot event cannot undo transcribing', () => {
  assert.equal(statusMayMove('done', 'recording'), false);
  assert.equal(statusMayMove('failed', 'done'), false);
  assert.equal(statusMayMove('transcribing', 'processing'), false);
  assert.equal(statusMayMove('transcribing', 'done'), true);
  assert.equal(statusMayMove('joining', 'recording'), true);
  assert.equal(statusForBotEvent('bot.fatal'), 'failed');
  assert.equal(statusForBotEvent('bot.unknown'), null);
});

test('transcriptLines joins words, merges a speaker\'s turn and lists speakers', () => {
  const words = (s) => s.split(' ').map(text => ({ text }));
  const out = transcriptLines([
    { participant: { name: 'Rowan' }, words: words('Hello there') },
    { participant: { name: 'Rowan' }, words: words('how are you') },
    { participant: { name: 'Corin' }, words: words('Good') },
    { participant: { name: 'Corin' }, words: [] },
  ]);
  assert.equal(out.text, 'Rowan: Hello there how are you\nCorin: Good');
  assert.deepEqual(out.speakerNames, ['Rowan', 'Corin']);
  assert.equal(transcriptLines([]).text, null);
});

test('recordingMinutes reads the real length, and refuses nonsense', () => {
  assert.equal(recordingMinutes({ started_at: '2026-11-02T10:00:00Z', completed_at: '2026-11-02T10:47:10Z' }), 47);
  assert.equal(recordingMinutes({ started_at: null, completed_at: null }), null);
  assert.equal(recordingMinutes({ started_at: '2026-11-02T10:00:00Z', completed_at: '2026-11-02T09:00:00Z' }), null);
});

// ── Review findings (GET-1092) ───────────────────────────────────────────────

test('2: a failed delete keeps the row in removing, and the next scan finishes it', async () => {
  const store = fakeStore(), client = fakeClient();
  await run(store, client, [event()]);
  const works = client.deleteBot;
  client.deleteBot = async () => { throw refused(500); };
  await run(store, client, [], { cancelledIds: ['evt1'] });
  assert.equal(store.rows[0].status, 'removing');
  assert.equal(store.rows[0].drop_to, 'cancelled');
  client.deleteBot = works;
  await run(store, client, []);
  assert.equal(store.rows[0].status, 'cancelled');
  assert.equal(store.rows[0].drop_to, null);
});

test('2: a bot already in the call is told to leave instead', async () => {
  const client = fakeClient();
  client.deleteBot = async () => { throw refused(405); };
  assert.equal(await removeBot(client, 'bot1'), true);
  assert.deepEqual(client.calls, [['leave', 'bot1']]);
});

test('2: a bot Recall no longer has counts as gone', async () => {
  const client = fakeClient();
  client.deleteBot = async () => { throw refused(404); };
  assert.equal(await removeBot(client, 'bot1'), true);
});

test('3: skipping a row with no bot id finds the bot by its intent id and removes it', async () => {
  const store = fakeStore(), client = fakeClient();
  const row = await store.insertIntent({ workspace_id: 'w1', meeting_url: 'x', start_at: inHours(5) });
  client.findBots = async (id) => { assert.equal(id, row.id); return [{ id: 'late1' }]; };
  assert.equal(await skipCall({ store, client, row }), true);
  assert.deepEqual(client.calls, [['delete', 'late1']]);
  assert.equal(store.rows[0].status, 'skipped');
});

test('3: a lookup that fails is not proof of no bot: the row stays in removing', async () => {
  const store = fakeStore(), client = fakeClient();
  const row = await store.insertIntent({ workspace_id: 'w1', meeting_url: 'x', start_at: inHours(5) });
  client.findBots = async () => { throw refused(500); };
  await skipCall({ store, client, row });
  assert.equal(store.rows[0].status, 'removing');
});

test('3: a call cancelled while its create is in flight gets the new bot removed', async () => {
  const store = fakeStore(), client = fakeClient();
  const row = await store.insertIntent({ workspace_id: 'w1', meeting_url: 'x', start_at: inHours(5) });
  client.createBot = async () => { store.rows[0].status = 'cancelled'; return { id: 'bot7' }; };
  const out = await launchBot({ store, client, row, joinAt: null });
  assert.equal(out.ok, false);
  assert.equal(store.rows[0].status, 'cancelled');
  assert.equal(store.rows[0].recall_bot_id, 'bot7');
  assert.deepEqual(client.calls, [['delete', 'bot7']]);
});

test('4: turning the workspace off removes its booked bots, and the scan does too', async () => {
  const store = fakeStore(), client = fakeClient();
  await run(store, client, [event()]);
  assert.equal(await removeBooked({ store, client, workspaceId: 'w1' }), 1);
  assert.equal(store.rows[0].status, 'cancelled');
  assert.equal(store.rows[0].failure_reason, 'turned_off');

  const later = fakeStore(), c2 = fakeClient();
  await run(later, c2, [event()]);
  const off = { ...later, settings: async () => ({ enabled: false, optedOut: [] }) };
  await run(off, c2, [event()]);
  assert.equal(later.rows[0].status, 'cancelled');
});

test('4: a seat that opts out loses its own bots, not a teammate\'s', async () => {
  const store = fakeStore(), client = fakeClient();
  await run(store, client, [event()]);
  await run(store, client, [event({ id: 'evt2', start: inHours(30) })], { userId: 'u2' });
  const out = { ...store, settings: async () => ({ enabled: true, optedOut: ['u1'] }) };
  await run(out, client, []);
  assert.equal(store.rows[0].status, 'cancelled');
  assert.equal(store.rows[1].status, 'scheduled');
});

test('4: turning it back on books the call again', async () => {
  const store = fakeStore(), client = fakeClient();
  await run(store, client, [event()]);
  await removeBooked({ store, client, workspaceId: 'w1' });
  await run(store, client, [event()]);
  assert.equal(store.rows.length, 2);
  assert.equal(store.rows[1].status, 'scheduled');
});

test('5: a workspace off Custom books nothing and loses its booked bots', async () => {
  const store = fakeStore(), client = fakeClient();
  await run(store, client, [event()]);
  const out = await run(store, client, [event({ id: 'evt2', start: inHours(30) })], { planAllowed: false });
  assert.equal(out.skipped.plan, 1);
  assert.equal(store.rows.length, 1);
  assert.equal(store.rows[0].status, 'cancelled');
});

test('5: the plan rule: every live paid plan, comp and operators; not Free or the no-card trial', () => {
  const now = NOW;
  const yes = [{ plan_id: 'custom', status: 'active' }, { plan_id: 'enterprise', status: 'active' }, { plan_id: 'custom', status: 'incomplete', is_comp: true },
    { plan_id: 'api', status: 'active', stripe_subscription_id: 'sub_1' }, { plan_id: 'starter', status: 'active' },
    { plan_id: 'level_1', status: 'active' }, { plan_id: 'white_glove', status: 'active' }];
  for (const s of yes) assert.equal(botPlanAllowed(s, { now }), true, JSON.stringify(s));
  const trial = { plan_id: 'api', status: 'trialing', trial_ends_at: new Date(now + 5 * 86_400_000).toISOString() };
  const no = [null, { plan_id: 'free', status: 'active' }, trial, { plan_id: 'trial', status: 'trialing', trial_ends_at: trial.trial_ends_at }, { plan_id: 'api', status: 'canceled' }, { plan_id: 'custom', status: 'canceled' }];
  for (const s of no) assert.equal(botPlanAllowed(s, { now }), false);
  assert.equal(botPlanAllowed(null, { operator: true }), true);
  const late = { plan_id: 'custom', status: 'past_due', past_due_since: new Date(now - 8 * 86_400_000).toISOString() };
  const grace = { plan_id: 'custom', status: 'past_due', past_due_since: new Date(now - 86_400_000).toISOString() };
  assert.equal(botPlanAllowed(late, { now }), false);
  assert.equal(botPlanAllowed(grace, { now }), true);
});

test('7: a late move does not launch a second bot until the first is confirmed gone', async () => {
  const store = fakeStore(), client = fakeClient();
  await run(store, client, [event()]);
  const works = client.deleteBot;
  client.deleteBot = async () => { throw refused(500); };
  const soon = new Date(NOW + 5 * 60_000).toISOString();
  await run(store, client, [event({ start: soon })]);
  assert.equal(client.calls.filter(c => c[0] === 'create').length, 1);
  assert.equal(store.rows[0].recall_bot_id, 'bot1');
  client.deleteBot = works;
  await run(store, client, [event({ start: soon })]);
  assert.equal(client.calls.filter(c => c[0] === 'create').length, 2);
});

test('8: a bot created but not saved goes unconfirmed, never failed', async () => {
  const store = fakeStore(), client = fakeClient();
  const row = await store.insertIntent({ workspace_id: 'w1', meeting_url: 'x', start_at: inHours(5) });
  const moveFrom = store.moveFrom;
  let first = true;
  store.moveFrom = async (...a) => { if (first) { first = false; throw new Error('db down'); } return moveFrom(...a); };
  const out = await launchBot({ store, client, row, joinAt: null });
  assert.equal(out.ambiguous, true);
  assert.equal(store.rows[0].status, 'unconfirmed');
});

test('8: a create answered with something unreadable is ambiguous', async () => {
  const fetch = async () => ({ status: 201, ok: true, headers: { get: () => null }, json: async () => { throw new SyntaxError('bad'); } });
  const client = recallClient({ region: 'us-east-1', apiKey: 'k' }, { fetch, sleep: async () => {} });
  await assert.rejects(client.createBot({}), RecallAmbiguousError);
  const store = fakeStore();
  const row = await store.insertIntent({ meeting_url: 'x', start_at: 'y' });
  await launchBot({ store, client: { createBot: async () => ({}) }, row, joinAt: null });
  assert.equal(store.rows[0].status, 'unconfirmed');
});

test('9: a cancelled row does not stop a recreated event with the same time and link', async () => {
  const store = fakeStore(), client = fakeClient();
  await run(store, client, [event()]);
  await run(store, client, [], { cancelledIds: ['evt1'] });
  const out = await run(store, client, [event({ id: 'evt-new' })]);
  assert.equal(out.booked, 1);
});

test('11: overlapping scans: the one that loses the claim leaves the row alone', async () => {
  const store = fakeStore(), client = fakeClient();
  await store.insertIntent({ workspace_id: 'w1', calendar_event_id: 'e', meeting_url: 'https://zoom.us/j/1', start_at: inHours(5) });
  store.rows[0].status = 'unconfirmed';
  store.claim = async () => false;
  await run(store, client, []);
  assert.equal(client.calls.length, 0);
});

test('12: a colleague\'s calendar saying cancelled leaves the owner\'s bot alone', async () => {
  const store = fakeStore(), client = fakeClient();
  await run(store, client, [event()]);
  const out = await run(store, client, [], { cancelledIds: ['evt1'], userId: 'u2' });
  assert.equal(out.removed, 0);
  assert.equal(store.rows[0].status, 'scheduled');
});

test('16: an outsider\'s invite the rep has not accepted gets no bot', () => {
  const invite = (status) => event({
    organizerEmail: 'someone@outside.example', organizerIsOurs: false,
    attendees: [{ email: 'rep@ours.example', self: true, responseStatus: status }, { email: 'someone@outside.example', organizer: true }],
  });
  assert.deepEqual(botDecision(invite('needsAction'), { externalCount: 1, now: NOW }), { book: false, reason: 'not_accepted' });
  assert.equal(botDecision(invite('accepted'), { externalCount: 1, now: NOW }).book, true);
  assert.equal(botDecision(invite('tentative'), { externalCount: 1, now: NOW }).book, true);
});

test('16: a call a teammate organised books without the rep answering', () => {
  const e = event({ organizerEmail: 'lead@ours.example', organizerIsOurs: true,
    attendees: [{ email: 'rep@ours.example', self: true, responseStatus: 'needsAction' }] });
  assert.equal(botDecision(e, { externalCount: 1, now: NOW }).book, true);
});

test('GET-1164: a recorded hour is 15 credits, rounded up per call; nothing recorded is nothing', async () => {
  assert.equal(MEETING_BOT_CREDITS_PER_HOUR, 15);
  assert.equal(botRecordingCredits(60), 15);
  assert.equal(botRecordingCredits(30), 8);
  assert.equal(botRecordingCredits(1), 1);
  assert.equal(botRecordingCredits(0), 0);
  assert.equal(botRecordingCredits(null), 0);
  const asked = [];
  const rows = [{ start_at: '2026-11-03T10:00:00Z', duration_minutes: 60 }, { start_at: '2026-11-04T10:00:00Z', duration_minutes: null }];
  const db = {
    from(table) {
      const q = {
        select: () => q, eq: () => q, gte: () => q, lt: () => q, order: () => q,
        in: (col, list) => { asked.push([table, col, list]); return q; },
        range: async () => ({ data: rows, error: null }),
      };
      return q;
    },
  };
  assert.deepEqual(await botRecordingCreditRows(db, 'ws', '2026-11-01T00:00:00Z'), [{ at: '2026-11-03T10:00:00Z', credits: 15 }]);
  assert.deepEqual(asked, [['meeting_recordings', 'status', ['done', 'transcribing']]]);
  const broken = { from() { const q = { select: () => q, eq: () => q, gte: () => q, in: () => q, order: () => q, range: async () => ({ data: null, error: { message: 'no table' } }) }; return q; } };
  assert.deepEqual(await botRecordingCreditRows(broken, 'ws', '2026-11-01T00:00:00Z'), []);
});
