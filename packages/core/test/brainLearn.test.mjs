// The GTM Brain's update loop (GET-1400, PR 3): shared buyer evidence in, suggested updates out.
// Thresholds (a new competitor needs two accounts or one explicit comparison), dedup against the
// brain and against what was dismissed, and the privacy line: a private, personal, internal or
// partner conversation never feeds the brain.
//
// Run: pnpm --filter @useroothq/core build && node --test packages/core/test/brainLearn.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { competitorProposals, objectionProposals, personaProposals, personaFor, marketProposals, icpProposals, icpCriteria, dismissedLately, overlap,
  learnFromMemory, listProposals, saveItem, proposalOut, teamStrategyProposals } from '../dist/brain/index.mjs';
import { memDb } from './helpers/memDb.mjs';

const WS = 'ws1';
const m = (name, account, extra = {}) => ({ name, ref: `source://granola/${account}-${name}`, account, at: '2026-11-10T10:00:00Z', quote: `We looked at ${name} too.`, speaker: 'Dana Whitlow', ...extra });

test('competitors: a new one needs two accounts or one explicit comparison; our own name and brand-less words are not one', () => {
  const out = competitorProposals({ mentions: [
    m('Tallyline', 'Harborline'), m('Tallyline', 'Fernpoint'),
    m('Quillstone', 'Harborline'),
    m('Brightwater', 'Meridian', { explicit: true }),
    m('Root', 'Harborline'), m('Root', 'Fernpoint'),
    m('a cheaper tool they use', 'Harborline'), m('a cheaper tool they use', 'Fernpoint'),
  ], own: ['Root'] });
  assert.deepEqual(out.map(p => p.title).sort(), ['Brightwater', 'Tallyline']);
  const t = out.find(p => p.title === 'Tallyline');
  assert.equal(t.fields.mentions, 2);
  assert.equal(t.evidence.counts.accounts, 2);
  assert.equal(t.evidence.quotes[0].label, 'Dana Whitlow, call, 10 Nov');
  assert.match(t.reason, /^New competitor: named in 2 conversations \(Harborline, Fernpoint\)/);
});

test('competitors: an existing one is updated only when clearly mentioned more; an archived one never comes back', () => {
  const items = [{ id: 'i1', title: 'Tallyline', key: 'tallyline', status: 'live', fields: { mentions: 2 } }, { id: 'i2', title: 'Brightwater', key: 'brightwater', status: 'archived', fields: {} }];
  const few = competitorProposals({ mentions: [m('Tallyline', 'A'), m('Tallyline', 'B'), m('Tallyline', 'C')], items });
  assert.equal(few.length, 0, 'one more mention is not worth asking about');
  const more = competitorProposals({ mentions: [m('Tallyline', 'A'), m('Tallyline', 'B'), m('Tallyline', 'C'), m('Tallyline', 'D'), m('Brightwater', 'A'), m('Brightwater', 'B')], items });
  assert.deepEqual(more.map(p => [p.title, p.item_id, p.fields.mentions]), [['Tallyline', 'i1', 4]]);
});

test('objections: new needs two accounts; existing is updated when raised more, rising, or first answered', () => {
  const groups = [
    { objection: 'Security review', said: 5, accounts: 3, trend: 'rising', quotes: [{ text: 'Who hosts the data?', who: 'Dana Whitlow', account: 'Harborline', said_at: '2026-11-12T10:00:00Z', ref: 'source://granola/1' }], sample: 'Where the data lives.' },
    { objection: 'Pricing', said: 3, accounts: 1, trend: 'new', quotes: [] },
    { objection: 'Other', said: 9, accounts: 5, trend: 'steady', quotes: [] },
  ];
  const fresh = objectionProposals({ groups, replies: new Map([['Security review', 'EU hosting and the SOC 2 report']]), won: new Set(['Security review']) });
  assert.deepEqual(fresh.map(p => p.title), ['Security review']);
  assert.deepEqual(fresh[0].fields, { raised: 5, trend: 'rising', response: 'EU hosting and the SOC 2 report', status: 'proven' });
  assert.equal(fresh[0].evidence.quotes[0].label, 'Dana Whitlow, call, 12 Nov');
  const items = [{ id: 'o1', title: 'Security review', key: 'security-review', status: 'live', fields: { raised: 4, trend: 'rising', response: 'EU hosting' } }];
  assert.equal(objectionProposals({ groups, items }).length, 0, 'nothing new about it');
  const up = objectionProposals({ groups: [{ ...groups[0], said: 8 }], items });
  assert.equal(up[0].item_id, 'o1');
  assert.equal(up[0].fields.raised, 8);
});

test('personas: a matching title describing new problems, twice at least, adds them with their words', () => {
  const personas = [{ id: 'p1', title: 'RevOps leader', status: 'live', fields: { titles: ['Head of RevOps'], problems: ['Reps do not log calls'] } }, { id: 'p2', title: 'Founder or GTM engineer', status: 'live', fields: {} }];
  assert.equal(personaFor('VP, Head of RevOps', personas).id, 'p1');
  assert.equal(personaFor('Co-founder & CEO', personas).id, 'p2');
  assert.equal(personaFor('Account Executive', personas), null);
  const f = (id, label, who, extra = {}) => ({ id, category: 'pain', label, text: label, voiced_by: who, entity_id: who, quote: `${label}, honestly.`, speaker: 'Mira Holt', said_at: '2026-11-15T10:00:00Z', metadata: { source_ref: 'source://granola/x' }, ...extra });
  const titles = { c1: 'Head of RevOps', c2: 'Head of RevOps', c3: 'Account Executive' };
  const out = personaProposals({ personas, titleOf: (id) => titles[id], accountOf: () => 'Fernpoint', facts: [
    f('f1', 'Board wants pipeline numbers every Monday', 'c1'),
    f('f2', 'Forecast built by hand in sheets', 'c2'),
    f('f3', 'Reps do not log calls', 'c1'),
    f('f4', 'Quota is too high', 'c3'),
  ] });
  assert.equal(out.length, 1);
  assert.deepEqual(out[0].fields.problems, ['Reps do not log calls', 'Board wants pipeline numbers every Monday', 'Forecast built by hand in sheets']);
  assert.equal(out[0].fields.words.length, 2);
  assert.match(out[0].reason, /^2 buyers with a RevOps leader title described 2 new problems/);
  assert.equal(personaProposals({ personas, titleOf: (id) => titles[id], facts: [f('f1', 'One thing only', 'c1')] }).length, 0, 'one fact is not enough');
});

test("market: what's shifting needs two accounts", () => {
  const f = (id, label, acc) => ({ id, category: 'general', label, text: label, quote: null, acc });
  const accountOf = (x) => x.acc;
  assert.equal(marketProposals({ facts: [f('a', 'Budgets moving from seats to agents', 'A')], accountOf }).length, 0);
  const out = marketProposals({ facts: [f('a', 'Budgets moving from seats to agents', 'A'), f('b', 'Everyone is cutting point tools this year', 'B'), f('c', 'Likes the color blue', 'C')], accountOf });
  assert.deepEqual(out[0].fields.shifting, ['Budgets moving from seats to agents', 'Everyone is cutting point tools this year']);
  assert.equal(out[0].title, 'Overview');
});

test('icp: the deals judge each criterion; the proposal replaces its own section and keeps the learned block last', () => {
  const icp = { id: 'icp1', body: '# ICP\nSales-led SaaS on HubSpot.\n\n## From closed deals\n\n- an old list\n\n<!-- root:icp start -->\nlearned\n<!-- root:icp end -->' };
  const signals = [
    { label: 'Sales-led SaaS', weight: 20, fires: 10, hits: 2, lift: 0.5 },                   // in the ICP, contradicted
    { label: 'On HubSpot', weight: 5, fires: 12, hits: 8, lift: 1.8 },                        // in the ICP, confirmed, weighted low
    { label: 'Has a RevOps owner', weight: 15, fires: 9, hits: 7, lift: 2.4, added_in: 'v3' }, // learned, new
    { label: 'Agency', weight: -10, fires: 6, hits: 1, lift: 0.4, added_in: 'v3' },           // learned, bad fit
    { label: 'Rare thing', weight: 5, fires: 2, hits: 2, lift: 3, added_in: 'v3' },           // too few, left out
  ];
  const out = icpProposals({ icp, signals, outcomes: { won: 8, lost: 6 } });
  assert.equal(out.length, 1);
  const b = out[0].body;
  assert.match(b, /## What closed deals say\n\nFrom 14 closed deals/);
  assert.match(b, /### Raise the weight\n\n- \*\*On HubSpot\*\* \(Must have\): won 8 of 12 decided deals \(66\.7% win rate\)\. Wins 1\.8x/, 'confirmed, but weighted under what the ICP usually rewards');
  assert.match(b, /### Drop\n\n- \*\*Sales-led SaaS\*\* \(Drop or lower it\): won 2 of 10 decided deals \(20% win rate\)\. The ICP rewards it, but it wins only 0\.5x/);
  assert.match(b, /### Add\n\n- \*\*Has a RevOps owner\*\* \(Must have\)/);
  assert.match(b, /### Make it a hard disqualifier\n\n- \*\*Agency\*\* \(Exclude\)/);
  assert.doesNotMatch(b, /Rare thing|From closed deals|an old list/, 'the old section is replaced, thin signals stay out');
  assert.ok(b.indexOf('## What closed deals say') < b.indexOf('<!-- root:icp start -->'), 'the learned block stays last');
  assert.match(out[0].reason, /^Raise 1 weight, drop 1 criterion, add 1 criterion, 1 hard disqualifier, from 14 closed deals$/);
  assert.equal(icpProposals({ icp, signals, outcomes: { won: 2, lost: 1 } }).length, 0, 'too few closed deals');
  assert.equal(icpProposals({ icp, signals: signals.filter(x => x.label === 'On HubSpot' || x.label === 'Rare thing'), outcomes: { won: 8, lost: 6 } }).length, 0, 'nothing to change, nothing proposed');
});

test('icpCriteria: each criterion confirmed, holds, contradicted, new or too few, with its call', () => {
  const rows = icpCriteria([
    { label: 'Vertical SaaS', weight: 20, fires: 10, hits: 7, lift: 2 },
    { label: '5-20 employees', weight: 20, fires: 10, hits: 4, lift: 1.1 },
    { label: 'Fintech', weight: 0, rule: { disqualify: true }, fires: 6, hits: 4, lift: 1.4 },
    { label: 'B2C', weight: 0, rule: { disqualify: true }, fires: 6, hits: 0, lift: 0 },
    { label: 'Canada', weight: 10, fires: 3, hits: 1, lift: null },
    { label: 'Uses a sequencer', weight: 5, fires: 8, hits: 4, lift: 1.2, added_in: 'v2' },
    { label: 'Typed by hand', weight: 5, fires: 7, hits: 5, lift: 1.6, manual: true },
  ]);
  const by = Object.fromEntries(rows.map(r => [r.label, r]));
  assert.deepEqual([by['Vertical SaaS'].verdict, by['Vertical SaaS'].call], ['confirmed', 'must_have']);
  assert.deepEqual([by['5-20 employees'].verdict, by['5-20 employees'].call], ['holds', 'nice_to_have']);
  assert.deepEqual([by.Fintech.verdict, by.Fintech.call], ['contradicted', 'drop'], 'an excluded kind of company that wins');
  assert.deepEqual([by.B2C.verdict, by.B2C.call], ['confirmed', 'exclude']);
  assert.deepEqual([by.Canada.verdict, by.Canada.call], ['too_few', 'hypothesis']);
  assert.equal(by['Uses a sequencer'], undefined, 'a learned signal with no clear lift is not a criterion');
  assert.equal(by['Typed by hand'].origin, 'manual');
  assert.equal(by['Vertical SaaS'].lost, 3);
  assert.equal(rows[0].label, 'Fintech', 'contradicted first');
});

test('dismissed in the last 30 days with as much evidence: not proposed again', () => {
  const d = [{ section: 'competitors', key: 'brain/competitors/tallyline.md', path: 'brain/competitors/tallyline.md', decided_at: '2026-11-10T00:00:00Z', evidence: { counts: { mentions: 3 } } }];
  const now = Date.parse('2026-11-18T00:00:00Z');
  assert.equal(dismissedLately({ section: 'competitors', title: 'Tallyline', evidence: { counts: { mentions: 3 } } }, d, { now }), true);
  assert.equal(dismissedLately({ section: 'competitors', title: 'Tallyline', evidence: { counts: { mentions: 5 } } }, d, { now }), false, 'new evidence asks again');
  assert.equal(dismissedLately({ section: 'competitors', title: 'Tallyline', evidence: { counts: { mentions: 3 } } }, d, { now: now + 40 * 864e5 }), false);
  assert.ok(overlap('Security review', 'security review questions') === 1);
});

// The loader against a small database: only shared, business, buyer-side facts feed the brain.
const fact = (id, entity, category, content, meta = {}) => ({ id, workspace_id: WS, entity_id: entity, property: `note.${id}`, invalid_at: null, computed_at: '2026-11-10T10:00:00Z', valid_from: '2026-11-10T10:00:00Z',
  value: { category, label: content, content, metadata: { engine: 'v2', frame_type: 'sale', conversation_class: 'business', visibility: 'shared', speaker: 'Dana Whitlow', source_ref: `source://granola/${id}`, ...meta } } });

test('the loop reads only shared buyer evidence and writes suggested updates, never live items', async () => {
  const db = memDb({
    workspaces: [{ id: WS, name: 'Root', website: 'root.example' }],
    companies: [{ id: 'co-h', workspace_id: WS, name: 'Harborline' }, { id: 'co-f', workspace_id: WS, name: 'Fernpoint' }, { id: 'co-m', workspace_id: WS, name: 'Meridian' }],
    contacts: [{ id: 'p-h', workspace_id: WS, company_id: 'co-h', job_title: 'Head of RevOps' }, { id: 'p-f', workspace_id: WS, company_id: 'co-f', job_title: 'Head of RevOps' }, { id: 'p-m', workspace_id: WS, company_id: 'co-m' }],
    claims: [
      fact('c1', 'p-h', 'competitor', 'Uses Tallyline today', { entity: 'Tallyline', quote: 'We use Tallyline for recordings.' }),
      fact('c2', 'p-f', 'competitor', 'Evaluated Tallyline', { entity: 'Tallyline', quote: 'Tallyline was on our list.' }),
      // Private, personal, internal and partner conversations never count.
      fact('c3', 'p-m', 'competitor', 'Mentioned Quillstone', { entity: 'Quillstone', visibility: 'personal', conversation_class: 'private' }),
      fact('c4', 'p-m', 'competitor', 'Mentioned Quillstone', { entity: 'Quillstone', frame_type: 'internal', conversation_class: 'private' }),
      fact('c5', 'p-h', 'competitor', 'Quillstone came up', { entity: 'Quillstone', frame_type: 'partner_planning', conversation_class: 'partner' }),
      fact('c6', 'p-f', 'competitor', 'Quillstone came up', { entity: 'Quillstone', side: 'ours' }),
    ],
  });
  const r = await learnFromMemory(db, WS, { now: Date.parse('2026-11-18T00:00:00Z') });
  assert.equal(r.proposed, 1);
  const props = (await listProposals(db, WS)).map(proposalOut);
  assert.deepEqual(props.map(p => p.title), ['Tallyline']);
  assert.equal(props[0].origin, 'memory');
  assert.equal(props[0].evidence.counts.accounts, 2);
  assert.ok(props[0].evidence.quotes.every(q => q.label.startsWith('Dana Whitlow, call')));
  assert.equal(props[0].path, 'brain/competitors/tallyline.md', 'a new file, as a suggestion');
  assert.equal(props[0].kind, 'new');
  assert.match(props[0].body, /^---\nsection: competitors\ntitle: Tallyline\n/);
  assert.ok(props[0].diff.every(d => d.op === '+'), 'a new file is all added lines');
  assert.equal((db.tables.workspace_context_files ?? []).filter(f => String(f.path ?? '').startsWith('brain/competitors/')).length, 0, 'suggested, not written');
  // Run again: the open proposal merges, no second one.
  const again = await learnFromMemory(db, WS, { now: Date.parse('2026-11-18T00:00:00Z') });
  assert.equal(again.proposed, 0);
  assert.equal((await listProposals(db, WS)).length, 1);
});

test('the loop updates what the brain already has, and skips what it already says', async () => {
  const db = memDb({
    workspaces: [{ id: WS, name: 'Root' }],
    companies: [{ id: 'co-h', workspace_id: WS, name: 'Harborline' }, { id: 'co-f', workspace_id: WS, name: 'Fernpoint' }],
    contacts: [{ id: 'p-h', workspace_id: WS, company_id: 'co-h', job_title: 'Head of RevOps' }, { id: 'p-f', workspace_id: WS, company_id: 'co-f', job_title: 'Director of RevOps' }],
    claims: [
      fact('a1', 'p-h', 'pain', 'Board wants pipeline numbers every Monday', { quote: 'The board wants numbers every Monday and I build them by hand.' }),
      fact('a2', 'p-f', 'pain', 'Forecast lives in a spreadsheet', { quote: 'Our forecast lives in a spreadsheet nobody trusts.' }),
    ],
  });
  await saveItem(db, WS, { section: 'personas', title: 'RevOps leader', body: 'Owns the CRM.', fields: { problems: ['Reps do not log calls'] } }, { kind: 'person', userId: 'u1' });
  const r = await learnFromMemory(db, WS, { now: Date.parse('2026-11-18T00:00:00Z') });
  assert.equal(r.by.personas, 1);
  const p = proposalOut((await listProposals(db, WS))[0]);
  assert.equal(p.kind, 'update');
  assert.equal(p.path, 'brain/personas/revops-leader.md');
  // The suggestion is a diff to the persona's file: two new problem lines, each with its source and date.
  const added = p.diff.filter(d => d.op === '+').map(d => d.text);
  assert.ok(added.includes('- Board wants pipeline numbers every Monday (calls, Nov 18 2026)'), added.join('\n'));
  assert.ok(added.includes('- Forecast lives in a spreadsheet (calls, Nov 18 2026)'));
  assert.ok(!added.some(l => l.includes('Reps do not log calls')), 'what the file says stays as it is');
});

test('teamStrategyProposals routes unarchived co-founder decisions to brain/DECISIONS.md without touching COMPANY.md', () => {
  const ours = [
    {
      id: 'f1', category: 'our_decision', frame_type: 'partner_planning',
      text: 'Lead with the high-ticket implementation service first and use the open-source product for trust.',
      quote: 'The high-ticket offer comes first; the open-source repo is our trust channel.',
      speaker: 'Avery', said_at: '2026-12-28T10:00:00Z', source_ref: 'source://wispr/call-99',
      metadata: { team_position: true, source_ref: 'source://wispr/call-99' },
    },
    {
      id: 'f2', category: 'our_decision', frame_type: 'partner_planning',
      text: 'Stick to one core website with dedicated offer landing pages instead of maintaining two sites.',
      quote: 'Keep one main website up to date rather than two separate sites.',
      speaker: 'Jordan', said_at: '2026-12-28T10:05:00Z', source_ref: 'source://wispr/call-99',
      metadata: { team_position: true, source_ref: 'source://wispr/call-99' },
    },
    {
      id: 'f3', category: 'our_plan', frame_type: 'partner_planning',
      text: 'This low-priority brainstorm was archived in Insights and should stay silent.',
      quote: 'Maybe we should try billboards next year.',
      speaker: 'Avery', said_at: '2026-12-28T10:10:00Z', source_ref: 'source://wispr/call-99',
      metadata: { team_position: true, source_ref: 'source://wispr/call-99' },
    },
  ];
  const proposals = teamStrategyProposals({
    ours,
    files: [{ path: 'brain/DECISIONS.md', body: '# Decisions\n' }],
    archivedClaimIds: new Set(['f3']),
  });
  assert.equal(proposals.length, 1);
  assert.equal(proposals[0].path, 'brain/DECISIONS.md');
  assert.equal(proposals[0].section_append.heading, 'Decisions from recent calls');
  assert.equal(proposals[0].section_append.lines.length, 2);
  assert.ok(!proposals[0].section_append.lines.some((l) => l.includes('billboards')), 'archived insight fact is excluded');
  // Already-covered decision is skipped on subsequent passes.
  const again = teamStrategyProposals({
    ours: [ours[1]],
    files: [{ path: 'brain/DECISIONS.md', body: '# Decisions\n\n- Stick to one core website with dedicated offer landing pages instead of maintaining two sites.' }],
  });
  assert.equal(again.length, 0);
});
