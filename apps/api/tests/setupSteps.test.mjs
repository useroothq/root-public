// GET-1666: where setup stands and the one thing to do next, for whoami. Pure.
// GET-1865: the onboarding order: the Brain, the audit, the roadmap. The optional Context Graph only once onboarding is done.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setupSteps, stepLine, CONNECT_CHOICES } from '../src/lib/setupSteps.mjs';
import { setupBlock } from '../src/lib/whoamiSetup.mjs';

const APP = { appUrl: 'https://app.example' };
const ids = (s) => s.map((x) => x.id);
// A workspace whose onboarding is done (GET-1865).
const DONE = { onboarding_progress: { done_at: '2026-12-01T00:00:00.000Z' } };

test('a fresh workspace: the Brain, then the audit; no CRM sync, email or note-taker during onboarding', () => {
  const steps = setupSteps({ onboarded: false, has_icp: false, brain: { setup: 'none' }, audit_readings: 0, audit_roadmaps: 0 }, APP);
  assert.deepEqual(ids(steps), ['gtm_brain', 'first_audit']);
  assert.deepEqual(steps[0].do, { tool: 'brain', args: { action: 'setup' } });
  for (const s of steps) assert.ok(!s.optional && s.what && s.why, `${s.id} says what and why`);
  // Once onboarding is done, the Context Graph is offered, optional.
  const after = setupSteps({ has_icp: true, brain: { setup: 'done' }, audit_readings: 1, audit_roadmaps: 1, ...DONE }, APP);
  assert.deepEqual(ids(after), ['connect_email', 'connect_notetaker']);
  for (const s of after) assert.deepEqual([s.group, s.optional], ['context_graph', true]);
  assert.equal(after[0].do.open, 'https://app.example/connect/gmail');
});

test('no website yet: the Brain step asks the user for it first', () => {
  const steps = setupSteps({ brain: { setup: 'none' }, website: null }, APP);
  assert.equal(steps[0].id, 'gtm_brain');
  assert.match(steps[0].what, /website/);
  assert.deepEqual(steps[0].do, { tool: 'brain', args: { action: 'setup', website: '<ask the user>', name: '<ask the user>' } });
  assert.deepEqual(setupSteps({ brain: { setup: 'none' }, website: 'https://harborline.example' }, APP)[0].do.args, { action: 'setup' });
});

test('CRM data in Root and no audit yet: the Brain still comes first, then the audit (GET-1865)', () => {
  const steps = setupSteps({ brain: { setup: 'none' }, crm_connected: true, sync: { state: 'done' }, audit_readings: 0 }, APP);
  assert.deepEqual(ids(steps).slice(0, 2), ['gtm_brain', 'first_audit']);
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
  // GET-1675: a connector in the chat, else ask where their relationships live (CRM or spreadsheet), nothing synced to Root.
  assert.match(audit.why, /Look for a CRM connector you have here/);
  assert.match(audit.why, /ask the user where their relationships live \(a CRM, a spreadsheet\)/);
  assert.match(audit.why, /share a CSV export/);
  assert.match(audit.defer.when, /^Only after you asked where their relationships live/);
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
  assert.deepEqual([steps[0].do.tool, steps[0].do.args.skill], ['skills', 'system:build-icp']);
});

test('a setup still running says finish, not start', () => {
  assert.equal(setupSteps({ brain: { setup: 'waiting' } }, APP)[0].what, 'Finish setting up the GTM Brain');
});

test('a member gets only their own steps: no Brain setup; their own sources once the workspace is onboarded', () => {
  assert.deepEqual(ids(setupSteps({ brain: { setup: 'none' } }, { ...APP, admin: false })), []);
  assert.deepEqual(ids(setupSteps({ brain: { setup: 'none' }, ...DONE }, { ...APP, admin: false })), ['connect_email', 'connect_notetaker']);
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
  const steps = setupSteps({ brain: { setup: 'none' }, ...DONE }, { appUrl: 'https://app.example/' });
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
  assert.deepEqual(ids(setupSteps({ brain: { setup: 'none' }, ...DONE }, APP)), ['gtm_brain', 'connect_email', 'connect_notetaker']);
  assert.deepEqual(Object.keys(CONNECT_CHOICES).sort(), ['crm', 'email', 'notetaker']);
});

test('stepLine names each provider link', () => {
  const email = setupSteps({ has_icp: true, crm_connected: true, notetaker_connected: true, ...DONE }, APP)[0];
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

// One onboarding path: from the app or from a chat, after the Brain the audit is next and names its skill.
test('the first audit and the roadmap name the gtm-audit skill; a CRM still syncing goes through the connector', () => {
  const fromApp = setupSteps({ brain: { setup: 'done' }, has_icp: true, email_connected: true, audit_readings: 0, audit_roadmaps: 0 }, APP);
  assert.equal(fromApp[0].id, 'first_audit', 'the app hands over to the audit');
  assert.equal(fromApp[0].skill, 'system:gtm-audit');
  assert.ok(!ids(fromApp).includes('gtm_brain'), 'a step done in the app is not listed again');
  const syncing = setupSteps({ has_icp: true, crm_connected: true, sync: { state: 'running' }, audit_readings: 0 }, APP);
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

test('a skipped audit or roadmap is not listed; the audit and roadmap say how to skip them (GET-1865)', () => {
  const base = { has_icp: true, brain: { setup: 'done' }, audit_readings: 0, audit_roadmaps: 0 };
  const audit = setupSteps(base, APP)[0];
  assert.equal(audit.id, 'first_audit');
  assert.deepEqual(audit.defer.args, { defer: 'audit' });
  assert.match(stepLine(audit), /Run the GTM audit/);
  // Skipped: the audit is gone, and with no other data the roadmap waits with it; onboarding is done,
  // so the Context Graph is offered next.
  const skipped = setupSteps({ ...base, onboarding_progress: { deferred: { audit: { at: '2026-12-09T10:00:00.000Z' } } } }, APP);
  assert.deepEqual(ids(skipped), ['connect_email', 'connect_notetaker']);
  // The roadmap skipped on its own.
  const noRoadmap = setupSteps({ ...base, audit_readings: 1, onboarding_progress: { deferred: { roadmap: { at: '2026-12-09T10:00:00.000Z' } } } }, APP);
  assert.ok(!ids(noRoadmap).includes('roadmap'));
  // A member can't skip a workspace step: no defer offered.
  assert.equal(setupSteps(base, { ...APP, admin: false })[0].defer, undefined);
});
