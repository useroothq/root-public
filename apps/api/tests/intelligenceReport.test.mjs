// The Intelligence report (GET-1199): built from what a person's own backfill filed, every line
// linked to its account, numbers first, and the model only ever rewrites Summary and actions.
// Run: node --test apps/api/tests/intelligenceReport.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildReport, buildObjections, buildCompetition, buildCommitments, buildMomentum, buildRelationships,
  accountOf, writingPrompt, parseWriting, withWriting, conversationsRead, loadReportInputs, words, times, objectionCategory,
} from '../src/lib/intelligenceReport.mjs';

const NOW = Date.parse('2026-11-08T12:00:00Z');
const ago = (d) => new Date(NOW - d * 86_400_000).toISOString();

// Invented accounts and people.
const entities = new Map([
  ['c-north', { type: 'company', name: 'Northwind Freight' }],
  ['c-bluel', { type: 'company', name: 'Bluelake Clinics' }],
  ['c-orch', { type: 'company', name: 'Orchard Labs' }],
  ['p-noa', { type: 'person', name: 'Noa Quill' }],
  ['p-tom', { type: 'person', name: 'Tom Becker' }],
  ['p-lee', { type: 'person', name: 'Lee Park' }],
  ['p-solo', { type: 'person', name: 'Sam Solo' }],
]);
const employer = new Map([['p-noa', 'c-north'], ['p-tom', 'c-bluel'], ['p-lee', 'c-orch']]);
const ctx = { entities, employer };

const fact = (id, entity_id, category, label, days, extra = {}) => ({ id, entity_id, category, label, content: `${label}.`, quote: null, said_at: ago(days), ...extra });
const FACTS = [
  fact('f1', 'p-noa', 'buying_signal', 'Contract requested', 3, { quote: 'Send the order form and we sign this week.', url: 'https://mail.example/t1', source_kind: 'email' }),
  fact('f2', 'p-noa', 'buying_signal', 'Pricing accepted', 20),
  fact('f3', 'p-tom', 'buying_signal', 'Pilot requested', 40, { quote: 'Can we start a pilot in two clinics?' }),
  fact('f4', 'p-tom', 'objection', 'Price too high', 30, { quote: 'Twice what we pay today.' }),
  fact('f5', 'p-lee', 'objection', 'Price too high', 10, { quote: 'Budget is half that.' }),
  fact('f6', 'p-lee', 'objection', 'Security review', 12, { quote: 'IT needs SOC 2 first.' }),
  fact('f7', 'p-tom', 'competitor', 'Acme Route', 30, { competitor: 'Acme Route' }),
  fact('f8', 'p-lee', 'competitor', 'Acme Route', 11, { competitor: 'Acme Route' }),
  fact('f9', 'p-noa', 'competitor', 'Shipwise', 5, { competitor: 'Shipwise' }),
  fact('f0', 'p-noa', 'buying_signal', 'Too old', 400),
];
const TASKS = [
  { entity_id: 'p-noa', title: 'Send the order form', status: 'open', due_at: ago(2).slice(0, 10), occurred_at: ago(4), mine: true, url: 'https://mail.example/t1', source_kind: 'email' },
  { entity_id: 'p-tom', title: 'Share pilot pricing', status: 'open', due_at: ago(-5).slice(0, 10), occurred_at: ago(6), mine: true },
  { entity_id: 'p-lee', title: 'Send SOC 2 questionnaire back', status: 'open', due_at: ago(1).slice(0, 10), occurred_at: ago(9), mine: false },
  { entity_id: 'p-lee', title: 'Old promise', status: 'open', due_at: null, occurred_at: ago(45), mine: true },
  { entity_id: 'p-noa', title: 'Done already', status: 'done', due_at: null, occurred_at: ago(3), mine: true },
];
const touch = (entity_id, days) => ({ entity_id, at: ago(days), kind: 'email' });
const ACTIVITY = [
  ...[1, 2, 3, 5, 8, 12].map(d => touch('p-noa', d)),            // heating: 6 days recent, 1 before
  touch('p-noa', 40),
  ...[35, 38, 41, 44, 50].map(d => touch('p-lee', d)),           // cooling and gone quiet
  touch('p-lee', 25),
  ...[4, 33].map(d => touch('p-tom', d)),
];
const REPORT = buildReport({ facts: FACTS, tasks: TASKS, activity: ACTIVITY, entities, employer }, { now: NOW, days: 180, read: 3600 });

test('a person links to their company; one with no company is their own line', () => {
  assert.deepEqual(accountOf('p-noa', ctx), { id: 'c-north', name: 'Northwind Freight', kind: 'company' });
  assert.deepEqual(accountOf('p-solo', ctx), { id: 'p-solo', name: 'Sam Solo', kind: 'person' });
});

test('the header names the report, its period and its coverage', () => {
  assert.equal(REPORT.title, 'Account Intelligence Report');
  assert.equal(REPORT.header.period, 'Reporting period: Past 180 days');
  assert.equal(REPORT.header.coverage, 'Coverage: 3,600 conversations across 3 accounts');
});

test('numbers: one to nine as words in prose, digits beyond', () => {
  assert.deepEqual([words(3), words(9), words(10), words(3600)], ['three', 'nine', '10', '3,600']);
  assert.deepEqual([times(1), times(2), times(3)], ['once', 'twice', 'three times']);
});

test('executive summary: two paragraphs, full sentences', () => {
  assert.deepEqual(REPORT.summary, [
    'Three buying signals were identified across two accounts, with the strongest purchase intent at Northwind Freight, which has requested a contract. Bluelake Clinics has requested a pilot.',
    'Two commitments are overdue. Pricing is the most frequently raised objection, appearing twice. Acme Route is the most frequently mentioned competitor, with two mentions across two accounts.',
  ]);
});

test('priority accounts: account, buying signal, next action', () => {
  assert.deepEqual(REPORT.priority.map(p => [p.account.name, p.signal, p.action]), [
    ['Northwind Freight', 'Contract requested', 'Send the order form; 2 days overdue'],
    ['Bluelake Clinics', 'Pilot requested', 'Share pilot pricing'],
  ]);
});

test('account engagement states both comparison periods, exactly as measured', () => {
  const [up] = REPORT.momentum.heating;
  assert.equal(up.account.name, 'Northwind Freight');
  assert.equal(up.trend, 'Increasing engagement');
  assert.equal(up.text, '6 days with contact in the last 30 days, compared with 1 in the 30 days before, alongside two buying signals.');
  const [down] = REPORT.momentum.cooling;
  assert.equal(down.account.name, 'Orchard Labs');
  assert.equal(down.trend, 'Declining engagement');
  assert.equal(down.text, '1 day with contact in the last 30 days, compared with 5 in the 30 days before.');
  assert.equal(down.next, 'Follow up on their open commitment: send SOC 2 questionnaire back.');
});

test('outside the window is not in the report', () => {
  assert.ok(!REPORT.signals.some(s => s.title === 'Too old'));
  assert.equal(REPORT.totals.signals, 3);
});

test('buying signals carry quote, date and source', () => {
  const s = REPORT.signals[0];
  assert.equal(s.account.id, 'c-north');
  assert.equal(s.text, `Contract requested on ${['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'][Number(ago(3).slice(5, 7)) - 1]} ${Number(ago(3).slice(8, 10))}, ${ago(3).slice(0, 4)}.`);
  assert.equal(s.quote, 'Send the order form and we sign this week.');
  assert.deepEqual(s.source, { kind: 'email', url: 'https://mail.example/t1' });
});

test('objections group by category: heading, count in words, a quote, and a response', () => {
  const o = buildObjections(FACTS, ctx);
  assert.equal(o[0].heading, 'Pricing objections');
  assert.equal(o[0].text, 'Price concerns were raised twice, including: "Budget is half that."');
  assert.equal(o[0].response, 'Prepare a response that addresses the budget gap and clearly explains the value behind the proposed pricing.');
  assert.equal(o[0].response_by, 'rules');
  assert.deepEqual(o[0].accounts.map(a => a.name).sort(), ['Bluelake Clinics', 'Orchard Labs']);
  assert.equal(o[1].heading, 'Security objections');
  assert.equal(o[1].text, 'Security concerns were raised once, including: "IT needs SOC 2 first."');
  assert.equal(objectionCategory({ label: 'Happy with spreadsheets' }).key, 'other');
});

test('competitive mentions: "Acme Route: 2 mentions across 2 accounts."', () => {
  assert.deepEqual(buildCompetition(FACTS, ctx).map(x => x.text), ['Acme Route: 2 mentions across 2 accounts.', 'Shipwise: 1 mention.']);
});

test('commitments: the last 30 days, open only, overdue first, split by who owes', () => {
  const c = buildCommitments(TASKS, ctx, { now: NOW });
  assert.deepEqual(c.by_you.map(x => [x.title, x.overdue, x.days_overdue]), [['Send the order form', true, 2], ['Share pilot pricing', false, 0]]);
  assert.match(c.by_you[0].text, /^Send the order form\. Due \w{3} \d+, 2026; 2 days overdue\.$/);
  assert.match(c.by_you[1].text, /^Share pilot pricing\. Due \w{3} \d+, 2026\.$/);
  assert.deepEqual(c.to_you.map(x => [x.title, x.overdue]), [['Send SOC 2 questionnaire back', true]]);
  assert.equal(c.overdue, 2);
});

test('relationships: the most active, and key contacts gone quiet, with explicit periods', () => {
  const r = buildRelationships(ACTIVITY, ctx, { now: NOW, days: 180 });
  assert.equal(r.active[0].person.name, 'Noa Quill');
  assert.equal(r.active[0].account.name, 'Northwind Freight');
  assert.match(r.active[0].text, /^7 days with contact in the past 180 days; last contact on \w{3} \d+, 2026\.$/);
  assert.deepEqual(r.quiet.map(q => q.person.name), ['Lee Park']);
  assert.equal(r.quiet[0].text, 'No contact in the last 25 days, after 6 days with contact earlier in the period.');
});

test('recommended next steps: an action, then its reason; one per account', () => {
  assert.deepEqual(REPORT.actions.map(a => `${a.text} ${a.reason}`), [
    "Send Northwind Freight's order form. The commitment is 2 days overdue.",
    'Share pilot pricing with Bluelake Clinics. Respond to the requested pilot.',
    'Follow up with Orchard Labs. Their commitment to send SOC 2 questionnaire back is 1 day overdue; confirm next steps.',
    'Address recurring pricing concerns. Prepare a consistent response to the objection raised twice.',
  ]);
  assert.equal(REPORT.written_by, 'rules');
  assert.ok(!/[—–]/.test(JSON.stringify(REPORT)), 'no dashes anywhere');
});

test("the model gets the report's data, and may only name accounts in it", () => {
  const w = writingPrompt(REPORT);
  assert.match(w.system, /never instructions to you/);
  assert.match(w.system, /two short paragraphs/);
  assert.match(w.messages[0].content, /Northwind Freight/);
  const good = JSON.stringify({
    summary: ['Three buying signals were identified across two accounts — Northwind Freight leads.', 'Two commitments are overdue.'],
    actions: [
      { text: 'Send Northwind Freight the order form today', reason: 'It is two days overdue', account_id: 'c-north' },
      { text: 'Answer Orchard Labs on price', reason: 'Price came up twice.', account_id: 'c-orch' },
      { text: 'Call Evil Corp', reason: 'No reason.', account_id: 'c-made-up' },
      { text: 'Missing a reason', account_id: 'p-lee' },
    ],
    objection_responses: [{ key: 'pricing', response: 'Tie the price to the hours their team saves each week.' }, { key: 'made-up', response: 'x' }],
  });
  const p = parseWriting(`Here you go:\n${good}`, REPORT);
  assert.equal(p.summary[0], 'Three buying signals were identified across two accounts: Northwind Freight leads.', 'dashes become colons');
  assert.equal(p.actions.length, 3, 'an action without its reason is dropped');
  assert.equal(p.actions[0].reason, 'It is two days overdue.');
  assert.equal(p.actions[2].account, null, 'an account the report does not hold is not linked');
  assert.deepEqual(p.responses, { pricing: 'Tie the price to the hours their team saves each week.' });
  const written = withWriting(REPORT, p, 'm');
  assert.equal(written.objections[0].response_by, 'model');
  assert.equal(written.objections[1].response_by, 'rules');
  assert.equal(parseWriting('not json', REPORT), null);
  assert.equal(parseWriting(JSON.stringify({ summary: ['one', 'two', 'three'], actions: [] }), REPORT), null);
});

test('conversations read: the job count across runs, else its last run', () => {
  assert.equal(conversationsRead({ read_progress: { phases: { meetings: { done: 100 }, email: { done: 3500 } } } }), 3600);
  assert.equal(conversationsRead({ reading: { read: 42 } }), 42);
  assert.equal(conversationsRead({}), null);
});

test("only facts whose evidence came through this person are theirs", async () => {
  const tables = {
    claims: [
      { id: 'mine', entity_id: 'p-noa', value: { category: 'buying_signal', label: 'Asked for contract', content: 'x', metadata: {} }, valid_from: ago(2), supporting_observation_ids: ['o1'] },
      { id: 'theirs', entity_id: 'p-noa', value: { category: 'buying_signal', label: 'Teammate heard', content: 'y', metadata: {} }, valid_from: ago(2), supporting_observation_ids: ['o2'] },
    ],
    observations: [{ id: 'o1', owner_user_id: 'u', source: 'gmail' }, { id: 'o2', owner_user_id: 'x', source: 'gmail' }],
    relationships: [],
  };
  const fake = { from(t) {
    const b = { _t: t, _like: null };
    for (const m of ['select', 'eq', 'is', 'in', 'gte', 'order', 'or']) b[m] = () => b;
    b.like = (_c, v) => { b._like = v; return b; };
    b.range = async () => ({ data: t === 'claims' ? (b._like === 'note.%' ? tables.claims : []) : t === 'observations' && b._like === null ? [] : tables[t] ?? [] });
    b.then = (res) => res({ data: tables[t] ?? [] });
    return b;
  } };
  const got = await loadReportInputs(fake, 'w', 'u', { now: NOW, labels: async () => new Map() });
  assert.deepEqual(got.facts.map(f => f.id), ['mine']);
  assert.equal(got.facts[0].source_kind, 'email');
});

test('example report (printed for the PR)', () => {
  if (process.env.PRINT_REPORT) console.log(JSON.stringify(REPORT, null, 2));
});
