// A HubSpot company's logo becomes the company's `logo_url` fact (GET-1814).
//
// Run: pnpm --filter @useroothq/core build && node --test packages/core/test/hubspotCompanyLogo.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { hubspot, companyFacts } from '../dist/integrations/crm/index.js';

test('the company read asks HubSpot for hs_logo_url and carries it as logo_url', async () => {
  const realFetch = globalThis.fetch;
  let asked = null;
  globalThis.fetch = async (_url, init) => {
    asked = JSON.parse(init?.body ?? '{}');
    return new Response(JSON.stringify({
      results: [{ id: '101', properties: { name: 'Harborline', domain: 'harborline.example', hs_logo_url: 'https://cdn.harborline.example/logo.png' } }],
    }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };
  try {
    const { records } = await hubspot.fetchCompanies('pat-test');
    assert.ok(asked?.properties?.includes('hs_logo_url'), 'hs_logo_url is requested');
    assert.equal(records[0].logo_url, 'https://cdn.harborline.example/logo.png');
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('an https logo is filed as a logo_url fact; anything else is not', () => {
  const fact = (logo) => companyFacts({ id: '1', name: 'Fernpoint', domain: 'fernpoint.example', logo_url: logo })
    .find(([p]) => p === 'logo_url')?.[1] ?? null;
  assert.equal(fact('https://cdn.fernpoint.example/mark.svg'), 'https://cdn.fernpoint.example/mark.svg');
  assert.equal(fact('http://cdn.fernpoint.example/mark.svg'), null);
  assert.equal(fact('javascript:alert(1)'), null);
  assert.equal(fact(''), null);
  assert.equal(fact(null), null);
});

// GET-1838: the CRM's employee count is filed on the same `headcount` property calls and emails fill.
test('the company read asks HubSpot for numberofemployees and files it as headcount', async () => {
  const realFetch = globalThis.fetch;
  let asked = null;
  globalThis.fetch = async (_url, init) => {
    asked = JSON.parse(init?.body ?? '{}');
    return new Response(JSON.stringify({
      results: [{ id: '102', properties: { name: 'Fernpoint', domain: 'fernpoint.example', numberofemployees: '140' } }],
    }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };
  try {
    const { records } = await hubspot.fetchCompanies('pat-test');
    assert.ok(asked?.properties?.includes('numberofemployees'), 'numberofemployees is requested');
    assert.equal(companyFacts(records[0]).find(([p]) => p === 'headcount')?.[1], 140);
  } finally {
    globalThis.fetch = realFetch;
  }
  const hc = (v) => companyFacts({ id: '1', name: 'Fernpoint', domain: 'fernpoint.example', employee_count: v }).find(([p]) => p === 'headcount')?.[1] ?? null;
  assert.equal(hc(85), 85);
  assert.equal(hc('1,200'), 1200);
  assert.equal(hc(''), null);
  assert.equal(hc(null), null);
  assert.equal(hc('0'), null);
});
