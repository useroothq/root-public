// A draft on every row (GET-1479): the Plays about writing to someone draft the email, once per waiting
// row with a person, kept on the row; none when usage is paused.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { memDb } from './memDb.mjs';

const { fillDrafts, rowDraftRequest, draftsFor } = await import('../src/lib/playDraft.mjs');
const { shapePlayRow } = await import('../src/lib/plays.mjs');

const row = (id, over = {}) => ({ id, workspace_id: 'ws', status: 'open', text: 'No call or email for 12 days at Proposal.',
  evidence: { account: { id: 'co1', name: 'Brightwater' }, person: { id: 'p1', name: 'Priya Nair' }, cells: { deal: 'Brightwater pilot', stage: 'Proposal', last_title: 'Pricing call' }, fit: { fits: true, line: 'x', icp: 'h' } }, ...over });

test('which Plays draft, and what the drafter is told', () => {
  assert.equal(draftsFor('deal-went-quiet'), true);
  assert.equal(draftsFor('champion-moved-jobs'), false);
  const p = rowDraftRequest('deal-went-quiet', row('r1'), '{"facts":[]}');
  assert.match(p, /Recipient: Priya Nair at Brightwater/);
  assert.match(p, /No call or email for 12 days/);
  assert.match(p, /Last talked about: Pricing call/);
  assert.match(p, /The deal: Brightwater pilot, at Proposal/);
});

test('waiting rows with a person get one draft each, kept with the fit line; decided rows and rows without a person do not', async () => {
  const db = memDb({ ri_recommendations: [row('r1'), row('r2', { status: 'acted' }), row('r3', { evidence: { account: { id: 'co2' }, person: null } })] });
  let asked = 0;
  const write = async () => { asked++; return { subject: 'Picking up on pricing', body: 'Hi Priya, ...' }; };
  const kept = db.tables.ri_recommendations.map((r) => ({ ...r }));
  assert.equal(await fillDrafts(db, 'ws', 'deal-went-quiet', kept, { write, usage: async () => true }), 1);
  assert.equal(asked, 1);
  const shaped = shapePlayRow(db.tables.ri_recommendations[0]);
  assert.equal(shaped.cells.draft, 'Picking up on pricing');
  assert.equal(shaped.draft.body, 'Hi Priya, ...');
  assert.equal(shaped.cells.fit_line, 'x', 'the fit line is kept');
  // Drafted once: nothing asked again.
  assert.equal(await fillDrafts(db, 'ws', 'deal-went-quiet', db.tables.ri_recommendations.map((r) => ({ ...r })), { write, usage: async () => true }), 0);
  assert.equal(asked, 1);
});

test('no drafts when usage is paused, or for a Play that does not draft', async () => {
  const db = memDb({ ri_recommendations: [row('r1')] });
  const write = async () => { throw new Error('should not draft'); };
  assert.equal(await fillDrafts(db, 'ws', 'deal-went-quiet', [row('r1')], { write, usage: async () => false }), 0);
  assert.equal(await fillDrafts(db, 'ws', 'champion-moved-jobs', [row('r1')], { write, usage: async () => true }), 0);
});
