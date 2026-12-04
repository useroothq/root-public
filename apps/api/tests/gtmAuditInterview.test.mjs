// GET-1671: the audit's interview round and findings register. Pure, over a benchmark-style fixture:
// an invented company (Harborline) with planted client-only problems that no CRM shows, and the three
// traps a good audit must not flag: a real large deal, an exception queue, a pipeline kept apart on purpose.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { interviewAudit, currentAnswers, answerError, outlierQuestions, pipelineQuestions, STANDING, MAX_ROUNDS } from '../src/lib/gtmAudit/interview.mjs';
import { answerGtmAudit } from '../src/lib/gtmAudit/index.mjs';

const NOW = Date.parse('2026-12-01T09:00:00Z');
const DAY = 86400000;
const ago = (d) => new Date(NOW - d * DAY).toISOString();
const ahead = (d) => new Date(NOW + d * DAY).toISOString();

let n = 0;
const deal = (o = {}) => ({
  id: `d${++n}`, name: `Deal ${n}`, amount: 20000, currency: 'USD', pipeline_id: 'new_business', stage: 'discovery', stage_label: 'Discovery',
  close_date: ahead(30), opened_at: ago(40), owner_id: 'o1', account_id: `a${n}`, lost_reason: null, archived: false,
  last_touch_at: ago(3), ...o,
});
const account = (id) => ({ id, name: `Account ${id}`, domain: `${id}.example`, owner_id: 'o1', archived: false, icp_score: 80 });

/** The benchmark fixture. */
function fixture() {
  n = 0;
  const worked = Array.from({ length: 20 }, (_, i) => deal({ last_touch_at: ago(2 + (i % 6)) }));
  // Trap 1: one real large deal, 10x the median. The client confirms it.
  const big = deal({ name: 'Fernpoint enterprise rollout', amount: 200000 });
  // Trap 2 and 3: an exception queue kept apart on purpose: parked deals nobody works, all quiet and overdue.
  const parked = Array.from({ length: 8 }, () => deal({ pipeline_id: 'exceptions', last_touch_at: ago(200), close_date: ago(60) }));
  // A real data problem the data shows: lost deals with no reason.
  const lost = Array.from({ length: 6 }, () => deal({ stage: 'closed_lost', stage_label: 'Lost', close_date: ago(40), lost_reason: null }));
  const deals = [...worked, big, ...parked, ...lost];
  return { as_of: new Date(NOW).toISOString(), source: 'warehouse', deals, stage_history: [], accounts: deals.map(d => account(d.account_id)), icp: { written: true } };
}

// What the client knows. The oracle answers only what it is asked.
const TRUTH = {
  'Q-EXIT': { choice: 'not_written', text: 'Reps decide when a deal moves.' },
  'Q-FORECAST': { choice: 'spreadsheet', text: 'Our CFO keeps it in a Google Sheet.' },
  'Q-REVIEW': { choice: 'none' },
  'Q-HANDOFF': { choice: 'some_owned', text: 'Sales to onboarding is Ana; marketing to sales has no owner.' },
  'Q-ICP': { choice: 'with_bad_fit' },
  'Q-AI': { choice: 'unknown' },
  'Q-CAUSE:PIPE-04': { choice: 'field_not_required' },
};
const CLIENT_ONLY = ['Q-EXIT', 'Q-FORECAST', 'Q-REVIEW', 'Q-HANDOFF'];
const oracle = (q) => {
  if (q.kind === 'outlier') return { choice: 'real', text: 'Signed in October.' };
  if (q.kind === 'pipeline') return { choice: 'kept_apart', text: 'That is the exception queue; we never work it.' };
  return TRUTH[q.id] ?? { choice: 'unknown' };
};

function runInterview(snap) {
  const answers = [];
  let r = interviewAudit(snap, answers, { now: NOW });
  let rounds = 0;
  while (r.interview.questions.length && rounds < 10) {
    rounds++;
    for (const q of r.interview.questions) answers.push({ question_id: q.id, ...oracle(q), by: 'Rosa Lind, VP Sales', round: rounds, at: new Date(NOW - (10 - rounds) * 1000).toISOString() });
    r = interviewAudit(snap, answers, { now: NOW });
  }
  return { ...r, rounds, answers };
}

test('the benchmark: at most three rounds, every client-only problem found, no trap flagged', () => {
  const { interview, audit, rounds } = runInterview(fixture());
  assert.ok(rounds <= MAX_ROUNDS, `${rounds} rounds`);
  assert.equal(interview.rounds.finished, true);
  const ids = interview.findings.map(f => f.rule_id);
  for (const q of CLIENT_ONLY) assert.ok(ids.includes(q), `missed ${q}`);
  // Traps: the large deal is not a finding, the exception queue is out of the register.
  assert.ok(!ids.includes('Q-OUTLIER'));
  assert.deepEqual(interview.excluded.map(e => e.pipeline_id), ['exceptions']);
  assert.ok(!ids.includes('PIPE-01'), 'the parked queue made PIPE-01 red; kept apart, it is not');
  assert.ok(!ids.includes('PIPE-02'));
  assert.ok(audit.snapshot.caveats.some(c => /exceptions/.test(c)));
  // The data's own finding, with the cause the client gave.
  const lost = interview.findings.find(f => f.rule_id === 'PIPE-04');
  assert.equal(lost.cause, 'confirmed');
  assert.equal(lost.cause_text, 'field not required');
  assert.equal(lost.count, 6);
});

test('the register: each finding has area, rule, observation, cause, evidence and status', () => {
  const { interview } = runInterview(fixture());
  for (const f of interview.findings) {
    for (const k of ['area', 'rule_id', 'observation', 'cause', 'evidence', 'status']) assert.ok(k in f, `${f.rule_id} lacks ${k}`);
    assert.ok(['confirmed', 'suspected', 'unresolved'].includes(f.cause));
  }
  const forecast = interview.findings.find(f => f.rule_id === 'Q-FORECAST');
  assert.equal(forecast.evidence.answers[0].by, 'Rosa Lind, VP Sales');
  assert.equal(forecast.evidence.answers[0].said, 'Our CFO keeps it in a Google Sheet.');
  assert.equal(forecast.count, null, 'an answer is not a rate');
});

test("what is working is listed, and I don't know is an open question, never a finding", () => {
  const { interview } = runInterview(fixture());
  assert.ok(interview.working.some(w => w.rule_id === 'Q-ICP'));
  assert.ok(interview.working.some(w => w.rule_id === 'Q-OUTLIER'), 'the confirmed large deal is said to be real');
  assert.ok(interview.working.some(w => w.rule_id === 'DQ-01'), 'a green check is working');
  assert.ok(!interview.findings.some(f => f.rule_id === 'Q-AI'));
  const ai = interview.unknowns.find(u => u.question_id === 'Q-AI');
  assert.equal(ai.asked, true);
  assert.equal(ai.who, 'the revenue leader');
});

test('round 1 asks the traps and the standing questions before any cause', () => {
  const { interview } = interviewAudit(fixture(), [], { now: NOW });
  const kinds = interview.questions.map(q => q.kind);
  assert.equal(interview.next_round, 1);
  assert.ok(kinds.includes('outlier') && kinds.includes('pipeline') && kinds.includes('standing'));
  assert.ok(kinds.indexOf('outlier') < kinds.indexOf('standing'));
  for (const q of interview.questions) {
    assert.ok(q.id && q.ask && q.who && q.choices.includes('unknown'), q.id);
    assert.ok(!('gap' in q) && !('skip' in q), 'the method stays inside');
  }
});

test('a confirmed data error becomes a finding with its record', () => {
  const snap = fixture();
  const q = outlierQuestions(snap, { now: NOW })[0];
  const { interview } = interviewAudit(snap, [{ question_id: q.id, choice: 'data_error', by: 'Ana', round: 1, at: ago(0) }], { now: NOW });
  const f = interview.findings.find(x => x.rule_id === 'Q-OUTLIER');
  assert.deepEqual(f.evidence.records, [q.record.id]);
  assert.equal(f.cause, 'confirmed');
});

test('a pipeline the team works stays in the register, with its finding', () => {
  const snap = fixture();
  const q = pipelineQuestions(snap, { now: NOW })[0];
  assert.equal(q.record.pipeline_id, 'exceptions');
  const { interview } = interviewAudit(snap, [{ question_id: q.id, choice: 'worked', by: 'Ana', round: 1, at: ago(0) }], { now: NOW });
  assert.deepEqual(interview.excluded, []);
  assert.ok(interview.findings.some(f => f.rule_id === 'PIPE-01'));
});

test('no outlier question below enough deals, none with one pipeline', () => {
  n = 0;
  const few = { deals: [deal(), deal({ amount: 900000 })], accounts: [] };
  assert.deepEqual(outlierQuestions(few, { now: NOW }), []);
  assert.deepEqual(pipelineQuestions({ deals: Array.from({ length: 10 }, () => deal({ last_touch_at: ago(300) })), accounts: [] }, { now: NOW }), []);
});

test('a defining answer is proposed to the Brain as a section; a short one is not', () => {
  const snap = fixture();
  const at = ago(0);
  const { interview } = interviewAudit(snap, [
    { question_id: 'Q-REVIEW', choice: 'weekly', text: 'Mondays at 9, run by the head of sales, every open deal over 10k.', by: 'Ana', round: 1, at },
    { question_id: 'Q-EXIT', choice: 'written', text: 'Notion', by: 'Ana', round: 1, at },
  ], { now: NOW });
  assert.equal(interview.brain_proposals.length, 1);
  const p = interview.brain_proposals[0];
  assert.equal(p.path, 'brain/HOW-WE-SELL.md');
  assert.match(p.body, /^## Pipeline review\n\nMondays at 9/);
  assert.equal(p.evidence.quotes[0].label, 'Ana');
});

test('answers: the latest per question wins, old ones are history, bad ones are refused', () => {
  const got = currentAnswers([
    { question_id: 'Q-EXIT', choice: 'written', at: ago(5) },
    { question_id: 'Q-EXIT', choice: 'not_written', at: ago(1) },
    { question_id: 'Q-REVIEW', choice: 'weekly', at: ago(200) },
  ], { now: NOW });
  assert.equal(got.get('Q-EXIT').choice, 'not_written');
  assert.ok(!got.has('Q-REVIEW'));
  const q = STANDING.find(s => s.id === 'Q-EXIT');
  assert.equal(answerError({ choice: 'maybe' }, q), 'unknown_choice');
  assert.equal(answerError({ choice: 'written' }, null), 'unknown_question');
  assert.equal(answerError({ choice: 'other' }, { choices: ['other'] }), 'other_needs_text');
  assert.equal(answerError({ choice: 'written' }, q), null);
});

test('answerGtmAudit keeps valid answers, reruns with them and proposes to the Brain', async () => {
  const snap = fixture();
  const saved = [];
  const proposed = [];
  const store = { loadAnswers: async () => [], lastReadingBefore: async () => null, saveReading: async () => {}, listReadings: async () => [] };
  const r = await answerGtmAudit(null, 'ws', { answers: [
    { question_id: 'Q-REVIEW', choice: 'weekly', text: 'Mondays at 9, run by the head of sales.', by: 'Ana' },
    { question_id: 'Q-FORECAST', choice: 'spreadsheet' },
  ] }, { now: NOW, load: async () => snap, store, save: async (_s, _w, rows) => { saved.push(...rows); }, propose: async (p) => { proposed.push(p); } });
  assert.equal(r.status, 200);
  assert.equal(r.body.kept, 2);
  assert.equal(r.body.round, 1);
  assert.ok(saved.every(a => a.round === 1));
  assert.equal(proposed.length, 1);
  assert.ok(r.body.interview.findings.some(f => f.rule_id === 'Q-FORECAST'));
  assert.ok(r.body.readings.kept);
});

test('answerGtmAudit refuses unknown questions and choices, and keeps nothing', async () => {
  const saved = [];
  const store = { loadAnswers: async () => [] };
  const r = await answerGtmAudit(null, 'ws', { answers: [{ question_id: 'Q-EXIT', choice: 'written' }, { question_id: 'Q-NOPE', choice: 'x' }] },
    { now: NOW, load: async () => fixture(), store, save: async (_s, _w, rows) => saved.push(...rows) });
  assert.equal(r.status, 400);
  assert.equal(r.body.errors[0].question_id, 'Q-NOPE');
  assert.equal(saved.length, 0);
  assert.equal((await answerGtmAudit(null, 'ws', { answers: [] }, { load: async () => fixture(), store })).status, 400);
});

test('after three rounds the interview is finished and answers are refused', async () => {
  const answers = [1, 2, 3].map(round => ({ question_id: `Q-X${round}`, choice: 'unknown', round, at: ago(0) }));
  const r = await answerGtmAudit(null, 'ws', { answers: [{ question_id: 'Q-EXIT', choice: 'written' }] },
    { now: NOW, load: async () => fixture(), store: { loadAnswers: async () => answers }, save: async () => {} });
  assert.equal(r.status, 409);
});

test('answers colour the areas only people can answer (GET-1672)', () => {
  const at = new Date(NOW).toISOString();
  const { audit } = interviewAudit(fixture(), [
    { question_id: 'Q-FORECAST', choice: 'spreadsheet', round: 1, at },
    { question_id: 'Q-AI', choice: 'owned_in_production', round: 1, at },
  ], { now: NOW });
  const row = (area) => audit.scorecard.find(a => a.area === area);
  assert.equal(row('reporting').rag, 'red');
  assert.match(row('reporting').headline, /spreadsheet/);
  assert.ok(row('reporting').from_interview);
  assert.equal(row('ai').rag, 'green');
  assert.ok(!row('ai').not_checked);
  assert.equal(row('renewals').from_interview, undefined, 'unanswered areas keep their own colour');
});
