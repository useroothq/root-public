// A founder on a personal login who connects their work inbox and work Slack (GET-1087): two tools
// on one domain are two witnesses that it is ours. One tool, or one vendor twice, is not.
//
// Run: node --test apps/worker/tests/ownDomainTools.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { qualifyingDomains, toolFamily } from '@useroothq/core';

const c = (sources, tools = []) => ({ domain: 'fernpoint.example', sources, evidence: [], tools });

test('two different tools on one work domain make it ours', () => {
  assert.equal(qualifyingDomains([c(['source_account'], ['google', 'slack'])]).length, 1);
});

test('one tool, or two sign-ins from one vendor, does not', () => {
  assert.equal(qualifyingDomains([c(['source_account'], ['google'])]).length, 0);
  assert.equal(toolFamily('gmail_oauth'), toolFamily('google_calendar'));
  assert.equal(toolFamily('slack_personal'), 'slack');
});

test('the old rules still stand: a seat and a source, or a person saying so', () => {
  assert.equal(qualifyingDomains([c(['seat', 'source_account'])]).length, 1);
  assert.equal(qualifyingDomains([c(['manual'])]).length, 1);
  assert.equal(qualifyingDomains([c(['seat'])]).length, 0);
});

test('a website names our domain, and free mail or nonsense does not', async () => {
  const { websiteDomain } = await import('@useroothq/core');
  assert.equal(websiteDomain('https://www.fernpoint.example/about'), 'fernpoint.example');
  assert.equal(websiteDomain('fernpoint.example'), 'fernpoint.example');
  assert.equal(websiteDomain('gmail.com'), null);
  assert.equal(websiteDomain(''), null);
  assert.equal(websiteDomain('not a site'), null);
});
