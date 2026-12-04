// Follow-up write-back, the API side: what Sync does from each status, which tasks it sends (the
// ones the approval FILED, as filed), when a card counts as synced, the Gmail draft (a draft in
// the approver's own mailbox, never a send), and the Tasks tick hook. No DB, no network.
//
// Run: cd apps/api && node --test tests/crmWriteback.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import {
  syncDecision, syncLockHeld, SYNC_LOCK_MS, approvedTaskList, finishSync, draftView, shapeCard, toRecommendation,
} from '../src/routes/api/followUps.mjs';
import { draftArguments, readDraftResponse, draftUrl, createFollowUpDraft } from '../src/services/gmailDraft.mjs';
import { sendGmailEmail, deleteGmailDraft } from '../src/services/gmailSend.mjs';

const FU = '0b5f2a8e-3c1d-4e7f-9a2b-1c3d5e7f9a0b';
const ACCOUNT = '11111111-1111-4111-8111-111111111111';

const row = (over = {}) => ({
  id: FU, workspace_id: 'ws1', account_entity_id: ACCOUNT, deal_entity_id: null, status: 'approved',
  meetings: [{ key: 'fathom:1', kind: 'Call', title: 'Pricing call', at: '2026-10-01T15:00:00Z' }],
  content: {
    tasks: [
      { id: 't1', text: 'Send the pilot quote', due: '2026-10-09', quote: 'Quote by Friday?' },
      { id: 't2', text: 'Book the infosec review', due: null },
      { id: 't3', text: 'Not ticked', due: null },
    ],
    updates: [{ id: 'u1', label: 'Next step', value: 'Quote' }],
    email: { to: ['dana@acme.test'], subject: 'Pilot quote', body: 'Hi Dana' },
  },
  verdict: { tasks_ticked: 2, task_ids: ['t1', 't2'], update_ids: ['u1'], email: { subject: 'Pilot quote', body: 'Hi Dana' } },
  reviewer_name: 'Dana', reviewer_email: 'dana@us.test', created_at: 'x', updated_at: 'y',
  ...over,
});

test('sync from each status: a waiting card is approved first, an approved one syncs, a synced one is left alone', () => {
  assert.equal(syncDecision('ready'), 'approve_first');
  assert.equal(syncDecision('skipped'), 'approve_first');
  assert.equal(syncDecision('approved'), 'sync', 'also how a partial sync is retried');
  assert.equal(syncDecision('synced'), 'unchanged');
  assert.equal(syncDecision('merged'), 'gone');
});

test('the lock: held while fresh, a crashed run\'s lock expires', () => {
  const now = Date.parse('2026-10-02T16:00:00Z');
  assert.equal(syncLockHeld({ sync: { locked_at: '2026-10-02T15:59:30Z' } }, now), true);
  assert.equal(syncLockHeld({ sync: { locked_at: new Date(now - SYNC_LOCK_MS - 1).toISOString() } }, now), false);
  assert.equal(syncLockHeld({ sync: { locked_at: null } }, now), false);
  assert.equal(syncLockHeld(null, now), false);
});

test('the tasks Sync sends are the approval\'s, as FILED: an edited title and date win over the card\'s words', () => {
  const values = new Map([
    ['t1', { title: 'Send the pilot quote (2 sites)', due_at: '2026-10-12', quote: 'Quote by Friday?', status: 'open' }],
    ['t2', null],
  ]);
  const tasks = approvedTaskList(row(), values);
  assert.deepEqual(tasks.map((t) => t.id), ['t1', 't2'], 'never an unticked task');
  assert.equal(tasks[0].text, 'Send the pilot quote (2 sites)');
  assert.equal(tasks[0].due, '2026-10-12');
  assert.equal(tasks[0].done, false);
  assert.equal(tasks[0].property, `action_item.followup_${FU}_t1`);
  assert.equal(tasks[1].text, 'Book the infosec review', 'unreadable value: the card\'s words');
  assert.equal(tasks[1].due, null);
  const done = approvedTaskList(row(), new Map([['t1', { title: 'x', due_at: null, status: 'done' }]]));
  assert.equal(done[0].done, true, 'ticked done before it synced: lands completed');
  assert.equal(done[0].due, null, 'a filed task with no date has no date');
  assert.deepEqual(approvedTaskList(row({ verdict: null })), []);
});

test('synced only when everything made it; otherwise approved, with what landed kept and the lock released', () => {
  const sync = { tasks: { t1: '100' }, note: null, locked_at: '2026-10-02T16:00:00Z' };
  const partial = finishSync({ verdict: row().verdict, sync, complete: false, now: 'N' });
  assert.equal(partial.status, 'approved');
  assert.deepEqual(partial.verdict.sync.tasks, { t1: '100' });
  assert.equal(partial.verdict.sync.locked_at, null);
  assert.equal(partial.verdict.sync.synced_at, null);
  assert.equal(partial.verdict.tasks_ticked, 2, 'the approval\'s verdict is kept');
  const whole = finishSync({ verdict: row().verdict, sync: { ...sync, note: '7' }, complete: true, now: 'N' });
  assert.equal(whole.status, 'synced');
  assert.equal(whole.verdict.sync.synced_at, 'N');
});

test('the draft in a response: a link, "no Gmail", or why it failed; never the internals', () => {
  assert.deepEqual(draftView({ status: 'created', id: 'd1', message_id: 'm1', url: 'https://mail.google.com/x', mailbox: 'a@b' }), { status: 'created', url: 'https://mail.google.com/x', mailbox: 'a@b' });
  assert.deepEqual(draftView({ status: 'no_gmail' }), { status: 'no_gmail' });
  assert.deepEqual(draftView({ status: 'failed', error: 'gmail_rejected', message: 'nope' }), { status: 'failed', error: 'gmail_rejected', message: 'nope' });
  assert.equal(draftView(null), null);
});

test('every card says whether write-back is on, so its button knows what it does', () => {
  const card = shapeCard(row(), { writeback: true });
  assert.equal(card.writeback, true);
  assert.equal(toRecommendation(card).followup.writeback, true);
  assert.equal(shapeCard(row(), {}).writeback, false, 'absent reads as off');
});

// ── Gmail ────────────────────────────────────────────────────────────────────

const fakeSupabase = (conn) => {
  const q = {
    select: () => q, eq: () => q, not: () => q, order: () => q, limit: () => q,
    maybeSingle: async () => ({ data: conn, error: null }),
  };
  return { from: () => q };
};

test('draft arguments: the first recipient, the rest as extra, plain text', () => {
  assert.deepEqual(draftArguments({ to: ['a@x.test', 'b@x.test', 'a@x.test', 'nope'], subject: 'S', body: 'B' }),
    { recipient_email: 'a@x.test', extra_recipients: ['b@x.test'], subject: 'S', body: 'B', is_html: false });
  assert.deepEqual(draftArguments({ to: [], subject: null, body: undefined }), { subject: '', body: '', is_html: false });
});

test('the draft is read out of Composio\'s answer, and linked in the approver\'s mailbox', () => {
  assert.deepEqual(readDraftResponse({ successful: true, data: { response_data: { id: 'r-1', message: { id: '18f', threadId: '18f' } } } }), { id: 'r-1', message_id: '18f' });
  assert.deepEqual(readDraftResponse({ data: { id: 'r-2', message: { id: '19a' } } }), { id: 'r-2', message_id: '19a' });
  assert.deepEqual(readDraftResponse({}), { id: null, message_id: null });
  assert.equal(draftUrl('dana@us.test', '18f'), 'https://mail.google.com/mail/u/dana%40us.test/#drafts?compose=18f');
  assert.equal(draftUrl(null, null), 'https://mail.google.com/mail/u/0/#drafts');
});

test('no Gmail on the approver\'s seat: no draft, nothing called', async () => {
  let called = false;
  const r = await createFollowUpDraft(fakeSupabase(null), { workspaceId: 'ws1', userId: 'u1', to: ['a@x.test'], subject: 'S', body: 'B', execute: async () => { called = true; } });
  assert.deepEqual(r, { status: 'no_gmail' });
  assert.equal(called, false);
  const noUser = await createFollowUpDraft(fakeSupabase({ id: 'c' }), { workspaceId: 'ws1', userId: null, to: [], subject: '', body: '', execute: async () => ({}) });
  assert.equal(noUser.status, 'no_gmail', 'no approver, no mailbox: never someone else\'s');
});

test('a draft, never a send: GMAIL_CREATE_EMAIL_DRAFT as the approver\'s own connection', async () => {
  const seen = [];
  const conn = { id: 'c1', account_email: 'dana@us.test', owner_user_id: 'u1', composio_connection_id: 'ca_1' };
  const r = await createFollowUpDraft(fakeSupabase(conn), {
    workspaceId: 'ws1', userId: 'u1', to: ['dana@acme.test'], subject: 'Pilot quote', body: 'Hi Dana',
    execute: async (slug, args) => { seen.push({ slug, args }); return { successful: true, data: { id: 'r-1', message: { id: '18f' } } }; },
  });
  assert.deepEqual(seen.map((s) => s.slug), ['GMAIL_CREATE_EMAIL_DRAFT']);
  assert.equal(seen[0].args.userId, 'u1');
  assert.equal(seen[0].args.connectedAccountId, 'ca_1');
  assert.deepEqual(seen[0].args.arguments, { recipient_email: 'dana@acme.test', subject: 'Pilot quote', body: 'Hi Dana', is_html: false });
  assert.deepEqual(r, { status: 'created', id: 'r-1', message_id: '18f', url: 'https://mail.google.com/mail/u/dana%40us.test/#drafts?compose=18f', mailbox: 'dana@us.test' });
});

test('Gmail refusing the draft is a failure the button can retry, not a crash', async () => {
  const conn = { id: 'c1', account_email: 'a@b', owner_user_id: 'u1', composio_connection_id: 'ca_1' };
  const rejected = await createFollowUpDraft(fakeSupabase(conn), { workspaceId: 'ws1', userId: 'u1', to: [], subject: '', body: '', execute: async () => ({ successful: false, error: 'insufficient scope' }) });
  assert.equal(rejected.status, 'failed');
  assert.match(rejected.message, /insufficient scope/);
  const thrown = await createFollowUpDraft(fakeSupabase(conn), { workspaceId: 'ws1', userId: 'u1', to: [], subject: '', body: '', execute: async () => { throw new Error('boom'); } });
  assert.equal(thrown.status, 'failed');
});

test('the draft module has no send in it', async () => {
  const src = await readFile(new URL('../src/services/gmailDraft.mjs', import.meta.url), 'utf8');
  assert.doesNotMatch(src, /GMAIL_SEND_EMAIL|GMAIL_SEND_DRAFT/);
});

// ── The routes, by their source ─────────────────────────────────────────────

test('Sync is gated like Approve, refuses without write-back or HubSpot before filing anything, and approves through the same code', async () => {
  const src = await readFile(new URL('../src/routes/api/followUps.mjs', import.meta.url), 'utf8');
  assert.match(src, /post\('\/:id\/sync', verifySupabaseAuth, requireFeature\('tasks'\), requireFeature\('crmSync'\)/);
  const body = src.slice(src.indexOf("post('/:id/sync'"));
  assert.ok(body.indexOf("'writeback_off'") < body.indexOf('approveCard('), 'the switch is checked before anything is filed');
  assert.ok(body.indexOf("'hubspot_not_connected'") < body.indexOf('approveCard('));
  assert.match(src, /const \{ row: after, filed \} = await approveCard\(supabase, req, ws, row, req\.body\);/, 'Approve uses the same internals');
  assert.doesNotMatch(src, /objects\/deals/, 'no deal write anywhere in the route');
});

test('the Tasks tick: after the claim write, not awaited, never failing the PATCH', async () => {
  const src = await readFile(new URL('../src/routes/api/tasks.mjs', import.meta.url), 'utf8');
  const start = src.indexOf("tasksRouter.patch('/:entityId/:property'");
  const handler = src.slice(start, src.indexOf('\n});', start));
  const write = handler.indexOf("from('claims').update({ value: next })");
  const hook = handler.indexOf('syncTaskStatusToHubspot');
  assert.ok(write > 0 && hook > write, 'the hook runs after the write');
  assert.match(handler, /void \(async \(\) => \{[\s\S]*syncTaskStatusToHubspot[\s\S]*\}\)\(\)\.catch\(/, 'fire and forget, errors caught');
  assert.match(handler, /\(prev\.status \?\? 'open'\) !== \(ignored \? 'done' : status\)/, 'only when the status flips (ignored counts as done)');
});

test('an approved send (GET-731): GMAIL_SEND_EMAIL from the same connection, with Cc; the old draft removed', async () => {
  const seen = [];
  const conn = { id: 'c1', account_email: 'dana@us.test', owner_user_id: 'u1', composio_connection_id: 'ca_1' };
  const execute = async (slug, args) => { seen.push({ slug, args }); return { successful: true, data: { id: 'm-1' } }; };
  const r = await sendGmailEmail(fakeSupabase(conn), { workspaceId: 'ws1', userId: 'u1', to: 'dana@acme.test, lee@acme.test', cc: 'kim@us.test', subject: 'Pilot', body: 'Hi Dana', execute });
  assert.deepEqual(r, { status: 'sent', id: 'm-1', mailbox: 'dana@us.test' });
  assert.equal(seen[0].slug, 'GMAIL_SEND_EMAIL');
  assert.deepEqual(seen[0].args.arguments, { recipient_email: 'dana@acme.test', extra_recipients: ['lee@acme.test'], cc: ['kim@us.test'], subject: 'Pilot', body: 'Hi Dana', is_html: false });
  const d = await deleteGmailDraft(fakeSupabase(conn), { workspaceId: 'ws1', userId: 'u1', draftId: 'r-1', execute });
  assert.equal(d.status, 'deleted');
  assert.deepEqual(seen[1].args.arguments, { draft_id: 'r-1' });
  const none = await sendGmailEmail(fakeSupabase(conn), { workspaceId: 'ws1', userId: 'u1', to: '', subject: 'S', body: 'B', execute });
  assert.equal(none.error, 'no_recipient');
});

test('Approve & send on a card (GET-742): gated like Approve, sends once, and Sync then makes no draft', async () => {
  const src = await readFile(new URL('../src/routes/api/followUps.mjs', import.meta.url), 'utf8');
  assert.match(src, /post\('\/:id\/send-email', verifySupabaseAuth, requireFeature\('tasks'\)/);
  const route = src.slice(src.indexOf("post('/:id/send-email'"), src.indexOf('/** The person pressing the button'));
  assert.match(route, /email_sent\) return res\.status\(409\)/, 'a sent email is never sent twice');
  assert.match(route, /sendGmailEmail\(supabase, \{ workspaceId: ws, userId: req\.internalUserId/, 'from the reviewer\'s own Gmail');
  assert.match(src, /if \(!row\.verdict\?\.email_sent && email/, 'sync drafts nothing once the email went out');
});
