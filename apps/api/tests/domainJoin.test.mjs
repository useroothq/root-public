import { test } from 'node:test';
import assert from 'node:assert/strict';
import { siteDomain, matchingWorkspaces } from '../src/lib/domainJoin.mjs';

test('siteDomain strips scheme, www, path and case', () => {
  assert.equal(siteDomain('https://www.Acme.com/about?x=1'), 'acme.com');
  assert.equal(siteDomain('acme.com'), 'acme.com');
  assert.equal(siteDomain(''), null);
  assert.equal(siteDomain(null), null);
});

test('a workspace matches only when its site is the domain AND an admin has an address there', () => {
  const ws = [
    { id: 'w1', team_id: 't1', website: 'https://acme.com' },
    { id: 'w2', team_id: 't2', website: 'acme.com' },          // squatter: no admin at acme.com
    { id: 'w3', team_id: 't3', website: 'other.com' },
  ];
  const admins = new Map([['t1', ['ceo@acme.com']], ['t2', ['someone@gmail.com']], ['t3', ['x@acme.com']]]);
  assert.deepEqual(matchingWorkspaces('acme.com', ws, admins).map((w) => w.id), ['w1']);
});

test('no domain (a mail provider address) never matches', () => {
  assert.deepEqual(matchingWorkspaces(null, [{ id: 'w', team_id: 't', website: 'gmail.com' }], new Map([['t', ['a@gmail.com']]])), []);
});
