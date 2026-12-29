// The outlook's this_month read (GET-1853): every open CRM deal judged for this month from its facts, the CRM
// close date only an input. The facts come from root_sql.facts; a fact with no deal goes to its account's only
// open deal and is never guessed onto one of several.
//
// Run: node --test apps/api/tests/thisMonth.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { factsByDeal, lastPush, judgeOpenDeals, factsSql, loadThisMonth } from '../src/lib/thisMonth.mjs';

const NOW = Date.parse('2026-12-04T12:00:00Z');
const daysAgo = (n) => new Date(NOW - n * 86_400_000).toISOString();

const deal = (id, over = {}) => ({
  id, name: `Harborline ${id}`, account_entity_id: `acc-${id}`, amount: 24000, currency: 'USD',
  stage: 'negotiation', stage_label: 'Contract Sent', close_date: '2026-12-18T00:00:00Z', opened_at: '2026-07-01T00:00:00Z',
  forecast_category: null, next_step: null, next_step_at: null, archived: false, ...over,
});
const row = (deal_id, fact, over = {}) => ({
  fact_id: `${deal_id}-${fact.length}`, deal_id, account_id: `acc-${deal_id}`, person_id: null, category: 'timeline', fact,
  quote: null, status: null, side: 'them', speaker_id: null, speaker_name: 'Riley Chen', speaker_role: null,
  said_at: daysAgo(3), source_ref: `source://fireflies/${deal_id}`, ...over,
});

test('factsByDeal: a fact on an open deal is its; a dealless fact goes to the account\'s only open deal, never one of two', () => {
  const open = [deal('d1'), deal('d2', { account_entity_id: 'acc-shared' }), deal('d3', { account_entity_id: 'acc-shared' })];
  const { facts, roles } = factsByDeal([
    row('d1', 'Waiting on signature.'),
    row(null, 'Procurement paperwork is in.', { account_id: 'acc-d1' }),
    row(null, 'Legal redlines back Friday.', { account_id: 'acc-shared' }),
    row('closed-deal', 'Signed last year.'),
    row('d1', 'I sign off on the budget.', { speaker_id: 'p9', speaker_role: 'economic_buyer' }),
  ], open);
  assert.equal(facts.get('d1').length, 3);
  assert.equal(facts.get('d2'), undefined, 'two open deals at the account: not guessed');
  assert.equal(roles.get('p9'), 'economic_buyer');
});

test('lastPush: the latest move to a later day, none when the latest move pulled it in', () => {
  assert.deepEqual(lastPush([
    { close_date: '2026-11-30', changed_at: '2026-10-01T00:00:00Z' },
    { close_date: '2026-12-20', changed_at: '2026-11-15T00:00:00Z' },
    { close_date: '2026-12-20', changed_at: '2026-11-20T00:00:00Z' },
  ]), { from: '2026-11-30', to: '2026-12-20', at: '2026-11-15T00:00:00Z' });
  assert.equal(lastPush([
    { close_date: '2026-12-30', changed_at: '2026-10-01T00:00:00Z' },
    { close_date: '2026-12-10', changed_at: '2026-11-15T00:00:00Z' },
  ]), null);
  assert.equal(lastPush([]), null);
});

test('judgeOpenDeals: the close date is an input, not a filter; stalled and slipping deals are out', () => {
  const snap = {
    deals: [
      // Waiting only on the CEO's countersignature, CRM close date next month, rep says commit.
      deal('renewal', { name: 'Fernpoint - Renewal 2027', close_date: '2027-01-09T00:00:00Z', forecast_category: 'COMMIT' }),
      // Legal redlines then the CFO signs, due this month.
      deal('expansion', { name: 'Harborline - Expansion' }),
      // Waiting on procurement paperwork, mid stage, due this month.
      deal('platform', { name: 'Lumen Platform', stage: 'demo', stage_label: 'Proposal', close_date: '2026-12-22T00:00:00Z' }),
      // Due this month in the CRM, but the buyer paused it.
      deal('paused', { name: 'Harborline - Pilot' }),
      // Close date moved three times with no stage change.
      deal('slipping', { name: 'Fernpoint - Analytics' }),
      // Already won: never judged.
      deal('won', { stage: 'closed_won' }),
    ],
    close_date_history: [
      { deal_id: 'slipping', close_date: '2026-10-31', changed_at: '2026-09-01T00:00:00Z' },
      { deal_id: 'slipping', close_date: '2026-11-30', changed_at: '2026-10-25T00:00:00Z' },
      { deal_id: 'slipping', close_date: '2026-12-18', changed_at: '2026-11-25T00:00:00Z' },
    ],
    stage_history: [{ deal_id: 'slipping', stage: 'negotiation', changed_at: '2026-08-01T00:00:00Z' }],
    buyer_timing: [],
  };
  const facts = [
    row('renewal', "Only the CEO's countersignature is left on the renewal.", { quote: 'It is sitting with our CEO for countersignature.' }),
    row('expansion', 'Legal redlines are with their counsel, then the CFO signs.', { category: 'buying_signal' }),
    row('platform', 'Waiting on procurement paperwork before the vendor number is issued.', { category: 'blocker' }),
    row('paused', 'Sent the contract for signature.', { said_at: daysAgo(12) }),
    row('paused', 'They put the rollout on hold until the new budget owner starts.', { category: 'risk_signal', said_at: daysAgo(5) }),
    row('slipping', 'Signature expected next week.'),
  ];
  const lastActivity = new Map(snap.deals.map((d) => [d.id, daysAgo(2)]));
  const out = judgeOpenDeals(snap, facts, { now: NOW, lastActivity });
  const by = Object.fromEntries(out.map((d) => [d.deal_id, d]));

  assert.equal(by.won, undefined);
  assert.equal(by.renewal.likely_this_month, 'likely');
  assert.equal(by.renewal.waiting_on.text, 'CEO countersignature');
  assert.equal(by.renewal.waiting_on.source_ref, 'source://fireflies/renewal');
  assert.equal(by.renewal.crm_disagrees, true, 'the CRM says January; the evidence says this month');
  assert.equal(by.expansion.likely_this_month, 'likely');
  assert.equal(by.expansion.waiting_on.text, 'legal redlines, then CFO signature');
  assert.equal(by.platform.likely_this_month, 'likely');
  assert.equal(by.platform.waiting_on.text, 'procurement paperwork');
  assert.equal(by.paused.likely_this_month, 'not_this_month');
  assert.equal(by.paused.crm_disagrees, true);
  assert.equal(by.slipping.likely_this_month, 'not_this_month');
  assert.match(by.slipping.against[0].reason, /moved 2 times while the stage did not/);
  // Likely first, then by close date.
  assert.deepEqual(out.map((d) => d.likely_this_month), ['likely', 'likely', 'likely', 'not_this_month', 'not_this_month']);
  assert.equal(out[0].deal_id, 'expansion');
  // Every open deal carries what it is waiting on.
  for (const d of out) assert.ok(d.waiting_on && typeof d.waiting_on.text === 'string');
});

test('judgeOpenDeals narrows to one account', () => {
  const snap = { deals: [deal('a'), deal('b')], close_date_history: [], stage_history: [], buyer_timing: [] };
  assert.deepEqual(judgeOpenDeals(snap, [], { now: NOW, accountId: 'acc-b' }).map((d) => d.deal_id), ['b']);
});

test('the facts query reads the facts view since a day, open deals or none', () => {
  const q = factsSql(daysAgo(120));
  assert.match(q, /from facts where said_at >= '2026-08-06'/);
  assert.match(q, /deal_outcome = 'open' or deal_id is null/);
});

test('loadThisMonth with no CRM deals says so rather than failing', async () => {
  const supabase = { rpc: async () => ({ data: null, error: { message: 'sql_unavailable' } }), from: () => { throw new Error('no table'); } };
  const r = await loadThisMonth(supabase, 'ws-1', { now: NOW });
  assert.equal(r.month, '2026-12');
  assert.deepEqual(r.deals, []);
  assert.ok(r.note);
  assert.ok(r.definition.likely_this_month.includes('never filtered on the CRM close date'));
});
