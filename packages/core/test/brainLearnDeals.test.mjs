// The GTM Brain learns from closed deals (GET-1414): win/loss rows and closed deals in, suggested
// updates to icp/<segment>.md, VALUE-PROP.md, competitors/<name>.md and objections/<name>.md out.
// Thresholds, the quote rule (proven reasons, the buyer's words, never a CRM field), dedup, and the
// daily run carrying the ICP model.
//
// Run: pnpm --filter @useroothq/core build && node --test packages/core/test/brainLearnDeals.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { winLossRow, quotesOfCell, icpDealProposals, proofPointProposals, competitorDealProposals, objectionCostProposals, lossNames, brainPaths,
  DEAL_RULES, learnFromMemory, listProposals, saveItem, decideProposal, dismissedLately, getFile } from '../dist/brain/index.mjs';
import { memDb } from './helpers/memDb.mjs';

const WS = 'ws1';
const row = (name, wl, main, extra = {}) => winLossRow({ id: `r-${name}`, name, values: {
  won_lost: wl, main_reason: main, confidence: 'Proven', quotes: `"We were live in two weeks and the board saw it." (Dana Whitlow, Call with Dana, 12 Mar)`,
  hubspot_url: `https://app.hubspot.example/deal/${name.length}`, closed_on: '2026-10-01', ...extra } });

test('a Win/loss row: outcome, themes, proven quotes only, never a CRM field or a rep note', () => {
  const r = row('Harborline', 'Won', 'Urgent pain', { secondary: 'Speed; Product fit' });
  assert.equal(r.outcome, 'won');
  assert.deepEqual(r.themes, ['Urgent pain', 'Speed', 'Product fit']);
  assert.equal(r.quotes[0].label, 'Dana Whitlow, Call with Dana, 12 Mar');
  assert.deepEqual(quotesOfCell('"Too pricey" (Rep, HubSpot closed lost reason)\n"Fine" (Leo, rep note, 3 Apr)'), []);
  assert.deepEqual(row('Fernpoint', 'Won', 'Urgent pain', { confidence: 'Hunch' }).quotes, [], 'a hunch is no proof point');
  assert.equal(row('Meridian', 'Lost', 'Not enough evidence').main, null);
  assert.equal(winLossRow({ name: 'x', values: { won_lost: '' } }), null);
});

test('paths come from the store, so the brain layout decides them', () => {
  assert.match(brainPaths.valueProp(), /VALUE-PROP\.md$/);
  assert.equal(brainPaths.icp('Mid-market'), 'brain/icp/mid-market.md');
  assert.match(brainPaths.icp(null), /^brain\/icp\//);
  assert.equal(brainPaths.competitor('Tallyline'), 'brain/competitors/tallyline.md');
  assert.equal(brainPaths.objection('Too expensive'), 'brain/objections/too-expensive.md');
});

const deal = (name, outcome, features) => ({ name, outcome, features, company_id: `co-${name}`, url: null });

test('icp: a trait needs 5 deals and a 20 point gap; a segment with 10 deals gets its own file', () => {
  const deals = [];
  for (let i = 0; i < 6; i++) deals.push(deal(`Fin${i}`, i < 5 ? 'won' : 'lost', { industry: 'Fintech', segment: 'Mid-market', employee_range: '50-199' }));
  for (let i = 0; i < 6; i++) deals.push(deal(`Ret${i}`, i < 1 ? 'won' : 'lost', { industry: 'Retail', segment: 'Mid-market', employee_range: '50-199' }));
  const out = icpDealProposals({ deals });
  const seg = out.find(p => p.path === 'brain/icp/mid-market.md');
  assert.ok(seg, out.map(p => p.path).join());
  assert.match(seg.body, /^## Wins and losses\n\n- Mid-market: won 6 of 12 closed deals \(50%/);
  assert.match(seg.body, /- Industry Fintech: won 5 of 6 \(83%, against 50% for all\)\. Won: Fin0, Fin1, Fin2, Fin3 and 1 more/);
  assert.match(seg.body, /- Industry Retail: won 1 of 6 \(17%/);
  assert.ok(!/employees/.test(seg.body), 'a trait every deal has separates nothing');
  assert.deepEqual(seg.evidence.counts, { deals: 12, won: 6, lost: 6 });
  assert.equal(icpDealProposals({ deals: deals.slice(0, 9) }).length, 0, 'fewer than 10 closed deals: no ICP suggestion');
});

test('value prop: proof points from won deals, a theme behind 2 deals, added to what the file says', () => {
  const rows = [row('Harborline', 'Won', 'Urgent pain'), row('Fernpoint', 'Won', 'Urgent pain', { quotes: '"Forecasting had to be fixed before the board meeting." (Mira Holt, Call with Mira, 2 Apr)' }),
    row('Meridian', 'Won', 'Price'), row('Brightwell', 'Lost', 'Timing')];
  const [p] = proofPointProposals({ rows, current: '# Value prop\n\n## Proof points\n\n- Live in a week (case study)' });
  assert.equal(p.path, brainPaths.valueProp());
  assert.match(p.body, /^## Proof points\n\n- Live in a week \(case study\)\n- Urgent pain \(2 won deals\): "We were live in two weeks and the board saw it\." \(Dana Whitlow, Call with Dana, 12 Mar; Harborline\)/);
  assert.ok(!p.body.includes('Price ('), 'one won deal is not a theme');
  assert.equal(proofPointProposals({ rows, current: p.body }).length, 0, 'nothing new: no suggestion');
});

test('competitors: 3 deals for a rate; counts, reasons and deal links; an archived one stays out', () => {
  const rows = [row('A1', 'Lost', 'Lost to a competitor: Tallyline', { competitor: 'Tallyline', secondary: 'Price or budget' }),
    row('A2', 'Lost', 'Lost to a competitor: Tallyline', { competitor: 'Tallyline', secondary: 'Price or budget' }),
    row('A3', 'Won', 'Product fit', { competitor: 'Tallyline' }),
    row('B1', 'Lost', 'Lost to a competitor: Quillstone', { competitor: 'Quillstone' }), row('B2', 'Won', 'Speed', { competitor: 'Quillstone' })];
  const items = [{ id: 'c1', title: 'Tallyline', path: 'brain/competitors/tallyline.md', status: 'live', section: 'competitors' }];
  const out = competitorDealProposals({ rows, items });
  assert.equal(out.length, 1, 'two deals is not a rate');
  assert.equal(out[0].item_id, 'c1');
  assert.match(out[0].body, /^## Win\/loss\n\n- Won 1 of 3 deals against Tallyline \(33%\), lost 2\n- Why we win: Product fit \(1\)\n- Why we lose: Price or budget \(2\)\n- Won: \[A3\]\(https:/);
  assert.deepEqual(out[0].fields, { deals: 3 });
  assert.deepEqual(out[0].evidence.counts, { deals: 3, won: 1, lost: 2 });
  assert.equal(competitorDealProposals({ rows, items: [{ ...items[0], status: 'archived' }] }).length, 0);
  const fresh = competitorDealProposals({ rows: [...rows, row('B3', 'Lost', 'Lost to a competitor: Quillstone', { competitor: 'Quillstone' })], items });
  assert.equal(fresh.find(p => p.title === 'Quillstone')?.path, 'brain/competitors/quillstone.md', 'a new competitor file once it is on 3 deals');
});

test('objections: which ones cost deals, proven by the buyer or only raised (a hunch)', () => {
  const items = [{ id: 'o1', title: 'Too expensive per seat', path: 'brain/objections/too-expensive-per-seat.md', status: 'live' },
    { id: 'o2', title: 'Security review', path: 'brain/objections/security-review.md', status: 'live' }];
  const rows = [row('L1', 'Lost', 'Price or budget'), row('L2', 'Lost', 'Price or budget', { confidence: 'Hunch' }), row('L3', 'Lost', 'Timing'), row('W1', 'Won', 'Price')];
  assert.equal(lossNames('Too expensive per seat', rows[0]), true);
  assert.equal(lossNames('Security review', rows[0]), false);
  const out = objectionCostProposals({ rows, items, raisedAtLost: new Map([['Security review', ['L3']], ['Too expensive per seat', ['L1', 'L9']]]) });
  const price = out.find(p => p.item_id === 'o1');
  assert.match(price.body, /- Named as a reason in 2 lost deals, 1 proven by the buyer's words: \[L1\]/);
  assert.match(price.body, /- Raised on calls at 1 more deal that was lost, not named as the reason \(a hunch\): L9/);
  assert.equal(price.reason, 'Cost 3 lost deals, 1 proven');
  assert.equal(out.find(p => p.item_id === 'o2'), undefined, 'one lost deal is not enough');
});

test('a dismissed deals suggestion comes back only with more deals behind it', () => {
  const d = [{ path: 'brain/competitors/tallyline.md', decided_at: '2026-11-10T00:00:00Z', evidence: { counts: { deals: 3, won: 1, lost: 2 } } }];
  const now = Date.parse('2026-11-18T00:00:00Z');
  assert.equal(dismissedLately({ path: 'brain/competitors/tallyline.md', evidence: { counts: { deals: 3, won: 1, lost: 2 } } }, d, { now }), true);
  assert.equal(dismissedLately({ path: 'brain/competitors/tallyline.md', evidence: { counts: { deals: 4, won: 1, lost: 3 } } }, d, { now }), false);
  assert.equal(DEAL_RULES.competitorDeals, 3);
});

// The loader: the Win/loss table (records) and closed deals in a small database.
function seed() {
  const entities = [], claims = [];
  const rec = (id, name, values) => {
    entities.push({ id, workspace_id: WS, type: 'record', object: 'win_loss', status: 'active', created_at: '2026-10-02T00:00:00Z' });
    claims.push({ id: `${id}-n`, workspace_id: WS, entity_id: id, property: 'name', value: name, invalid_at: null });
    for (const [k, v] of Object.entries(values)) claims.push({ id: `${id}-${k}`, workspace_id: WS, entity_id: id, property: `field.${k}`, value: { value: v }, invalid_at: null });
  };
  const q = '"We were live in two weeks and the board saw it." (Dana Whitlow, Call with Dana, 12 Mar)';
  rec('w1', 'Harborline', { won_lost: 'Won', main_reason: 'Urgent pain', confidence: 'Proven', quotes: q, competitor: 'Tallyline', deal_id: 'd1' });
  rec('w2', 'Fernpoint', { won_lost: 'Won', main_reason: 'Urgent pain', confidence: 'Proven', quotes: '"Our forecast had to be right by March." (Mira Holt, Call with Mira, 2 Apr)', competitor: 'Tallyline', deal_id: 'd2' });
  rec('w3', 'Meridian', { won_lost: 'Lost', main_reason: 'Lost to a competitor: Tallyline', confidence: 'Proven', quotes: '"Tallyline was half the price." (Leo Park, Call with Leo, 9 Apr)', competitor: 'Tallyline', deal_id: 'd3' });
  return { entities, claims };
}

test('the daily run turns closed deals into suggestions, alongside the ICP model', async () => {
  const { entities, claims } = seed();
  const db = memDb({ workspaces: [{ id: WS, name: 'Root' }], entities, claims, observations: [],
    companies: [{ id: 'co-h', workspace_id: WS, name: 'Harborline' }, { id: 'co-f', workspace_id: WS, name: 'Fernpoint' }, { id: 'co-m', workspace_id: WS, name: 'Meridian' }],
    deal_outcomes: [{ workspace_id: WS, entity_id: 'co-h', outcome: 'won', closed_at: '2026-10-01T00:00:00Z' }, { workspace_id: WS, entity_id: 'co-m', outcome: 'lost', closed_at: '2026-10-01T00:00:00Z' }] });
  await saveItem(db, WS, { section: 'competitors', title: 'Tallyline', body: 'A call recorder.' }, { kind: 'person', userId: 'u1' });
  let asked = 0;
  const r = await learnFromMemory(db, WS, { now: Date.parse('2026-11-18T00:00:00Z'), icpModel: async () => { asked++; return { signals: [] }; } });
  assert.equal(asked, 1, 'the ICP model is read in the same run');
  const props = await listProposals(db, WS);
  // A competitor's win/loss from closed deals is written into its file (GET-1477), not suggested.
  assert.ok(!props.some(p => p.path === 'brain/competitors/tallyline.md'), props.map(p => p.path).join());
  const comp = await getFile(db, WS, 'brain/competitors/tallyline.md', {});
  assert.match(comp.body, /## Win\/loss\n\n- Won 2 of 3 deals against Tallyline \(67%\), lost 1/);
  const vp = props.find(p => p.path === brainPaths.valueProp());
  assert.match(vp.body, /Urgent pain \(2 won deals\): "We were live in two weeks/);
  assert.equal(r.by.competitors, 1);
  assert.equal(r.logged, 1);
  // The next run with the same deals writes nothing new.
  const before = comp.body;
  await learnFromMemory(db, WS, { now: Date.parse('2026-11-19T00:00:00Z'), icpModel: false });
  assert.equal((await getFile(db, WS, 'brain/competitors/tallyline.md', {})).body, before);
});

test('a teammate\'s personal Win/loss record never feeds the brain', async () => {
  const W2 = 'ws-private';
  const { entities, claims } = seed();
  for (const r of [...entities, ...claims]) r.workspace_id = W2;
  const db = memDb({ workspaces: [{ id: W2, name: 'Root' }], entities, claims, observations: [], deal_outcomes: [] });
  // The team reader hides the records someone keeps personal (private_entity_ids): here the lost deal.
  db.rpc = () => Promise.resolve({ data: [{ entity_id: 'w3', kind: 'personal' }], error: null });
  await saveItem(db, W2, { section: 'competitors', title: 'Tallyline', body: 'A call recorder.' }, { kind: 'person', userId: 'u1' });
  await learnFromMemory(db, W2, { now: Date.parse('2026-11-18T00:00:00Z'), icpModel: false });
  const props = await listProposals(db, W2);
  assert.equal(props.filter(p => p.path === 'brain/competitors/tallyline.md').length, 0, 'two deals left: no rate');
  assert.ok(!props.some(p => String(p.body).includes('half the price')));
});
