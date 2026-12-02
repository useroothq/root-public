// A teammate's other address (GET-1228): the same full name as a member, on a personal mail domain,
// is that member, not a contact. A company address, a partial name or a looser likeness never is.
//
// Run: node --test packages/core/test/teammateAlias.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { teammateAliasMatch, planTeammateAliases, isPersonalEmail, normalizePersonName, aliasFirstNames } from '../dist/db/teamMembers.js';

const members = [
  { userId: 'u-ren', name: 'Ren Ashby', emails: ['ren@fernpoint.example'] },
  { userId: 'u-ida', name: 'Ida Sølvberg', emails: ['ida@fernpoint.example'] },
];

test('names compare without case, accents or extra spaces', () => {
  assert.equal(normalizePersonName('  REN   Ashby '), 'ren ashby');
  assert.equal(normalizePersonName('Ída Sølvberg'), 'ida solvberg');
});

test('personal mail domains are personal; company ones are not', () => {
  for (const e of ['a@gmail.com', 'a@googlemail.com', 'a@gmx.net', 'a@web.de', 'a@outlook.com', 'a@hotmail.com', 'a@live.com',
    'a@yahoo.com', 'a@icloud.com', 'a@me.com', 'a@proton.me', 'a@t-online.de', 'a@aol.com', 'A@GMX.NET']) {
    assert.equal(isPersonalEmail(e), true, e);
  }
  for (const e of ['a@fernpoint.example', 'a@harborline.example', '', null, 'not-an-address']) assert.equal(isPersonalEmail(e), false, String(e));
});

test('the same full name on a personal address is the member', () => {
  assert.deepEqual(teammateAliasMatch({ name: 'Ren Ashby', email: 'ren-ashby@gmx.net' }, members), { userId: 'u-ren', how: 'name' });
  assert.deepEqual(teammateAliasMatch({ name: 'ren  ASHBY', email: 'r.a@gmail.com' }, members), { userId: 'u-ren', how: 'name' });
  assert.deepEqual(teammateAliasMatch({ name: 'Ida Solvberg', email: 'ida.s@web.de' }, members), { userId: 'u-ida', how: 'name' }, 'accents do not matter');
});

test('never on a company domain: two people at two companies can share a name', () => {
  assert.equal(teammateAliasMatch({ name: 'Ren Ashby', email: 'ren@harborline.example' }, members), null);
});

test('never on a partial or looser name', () => {
  assert.equal(teammateAliasMatch({ name: 'Ren', email: 'ren@gmail.com' }, members), null, 'first name alone');
  assert.equal(teammateAliasMatch({ name: 'Ashby', email: 'ashby@gmail.com' }, members), null, 'last name alone');
  assert.equal(teammateAliasMatch({ name: 'Ren J. Ashby', email: 'rja@gmail.com' }, members), null, 'a middle name is only a likeness');
  assert.equal(teammateAliasMatch({ name: 'Ren Ashbyson', email: 'ren@gmail.com' }, members), null);
  assert.equal(teammateAliasMatch({ name: 'Ren Calloway', email: 'ren@gmail.com' }, members), null);
});

test('an address already on file for a member is their own record, not an alias', () => {
  const withGmail = [{ ...members[0], emails: [...members[0].emails, 'ren.ashby@gmail.com'] }];
  assert.equal(teammateAliasMatch({ name: 'Ren Ashby', email: 'ren.ashby@gmail.com' }, withGmail), null);
});

test('a name two members share is nobody', () => {
  const twins = [...members, { userId: 'u-ren2', name: 'Ren Ashby', emails: ['ren@harborline.example'] }];
  assert.equal(teammateAliasMatch({ name: 'Ren Ashby', email: 'ren@gmail.com' }, twins), null);
});

test('a member stored under a first name only: the last name must be in one of their addresses', () => {
  const firstOnly = [{ userId: 'u-ren', name: 'ren', emails: ['ren@fernpoint.example', 'renashby@gmail.com'] }];
  assert.deepEqual(teammateAliasMatch({ name: 'Ren Ashby', email: 'ren-ashby@gmx.net' }, firstOnly), { userId: 'u-ren', how: 'name' });
  const noLast = [{ userId: 'u-ren', name: 'ren', emails: ['ren@fernpoint.example'] }];
  assert.equal(teammateAliasMatch({ name: 'Ren Ashby', email: 'ren-ashby@gmx.net' }, noLast), null, 'a first name alone proves nothing');
  assert.equal(teammateAliasMatch({ name: 'Ren Calloway', email: 'ren.c@gmx.net' }, firstOnly), null);
  assert.equal(teammateAliasMatch({ name: 'Ren J Ashby', email: 'rja@gmx.net' }, firstOnly), null, 'first and last only, nothing between');
});

test('planning: one match per record, member records and "Not a teammate" left alone', () => {
  const people = [
    { entityId: 'e1', name: 'Ren Ashby', emails: ['ren@harborline.example', 'ren-ashby@gmx.net'] },
    { entityId: 'e2', name: 'Ren Ashby', emails: ['ren@fernpoint.example'] },
    { entityId: 'e3', name: 'Ren Ashby', emails: ['ren.a@gmail.com'], rejected: true },
    { entityId: 'e4', name: 'Mira Holt', emails: ['mira@gmail.com'] },
    { entityId: 'e5', name: 'Ren Ashby', emails: ['ren@harborline.example'] },
  ];
  assert.deepEqual(planTeammateAliases(people, members), [{ entityId: 'e1', userId: 'u-ren', email: 'ren-ashby@gmx.net', name: 'Ren Ashby' }]);
});

test('first names to look up, in the spellings a claim may hold', () => {
  assert.deepEqual(aliasFirstNames([{ userId: 'u', name: 'ren', emails: [] }]).sort(), ['REN', 'Ren', 'ren']);
  assert.deepEqual(aliasFirstNames([{ userId: 'u', name: null, emails: [] }]), []);
});
