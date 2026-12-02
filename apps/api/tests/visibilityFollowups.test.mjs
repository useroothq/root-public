// GET-1392: the Profile reads with the reader's full check (the same helper as Pulse focus), and a
// builder preview reads as the flow's real run.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readerFactRule, readerRecordTopics } from '../src/routes/api/memoryTopics.mjs';
import { previewReader } from '../src/routes/api/automations.mjs';

const WS = '11111111-1111-4111-8111-111111111111';
const THEO = 'user-theo', FERN = 'user-fern';

function db(tables, { hiddenFor = {} } = {}) {
  return {
    rpc(name, args) {
      if (name === 'private_entity_ids') return Promise.resolve({ data: (hiddenFor[args.p_viewer ?? 'team'] ?? []).map(id => ({ entity_id: id, kind: 'contact' })), error: null });
      return Promise.resolve({ data: [], error: null });
    },
    from(table) {
      const filters = [];
      const rows = () => (tables[table] ?? []).filter(r => filters.every(f => f(r)));
      const q = new Proxy({}, {
        get(_t, prop) {
          if (prop === 'then') return (resolve) => resolve({ data: rows(), error: null });
          if (prop === 'maybeSingle' || prop === 'single') return async () => ({ data: rows()[0] ?? null, error: null });
          if (prop === 'eq' || prop === 'is') return (k, v) => { filters.push(r => !(k in r) || r[k] === v); return q; };
          if (prop === 'in') return (k, vs) => { filters.push(r => !(k in r) || vs.includes(r[k])); return q; };
          return () => q;
        },
      });
      return q;
    },
  };
}

const member = (userId) => ({ workspaceId: WS, internalUserId: userId, memberUserId: userId, viewerScope: 'member', openVisibility: true });
const f = (id, entity_id, visibility, owner, content) => ({ id, entity_id, invalid_at: null, property: `note.${id}`, value: { content, metadata: { visibility, owner_user_id: owner } } });

test('the reader\'s fact rule: a teammate\'s personal record blocks, a private fact is only its owner\'s', async () => {
  const c = { db: db({}, { hiddenFor: { [THEO]: ['rec-fern-friend'] } }), ws: WS };
  const rule = await readerFactRule(c, member(THEO));
  const onFriend = { entity_id: 'rec-fern-friend', metadata: { visibility: 'shared', owner_user_id: FERN } };
  assert.equal(rule.blocked(onFriend), true);
  assert.equal(rule.canSee(onFriend), false);
  assert.equal(rule.canSee({ entity_id: 'rec-1', metadata: { visibility: 'personal', owner_user_id: FERN } }), false);
  assert.equal(rule.blocked({ entity_id: 'rec-1', metadata: { visibility: 'personal', owner_user_id: FERN } }), false, 'a private fact does not block a shared point');
  assert.equal(rule.canSee({ entity_id: 'rec-1', metadata: { visibility: 'personal', owner_user_id: THEO } }), true);
});

const profileTables = () => ({
  memory_beliefs: [
    // Fed by a shared fact and Fern's private one: written for the team, shows with the shared source.
    { id: 'p-shared', workspace_id: WS, topic_id: 't1', scope_entity_id: 'rec-1', status: 'current', audience: 'shared', text: 'Needs SSO', source_claim_ids: ['c1', 'c2'], tags: [] },
    // Also fed by a fact on Fern's personal record: its text may name it, so it stays hidden.
    { id: 'p-blocked', workspace_id: WS, topic_id: 't1', scope_entity_id: 'rec-1', status: 'current', audience: 'shared', text: 'Knows Fern\'s friend', source_claim_ids: ['c1', 'c9'], tags: [] },
    // Written before the split from both: still hidden from a teammate.
    { id: 'p-mixed', workspace_id: WS, topic_id: 't1', scope_entity_id: 'rec-1', status: 'current', audience: 'mixed', text: 'Mixed', source_claim_ids: ['c1', 'c2'], tags: [] },
    { id: 'p-fern', workspace_id: WS, topic_id: 't1', scope_entity_id: 'rec-1', status: 'current', audience: `personal:${FERN}`, text: 'Fern only', source_claim_ids: ['c2'], tags: [] },
  ],
  claims: [
    f('c1', 'rec-1', 'shared', FERN, 'Needs SSO before signing'),
    f('c2', 'rec-1', 'personal', FERN, 'Fern thinks the champion is leaving'),
    f('c9', 'rec-fern-friend', 'shared', FERN, 'Said by Fern\'s friend'),
  ],
  fact_entities: [], memory_topics: [{ id: 't1', workspace_id: WS, name: 'Security', kind: 'record' }], memory_belief_history: [],
});

test('Profile: the full check, as Pulse focus — shared point with only readable sources; record-blocked and mixed points hidden', async () => {
  const c = { db: db(profileTables(), { hiddenFor: { [THEO]: ['rec-fern-friend'] } }), ws: WS };
  const topics = await readerRecordTopics(c, member(THEO), 'rec-1');
  const beliefs = topics.flatMap(t => t.beliefs);
  assert.deepEqual(beliefs.map(b => b.id), ['p-shared']);
  assert.deepEqual(beliefs[0].sources.map(s => s.id), ['c1']);
});

test('Profile: the owner sees their private point and the mixed one', async () => {
  const c = { db: db(profileTables(), { hiddenFor: { [FERN]: [] } }), ws: WS };
  const ids = (await readerRecordTopics(c, member(FERN), 'rec-1')).flatMap(t => t.beliefs.map(b => b.id)).sort();
  assert.deepEqual(ids, ['p-blocked', 'p-fern', 'p-mixed', 'p-shared']);
});

test('Profile and Pulse focus agree when the reader\'s scope is passed in', async () => {
  const c = { db: db(profileTables(), { hiddenFor: { [THEO]: ['rec-fern-friend'] } }), ws: WS };
  const scope = { visibleFacts: new Set(['c1']), blockedFacts: new Set(['c9']), viewerUserId: THEO };
  const ids = (await readerRecordTopics(c, member(THEO), 'rec-1', scope)).flatMap(t => t.beliefs.map(b => b.id));
  assert.deepEqual(ids, ['p-shared']);
});

test('a builder preview reads as the saved flow: its owner\'s access when personal, the team when shared', async () => {
  const sb = db({ agent_routines: [
    { id: 'wf-theo', workspace_id: WS, visibility: 'personal', user_id: THEO },
    { id: 'wf-team', workspace_id: WS, visibility: 'shared', user_id: FERN },
    { id: 'wf-fern', workspace_id: WS, visibility: 'personal', user_id: FERN },
  ] });
  const req = (body, userId = THEO) => ({ ...member(userId), body });
  assert.deepEqual(await previewReader(sb, req({ automation_id: 'wf-theo' })), { visibility: 'personal', user_id: THEO });
  assert.deepEqual(await previewReader(sb, req({ automation_id: 'wf-team' })), { visibility: 'shared', user_id: FERN });
  // Someone else's personal flow is never read with its owner's access: the asker's own, as a new flow.
  assert.deepEqual(await previewReader(sb, req({ automation_id: 'wf-fern' })), { visibility: 'personal', user_id: THEO });
  // Unsaved: what the editor holds, else the person's own; a workspace key reads as the team.
  assert.deepEqual(await previewReader(sb, req({ visibility: 'shared' })), { visibility: 'shared', user_id: null });
  assert.deepEqual(await previewReader(sb, req({})), { visibility: 'personal', user_id: THEO });
  assert.deepEqual(await previewReader(sb, { workspaceId: WS, viewerScope: 'admin', body: {} }), { visibility: 'shared', user_id: null });
});
