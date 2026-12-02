// Who to reach out to, and the reason (lib/reachOut.mjs): Owes reply, Follow-up due, Signal.
//
// Run: cd apps/api && node --test tests/reachOut.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  addressKind, bookingOf, touchesFromObservations, touchesFromRpc, relationshipOf, reachOutPeople, signalOf, loadTouches,
  isAutomatedEmail, promiseLine, accountSignalLine, isReasonSignal,
} from '../src/lib/reachOut.mjs';

const NOW = Date.parse('2026-11-19T12:00:00Z');
const DAY = 86_400_000;
const at = (d, h = 0) => new Date(NOW - d * DAY + h * 3_600_000).toISOString();
let seq = 0;
const email = (who, dir, d, extra = {}) => ({
  id: `o${++seq}`, entity_id: who, property: dir === 'in' ? 'interaction.email_received' : 'interaction.email_sent',
  observed_at: at(d), message_id: extra.message_id ?? `m${seq}`, from: extra.from ?? null, subject: extra.subject ?? 'Hello', body: extra.body ?? 'Hi there', bulk: extra.bulk ?? 'false',
});
const meeting = (who, d, attendees = []) => ({ id: `o${++seq}`, entity_id: who, property: 'interaction.meeting_held', observed_at: at(d), attendees });
const CALENDLY = 'Event Name Discovery Call Location: This is a Zoom web conference. Need to make changes to this event? Cancel Reschedule Powered by Calendly';

test('addresses: a business address counts; free mail, schools and automated senders do not', () => {
  assert.equal(addressKind('mira@harborline.io'), 'business');
  assert.equal(addressKind('mira.h@gmail.com'), 'free');
  assert.equal(addressKind('papa@t-online.de'), 'free');
  assert.equal(addressKind('coach@state.edu'), 'school');
  assert.equal(addressKind('events@calendar.luma-mail.com'), 'automated');
  assert.equal(addressKind('no-reply@harborline.io'), 'automated');
  assert.equal(addressKind(null), null);
});

test('a booking: a scheduling page confirmation names the event; a calendar invitation is one too; "an event named" is not a page', () => {
  assert.deepEqual(bookingOf({ subject: 'Mira Holt and Fernway', body: CALENDLY }), { booking: true, page: true, name: 'Discovery Call' });
  assert.deepEqual(bookingOf({ subject: 'Updated invitation: Mira <> Dana', body: 'Join with Google Meet' }), { booking: true, page: false, name: null });
  assert.deepEqual(bookingOf({ subject: 'Invitation: Weekly', body: 'You have been invited by Dana to attend an event named Weekly on Friday' }), { booking: true, page: false, name: null });
  assert.equal(bookingOf({ subject: 'Re: pricing', body: 'Thanks!' }).booking, false);
});

test('touches: an email copied into two mailboxes counts once, a meeting logged twice that day once, bulk and future not at all', () => {
  const rows = [
    email('mira', 'in', 10, { message_id: 'same' }), email('mira', 'in', 10, { message_id: 'same' }),
    email('mira', 'out', 9), email('mira', 'in', 8, { bulk: 'true' }),
    meeting('mira', 5, ['mira@fernway.io', 'dana@fernway.io']), meeting('mira', 5, ['mira@fernway.io']),
    email('mira', 'in', -3),
  ];
  const t = touchesFromObservations(rows, { now: NOW }).get('mira');
  assert.deepEqual([t.emails_in, t.emails_out, t.meetings], [1, 1, 1]);
  assert.equal(t.last_at, at(5));
  assert.equal(t.last_in_at, at(10));
  assert.equal(t.last_out_at, at(9));
  assert.deepEqual(t.peers, { 'mira@fernway.io': 1, 'dana@fernway.io': 1 });
});

test('touches: bookings count only since our last email or meeting, with the newest event name', () => {
  const rows = [
    email('bo', 'in', 50, { body: CALENDLY }), email('bo', 'out', 45),
    email('bo', 'in', 42, { body: CALENDLY }), email('bo', 'in', 40, { body: CALENDLY }),
  ];
  const t = touchesFromObservations(rows, { now: NOW }).get('bo');
  assert.equal(t.bookings, 2);
  assert.equal(t.booking_name, 'Discovery Call');
  assert.equal(t.page_booked, true);
});

test('the SQL function rows read as the same touches', () => {
  const t = touchesFromRpc([{ contact_id: 'mira', emails_in: 2, emails_out: '1', meetings: 3, last_at: '2026-11-01T10:00:00+00:00', last_in_at: null, last_out_at: null, last_meeting_at: null, bookings: 0, booking_name: null, page_booked: false, peers: { 'a@b.io': 2 } }]).get('mira');
  assert.deepEqual([t.emails_in, t.emails_out, t.meetings, t.last_at, t.last_in_at, t.peers], [2, 1, 3, '2026-11-01T10:00:00.000Z', null, { 'a@b.io': 2 }]);
});

test('relationship: set beats the verdict beats the call type; someone unclassified takes the circle they mostly meet in', () => {
  assert.deepEqual(relationshipOf({ set: 'network', verdict: 'prospect', callType: 'customer' }), { group: 'network', from: 'set' });
  assert.deepEqual(relationshipOf({ verdict: 'prospect', callType: 'customer' }), { group: 'prospect', from: 'verdict' });
  assert.deepEqual(relationshipOf({ callType: 'teammate' }), { group: 'teammate', from: 'call_type' });
  const groupOf = (e) => ({ 'dom@circle.io': 'network', 'rep@vendor.io': 'vendor' })[e] ?? null;
  assert.deepEqual(relationshipOf({ meetings: 31, peers: { 'dom@circle.io': 30, 'me@us.io': 31 }, peerGroup: groupOf }), { group: 'network', from: 'circle' });
  // Met a network person once in ten: still nobody's circle. A vendor on the call is not a circle.
  assert.deepEqual(relationshipOf({ meetings: 10, peers: { 'dom@circle.io': 1 }, peerGroup: groupOf }), { group: null, from: null });
  assert.deepEqual(relationshipOf({ meetings: 2, peers: { 'rep@vendor.io': 2 }, peerGroup: groupOf }), { group: null, from: null });
});

test('signal lines are short and plain, no dashes', () => {
  assert.equal(signalOf('reply', { bookings: 2, booking_name: 'Discovery Call' }, 37), 'Booked a discovery call twice, no reply');
  assert.equal(signalOf('reply', { bookings: 3, booking_name: 'Discovery Call' }, 37), 'Booked a discovery call 3 times, no reply');
  assert.equal(signalOf('reply', { bookings: 1, booking_name: null }, 4), 'Booked a call, no reply');
  assert.equal(signalOf('reply', { bookings: 0 }, 5), 'Wrote 5 days ago, no reply');
  assert.equal(promiseLine({ title: 'Check back after Black Friday', quote: 'yeah so uh after black friday', occurred_at: '2026-11-12T15:00:00Z', source_type: 'meeting' }), 'Said: Check back after Black Friday, 12 Nov call');
  assert.equal(promiseLine({ quote: 'send the proposal next week.', occurred_at: '2026-11-03T09:00:00Z', source_type: 'email' }), 'Said: send the proposal next week, 3 Nov email');
  assert.equal(promiseLine({ title: 'Deploy on a fresh server and test with seats for every person on the pilot team this week' }).length <= 76, true);
  assert.equal(accountSignalLine({ kind: 'competitor_mentioned', title: 'Evaluating Gong', occurred_at: '2026-11-10T10:00:00Z' }), 'Competitor mentioned: Evaluating Gong, 10 Nov');
});

test('our own automated mail is no touch: dated report subjects, our sign-off and footer, no-reply senders', () => {
  const digest = { outbound: true, from: 'founder@ourco.io', subject: 'Timber RV closed won · October 28, 2026', body: 'Hi Kay, Timber RV closed won · October 28, 2026 You can find the Account Summary attached. - Root' };
  assert.equal(isAutomatedEmail(digest), true);
  assert.equal(isAutomatedEmail({ outbound: true, subject: 'Weekly pipeline', body: 'Your numbers.\n\n— Root' }), true);
  assert.equal(isAutomatedEmail({ outbound: true, subject: 'Recap', body: 'Notes below. Sent by Root' }), true);
  assert.equal(isAutomatedEmail({ outbound: false, from: 'no-reply@vendor.io', subject: 'Receipt' }), true);
  // A person's reply keeps the digest's subject: still a real message. A founder's own email is real.
  assert.equal(isAutomatedEmail({ ...digest, outbound: false, from: 'kay@carlot.ai', body: 'This report lacks context for onboarding.' }), false);
  assert.equal(isAutomatedEmail({ outbound: true, from: 'founder@ourco.io', subject: 'Re: pricing', body: 'Happy to send it Friday.\n\nBest, Ben' }), false);
  assert.equal(isAutomatedEmail({ outbound: true, subject: 'Meeting on October 28, 2026', body: 'See you then' }), false);

  // A real reply, then our automated digest: we still owe the answer.
  const rows = [
    email('kay', 'out', 30), email('kay', 'in', 14, { subject: 'Re: ' + digest.subject, body: 'This report lacks context.' }),
    email('kay', 'out', 13.9, { from: digest.from, subject: digest.subject, body: digest.body }),
    email('kay', 'out', 13, { subject: 'Daily digest', body: 'Your summary. - Root' }),
  ];
  const t = touchesFromObservations(rows, { now: NOW }).get('kay');
  assert.deepEqual([t.emails_in, t.emails_out, t.last_out_at], [1, 1, at(30)]);
  const out = reachOutPeople({ touches: new Map([['kay', t]]), contacts: new Map([['kay', { name: 'Kay', email: 'kay@carlot.ai', company_id: 'c' }]]), setGroups: new Map([['kay', 'customer']]), now: NOW });
  assert.deepEqual(out.map((r) => [r.kind, r.signal]), [['reply', 'Wrote 14 days ago, no reply']]);
});

test('Follow-up due: an open dated promise that has come due, quoted; one per person, nothing once we wrote since', () => {
  const contacts = new Map([['p1', { name: 'Pia', email: 'pia@fernway.io', company_id: 'c1' }], ['p2', { name: 'Ole', email: 'ole@quill.io', company_id: 'c2' }], ['p3', { name: 'Ida', email: 'ida@tessel.io', company_id: 'c3' }], ['p4', { name: 'Net', email: 'net@circle.io', company_id: 'c4' }]]);
  const setGroups = new Map([['p1', 'prospect'], ['p2', 'customer'], ['p3', 'prospect'], ['p4', 'network']]);
  const promise = (id, who, dueDays, extra = {}) => ({ id, entity_id: who, value: { status: 'open', due_at: at(dueDays).slice(0, 10), title: extra.title ?? 'Follow up', quote: extra.quote ?? null, occurred_at: at(dueDays + 20), source_type: 'meeting', ...extra.v } });
  const promises = [
    promise('a', 'p1', 3, { title: 'Check back after Black Friday' }), promise('b', 'p1', 1),
    promise('c', 'p2', -5),                                   // not due yet
    promise('d', 'p2', 90),                                   // too old
    promise('e', 'p2', 4, { v: { status: 'done' } }),         // done
    promise('f', 'p3', 10),                                   // we wrote since
    promise('g', 'p4', 2),                                    // network
  ];
  const touches = touchesFromObservations([email('p3', 'out', 5)], { now: NOW });
  const rows = reachOutPeople({ touches, promises, contacts, setGroups, now: NOW });
  assert.deepEqual(rows.map((r) => [r.contact_id, r.kind, r.key]), [['p1', 'followup', 'followup:a']]);
  assert.match(rows[0].signal, /^Said: Check back after Black Friday, \d+ \w+ call$/);
  assert.equal(rows[0].quiet_days, 3);
});

test('Signal: a recent buying, competitor or churn signal we have not written about; next steps and notes are not signals', () => {
  assert.equal(isReasonSignal('competitor_mentioned'), true);
  assert.equal(isReasonSignal('funding_round'), true);
  assert.equal(isReasonSignal('champion_job_change'), true);
  assert.equal(isReasonSignal('next_step'), false);
  assert.equal(isReasonSignal('next_step_missed'), false);
  assert.equal(isReasonSignal('budget_discussed'), false);
  const contacts = new Map([['s1', { name: 'Sol', email: 'sol@harbor.io', company_id: 'h' }], ['s2', { name: 'Tia', email: 'tia@quay.io', company_id: 'q' }]]);
  const setGroups = new Map([['s1', 'customer'], ['s2', 'prospect']]);
  const signals = [
    { id: 'x1', entity_id: 's1', kind: 'expansion_signal', title: 'Adding a second team', occurred_at: at(4) },
    { id: 'x2', entity_id: 's1', kind: 'next_step', title: 'Send the deck', occurred_at: at(2) },
    { id: 'x3', entity_id: 's2', kind: 'competitor_mentioned', title: 'Looking at Gong', occurred_at: at(6) },
    { id: 'x4', entity_id: 's2', kind: 'buying_signal', title: 'Old', occurred_at: at(45) },
  ];
  const touches = touchesFromObservations([email('s2', 'out', 1)], { now: NOW });
  const rows = reachOutPeople({ touches, signals, contacts, setGroups, now: NOW });
  assert.deepEqual(rows.map((r) => [r.contact_id, r.kind, r.key]), [['s1', 'signal', 'signal:x1']]);
  assert.match(rows[0].signal, /^Expansion: Adding a second team, \d+ \w+$/);
});

// A small workspace shaped like a founder's: the people the Inbox must and must not show.
function workspace() {
  seq = 0;
  const contacts = new Map(Object.entries({
    booker: { name: 'Bram Okafor', email: 'bram@zenhaul.io', company_id: 'c-zen' },
    audit: { name: 'Ada Ruiz', email: 'ada@carlot.ai', company_id: 'c-car' },
    auditmate: { name: 'Cole Brandt', email: 'cole@carlot.ai', company_id: 'c-car' },
    demo: { name: 'Roy Hale', email: 'roy@dsec.io', company_id: null },
    circle: { name: 'Arne Gylfa', email: 'arne@flowtomorrow.io', company_id: 'c-flow' },
    circlehost: { name: 'Dom Brisk', email: 'dom@windco.io', company_id: 'c-wind' },
    vendor: { name: 'Sami Vale', email: 'sami@trustvault.io', company_id: 'c-vault' },
    family: { name: 'Greta Lind', email: 'greta@brokerage.de', company_id: 'c-brok' },
    friend: { name: 'Kai Free', email: 'kai.free@gmail.com', company_id: null },
    coach: { name: 'Ann Dee', email: 'ann@state.edu', company_id: null },
    cofounder: { name: 'Ash Seth', email: 'ash@ourco.io', company_id: null },
    answered: { name: 'Phil Gert', email: 'phil@brandes.de', company_id: 'c-brandes' },
  }));
  const rows = [
    // Booked a discovery call on our page three times; we never wrote back.
    email('booker', 'in', 42, { body: CALENDLY }), email('booker', 'in', 41, { body: CALENDLY }), email('booker', 'in', 37, { body: CALENDLY }),
    // Two meetings and eight emails from them, the last one 62 days ago: too old to owe, worth going back to.
    meeting('audit', 66, ['ada@carlot.ai', 'cole@carlot.ai']), meeting('audit', 63, ['ada@carlot.ai']),
    ...[70, 69, 68, 67, 65, 64, 63, 62].map((d) => email('audit', 'in', d)),
    meeting('auditmate', 66, ['ada@carlot.ai', 'cole@carlot.ai']), email('auditmate', 'in', 64),
    // Unclassified, two calls, the last 15 days ago.
    meeting('demo', 41, ['roy@dsec.io']), meeting('demo', 15, ['roy@dsec.io']),
    // A weekly founders' circle hosted with someone set as network.
    ...[100, 93, 86, 79, 72].map((d) => meeting('circle', d, ['arne@flowtomorrow.io', 'dom@windco.io'])),
    // A vendor's rep: emails only, never met.
    email('vendor', 'in', 100), email('vendor', 'out', 101), email('vendor', 'in', 99),
    // Family on a business address: emails only.
    email('family', 'out', 110), email('family', 'in', 109), email('family', 'out', 108),
    email('friend', 'in', 30), meeting('friend', 31),
    email('coach', 'in', 20), email('coach', 'in', 19),
    email('cofounder', 'in', 20), meeting('cofounder', 30),
    // They wrote, we answered six days ago: nothing owed, not quiet yet.
    email('answered', 'in', 7), email('answered', 'out', 6), email('answered', 'in', 30),
  ];
  return {
    touches: touchesFromObservations(rows, { now: NOW }), contacts,
    setGroups: new Map([['booker', 'prospect'], ['audit', 'prospect'], ['auditmate', 'other_business'], ['circlehost', 'network'], ['cofounder', 'vendor'], ['answered', 'customer']]),
    emailGroups: new Map([['dom@windco.io', 'network']]),
  };
}

test('the Inbox people: only who owes a reply; quiet people with history are no row, and the excluded never show', () => {
  const rows = reachOutPeople({ ...workspace(), now: NOW });
  assert.deepEqual(rows.map((r) => [r.contact_id, r.kind, r.signal]), [['booker', 'reply', 'Booked a discovery call 3 times, no reply']]);
  assert.equal(rows[0].last_at, at(37));
  assert.equal(rows[0].domain, 'zenhaul.io');
});

test('a teammate and someone outside the viewer\'s book never show', () => {
  const ws = workspace();
  assert.deepEqual(reachOutPeople({ ...ws, team: new Set(['booker']), now: NOW }), []);
  assert.deepEqual(reachOutPeople({ ...ws, visible: (id) => id !== 'booker', now: NOW }), []);
});

test('the call type of a conversation they were on decides when nothing else does', () => {
  const ws = workspace();
  ws.setGroups.delete('booker');
  assert.equal(reachOutPeople({ ...ws, callTypeGroups: new Map([['booker', 'teammate']]), now: NOW }).length, 0);
  assert.equal(reachOutPeople({ ...ws, callTypeGroups: new Map([['booker', 'prospect']]), now: NOW }).length, 1);
});

test('loadTouches reads the SQL function, and the observations when the function is not there yet', async () => {
  const rpcRows = [{ contact_id: 'mira', emails_in: 1, emails_out: 0, meetings: 0, last_at: at(3), last_in_at: at(3), bookings: 0, page_booked: false, peers: {} }];
  const withFn = { rpc: async () => ({ data: rpcRows, error: null }) };
  const a = await loadTouches(withFn, 'ws', { now: NOW });
  assert.equal(a.via, 'rpc');
  assert.equal(a.touches.get('mira').emails_in, 1);

  const calls = [];
  const obs = [email('mira', 'in', 3), email('mira', 'out', 2)];
  const builder = { select() { return this; }, eq(c, v) { calls.push(['eq', c, v]); return this; }, in() { return this; }, gte() { return this; }, order() { return this; }, range: async () => ({ data: obs, error: null }) };
  const noFn = { rpc: async () => ({ data: null, error: { code: 'PGRST202', message: 'Could not find the function' } }), from: () => builder };
  const b = await loadTouches(noFn, 'ws', { now: NOW });
  assert.equal(b.via, 'scan');
  assert.deepEqual([b.touches.get('mira').emails_in, b.touches.get('mira').emails_out], [1, 1]);
  assert.deepEqual(calls[0], ['eq', 'workspace_id', 'ws']);

  const broken = { rpc: async () => ({ data: null, error: { code: '57014', message: 'statement timeout' } }) };
  await assert.rejects(loadTouches(broken, 'ws', { now: NOW }));
});
