// A first look at a new person (GET-1322) and one Google consent (GET-1321).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseAddresses, cadenceOf, firstLookDigest, buildFirstLookPrompt } from '../dist/context/firstLook.mjs';
import { superSlug, withGoogleSuper, GOOGLE_SUPER } from '../dist/services/googleSuper.mjs';

const NOW = Date.parse('2026-11-13T12:00:00Z');
const me = { email: 'ada@fernpoint.example', name: 'Ada Brook' };

test('addresses with and without names', () => {
  assert.deepEqual(parseAddresses('"Kai Lund" <kai@harborline.example>, bo@lumen.example'),
    [{ name: 'Kai Lund', email: 'kai@harborline.example' }, { name: null, email: 'bo@lumen.example' }]);
  assert.deepEqual(parseAddresses(['Rae <rae@x.example>']), [{ name: 'Rae', email: 'rae@x.example' }]);
});

test('how often a meeting repeats', () => {
  const weekly = ['2026-10-01', '2026-10-08', '2026-10-15'];
  assert.equal(cadenceOf(weekly), 'weekly');
  assert.equal(cadenceOf(['2026-10-01', '2026-10-15', '2026-10-29']), 'every two weeks');
  assert.equal(cadenceOf(['2026-08-01', '2026-09-01', '2026-10-01']), 'monthly');
  assert.equal(cadenceOf(['2026-10-01']), null);
});

test('the digest: people by how much they talk with them, their companies, repeating meetings, no robots', () => {
  const d = firstLookDigest({ me, now: NOW, messages: [
    { from: 'Ada Brook <ada@fernpoint.example>', to: 'Kai Lund <kai@harborline.example>', subject: 'Pilot scope', snippet: 'Here is the plan', date: '2026-11-10' },
    { from: 'Ada Brook <ada@fernpoint.example>', to: 'kai@harborline.example', subject: 'Re: Pilot scope', date: '2026-11-11' },
    { from: 'Kai Lund <kai@harborline.example>', to: 'ada@fernpoint.example', subject: 'Re: Pilot scope', date: '2026-11-12' },
    { from: 'noreply@tools.example', to: 'ada@fernpoint.example', subject: 'Your invoice', date: '2026-11-12' },
    { from: 'Bo <bo@gmail.com>', to: 'ada@fernpoint.example', subject: 'Hi', date: '2026-11-01' },
  ], events: [
    { summary: 'Founders call', start: { dateTime: '2026-10-01T10:00:00Z' }, recurringEventId: 'r1', attendees: [{ email: 'ada@fernpoint.example' }, { email: 'rae@lumen.example', displayName: 'Rae Ito' }] },
    { summary: 'Founders call', start: { dateTime: '2026-10-15T10:00:00Z' }, recurringEventId: 'r1', attendees: [{ email: 'ada@fernpoint.example' }, { email: 'rae@lumen.example', displayName: 'Rae Ito' }] },
    { summary: 'Founders call', start: { dateTime: '2026-10-29T10:00:00Z' }, recurringEventId: 'r1', attendees: [{ email: 'ada@fernpoint.example' }, { email: 'rae@lumen.example', displayName: 'Rae Ito' }] },
    { summary: 'Future thing', start: { dateTime: '2026-12-01T10:00:00Z' }, attendees: [{ email: 'zed@future.example' }] },
  ] });
  assert.equal(d.me.own_domain, 'fernpoint.example');
  assert.deepEqual(d.people.map((p) => p.email), ['rae@lumen.example', 'kai@harborline.example'], 'Bo only wrote in; robots and the future are out');
  assert.equal(d.people[1].sent, 2);
  assert.deepEqual(d.recurring[0], { title: 'Founders call', times: 3, cadence: 'every two weeks', first: '2026-10-01', last: '2026-10-29', with: ['Rae Ito'] });
  assert.deepEqual(d.companies.map((c) => c.name).sort(), ['Harborline', 'Lumen']);
  assert.ok(d.recent_subjects.every((s) => s.subject !== 'Your invoice'));
});

test('the prompt carries the digest and asks for the About you shape', () => {
  const p = buildFirstLookPrompt({ name: 'Ada Brook', email: me.email, digest: { people: [] } });
  assert.match(p.system, /## People around them/);
  assert.match(p.system, /no email bodies/);
  assert.match(p.user, /Ada Brook <ada@fernpoint\.example>/);
});

test('Google Super: Gmail and Calendar actions are renamed only for its accounts', async () => {
  assert.equal(superSlug('GMAIL_FETCH_EMAILS'), 'GOOGLESUPER_FETCH_EMAILS');
  assert.equal(superSlug('GOOGLECALENDAR_EVENTS_LIST'), 'GOOGLESUPER_EVENTS_LIST');
  const called = [];
  const client = withGoogleSuper({ tools: { execute: async (slug) => { called.push(slug); return {}; } } },
    { toolkitOf: async (id) => (id === 'super' ? GOOGLE_SUPER : null) });
  await client.tools.execute('GMAIL_FETCH_EMAILS', { connectedAccountId: 'super' });
  await client.tools.execute('GMAIL_FETCH_EMAILS', { connectedAccountId: 'plain' });
  await client.tools.execute('SLACK_SEND', { connectedAccountId: 'super' });
  assert.deepEqual(called, ['GOOGLESUPER_FETCH_EMAILS', 'GMAIL_FETCH_EMAILS', 'SLACK_SEND']);
  assert.equal(withGoogleSuper(client, { toolkitOf: () => null }), client, 'wrapped once');
});
