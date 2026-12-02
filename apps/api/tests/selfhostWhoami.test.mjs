// GET-1716: a self-hosted (open-source) build serves no Cloud tools, so whoami lists none and its
// onboarding never sends the agent to the audit. Connect links point at the operator's own domain.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { toolsOnThisBuild, CLOUD_TOOLS } from '../src/lib/cloud.mjs';
import { setupSteps } from '../src/lib/setupSteps.mjs';
import { appUrl } from '../src/lib/oauth.mjs';
import { toolsFor } from '@useroothq/core';

const OWNER = { kind: 'user', role: 'owner', capability: 'read_write' };

test('without the Cloud module, the Cloud tools are not listed', () => {
  const all = toolsFor(OWNER);
  assert.ok(all.includes('metrics'), 'the shared policy table names them');
  const open = toolsOnThisBuild(all, { hasCloud: false });
  for (const t of CLOUD_TOOLS) assert.ok(!open.includes(t), t);
  assert.ok(open.includes('brain') && open.includes('whoami'));
  assert.deepEqual(toolsOnThisBuild(all, { hasCloud: true }), all);
});

test('a self-host onboarding has no audit or roadmap step', () => {
  const tools = toolsOnThisBuild(toolsFor(OWNER), { hasCloud: false });
  const fresh = setupSteps({ brain: { setup: 'none' }, website: null, audit_readings: 0 }, { tools, appUrl: 'https://root.acme.example' });
  assert.deepEqual(fresh.map(s => s.id), ['gtm_brain', 'connect_email', 'connect_notetaker']);
  const ready = setupSteps({ has_icp: true, email_connected: true, notetaker_connected: true, audit_readings: 1, audit_roadmaps: 0 }, { tools });
  assert.deepEqual(ready, []);
});

test('connect links use the operator\'s APP_DOMAIN, never Cloud\'s', () => {
  const before = { APP_URL: process.env.APP_URL, APP_DOMAIN: process.env.APP_DOMAIN };
  delete process.env.APP_URL;
  process.env.APP_DOMAIN = 'localhost';
  try {
    assert.equal(appUrl(), 'https://localhost');
    const [step] = setupSteps({ has_icp: true, notetaker_connected: true }, { appUrl: appUrl() });
    assert.equal(step.id, 'connect_email');
    assert.equal(step.do.open, 'https://localhost/connect/gmail');
    assert.ok(step.do.choices.every(c => c.open.startsWith('https://localhost/connect/')));
  } finally {
    for (const [k, v] of Object.entries(before)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  }
});
