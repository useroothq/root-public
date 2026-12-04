// Ready-made Plays (GET-1469).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { memDb } from './memDb.mjs';
import { movedRows, quietRows, syncPlay, actOnPlayRow, PLAYS } from '../src/lib/plays.mjs';

const NOW = Date.parse('2026-11-20T12:00:00Z');
const ago = (d) => new Date(NOW - d * 86400e3).toISOString();

test('every Play names its steps and the columns each adds', () => {
  for (const p of PLAYS) {
    assert.ok(p.steps.length >= 3, p.slug);
    assert.ok(p.steps.every((s) => s.columns.length), p.slug);
  }
});

test('champion moved jobs: someone who left an account with deals and joined a new company', () => {
  const rows = movedRows({
    now: NOW,
    changes: [
      { person_entity_id: 'maya', company_entity_id: 'brex', company_name: 'Brex', change: 'left', said_at: ago(30) },
      { person_entity_id: 'maya', company_entity_id: 'ramp', company_name: 'Ramp', change: 'joined', role: 'VP Sales', said_at: ago(21) },
      // left a company with no deals: not someone you worked with
      { person_entity_id: 'tom', company_entity_id: 'acme', company_name: 'Acme', change: 'left', said_at: ago(10) },
      { person_entity_id: 'tom', company_entity_id: null, company_name: 'Globex', change: 'joined', said_at: ago(9) },
      // moved too long ago
      { person_entity_id: 'old', company_entity_id: 'brex', company_name: 'Brex', change: 'left', said_at: ago(400) },
      { person_entity_id: 'old', company_entity_id: null, company_name: 'Initech', change: 'joined', said_at: ago(390) },
    ],
    dealCompanies: new Set(['brex']),
    people: new Map([['maya', { name: 'Maya Chen', email: 'maya@ramp.com' }]]),
    accounts: new Map([['ramp', { name: 'Ramp', domain: 'ramp.com' }], ['brex', { name: 'Brex', domain: 'brex.com' }]]),
    icp: new Map([['ramp', { score: 86 }]]),
  });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].why, 'Worked with you at Brex. Joined Ramp as VP Sales.');
  assert.deepEqual([rows[0].cells.was_at, rows[0].cells.now_at, rows[0].cells.role, rows[0].cells.score], ['Brex', 'Ramp', 'VP Sales', 86]);
  assert.deepEqual(rows[0].account, { id: 'ramp', name: 'Ramp', domain: 'ramp.com' });
});

test('deal went quiet: one row per stalled deal, with who to write to', () => {
  const [r] = quietRows([{ kind: 'stalled', target_id: 'd1', days: 14, since: ago(14), account: { id: 'c1', name: 'Harborline' }, person: { id: 'p1', name: 'Dana' }, deal: { name: 'Pilot', stage: 'Proposal', value: 12000 }, last: { title: 'Pricing call' }, icp: { score: 88 } }]);
  assert.equal(r.why, 'No call or email for 14 days at Proposal. Dana is who you last talked to.');
  assert.deepEqual([r.cells.deal, r.cells.person, r.cells.last_title, r.cells.score], ['Pilot', 'Dana', 'Pricing call', 88]);
});

test('a decision sticks across runs; a waiting row whose reason is gone drops off', async () => {
  const db = memDb({ ri_recommendations: [] });
  const stalled = [{ kind: 'stalled', target_id: 'd1', days: 14, since: ago(14), account: { id: 'c1', name: 'A' }, person: null, deal: { name: 'X' } },
    { kind: 'stalled', target_id: 'd2', days: 10, since: ago(10), account: { id: 'c2', name: 'B' }, person: null, deal: { name: 'Y' } }];
  const req = { internalUserId: 'u1', viewerScope: 'admin' };
  let inbox = stalled;
  const deps = { inbox: async () => inbox };
  const first = await syncPlay(db, 'ws', req, 'deal-went-quiet', { now: NOW, deps });
  assert.deepEqual(first.counts, { waiting: 2, approved: 0, skipped: 0 });
  assert.equal(await actOnPlayRow(db, 'ws', 'deal-went-quiet', first.rows[0].id, 'approve', req), true);
  inbox = [];   // both deals got worked
  const second = await syncPlay(db, 'ws', req, 'deal-went-quiet', { now: NOW, deps });
  assert.deepEqual(second.counts, { waiting: 0, approved: 1, skipped: 0 });
  await assert.rejects(() => actOnPlayRow(db, 'ws', 'deal-went-quiet', first.rows[0].id, 'send'));
});

test('you owe a reply: the Inbox rows of that kind, why now in their words', async () => {
  const db = memDb({ ri_recommendations: [] });
  const inbox = [{ kind: 'reply', key: 'reply:2026-11-04', target_id: 'p1', signal: 'Wrote 16 days ago, no reply', days: 16, since: ago(16), person: { id: 'p1', name: 'Priya Nair' }, account: { id: 'c1', name: 'Brex' }, icp: { score: 88 } }];
  const r = await syncPlay(db, 'ws', { viewerScope: 'admin' }, 'owes-reply', { now: NOW, deps: { inbox: async (_s, _w, _r, o) => (o.only === 'reply' ? inbox : []) } });
  assert.equal(r.rows.length, 1);
  assert.equal(r.rows[0].why, 'Wrote 16 days ago, no reply');
  assert.deepEqual([r.rows[0].cells.person, r.rows[0].cells.account, r.rows[0].cells.score], ['Priya Nair', 'Brex', 88]);
});

test('every ready-made Play is on by default; pausing keeps the rest on, pausing all keeps none (GET-1477)', async () => {
  const { enabledPlays, setPlayEnabled } = await import('../src/lib/plays.mjs');
  const ALL = ['owes-reply', 'promised-follow-up', 'deal-went-quiet', 'champion-moved-jobs'];
  const db = memDb({ workspaces: [{ id: 'ws', ready_plays: [] }] });
  assert.deepEqual(await enabledPlays(db, 'ws'), ALL);
  assert.deepEqual(await setPlayEnabled(db, 'ws', 'deal-went-quiet', false), ['owes-reply', 'promised-follow-up', 'champion-moved-jobs']);
  for (const s of ['owes-reply', 'promised-follow-up', 'champion-moved-jobs']) await setPlayEnabled(db, 'ws', s, false);
  assert.deepEqual(await enabledPlays(db, 'ws'), []);
  assert.deepEqual(await setPlayEnabled(db, 'ws', 'owes-reply', true), ['owes-reply']);
  for (const s of ALL) await setPlayEnabled(db, 'ws', s, true);
  assert.deepEqual(await enabledPlays(db, 'ws'), ALL);
  await assert.rejects(() => setPlayEnabled(db, 'ws', 'made-up', true), /unknown_play/);
});
