// GET-1716, GET-1722: every build serves the same tools, so a self-hosted whoami lists the metrics and
// audit tools and its onboarding sends the agent to the first audit like Cloud's does. Connect links
// point at the operator's own domain.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setupSteps } from '../src/lib/setupSteps.mjs';
import { appUrl } from '../src/lib/oauth.mjs';
import { toolsFor } from '@useroothq/core';

const OWNER = { kind: 'user', role: 'owner', capability: 'read_write' };

test('whoami lists the metrics and audit tools on every build', () => {
  const all = toolsFor(OWNER);
  for (const t of ['metrics', 'audit_answers', 'brain', 'whoami']) assert.ok(all.includes(t), t);
});

test('a self-host onboarding runs like Cloud: the GTM Brain, then the first audit (GET-1865)', () => {
  const tools = toolsFor(OWNER);
  const fresh = setupSteps({ brain: { setup: 'none' }, website: null, audit_readings: 0 }, { tools, appUrl: 'https://root.acme.example' });
  assert.deepEqual(fresh.map((s) => s.id), ['gtm_brain', 'first_audit']);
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
