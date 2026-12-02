// Why it fits (GET-1477): each account a Play finds gets one line, checked against the ICP in the Brain,
// once per account and ICP, written onto the Play's row.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { memDb } from './memDb.mjs';

const { parseFits, fitPrompt, fitLine, fillFits, brainIcp } = await import('../src/lib/playFit.mjs');
const { shapePlayRow } = await import('../src/lib/plays.mjs');

const ICP = '---\ntitle: ICP\n---\n\nB2B SaaS, 20 to 200 people, sales team of 5+, on HubSpot.\n\n## Not a fit when\n\nAgencies.';

test('parseFits keeps known ids, one clipped line each; a missing fits is a fit', () => {
  const got = parseFits('Here: [{"id":"a","fits":true,"line":"60 people, HubSpot, 8 AEs."},{"id":"b","fits":false,"line":"An agency"},{"id":"zz","fits":true,"line":"x"},{"id":"c","line":""}]', ['a', 'b', 'c']);
  assert.deepEqual([...got.keys()], ['a', 'b']);
  assert.deepEqual(got.get('a'), { fits: true, line: '60 people, HubSpot, 8 AEs' });
  assert.equal(fitLine(got.get('b')), 'Not a fit: An agency');
  assert.equal(parseFits('no json', ['a']).size, 0);
});

test('the prompt carries the ICP and every account with what we know', () => {
  const p = fitPrompt('B2B SaaS', [{ id: 'a', name: 'Brightwater', domain: 'brightwater.io', industry: 'Software', employees: 60, known: 'VP Sales' }]);
  assert.match(p, /B2B SaaS/);
  assert.match(p, /id=a \| Brightwater \(brightwater\.io\) \| Software \| 60 people \| known: VP Sales/);
});

test('fillFits writes a line onto each row once per ICP; an account on two rows is asked once', async () => {
  const db = memDb({
    workspace_context_files: [{ workspace_id: 'ws', path: 'brain/icp/core.md', body: ICP }],
    companies: [{ id: 'co1', workspace_id: 'ws', industry: 'Software', employee_count: 60 }],
    ri_recommendations: [
      { id: 'r1', workspace_id: 'ws', evidence: { account: { id: 'co1', name: 'Brightwater' }, cells: {} } },
      { id: 'r2', workspace_id: 'ws', evidence: { account: { id: 'co1', name: 'Brightwater' }, cells: {} } },
    ],
  });
  const icp = await brainIcp(db, 'ws');
  assert.ok(icp?.hash);
  let asked = 0;
  const ask = async (prompt) => { asked++; assert.match(prompt, /60 people/); return '[{"id":"co1","fits":true,"line":"60 people on HubSpot with 8 AEs"}]'; };
  const kept = db.tables.ri_recommendations.map((r) => ({ ...r }));
  assert.equal(await fillFits(db, 'ws', 'deal-went-quiet', kept, { ask }), 2);
  assert.equal(asked, 1);
  const row = shapePlayRow({ ...db.tables.ri_recommendations[0], status: 'open' });
  assert.equal(row.cells.fit_line, '60 people on HubSpot with 8 AEs');
  // Same ICP: nothing asked again.
  assert.equal(await fillFits(db, 'ws', 'deal-went-quiet', db.tables.ri_recommendations.map((r) => ({ ...r })), { ask }), 0);
  assert.equal(asked, 1);
});

test('no ICP in the Brain: nothing is checked', async () => {
  const db = memDb({ workspace_context_files: [], ri_recommendations: [] });
  assert.equal(await fillFits(db, 'ws', 'owes-reply', [{ id: 'r', evidence: { account: { id: 'x' } } }], { ask: async () => { throw new Error('asked'); } }), 0);
});
