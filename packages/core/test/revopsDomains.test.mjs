// The RevOps domains (GET-1921): one fixed list every skill, audit area and claim category maps onto.
//
// Run: (cd packages/core && npx tsc) && node --test packages/core/test/revopsDomains.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { REVOPS_DOMAINS, REVOPS_DOMAIN_IDS, revopsDomain, isRevopsDomain, domainForAuditArea, domainsForClaimCategory, AUDIT_AREA_DOMAINS, CLAIM_CATEGORY_DOMAINS } from '../dist/revopsDomains.mjs';
import * as core from '../dist/index.js';
import { CLAIM_CATEGORIES, OUR_SIDE_CATEGORIES } from '../dist/db/claimCategories.js';

test('the ten domains, in order, each with a name, a description and who feeds it', () => {
  assert.deepEqual(REVOPS_DOMAIN_IDS, ['crm-data', 'icp', 'pipeline', 'forecasting', 'win-loss', 'lifecycle', 'operating-model', 'metrics', 'capacity', 'ownership']);
  for (const d of REVOPS_DOMAINS) {
    assert.ok(d.name && d.description, d.id);
    assert.ok(['own_company', 'buyers', 'both'].includes(d.fed_by), d.id);
    assert.ok(Object.isFrozen(d), `${d.id} is frozen`);
  }
  assert.ok(Object.isFrozen(REVOPS_DOMAINS));
});

test('own-company domains only take evidence about the user\'s own company; icp and win-loss hear buyers', () => {
  const fed = Object.fromEntries(REVOPS_DOMAINS.map(d => [d.id, d.fed_by]));
  for (const id of ['crm-data', 'forecasting', 'operating-model', 'metrics', 'capacity', 'ownership']) assert.equal(fed[id], 'own_company', id);
  assert.equal(fed.icp, 'buyers');
  assert.equal(fed['win-loss'], 'buyers');
});

test('lookup by id, and nothing for an unknown id', () => {
  assert.equal(revopsDomain('pipeline').name, 'Pipeline and deals');
  assert.equal(revopsDomain('nope'), null);
  assert.equal(isRevopsDomain('capacity'), true);
  assert.equal(isRevopsDomain('org-design'), false);
});

test('every audit area lands in one domain', () => {
  assert.equal(domainForAuditArea('pipeline'), 'pipeline');
  assert.equal(domainForAuditArea('data_hygiene'), 'crm-data');
  assert.equal(domainForAuditArea('lead_flow'), 'ownership');
  assert.equal(domainForAuditArea('renewals'), 'lifecycle');
  assert.equal(domainForAuditArea('unknown_area'), null);
  for (const [area, id] of Object.entries(AUDIT_AREA_DOMAINS)) assert.ok(isRevopsDomain(id), `${area} -> ${id}`);
});

test('every claim category, the buyer\'s and our side\'s, feeds one or two domains, never more', () => {
  const ALL = [...CLAIM_CATEGORIES, ...OUR_SIDE_CATEGORIES];
  for (const c of ALL) {
    const ds = domainsForClaimCategory(c.key);
    assert.ok(ds.length >= 1 && ds.length <= 2, `${c.key} feeds ${ds.length} domains`);
    for (const id of ds) assert.ok(isRevopsDomain(id), `${c.key} -> ${id}`);
  }
  // no stale keys: every mapped category still exists
  const keys = new Set(ALL.map(c => c.key));
  for (const k of Object.keys(CLAIM_CATEGORY_DOMAINS)) assert.ok(keys.has(k), `${k} is not a claim category`);
  assert.deepEqual(domainsForClaimCategory('not_a_category'), []);
});

test('exported from the package root', () => {
  assert.equal(core.REVOPS_DOMAINS, REVOPS_DOMAINS);
  assert.equal(typeof core.domainForAuditArea, 'function');
});
