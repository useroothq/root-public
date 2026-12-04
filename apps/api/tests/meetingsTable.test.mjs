// The Meetings page (GET-1092): one row per call, whoever recorded it, and the words only for the
// people who were in the room. What was learned from a call is the company's; the transcript is not.
//
// Run: cd apps/api && node --test tests/meetingsTable.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { meetingPlace } from '@useroothq/core';
import {
  foldMeetings, meetingListed, meetingDetail, splitNotes, meetingMinutes, buildMeetingRow, pageOf,
  accountOf, heldMinutes, followUpOf, meetingKeysOf, takeNoteRow, sharableRefs, callFor, locationOf,
  withConversationCards,
} from '../src/lib/meetingsTable.mjs';

const note = (id, ref, entity, at, meta = {}) => ({
  id, entity_id: entity, valid_from: at, meta: { source_ref: ref, title: 'Meeting notes — Harborline', date: at, ...meta },
});
const AT = '2026-10-20T15:00:00.000Z';
const rep = { userId: 'u-rhea', emails: new Set(['rhea@harborline.example']), isAdmin: false };
const colleague = { userId: 'u-mel', emails: new Set(['mel@harborline.example']), isAdmin: false };
const admin = { userId: 'u-rowan', emails: new Set(), isAdmin: true };
const owned = { owner_user_id: 'u-rhea', attendee_emails: ['rhea@harborline.example', 'theo@quillfield.example'] };

test('one call filed on every attendee is one meeting', () => {
  const calls = foldMeetings([
    note('a', 'source://fathom/1', 'c1', AT), note('b', 'source://fathom/1', 'c2', AT),
  ]);
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].refs, ['source://fathom/1']);
  assert.equal(calls[0].rows.length, 2);
});

test('a call two note-takers recorded is one meeting', () => {
  const calls = foldMeetings([
    note('a', 'source://fathom/1', 'c1', AT),
    note('b', 'source://recall/9', 'c1', '2026-10-20T15:20:00.000Z'),
  ]);
  assert.equal(calls.length, 1);
  assert.deepEqual([...calls[0].refs].sort(), ['source://fathom/1', 'source://recall/9']);
});

test('the same person the next day is another meeting', () => {
  const calls = foldMeetings([
    note('a', 'source://fathom/1', 'c1', AT), note('b', 'source://fathom/2', 'c1', '2026-10-21T15:00:00.000Z'),
  ]);
  assert.equal(calls.length, 2);
});

test('one note-taker twice in an afternoon is two calls', () => {
  const calls = foldMeetings([
    note('a', 'source://fathom/1', 'c1', AT), note('b', 'source://fathom/2', 'c1', '2026-10-20T16:00:00.000Z'),
  ]);
  assert.equal(calls.length, 2);
});

test('newest first', () => {
  const calls = foldMeetings([
    note('a', 'source://fathom/1', 'c1', '2026-10-01T15:00:00.000Z'), note('b', 'source://fathom/2', 'c2', AT),
  ]);
  assert.deepEqual(calls.map(c => c.ref), ['source://fathom/2', 'source://fathom/1']);
});

const scope = (over = {}) => ({ open: false, book: new Set(), internalRefs: new Set(), companyOf: new Map(), ...over });

test('closed workspace: a colleague outside the book does not get the row, the host does', () => {
  const [call] = foldMeetings([note('a', 'source://fathom/1', 'c1', AT, owned)]);
  assert.equal(meetingListed(call, colleague, scope()), false);
  assert.equal(meetingListed(call, rep, scope()), true);
  // An admin's book is every account (null), minus personal records.
  assert.equal(meetingListed(call, admin, scope({ book: null })), true);
});

// GET-1269: a personal call is its owner's, an admin's included.
test('an admin does not get a call on someone\'s personal record, or one marked personal', async () => {
  const { ExceptSet } = await import('@useroothq/core');
  const [call] = foldMeetings([note('a', 'source://fathom/1', 'c-personal', AT, owned)]);
  const adminBook = scope({ book: new ExceptSet(['c-personal']) });
  assert.equal(meetingListed(call, admin, adminBook), false);
  assert.equal(meetingListed(call, rep, adminBook), true, 'the owner still gets it');
  const [marked] = foldMeetings([note('b', 'source://fathom/2', 'c1', AT, { ...owned, visibility: 'personal' })]);
  assert.equal(meetingListed(marked, admin, scope({ book: null })), false);
  const [company] = foldMeetings([note('c', 'source://fathom/3', 'c1', AT, owned)]);
  assert.equal(meetingListed(company, admin, adminBook), true, 'a company call still lists for an admin');
});

test('closed workspace: an account in the book lists the row, by the person or their company', () => {
  const [call] = foldMeetings([note('a', 'source://fathom/1', 'c1', AT, owned)]);
  assert.equal(meetingListed(call, colleague, scope({ book: new Set(['c1']) })), true);
  assert.equal(meetingListed(call, colleague, scope({ book: new Set(['co1']), companyOf: new Map([['c1', 'co1']]) })), true);
});

test('open workspace: everyone gets a customer call row', () => {
  const [call] = foldMeetings([note('a', 'source://fathom/1', 'c1', AT, owned)]);
  assert.equal(meetingListed(call, colleague, scope({ open: true, book: null })), true);
});

test('an internal call lists only for those who may read its words, even in an open workspace', () => {
  const [call] = foldMeetings([note('a', 'source://fathom/1', 'i1', AT, owned)]);
  const internal = scope({ open: true, book: null, internalRefs: new Set(['source://fathom/1']) });
  assert.equal(meetingListed(call, colleague, internal), false);
  assert.equal(meetingListed(call, rep, internal), true);
  assert.equal(meetingListed(call, admin, internal), true);
});

const body = 'A recap.\n\n———— Transcript ————\n\nTheo: the words';

test("a colleague never gets another rep's transcript, and it is never even read", async () => {
  const [call] = foldMeetings([note('a', 'source://fathom/1', 'c1', AT, owned)]);
  let reads = 0;
  const out = await meetingDetail(call, colleague, {
    open: true, readContent: async () => { reads++; return body; },
  });
  assert.equal(reads, 0, 'the content must not leave the database for this viewer');
  assert.equal(out.transcript, null);
  assert.equal(out.transcript_locked, true);
  assert.equal(JSON.stringify(out).includes('the words'), false);
  assert.equal(out.recap, null);
});

test('closed workspace: same answer for the colleague', async () => {
  const [call] = foldMeetings([note('a', 'source://fathom/1', 'c1', AT, owned)]);
  const out = await meetingDetail(call, colleague, { open: false, readContent: async () => body });
  assert.equal(out.transcript, null);
  assert.equal(out.transcript_locked, true);
});

test('the host reads it; an admin does not read a teammate\'s call (GET-1143)', async () => {
  const [call] = foldMeetings([note('a', 'source://fathom/1', 'c1', AT, owned)]);
  const out = await meetingDetail(call, rep, { open: false, readContent: async () => body });
  assert.equal(out.transcript, 'Theo: the words');
  assert.equal(out.recap, 'A recap.');
  assert.equal(out.transcript_locked, false);
  const theirs = await meetingDetail(call, admin, { open: false, readContent: async () => body });
  assert.equal(theirs.transcript, null);
  assert.equal(theirs.transcript_locked, true);
});

test('an attendee who is not the owner reads it', async () => {
  const [call] = foldMeetings([note('a', 'source://fathom/1', 'c1', AT, {
    owner_user_id: 'u-rhea', attendee_emails: ['mel@harborline.example'],
  })]);
  const out = await meetingDetail(call, colleague, { open: false, readContent: async () => body });
  assert.equal(out.transcript, 'Theo: the words');
});

test('of two recordings, a viewer reads only the one they may', async () => {
  const [call] = foldMeetings([
    note('a', 'source://fathom/1', 'c1', AT, { owner_user_id: 'u-mel' }),
    note('b', 'source://granola/2', 'c1', AT, { owner_user_id: 'u-rhea' }),
  ]);
  const read = [];
  const out = await meetingDetail(call, colleague, {
    open: false, readContent: async (id) => { read.push(id); return '———— Transcript ————\n\nMel: mine'; },
  });
  assert.deepEqual(read, ['a']);
  assert.equal(out.transcript, 'Mel: mine');
});

test('splitNotes keeps recap and words apart, and a note-taker with no marker is all words', () => {
  assert.deepEqual(splitNotes('———— Transcript ————\n\nA: hi'), { recap: null, transcript: 'A: hi' });
  assert.deepEqual(splitNotes(body), { recap: 'A recap.', transcript: 'Theo: the words' });
  assert.deepEqual(splitNotes('Just notes'), { recap: 'Just notes', transcript: null });
  assert.deepEqual(splitNotes(null), { recap: null, transcript: null });
});

test('meetingMinutes reads seconds or minutes, the way credits do', () => {
  assert.equal(meetingMinutes({ duration: 1800 }), 30);
  assert.equal(meetingMinutes({ duration: 42 }), 42);
  assert.equal(meetingMinutes({ duration_minutes: 12 }), 12);
  assert.equal(meetingMinutes({}), null);
});

test('a row carries no words', () => {
  const [call] = foldMeetings([note('a', 'source://recall/9', 'c1', AT, owned)]);
  const row = buildMeetingRow(call, {
    companyOf: new Map([['c1', 'co1']]), companies: new Map([['co1', { id: 'co1', name: 'Quillfield', domain: 'quillfield.example' }]]),
    hosts: new Map([['u-rhea', 'Rhea']]), scores: new Map([['9', 7.4]]), minutes: new Map([['9', 31]]), pages: new Map(),
  });
  assert.equal(row.title, 'Harborline');
  assert.equal(row.source, 'recall');
  assert.equal(row.account.name, 'Quillfield');
  assert.equal(row.host, 'Rhea');
  assert.equal(row.score, 7.4);
  assert.equal(row.minutes, 31);
  assert.equal('content' in row, false);
});

test('search and pages', () => {
  const rows = [{ title: 'Demo', account: { name: 'Quillfield' }, host: 'Rhea' }, { title: 'Sync', account: null, host: 'Mel' }];
  assert.equal(pageOf(rows, { q: 'quill' }).total, 1);
  assert.equal(pageOf(rows, { q: 'mel' }).rows[0].title, 'Sync');
  assert.equal(pageOf(rows, { page: 2, pageSize: 1 }).rows[0].title, 'Sync');
});

// GET-1108: Fellow files a note on the company, or on one attendee with the room in its metadata.

const ctx = (over = {}) => ({
  companyOf: new Map(), companies: new Map(), hosts: new Map(), hostsByEmail: new Map(), scores: new Map(),
  minutes: new Map(), pages: new Map(), contactsById: new Map(), internal: new Set(), ours: () => false, ...over,
});
const quillfield = { id: 'co1', name: 'Quillfield', domain: 'quillfield.example' };
const marlow = { id: 'co2', name: 'Marlow Freight', domain: 'marlow.example' };

test('a note filed on the company is that account', () => {
  const [call] = foldMeetings([note('a', 'source://fellow/1', 'co1', AT)]);
  assert.equal(accountOf(call, ctx({ companies: new Map([['co1', quillfield]]) })), quillfield);
});

test('a note on someone with no company takes the room\'s company, the most common one', () => {
  const [call] = foldMeetings([note('a', 'source://fellow/1', 'c1', AT, { participant_entity_ids: ['c1', 'c2', 'c3', 'c4'] })]);
  const row = buildMeetingRow(call, ctx({
    companyOf: new Map([['c2', 'co2'], ['c3', 'co1'], ['c4', 'co1']]),
    companies: new Map([['co1', quillfield], ['co2', marlow]]),
  }));
  assert.equal(row.account.name, 'Quillfield');
});

test('our own people never decide the account', () => {
  const [call] = foldMeetings([note('a', 'source://fellow/1', 'c1', AT, { participant_entity_ids: ['us', 'c2'] })]);
  const row = buildMeetingRow(call, ctx({
    internal: new Set(['us']), companyOf: new Map([['us', 'co1'], ['c2', 'co2']]),
    companies: new Map([['co1', quillfield], ['co2', marlow]]),
  }));
  assert.equal(row.account.name, 'Marlow Freight');
});

test('contacts are the outside people, then invited addresses we hold no record for', () => {
  const [call] = foldMeetings([note('a', 'source://fellow/1', 'c1', AT, {
    participant_entity_ids: ['c1', 'c2', 'us'],
    attendee_emails: ['rhea@harborline.example', 'theo@quillfield.example', 'dana@quillfield.example'],
  })]);
  const row = buildMeetingRow(call, ctx({
    internal: new Set(['us']),
    ours: (e) => e.endsWith('@harborline.example'),
    contactsById: new Map([
      ['c1', { id: 'c1', name: 'Theo Wren', email: 'theo@quillfield.example' }],
      ['c2', { id: 'c2', name: null, email: 'ada@quillfield.example' }],
      ['us', { id: 'us', name: 'Rhea Stone', email: 'rhea@harborline.example' }],
    ]),
  }));
  assert.deepEqual(row.contacts, [
    { id: 'c1', name: 'Theo Wren' },
    { id: 'c2', name: 'ada@quillfield.example' },
    { id: null, name: 'dana@quillfield.example' },
  ]);
});

test('a company subject is not a contact', () => {
  const [call] = foldMeetings([note('a', 'source://fellow/1', 'co1', AT)]);
  assert.deepEqual(buildMeetingRow(call, ctx({ companies: new Map([['co1', quillfield]]) })).contacts, []);
});

test('a host comes from the owner, then the host email, then the address itself', () => {
  const row = (meta, c = {}) => buildMeetingRow(foldMeetings([note('a', 'source://fellow/1', 'c1', AT, meta)])[0], ctx(c));
  assert.equal(row({ owner_user_id: 'u1' }, { hosts: new Map([['u1', 'Rhea Stone']]) }).host, 'Rhea Stone');
  assert.equal(row({ host_email: 'Rhea@harborline.example' }, { hostsByEmail: new Map([['rhea@harborline.example', 'Rhea Stone']]) }).host, 'Rhea Stone');
  assert.equal(row({ host_email: 'mel.ortiz@harborline.example' }).host, 'Mel Ortiz');
});

test('a meeting_held row gives a call its length, by the tool\'s id or its external id', () => {
  const m = heldMinutes([
    { source: 'fellow', entity_id: 'c1', external_id: 'fellow_n1_c1', minutes: '42', note_id: 'n1', meeting_id: null },
    { source: 'fathom', entity_id: 'c2', external_id: 'fathom_77_c2', minutes: '30', note_id: null, meeting_id: null },
  ]);
  assert.equal(m.get('n1'), 42);
  assert.equal(m.get('77'), 30);
});

test('search reaches the contacts', () => {
  const rows = [{ title: 'Kickoff', contacts: [{ id: 'c1', name: 'Theo Wren' }] }, { title: 'Other', contacts: [] }];
  assert.equal(pageOf(rows, { q: 'wren' }).total, 1);
});

test('closed workspace: the book reaches a call through its room, and only through the room', () => {
  const [call] = foldMeetings([note('a', 'source://fellow/1', 'c1', AT, { owner_user_id: 'u-rhea', participant_entity_ids: ['c1', 'c2', 'us'] })]);
  const base = { open: false, internalRefs: new Set(), companyOf: new Map([['c2', 'co1'], ['us', 'co9']]), internal: new Set(['us']) };
  assert.equal(meetingListed(call, colleague, { ...base, book: new Set(['co1']) }), true);
  assert.equal(meetingListed(call, colleague, { ...base, book: new Set(['co2']) }), false);
  // A teammate on the call is not an account: holding our own company reaches nothing.
  assert.equal(meetingListed(call, colleague, { ...base, book: new Set(['us', 'co9']) }), false);
});

test('closed workspace: a note on the company follows that company', () => {
  const [call] = foldMeetings([note('a', 'source://fellow/1', 'co1', AT, { owner_user_id: 'u-rhea' })]);
  const base = { open: false, internalRefs: new Set(), companyOf: new Map() };
  assert.equal(meetingListed(call, colleague, { ...base, book: new Set(['co1']) }), true);
  assert.equal(meetingListed(call, colleague, { ...base, book: new Set(['co2']) }), false);
});

const card = (id, account, meetings) => ({ id, account: { id: account }, meetings });
const call = { ref: 'source://fellow/9', refs: ['source://fellow/9', 'source://fathom/4'], at: Date.parse(AT), rows: [] };

test("a call's keys are the follow-up builder's", () => {
  assert.deepEqual(meetingKeysOf(call), ['fellow:9', 'fathom:4']);
});

test('a card holding any recording of the call is that call\'s', () => {
  const held = card('held', 'other', [{ key: 'fathom:4', at: '2026-01-01T00:00:00Z' }]);
  assert.equal(followUpOf(call, [held], 'acct')?.id, 'held');
});

test('a card built from the CRM\'s copy of the meeting is found by account and time', () => {
  const near = card('near', 'acct', [{ key: 'hubspot:55', at: '2026-10-20T15:40:00.000Z' }]);
  const nearer = card('nearer', 'acct', [{ key: 'hubspot:56', at: '2026-10-20T15:10:00.000Z' }]);
  assert.equal(followUpOf(call, [near, nearer], 'acct')?.id, 'nearer');
});

test('another account\'s card, or another day\'s, is not this call\'s', () => {
  const other = card('other', 'someone-else', [{ key: 'hubspot:55', at: AT }]);
  const old = card('old', 'acct', [{ key: 'hubspot:56', at: '2026-10-18T15:00:00.000Z' }]);
  assert.equal(followUpOf(call, [other, old], 'acct'), null);
  assert.equal(followUpOf(call, [other], null), null);
});

test('a card that is another call\'s stays with it: two calls in one afternoon', () => {
  const earlier = { ref: 'source://fellow/8', refs: ['source://fellow/8'], at: Date.parse('2026-10-20T13:00:00.000Z'), rows: [] };
  const byKey = card('k', 'acct', [{ key: 'fellow:8', at: '2026-10-20T13:00:00.000Z' }]);
  const nearer = card('n', 'acct', [{ key: 'hubspot:1', at: '2026-10-20T13:10:00.000Z' }]);
  assert.equal(followUpOf(call, [byKey, nearer], 'acct', [earlier]), null);
  assert.equal(followUpOf(earlier, [nearer], 'acct', [call])?.id, 'n');
});

// meeting_crm_notes in memory, with its primary key.
function noteTable(rows = []) {
  return { rows, from() {
    const table = this;
    const q = {
      filters: [], eq(k, v) { q.filters.push(r => r[k] === v); return q; }, neq(k, v) { q.filters.push(r => r[k] !== v); return q; },
      in(k, vs) { q.filters.push(r => vs.includes(r[k])); return q; },
      select() { return q; }, limit() { return q; },
      async maybeSingle() { return { data: table.rows.find(r => q.filters.every(f => f(r))) ?? null, error: null }; },
      delete() { q.run = () => { table.rows = table.rows.filter(r => !q.filters.every(f => f(r))); }; return q; },
      update(patch) { q.run = () => { for (const r of table.rows) if (q.filters.every(f => f(r))) Object.assign(r, patch); }; return q; },
      then(done) { q.run(); done({ error: null }); },
      async insert(list) {
        if (list.some(n => table.rows.some(r => r.workspace_id === n.workspace_id && r.meeting_ref === n.meeting_ref))) return { error: { code: '23505' } };
        table.rows.push(...list.map(n => ({ state: 'writing', hubspot_note_id: null, created_at: new Date(NOW).toISOString(), ...n })));
        return { error: null };
      },
    };
    return q;
  } };
}
const NOW = Date.parse(AT);
const held = (over) => ({ workspace_id: 'ws', meeting_ref: call.ref, state: 'writing', hubspot_note_id: null, created_at: AT, ...over });

test('the first press takes every recording of the call, a second waits', async () => {
  const db = noteTable();
  assert.deepEqual(await takeNoteRow(db, 'ws', call, 'u', { now: NOW }), {});
  assert.equal(db.rows.length, 2);
  assert.deepEqual(await takeNoteRow(db, 'ws', call, 'u', { now: NOW + 1000 }), { busy: true });
});

test('a call on HubSpot is never written again, even forced, under any recording', async () => {
  const db = noteTable([held({ meeting_ref: 'source://fathom/4', state: 'added', hubspot_note_id: '777' })]);
  assert.deepEqual(await takeNoteRow(db, 'ws', call, 'u', { now: NOW + 86_400_000, force: true }), { done: AT });
  assert.equal(db.rows.length, 1);
});

test('a press that died is unknown: nothing writes again without a person', async () => {
  const db = noteTable([held()]);
  assert.deepEqual(await takeNoteRow(db, 'ws', call, 'u', { now: NOW + 6 * 60_000 }), { unknown: true });
  assert.equal(db.rows[0].state, 'unknown');
  assert.deepEqual(await takeNoteRow(db, 'ws', call, 'u', { now: NOW + 7 * 60_000 }), { unknown: true });
});

test('a person who checked HubSpot can send it again', async () => {
  const db = noteTable([held({ state: 'unknown' })]);
  assert.deepEqual(await takeNoteRow(db, 'ws', call, 'u', { now: NOW, force: true }), {});
  assert.deepEqual(db.rows.map(r => r.state), ['writing', 'writing']);
});

test('two workspaces with one recording id stay apart', async () => {
  const db = noteTable([held({ workspace_id: 'other', state: 'added', hubspot_note_id: '1' })]);
  assert.deepEqual(await takeNoteRow(db, 'ws', call, 'u', { now: NOW }), {});
});

const shareCtx = (extra = {}) => ({ companyOf: new Map(), companies: new Map(), hosts: new Map(), scores: new Map(), minutes: new Map(), pages: new Map(), ...extra });
const sharedWith = (viewer, ...refs) => ({ ...viewer, sharedRefs: new Set(refs) });

test('a share lists the call and gives its words, even an internal call in a closed workspace', async () => {
  const [call] = foldMeetings([note('a', 'source://fathom/1', 'c1', AT, owned)]);
  const opts = { open: false, book: new Set(), internalRefs: new Set(['source://fathom/1']), companyOf: new Map() };
  assert.equal(meetingListed(call, colleague, opts), false);
  const viewer = sharedWith(colleague, 'source://fathom/1');
  assert.equal(meetingListed(call, viewer, opts), true);
  const out = await meetingDetail(call, viewer, { open: false, readContent: async () => 'Recap\n— Transcript —\nwords' });
  assert.equal(out.transcript, 'words');
  assert.equal(out.transcript_locked, false);
});

test('a share of one recording opens only that recording of the call', async () => {
  const [call] = foldMeetings([
    note('a', 'source://fathom/1', 'c1', AT, owned),
    note('b', 'source://recall/9', 'c1', AT, { owner_user_id: 'u-other', transcript: true }),
  ]);
  const read = [];
  await meetingDetail(call, sharedWith(colleague, 'source://fathom/1'), {
    open: false, readContent: async (id) => { read.push(id); return 'Recap'; },
  });
  assert.deepEqual(read, ['a']);
});

test('only what the sharer reads in their own right can be shared, so a share is not passed on', () => {
  const [call] = foldMeetings([
    note('a', 'source://fathom/1', 'c1', AT, owned),
    note('b', 'source://recall/9', 'c1', AT, { owner_user_id: 'u-other' }),
  ]);
  assert.deepEqual(sharableRefs(call, rep, false), ['source://fathom/1']);
  assert.deepEqual(sharableRefs(call, sharedWith(colleague, 'source://fathom/1'), false), []);
  // An admin shares only what they read in their own right, like anyone (GET-1143).
  assert.equal(sharableRefs(call, admin, false).length, 0);
});

test('the sharer sees who has the call, the teammate sees who gave it to them and nobody else', () => {
  const [call] = foldMeetings([note('a', 'source://fathom/1', 'c1', AT, owned)]);
  const shares = new Map([['source://fathom/1', [
    { user_id: 'u-mel', shared_by: 'u-rhea' }, { user_id: 'u-ines', shared_by: 'u-rhea' },
  ]]]);
  const names = new Map([['u-rhea', 'Rhea'], ['u-mel', 'Mel'], ['u-ines', 'Ines']]);
  const mine = buildMeetingRow(call, shareCtx({ viewer: rep, shares, names }));
  assert.equal(mine.can_share, true);
  assert.deepEqual(mine.shared_with.map(p => p.name), ['Mel', 'Ines']);
  assert.equal(mine.shared_by, null);
  const theirs = buildMeetingRow(call, shareCtx({ viewer: sharedWith(colleague, 'source://fathom/1'), shares, names }));
  assert.equal(theirs.can_share, false);
  assert.deepEqual(theirs.shared_with, []);
  assert.equal(theirs.shared_by, 'Rhea');
});

test('someone who holds a call only by a share gets the shared recording alone', () => {
  const [call] = foldMeetings([
    note('a', 'source://fathom/1', 'c1', AT, owned),
    note('b', 'source://recall/9', 'c1', AT, { owner_user_id: 'u-other', title: 'Private' }),
  ]);
  const opts = { open: false, book: new Set(), internalRefs: new Set(), companyOf: new Map() };
  const seen = callFor(call, sharedWith(colleague, 'source://fathom/1'), opts);
  assert.deepEqual(seen.refs, ['source://fathom/1']);
  assert.deepEqual(seen.rows.map(r => r.id), ['a']);
  assert.equal(seen.byShare, true);
  assert.equal(callFor(call, colleague, opts), null);
  assert.equal(callFor(call, rep, opts), call, 'their own access keeps the call whole');
});

test('a sharer sees only the shares of recordings they could share themselves', () => {
  const [call] = foldMeetings([
    note('a', 'source://fathom/1', 'c1', AT, owned),
    note('b', 'source://recall/9', 'c1', AT, { owner_user_id: 'u-tom' }),
  ]);
  const shares = new Map([['source://fathom/1', [{ user_id: 'u-mel', shared_by: 'u-rhea' }]]]);
  const names = new Map([['u-mel', 'Mel']]);
  const tom = { userId: 'u-tom', emails: new Set(), isAdmin: false };
  assert.deepEqual(buildMeetingRow(call, shareCtx({ viewer: tom, shares, names })).shared_with, []);
});

test('a join link names its place, and a look-alike or a junk link names nothing', () => {
  assert.equal(meetingPlace('https://meet.google.com/abc-defg-hij'), 'google_meet');
  assert.equal(meetingPlace('https://harborline.zoom.us/j/1?pwd=x'), 'zoom');
  assert.equal(meetingPlace('https://teams.microsoft.com/l/meetup-join/1'), 'teams');
  assert.equal(meetingPlace('https://harborline.webex.com/meet/rhea'), 'webex');
  assert.equal(meetingPlace('https://zoom.us.example.com/j/1'), null);
  assert.equal(meetingPlace('Room 4'), null);
  assert.equal(meetingPlace(null), null);
});

test("the bot's own link wins, else the nearest calendar event for someone in the room", () => {
  const [call] = foldMeetings([note('a', 'source://recall/9', 'c1', AT)]);
  const event = (entity_id, at, location) => ({ entity_id, at, location });
  assert.equal(locationOf(call, { places: new Map([['9', 'zoom']]), events: [event('c1', AT, 'teams')] }), 'zoom');
  assert.equal(locationOf(call, { events: [
    event('c1', '2026-10-20T13:00:00.000Z', 'teams'), event('c1', '2026-10-20T15:05:00.000Z', 'google_meet'),
  ] }), 'google_meet');
  assert.equal(locationOf(call, { events: [event('c2', AT, 'zoom'), event('c1', '2026-10-21T15:00:00.000Z', 'zoom')] }), null);
});

// GET-1435: "Everyone with account access" opens a BUSINESS call's words, not a partner or private one's.
test('account setting: a partner call on a company record keeps its words from a colleague; a sale call opens', async () => {
  const opened = { ...colleague, contentOpen: { personal: new Set() } };
  const notes = [
    note('a', 'source://wispr/dom', 'co1', AT, owned),
    note('b', 'source://wispr/sale', 'co1', '2026-10-21T15:00:00.000Z', owned),
  ];
  const cards = new Map([
    ['source://wispr/dom', { call_type: 'partner_planning', relationship: null, memory_visibility: 'auto' }],
    ['source://wispr/sale', { call_type: 'sale', relationship: 'prospect', memory_visibility: 'auto' }],
  ]);
  const [sale, dom] = foldMeetings(withConversationCards(notes, cards));
  let reads = 0;
  const partner = await meetingDetail(dom, opened, { open: true, readContent: async () => { reads++; return body; } });
  assert.equal(reads, 0, 'the partner transcript is never read for them');
  assert.equal(partner.transcript_locked, true);
  const business = await meetingDetail(sale, opened, { open: true, readContent: async () => body });
  assert.equal(business.transcript_locked, false);
  assert.ok(JSON.stringify(business).includes('the words'));
  const mine = await meetingDetail(dom, rep, { open: true, readContent: async () => body });
  assert.equal(mine.transcript_locked, false, 'the owner keeps her partner call');
});

test('withConversationCards puts the card on each note of its call, and leaves the rest', () => {
  const rows = [note('a', 'source://wispr/dom', 'co1', AT), note('b', 'source://wispr/x', 'co1', AT)];
  const out = withConversationCards(rows, new Map([['source://wispr/dom', { call_type: 'internal' }]]));
  assert.deepEqual(out[0].meta.card, { call_type: 'internal' });
  assert.equal(out[1].meta.card, undefined);
  assert.equal(rows[0].meta.card, undefined, 'the input is not changed');
});
