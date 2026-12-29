// Inbox Commitments & loop closure (GET-1943): Linear issue linking, progress notes,
// status updates, redaction of private completion reasons, optimistic concurrency,
// closed-book / internal-meeting authorization, and pagination across Express routes.
//
// Run: node --test apps/api/tests/taskCommitmentsLoop.test.mjs

import { test, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { SignJWT } from 'jose';

process.env.SUPABASE_URL = 'http://fake-supabase.test';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'service-role-test';
process.env.SELF_HOSTED = 'true';
process.env.ENCRYPTION_KEY = 'a'.repeat(64);
process.env.AUTH_PROVIDER = 'supabase';
process.env.SUPABASE_JWT_SECRET = 'commitments-loop-test-secret-commitments';
process.env.OPENAI_API_KEY = 'test';

const { db } = await import('./fakeRestTables.mjs');
const { default: express } = await import('express');
const { tasksRouter } = await import('../src/routes/api/tasks.mjs');
const { actionItemsV2Router } = await import('../src/routes/v2/actionItems.mjs');
const {
  parseTaskProgressPatch,
  isInternalTask,
  canAccessTaskRow,
} = await import('../src/lib/taskActions.mjs');
const { MAX_LINEAR_ISSUES } = await import('@useroothq/core');

const WS = '11111111-1111-4111-8111-111111111111';
const ENT_A = '22222222-2222-4222-8222-222222222222'; // Alice's account (in book)
const ENT_B = '33333333-3333-4333-8333-333333333333'; // Bob's account (out of Alice's book)
const DEAL_B = '44444444-4444-4444-8444-444444444444';
const USER_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'; // member Alice
const USER_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'; // admin Bob
const USER_V = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'; // viewer Vera

const inBookFn = (book, id) => !book || book.has(id);

async function makeJwt(userId, email) {
  return new SignJWT({ role: 'authenticated', email })
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject(userId)
    .setAudience('authenticated')
    .setExpirationTime('1h')
    .sign(new TextEncoder().encode(process.env.SUPABASE_JWT_SECRET));
}

const app = express();
app.use(express.json());
app.use('/api/tasks', tasksRouter);
// Mount v2 router with test auth context headers so we test real v2 route logic directly
app.use('/v2/action-items', (req, _res, next) => {
  req.workspaceId = WS;
  req.viewerScope = req.headers['x-test-scope'] || 'member';
  req.memberUserId = req.headers['x-test-user'] || USER_A;
  req.internalUserId = req.memberUserId;
  next();
}, actionItemsV2Router);

const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
server.keepAliveTimeout = 120_000;
const BASE = `http://127.0.0.1:${server.address().port}`;
after(() => { server.closeAllConnections?.(); server.close(); });

function seedBase() {
  db.tables = {
    workspaces: [{ id: WS, name: 'Root', open_account_visibility: false }],
    users: [
      { id: USER_A, supabase_user_id: USER_A, email: 'alice@example.com', name: 'Alice', profile_picture_url: null },
      { id: USER_B, supabase_user_id: USER_B, email: 'bob@example.com', name: 'Bob', profile_picture_url: null },
      { id: USER_V, supabase_user_id: USER_V, email: 'vera@example.com', name: 'Vera', profile_picture_url: null },
    ],
    workspace_members: [
      { workspace_id: WS, user_id: USER_A, role: 'member', users: { email: 'alice@example.com', name: 'Alice' } },
      { workspace_id: WS, user_id: USER_B, role: 'admin', users: { email: 'bob@example.com', name: 'Bob' } },
      { workspace_id: WS, user_id: USER_V, role: 'viewer', users: { email: 'vera@example.com', name: 'Vera' } },
    ],
    entities: [
      { id: ENT_A, workspace_id: WS, type: 'company', is_internal: false },
      { id: ENT_B, workspace_id: WS, type: 'company', is_internal: false },
      { id: DEAL_B, workspace_id: WS, type: 'deal', is_internal: false },
    ],
    companies: [
      { id: ENT_A, workspace_id: WS, name: 'Acme', domain: 'acme.example' },
      { id: ENT_B, workspace_id: WS, name: 'HiddenCo', domain: 'hidden.example' },
    ],
    contacts: [],
    relationships: [],
    observations: [],
    conversations: [],
    claims: [
      { id: 'owner-a', workspace_id: WS, entity_id: ENT_A, property: 'relationship_owner', value: { primary: USER_A }, invalid_at: null, computed_at: '2026-12-01T00:00:00Z' },
      { id: 'owner-b', workspace_id: WS, entity_id: ENT_B, property: 'relationship_owner', value: { primary: USER_B }, invalid_at: null, computed_at: '2026-12-01T00:00:00Z' },
      { id: 'name-a', workspace_id: WS, entity_id: ENT_A, property: 'name', value: 'Acme', invalid_at: null, computed_at: '2026-12-01T00:00:00Z' },
      { id: 'name-b', workspace_id: WS, entity_id: ENT_B, property: 'name', value: 'HiddenCo', invalid_at: null, computed_at: '2026-12-01T00:00:00Z' },
    ],
    entity_list_rows: [
      { workspace_id: WS, kind: 'account', entity_id: ENT_A, owner_user_id: USER_A, owner_name: 'Alice', owner_email: 'alice@example.com' },
      { workspace_id: WS, kind: 'account', entity_id: ENT_B, owner_user_id: USER_B, owner_name: 'Bob', owner_email: 'bob@example.com' },
    ],
  };
}

beforeEach(() => seedBase());

test('parseTaskProgressPatch validates Linear keys, notes, status, and rejects empty payloads (GET-1943)', () => {
  assert.equal(parseTaskProgressPatch({}).error, 'empty_update');
  assert.equal(parseTaskProgressPatch({ linear_issues: ['bad-key'] }).error, 'invalid_linear_issue');
  assert.equal(parseTaskProgressPatch({ progress_note: 42 }).error, 'invalid_progress_note');
  assert.equal(parseTaskProgressPatch({ status: 'archived' }).error, 'invalid_status');

  const ok = parseTaskProgressPatch({
    add_linear_issues: ['get-1941', 'https://linear.app/getassetly/issue/GET-1942/routing'],
    remove_linear_issues: ['GET-1000'],
    progress_note: '  Shipped PR 1 & 2  ',
    status: 'done',
    reason: 'Merged to main',
  });
  assert.equal(ok.error, undefined);
  assert.deepEqual(ok.patch.addLinearIssues, ['GET-1941', 'GET-1942']);
  assert.deepEqual(ok.patch.removeLinearIssues, ['GET-1000']);
  assert.equal(ok.patch.note, 'Shipped PR 1 & 2');
  assert.equal(ok.patch.status, 'done');
  assert.equal(ok.patch.reason, 'Merged to main');

  const clear = parseTaskProgressPatch({ note: '   ' });
  assert.equal(clear.error, undefined);
  assert.equal(clear.patch.note, null);
});

test('isInternalTask identifies internal meeting commitments by property or metadata (GET-1943)', () => {
  assert.equal(isInternalTask({ property: 'action_item.internal_granola_1_0_0', value: {} }), true);
  assert.equal(isInternalTask({ property: 'action_item.manual_1', value: { internal_meeting: true } }), true);
  assert.equal(isInternalTask({ property: 'action_item.manual_1', value: { source_type: 'internal_meeting' } }), true);
  assert.equal(isInternalTask({ property: 'action_item.meeting_9_0', value: { source_type: 'meeting' } }), false);
});

test('canAccessTaskRow enforces internal-meeting owner scoping, hidden records, and closed books (GET-1943)', () => {
  const seats = new Map([
    ['alice@example.com', { userId: USER_A, name: 'Alice' }],
    ['bob@example.com', { userId: USER_B, name: 'Bob' }],
  ]);
  const internalAlice = {
    entity_id: ENT_A,
    property: 'action_item.internal_granola_1_0_0',
    value: { title: 'Ship v2', owner_email: 'alice@example.com', internal_meeting: true },
  };
  const externalAcctB = {
    entity_id: ENT_B,
    property: 'action_item.meeting_9_0',
    value: { title: 'Send deck', owner_email: 'bob@example.com' },
  };

  assert.equal(canAccessTaskRow(internalAlice, {
    viewerUserId: USER_A, viewerScope: 'member', book: new Set([ENT_B]), hidden: new Set(), seats, inBookFn,
  }), true);
  assert.equal(canAccessTaskRow(internalAlice, {
    viewerUserId: USER_B, viewerScope: 'member', book: new Set([ENT_A, ENT_B]), hidden: new Set(), seats, inBookFn,
  }), false);
  assert.equal(canAccessTaskRow(internalAlice, {
    viewerUserId: USER_B, viewerScope: 'admin', book: null, hidden: new Set(), seats, inBookFn,
  }), true);
  assert.equal(canAccessTaskRow(internalAlice, {
    viewerUserId: USER_B, viewerScope: 'admin', book: null, hidden: new Set([ENT_A]), seats, inBookFn,
  }), false);
  assert.equal(canAccessTaskRow(externalAcctB, {
    viewerUserId: USER_A, viewerScope: 'member', book: new Set([ENT_A]), hidden: new Set(), seats, inBookFn,
  }), false);
});

test('GET /api/tasks/account/:companyId hides teammate internal commitments from members (GET-1943)', async () => {
  db.tables.claims.push(
    {
      id: 'claim-ext',
      workspace_id: WS,
      entity_id: ENT_A,
      property: 'action_item.meeting_1_0',
      value: { title: 'External task on Acme', owner_email: 'bob@example.com', status: 'open' },
      invalid_at: null,
      computed_at: '2026-12-16T10:00:00Z',
    },
    {
      id: 'claim-bob-internal',
      workspace_id: WS,
      entity_id: ENT_A,
      property: 'action_item.internal_granola_9_0_0',
      value: {
        title: 'Bob private internal note on Acme',
        owner_email: 'bob@example.com',
        internal_meeting: true,
        source_type: 'internal_meeting',
        linear_issues: ['GET-9999'],
        progress_note: 'Secret internal plan',
        status: 'open',
      },
      invalid_at: null,
      computed_at: '2026-12-16T11:00:00Z',
    },
    {
      id: 'claim-alice-internal',
      workspace_id: WS,
      entity_id: ENT_A,
      property: 'action_item.internal_granola_9_1_0',
      value: {
        title: 'Alice own internal task on Acme',
        owner_email: 'alice@example.com',
        internal_meeting: true,
        source_type: 'internal_meeting',
        linear_issues: ['GET-1943'],
        status: 'open',
      },
      invalid_at: null,
      computed_at: '2026-12-16T12:00:00Z',
    },
  );

  const token = await makeJwt(USER_A, 'alice@example.com');
  const res = await fetch(`${BASE}/api/tasks/account/${ENT_A}?workspaceId=${WS}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  assert.equal(res.status, 200);
  const body = await res.json();
  const titles = body.commitments.map((c) => c.title);
  assert.ok(titles.includes('External task on Acme'));
  assert.ok(titles.includes('Alice own internal task on Acme'));
  assert.ok(!titles.includes('Bob private internal note on Acme'), 'teammate internal commitment must not leak');
});

test('PATCH /api/tasks/:entityId/:property/progress redacts private email completion reasons and enforces capacity + viewer guard (GET-1943)', async () => {
  const prop = 'action_item.meeting_priv_0';
  db.tables.claims.push({
    id: 'claim-priv',
    workspace_id: WS,
    entity_id: ENT_A,
    property: prop,
    value: {
      title: 'Send contract',
      owner_email: 'alice@example.com',
      status: 'done',
      completed_at: '2026-12-15T10:00:00Z',
      completed_reason: 'Bob emailed secret pricing details',
      completed_evidence: {
        kind: 'email',
        owner_user_id: USER_B,
        quote: 'Here is the confidential pricing',
        mailbox_owner_ids: [USER_B],
        participants: { from: 'bob@example.com', to: ['client@acme.example'], cc: [] },
        reason_plain: 'emailed Client on 15 Dec',
        with_name: 'Client',
        at: '2026-12-15T10:00:00Z',
      },
      linear_issues: Array.from({ length: MAX_LINEAR_ISSUES }, (_, i) => `GET-${i + 1}`),
    },
    invalid_at: null,
    computed_at: '2026-12-15T10:00:00Z',
  });

  // Viewer cannot mutate progress
  const viewerJwt = await makeJwt(USER_V, 'vera@example.com');
  const vRes = await fetch(`${BASE}/api/tasks/${ENT_A}/${encodeURIComponent(prop)}/progress`, {
    method: 'PATCH',
    headers: { Authorization: `Bearer ${viewerJwt}`, 'content-type': 'application/json' },
    body: JSON.stringify({ workspaceId: WS, progress_note: 'Should fail' }),
  });
  assert.equal(vRes.status, 403);

  // Alice hitting capacity overflow gets 400 too_many_linear_issues
  const aliceJwt = await makeJwt(USER_A, 'alice@example.com');
  const overRes = await fetch(`${BASE}/api/tasks/${ENT_A}/${encodeURIComponent(prop)}/progress`, {
    method: 'PATCH',
    headers: { Authorization: `Bearer ${aliceJwt}`, 'content-type': 'application/json' },
    body: JSON.stringify({ workspaceId: WS, add_linear_issues: ['GET-999'] }),
  });
  assert.equal(overRes.status, 400);
  assert.equal((await overRes.json()).error, 'too_many_linear_issues');

  // Alice updating progress note + swapping a link at capacity succeeds and does NOT leak Bob's private email completed_reason
  const okRes = await fetch(`${BASE}/api/tasks/${ENT_A}/${encodeURIComponent(prop)}/progress`, {
    method: 'PATCH',
    headers: { Authorization: `Bearer ${aliceJwt}`, 'content-type': 'application/json' },
    body: JSON.stringify({
      workspaceId: WS,
      remove_linear_issues: ['GET-1'],
      add_linear_issues: ['GET-999'],
      progress_note: 'Follow-up tracked',
    }),
  });
  assert.equal(okRes.status, 200);
  const okBody = await okRes.json();
  assert.equal(okBody.linear_issues.length, MAX_LINEAR_ISSUES);
  assert.ok(okBody.linear_issues.includes('GET-999'));
  assert.ok(!String(okBody.completed_reason ?? '').includes('secret pricing'), 'private email reason must be redacted');
  assert.equal(okBody.completed_reason, 'emailed Client on 15 Dec');
  // Raw stored claim retains original completed_reason for Bob
  const stored = db.tables.claims.find((c) => c.id === 'claim-priv');
  assert.equal(stored.value.completed_reason, 'Bob emailed secret pricing details');

  // Same redaction holds on POST /v2/action-items/progress
  const v2Res = await fetch(`${BASE}/v2/action-items/progress`, {
    method: 'POST',
    headers: { 'x-test-scope': 'member', 'x-test-user': USER_A, 'content-type': 'application/json' },
    body: JSON.stringify({ id: `${ENT_A}:${prop}`, progress_note: 'Checked via MCP' }),
  });
  assert.equal(v2Res.status, 200);
  const v2Body = await v2Res.json();
  assert.equal(v2Body.completed_reason, 'emailed Client on 15 Dec');
});

test('POST /api/tasks rejects inaccessible entity and deal targets outside the member book (GET-1943)', async () => {
  const aliceJwt = await makeJwt(USER_A, 'alice@example.com');
  const badEntity = await fetch(`${BASE}/api/tasks`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${aliceJwt}`, 'content-type': 'application/json' },
    body: JSON.stringify({ workspaceId: WS, title: 'Probe Bob account', entityId: ENT_B }),
  });
  assert.equal(badEntity.status, 404);

  const badDeal = await fetch(`${BASE}/api/tasks`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${aliceJwt}`, 'content-type': 'application/json' },
    body: JSON.stringify({ workspaceId: WS, title: 'Probe Bob deal', entityId: ENT_A, deal_id: DEAL_B }),
  });
  assert.equal(badDeal.status, 400);
  assert.equal((await badDeal.json()).error, 'deal_not_found');
});

test('GET /v2/action-items paginates past first page to find matching linear_issue and scope items (GET-1943)', async () => {
  // Seed 520 newer unrelated external tasks + 1 older internal task linked to GET-1943
  for (let i = 0; i < 520; i++) {
    db.tables.claims.push({
      id: `ext-${i}`,
      workspace_id: WS,
      entity_id: ENT_A,
      property: `action_item.meeting_bulk_${i}`,
      value: { title: `Bulk task ${i}`, owner_kind: 'user', owner_email: 'alice@example.com', status: 'open' },
      invalid_at: null,
      computed_at: new Date(Date.UTC(2026, 11, 16, 12, 0, i)).toISOString(),
    });
  }
  db.tables.claims.push({
    id: 'target-old',
    workspace_id: WS,
    entity_id: ENT_A,
    property: 'action_item.internal_granola_old_0_0',
    value: {
      title: 'Older internal task linked to GET-1943',
      owner_kind: 'user',
      owner_email: 'alice@example.com',
      internal_meeting: true,
      source_type: 'internal_meeting',
      linear_issues: ['GET-1943'],
      status: 'open',
    },
    invalid_at: null,
    computed_at: '2026-11-01T00:00:00Z',
  });

  const res = await fetch(`${BASE}/v2/action-items?scope=internal&linear_issue=GET-1943&limit=10`, {
    headers: { 'x-test-scope': 'member', 'x-test-user': USER_A },
  });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.items.length, 1);
  assert.equal(body.items[0].title, 'Older internal task linked to GET-1943');
  assert.deepEqual(body.items[0].linear_issues, ['GET-1943']);
});

test('closed-book member can still read and update tasks on custom record entities (GET-1943)', async () => {
  const REC_ID = '55555555-5555-4555-8555-555555555555';
  const prop = 'action_item.manual_rec_1';
  db.tables.entities.push({ id: REC_ID, workspace_id: WS, type: 'record', is_internal: false });
  db.tables.claims.push({
    id: 'claim-rec',
    workspace_id: WS,
    entity_id: REC_ID,
    property: prop,
    value: { title: 'Custom record follow-up', owner_email: 'alice@example.com', status: 'open' },
    invalid_at: null,
    computed_at: '2026-12-16T12:00:00Z',
  });

  const aliceJwt = await makeJwt(USER_A, 'alice@example.com');
  const getRes = await fetch(`${BASE}/api/tasks/record/${REC_ID}?workspaceId=${WS}`, {
    headers: { Authorization: `Bearer ${aliceJwt}` },
  });
  assert.equal(getRes.status, 200);
  const getBody = await getRes.json();
  assert.equal(getBody.commitments.length, 1);
  assert.equal(getBody.commitments[0].title, 'Custom record follow-up');

  const patchRes = await fetch(`${BASE}/api/tasks/${REC_ID}/${encodeURIComponent(prop)}/progress`, {
    method: 'PATCH',
    headers: { Authorization: `Bearer ${aliceJwt}`, 'content-type': 'application/json' },
    body: JSON.stringify({ workspaceId: WS, add_linear_issues: ['GET-1943'], progress_note: 'On record' }),
  });
  assert.equal(patchRes.status, 200);
  const patchBody = await patchRes.json();
  assert.deepEqual(patchBody.linear_issues, ['GET-1943']);
});
