// The win/loss page (GET-1075): the file's points as drivers, the numbers beside them, and every
// close in the period with its drivers, the CRM's reason against the record, and its timeline.
import { test } from 'node:test';
import assert from 'node:assert/strict';

process.env.ENCRYPTION_KEY ??= 'a'.repeat(64);
const { splitPoint, pointsUnder, recentCloses, buildWinLossPage, repVerdict, salesCycle, monthlyWinRate } = await import('../src/lib/winLossPage.mjs');
const { withTies } = await import('../src/lib/livingFiles.mjs');
const { parseDoc } = await import('../src/lib/livingDoc.mjs');

const NOW = new Date('2026-10-29T12:00:00Z');
const FILE = `# Win/loss

Won 2, lost 2 so far.

## Why we win

**CRM-native.** Harborline kept its CRM as it was.
> ×1, new, last 2026-10-20 · "No migration."

## Why we lose

**Price at scale** (controllable). Fernpoint compared us with the tool it already pays for.
> ×1, strengthening, last 2026-10-15 · "At 40 seats, more than what we have."

- **Security review.** Lumen Labs stalled on SOC 2.
- **No champion.** Nobody above the evaluator joined.

## Recent closes

- 2026-10-20 · Harborline · won · kept its CRM, live in a day
- 2026-10-15 · Fernpoint · lost · price against the incumbent
`;

const deals = [
  { id: 'o1', entity_id: 'a1', deal_id: 'd1', outcome: 'won', opened_at: '2026-10-01T00:00:00Z', closed_at: '2026-10-20T00:00:00Z', value_usd: 9000, account: 'Harborline', domain: 'harborline.example', contacts: ['Ada Moss'], contacts_total: 1 },
  { id: 'o2', entity_id: 'a2', deal_id: 'd2', outcome: 'lost', opened_at: '2026-09-01T00:00:00Z', closed_at: '2026-10-15T00:00:00Z', value_usd: 46000, account: 'Fernpoint', contacts: [], contacts_total: 0 },
  { id: 'o3', entity_id: 'a3', deal_id: 'd3', outcome: 'lost', opened_at: '2026-08-20T00:00:00Z', closed_at: '2026-10-06T00:00:00Z', value_usd: 72000, account: 'Lumen Labs', contacts: [], contacts_total: 0 },
  // The period before, for the change in win rate.
  { id: 'o4', entity_id: 'a4', deal_id: 'd4', outcome: 'lost', opened_at: '2026-06-01T00:00:00Z', closed_at: '2026-07-10T00:00:00Z', value_usd: 5000, account: 'Quarry', contacts: [], contacts_total: 0 },
];

test('a point splits into a short label and its sentence; (controllable) is a tag, not part of the label', () => {
  assert.deepEqual(splitPoint('**Price at scale** (controllable). Lost on seats.'), { label: 'Price at scale', detail: 'Lost on seats.', controllable: true });
  assert.deepEqual(splitPoint('- **Security review.** Stalled on SOC 2.'), { label: 'Security review', detail: 'Stalled on SOC 2.', controllable: false });
  const plain = splitPoint('Buyers who saw their own pipeline scored on the first call signed faster than the rest');
  assert.equal(plain.label, 'Buyers who saw their own pipeline…');
});

test('each paragraph and each bullet is a driver; the evidence line gives count, trend and quote; placeholders are not drivers', () => {
  const doc = parseDoc(FILE);
  const lose = pointsUnder(doc, /why we lose/i);
  assert.deepEqual(lose.map(p => p.label), ['Price at scale', 'Security review', 'No champion']);
  assert.equal(lose[0].count, 1);
  assert.equal(lose[0].trend, 'Rising');
  assert.equal(lose[0].quote, 'At 40 seats, more than what we have.');
  assert.equal(pointsUnder(parseDoc('## Why we win\n\n_No closed deals read yet._\n'), /why we win/i).length, 0);
});

test('recent closes are read by account', () => {
  const m = recentCloses(parseDoc(FILE));
  assert.equal(m.get('fernpoint'), 'price against the incumbent');
});

test('the page: numbers for the period, drivers linked to the deals they name, deals newest first', () => {
  const records = new Map([
    ['d2', { rep_reason: 'Price', events: [{ kind: 'budget_constraint', at: '2026-09-25T00:00:00Z', text: 'Price against the incumbent', quote: 'At 40 seats, more than what we have.' }] }],
    ['d3', { rep_reason: 'Price', events: [{ kind: 'objection_open', at: '2026-09-30T00:00:00Z', text: 'SOC 2 Type II required' }, { kind: 'competitor_named', at: '2026-10-01T00:00:00Z', text: 'Brightlist named', detail: { entity: 'Brightlist' } }] }],
  ]);
  const page = buildWinLossPage({ deals, doc: parseDoc(FILE), records, days: 90, now: NOW });
  assert.equal(page.metrics.closed, 3);
  assert.equal(page.metrics.won, 1);
  assert.equal(page.metrics.lost_value, 118000);
  assert.equal(page.metrics.win_rate, 33.3);
  assert.equal(page.metrics.win_rate_change, 33.3, 'the 90 days before: one loss, 0%');
  assert.deepEqual(page.deals.map(d => d.account), ['Harborline', 'Fernpoint', 'Lumen Labs']);

  const price = page.loss_drivers.find(d => d.label === 'Price at scale');
  assert.deepEqual(price.deal_ids, ['o2']);
  assert.equal(price.controllable, true);
  const fern = page.deals.find(d => d.account === 'Fernpoint');
  assert.deepEqual(fern.drivers, [price.id]);
  assert.equal(fern.summary, 'price against the incumbent');
  assert.deepEqual(fern.rep, { reason: 'Price', verdict: 'confirmed' });
  const lumen = page.deals.find(d => d.account === 'Lumen Labs');
  assert.equal(lumen.rep.verdict, 'not_supported');
  assert.equal(lumen.timeline[0].label, 'Open objection');
  assert.deepEqual(page.competitors, [{ name: 'Brightlist', deals: 1, won: 0, lost: 1, win_rate: 0 }]);
  assert.equal(page.rep_check, null, 'two CRM reasons are too few for the callout');
});

test('the callout needs three CRM reasons of one kind and a disagreement', () => {
  const lost = ['d1', 'd2', 'd3'].map((id, i) => ({ id: `o${i}`, deal_id: id, entity_id: `a${i}`, outcome: 'lost', closed_at: '2026-10-10T00:00:00Z', account: `Acct ${i}` }));
  const records = new Map([
    ['d1', { rep_reason: 'Too expensive', events: [{ kind: 'budget_constraint', at: '2026-10-01T00:00:00Z', text: 'x' }] }],
    ['d2', { rep_reason: 'Price', events: [{ kind: 'budget_constraint', at: '2026-10-01T00:00:00Z', text: 'x' }] }],
    ['d3', { rep_reason: 'Price too high', events: [{ kind: 'objection_open', at: '2026-10-01T00:00:00Z', text: 'SOC 2' }] }],
  ]);
  const page = buildWinLossPage({ deals: lost, doc: null, records, days: 90, now: NOW });
  assert.deepEqual(page.rep_check, { reason: 'Price', total: 3, confirmed: 2, instead: 'Open objection' });
  assert.equal(repVerdict('Went with another vendor', { events: [] }), null, 'nothing on the record: no verdict');
});

test('sales cycle: median days won against lost, by deal size when values exist; win rate by month', () => {
  const rows = salesCycle(deals.slice(0, 3));
  assert.deepEqual(rows[0], { label: 'All deals', won_days: 19, lost_days: 46 });
  assert.ok(rows.some(r => r.label === 'Over $50K' && r.lost_days === 47));
  const months = monthlyWinRate(deals, NOW);
  assert.equal(months.length, 6);
  assert.deepEqual(months.at(-1), { month: '2026-10', closed: 3, win_rate: 33.3 });
});

test('a full page of closes is finished with every close on its last date, so none is skipped (GET-1075)', async () => {
  const rows = [{ id: 'x1', closed_at: '2026-10-01T00:00:00Z' }, { id: 'x2', closed_at: '2026-10-02T00:00:00Z' }];
  const tie = { id: 'x3', closed_at: '2026-10-02T00:00:00Z' };
  const sb = { from: () => { const q = { f: [], select() { return q; }, eq(k, v) { q.f.push(r => r[k] === undefined || r[k] === v); return q; }, in() { return q; }, order() { return q; }, limit() { return q; },
    then(a, b) { return Promise.resolve({ data: [rows[1], tie].filter(r => q.f.every(f => f(r))), error: null }).then(a, b); } }; return q; } };
  assert.deepEqual((await withTies(sb, 'ws', rows, 2)).map(r => r.id), ['x1', 'x2', 'x3']);
  assert.deepEqual((await withTies(sb, 'ws', rows, 5)).map(r => r.id), ['x1', 'x2'], 'a page that is not full ends where the data ends');
});

test('an account is named only as a whole word, and a driver counts only the period it shows', () => {
  const ds = [
    { id: 'r1', entity_id: 'e1', outcome: 'lost', closed_at: '2026-10-10T00:00:00Z', account: 'Ramp' },
    { id: 'r2', entity_id: 'e2', outcome: 'lost', closed_at: '2026-10-11T00:00:00Z', account: 'Fernpoint' },
    { id: 'r3', entity_id: 'e3', outcome: 'lost', closed_at: '2026-03-01T00:00:00Z', account: 'Fernpoint' },
  ];
  const doc = parseDoc('## Why we lose\n\n**Slow ramp up.** Fernpoint took too long to ramp up.\n');
  const page = buildWinLossPage({ deals: ds, doc, days: 90, now: NOW });
  assert.deepEqual(page.loss_drivers[0].deal_ids, ['r2']);
  assert.equal(page.loss_drivers[0].count, 1);
});

test('people at one company are one deal: won if any won, latest close, largest value, every ledger id kept (GET-1078)', async () => {
  const { oneDealPerCompany } = await import('../src/lib/winLossPage.mjs');
  const rows = [
    { id: 'p1', entity_id: 'ada', outcome: 'lost', opened_at: '2026-09-01T00:00:00Z', closed_at: '2026-10-20T00:00:00Z', value_usd: null },
    { id: 'p2', entity_id: 'ben', outcome: 'won', opened_at: '2026-08-15T00:00:00Z', closed_at: '2026-10-26T00:00:00Z', value_usd: 450 },
    { id: 'p3', entity_id: 'cy', outcome: 'lost', opened_at: null, closed_at: '2026-10-26T00:00:00Z', value_usd: null },
  ];
  const out = oneDealPerCompany(rows, new Map([['ada', 'harborline'], ['ben', 'harborline']]));
  assert.equal(out.length, 2);
  const h = out.find(d => d.entity_id === 'harborline');
  assert.deepEqual({ outcome: h.outcome, closed_at: h.closed_at, opened_at: h.opened_at, value_usd: h.value_usd, ids: h.ids },
    { outcome: 'won', closed_at: '2026-10-26T00:00:00Z', opened_at: '2026-08-15T00:00:00Z', value_usd: 450, ids: ['p1', 'p2'] });
  assert.equal(out.find(d => d.entity_id === 'cy').ids[0], 'p3', 'no company: their own row');
});
