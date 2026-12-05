// What the CRM did not know, over a window (GET-416). The reads are indexed and the findings
// are named; this pins the shape and the rules a fake database can pin.
// Run: node --test apps/api/tests/crmCoverage.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildCrmCoverage, GOING_DARK_DAYS } from '../src/lib/crmCoverage.mjs';

const DAY = 86_400_000;
const now = Date.parse('2026-09-22T12:00:00Z');
const ago = (d) => new Date(now - d * DAY).toISOString();

/** A PostgREST-shaped fake: every filter is ignored except the table; rows come back whole. */
function fakeDb(tables) {
  const q = (table) => {
    const chain = {};
    for (const m of ['select', 'eq', 'in', 'is', 'gte', 'lt', 'like', 'order', 'range', 'limit', 'not']) chain[m] = () => chain;
    chain.maybeSingle = () => Promise.resolve({ data: (tables[table] ?? [])[0] ?? null, error: null });
    chain.then = (res) => res({ data: tables[table] ?? [], error: null });
    return chain;
  };
  return { from: q };
}

const base = {
  crm_sync_configs: [{ provider: 'hubspot' }],
  entity_list_rows: [
    { entity_id: 'acc1', name: 'Kestrelmoor Auto', open_deals: 1, won_deals: 0, last_inbound_at: ago(45), last_activity_at: ago(2), owner_name: 'Tobiah', cs: null },
    { entity_id: 'acc2', name: 'Wexcombe', open_deals: 0, won_deals: 3, last_inbound_at: ago(3), last_activity_at: ago(3), owner_name: null, cs: { status: 'client' } },
  ],
  relationships: [{ from_entity_id: 'p1', to_entity_id: 'acc1' }, { from_entity_id: 'p2', to_entity_id: 'acc2' }],
  observations: [
    { id: 'o1', entity_id: 'p1', property: 'interaction.email_received', source: 'gmail', observed_at: ago(2) },
    { id: 'o2', entity_id: 'p1', property: 'interaction.call_made', source: 'hubspot', observed_at: ago(5) },
    { id: 'o3', entity_id: 'p2', property: 'interaction.meeting_held', source: 'fellow', observed_at: ago(3) },
    { id: 'o4', entity_id: 'p2', property: 'interaction.email_opened', source: 'instantly', observed_at: ago(1) },
    { id: 'q1', entity_id: 'p1', property: 'question.asked', source: 'hubspot', observed_at: ago(10), value: { text: 'Can we add the Eastgate store?' } },
  ],
  claims: [
    { id: 'a1', entity_id: 'p1', property: 'action_item.x', computed_at: ago(4), value: { title: 'Send the ID Check quote', status: 'open', owner_kind: 'user', occurred_at: ago(4), source_kind: 'fellow' } },
    { id: 'a2', entity_id: 'p2', property: 'action_item.y', computed_at: ago(4), value: { title: 'Send us the W-9', status: 'open', owner_kind: 'contact', occurred_at: ago(4) } },
    { id: 'n1', entity_id: 'p2', property: 'note.1', valid_from: ago(3), value: { category: 'risk_signal', content: 'Moving to another vendor at renewal', metadata: { quote: "we're moving to another vendor at renewal", severity: 'stated_churn', occurred_at: ago(3) } } },
    { id: 'n2', entity_id: 'p1', property: 'note.2', valid_from: ago(3), value: { category: 'objection', content: 'Security review', metadata: { status: 'resolved' } } },
    { id: 'n3', entity_id: 'p2', property: 'note.3', valid_from: ago(2), value: { category: 'expansion_signal', content: 'Asked about Pathline Assist', metadata: { stance: 'asked', product: 'Pathline Assist Pro', quote: 'is there a cost for Pathline Assist?' } } },
  ],
};

test('the CRM is named, so the report never writes "the CRM" beside "HubSpot"', async () => {
  const c = await buildCrmCoverage(fakeDb(base), 'ws', { sinceDays: 30, now });
  assert.equal(c.crm, 'HubSpot');
  assert.equal(c.crm_connected, true);
  const none = await buildCrmCoverage(fakeDb({ ...base, crm_sync_configs: [] }), 'ws', { sinceDays: 30, now });
  assert.equal(none.crm, 'the CRM');
  assert.equal(none.crm_connected, false);
});

test('a breakdown carries its own account count, so no table needs a column it cannot fill', async () => {
  const c = await buildCrmCoverage(fakeDb(base), 'ws', { sinceDays: 30, now });
  const row = c.risks_in_conversation.by_category[0];
  assert.ok(row.count >= 1);
  assert.equal(typeof row.accounts, 'number');
  assert.ok(row.accounts >= 1);
});

test('activity by source: what the CRM holds against what came from the inbox and the notetaker', async () => {
  const c = await buildCrmCoverage(fakeDb(base), 'ws', { sinceDays: 30, now });
  // o4 is an open, not a touch. o2 is the CRM's; o1 and o3 are not.
  assert.equal(c.activity_by_source.total, 3);
  assert.equal(c.activity_by_source.in_crm, 1);
  assert.equal(c.activity_by_source.not_in_crm_pct, 66.7);
  assert.equal(c.supports.activity_by_source, true);
});

test('commitments: ours, open, in the window — theirs counted apart', async () => {
  const c = await buildCrmCoverage(fakeDb(base), 'ws', { sinceDays: 30, now });
  assert.equal(c.commitments_unfiled.n, 1);
  assert.equal(c.commitments_unfiled.theirs_n, 1);
  assert.equal(c.commitments_unfiled.rows[0].account, 'Kestrelmoor Auto');
  assert.match(c.commitments_unfiled.note, /not checked/);
});

test('a question with no touch after it is unanswered; one with a later touch is not', async () => {
  const c = await buildCrmCoverage(fakeDb(base), 'ws', { sinceDays: 30, now });
  // p1 asked 10 days ago and was emailed 2 days ago → answered.
  assert.equal(c.questions_unanswered.n, 0);
  const quiet = { ...base, observations: base.observations.filter(o => o.id !== 'o1' && o.id !== 'o2') };
  const c2 = await buildCrmCoverage(fakeDb(quiet), 'ws', { sinceDays: 30, now });
  assert.equal(c2.questions_unanswered.n, 1);
  assert.equal(c2.questions_unanswered.rows[0].days_open, 10);
});

test('risks in conversation: a stated cancellation counts; a resolved objection does not', async () => {
  const c = await buildCrmCoverage(fakeDb(base), 'ws', { sinceDays: 30, now });
  assert.equal(c.risks_in_conversation.n, 1);
  assert.equal(c.risks_in_conversation.rows[0].account, 'Wexcombe');
  assert.equal(c.risks_in_conversation.rows[0].severity, 'stated_churn');
  assert.match(c.risks_in_conversation.rows[0].quote, /another vendor/);
});

test('going dark needs an open deal and a month of silence', async () => {
  const c = await buildCrmCoverage(fakeDb(base), 'ws', { sinceDays: 30, now });
  assert.deepEqual(c.going_dark.rows.map(r => r.account), ['Kestrelmoor Auto']);
  assert.ok(c.going_dark.rows[0].days_quiet >= GOING_DARK_DAYS);
});

test('an expansion ask with no open deal is unpitched; the account\'s open deal makes it pitched', async () => {
  const c = await buildCrmCoverage(fakeDb(base), 'ws', { sinceDays: 30, now });
  assert.equal(c.expansion_unpitched.n, 1);
  assert.equal(c.expansion_unpitched.rows[0].product, 'Pathline Assist Pro');
});

test('nothing recorded says so, and supports turn false', async () => {
  const c = await buildCrmCoverage(fakeDb({ entity_list_rows: base.entity_list_rows }), 'ws', { sinceDays: 30, now });
  assert.equal(c.supports.activity_by_source, false);
  assert.equal(c.supports.commitments_unfiled, false);
  assert.ok(c.provenance.caveats.some(x => /No conversations recorded/.test(x)));
});

test('slipped close dates count real moves only, the same count as the audit (GET-1782)', async () => {
  const cd = (id, entity_id, date, d) => ({ id, entity_id, property: 'close_date', source: 'hubspot', observed_at: ago(d), value: date });
  const db = fakeDb({
    ...base,
    observations: [
      // deal1: set before the window, then moved twice inside it: slipped.
      cd('c1', 'deal1', '2026-10-01', 60), cd('c2', 'deal1', '2026-10-15', 20), cd('c3', 'deal1', '2026-11-01', 5),
      // deal2: the sync wrote the same date three times: no move at all.
      cd('c4', 'deal2', '2026-10-01', 25), cd('c5', 'deal2', '2026-10-01T00:00:00Z', 15), cd('c6', 'deal2', '2026-10-01', 2),
    ],
  });
  const c = await buildCrmCoverage(db, 'ws', { sinceDays: 30, now });
  assert.deepEqual(c.close_dates_slipped.rows.map(r => [r.deal_id, r.moves]), [['deal1', 2]]);
  assert.equal(c.close_dates_slipped.rows[0].first, '2026-10-01');
  assert.equal(c.close_dates_slipped.rows[0].last, '2026-11-01');
  assert.match(c.close_dates_slipped.definition, /same date again is not one/);
});
