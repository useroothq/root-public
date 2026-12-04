// Closed workspaces, route by route (GET-1757): a member reads and changes only the accounts in their
// book, an admin reads everything, and admin rights from another workspace count for nothing here.
//
// Run: cd apps/api && node --test --test-force-exit tests/closedWorkspaceBook.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { requestBook, requestOpens, requestOpener } from '../src/lib/visibility.mjs';
import { getVisibilityScope } from '@useroothq/core';
import { closedWorld, WS, MINE, THEIRS, RECORD, mina, ada, minaFromElsewhere } from './closedBook.fixture.mjs';

test('a member\'s book is their accounts, their people and the deals on them', async () => {
  const book = await requestBook(closedWorld(), WS, mina());
  for (const id of Object.values(MINE)) assert.ok(book.has(id), id);
  for (const id of Object.values(THEIRS)) assert.ok(!book.has(id), id);
  assert.equal(await requestBook(closedWorld(), WS, ada()), null, 'an admin reads the whole workspace');
  assert.equal(await requestBook(closedWorld({ open: true }), WS, mina()), null, 'an open workspace has no book');
});

test('admin in another workspace is not admin here (GET-1757)', async () => {
  const book = await requestBook(closedWorld(), WS, minaFromElsewhere());
  assert.ok(book, 'held to a book, not the whole workspace');
  assert.ok(book.has(MINE.company));
  assert.ok(!book.has(THEIRS.company));
  const scope = await getVisibilityScope(closedWorld(), WS, minaFromElsewhere());
  assert.equal(scope.restrict, true);
});

test('requestOpens: a person, company or deal must be in the book; a custom record need only not be private', async () => {
  const db = closedWorld();
  assert.equal(await requestOpens(db, WS, mina(), MINE.person, 'person'), true);
  assert.equal(await requestOpens(db, WS, mina(), THEIRS.person, 'person'), false);
  assert.equal(await requestOpens(db, WS, mina(), THEIRS.deal, 'deal'), false);
  assert.equal(await requestOpens(db, WS, mina(), RECORD, 'record'), true);
  assert.equal(await requestOpens(db, WS, ada(), THEIRS.person, 'person'), true);
  const keep = await requestOpener(db, WS, mina());
  assert.deepEqual([MINE.company, THEIRS.company].filter(id => keep(id, 'company')), [MINE.company]);
  assert.equal(keep(RECORD, 'record'), true);
});
