// Objections and competitors from calls are written, not suggested (GET-1477): the daily loop accepts
// its own suggestions for those two folders, noted "From your calls". Personas, the market and the ICP
// stay suggestions, and so does what an agent proposes.
//
// Run: pnpm --filter @useroothq/core build && node --test packages/core/test/brainLogged.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { propose, migrateBrain, getFile, writeLogged, isLogged, LOGGED_NOTE } from '../dist/brain/index.mjs';
import { memDb } from './helpers/memDb.mjs';

const WS = 'ws1';
const SYSTEM = { kind: 'system', userId: null };
const AGENT = { userId: 'u1', kind: 'agent' };
const CALL = { quotes: [{ text: 'Your price is double what we pay now', source_ref: 'call:1', account: 'Brightwater' }], counts: { mentions: 2, accounts: 2 } };
const seats = () => ({ workspaces: [{ id: WS, name: 'Harborline' }], workspace_members: [{ workspace_id: WS, user_id: 'u1', role: 'owner' }], users: [{ id: 'u1', name: 'Dana Whitlow' }] });

test('objections and competitors from calls are written; personas and agent suggestions wait', async () => {
  const db = memDb(seats());
  await migrateBrain(db, WS);
  await propose(db, WS, { section: 'objections', title: 'Price', body: 'Too expensive next to what they pay now.', evidence: CALL }, SYSTEM, { origin: 'memory', reason: 'New objection: raised 2 times at 2 accounts' });
  await propose(db, WS, { section: 'competitors', title: 'Tidewater', body: '# Tidewater\n\nNamed by buyers on 2 conversations.', evidence: CALL }, SYSTEM, { origin: 'memory', reason: 'New competitor' });
  await propose(db, WS, { section: 'personas', title: 'Fleet manager', body: 'Runs the depot.', evidence: CALL }, SYSTEM, { origin: 'memory' });
  await propose(db, WS, { section: 'objections', title: 'Security review', body: 'Needs SOC 2.', evidence: CALL }, AGENT, { origin: 'agent' });

  assert.equal(await writeLogged(db, WS), 2);
  const price = await getFile(db, WS, 'brain/objections/price.md', {});
  assert.ok(price?.body?.includes('Too expensive'), 'the objection file is written');
  assert.ok(await getFile(db, WS, 'brain/competitors/tidewater.md', {}), 'the competitor file is written');
  const left = db.tables.brain_proposals.filter(p => p.status === 'proposed').map(p => p.path).sort();
  assert.deepEqual(left, ['brain/objections/security-review.md', 'brain/personas/fleet-manager.md']);
  const notes = JSON.stringify(db.tables.workspace_context_file_versions ?? []);
  assert.match(notes, new RegExp(LOGGED_NOTE));
  // Idempotent: nothing left to write.
  assert.equal(await writeLogged(db, WS), 0);
});

test('isLogged: only the loop\'s own objection and competitor suggestions', () => {
  assert.equal(isLogged({ section: 'objections', origin: 'memory' }), true);
  assert.equal(isLogged({ section: 'competitors', origin: 'memory' }), true);
  assert.equal(isLogged({ section: 'competitors', origin: 'agent' }), false);
  assert.equal(isLogged({ section: 'market', origin: 'memory' }), false);
  assert.equal(isLogged({ section: 'objections', origin: 'memory', fields: { merge: { sources: [] } } }), false);
});
