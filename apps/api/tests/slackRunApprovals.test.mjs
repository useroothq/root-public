// Approve / Deny on a job's approval layout in Slack (GET-858): a click by a Slack user who is a
// Root member who may write continues the run's approval (core
// decideAutomationRun), the message is replaced with who decided and no buttons; anyone else gets an
// ephemeral "You can't approve this here"; a second click decides nothing. No Slack, no database.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { handleRunApprovalClick, decidedBlocks, CANNOT_APPROVE, STALE_CARD } from '../src/lib/slackRunApprovals.mjs';
import { approval, approvalActionId } from '../src/lib/slackBlocks.mjs';
// Core's own rule for "is this the run's current pause" (the dist @useroothq/core resolves to).
import { pauseMatches } from '../../../packages/core/dist/services/automationRun.mjs';
import { boxJobRefusal } from '../src/lib/retiredBoxJobs.mjs';

const RUN = '33333333-3333-4333-8333-333333333333';
const NONCE = 'abcdef012345';

/** A tiny in-memory Supabase: eq / in / not filters, maybeSingle and then. */
function database(seed) {
  const tables = structuredClone(seed);
  class Query {
    constructor(t) { this.t = t; this.f = []; }
    select() { return this; }
    eq(k, v) { this.f.push(r => r[k] === v); return this; }
    in(k, vs) { this.f.push(r => vs.includes(r[k])); return this; }
    not(k, op, v) { this.f.push(r => (op === 'is' && v === null ? r[k] != null : true)); return this; }
    rows() { return (tables[this.t] ?? []).filter(r => this.f.every(f => f(r))); }
    maybeSingle() { return Promise.resolve({ data: structuredClone(this.rows()[0] ?? null), error: null }); }
    then(ok, bad) { return Promise.resolve({ data: structuredClone(this.rows()), error: null }).then(ok, bad); }
  }
  return { tables, from: t => new Query(t) };
}

function world() {
  return database({
    agent_routine_runs: [{ id: RUN, workspace_id: 'ws', routine_id: 'job-1', status: 'awaiting_approval', step_index: 1,
      state: { slack_card: { channel: 'C1', ts: '1.2', step_id: 'ask', index: 1, nonce: NONCE } } }],
    agent_routines: [{ id: 'job-1', workspace_id: 'ws', revbox_id: null, steps: [{ id: 'ask', type: 'slack' }, { id: 'mail', type: 'gmail' }] }],
  });
}

/** The real access rule (boxJobRefusal), fake Slack and a fake decide that claims like core's. */
function deps(sb, { slackToUser = { U_OWNER: 'owner', U_EDITOR: 'editor', U_OUTSIDER: 'outsider' }, members = ['owner', 'editor'] } = {}) {
  const replies = [];
  const decided = [];
  return {
    replies, decided,
    supabase: sb,
    findWorkspaceByTeam: async (_sb, team) => (team === 'T1' ? { workspaceId: 'ws', botToken: 'xoxb' } : null),
    resolveAsker: async (_sb, _t, slackId) => ({ internalUserId: slackToUser[slackId] ?? null }),
    isWorkspaceMember: async (_sb, _ws, userId) => members.includes(userId),
    boxJobRefusal: (s, ws, userId, routineId) => boxJobRefusal(s, ws, userId, routineId),
    decideAutomationRun: async (s, ws, runId, { approve, userId, via, pause }) => {
      const run = s.tables.agent_routine_runs.find(r => r.id === runId);
      if (run.status !== 'awaiting_approval') return { ok: false, error: 'already_decided' };
      if (via !== 'slack' || !pauseMatches(run, pause)) return { ok: false, error: 'stale_card' };
      run.status = approve ? 'done' : 'rejected';
      decided.push({ runId, approve, userId });
      return { ok: true, status: run.status };
    },
    respond: async (url, body) => { replies.push({ url, body }); },
  };
}

const card = approval({ job: 'Renewal', token: { index: 1, nonce: NONCE }, actions: [{ kind: 'Gmail', fields: [{ label: 'To', value: 'cfo@northwind.example' }] }] }, { runId: RUN, stepId: 'ask' });
const click = (user, decision = 'approve', extra = {}, token = { index: 1, nonce: NONCE }) => {
  const id = approvalActionId(decision, RUN, 'ask', token);
  return { type: 'block_actions', team: { id: 'T1' }, user: { id: user }, response_url: 'https://hooks.slack.example/r/1',
    actions: [{ action_id: id, value: id }], message: { blocks: card.blocks }, ...extra };
};

test('a member approves: the run continues, the message says who and loses its buttons', async () => {
  const sb = world();
  const d = deps(sb);
  const out = await handleRunApprovalClick(click('U_EDITOR'), d);
  assert.deepEqual(out, { handled: true, outcome: 'approved' });
  assert.deepEqual(d.decided, [{ runId: RUN, approve: true, userId: 'editor' }]);
  const [reply] = d.replies;
  assert.equal(reply.url, 'https://hooks.slack.example/r/1');
  assert.equal(reply.body.replace_original, true);
  assert.equal(reply.body.text, '✅ Approved by <@U_EDITOR>');
  assert.ok(!reply.body.blocks.some(b => b.type === 'actions'), 'buttons removed');
  assert.equal(reply.body.blocks[0].type, 'header', 'the rest of the message stays');
  assert.equal(reply.body.blocks.at(-1).elements[0].text, '✅ Approved by <@U_EDITOR>');
});

test('a member denies: the run ends rejected, "Denied by"', async () => {
  const sb = world();
  const d = deps(sb);
  assert.equal((await handleRunApprovalClick(click('U_OWNER', 'deny'), d)).outcome, 'denied');
  assert.deepEqual(d.decided, [{ runId: RUN, approve: false, userId: 'owner' }]);
  assert.match(d.replies[0].body.text, /^🚫 Denied by <@U_OWNER>/);
  assert.equal(sb.tables.agent_routine_runs[0].status, 'rejected');
});

test('unauthorized: a non-member, an unknown Slack user and another team get an ephemeral refusal; nothing is decided', async () => {
  for (const [user, team] of [['U_OUTSIDER', 'T1'], ['U_NOBODY', 'T1'], ['U_EDITOR', 'T_OTHER']]) {
    const sb = world();
    const d = deps(sb);
    const out = await handleRunApprovalClick(click(user, 'approve', { team: { id: team } }), d);
    assert.deepEqual(out, { handled: true, outcome: 'refused' }, user);
    assert.equal(d.decided.length, 0);
    assert.deepEqual(d.replies[0].body, { response_type: 'ephemeral', replace_original: false, text: CANNOT_APPROVE });
    assert.equal(CANNOT_APPROVE, "You can't approve this here.");
    assert.equal(sb.tables.agent_routine_runs[0].status, 'awaiting_approval');
  }
});

test('a retired RevBox job\'s run is nobody\'s to approve (GET-1763)', async () => {
  const sb = world();
  sb.tables.agent_routines[0].revbox_id = 'box';
  const d = deps(sb);
  for (const user of ['U_OWNER', 'U_EDITOR']) assert.equal((await handleRunApprovalClick(click(user), d)).outcome, 'refused');
  assert.equal(d.decided.length, 0);
});

test('a button whose step is not one of the run\'s job steps is refused', async () => {
  const sb = world();
  const d = deps(sb);
  const p = click('U_EDITOR');
  p.actions[0].action_id = p.actions[0].value = approvalActionId('approve', RUN, 'forged', { index: 1, nonce: NONCE });
  assert.equal((await handleRunApprovalClick(p, d)).outcome, 'refused');
  assert.equal(d.decided.length, 0);
});

test('double click: the second click decides nothing and says it is already done', async () => {
  const sb = world();
  const d = deps(sb);
  await handleRunApprovalClick(click('U_EDITOR'), d);
  const again = await handleRunApprovalClick(click('U_OWNER'), d);
  assert.deepEqual(again, { handled: true, outcome: 'already' });
  assert.equal(d.decided.length, 1);
  assert.equal(d.replies[1].body.response_type, 'ephemeral');
  assert.match(d.replies[1].body.text, /^Already approved/);
  // Two clicks racing past the status check: core's atomic claim refuses the second.
  const sb2 = world();
  const d2 = deps(sb2);
  const realDecide = d2.decideAutomationRun;
  let first = true;
  d2.decideAutomationRun = async (...a) => { if (first) { first = false; return realDecide(...a); } return { ok: false, error: 'already_decided' }; };
  const [x, y] = await Promise.all([handleRunApprovalClick(click('U_EDITOR'), d2), handleRunApprovalClick(click('U_OWNER'), d2)]);
  assert.deepEqual([x.outcome, y.outcome].sort(), ['already', 'approved']);
  assert.equal(d2.decided.length, 1);
});

test('a missing run says so; other buttons are not ours', async () => {
  const sb = world();
  sb.tables.agent_routine_runs = [];
  const d = deps(sb);
  assert.equal((await handleRunApprovalClick(click('U_EDITOR'), d)).outcome, 'missing');
  assert.equal(d.replies[0].body.response_type, 'ephemeral');
  assert.deepEqual(await handleRunApprovalClick({ actions: [{ action_id: 'root_approve', value: 'x' }] }, d), { handled: false });
});

test('decidedBlocks: no blocks to keep becomes one section', () => {
  assert.deepEqual(decidedBlocks(null, 'done'), [{ type: 'section', text: { type: 'mrkdwn', text: 'done' } }]);
});

// ── Pre-ship finding 3 (GET-858): the pause token ───────────────────────────────

test('a stale card is refused: another nonce, an earlier pause, or a card with no token decides nothing', async () => {
  for (const token of [{ index: 1, nonce: 'ffffffffffff' }, { index: 0, nonce: NONCE }, null]) {
    const sb = world();
    const d = deps(sb);
    const out = await handleRunApprovalClick(click('U_EDITOR', 'approve', {}, token), d);
    assert.deepEqual(out, { handled: true, outcome: 'stale' }, JSON.stringify(token));
    assert.equal(d.decided.length, 0);
    assert.deepEqual(d.replies[0].body, { response_type: 'ephemeral', replace_original: false, text: STALE_CARD });
    assert.equal(sb.tables.agent_routine_runs[0].status, 'awaiting_approval');
  }
});

test('the current card works, and hands core its pause token', async () => {
  const sb = world();
  const d = deps(sb);
  let seen = null;
  const real = d.decideAutomationRun;
  d.decideAutomationRun = async (...a) => { seen = a[3]; return real(...a); };
  assert.equal((await handleRunApprovalClick(click('U_EDITOR'), d)).outcome, 'approved');
  assert.deepEqual(seen, { approve: true, userId: 'editor', via: 'slack', pause: { index: 1, nonce: NONCE } });
});

test('a decision in Root invalidates the card: decided there, or approved there and paused again', async () => {
  // Denied in the app: the card's click changes nothing.
  const sb = world();
  sb.tables.agent_routine_runs[0].status = 'rejected';
  const d = deps(sb);
  assert.equal((await handleRunApprovalClick(click('U_EDITOR'), d)).outcome, 'already');
  assert.equal(d.decided.length, 0);
  // Approved in the app and waiting again on a later step, with a new card: the old one is stale.
  const sb2 = world();
  Object.assign(sb2.tables.agent_routine_runs[0], { step_index: 3, state: { slack_card: { channel: 'C1', ts: '9.9', step_id: 'ask', index: 3, nonce: '0123456789ab' } } });
  const d2 = deps(sb2);
  assert.equal((await handleRunApprovalClick(click('U_EDITOR'), d2)).outcome, 'stale');
  assert.equal(d2.decided.length, 0);
  // ...and the new card decides it.
  assert.equal((await handleRunApprovalClick(click('U_EDITOR', 'approve', {}, { index: 3, nonce: '0123456789ab' }), d2)).outcome, 'approved');
});

test('core refusing a stale token (a race past the check) is reported as stale, not a failure', async () => {
  const sb = world();
  const d = deps(sb);
  d.decideAutomationRun = async () => ({ ok: false, error: 'stale_card' });
  assert.equal((await handleRunApprovalClick(click('U_EDITOR'), d)).outcome, 'stale');
  assert.equal(d.replies[0].body.text, STALE_CARD);
});
