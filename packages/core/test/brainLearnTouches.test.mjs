// Learning loops from adherence × resonance (GET-1595): each slice of our touches lands in a quadrant.
// Said the pillar and it landed: scale (proven). Said it and it did not: fix. Went off the Brain and it
// landed: promote the line. Went off it and it did not: coach the rep.
//
// Run: pnpm --filter @useroothq/core build && node --test packages/core/test/brainLearnTouches.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { QUAD, quadrants, touchProposals, learnFromTouches } from '../dist/brain/learnTouches.mjs';
import { OUTCOME_SCORE } from '../dist/brain/resonance.mjs';
import { targetOf, applyChange, readFile } from '../dist/brain/index.mjs';
import { memDb } from './helpers/memDb.mjs';

const WS = 'ws-1';
const DAY = 86_400_000;
const NOW = Date.parse('2026-11-26T10:00:00Z');
const STALE = 'brain/pillars/stale-pipeline.md', SECURITY = 'brain/pillars/security-review.md';
let n = 0;
const t = (o) => ({ id: `t${++n}`, claim_id: `c${n}`, side: 'ours', row_type: 'touch', company_id: `co-${n % 5}`, said_at: new Date(NOW - 20 * DAY).toISOString(), ...o, outcome_score: OUTCOME_SCORE[o.outcome] });
const many = (k, o) => Array.from({ length: k }, () => t(o));

// Mid-market: the stale-pipeline pillar lands (booked), the security pillar does not (quiet).
// Enterprise: reps go off the Brain and win meetings; one rep goes off and nothing lands.
const ROWS = () => { n = 0; return [
  ...many(QUAD.min, { brain_path: STALE, adherence: 'on', segment: 'Mid-market', outcome: 'booked', rep: 'Ana' }),
  ...many(QUAD.min, { brain_path: SECURITY, adherence: 'on', segment: 'Mid-market', outcome: 'quiet', rep: 'Ana' }),
  ...many(QUAD.min, { brain_path: null, adherence: 'off', segment: 'Enterprise', outcome: 'positive_reply', rep: 'Ben' }),
  ...many(QUAD.min, { brain_path: null, adherence: 'off', segment: 'SMB', outcome: 'quiet', rep: 'Cy' }),
  ...many(3, { brain_path: STALE, adherence: 'on', segment: 'SMB', outcome: 'won', rep: 'Ana' }),
  t({ brain_path: STALE, adherence: 'on', segment: 'Mid-market', outcome: null, rep: 'Ana' }),
]; };

test('quadrants: scale, fix, promote and coach per slice, each against the workspace\'s own baseline', () => {
  const q = quadrants(ROWS(), { slices: ['segment'] });
  const find = (quad, path, value) => q.find(c => c.quadrant === quad && c.brain_path === path && c.value === value);
  assert.ok(find('scale', STALE, 'Mid-market'));
  assert.ok(find('fix', SECURITY, 'Mid-market'));
  assert.ok(find('promote', null, 'Enterprise'));
  const coach = q.find(c => c.quadrant === 'coach');
  assert.equal(coach.rep, 'Cy');
  assert.equal(q.some(c => c.value === 'SMB' && c.brain_path === STALE), false, 'three wins is under the minimum: no verdict');
  for (const c of q) assert.ok(Number.isFinite(c.lift) && c.n >= QUAD.min);
  const sorted = [...q].sort((a, b) => b.rank - a.rank);
  assert.deepEqual(q.map(c => c.rank), sorted.map(c => c.rank), 'ranked by lift times sample');
});

test('a cell near the baseline is no quadrant: neither proven nor broken', () => {
  const rows = [...many(QUAD.min, { brain_path: STALE, adherence: 'on', segment: 'A', outcome: 'replied' }), ...many(QUAD.min, { brain_path: SECURITY, adherence: 'on', segment: 'A', outcome: 'replied' })];
  assert.deepEqual(quadrants(rows, { slices: ['segment'] }), []);
});

const pillarFile = (path, title) => { const tg = targetOf({ section: 'pillars', title }); return { path, title, body: applyChange(tg, '', { title, fields: { pain: 'x', for: ['RevOps lead'] } }) }; };
const CLAIMS = new Map(ROWS().map((r, i) => [`c${i + 1}`, { content: `Showed the live forecast board ${i}`, quote: `you can see every deal that moved this week ${i}` }]));

test('touchProposals: proven and not-landing lines go into the pillar\'s How it lands; a line that landed off the Brain becomes a new pillar, crediting the rep', () => {
  const q = quadrants(ROWS(), { slices: ['segment'] });
  const ps = touchProposals(q, { textOf: (id) => CLAIMS.get(id) ?? null });
  const scale = ps.find(p => p.path === STALE);
  assert.match(scale.fields.lands[0], /^Proven with Mid-market/);
  const fix = ps.find(p => p.path === SECURITY);
  assert.match(fix.fields.lands[0], /^Not landing with Mid-market/);
  assert.match(fix.fields.lands[0], /rewrite|stop leading/i);
  const promote = ps.find(p => p.section === 'pillars' && !p.path);
  assert.ok(promote.title.length > 0);
  assert.deepEqual(promote.fields.for, ['Enterprise']);
  assert.match(promote.reason, /Ben/);
  assert.ok(promote.evidence.quotes.length >= 1);
  for (const p of ps) assert.ok(p.evidence.counts.mentions >= QUAD.min, 'every proposal carries its sample');
  assert.equal(ps.some(p => p.quadrant === 'coach'), false, 'coaching is not a strategy change');
});

test('learnFromTouches proposes through the Brain\'s queue as the learning loops, and skips what was dismissed lately with no more evidence', async () => {
  const rows = ROWS().map(r => ({ ...r, workspace_id: WS }));
  const db = memDb({
    pillar_touches: rows,
    claims: rows.map(r => ({ id: r.claim_id, workspace_id: WS, value: { content: `Showed the live forecast board ${r.claim_id}`, metadata: { quote: `every deal that moved this week ${r.claim_id}`, speaker: r.rep } } })),
    workspace_context_files: [pillarFile(STALE, 'Stale pipeline'), pillarFile(SECURITY, 'Security review'), { path: 'brain/BRAIN.md', body: '# Brain\n' }].map((f, i) => ({ id: `f${i}`, workspace_id: WS, visibility: 'workspace', ...f })),
    brain_proposals: [{ id: 'old', workspace_id: WS, path: SECURITY, status: 'dismissed', decided_at: new Date(NOW - 5 * DAY).toISOString(), evidence: { counts: { mentions: 99 } } }],
    workspace_members: [],
  });
  const r = await learnFromTouches(db, WS, { now: NOW });
  const open = db.tables.brain_proposals.filter(p => p.status === 'proposed');
  assert.ok(open.some(p => p.path === STALE), 'proven goes to the queue');
  assert.equal(open.some(p => p.path === SECURITY), false, 'dismissed five days ago with more evidence than now: not again');
  assert.ok(open.some(p => p.path?.startsWith('brain/pillars/') && p.path !== STALE && p.path !== SECURITY), 'the promoted line is a suggested new pillar');
  assert.ok(open.every(p => p.origin === 'memory_loop'), 'tagged as the learning loops');
  assert.equal(r.coach.length, 1);
  const proven = open.find(p => p.path === STALE);
  assert.match(readFile(STALE, proven.body).fields.lands.join(' '), /Proven with Mid-market/);
});

test('a pillar proven for a buyer leads in their drafts', async () => {
  const { brainCellsText } = await import('../dist/brain/read.mjs');
  const mk = (title, lands) => { const tg = targetOf({ section: 'pillars', title }); return { path: tg.path, body: applyChange(tg, '', { title, fields: { pain: title, for: ['Mid-market'], ...(lands ? { lands } : {}) } }) }; };
  const seg = (() => { const tg = targetOf({ section: 'icp', title: 'Mid-market' }); return { path: tg.path, body: applyChange(tg, '', { title: 'Mid-market', fields: { buyers: ['RevOps lead'] } }) }; })();
  const files = [mk('Security review'), mk('Stale pipeline', ['Proven with Mid-market: 9 touches score 0.6 against 0.1 for the team. Lead with it there.']), seg];
  const db = memDb({ workspace_context_files: files.map((f, i) => ({ id: `f${i}`, workspace_id: WS, visibility: 'workspace', ...f })) });
  const text = await brainCellsText(db, WS, [{ segment: 'Mid-market' }]);
  assert.match(text, /Lead with: Stale pipeline; Security review/);
});

test('setLands: one line per slice, a flipped verdict replaces the old one, fresher numbers alone change nothing', async () => {
  const { setLands, landsKey } = await import('../dist/brain/learnTouches.mjs');
  const tg = targetOf({ section: 'pillars', title: 'Stale pipeline' });
  const base = applyChange(tg, '', { title: 'Stale pipeline', fields: { pain: 'x', for: ['A'] } });
  const a = setLands(base, ['Proven with A: 9 touches score 0.6. Lead with it there.', 'Not landing with B: 8 touches score -0.4.']);
  assert.equal(a.changed, true);
  assert.deepEqual(readFile(tg.path, a.text).fields.lands.map(l => landsKey(l)?.verdict), ['proven', 'not_landing']);
  const same = setLands(a.text, ['Proven with A: 12 touches score 0.7. Lead with it there.']);
  assert.equal(same.changed, false, 'a fresher number alone is not a new suggestion');
  const flipped = setLands(a.text, ['Not landing with A: 10 touches score -0.3.']);
  assert.equal(flipped.changed, true);
  const lands = readFile(tg.path, flipped.text).fields.lands;
  assert.equal(lands.length, 2);
  assert.ok(lands.some(l => /^Not landing with A/.test(l)) && !lands.some(l => /^Proven with A/.test(l)));
  assert.match(flipped.text, /## Pain/);
});

test('a touch on a capability counts for the pillar it solves', async () => {
  const { onPillars } = await import('../dist/brain/learnTouches.mjs');
  const cap = 'brain/products/lumen-pulse.md#monday-view';
  const rows = onPillars([{ brain_path: cap, adherence: 'on' }, { brain_path: STALE }, { brain_path: 'brain/products/x.md#gone' }], new Map([[cap, [STALE]]]));
  assert.deepEqual(rows.map(r => r.brain_path), [STALE, STALE]);
});

test('off the Brain: unmatched lines that land promote under a stable title; a pillar landing outside its aim is extended, not copied', () => {
  const rows = [
    ...many(QUAD.min, { brain_path: null, adherence: 'off', segment: 'Enterprise', outcome: 'booked', rep: 'Ben' }),
    ...many(QUAD.min, { brain_path: STALE, adherence: 'off', segment: 'SMB', outcome: 'booked', rep: 'Ana' }),
    ...many(QUAD.min * 2, { brain_path: SECURITY, adherence: 'on', segment: 'Mid-market', outcome: 'quiet', rep: 'Ana' }),
  ];
  const q = quadrants(rows, { slices: ['segment'] });
  assert.ok(q.find(c => c.quadrant === 'promote' && c.value === 'Enterprise'));
  assert.equal(q.some(c => c.quadrant === 'promote' && c.value === 'SMB'), false);
  assert.ok(q.find(c => c.quadrant === 'extend' && c.brain_path === STALE && c.value === 'SMB'));
  const ps = touchProposals(q, { textOf: () => ({ content: 'a line', quote: 'a quote' }) });
  assert.equal(ps.find(p => p.quadrant === 'promote').title, 'What lands with Enterprise');
  assert.deepEqual(ps.find(p => p.quadrant === 'extend').fields, { for: ['SMB'] });
});

test('each cell is judged against the rest of the team, so a cell that is most of the touches still shows', () => {
  const rows = [...many(QUAD.min * 4, { brain_path: SECURITY, adherence: 'on', segment: 'A', outcome: 'quiet' }), ...many(QUAD.min, { brain_path: STALE, adherence: 'on', segment: 'B', outcome: 'booked' })];
  const q = quadrants(rows, { slices: ['segment'] });
  assert.ok(q.find(c => c.quadrant === 'fix' && c.brain_path === SECURITY));
  assert.ok(q.find(c => c.quadrant === 'scale' && c.brain_path === STALE));
});
