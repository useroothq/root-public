// Thumbs on a Play's leads, from the app (GET-1524).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { recordLeadVerdict, leadVerdictsFor, clearLeadVerdict, playLeadStats, learnNow, leadDecisionId } from '../dist/db/leadFeedback.mjs';
import { memDb } from './helpers/memDb.mjs';

const WS = 'ws1';
const thumb = (db, entityId, verdict, extra = {}) => recordLeadVerdict(db, WS, { entityId, playId: 'p1', verdict, surface: 'app', ...extra });

test('a thumb is read back for the rows on screen, and only for this Play', async () => {
  const db = memDb({});
  await thumb(db, 'e1', 'accepted');
  await thumb(db, 'e2', 'rejected', { note: 'too big' });
  await recordLeadVerdict(db, WS, { entityId: 'e3', playId: 'other', verdict: 'accepted' });
  const v = await leadVerdictsFor(db, WS, 'p1', ['e1', 'e2', 'e3', 'e4']);
  assert.deepEqual(v.get('e1'), { verdict: 'up', note: null });
  assert.deepEqual(v.get('e2'), { verdict: 'down', note: 'too big' });
  assert.equal(v.has('e3'), false, 'judged on another Play, not this one');
  assert.equal(v.has('e4'), false, 'never judged');
});

test('a second thumb changes the first; taking it back leaves the lead unjudged', async () => {
  const db = memDb({});
  await thumb(db, 'e1', 'rejected', { note: 'agency' });
  await thumb(db, 'e1', 'accepted');
  assert.equal((await leadVerdictsFor(db, WS, 'p1', ['e1'])).get('e1').verdict, 'up');
  assert.equal(db.tables.ri_decisions.filter((r) => r.decision_id === leadDecisionId('p1', 'e1')).length, 1, 'one row, not two');
  await clearLeadVerdict(db, WS, 'p1', 'e1');
  assert.equal((await leadVerdictsFor(db, WS, 'p1', ['e1'])).has('e1'), false);
  assert.equal((await playLeadStats(db, WS, 'p1')).total, 0, 'a taken-back thumb counts toward neither side');
});

test('the Play\'s counts, and whether the Brain has enough to learn from', async () => {
  const db = memDb({});
  for (let i = 0; i < 7; i++) await thumb(db, `k${i}`, 'accepted');
  for (let i = 0; i < 3; i++) await thumb(db, `d${i}`, 'rejected');
  await recordLeadVerdict(db, WS, { entityId: 'x', playId: 'other', verdict: 'accepted' });
  const s = await playLeadStats(db, WS, 'p1');
  assert.equal(s.kept, 7);
  assert.equal(s.dropped, 3);
  assert.equal(s.total, 10, 'another Play\'s thumb is not counted here');
  assert.equal(s.enough, true);
});

test('learning runs at the floor and every five after, not on every click', () => {
  assert.equal(learnNow({ total: 9, floor: 10 }), false);
  assert.equal(learnNow({ total: 10, floor: 10 }), true);
  assert.equal(learnNow({ total: 11, floor: 10 }), false);
  assert.equal(learnNow({ total: 15, floor: 10 }), true);
  assert.equal(learnNow({ total: 0 }), false);
});

test('the row a person judged is kept, so the Brain learns from what they saw', async () => {
  const db = memDb({});
  await thumb(db, 'e1', 'rejected', { note: 'too big', row: { name: 'Harborline', employees: 900, nested: { x: 1 } } });
  const row = db.tables.ri_decisions[0];
  assert.deepEqual(row.payload.row, { name: 'Harborline', employees: 900 }, 'nested values are dropped');
  assert.equal(row.verdict_note, 'too big');
  assert.equal(row.correction_kind, 'rule', 'a no is a standing rule about who to leave out');
});
