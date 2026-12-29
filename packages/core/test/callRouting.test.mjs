// Call scope/topic classification and workflow connector routing (GET-1942).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  CALL_SCOPES,
  CALL_TOPICS,
  classifyCallScope,
  classifyCallTopic,
  matchesCallTrigger,
  shouldEnableLinear,
} from '../dist/services/callRouting.mjs';

test('classifyCallScope distinguishes internal vs external calls deterministically', () => {
  assert.deepEqual(CALL_SCOPES, ['all', 'internal', 'external']);
  assert.equal(classifyCallScope({ callType: 'internal' }), 'internal');
  assert.equal(classifyCallScope({ isInternal: true }), 'internal');
  assert.equal(classifyCallScope({ relationship: 'teammate' }), 'internal');
  assert.equal(classifyCallScope({ callType: 'discovery', relationship: 'prospect' }), 'external');
  assert.equal(classifyCallScope({}), 'external');
});

test('classifyCallTopic detects product_dev, gtm, customer, hiring, ops, and falls back to general', () => {
  assert.ok(CALL_TOPICS.includes('product_dev'));
  const prod = classifyCallTopic({
    title: 'Sprint architecture & Linear backlog review',
    summary: 'Prioritized the PR stack, API schema migration, and workflow bug fixes.',
  });
  assert.equal(prod.primary, 'product_dev');
  assert.ok(prod.topics.includes('product_dev'));

  const gtm = classifyCallTopic({
    title: 'Q4 pipeline & outbound positioning sync',
    summary: 'Reviewed ICP messaging, demo conversion, and pricing tiers.',
  });
  assert.equal(gtm.primary, 'gtm');

  const general = classifyCallTopic({ title: 'Catch up', summary: 'Quick hello.' });
  assert.equal(general.primary, 'general');
  assert.deepEqual(general.topics, ['general']);
});

test('matchesCallTrigger enforces call_scope, topics, and recorder filters', () => {
  const internalProd = { scope: 'internal', topics: ['product_dev', 'ops'], source: 'granola' };
  const externalSales = { scope: 'external', topics: ['gtm'], source: 'fathom' };

  assert.equal(matchesCallTrigger({ call_scope: 'internal', topics: ['product_dev'] }, internalProd).matched, true);
  assert.equal(matchesCallTrigger({ call_scope: 'internal', topics: ['product_dev'] }, externalSales).matched, false);
  assert.equal(matchesCallTrigger({ call_scope: 'external', topics: ['gtm'] }, externalSales).matched, true);
  assert.equal(matchesCallTrigger({ call_scope: 'internal', topics: ['hiring'] }, internalProd).matched, false);
  assert.equal(matchesCallTrigger({ call_scope: 'internal', tools: ['fathom'] }, internalProd).matched, false);
  assert.equal(matchesCallTrigger({ call_scope: 'internal', tools: ['granola'] }, internalProd).matched, true);
  assert.equal(matchesCallTrigger({ call_scope: 'all', topics: [] }, externalSales).matched, true);
});

test('shouldEnableLinear routes Linear connector by mode and call context', () => {
  assert.equal(shouldEnableLinear({ on: false, mode: 'always' }, null), false);
  assert.equal(shouldEnableLinear({ on: true, mode: 'always' }, { scope: 'external', topics: ['gtm'] }), true);
  assert.equal(shouldEnableLinear({ on: true, mode: 'product_dev' }, { scope: 'internal', topics: ['product_dev'] }), true);
  assert.equal(shouldEnableLinear({ on: true, mode: 'product_dev' }, { scope: 'external', topics: ['gtm'] }), false);
  assert.equal(shouldEnableLinear({ on: true, mode: 'product_dev' }, null), true, 'manual test without callContext allows Linear');
});
