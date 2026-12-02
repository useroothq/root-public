// HubSpot engagement → Root activity mapping. Property names and value vocab are from a
// live portal's schema (scripts/hubspot-profile.mjs, 2026-09-09).
//
// GET-1705 (decided 2026-12-01): a CRM sync never imports content. Engagements arrive as dated
// activities (type, when, direction, status, duration, owner, who and which deal), never with a body,
// subject, title, summary, recording or transcript. Conversations come from Gmail, calendar and the
// note-takers, where they are complete.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { hubspotEngagementToActivity, HUBSPOT_ENGAGEMENT_PROPS, HUBSPOT_CONTENT_PROPS } from '../dist/integrations/crm/index.js';

const T = '2026-08-12T14:00:00.000Z';

// Every content field HubSpot has on these objects. If one ever appears in a request, the rule broke.
const CONTENT = [
  'hs_call_title', 'hs_call_body', 'hs_call_summary', 'hs_ai_summary', 'hs_call_recording_url', 'hs_call_video_recording_url',
  'hs_call_has_transcript', 'hs_call_transcription_id',
  'hs_email_subject', 'hs_email_text', 'hs_email_html', 'hs_body_preview',
  'hs_meeting_title', 'hs_meeting_body', 'hs_internal_meeting_notes', 'hs_meeting_summary', 'hs_meeting_recording_url',
  'hs_has_meeting_transcript', 'hs_meeting_transcription_id', 'hs_has_call_with_transcript',
  'hs_note_body',
];

test('no content property is ever requested from HubSpot', () => {
  for (const [object, props] of Object.entries(HUBSPOT_ENGAGEMENT_PROPS)) {
    for (const p of props) {
      assert.ok(!CONTENT.includes(p), `${object} requests ${p}, which is content`);
      assert.ok(!HUBSPOT_CONTENT_PROPS.has(p), `${object} requests ${p}, which is content`);
    }
    assert.ok(props.includes('hs_timestamp'), `${object} needs its date`);
    assert.ok(props.includes('hubspot_owner_id'), `${object} needs its owner`);
  }
  for (const p of CONTENT) assert.ok(HUBSPOT_CONTENT_PROPS.has(p), `${p} should be listed as content`);
});

// Even if a portal or a proxy sends content anyway, the mapping drops it.
const loaded = {
  hs_call_title: 'Pricing call', hs_call_body: '<p>They said budget is frozen</p>', hs_ai_summary: 'AI summary',
  hs_email_subject: 'Re: contract', hs_email_text: 'Here is the redline', hs_email_html: '<p>Here</p>',
  hs_meeting_title: 'Harborline <> Root', hs_meeting_body: 'Agenda', hs_internal_meeting_notes: 'secret',
  hs_note_body: 'Champion is leaving', hs_call_recording_url: 'https://rec.example/1', hs_call_transcription_id: 't1',
};
const noContent = (m) => {
  const blob = JSON.stringify(m);
  for (const v of ['budget', 'redline', 'Agenda', 'secret', 'Champion', 'Pricing call', 'contract', 'rec.example', 'AI summary', 'Harborline']) {
    assert.ok(!blob.includes(v), `content leaked: ${v}`);
  }
  assert.equal(m.summary, null);
  assert.equal(m.text, null);
  assert.equal(m.docType, null);
};

test('calls: direction and status decide the type; duration and disposition kept; no content', () => {
  const m = hubspotEngagementToActivity('calls', { id: '1', properties: {
    ...loaded, hs_timestamp: T, hs_call_direction: 'OUTBOUND', hs_call_status: 'COMPLETED',
    hs_call_duration: '120000', hs_call_disposition: 'f240bbac', hubspot_owner_id: '9',
  } });
  assert.equal(m.type, 'call_made');
  assert.equal(m.occurredAt, T);
  assert.equal(m.description, 'Call');
  assert.equal(m.meta.duration_ms, 120000);
  assert.equal(m.meta.direction, 'OUTBOUND');
  assert.equal(m.ownerExternalId, '9');
  noContent(m);
});

test('calls: inbound and not-completed', () => {
  assert.equal(hubspotEngagementToActivity('calls', { id: '2', properties: { hs_timestamp: T, hs_call_direction: 'INBOUND', hs_call_status: 'COMPLETED' } }).type, 'call_received');
  const missed = hubspotEngagementToActivity('calls', { id: '3', properties: { hs_timestamp: T, hs_call_status: 'NO_ANSWER' } });
  assert.equal(missed.type, 'call_missed');
  assert.equal(missed.description, 'Missed call');
});

test('emails: direction maps to sent/received; participants and thread kept for matching; no content', () => {
  const m = hubspotEngagementToActivity('emails', { id: '4', properties: {
    ...loaded, hs_timestamp: T, hs_email_direction: 'INCOMING_EMAIL', hs_email_status: 'SENT',
    hs_email_thread_id: 'th1', hs_email_from_email: 'ana@harborline.example', hs_email_to_email: 'me@root.example',
  } });
  assert.equal(m.type, 'email_received');
  assert.equal(m.description, 'Email received');
  assert.equal(m.meta.thread_id, 'th1');
  assert.equal(m.meta.from, 'ana@harborline.example');
  noContent(m);
  assert.equal(hubspotEngagementToActivity('emails', { id: '5', properties: { hs_timestamp: T, hs_email_direction: 'EMAIL' } }).type, 'email_sent');
});

test('meetings: outcome decides the type; start time wins over hs_timestamp; no content', () => {
  const start = '2026-08-12T15:00:00.000Z';
  const m = hubspotEngagementToActivity('meetings', { id: '6', properties: {
    ...loaded, hs_timestamp: T, hs_meeting_start_time: start, hs_meeting_end_time: '2026-08-12T15:30:00.000Z', hs_meeting_outcome: 'COMPLETED',
  } });
  assert.equal(m.type, 'meeting_held');
  assert.equal(m.occurredAt, start);
  assert.equal(m.description, 'Meeting');
  assert.equal(m.meta.end_time, '2026-08-12T15:30:00.000Z');
  noContent(m);
  assert.equal(hubspotEngagementToActivity('meetings', { id: '7', properties: { hs_timestamp: T, hs_meeting_outcome: 'CANCELED' } }).type, 'meeting_cancelled');
  assert.equal(hubspotEngagementToActivity('meetings', { id: '8', properties: { hs_timestamp: T, hs_meeting_outcome: 'NO_SHOW' } }).type, 'meeting_no_show');
});

test('meetings: a past meeting with no outcome counts as held; a future one as scheduled', () => {
  assert.equal(hubspotEngagementToActivity('meetings', { id: '9', properties: { hs_timestamp: '2020-01-01T00:00:00Z' } }).type, 'meeting_held');
  assert.equal(hubspotEngagementToActivity('meetings', { id: '10', properties: { hs_timestamp: '2099-01-01T00:00:00Z' } }).type, 'meeting_scheduled');
});

test('notes: the fact that a note was logged, and when; never the note', () => {
  const m = hubspotEngagementToActivity('notes', { id: '11', properties: { ...loaded, hs_timestamp: T, hubspot_owner_id: '9' } });
  assert.equal(m.type, 'note_added');
  assert.equal(m.description, 'Note');
  noContent(m);
});

test('no timestamp → null', () => {
  assert.equal(hubspotEngagementToActivity('calls', { id: '12', properties: { hs_call_status: 'COMPLETED' } }), null);
});

// A query-recording stand-in for the one read mailboxTwin makes.
function fakeObservations(rows, { error = null } = {}) {
  const calls = [];
  const q = {
    select() { return q; },
    eq(c, v) { calls.push(['eq', c, v]); return q; },
    in(c, v) { calls.push(['in', c, v]); return q; },
    gte(c, v) { calls.push(['gte', c, v]); return q; },
    lte(c, v) { calls.push(['lte', c, v]); return q; },
    limit() { return Promise.resolve({ data: rows, error }); },
  };
  return { calls, client: { from: () => q } };
}

test('a CRM-logged email with a mailbox copy on the same person is the same message', async () => {
  const { mailboxTwin, MAILBOX_SOURCES } = await import('../dist/integrations/crm/index.js');
  const f = fakeObservations([{ id: 'obs-gmail-1' }]);
  assert.equal(await mailboxTwin(f.client, 'ws', 'person-1', 'email_received', T), 'obs-gmail-1');
  assert.deepEqual(f.calls.find(c => c[1] === 'property'), ['eq', 'property', 'interaction.email_received']);
  assert.deepEqual(f.calls.find(c => c[1] === 'source')[2], [...MAILBOX_SOURCES]);
  const gte = Date.parse(f.calls.find(c => c[0] === 'gte')[2]);
  const lte = Date.parse(f.calls.find(c => c[0] === 'lte')[2]);
  assert.equal(lte - gte, 10 * 60 * 1000, 'five minutes either side');
});

test('no mailbox copy, a failed read, or not an email: no twin, so the CRM row is filed', async () => {
  const { mailboxTwin } = await import('../dist/integrations/crm/index.js');
  assert.equal(await mailboxTwin(fakeObservations([]).client, 'ws', 'p', 'email_sent', T), null);
  assert.equal(await mailboxTwin(fakeObservations(null, { error: { message: 'x' } }).client, 'ws', 'p', 'email_sent', T), null);
  assert.equal(await mailboxTwin(fakeObservations([{ id: 'x' }]).client, 'ws', 'p', 'call_made', T), null);
});
