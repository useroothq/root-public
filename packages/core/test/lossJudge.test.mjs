// The loss reason judged from the facts already filed (GET-1848): no conversation is read again, the
// judge sees the buyer's facts before the close, names the fact it rests on, and its verdict wins over
// one conversation's read. Invented names only.
// Run: node --test packages/core/test/lossJudge.test.mjs (after npx tsc in packages/core)

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  judgeFacts, buildLossJudgePrompt, checkLossJudge, judgeLoss, lossJudgeFact, lossJudgeCurrent,
  LOSS_JUDGE_VERSION, LOSS_JUDGE_PROPERTY, JUDGE_LOOKBACK_DAYS,
} from '../dist/engineV2/lossJudge.mjs';
import { statedReasonFromClaim, LOSS_REASON_STATED_PREFIX } from '../dist/engineV2/lossReason.mjs';
import { primaryLossReason, primaryReasonFact } from '../dist/services/lossReason.mjs';

const CLOSE = '2026-10-30T12:00:00.000Z';
const ago = (days) => new Date(Date.parse(CLOSE) - days * 86_400_000).toISOString();
const DEAL = { deal_id: 'd-harbor', outcome: 'lost', closed_at: CLOSE, name: 'Harborline - New Business' };

const CLAIMS = [
  { id: 'c-sec', category: 'objection', content: 'Asked whether call recordings leave the building', at: ago(40), source_ref: 'source://fireflies/hb-1', speaker: 'Mara Fenwick' },
  { id: 'c-pain', category: 'pain', content: 'Spreadsheet decays during the week', at: ago(40), source_ref: 'source://fireflies/hb-1' },
  { id: 'c-ours', category: 'objection', content: 'Theo offered to build the template', at: ago(20), source_ref: 'source://fireflies/hb-2', side: 'ours' },
  { id: 'c-stop', category: 'risk_signal', content: 'Evaluation is stopped; not choosing any tool for now', quote: "we're not choosing anything for now", at: ago(20), source_ref: 'source://fireflies/hb-2', speaker: 'Mara Fenwick' },
  { id: 'c-old', category: 'objection', content: 'Too old to count', at: ago(JUDGE_LOOKBACK_DAYS + 5), source_ref: 'source://fireflies/hb-0' },
  { id: 'c-after', category: 'risk_signal', content: 'Said after the close', at: new Date(Date.parse(CLOSE) + 5 * 86_400_000).toISOString() },
  { id: 'c-tx', category: 'general', content: '———— Transcript ———— Theo: hi', at: ago(20) },
];
const STATED = [{ id: 's-email', kind: 'security', text: 'Asked about data', quote: 'we need to check data', source_ref: 'source://gmail/hb-thread', said_at: ago(3) }];

test('judgeFacts: the buyer\'s facts in the window, oldest first, numbered; no pains, no our side, no transcript', () => {
  const f = judgeFacts({ claims: CLAIMS, stated: STATED, closedAt: CLOSE });
  assert.deepEqual(f.map(x => x.claim_id), ['c-sec', 'c-stop', 's-email']);
  assert.deepEqual(f.map(x => x.ref), ['F1', 'F2', 'F3']);
  assert.equal(f[1].via, 'call');
  assert.equal(f[2].via, 'email');
  assert.equal(f[2].category, 'reason_read', 'an earlier read is a fact the judge can weigh');
  assert.deepEqual(judgeFacts({ claims: CLAIMS, closedAt: null }), []);
  assert.deepEqual(judgeFacts({ claims: CLAIMS, closedAt: CLOSE, isOurs: (c) => c.speaker === 'Mara Fenwick' }).map(x => x.claim_id), []);
});

test('buildLossJudgePrompt names the deal and lists each fact with its date, channel and words', () => {
  const facts = judgeFacts({ claims: CLAIMS, closedAt: CLOSE });
  const p = buildLossJudgePrompt({ ourCompany: 'Lumen', deal: DEAL, competitorNames: ['Fernpoint'], facts });
  assert.match(p.system, /Harborline - New Business/);
  assert.match(p.system, /Fernpoint/);
  assert.match(p.system, /VERDICT/);
  assert.match(p.user, /F2 · 2026-10-10 · call · risk_signal · Mara Fenwick: Evaluation is stopped/);
});

test('checkLossJudge keeps a known kind resting on a fact that exists, nothing else', () => {
  const facts = judgeFacts({ claims: CLAIMS, closedAt: CLOSE });
  const ok = checkLossJudge({ loss_judgment: { kind: 'no_decision', facts: ['F2'], why: 'They stopped the evaluation' } }, facts);
  assert.equal(ok.kind, 'no_decision');
  assert.equal(ok.basis, 'inferred', 'inferred unless the judge says stated');
  assert.equal(checkLossJudge({ loss_judgment: { kind: 'no_decision', basis: 'stated', facts: ['F2'] } }, facts).basis, 'stated');
  assert.deepEqual(ok.facts.map(f => f.claim_id), ['c-stop']);
  assert.equal(checkLossJudge({ loss_judgment: { kind: 'none' } }, facts), null);
  assert.equal(checkLossJudge({ loss_judgment: { kind: 'vibes', facts: ['F2'] } }, facts), null);
  assert.equal(checkLossJudge({ loss_judgment: { kind: 'budget', facts: ['F99'] } }, facts), null, 'a fact that does not exist');
  assert.equal(checkLossJudge({}, facts), null);
  const c = checkLossJudge({ loss_judgment: { kind: 'competitor', competitor: 'Fernpoint', facts: 'F1' } }, facts);
  assert.deepEqual(checkLossJudge({ loss_judgment: { kind: 'budget', facts: 'F1, F2' } }, facts).facts.map(f => f.ref), ['F1', 'F2'], 'refs in one string');
  assert.equal(c.competitor, 'Fernpoint');
  assert.equal(checkLossJudge({ loss_judgment: { kind: 'competitor', competitor: 'null', facts: ['F1'] } }, facts).competitor, null);
});

test('judgeLoss asks over the facts (a vote of three by default), and not at all without facts', async () => {
  const calls = [];
  const ask = async (pass, model, system, user) => { calls.push({ pass, model, user }); return { parsed: { loss_judgment: { kind: 'no_decision', facts: ['F2'], why: 'Stopped' } } }; };
  const facts = judgeFacts({ claims: CLAIMS, closedAt: CLOSE });
  const r = await judgeLoss({ ask, model: 'm', deal: DEAL, facts, ourCompany: 'Lumen' });
  assert.equal(r.verdict.kind, 'no_decision');
  assert.equal(calls.length, 3);
  assert.equal(calls[0].pass, 'loss_judge');
  const none = await judgeLoss({ ask, model: 'm', deal: DEAL, facts: [] });
  assert.equal(none.verdict, null);
  assert.equal(calls.length, 3, 'no ask without facts');
});

test('lossJudgeFact carries the version and the latest cited fact; a "none" is a versioned marker', () => {
  const facts = judgeFacts({ claims: CLAIMS, closedAt: CLOSE });
  const verdict = checkLossJudge({ loss_judgment: { kind: 'no_decision', facts: ['F1', 'F2'], why: 'Stopped' } }, facts);
  const v = lossJudgeFact(verdict, { deal: DEAL, factCount: facts.length, model: 'm', now: new Date(CLOSE) });
  assert.equal(LOSS_JUDGE_PROPERTY, `${LOSS_REASON_STATED_PREFIX}judge`);
  assert.equal(v.judge_version, LOSS_JUDGE_VERSION);
  assert.equal(v.kind, 'no_decision');
  assert.equal(v.source_ref, 'source://fireflies/hb-2', 'the latest cited fact');
  assert.equal(v.quote, "we're not choosing anything for now");
  assert.deepEqual(v.fact_ids, ['c-sec', 'c-stop']);
  assert.ok(lossJudgeCurrent(v));
  assert.ok(!lossJudgeCurrent({ ...v, judge_version: LOSS_JUDGE_VERSION - 1 }), 'an older version is judged again');
  assert.ok(!lossJudgeCurrent(null));
  const none = lossJudgeFact(null, { deal: DEAL });
  assert.equal(none.kind, 'none');
  assert.ok(lossJudgeCurrent(none));
  assert.equal(statedReasonFromClaim({ id: 'j', value: none }), null, 'the marker is never a reason');
});

test('the judged reason wins over a later single-conversation read', () => {
  const facts = judgeFacts({ claims: CLAIMS, closedAt: CLOSE });
  const verdict = checkLossJudge({ loss_judgment: { kind: 'no_decision', facts: ['F2'], why: 'Stopped' } }, facts);
  const judged = statedReasonFromClaim({ id: 'j', value: lossJudgeFact(verdict, { deal: DEAL }) });
  assert.equal(judged.judged, true);
  const r = primaryLossReason({ outcome: 'lost', closedAt: CLOSE, claims: CLAIMS, touches: [ago(1)], stated: [...STATED, judged] });
  assert.equal(r.key, 'no_decision');
  assert.equal(r.basis, 'stated');
  assert.equal(r.judged, true);
  assert.equal(primaryReasonFact(r, { outcome: 'lost', closedAt: CLOSE }).from_judge, true);
  assert.equal(r.judge_basis, 'inferred', 'the judge said nothing about its basis');
  // Without the judge, the email's read stands as before.
  const before = primaryLossReason({ outcome: 'lost', closedAt: CLOSE, claims: CLAIMS, touches: [ago(1)], stated: STATED });
  assert.equal(before.key, 'security');
  assert.equal(before.judged, false);
});

test('judgeFactsHash: the same facts give the same hash, other facts another (GET-1855)', async () => {
  const { judgeFactsHash } = await import('../dist/engineV2/lossJudge.mjs');
  const a = judgeFacts({ claims: CLAIMS, closedAt: CLOSE });
  const b = judgeFacts({ claims: [...CLAIMS].reverse(), closedAt: CLOSE });
  assert.equal(judgeFactsHash(a), judgeFactsHash(b), 'order of the rows read does not matter');
  const c = judgeFacts({ claims: [...CLAIMS, { id: 'c-new', category: 'risk_signal', content: 'Finance froze new tools', at: ago(2) }], closedAt: CLOSE });
  assert.notEqual(judgeFactsHash(a), judgeFactsHash(c));
});

test('majorityVerdict: the kind most answers gave wins, ties by stated answers then by name; none can win', async () => {
  const { majorityVerdict } = await import('../dist/engineV2/lossJudge.mjs');
  const v = (kind, basis = 'inferred', competitor = null) => ({ kind, basis, competitor, facts: [{ ref: 'F1' }] });
  assert.equal(majorityVerdict([v('timing'), v('no_decision'), v('no_decision')]).kind, 'no_decision');
  assert.deepEqual(majorityVerdict([v('timing'), v('no_decision'), v('no_decision')]).votes, { timing: 1, no_decision: 2 });
  assert.equal(majorityVerdict([v('timing'), v('no_decision', 'stated')]).kind, 'no_decision', 'a tie goes to the stated answer');
  assert.equal(majorityVerdict([v('timing'), v('no_decision')]).kind, 'no_decision', 'then by name, never by order');
  assert.equal(majorityVerdict([v('no_decision'), v('timing')]).kind, 'no_decision');
  const comp = majorityVerdict([v('competitor', 'inferred', 'Fernpoint'), v('competitor', 'inferred', 'fernpoint'), v('budget')]);
  assert.equal(comp.kind, 'competitor');
  assert.equal(majorityVerdict([null, null, v('budget')], 3), null, 'two answers gave no reason');
  assert.equal(majorityVerdict([], 0), null);
});

test('judgeLoss asks once per vote and files the majority; lossJudgeCurrent needs the same version and facts', async () => {
  const { judgeFactsHash } = await import('../dist/engineV2/lossJudge.mjs');
  const kinds = ['timing', 'no_decision', 'no_decision'];
  let n = 0;
  const ask = async () => ({ parsed: { loss_judgment: { kind: kinds[n++ % 3], facts: ['F2'], why: 'x' } } });
  const facts = judgeFacts({ claims: CLAIMS, closedAt: CLOSE });
  const r = await judgeLoss({ ask, model: 'm', deal: DEAL, facts });
  assert.equal(n, 3);
  assert.equal(r.verdict.kind, 'no_decision');
  const hash = judgeFactsHash(facts);
  const value = lossJudgeFact(r.verdict, { deal: DEAL, factsHash: hash });
  assert.deepEqual(value.votes, { timing: 1, no_decision: 2 });
  assert.ok(lossJudgeCurrent(value, hash));
  assert.ok(!lossJudgeCurrent(value, 'another'), 'other facts: judged again');
  await judgeLoss({ ask, model: 'm', deal: DEAL, facts, votes: 1 });
  assert.equal(n, 4);
});

test('checkLossJudge resolves generic/unnamed CS platform placeholder to the known competitor on the account', () => {
  const accountClaims = [
    { id: 'c-1', category: 'competitor', content: 'Already uses Halvara as their CS platform', at: ago(30), source_ref: 'source://fireflies/hb-1' },
    { id: 'c-2', category: 'risk_signal', content: 'COO said their CS platform bundled onboarding module is already included', quote: 'our CS platform onboarding module is already included in what we pay for', at: ago(5), source_ref: 'source://fireflies/hb-2' },
  ];
  const facts = judgeFacts({ claims: accountClaims, closedAt: CLOSE });
  const prompt = buildLossJudgePrompt({ ourCompany: 'Lumen', deal: DEAL, competitorNames: ['Halvara', 'Fernpoint'], facts });
  assert.match(prompt.system, /unnamed CS platform/i);
  const resolved = checkLossJudge(
    { loss_judgment: { kind: 'competitor', competitor: 'unnamed CS platform', basis: 'stated', facts: ['F2'], why: 'Bundled onboarding module' } },
    facts,
    { competitorNames: ['Halvara', 'Fernpoint'] },
  );
  assert.equal(resolved.kind, 'competitor');
  assert.equal(resolved.competitor, 'Halvara');
  // Ambiguous when two known competitors appear in the account's facts: stays null rather than guessing.
  const ambiguousFacts = judgeFacts({
    claims: [...accountClaims, { id: 'c-3', category: 'competitor', content: 'Also looked at Fernpoint', at: ago(25), source_ref: 'source://fireflies/hb-1' }],
    closedAt: CLOSE,
  });
  const ambiguous = checkLossJudge(
    { loss_judgment: { kind: 'competitor', competitor: 'unnamed CS platform', basis: 'stated', facts: ['F3'], why: 'Bundled module' } },
    ambiguousFacts,
    { competitorNames: ['Halvara', 'Fernpoint'] },
  );
  assert.equal(ambiguous.competitor, null);
});
