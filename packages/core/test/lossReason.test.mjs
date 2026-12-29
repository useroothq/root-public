// One main reason per lost deal (GET-1837): what the buyer said nearest the close outranks what was
// mentioned early on, a deal that went quiet with no stated reason is no decision, and the CRM's reason
// sits beside it with agrees or contradicts. Run: node --test packages/core/test/lossReason.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { primaryLossReason, summarizePrimaryReasons, evidenceOf, repReasonKey, competitorIn, primaryReasonFact, competitorFileFor, PRIMARY_REASON_PROPERTY, LOSS_REASONS, NEAR_CLOSE_DAYS } from '../dist/services/lossReason.mjs';
import { buildCloseRecord } from '../dist/services/dealCloseRecord.js';

const CLOSE = '2026-10-30T12:00:00.000Z';
const ago = (days) => new Date(Date.parse(CLOSE) - days * 86_400_000).toISOString();
const base = { outcome: 'lost', openedAt: ago(120), closedAt: CLOSE, touches: [ago(2)] };

test('what the buyer said at the end outranks an objection raised early in the deal', () => {
  const r = primaryLossReason({ ...base, claims: [
    { id: 'o1', category: 'objection', content: 'Worried the rollout takes too long', at: ago(90), status: 'open' },
    { id: 'p1', category: 'competitor', content: 'Pathmint came up as an option', at: ago(80), entity: 'Pathmint' },
    { id: 'c1', category: 'competitor', content: 'Going with Halvara for the routing module', quote: "We're going with Halvara's module, it is already in our stack", at: ago(4), entity: 'Halvara', source_ref: 'call:fernpoint-2026-10-26' },
  ] });
  assert.equal(r.key, 'competitor');
  assert.equal(r.competitor, 'Halvara', 'the competitor chosen at the end, not the one mentioned first');
  assert.equal(r.claim_id, 'c1');
  assert.equal(r.quote, "We're going with Halvara's module, it is already in our stack");
  assert.equal(r.source_ref, 'call:fernpoint-2026-10-26');
  assert.equal(r.basis, 'stated');
  assert.equal(r.decision_language, true);
});

test('explicit decision language beats a plain mention that is a little closer to the close', () => {
  const r = primaryLossReason({ ...base, claims: [
    { id: 'b1', category: 'budget', content: 'The budget was cut after the layoffs, so the project is cancelled', at: ago(12) },
    { id: 't1', category: 'timeline', content: 'Their fiscal year starts in January', at: ago(6) },
  ] });
  assert.equal(r.key, 'budget');
  assert.equal(r.claim_id, 'b1');
});

test('a lost deal with no stated reason that went quiet is no decision', () => {
  const r = primaryLossReason({ ...base, touches: [ago(45), ago(60)], claims: [
    { id: 'o1', category: 'objection', content: 'Asked about the data export format', at: ago(70), status: 'open' },
  ] });
  assert.equal(r.key, 'no_decision');
  assert.equal(r.basis, 'silence');
  assert.ok(r.quiet_days >= 21);
});

test('with no silence, a background mention is the reason, marked as background', () => {
  const r = primaryLossReason({ ...base, touches: [ago(3)], claims: [
    { id: 'o1', category: 'objection', content: 'Asked about the data export format', at: ago(70), status: 'open' },
  ] });
  assert.equal(r.key, 'objection');
  assert.equal(r.basis, 'background');
});

test('nothing on record: unexplained, never a guess', () => {
  const r = primaryLossReason({ ...base, touches: [], claims: [] });
  assert.equal(r.key, 'unexplained');
  assert.equal(r.basis, 'none');
});

test('a resolved objection and a past vendor are not why a deal was lost', () => {
  const r = primaryLossReason({ ...base, claims: [
    { id: 'o1', category: 'objection', content: 'Pricing felt high', at: ago(5), status: 'resolved' },
    { id: 'c1', category: 'competitor', content: 'Used Pathmint years ago and dropped it', at: ago(5), entity: 'Pathmint', stance: 'past_failure' },
  ] });
  assert.equal(r.key, 'unexplained');
});

test('security, status quo and a champion who left are read from what was said', () => {
  const sec = primaryLossReason({ ...base, claims: [{ id: 's1', category: 'objection', content: 'Their security review failed on SSO and the SOC 2 report', at: ago(5), status: 'open' }] });
  assert.equal(sec.key, 'security');
  const sq = primaryLossReason({ ...base, claims: [{ id: 'q1', category: 'status_quo', content: 'Decided to stay with their spreadsheets for another year', at: ago(5) }] });
  assert.equal(sq.key, 'status_quo');
  const ch = primaryLossReason({ ...base, claims: [{ id: 'a1', category: 'authority', content: 'Our champion, the ops lead, left the company', at: ago(8), role: 'champion' }] });
  assert.equal(ch.key, 'champion_left');
});

test('an unnamed competitor claim takes a known competitor name from its words', () => {
  assert.equal(competitorIn('They signed with halvara last week', ['Pathmint', 'Halvara']), 'Halvara');
  assert.equal(competitorIn('Looked at other tools', ['Pathmint', 'Halvara']), null);
  const r = primaryLossReason({ ...base, competitorNames: ['Halvara'], claims: [
    { id: 'c1', category: 'competitor', content: 'Went with Halvara in the end', at: ago(3), entity: null },
  ] });
  assert.equal(r.competitor, 'Halvara');
});

test("the CRM's reason sits beside the evidence: agrees or contradicts", () => {
  const claims = [{ id: 'c1', category: 'competitor', content: 'Going with Halvara', at: ago(4), entity: 'Halvara' }];
  assert.equal(primaryLossReason({ ...base, claims, repReason: 'Lost to competitor' }).crm.verdict, 'agrees');
  const no = primaryLossReason({ ...base, claims, repReason: 'Price too high' });
  assert.equal(no.crm.verdict, 'contradicts');
  assert.equal(no.crm.key, 'budget');
  assert.equal(no.crm.words, 'Price too high');
  assert.equal(primaryLossReason({ ...base, claims, repReason: 'Other' }).crm.verdict, 'no_comparison');
  assert.equal(primaryLossReason({ ...base, claims }).crm, null);
  assert.equal(repReasonKey('Went dark / no response'), 'no_decision');
  assert.equal(repReasonKey('Chose Pathmint', ['Pathmint']), 'competitor');
});

test('the primary reasons add up to the lost total, and losses group by competitor name', () => {
  const f = (reason_kind, competitor = null, extra = {}) => ({ reason_kind, competitor: competitor ? { name: competitor, entity_id: null, brain_file: null } : null, ...extra });
  const rows = [
    { deal_id: 'd1', value_usd: 1000, reason: f('competitor', 'Halvara', { quote: 'going with Halvara', source_ref: 'r1', crm_agrees: true, crm_reason: 'Competitor' }) },
    { deal_id: 'd2', value_usd: 2000, reason: f('competitor', 'halvara', { text: 'signed Halvara', crm_agrees: false, crm_reason: 'Price' }) },
    { deal_id: 'd3', value_usd: null, reason: f('no_decision') },
    { deal_id: 'd4', value_usd: 500, reason: f('budget', null, { quote: 'budget cut', crm_agrees: null, crm_reason: 'Other' }) },
    { deal_id: 'd5', value_usd: 500, reason: f('competitor') },
  ];
  const s = summarizePrimaryReasons(rows);
  assert.equal(s.additive, true);
  assert.equal(s.total, 5);
  assert.equal(s.reasons.reduce((n, r) => n + r.deals, 0), 5, 'one reason per deal, so they sum to the total');
  assert.equal(s.reasons[0].key, 'competitor');
  assert.equal(s.reasons[0].deals, 3);
  assert.equal(s.reasons[0].share_pct, 60);
  assert.deepEqual(s.by_competitor.map(c => [c.name, c.losses]), [['Halvara', 2]]);
  assert.equal(s.by_competitor[0].value_usd, 3000);
  assert.equal(s.unnamed_competitor_losses, 1);
  assert.deepEqual(s.crm, { agrees: 1, contradicts: 1, no_comparison: 1, no_crm_reason: 2 });
  assert.ok(LOSS_REASONS.every(r => r.key && r.label));
  assert.equal(NEAR_CLOSE_DAYS, 30);
});

test('the split names each competitor on its own line beside every other reason, and says how each is known (GET-1851)', () => {
  const f = (reason_kind, competitor = null, extra = {}) => ({ reason_kind, competitor: competitor ? { name: competitor } : null, ...extra });
  const rows = [
    ...Array.from({ length: 4 }, (_, i) => ({ deal_id: `n${i}`, value_usd: 1000, reason: f('no_decision', null, { basis: i < 2 ? 'stated' : 'silence' }) })),
    { deal_id: 'h1', value_usd: 3000, reason: f('competitor', 'Halvara', { basis: 'stated', from_judge: true, judge_basis: 'stated' }) },
    { deal_id: 'h2', value_usd: 3000, reason: f('competitor', 'Halvara', { basis: 'stated', from_judge: true, judge_basis: 'inferred' }) },
    { deal_id: 'h3', value_usd: 3000, reason: f('competitor', 'Halvara', { basis: 'stated', from_judge: true, judge_basis: 'inferred' }) },
    { deal_id: 'p1', value_usd: 2000, reason: f('competitor', 'Pathmint', { basis: 'stated' }) },
    { deal_id: 'b1', value_usd: 500, reason: f('budget', null, { basis: 'background' }) },
    { deal_id: 'b2', value_usd: 500, reason: f('budget', null, { basis: 'stated' }) },
  ];
  const s = summarizePrimaryReasons(rows);
  assert.deepEqual(s.split.map(x => [x.label, x.deals]), [
    ['No decision: it stalled, or they chose not to decide', 4],
    ['Lost to Halvara', 3],
    ['Budget or price', 2],
    ['Lost to Pathmint', 1],
  ], 'every reason with its count, each competitor by name, biggest first');
  assert.equal(s.split.reduce((n, x) => n + x.deals, 0), s.total, 'the split adds up to the lost total');
  assert.deepEqual(s.split[0].evidence, { stated: 2, inferred: 0, silence: 2, background: 0, none: 0 });
  assert.deepEqual(s.split[1].evidence, { stated: 1, inferred: 2, silence: 0, background: 0, none: 0 }, 'a judged reason from hints is inferred, not stated');
  assert.equal(evidenceOf({ basis: 'stated', judge_basis: 'inferred' }), 'inferred');
  assert.equal(evidenceOf({ basis: 'silence' }), 'silence');
  assert.equal(evidenceOf(null), 'none');
});

test('the main reason is a fact on the deal, with plain stable fields', () => {
  const files = [{ title: 'Halvara', path: 'brain/competitors/halvara.md', status: 'live', fields: { aliases: ['Halvara Routing'] } }];
  assert.deepEqual(competitorFileFor('halvara routing', files), { title: 'Halvara', path: 'brain/competitors/halvara.md' });
  const p = primaryLossReason({ ...base, repReason: 'Price', claims: [
    { id: 'c1', category: 'competitor', content: 'Going with Halvara Routing', quote: 'we are going with Halvara Routing', at: ago(4), entity: 'Halvara Routing', source_ref: 'call:x' },
  ] });
  const fact = primaryReasonFact(p, { outcome: 'lost', closedAt: CLOSE, competitorFiles: files, now: new Date(CLOSE) });
  assert.equal(PRIMARY_REASON_PROPERTY, 'deal.primary_reason');
  assert.deepEqual(Object.keys(fact), ['outcome', 'closed_at', 'reason_kind', 'reason_label', 'basis', 'competitor', 'text', 'quote', 'source_ref', 'said_at',
    'days_before_close', 'quiet_days', 'claim_id', 'from_reader', 'from_judge', 'judge_basis', 'crm_reason', 'crm_reason_kind', 'crm_agrees', 'built_at']);
  assert.equal(fact.reason_kind, 'competitor');
  assert.deepEqual(fact.competitor, { name: 'Halvara', entity_id: null, brain_file: 'brain/competitors/halvara.md' }, 'named the way the Brain names it');
  assert.equal(fact.crm_reason, 'Price');
  assert.equal(fact.crm_agrees, false);
  assert.equal(fact.source_ref, 'call:x');
});

test('decision words are what the buyer did, not "decision maker" or a date the decision is expected', () => {
  const quiet = { ...base, touches: [ago(150)] };
  assert.equal(primaryLossReason({ ...quiet, claims: [{ id: 't1', category: 'timeline', content: 'Decision expected by end of Q3', at: ago(200) }] }).key, 'no_decision');
  assert.equal(primaryLossReason({ ...quiet, claims: [{ id: 'a1', category: 'authority', content: 'CFO is the final decision maker and owns the budget', at: ago(200), role: 'economic_buyer' }] }).key, 'no_decision');
  assert.equal(primaryLossReason({ ...quiet, claims: [{ id: 'g1', category: 'general', content: 'They selected three vendors for the shortlist, pricing matters', at: ago(200) }] }).key, 'no_decision');
  assert.equal(primaryLossReason({ ...base, claims: [{ id: 'b1', category: 'budget', content: 'Budget is approved for this year', at: ago(5) }] }).key, 'unexplained', 'an approved budget is no reason to lose');
});

test('a competitor named in passing is background; the incumbent they kept is the status quo', () => {
  const passing = primaryLossReason({ ...base, claims: [{ id: 'c1', category: 'competitor', content: 'Gong came up on the call', at: ago(20), entity: 'Gong', stance: 'mentioned' }] });
  assert.equal(passing.basis, 'background');
  const kept = primaryLossReason({ ...base, claims: [{ id: 'c2', category: 'competitor', content: 'They will keep Salesforce for now', at: ago(5), entity: 'Salesforce', stance: 'incumbent' }] });
  assert.equal(kept.key, 'status_quo');
});

test("the CRM's 'stayed with current vendor' is the status quo, not a competitor", () => {
  assert.equal(repReasonKey('Stayed with current vendor'), 'status_quo');
  assert.equal(repReasonKey('Went with in-house build'), 'status_quo');
  assert.equal(repReasonKey('Customer went with existing provider'), 'status_quo');
  assert.equal(repReasonKey('Went with another vendor'), 'competitor');
  assert.notEqual(repReasonKey('Procurement too slow'), 'security', 'slow paperwork is not a security loss');
});

test("a lost deal's close record carries its main reason; a won deal's does not", () => {
  const lost = buildCloseRecord({ ...base, closeDateChanges: [], repReason: 'Budget', claims: [
    { id: 'c1', category: 'competitor', content: 'Going with Halvara', quote: 'we are going with Halvara', at: ago(4), entity: 'Halvara', source_ref: 'call:x' },
  ] });
  assert.equal(lost.primary_reason.key, 'competitor');
  assert.equal(lost.primary_reason.competitor, 'Halvara');
  assert.equal(lost.primary_reason.source_ref, 'call:x');
  assert.equal(lost.primary_reason.crm.verdict, 'contradicts');
  const won = buildCloseRecord({ ...base, outcome: 'won', closeDateChanges: [], claims: [] });
  assert.equal(won.primary_reason, undefined);
});

test('the new numbers are in the semantic layer, each with where it is served', async () => {
  const { METRICS, describeMetric } = await import('../dist/metrics/index.mjs');
  for (const [k, served] of [['primary_loss_reasons', 'GET /v2/report/win_loss'], ['losses_by_competitor', 'GET /v2/report/win_loss'], ['complaint_accounts', 'GET /v2/report/complaints']]) {
    assert.equal(METRICS[k].served_by, served, k);
    assert.ok(describeMetric(k).length > 40, k);
    assert.ok(!/—/.test(describeMetric(k)), `${k}: no em dash`);
  }
  assert.match(describeMetric('primary_loss_reasons'), /within 30 days/);
  assert.match(describeMetric('primary_loss_reasons'), /21 days/);
});

// GET-1844: on a benchmark book the main reason named the competitor on few of the deals lost to it. It
// picked our own rep's general remark, a buyer's question, a data concern read as budget and a
// hypothetical instead. Only the buyer's stated words count, and a competitor they say covers it wins.

test("our side's words are never the reason: side, our_ category, or a speaker on our team", () => {
  const rep = { id: 'r1', category: 'budget', content: 'Sometimes they just got acquired, or their budget got cut. But a lot of them, if you go back, the onboarding dragged.', at: ago(80), speaker: 'Dana Reyes' };
  const quiet = { ...base, touches: [ago(3)] };
  assert.equal(primaryLossReason({ ...quiet, ourNames: ['Dana Reyes'], claims: [rep] }).key, 'unexplained', 'a rep remark is no reason');
  assert.equal(primaryLossReason({ ...quiet, ourNames: ['Dana Reyes'], claims: [{ ...rep, speaker: 'Dana' }] }).key, 'unexplained', 'a first name alone that is one of ours');
  assert.equal(primaryLossReason({ ...quiet, claims: [{ ...rep, speaker: null, side: 'ours' }] }).key, 'unexplained', "side 'ours'");
  assert.equal(primaryLossReason({ ...quiet, claims: [{ ...rep, speaker: null, category: 'our_commitment', content: 'We will cut the price if the budget was cut' }] }).key, 'unexplained', 'an our_ category');
  assert.equal(primaryLossReason({ ...quiet, ourIds: ['p-ours'], claims: [{ ...rep, speaker: null, voiced_by: 'p-ours' }] }).key, 'unexplained', 'voiced by one of ours');
  // A buyer whose first name matches one of ours, said in full, is still the buyer.
  assert.equal(primaryLossReason({ ...quiet, ourNames: ['Dana Reyes'], claims: [{ id: 'b', category: 'budget', content: 'The budget was cut', at: ago(5), speaker: 'Dana Whitfield' }] }).key, 'budget');
  // The same deal had the buyer's competitor fact near the end: that is the reason.
  const r = primaryLossReason({ ...quiet, ourNames: ['Dana Reyes'], competitorNames: ['Halvara'], claims: [rep,
    { id: 'c1', category: 'competitor', content: 'We already pay for Halvara, and it covers enough', at: ago(9), entity: 'Halvara', stance: 'incumbent', speaker: 'Priya Okafor' }] });
  assert.equal(r.key, 'competitor');
  assert.equal(r.competitor, 'Halvara');
  assert.equal(r.claim_id, 'c1');
});

test('a question or a hypothetical is not a reason', () => {
  const quiet = { ...base, touches: [ago(3)] };
  for (const content of [
    'Asked whether customers with a CS platform keep it alongside Lumen',
    'Asked if the budget could stretch to the Lumen add-on',
    'Is the price going up next year?',
  ]) {
    assert.equal(primaryLossReason({ ...quiet, claims: [{ id: 'q', category: 'objection', content, at: ago(5), status: 'open' }] }).key, 'unexplained', content);
  }
  for (const [category, content] of [
    ['status_quo', "One would quietly keep using Trellis and hope I don't notice"],
    ['objection', "One of them would love it. One would say 'another tool.'"],
    ['budget', 'If we were a bigger team the budget might stretch'],
  ]) {
    assert.equal(primaryLossReason({ ...quiet, claims: [{ id: 'h', category, content, at: ago(5), status: 'open' }] }).key, 'unexplained', content);
  }
  // A plain negative is a statement, not a hypothetical.
  assert.equal(primaryLossReason({ ...quiet, claims: [{ id: 'n', category: 'budget', content: "They couldn't find the budget for it this year", at: ago(5) }] }).key, 'budget');
  // The buyer's competitor fact wins over the question asked a week later.
  const r = primaryLossReason({ ...quiet, competitorNames: ['Halvara'], claims: [
    { id: 'q', category: 'objection', content: 'Asked whether customers with a CS platform keep it alongside Lumen', at: ago(2), status: 'open' },
    { id: 'c', category: 'competitor', content: "Someone is looking at Halvara's onboarding module; it might be enough", at: ago(11), entity: 'Halvara', stance: 'mentioned' },
  ] });
  assert.equal(r.key, 'competitor');
  assert.equal(r.basis, 'stated');
});

test('data going to an AI provider is a security concern, not budget', () => {
  const r = primaryLossReason({ ...base, claims: [{ id: 's', category: 'budget', content: 'Sending that to an AI provider is a conversation for us.', at: ago(6) }] });
  assert.equal(r.key, 'security');
  const p = primaryLossReason({ ...base, claims: [{ id: 'p', category: 'objection', content: 'Customer data leaving the EU is a blocker for Fernpoint', at: ago(6), status: 'open' }] });
  assert.equal(p.key, 'security');
});

test('a competitor the buyer says covers it outranks budget and status quo keyword hits near the close', () => {
  const quiet = { ...base, touches: [ago(3)] };
  const r = primaryLossReason({ ...quiet, competitorNames: ['Halvara'], claims: [
    { id: 'b', category: 'budget', content: 'The budget was cut this quarter', at: ago(6) },
    { id: 'q', category: 'status_quo', content: 'Staying with spreadsheets for now', at: ago(4) },
    { id: 'c', category: 'general', content: 'Halvara renewal includes an onboarding module; will examine it before anything else', at: ago(14) },
  ] });
  assert.equal(r.key, 'competitor');
  assert.equal(r.competitor, 'Halvara', 'named from the Brain names when the fact has no entity');
  assert.equal(r.claim_id, 'c');
  // The incumbent they pay for and say is enough is the competitor we lost to, not the status quo.
  const inc = primaryLossReason({ ...quiet, claims: [{ id: 'i', category: 'competitor', content: 'We already pay for Halvara, and it covers enough', at: ago(8), entity: 'Halvara', stance: 'incumbent' }] });
  assert.equal(inc.key, 'competitor');
  // A tool that is no known competitor stays the status quo.
  const tool = primaryLossReason({ ...quiet, competitorNames: ['Halvara'], claims: [{ id: 't', category: 'status_quo', content: 'We already use Trellis and it covers enough', at: ago(8) }] });
  assert.equal(tool.key, 'status_quo');
  // Long before the close, the competitor is background: the stated reason at the end wins.
  const early = primaryLossReason({ ...quiet, competitorNames: ['Halvara'], claims: [
    { id: 'b', category: 'budget', content: 'The budget was cut this quarter', at: ago(6) },
    { id: 'c', category: 'competitor', content: 'Looking at Halvara as well', at: ago(70), entity: 'Halvara', stance: 'evaluating' },
  ] });
  assert.equal(early.key, 'budget');
});

test('a tool they tried long ago, or looked at and turned down, is not who they lost to (GET-1844)', () => {
  const lapsed = primaryLossReason({ ...base, claims: [
    { id: 'p1', category: 'competitor', content: 'Trialled Pathmint last year; never set it up and the trial expired', quote: 'We got busy and never set it up. The trial ran out.', at: ago(21), entity: 'Pathmint', stance: 'mentioned' },
  ] });
  assert.notEqual(lapsed.key, 'competitor', 'a lapsed trial from last year is not a loss to that vendor');
  const rejected = primaryLossReason({ ...base, claims: [
    { id: 'p2', category: 'competitor', content: 'Looked at Pathmint; found it too simple for them', quote: 'Nice and simple, honestly a bit too simple for us.', at: ago(10), entity: 'Pathmint', stance: 'evaluating' },
  ] });
  assert.notEqual(rejected.key, 'competitor', 'a vendor they turned down did not beat us');
  const both = primaryLossReason({ ...base, claims: [
    { id: 'p1', category: 'competitor', content: 'Trialled Pathmint last year; never set it up and the trial expired', at: ago(21), entity: 'Pathmint' },
    { id: 'h1', category: 'competitor', content: "Halvara, their CS platform, includes an onboarding module in the plan they already pay for", at: ago(30), entity: 'Halvara', stance: 'incumbent' },
  ] });
  assert.equal(both.key, 'competitor');
  assert.equal(both.competitor, 'Halvara', 'the vendor that does the job now, not the one they dropped');
});

test('a decision forced by layoffs or a finance cut is budget, and beats a vendor named in passing (GET-1844)', () => {
  const r = primaryLossReason({ ...base, claims: [
    { id: 'p1', category: 'competitor', content: 'Pathmint sent a deck; skimmed it and mainly noticed it is cheaper', at: ago(12), entity: 'Pathmint', stance: 'mentioned' },
    { id: 'b1', category: 'blocker', content: 'Not moving forward: after layoffs, finance cut every new tool, including ours', at: ago(12) },
  ] });
  assert.equal(r.key, 'budget');
  assert.equal(r.claim_id, 'b1');
});

test('a buyer who says nobody decided is no decision, not the concern they raised earlier (GET-1844)', () => {
  for (const words of ["We've decided not to make a decision on this, this year. It's off the list.", 'Everyone liked it, but nobody wants to own it right now.', "It's been a lot here. I think we might revisit it next year."]) {
    const r = primaryLossReason({ ...base, claims: [
      { id: 'o1', category: 'objection', content: 'Unsure the team has bandwidth to set up something new', at: ago(20), status: 'open' },
      { id: 'n1', category: 'risk_signal', content: words, at: ago(6) },
    ] });
    assert.equal(r.key, 'no_decision', words);
    assert.equal(r.claim_id, 'n1');
    assert.equal(r.basis, 'stated');
  }
});

test('the buyer\'s own build is the status quo, and a vendor module "already included" is that vendor covering it (GET-1882)', async () => {
  const { reasonOfClaim } = await import('../dist/services/lossReason.mjs');
  const own = reasonOfClaim({ category: 'competitor', entity: 'Own in-app checklist', stance: 'mentioned',
    content: 'Floated repurposing their in-app checklist instead', quote: 'We already have an in-app checklist feature.' }, ['Halvara']);
  assert.equal(own?.key, 'status_quo');
  assert.equal(own?.competitor, undefined);
  for (const entity of ['In-house tool', 'internal tracker', 'Spreadsheet']) {
    assert.equal(reasonOfClaim({ category: 'competitor', entity, content: 'They already use it' }, [])?.key, 'status_quo', entity);
  }
  const halvara = reasonOfClaim({ category: 'competitor', entity: 'Halvara', stance: 'incumbent',
    content: 'Halvara onboarding module is already included; $24k extra needs a big gap' }, ['Halvara']);
  assert.deepEqual([halvara?.key, halvara?.competitor, halvara?.displace], ['competitor', 'Halvara', true]);
  // A real vendor named "Ownly" is not an own build.
  assert.equal(reasonOfClaim({ category: 'competitor', entity: 'Ownly', stance: 'evaluating', content: 'Looking at Ownly' }, [])?.competitor, 'Ownly');
});
