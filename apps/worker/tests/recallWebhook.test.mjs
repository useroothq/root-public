// The meeting bot's webhook and its pipeline, with fakes for Recall and the database (GET-1092).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { verifyRecallSignature, handleRecallEvent, reprocessRecall, handleRecall } from '../src/webhooks/handlers/recall.mjs';
import { eventsForBots } from '../src/workers/meetingBots.mjs';
import { NOTE_TAKER_SOURCES, sameMeetingAlreadyLogged } from '../src/utils/resolveMeeting.mjs';
import { readCredits, meetingMinutes } from '../src/workers/readLedger.mjs';

const SECRET = `whsec_${Buffer.from('test-signing-secret').toString('base64')}`;
const NOW = 1_800_000_000_000;
function sign(body, ts = Math.floor(NOW / 1000), id = 'msg_1') {
  const key = Buffer.from(SECRET.slice(6), 'base64');
  const sig = crypto.createHmac('sha256', key).update(`${id}.${ts}.${body}`).digest('base64');
  return { id, ts: String(ts), header: `v1,${sig}` };
}

test('a correct signature passes, on the raw bytes', () => {
  const body = Buffer.from('{"event":"bot.done"}');
  const s = sign(body);
  assert.equal(verifyRecallSignature(SECRET, body, s.id, s.ts, s.header, NOW), true);
  assert.equal(verifyRecallSignature(SECRET, body, s.id, s.ts, `v1,zzz ${s.header}`, NOW), true);
});

test('a bad signature, a changed body and a missing part all fail closed', () => {
  const body = Buffer.from('{"event":"bot.done"}');
  const s = sign(body);
  assert.equal(verifyRecallSignature(SECRET, body, s.id, s.ts, 'v1,AAAA', NOW), false);
  assert.equal(verifyRecallSignature(SECRET, Buffer.from('{"event":"bot.fatal"}'), s.id, s.ts, s.header, NOW), false);
  assert.equal(verifyRecallSignature(SECRET, body, s.id, s.ts, undefined, NOW), false);
  assert.equal(verifyRecallSignature('', body, s.id, s.ts, s.header, NOW), false);
  assert.equal(verifyRecallSignature(SECRET, body, s.id, s.ts, s.header.replace('v1', 'v2'), NOW), false);
});

test('an old timestamp fails, whichever way it is off', () => {
  const body = Buffer.from('{}');
  for (const off of [-3600, 3600]) {
    const s = sign(body, Math.floor(NOW / 1000) + off);
    assert.equal(verifyRecallSignature(SECRET, body, s.id, s.ts, s.header, NOW), false);
  }
});

test('the route rejects an unsigned delivery before touching anything', async () => {
  const res = { code: 200, status(c) { this.code = c; return this; }, json(b) { this.body = b; return this; } };
  await handleRecall({ rawBody: Buffer.from('{}'), headers: {}, body: {} }, res, { secret: SECRET });
  assert.equal(res.code, 401);
});

// An in-memory meeting_recordings good enough for the handler's own queries.
function fakeDb(row) {
  const db = {
    row,
    from() {
      const q = { filters: {}, nulls: [], patch: null };
      const api = {
        select: () => api, eq: (k, v) => { q.filters[k] = v; return api; },
        is: (k) => { q.nulls.push(k); return api; },
        lt: (k, v) => { q.before = [k, v]; return api; },
        update: (p) => { q.patch = p; return api; }, insert: async () => ({}),
        maybeSingle: async () => ({ data: match() ? db.row : null }),
        then: (ok) => ok(run()),
      };
      const match = () => Object.entries(q.filters).every(([k, v]) => db.row[k] === v) && q.nulls.every(k => db.row[k] == null)
        && (!q.before || (db.row[q.before[0]] != null && db.row[q.before[0]] < q.before[1]));
      const run = () => {
        if (!q.patch) return { data: match() ? [db.row] : [] };
        if (!match()) return { data: [] };
        Object.assign(db.row, q.patch);
        return { data: [{ id: db.row.id }] };
      };
      return api;
    },
  };
  return db;
}
test('a database failure is not an unknown bot: the event throws, so it is delivered again', async () => {
  const chain = { select: () => chain, eq: () => chain, maybeSingle: async () => ({ data: null, error: { message: 'down' } }) };
  await assert.rejects(handleRecallEvent({ from: () => chain }, 'w1', { event: 'bot.done', data: { bot: { id: 'b' } } }, { client: {}, deps: {} }));
});

const baseRow = (over = {}) => ({
  id: 'r1', workspace_id: 'w1', recall_bot_id: 'bot1', status: 'scheduled', title: 'Harborline intro',
  start_at: '2026-11-02T10:00:00.000Z', owner_user_id: 'u1', organizer_email: 'rep@ours.example',
  attendees: [{ email: 'corin@harborline.example', name: 'Corin', external: true }, { email: 'rep@ours.example', external: false }],
  recall_recording_id: null, processed_at: null, ...over,
});

function fakeDeps({ contacts = [{ id: 'c1', company_id: 'co1', first_name: 'Corin', last_name: 'Ashdale' }], duplicate = false, internal = false } = {}) {
  const calls = { extract: [], activity: [], second: [], score: [], docs: [], log: [], internalSummary: [] };
  return {
    calls,
    resolveMeetingContacts: async () => contacts,
    sameMeetingAlreadyLogged: async () => duplicate,
    recordSecondRecording: async (_s, _w, a) => { calls.second.push(a); },
    logActivity: async (_s, a) => { calls.activity.push(a); return { id: 'a1' }; },
    isEntityInternal: async () => internal,
    attributeRelationship: async () => {},
    saveDocument: async (_s, _w, d) => { calls.docs.push(d); },
    normalizeMeeting: () => ({ dedupKey: 'k', title: 't', markdown: 'm' }),
    writeEvidenceFile: async () => {},
    extractMeetingSignals: async (a) => { calls.extract.push(a); },
    summarizeInternalMeeting: async (a) => { calls.internalSummary.push(a); },
    scoreCall: async (a) => { calls.score.push(a); },
    logSysEvent: async (_s, a) => { calls.log.push(a); },
  };
}
const fakeRecall = (over = {}) => ({
  created: [], left: [], purged: [], deleted: [],
  async createTranscript(id) { this.created.push(id); return {}; },
  async getRecording() {
    return {
      started_at: '2026-11-02T10:01:00Z', completed_at: '2026-11-02T10:48:00Z',
      media_shortcuts: this.noTranscriptYet ? {} : { transcript: { data: { download_url: 'https://files.example/t.json' } } },
    };
  },
  async deleteBot(id) { this.deleted.push(id); return null; },
  async leaveCall(id) { this.left.push(id); return null; },
  async deleteBotMedia(id) { this.purged.push(id); return null; },
  async getBot() { return { recordings: [{ id: 'rec1' }] }; },
  ...over,
});
const words = (s) => s.split(' ').map(text => ({ text }));
const transcriptFile = [
  { participant: { name: 'Rowan' }, words: words('Thanks for joining '.repeat(30)) },
  { participant: { name: 'Corin' }, words: words('We are comparing vendors this quarter') },
];
const fetchTranscript = async (url, init) => {
  assert.equal(init?.headers?.Authorization, undefined);
  return { ok: true, json: async () => transcriptFile };
};
const evt = (event, data = {}) => ({ event, data: { bot: { id: 'bot1' }, data: { code: 'x', sub_code: null }, ...data } });

test('a bot event moves the row; a late one does not undo it', async () => {
  const db = fakeDb(baseRow());
  const opts = { client: fakeRecall(), deps: fakeDeps() };
  await handleRecallEvent(db, 'w1', evt('bot.in_call_recording'), opts);
  assert.equal(db.row.status, 'recording');
  db.row.status = 'transcribing';
  await handleRecallEvent(db, 'w1', evt('bot.call_ended'), opts);
  assert.equal(db.row.status, 'transcribing');
});

test('a bot in another workspace is not found, even with its id', async () => {
  const db = fakeDb(baseRow());
  assert.deepEqual(await handleRecallEvent(db, 'w2', evt('bot.fatal'), { client: fakeRecall(), deps: fakeDeps() }), { ignored: 'unknown_bot' });
  assert.equal(db.row.status, 'scheduled');
});

test('a failed bot says why, and the feed gets one line', async () => {
  const db = fakeDb(baseRow());
  const deps = fakeDeps();
  await handleRecallEvent(db, 'w1', evt('bot.fatal', { data: { sub_code: 'timeout_exceeded_waiting_room' } }), { client: fakeRecall(), deps });
  assert.equal(db.row.status, 'failed');
  assert.equal(db.row.failure_reason, 'timeout_exceeded_waiting_room');
  assert.match(deps.calls.log[0].summary, /Not admitted/);
});

test('recording.done asks for one transcript, even when delivered twice', async () => {
  const db = fakeDb(baseRow());
  const client = fakeRecall({ noTranscriptYet: true });
  const e = evt('recording.done', { recording: { id: 'rec1' } });
  await handleRecallEvent(db, 'w1', e, { client, deps: fakeDeps() });
  await handleRecallEvent(db, 'w1', e, { client, deps: fakeDeps() });
  assert.deepEqual(client.created, ['rec1']);
  assert.equal(db.row.status, 'transcribing');
});

test('transcript.done runs the pipeline once, however often it is replayed', async () => {
  const db = fakeDb(baseRow({ status: 'transcribing', recall_recording_id: 'rec1' }));
  const deps = fakeDeps();
  const e = evt('transcript.done', { recording: { id: 'rec1' } });
  const opts = { client: fakeRecall(), deps, fetch: fetchTranscript };
  await handleRecallEvent(db, 'w1', e, opts);
  assert.deepEqual(await handleRecallEvent(db, 'w1', e, opts), { replay: true });
  assert.equal(deps.calls.extract.length, 1);
  assert.equal(deps.calls.score.length, 1);
  assert.equal(db.row.status, 'done');
  assert.equal(db.row.duration_minutes, 47);
  const x = deps.calls.extract[0];
  assert.equal(x.sourceRef, 'source://recall/bot1');
  assert.equal(x.source, 'recall');
  assert.match(x.summary, /Corin: We are comparing vendors/);
  assert.equal(deps.calls.activity[0].rawData.duration_minutes, 47);
  assert.equal(deps.calls.activity[0].externalId, 'recall_bot1_c1');
  assert.equal(deps.calls.docs[0].meta.source_ref, 'source://recall/bot1');
});

test('a failed download lets the retry run: the claim is released', async () => {
  const db = fakeDb(baseRow({ status: 'transcribing', recall_recording_id: 'rec1' }));
  const deps = fakeDeps();
  const e = evt('transcript.done', { recording: { id: 'rec1' } });
  await assert.rejects(handleRecallEvent(db, 'w1', e, { client: fakeRecall(), deps, fetch: async () => ({ ok: false, status: 500 }) }));
  assert.equal(db.row.processed_at, null);
  await handleRecallEvent(db, 'w1', e, { client: fakeRecall(), deps, fetch: fetchTranscript });
  assert.equal(deps.calls.extract.length, 1);
});

test('an unset Recall leaves the worker inert', async () => {
  const before = process.env.RECALL_API_KEY;
  delete process.env.RECALL_API_KEY;
  assert.deepEqual(await handleRecallEvent(fakeDb(baseRow()), 'w1', evt('bot.fatal')), { ignored: 'not_configured' });
  if (before) process.env.RECALL_API_KEY = before;
});

const ingest = (deps, db, row) => reprocessRecall(db, 'w1', {
  row, text: 'Corin: We are comparing vendors this quarter', speakerNames: ['Corin'], minutes: 30, occurredAt: row.start_at,
}, deps);

test('a call Fathom already logged is added to it and not extracted twice', async () => {
  const row = baseRow();
  const deps = fakeDeps({ duplicate: true });
  assert.deepEqual(await ingest(deps, fakeDb(row), row), { logged: 0, deduped: true });
  assert.equal(deps.calls.extract.length, 0);
  assert.equal(deps.calls.activity.length, 0);
  assert.equal(deps.calls.second.length, 1);
  assert.equal(deps.calls.second[0].source, 'recall');
});

test('recall counts as a note-taker: a Fathom row on the same contact is the same meeting', async () => {
  assert.ok(NOTE_TAKER_SOURCES.has('recall'));
  const chain = { select: () => chain, eq: () => chain, in: () => chain, gte: () => chain, lte: () => chain,
    limit: async () => ({ data: [{ external_id: 'fathom_9_c1', source: 'fathom' }] }) };
  const same = await sameMeetingAlreadyLogged({ from: () => chain }, 'w1', {
    contactIds: ['c1'], occurredAt: '2026-11-02T10:00:00Z', externalIdPrefix: 'recall_bot1_',
  });
  assert.equal(same, true);
});

test('a call that matched nobody keeps its words on the row', async () => {
  const row = baseRow({ attendees: [] });
  const db = fakeDb(row);
  const deps = fakeDeps({ contacts: [] });
  assert.deepEqual(await ingest(deps, db, row), { logged: 0, unmatched: true });
  assert.match(db.row.transcript_text, /comparing vendors/);
  assert.equal(deps.calls.extract.length, 0);
});

test('an internal call goes to the internal summary, not fact extraction', async () => {
  const row = baseRow();
  const deps = fakeDeps({ internal: true });
  await ingest(deps, fakeDb(row), row);
  assert.equal(deps.calls.extract.length, 0);
  assert.equal(deps.calls.internalSummary.length, 1);
});

test('credits read a Recall meeting by its real length', async () => {
  assert.equal(readCredits('source://recall/bot1', {}).kind, 'meeting');
  const chain = { select: () => chain, eq: () => chain,
    like(k, v) { assert.equal(v, 'recall_bot1_%'); return chain; },
    limit: async () => ({ data: [{ minutes: '47', observed_at: '2026-11-02T10:00:00Z' }] }) };
  const mins = await meetingMinutes({ from: () => chain }, 'w1', 'source://recall/bot1');
  assert.equal(mins, 47);
  assert.equal(Math.max(1, Math.ceil(mins / 10)), 5);
});

test('a scan\'s raw items become events with the right outsiders and cancellations', () => {
  const { events, cancelledIds } = eventsForBots([
    { id: 'gone', status: 'cancelled' },
    { id: 'e1', start: { dateTime: '2026-11-02T10:00:00Z' }, summary: 'Intro', hangoutLink: 'https://meet.google.com/abc-defg-hij',
      attendees: [{ email: 'rep@ours.example', self: true }, { email: 'corin@harborline.example' }] },
  ], { internal: new Set(), internalDomains: new Set(), ownEmail: 'rep@ours.example' });
  assert.deepEqual(cancelledIds, ['gone']);
  assert.equal(events[0].externalCount, 1);
  assert.equal(events[0].attendeesForBot.find(a => a.email === 'rep@ours.example').external, false);
  assert.equal(events[0].meetingUrl, 'https://meet.google.com/abc-defg-hij');
});

// ── Review findings (GET-1092) ───────────────────────────────────────────────

const inboxDb = (row, { inboxFails = false } = {}) => {
  const db = fakeDb(row);
  const rowsTable = db.from;
  db.inbox = [];
  db.from = (t) => {
    if (t !== 'webhook_inbox') return rowsTable.call(db, t);
    const api = {
      insert: (r) => { if (!inboxFails) db.inbox.push({ id: 'in1', ...r }); return api; },
      select: () => api,
      single: async () => (inboxFails ? { data: null, error: { message: 'down' } } : { data: { id: 'in1' } }),
      update: (p) => { Object.assign(db.inbox[0], p); return api; },
      eq: () => Promise.resolve({}),
    };
    return api;
  };
  return db;
};
const signed = (payload) => {
  const raw = Buffer.from(JSON.stringify(payload));
  const ts = Math.floor(Date.now() / 1000);
  const s = sign(raw, ts);
  return { rawBody: raw, body: payload, headers: { 'webhook-id': s.id, 'webhook-timestamp': s.ts, 'webhook-signature': s.header } };
};
const fakeRes = () => ({ code: 200, status(c) { this.code = c; return this; }, json(b) { this.body = b; return this; } });

test('1: the event is stored before the 2xx, so a crash mid-work still retries it', async () => {
  const db = inboxDb(baseRow());
  const res = fakeRes();
  let seenAtWork = null;
  await handleRecall(signed(evt('bot.joining_call')), res, {
    secret: SECRET, supabase: db,
    handle: async () => { seenAtWork = { stored: db.inbox.length, answered: res.body?.ok }; throw new Error('crash-like failure'); },
  });
  assert.deepEqual(seenAtWork, { stored: 1, answered: true });
  assert.equal(db.inbox[0].status, 'pending');
  assert.equal(db.inbox[0].source, 'recall');
  assert.equal(db.inbox[0].workspace_id, 'w1');
  assert.ok(Date.parse(db.inbox[0].next_attempt_at) > Date.now());
});

test('1: an event that cannot be stored gets a 5xx, so Recall sends it again', async () => {
  const db = inboxDb(baseRow(), { inboxFails: true });
  const res = fakeRes();
  let ran = false;
  await handleRecall(signed(evt('bot.joining_call')), res, { secret: SECRET, supabase: db, handle: async () => { ran = true; } });
  assert.equal(res.code, 503);
  assert.equal(ran, false);
});

test('1: finished work closes the stored event', async () => {
  const db = inboxDb(baseRow());
  await handleRecall(signed(evt('bot.joining_call')), fakeRes(), { secret: SECRET, supabase: db, handle: async () => ({}) });
  assert.equal(db.inbox[0].status, 'processed');
});

test('1: a crash inside ingest: the retry waits out a fresh claim, then takes a stale one', async () => {
  const fresh = new Date().toISOString();
  const db = fakeDb(baseRow({ status: 'transcribing', recall_recording_id: 'rec1', processed_at: fresh }));
  const deps = fakeDeps();
  const e = evt('transcript.done', { recording: { id: 'rec1' } });
  await assert.rejects(handleRecallEvent(db, 'w1', e, { client: fakeRecall(), deps, fetch: fetchTranscript }), /in_progress/);
  assert.equal(deps.calls.extract.length, 0);
  db.row.processed_at = new Date(Date.now() - 20 * 60_000).toISOString();
  await handleRecallEvent(db, 'w1', e, { client: fakeRecall(), deps, fetch: fetchTranscript });
  assert.equal(deps.calls.extract.length, 1);
  assert.equal(db.row.status, 'done');
});

test('1: a crash after create_transcript does not ask for a second transcript', async () => {
  const db = fakeDb(baseRow());
  const client = fakeRecall();   // Recall already has one, and our row never heard.
  await handleRecallEvent(db, 'w1', evt('recording.done', { recording: { id: 'rec1' } }), { client, deps: fakeDeps() });
  assert.deepEqual(client.created, []);
  assert.equal(db.row.recall_recording_id, 'rec1');
});

for (const status of ['cancelled', 'skipped', 'removing']) {
  test(`2: a ${status} call is never transcribed; its media is deleted`, async () => {
    const db = fakeDb(baseRow({ status, drop_to: status === 'removing' ? 'cancelled' : null }));
    const client = fakeRecall();
    await handleRecallEvent(db, 'w1', evt('recording.done', { recording: { id: 'rec1' } }), { client, deps: fakeDeps() });
    assert.deepEqual(client.created, []);
    assert.deepEqual(client.purged, ['bot1']);
    assert.notEqual(db.row.status, 'transcribing');
  });

  test(`2: a ${status} call is never ingested`, async () => {
    const db = fakeDb(baseRow({ status, drop_to: status === 'removing' ? 'cancelled' : null, recall_recording_id: 'rec1' }));
    const deps = fakeDeps();
    await handleRecallEvent(db, 'w1', evt('transcript.done', { recording: { id: 'rec1' } }), { client: fakeRecall(), deps, fetch: fetchTranscript });
    assert.equal(deps.calls.activity.length, 0);
    assert.equal(deps.calls.extract.length, 0);
  });
}

test('2: a bot that joins a cancelled call is removed on its first webhook', async () => {
  const db = fakeDb(baseRow({ status: 'cancelled' }));
  const client = fakeRecall({ deleteBot: async () => { const e = new Error('405'); e.status = 405; throw e; } });
  await handleRecallEvent(db, 'w1', evt('bot.in_call_recording'), { client, deps: fakeDeps() });
  assert.deepEqual(client.left, ['bot1']);
  assert.equal(db.row.status, 'cancelled');
});

test('2: a removal that fails throws, so the event comes back', async () => {
  const db = fakeDb(baseRow({ status: 'removing', drop_to: 'skipped' }));
  const boom = async () => { const e = new Error('500'); e.status = 500; throw e; };
  await assert.rejects(handleRecallEvent(db, 'w1', evt('bot.joining_call'), { client: fakeRecall({ deleteBot: boom }), deps: fakeDeps() }));
});

test('2: the removal that works finishes the row', async () => {
  const db = fakeDb(baseRow({ status: 'removing', drop_to: 'skipped' }));
  await handleRecallEvent(db, 'w1', evt('bot.joining_call'), { client: fakeRecall(), deps: fakeDeps() });
  assert.equal(db.row.status, 'skipped');
  assert.equal(db.row.drop_to, null);
});

test('3: a bot with no id on our row is found by its intent id and adopted', async () => {
  const db = fakeDb(baseRow({ recall_bot_id: null, status: 'scheduling' }));
  const e = { event: 'bot.joining_call', data: { bot: { id: 'late1', metadata: { intent_id: 'r1', workspace_id: 'w1' } }, data: {} } };
  await handleRecallEvent(db, 'w1', e, { client: fakeRecall(), deps: fakeDeps() });
  assert.equal(db.row.recall_bot_id, 'late1');
  assert.equal(db.row.status, 'joining');
});

test('3: an untracked bot on a skipped row is removed', async () => {
  const db = fakeDb(baseRow({ recall_bot_id: null, status: 'skipped' }));
  const client = fakeRecall();
  const e = { event: 'bot.joining_call', data: { bot: { id: 'late1', metadata: { intent_id: 'r1' } }, data: {} } };
  await handleRecallEvent(db, 'w1', e, { client, deps: fakeDeps() });
  assert.deepEqual(client.deleted, ['late1']);
});

test('7: a second bot on a row that already has one is removed, and changes nothing', async () => {
  const db = fakeDb(baseRow({ status: 'scheduled' }));
  const client = fakeRecall();
  const e = { event: 'bot.joining_call', data: { bot: { id: 'other', metadata: { intent_id: 'r1' } }, data: {} } };
  assert.deepEqual(await handleRecallEvent(db, 'w1', e, { client, deps: fakeDeps() }), { ignored: 'stray_bot' });
  assert.deepEqual(client.deleted, ['other']);
  assert.equal(db.row.recall_bot_id, 'bot1');
  assert.equal(db.row.status, 'scheduled');
});

test('3: an intent id from another workspace is not trusted', async () => {
  const db = fakeDb(baseRow({ recall_bot_id: null }));
  const e = { event: 'bot.joining_call', data: { bot: { id: 'late1', metadata: { intent_id: 'r1' } }, data: {} } };
  assert.deepEqual(await handleRecallEvent(db, 'w2', e, { client: fakeRecall(), deps: fakeDeps() }), { ignored: 'unknown_bot' });
});

test('6: the timeline row holds no words from the call', async () => {
  const row = baseRow();
  const deps = fakeDeps();
  await ingest(deps, fakeDb(row), row);
  assert.equal(deps.calls.activity[0].summary, null);
  assert.doesNotMatch(JSON.stringify(deps.calls.activity[0]), /comparing vendors/);
});

test('10: a retry after a failed extraction finishes it, without a second note or activity', async () => {
  const row = baseRow();
  const db = fakeDb(row);
  const deps = fakeDeps();
  const works = deps.extractMeetingSignals;
  deps.extractMeetingSignals = async () => { throw new Error('model down'); };
  await assert.rejects(ingest(deps, db, row));
  assert.equal(deps.calls.docs.length, 1);
  deps.extractMeetingSignals = works;
  deps.logActivity = async () => null;   // already on the timeline: what a duplicate external id returns
  await ingest(deps, db, row);
  assert.equal(deps.calls.docs.length, 1);
  assert.equal(deps.calls.extract.length, 1);
  assert.equal(deps.calls.extract[0].participants[0].contactId, 'c1');
  assert.equal(deps.calls.extract[0].participants[0].activityId, 'a1');
});

test('10: a retry when the first run died before saving progress still writes the notes', async () => {
  const row = baseRow();
  const deps = fakeDeps();
  deps.logActivity = async () => null;
  await ingest(deps, fakeDb(row), row);
  assert.equal(deps.calls.docs.length, 1);
  assert.equal(deps.calls.extract.length, 1);
});

test('10: a note that fails to save keeps the row out of done', async () => {
  const db = fakeDb(baseRow({ status: 'transcribing', recall_recording_id: 'rec1' }));
  const deps = fakeDeps();
  deps.saveDocument = async () => { throw new Error('write failed'); };
  await assert.rejects(handleRecallEvent(db, 'w1', evt('transcript.done', { recording: { id: 'rec1' } }), { client: fakeRecall(), deps, fetch: fetchTranscript }));
  assert.equal(db.row.status, 'transcribing');
  assert.equal(db.row.processed_at, null);
});

test('13: bot.done with no recording reaches a final status', async () => {
  const db = fakeDb(baseRow({ status: 'processing' }));
  await handleRecallEvent(db, 'w1', evt('bot.done'), { client: fakeRecall({ getBot: async () => ({ recordings: [] }) }), deps: fakeDeps() });
  assert.equal(db.row.status, 'failed');
  assert.equal(db.row.failure_reason, 'no_recording');
});

test('13: bot.done with a recording waits for recording.done', async () => {
  const db = fakeDb(baseRow({ status: 'processing' }));
  await handleRecallEvent(db, 'w1', evt('bot.done'), { client: fakeRecall(), deps: fakeDeps() });
  assert.equal(db.row.status, 'processing');
});

test('14: a failed claim is an error, not a replay', async () => {
  const db = fakeDb(baseRow({ status: 'transcribing', recall_recording_id: 'rec1' }));
  const rows = db.from;
  db.from = (t) => {
    const api = rows.call(db, t);
    const update = api.update;
    api.update = (p) => { const u = update(p); u.then = (ok) => ok({ data: null, error: { message: 'down' } }); return u; };
    return api;
  };
  await assert.rejects(handleRecallEvent(db, 'w1', evt('transcript.done', { recording: { id: 'rec1' } }), { client: fakeRecall(), deps: fakeDeps(), fetch: fetchTranscript }), /recall_claim/);
});

test('signature: only webhook-* headers count; svix-* alone is rejected', async () => {
  const payload = {};
  const s = signed(payload);
  const res = fakeRes();
  await handleRecall({ rawBody: s.rawBody, body: payload, headers: {
    'svix-id': s.headers['webhook-id'], 'svix-timestamp': s.headers['webhook-timestamp'], 'svix-signature': s.headers['webhook-signature'],
  } }, res, { secret: SECRET });
  assert.equal(res.code, 401);
});

test('16: a scan marks who organised the call', () => {
  const raw = [{ id: 'e', start: { dateTime: '2026-11-02T10:00:00Z' }, organizer: { email: 'lead@ours.example' },
    attendees: [{ email: 'rep@ours.example', self: true }, { email: 'lead@ours.example' }, { email: 'corin@harborline.example' }] }];
  const ctx = { internal: new Set(['rep@ours.example']), internalDomains: new Set(['ours.example']), ownEmail: 'rep@ours.example' };
  assert.equal(eventsForBots(raw, ctx).events[0].organizerIsOurs, true);
  raw[0].organizer.email = 'corin@harborline.example';
  assert.equal(eventsForBots(raw, ctx).events[0].organizerIsOurs, false);
});
