// Without a CRM or notetaker, people come from the mailbox's own conversations (GET-1087).
//
// Run: node --test apps/worker/tests/mailDiscovery.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sentCounterparts, repliedAmong, isExternalPerson, displayName, inviters, inviteQuery, ownNames, notOurselves } from '../src/services/mailDiscovery.mjs';

const scope = { internal: new Set(['ines@fernpoint.example']), ownDomains: new Set(['fernpoint.example']) };

test('the people we wrote to, busiest first, without us or machines', () => {
  const sent = [
    { to: 'Mara Velde <mara@harborline.example>, dana@fernpoint.example' },
    { to: 'mara@harborline.example', cc: 'teo@quillfield.example' },
    { to: 'noreply@harborline.example' },
    { to: 'support@harborline.example' },
    { to: 'notifications@github.com' },
  ];
  assert.deepEqual(sentCounterparts(sent, scope), ['mara@harborline.example', 'teo@quillfield.example']);
});

test('only someone who wrote back is a conversation', () => {
  const messages = [
    { sender: 'Mara Velde <mara@harborline.example>', labelIds: ['INBOX'] },
    { sender: 'ines@fernpoint.example', to: 'teo@quillfield.example', labelIds: ['SENT'] },
    { sender: 'Pitch Person <pitch@cold.example>', labelIds: ['INBOX'] },
    { sender: 'teo@quillfield.example', labelIds: ['CATEGORY_PROMOTIONS'] },
  ];
  const people = repliedAmong(messages, ['mara@harborline.example', 'teo@quillfield.example']);
  assert.deepEqual([...people.keys()], ['mara@harborline.example']);
  assert.equal(people.get('mara@harborline.example'), 'Mara Velde');
});

test('a free-mail person is a person, and a teammate on our domain is not', () => {
  assert.equal(isExternalPerson('someone@gmail.com', { ownDomains: new Set(['gmail.com']) }), true);
  assert.equal(isExternalPerson('dana@fernpoint.example', scope), false);
});

test('a display name is a name or nothing', () => {
  assert.equal(displayName('"Mara Velde" <mara@x.example>'), 'Mara Velde');
  assert.equal(displayName('mara@x.example'), null);
  assert.equal(displayName('mara@x.example <mara@x.example>'), null);
});

test('someone who invited you is a relationship, even if you never wrote to them', () => {
  const people = inviters([
    { sender: 'Tova Rask <tova@quillfield.example>', labelIds: ['INBOX'] },
    { sender: 'ines@fernpoint.example', labelIds: ['SENT'] },
    { sender: 'Webinar <hello@cold.example>', labelIds: ['CATEGORY_PROMOTIONS'] },
    { sender: 'calendar-notification@google.com', labelIds: ['INBOX'] },
    { sender: 'dana@fernpoint.example', labelIds: ['INBOX'] },
  ], scope);
  assert.deepEqual([...people], [['tova@quillfield.example', 'Tova Rask']]);
});

test('the invite search covers the window', () => {
  assert.match(inviteQuery(366), /^newer_than:366d \(filename:invite\.ics/);
});

test('last-name-first reads the right way round', () => {
  assert.equal(displayName('"Velde, Mara" <mara@x.example>'), 'Mara Velde');
});

test('your own other address is you, not someone you know', () => {
  const names = ownNames([{ sender: 'Ines Holt <ines@fernpoint.example>' }]);
  const people = new Map([['ines@oldmail.example', 'Ines Holt'], ['mara@x.example', 'Mara Velde']]);
  assert.deepEqual([...notOurselves(people, names).keys()], ['mara@x.example']);
});

// GET-1228: a member's own personal address, by their full name, is not a contact.
test("a teammate's personal address is kept as theirs, never made a contact", async () => {
  const { createConversationPeople } = await import('../src/services/mailDiscovery.mjs');
  const kept = [];
  const deps = {
    loadMembers: async () => [{ userId: 'u-ines', name: 'Ines Marlow', emails: ['ines@fernpoint.example'] }],
    recordAddress: async (_sb, _ws, a) => { kept.push([a.userId, a.email, a.source]); },
    resolve: async () => null,
  };
  // Every lookup the creation path makes fails fast: nothing else is created here.
  const sb = { from: () => { throw new Error('no db'); } };
  const made = await createConversationPeople(sb, 'ws', new Map([['ines.marlow@gmx.net', 'Ines Marlow']]), deps);
  assert.equal(made, 0);
  assert.deepEqual(kept, [['u-ines', 'ines.marlow@gmx.net', 'name_match']]);
  // On a company address the same name is someone else: it goes on to be created, not kept.
  kept.length = 0;
  await createConversationPeople(sb, 'ws', new Map([['ines@harborline.example', 'Ines Marlow']]), deps);
  assert.deepEqual(kept, []);
});

// GET-1328: a workspace can leave personal addresses out.
import { isExternalPerson as externalPerson } from '../src/services/mailDiscovery.mjs';
test('leaving personal addresses out: no person from a gmail.com address; a company address still counts', () => {
  assert.equal(externalPerson('kai@gmail.com', {}), true, 'tracked by default, as before');
  assert.equal(externalPerson('kai@gmail.com', { skipPersonal: true }), false);
  assert.equal(externalPerson('kai@harborline.example', { skipPersonal: true }), true);
});

// GET-1337: personal addresses are each person's choice; someone who never chose follows the workspace.
import { skipsPersonal } from '../src/services/mailDiscovery.mjs';
test('personal addresses: the inbox owner decides, the workspace is the default (GET-1337)', async () => {
  const db = (member, workspace) => ({ from: (t) => {
    const row = t === 'workspace_members' ? member : workspace;
    const c = { select: () => c, eq: () => c, maybeSingle: async () => ({ data: row, error: null }) };
    return c;
  } });
  assert.equal(await skipsPersonal(db({ personal_addresses: 'skip' }, { personal_addresses: 'private' }), 'w', 'u'), true);
  assert.equal(await skipsPersonal(db({ personal_addresses: 'private' }, { personal_addresses: 'skip' }), 'w', 'u'), false);
  assert.equal(await skipsPersonal(db({ personal_addresses: null }, { personal_addresses: 'skip' }), 'w', 'u'), true);
  assert.equal(await skipsPersonal(db(null, { personal_addresses: 'skip' }), 'w', null), true);
  assert.equal(await skipsPersonal(db(null, null), 'w', 'u'), false);
});
