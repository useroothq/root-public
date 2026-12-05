// Our team's position on an account (GET-1805), who said it as a member (GET-1807), and stand-in
// speaker labels that name nobody (GET-1808).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { teamPositionsOf, memberForSpeaker, isGenericSpeaker, buildBriefPrompt, buildIntelTopicsPrompt, isTeamPosition, normalizeClaimCategory } from '../dist/index.js';

const summary = {
  summary: ['x'], accounts: [{ name: 'Harborline', relationship: 'prospect', context: 'pilot' }],
  insights: [
    { scope: 'account:Harborline', group: 'Sales & Pipeline', points: ['Their champion has no budget authority'] },
    { scope: 'company', group: 'Pricing', points: ['We price per workspace'] },
  ],
  decisions: [
    { scope: 'account:Harborline', topic: 'Pilot price', decision: 'Offer the pilot free for a month', owner: 'Theo Bramwell', status: 'decided', quote: '"Let\'s do it free"' },
    { scope: 'account:Fernpoint', topic: 'Follow up', decision: 'Wait for their board', owner: null, status: 'deferred', quote: null },
    { scope: 'company', topic: 'Pricing', decision: 'Per workspace', owner: null, status: 'decided', quote: null },
  ],
  next_steps: [{ scope: 'account:Harborline', owner: 'Avery Castellan, Theo Bramwell', action: 'Send the revised proposal', due: '2026-12-10' }],
  open_issues: [{ scope: 'account:Harborline', issue: 'Who signs off on security?' }],
  mentions: [],
};

test('account-scoped items become positions on that account; company items never do', () => {
  const ps = teamPositionsOf(summary);
  assert.deepEqual(ps.map(p => [p.account, p.category]), [
    ['Harborline', 'our_decision'], ['Fernpoint', 'our_decision'], ['Harborline', 'our_plan'],
    ['Harborline', 'our_view'], ['Harborline', 'our_view'],
  ]);
  assert.equal(ps[0].quote, "Let's do it free");
  assert.equal(ps[0].speaker, 'Theo Bramwell');
  assert.equal(ps[1].content, 'Deferred: Wait for their board');
  assert.equal(ps[2].content, 'Avery Castellan, Theo Bramwell: Send the revised proposal (by 2026-12-10)');
  assert.equal(ps[2].speaker, 'Avery Castellan', 'the first owner');
  assert.equal(ps[4].label, 'Open question');
  assert.deepEqual(teamPositionsOf(null), []);
});

test('the new kinds are stored as themselves, and read as our team', () => {
  assert.equal(normalizeClaimCategory('our_plan'), 'our_plan');
  assert.equal(normalizeClaimCategory('our_view'), 'our_view');
  assert.equal(isTeamPosition({ category: 'our_plan', metadata: { side: 'ours' } }), true);
  assert.equal(isTeamPosition({ category: 'pain', metadata: {} }), false);
  assert.equal(isTeamPosition({ category: 'pitch_line', metadata: { side: 'ours' } }), false, 'a pitch line is said to them, not our position');
});

const roster = [
  { userId: 'u-theo', name: 'Theo Bramwell', email: 'theo@harborline.example' },
  { userId: 'u-avery', name: 'Avery Castellan', email: 'avery@harborline.example' },
  { userId: 'u-sam1', name: 'Sam Ortiz', email: null },
  { userId: 'u-sam2', name: 'Sam Lee', email: null },
];

test('a speaker resolves to one member, or to nobody', () => {
  assert.equal(memberForSpeaker(roster, 'Theo Bramwell'), 'u-theo');
  assert.equal(memberForSpeaker(roster, 'theo'), 'u-theo', 'a unique first name');
  assert.equal(memberForSpeaker(roster, 'Theo B.'), 'u-theo');
  assert.equal(memberForSpeaker(roster, 'Theo X'), null, 'the initial disagrees');
  assert.equal(memberForSpeaker(roster, 'avery@harborline.example'), 'u-avery');
  assert.equal(memberForSpeaker(roster, 'Sam'), null, 'two Sams');
  assert.equal(memberForSpeaker(roster, 'Sam Lee'), 'u-sam2');
  for (const label of ['Speaker 2', 'Speaker B', 'Them', 'Unknown speaker', 'Me', null, '']) {
    assert.equal(memberForSpeaker(roster, label), null, `${label} names nobody`);
  }
});

test('stand-in labels are generic; names are not', () => {
  for (const l of ['Speaker 2', 'Speaker B', 'speaker', 'Participant 3', 'Unknown', 'Unknown Speaker', 'Them', 'Me', 'Guest', 'A']) assert.equal(isGenericSpeaker(l), true, l);
  for (const l of ['Theo', 'Corin Vale', 'Avery Castellan', 'Max']) assert.equal(isGenericSpeaker(l), false, l);
});

const note = (id, category, content, metadata = {}) => ({ id, category, content, metadata, created_at: '2026-12-01T10:00:00Z', intel: true });

test('the brief and topic prompts tell our team\'s facts from theirs, and the brief has no fixed sections', () => {
  const facts = [note('a', 'pain', 'Reporting takes a day a week'), note('b', 'our_decision', 'Offer the pilot free', { side: 'ours', speaker: 'Theo Bramwell' })];
  const p = buildBriefPrompt({ spec: { key: 'where_it_stands', title: 'Where it stands', question: 'q', factIds: ['a', 'b'] }, subject: { object: 'company', name: 'Harborline' }, facts, entities: [], today: '2026-12-05' });
  assert.match(p, /\[F\d\] 2026-12-01 \[our team: our_decision\] Offer the pilot free \(owner Theo Bramwell\)/);
  assert.match(p, /\[F\d\] 2026-12-01 \[pain\] Reporting takes a day a week/);
  assert.match(p, /never present our view as theirs/i);
  assert.match(p, /no fixed set/);
  assert.doesNotMatch(p, /the goals, the open risks and unresolved questions, the decisions and their status/);
  const t = buildIntelTopicsPrompt(facts);
  assert.match(t, /\[our_decision\] \(our team\)/);
  assert.doesNotMatch(t, /\[pain\] \(our team\)/);
});
