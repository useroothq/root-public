// GET-1666: where setup stands and the one thing to do next, for whoami. Pure.
// GET-1675: the onboarding order: audit (when there is CRM data), Brain, then the optional Context Graph.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setupSteps, stepLine, CONNECT_CHOICES } from '../src/lib/setupSteps.mjs';
import { setupBlock } from '../src/lib/whoamiSetup.mjs';

const APP = { appUrl: 'https://app.example' };
const ids = (s) => s.map((x) => x.id);

test('a fresh workspace starts with the Brain, then the optional Context Graph; no CRM sync is asked for', () => {
  const steps = setupSteps({ onboarded: false, has_icp: false, brain: { setup: 'none' } }, APP);
  assert.deepEqual(ids(steps), ['gtm_brain', 'connect_email', 'connect_notetaker']);
  assert.deepEqual(steps[0].do, { tool: 'brain', args: { action: 'setup' } });
  assert.ok(!steps[0].optional);
  for (const s of steps.slice(1)) assert.deepEqual([s.group, s.optional], ['context_graph', true]);
  assert.equal(steps[1].do.open, 'https://app.example/connect/gmail');
  for (const s of steps) assert.ok(s.what && s.why, `${s.id} says what and why`);
});

test('no website yet: the Brain step asks the user for it first', () => {
  const steps = setupSteps({ brain: { setup: 'none' }, website: null }, APP);
  assert.equal(steps[0].id, 'gtm_brain');
  assert.match(steps[0].what, /website/);
  assert.deepEqual(steps[0].do, { tool: 'brain', args: { action: 'setup', website: '<ask the user>', name: '<ask the user>' } });
  assert.deepEqual(setupSteps({ brain: { setup: 'none' }, website: 'https://harborline.example' }, APP)[0].do.args, { action: 'setup' });
});

test('CRM data in Root and no audit yet: the audit comes before the Brain', () => {
  const steps = setupSteps({ brain: { setup: 'none' }, crm_connected: true, sync: { state: 'done' }, audit_readings: 0 }, APP);
  assert.deepEqual(ids(steps).slice(0, 2), ['first_audit', 'gtm_brain']);
});

test('a set-up workspace has no steps', () => {
  const steps = setupSteps({
    has_icp: true, brain: { setup: 'done' }, crm_connected: true, email_connected: true, notetaker_connected: true,
    sync: { state: 'done', counts: { accounts: 120 } }, audit_readings: 3,
  }, APP);
  assert.deepEqual(steps, []);
});

test('the CRM synced and no audit yet: the audit is next', () => {
  const steps = setupSteps({ has_icp: true, crm_connected: true, sync: { state: 'done' }, audit_readings: 0, email_connected: true, notetaker_connected: true }, APP);
  assert.deepEqual(ids(steps), ['first_audit']);
  assert.deepEqual(steps[0].do, { tool: 'metrics', args: { kind: 'audit' } });
});

test('no audit step when readings cannot be counted or the caller lacks metrics; a sync not done yet goes through the connector', () => {
  const base = { has_icp: true, crm_connected: true, email_connected: true, notetaker_connected: true };
  assert.deepEqual(ids(setupSteps({ ...base, sync: { state: 'done' }, audit_readings: null }, APP)), []);
  // The first sync can take hours on a big CRM: the audit doesn't wait for it, it reads the CRM through the agent.
  assert.deepEqual(ids(setupSteps({ ...base, sync: { state: 'running', counts: { accounts: 0 } }, audit_readings: 0 }, APP)), ['first_audit']);
  assert.deepEqual(ids(setupSteps({ ...base, sync: { state: 'done' }, audit_readings: 0 }, { ...APP, tools: ['whoami', 'brain'] })), []);
});

test('no CRM synced to Root and no audit yet: the audit runs through the agent\'s own connector (GET-1677)', () => {
  const steps = setupSteps({ has_icp: true, crm_connected: false, audit_readings: 0, email_connected: true, notetaker_connected: true }, APP);
  assert.deepEqual(ids(steps), ['first_audit'], 'no CRM sync step in onboarding (GET-1675)');
  const audit = steps.find(s => s.id === 'first_audit');
  assert.equal(audit.do.tool, 'metrics');
  assert.equal(audit.do.args.kind, 'audit');
  assert.ok(audit.do.args.snapshot.deals, 'it tells the agent to send the records');
  assert.match(audit.why, /own HubSpot connector/);
  assert.match(stepLine(audit), /"snapshot"/);
  // A member (no CRM to connect) still gets the audit.
  assert.deepEqual(ids(setupSteps({ has_icp: true, audit_readings: 0, email_connected: true, notetaker_connected: true }, { ...APP, admin: false })), ['first_audit']);
  // Already audited, readings unknown, or no reports tool: nothing.
  const base = { has_icp: true, email_connected: true, notetaker_connected: true };
  assert.deepEqual(ids(setupSteps({ ...base, audit_readings: 2 }, { ...APP, admin: false })), []);
  assert.deepEqual(ids(setupSteps({ ...base, audit_readings: null }, { ...APP, admin: false })), []);
  assert.deepEqual(ids(setupSteps({ ...base, audit_readings: 0 }, { ...APP, admin: false, tools: ['whoami'] })), []);
});

test('a Brain set up without an ICP asks for the ICP', () => {
  const steps = setupSteps({ has_icp: false, brain: { setup: 'done' }, crm_connected: true, email_connected: true, notetaker_connected: true }, APP);
  assert.deepEqual(ids(steps), ['icp']);
  assert.deepEqual([steps[0].do.tool, steps[0].do.args.skill], ['my_desk', 'system:build-icp']);
});

test('a setup still running says finish, not start', () => {
  assert.equal(setupSteps({ brain: { setup: 'waiting' } }, APP)[0].what, 'Finish setting up the GTM Brain');
});

test('a member gets only their own steps: no Brain setup', () => {
  const steps = setupSteps({ brain: { setup: 'none' } }, { ...APP, admin: false });
  assert.deepEqual(ids(steps), ['connect_email', 'connect_notetaker']);
});

test('a workspace older than setup runs, with an ICP, is not asked to set up the Brain', () => {
  assert.ok(!ids(setupSteps({ has_icp: true, brain: { setup: 'none' } }, APP)).includes('gtm_brain'));
});

test('stepLine says what, how and why', () => {
  assert.equal(stepLine(null), null);
  assert.match(stepLine(setupSteps({}, APP)[0]), /^Set up the GTM Brain: call `brain` \{"action":"setup"\}\. /);
  assert.match(stepLine({ what: 'Connect', why: 'Because.', do: { open: 'https://x' } }), /the user opens https:\/\/x/);
});

test('whoami setup carries the Brain state and the audit count', () => {
  const b = setupBlock({ conns: [], crmConfigs: [], foundationKinds: [], brainRun: null, auditReadings: 0 }, { scope: 'admin' });
  assert.deepEqual(b.brain, { setup: 'none' });
  assert.equal(b.audit_readings, 0);
  const done = setupBlock({ conns: [], brainRun: { steps: [] }, auditReadings: null }, { scope: 'admin' });
  assert.equal(done.brain.setup, 'queued');
  assert.equal(done.audit_readings, null);
  assert.equal(setupBlock({ conns: [] }, { scope: 'admin' }).brain, undefined, 'unread: left out');
});

test('each connect step links to its own /connect/<slug> page, one per provider (GET-1676)', () => {
  const steps = setupSteps({ brain: { setup: 'none' } }, { appUrl: 'https://app.example/' });
  const by = Object.fromEntries(steps.map((s) => [s.id, s.do]));
  assert.equal(by.connect_crm, undefined, 'no CRM sync in onboarding (GET-1675)');
  assert.equal(by.connect_email.open, 'https://app.example/connect/gmail');
  assert.equal(by.connect_notetaker.open, 'https://app.example/connect/notetaker', 'several note-takers: the page asks which');
  const links = (d) => d.choices.map((c) => c.open);
  assert.deepEqual(links(by.connect_email), ['https://app.example/connect/gmail', 'https://app.example/connect/calendar']);
  assert.deepEqual(links(by.connect_notetaker), ['granola', 'fireflies', 'fathom'].map((p) => `https://app.example/connect/${p}`));
  for (const d of Object.values(by).filter((d) => d.choices)) for (const c of d.choices) assert.ok(c.provider && c.label);
  // No connect step points at the old Integrations page any more.
  assert.ok(!JSON.stringify(steps).includes('/integrations'));
});

test('the connect links keep the steps and their order unchanged', () => {
  assert.deepEqual(ids(setupSteps({ brain: { setup: 'none' } }, APP)), ['gtm_brain', 'connect_email', 'connect_notetaker']);
  assert.deepEqual(Object.keys(CONNECT_CHOICES).sort(), ['crm', 'email', 'notetaker']);
});

test('stepLine names each provider link', () => {
  const email = setupSteps({ has_icp: true, crm_connected: true, notetaker_connected: true }, APP)[0];
  assert.equal(email.id, 'connect_email');
  assert.match(stepLine(email), /the user opens https:\/\/app\.example\/connect\/gmail \(you can't connect it for them\), or the one for their tool: Gmail https:\/\/app\.example\/connect\/gmail, Google Calendar https:\/\/app\.example\/connect\/calendar\./);
});

test('a newly connected source shows on the next whoami (read live, no cache)', () => {
  const before = setupBlock({ conns: [], crmConfigs: [] }, { scope: 'admin' });
  assert.equal(before.email_connected, false);
  const after = setupBlock({ conns: [{ provider: { name: 'gmail_oauth' } }, { provider: { name: 'granola' } }, { provider: { name: 'hubspot' } }], crmConfigs: [] }, { scope: 'admin' });
  assert.deepEqual([after.email_connected, after.notetaker_connected, after.crm_connected], [true, true, true]);
  assert.deepEqual(ids(setupSteps({ ...after, has_icp: true }, APP)), []);
});

// One onboarding path: from the app or from a chat, the audit comes first and names its skill.
test('the first audit and the roadmap name the gtm-audit skill; a CRM still syncing goes through the connector', () => {
  const fromApp = setupSteps({ brain: { setup: 'done' }, has_icp: true, email_connected: true, audit_readings: 0, audit_roadmaps: 0 }, APP);
  assert.equal(fromApp[0].id, 'first_audit', 'the app hands over to the audit');
  assert.equal(fromApp[0].skill, 'system:gtm-audit');
  assert.ok(!ids(fromApp).includes('gtm_brain'), 'a step done in the app is not listed again');
  const syncing = setupSteps({ crm_connected: true, sync: { state: 'running' }, audit_readings: 0 }, APP);
  assert.equal(syncing[0].id, 'first_audit');
  assert.match(syncing[0].why, /count mode/);
  const roadmap = setupSteps({ brain: { setup: 'done' }, has_icp: true, email_connected: true, notetaker_connected: true, audit_readings: 1, audit_roadmaps: 0 }, APP);
  assert.deepEqual(ids(roadmap), ['roadmap']);
  assert.equal(roadmap[0].skill, 'system:gtm-audit');
});

test('a name taken from the email: the first step confirms who they are, in the chat (GET-1739)', async () => {
  const { identityToConfirm } = await import('../src/lib/setupSteps.mjs');
  // The sign-up named the workspace and the person after the email address.
  assert.deepEqual(identityToConfirm({ workspaceName: 'ana.lopez', you: { name: 'ana.lopez', email: 'ana.lopez@harborline.example' } }), { your_name: true, workspace_name: true });
  assert.deepEqual(identityToConfirm({ workspaceName: 'My Workspace', you: { name: null, email: 'a@harborline.example' } }), { your_name: true, workspace_name: true });
  assert.deepEqual(identityToConfirm({ workspaceName: "Ana Lopez's Team", you: { name: 'Ana Lopez', email: 'a@harborline.example' } }), { your_name: false, workspace_name: true });
  assert.equal(identityToConfirm({ workspaceName: 'Harborline', you: { name: 'Ana Lopez', email: 'ana@harborline.example' } }), null);

  const steps = setupSteps({ brain: { setup: 'none' }, website: null, identity: { your_name: true, workspace_name: true } }, APP);
  assert.equal(steps[0].id, 'about_you');
  assert.deepEqual(steps[0].do, { tool: 'whoami', args: { your_name: '<ask the user>', workspace_name: '<ask the user: the company name>', website: '<ask the user>' } });
  assert.equal(steps[1].id, 'gtm_brain');
  // A member can only fix their own name; the workspace's is the admin's.
  const member = setupSteps({ identity: { your_name: true, workspace_name: true } }, { ...APP, admin: false });
  assert.deepEqual(member[0].do, { tool: 'whoami', args: { your_name: '<ask the user>' } });
  // Nothing to confirm: no step.
  assert.ok(!ids(setupSteps({ brain: { setup: 'none' }, identity: null }, APP)).includes('about_you'));
});
