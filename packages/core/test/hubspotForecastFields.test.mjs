// GET-1749: the rep's forecast category and next step ride along with the HubSpot deal read and
// land on the deal as state facts. Records only: never written back.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { hubspot, dealStateFacts } from '../dist/integrations/crm/index.js';

test('the deal read names the forecast category and next step, and maps them', async () => {
  const realFetch = globalThis.fetch;
  let body = null;
  globalThis.fetch = async (_url, init) => {
    body = JSON.parse(init.body);
    return new Response(JSON.stringify({
      results: [{ id: '301', properties: {
        dealname: 'Harborline renewal', amount: '12000', dealstage: 'contractsent',
        hs_manual_forecast_category: 'COMMIT', hs_next_step: 'Security review with Fernpoint legal',
        hs_next_step_updated_at: '2026-11-28T09:00:00Z', hs_lastmodifieddate: '2026-11-28T09:00:00Z',
      } }],
    }), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  try {
    const { records } = await hubspot.fetchDeals('tok', {});
    for (const p of ['hs_manual_forecast_category', 'hs_next_step', 'hs_next_step_updated_at']) {
      assert.ok(body.properties.includes(p), `asks for ${p}`);
    }
    const d = records[0];
    assert.equal(d.forecast_category, 'COMMIT');
    assert.equal(d.next_step, 'Security review with Fernpoint legal');
    assert.equal(d.next_step_at, '2026-11-28T09:00:00Z');
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('a portal without the fields maps them to null', async () => {
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({ results: [{ id: '302', properties: { dealname: 'Lumen pilot' } }] }), { status: 200 });
  try {
    const { records } = await hubspot.fetchDeals('tok', {});
    assert.equal(records[0].forecast_category, null);
    assert.equal(records[0].next_step, null);
    assert.equal(records[0].next_step_at, null);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('the deal state facts carry them; the category and next step are the rep\'s word', () => {
  const facts = dealStateFacts({ id: '301', name: 'Harborline renewal', value: 12000, currency: 'USD', stage: 'Contract Sent',
    forecast_category: 'COMMIT', next_step: 'Security review', next_step_at: '2026-11-28T09:00:00Z' });
  const by = Object.fromEntries(facts.map(f => [f.property, f]));
  assert.equal(by.forecast_category.value, 'COMMIT');
  assert.equal(by.next_step.value, 'Security review');
  assert.equal(by.next_step_at.value, '2026-11-28T09:00:00Z');
  assert.equal(by.forecast_category.method, 'rep_stated');
  assert.equal(by.next_step.method, 'rep_stated');
  assert.equal(by.next_step_at.method, 'crm_sync');
  assert.equal(by.name.method, 'crm_sync');
  assert.ok(!facts.some(f => f.value == null || f.value === ''), 'empty values are left out');
});

test('a next step cleared in the CRM clears it in Root, and a typed one keeps to one line', async () => {
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({ results: [
    { id: '303', properties: { dealname: 'Fernpoint expansion', hs_next_step: '', hs_next_step_updated_at: '2026-12-01T10:00:00Z' } },
    { id: '304', properties: { dealname: 'Lumen renewal', hs_next_step: 'Call the CFO\n  on Friday ' } },
  ] }), { status: 200 });
  try {
    const { records } = await hubspot.fetchDeals('tok', {});
    assert.equal(records[0].next_step, '', 'cleared: an empty step, so the old one is replaced');
    assert.equal(records[1].next_step, 'Call the CFO on Friday');
    const facts = dealStateFacts(records[0]);
    assert.equal(facts.find(f => f.property === 'next_step')?.value, '', 'the clearing is written');
    assert.ok(!facts.some(f => f.property !== 'next_step' && f.value === ''), 'nothing else empty is written');
  } finally {
    globalThis.fetch = realFetch;
  }
});

// GET-1829: new business or renewal, so an agent need not guess renewals from deal names.
test('the deal read names the deal type, maps it, and files it as a fact', async () => {
  const realFetch = globalThis.fetch;
  let body = null;
  globalThis.fetch = async (_url, init) => {
    body = JSON.parse(init.body);
    return new Response(JSON.stringify({ results: [
      { id: '303', properties: { dealname: 'Harborline 2027', dealtype: 'existingbusiness' } },
      { id: '304', properties: { dealname: 'Lumen pilot' } },
    ] }), { status: 200 });
  };
  try {
    const { records } = await hubspot.fetchDeals('tok', {});
    assert.ok(body.properties.includes('dealtype'), 'asks for dealtype');
    assert.equal(records[0].deal_type, 'existingbusiness');
    assert.equal(records[1].deal_type, null);
    const by = Object.fromEntries(dealStateFacts(records[0]).map(f => [f.property, f]));
    assert.equal(by.deal_type.value, 'existingbusiness');
    assert.equal(by.deal_type.method, 'crm_sync');
    assert.ok(!dealStateFacts(records[1]).some(f => f.property === 'deal_type'), 'no type, no fact');
  } finally {
    globalThis.fetch = realFetch;
  }
});
