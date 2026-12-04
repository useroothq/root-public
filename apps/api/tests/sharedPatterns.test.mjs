// Shared memory is the team's, raw data is the people's (GET-1774). On "Owners only" a rep cannot open an
// account outside their book, but what the team learned there still reaches them as patterns: the fact counts
// and its text shows, unnamed, with no quote. A teammate's personal record and a personal fact never do.
//
// Run: cd apps/api && node --test --test-force-exit tests/sharedPatterns.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { viewerScope } from '../src/routes/api/memoryTopics.mjs';
import { pointSources } from '../../../packages/core/dist/memory/topics.mjs';
import { closedWorld, WS, MINE, THEIRS, mina, ada } from './closedBook.fixture.mjs';

const FACT = { mine: 'f0000000-0000-4000-8000-000000000001', theirs: 'f0000000-0000-4000-8000-000000000002', personal: 'f0000000-0000-4000-8000-000000000003' };
const note = (id, entity_id, metadata) => ({ id, workspace_id: WS, entity_id, property: 'note.pain', value: { content: 'x', metadata } });

function world(opts) {
  const db = closedWorld(opts);
  db.tables.claims.push(
    note(FACT.mine, MINE.person, { owner_user_id: 'u-mina', conversation_class: 'business' }),
    note(FACT.theirs, THEIRS.person, { owner_user_id: 'u-rex', conversation_class: 'business' }),
    note(FACT.personal, THEIRS.person, { owner_user_id: 'u-rex', visibility: 'personal' }),
  );
  return db;
}

test('Owners only: a teammate\'s shared fact reaches Mina, unnamed; his personal fact does not', async () => {
  const scope = await viewerScope({ db: world(), ws: WS }, mina());
  assert.ok(scope.visibleFacts.has(FACT.mine));
  assert.ok(scope.visibleFacts.has(FACT.theirs), 'the team learns from Rex\'s call');
  assert.ok(scope.anonFacts.has(FACT.theirs) && !scope.anonFacts.has(FACT.mine));
  assert.ok(!scope.blockedFacts.has(FACT.theirs), 'it no longer hides the points built on it');
  assert.ok(scope.hidden.has(THEIRS.person) && scope.hidden.has(THEIRS.company), 'the account is still not named or linked');
  assert.ok(!scope.visibleFacts.has(FACT.personal), 'a personal fact stays with its owner');
});

test('an admin and an open workspace read everything named, as before', async () => {
  for (const [db, req] of [[world(), ada()], [world({ open: true }), mina()]]) {
    const scope = await viewerScope({ db, ws: WS }, req);
    assert.ok(scope.visibleFacts.has(FACT.theirs));
    assert.equal(scope.anonFacts.size, 0);
    assert.ok(!scope.hidden.has(THEIRS.person));
  }
});

test('an unnamed fact shows its text but never a quote', () => {
  const said = 'We cannot sign before the security review is done.';
  const facts = new Map([[FACT.theirs, { id: FACT.theirs, entity_id: THEIRS.person, content: 'Security review blocks signing', quote: said,
    said_at: '2026-11-20T10:00:00Z', metadata: { owner_user_id: 'u-rex', conversation_class: 'business', speaker: 'Otto Lind' } }]]);
  const base = { visibleFacts: new Set([FACT.theirs]), hidden: new Set([THEIRS.person]), names: new Map([[THEIRS.person, 'Otto Lind']]) };
  const [anon] = pointSources(facts, { ...base, anonFacts: new Set([FACT.theirs]), viewerUserId: 'u-mina' });
  assert.equal(anon.content, 'Security review blocks signing');
  assert.equal(anon.quote, null);
  assert.equal(anon.who, null);
  const [own] = pointSources(facts, { ...base, anonFacts: new Set([FACT.theirs]), viewerUserId: 'u-rex' });
  assert.equal(own.quote, said, 'Rex reads his own words');
});
