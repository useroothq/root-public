// GET-901: a workspace's Slack connection disappearing or breaking is told to its owners and admins
// and to ops once per incident, however many runs, processes or events see it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeSlackTrouble, slackAlertRecipients, slackTroubleEmail, slackLifecycleEvent, slackConnectionRemoved } from '../src/lib/slackHealth.mjs';

/** A fake of slackHealthDb: the reservation is a shared Set, like the team_ops_email_log primary key. */
function fakeDb({ reserved = new Set(), removal = 'conn-old', current = { id: 'conn-1', last_test_at: '2026-10-14T23:30:00Z' } } = {}) {
  const calls = { reserve: 0, markBroken: [] };
  return {
    calls, reserved,
    workspace: async (id) => ({ id, team_id: 'team-1', name: 'Harborline' }),
    lastRemoval: async () => removal,
    current: async () => current,
    members: async () => [
      { role: 'owner', email: 'owner@harborline.example', notification_prefs: null },
      { role: 'admin', email: 'admin@harborline.example', notification_prefs: { sync_failures: { email: true, app: true } } },
      { role: 'admin', email: 'quiet@harborline.example', notification_prefs: { sync_failures: { email: false, app: true } } },
      { role: 'member', email: 'rep@harborline.example', notification_prefs: null },
    ],
    slackJobs: async () => 2,
    userName: async (id) => (id ? 'Dana Reyes' : null),
    reserve: async (_team, kind) => { calls.reserve++; if (reserved.has(kind)) return false; reserved.add(kind); return true; },
    markBroken: async (id) => { calls.markBroken.push(id); },
  };
}
const harness = (db, t = { now: 0 }) => {
  const alerts = [], mails = [], logs = [];
  const report = makeSlackTrouble({ db, now: () => t.now, send: (title, detail, opts) => alerts.push({ title, detail, opts }), mail: (m) => mails.push(m), log: (l) => logs.push(l), appUrl: () => 'https://app.example' });
  return { report, alerts, mails, logs, t };
};

test('recipients: owners and admins, minus one who switched the Sync failures email off', () => {
  assert.deepEqual(slackAlertRecipients([
    { role: 'owner', email: 'o@x.example' }, { role: 'Admin', email: 'a@x.example', notification_prefs: { sync_failures: false } },
    { role: 'admin', email: 'b@x.example', notification_prefs: { sync_failures: { email: false } } }, { role: 'member', email: 'm@x.example' }, { role: 'owner' },
  ]), ['o@x.example']);
});

test('a removal: one email to owners/admins and one ops alert, naming who removed it', async () => {
  const db = fakeDb();
  const h = harness(db);
  const r = await h.report({ workspaceId: 'ws1', problem: 'disconnected', source: 'disconnect_route', connectionId: 'conn-9', actor: { user_id: 'u-7' } });
  assert.deepEqual(r, { reported: true, recipients: 2 });
  assert.equal(h.alerts.length, 1);
  assert.match(h.alerts[0].title, /Slack disconnected/);
  assert.match(h.alerts[0].detail, /ws=ws1 source=disconnect_route .*connection=conn-9 by=user=u-7 slack_jobs=2/);
  assert.equal(h.alerts[0].opts.level, 'warn');
  assert.deepEqual(h.mails[0].to, ['owner@harborline.example', 'admin@harborline.example']);
  assert.equal(h.mails[0].subject, 'Slack was disconnected in Harborline');
  assert.match(h.mails[0].text, /removed by Dana Reyes\. 2 jobs post to Slack/);
  assert.match(h.mails[0].text, /https:\/\/app\.example\/company-sources\?connect=slack/);
  assert.match(h.logs[0], /^\[slack-health\] ws=ws1 disconnected source=disconnect_route/);
});

test('dedupe: the run that fails next morning on the same removal is the same incident', async () => {
  const reserved = new Set();
  // The disconnect route's process.
  const a = harness(fakeDb({ reserved, removal: 'conn-9' }));
  await a.report({ workspaceId: 'ws1', problem: 'disconnected', source: 'disconnect_route', connectionId: 'conn-9' });
  // Another process: the run finds no connection; the audit trail names the removed one.
  const b = harness(fakeDb({ reserved, removal: 'conn-9' }));
  const r = await b.report({ workspaceId: 'ws1', problem: 'disconnected', source: 'run', error: 'not_connected' });
  assert.deepEqual(r, { reported: false, deduped: true });
  assert.equal(b.alerts.length + b.mails.length, 0);
  // A later removal of a new connection is a new incident.
  const c = await b.report({ workspaceId: 'ws1', problem: 'disconnected', source: 'disconnect_route', connectionId: 'conn-10' });
  assert.equal(c.reported, true);
});

test('throttle: a burst of failing runs in one process is one lookup, then quiet for 15 minutes', async () => {
  const db = fakeDb();
  const h = harness(db);
  for (let i = 0; i < 5; i++) await h.report({ workspaceId: 'ws1', problem: 'broken', source: 'run', error: 'invalid_auth', connectionId: 'conn-1' });
  assert.equal(db.calls.reserve, 1);
  assert.equal(h.alerts.length, 1);
  assert.equal(h.alerts[0].opts.level, 'error');
  assert.equal(h.mails.length, 1);
  assert.equal(h.mails[0].subject, 'Slack stopped working in Harborline');
  assert.deepEqual(db.calls.markBroken, ['conn-1'], 'marked not working once');
  // After the window the reservation still holds: the same incident is not told again.
  h.t.now = 16 * 60 * 1000;
  const again = await h.report({ workspaceId: 'ws1', problem: 'broken', source: 'run', error: 'invalid_auth', connectionId: 'conn-1' });
  assert.deepEqual(again, { reported: false, deduped: true });
  assert.equal(h.alerts.length, 1);
});

test('a reconnect that breaks again is a new incident (the connection keeps its id, not its connect time)', async () => {
  const reserved = new Set();
  const first = harness(fakeDb({ reserved, current: { id: 'conn-1', last_test_at: '2026-10-14T23:30:00Z' } }));
  assert.equal((await first.report({ workspaceId: 'ws1', problem: 'broken', error: 'token_revoked', connectionId: 'conn-1' })).reported, true);
  const later = harness(fakeDb({ reserved, current: { id: 'conn-1', last_test_at: '2026-10-20T09:00:00Z' } }));
  assert.equal((await later.report({ workspaceId: 'ws1', problem: 'broken', error: 'token_revoked', connectionId: 'conn-1' })).reported, true);
});

test('nothing to say: unknown problems, no workspace, and a failing store never throw', async () => {
  const h = harness(fakeDb());
  assert.deepEqual(await h.report({ workspaceId: 'ws1', problem: 'channel_not_found' }), { reported: false });
  assert.deepEqual(await h.report({ problem: 'broken' }), { reported: false });
  assert.deepEqual(await makeSlackTrouble({ log: () => {} })({ workspaceId: 'ws1', problem: 'broken' }), { reported: false }, 'no database handed over');
  const boom = harness({ ...fakeDb(), workspace: async () => { throw new Error('db down'); } });
  assert.deepEqual(await boom.report({ workspaceId: 'ws1', problem: 'disconnected', connectionId: 'c' }), { reported: false });
  assert.equal(boom.alerts.length, 0);
});

test('the email copy', () => {
  const m = slackTroubleEmail({ problem: 'broken', workspaceName: null, jobs: 0 });
  assert.equal(m.subject, 'Slack stopped working');
  assert.match(m.text, /@Root in your channels, stop until it is reconnected/);
  assert.match(m.html, /Reconnect Slack/);
  assert.match(slackTroubleEmail({ problem: 'disconnected', jobs: 1 }).text, /1 job posts to Slack/);
});

test('Slack events: app_uninstalled and a bot tokens_revoked report every workspace on that team', async () => {
  const seen = [];
  const supabase = { from: () => { const q = { select: () => q, eq: () => q, then: (ok) => Promise.resolve({ data: [{ id: 'c1', workspace_id: 'ws1' }, { id: 'c2', workspace_id: 'ws2' }], error: null }).then(ok) }; return q; } };
  const report = async (a) => { seen.push(a); return { reported: true }; };
  assert.equal(await slackLifecycleEvent(supabase, { team_id: 'T1', event: { type: 'app_uninstalled' } }, { report }), 2);
  assert.deepEqual(seen.map(s => [s.workspaceId, s.problem, s.source, s.error, s.connectionId]), [['ws1', 'broken', 'slack_event', 'app_uninstalled', 'c1'], ['ws2', 'broken', 'slack_event', 'app_uninstalled', 'c2']]);
  assert.equal(await slackLifecycleEvent(supabase, { team_id: 'T1', event: { type: 'tokens_revoked', tokens: { oauth: ['U1'] } } }, { report }), 0, 'a user token only');
  assert.equal(await slackLifecycleEvent(supabase, { team_id: 'T1', event: { type: 'tokens_revoked', tokens: { bot: ['B1'] } } }, { report }), 2);
  assert.equal(await slackLifecycleEvent(supabase, { team_id: 'T1', event: { type: 'app_mention' } }, { report }), 0);
});

test('a removed connection reports only for Slack', async () => {
  const seen = [];
  const report = async (a) => { seen.push(a); return { reported: true }; };
  await slackConnectionRemoved({ workspaceId: 'ws1', connectionId: 'c1', provider: 'hubspot', via: 'disconnect_route' }, { report });
  await slackConnectionRemoved({ workspaceId: 'ws1', connectionId: 'c2', provider: 'slack', via: 'account_erasure', actor: { user_id: 'u1' } }, { report });
  assert.deepEqual(seen.map(s => [s.connectionId, s.problem, s.source, s.actor]), [['c2', 'disconnected', 'account_erasure', { user_id: 'u1', via: 'account_erasure' }]]);
});
