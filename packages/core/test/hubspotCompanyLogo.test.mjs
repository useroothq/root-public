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
