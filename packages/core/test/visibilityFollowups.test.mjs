// GET-1392: what was left of the visibility work. Builder previews read like the flow's real run, and
// the points written from shared and private facts before 2026-11-17 split into the two layers.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { automationContextPreview, previewAutomationVars, previewReaderOf } from '../dist/services/automationRun.mjs';
import { splitByAudience, splitMixedPoints, beliefVisible, recordTopics } from '../dist/memory/topics.mjs';

const WS = 'ws-followups';
const THEO = 'user-theo', FERN = 'user-fern';

// A small stand-in for the database: eq/in/is filters, inserts and updates land in the tables.
function db(tables, { hiddenFor = {}, writes = [] } = {}) {
  return {
    rpc(name, args) {
      if (name === 'private_entity_ids') return Promise.resolve({ data: (hiddenFor[args.p_viewer ?? 'team'] ?? []).map(id => ({ entity_id: id, kind: 'company' })), error: null });
      return Promise.resolve({ data: [], error: null });
    },
    from(table) {
      const filters = [];
      let op = null, payload = null;
      const rows = () => (tables[table] ?? []).filter(r => filters.every(f => f(r)));
      const run = () => {
        if (op === 'insert') { const list = [].concat(payload).map(r => ({ id: `${table}-${(tables[table] ?? []).length + 1}`, status: 'current', ...r })); (tables[table] ??= []).push(...list); writes.push({ table, op, rows: list }); return list; }
        if (op === 'update') { const hit = rows(); hit.forEach(r => Object.assign(r, payload)); writes.push({ table, op, rows: hit, payload }); return hit; }
        if (op === 'upsert') { writes.push({ table, op, rows: payload }); return []; }
        return rows();
      };
      const q = new Proxy({}, {
        get(_t, prop) {
          if (prop === 'then') return (resolve) => resolve({ data: run(), error: null });
          if (prop === 'maybeSingle' || prop === 'single') return async () => ({ data: run()[0] ?? null, error: null });
          if (prop === 'eq') return (k, v) => { filters.push(r => !(k in r) || r[k] === v); return q; };
          if (prop === 'in') return (k, vs) => { filters.push(r => !(k in r) || vs.includes(r[k])); return q; };
          if (prop === 'is') return (k, v) => { filters.push(r => !(k in r) || r[k] === v); return q; };
          if (prop === 'insert' || prop === 'update' || prop === 'upsert') return (p) => { op = prop; payload = p; return q; };
          return () => q;
        },
      });
      return q;
    },
  };
}

// ---- 1. Builder previews ----

test('a preview reads as the flow: a personal one as its owner, a shared one or none as the team', () => {
  assert.deepEqual(previewReaderOf({ visibility: 'personal', user_id: THEO }), { visibility: 'personal', user_id: THEO });
  assert.equal(previewReaderOf({ visibility: 'shared', user_id: THEO }).visibility, 'shared');
  // Nothing said: the narrowest access, never the system.
  assert.deepEqual(previewReaderOf(null), { visibility: 'shared', user_id: null });
  assert.deepEqual(previewReaderOf({}), { visibility: 'shared', user_id: null });
});

const fact = (id, content, metadata) => ({ id, entity_id: 'acc-1', property: `note.${id}`, invalid_at: null, computed_at: '2026-11-01T00:00:00Z', value: { content, category: 'general', metadata } });
const previewTables = () => ({
  deal_outcomes: [{ entity_id: 'acc-1', deal_id: null, closed_at: '2026-10-30T00:00:00Z', outcome: 'won' },
    { entity_id: 'acc-2', deal_id: null, closed_at: '2026-10-29T00:00:00Z', outcome: 'won' }],
  entity_list_rows: [{ entity_id: 'acc-1', name: 'Northcape Labs' }, { entity_id: 'acc-2', name: 'Fern Personal Co' }],
  companies: [{ id: 'acc-1', name: 'Northcape Labs', domain: 'northcape-labs.example' }],
  workspaces: [{ id: WS, name: 'Harborline', icp_text: 'Revenue software' }],
  claims: [
    fact('f-shared', 'They need SSO before signing', { visibility: 'shared', owner_user_id: THEO }),
    fact('f-theo', 'Theo thinks the champion is leaving', { visibility: 'personal', owner_user_id: THEO }),
    fact('f-fern', 'Fern heard the budget was cut', { visibility: 'personal', owner_user_id: FERN }),
  ],
});
const intelOf = (out) => (out.material?.intel ?? []).map(f => f.content).sort();

test('the context preview of a personal flow reads what its owner may read, not a teammate\'s private facts', async () => {
  const steps = [{ id: 'agent', type: 'agent', config: {} }];
  const out = await automationContextPreview(db(previewTables()), WS, { when: 'deal_closed_won', steps, as: { visibility: 'personal', user_id: THEO } });
  assert.deepEqual(intelOf(out), ['They need SSO before signing', 'Theo thinks the champion is leaving'].sort());
});

test('the context preview of a shared flow reads only what every member may read', async () => {
  const steps = [{ id: 'agent', type: 'agent', config: {} }];
  const shared = await automationContextPreview(db(previewTables()), WS, { when: 'deal_closed_won', steps, as: { visibility: 'shared' } });
  assert.deepEqual(intelOf(shared), ['They need SSO before signing']);
  // No reader passed: the team, never the system.
  const none = await automationContextPreview(db(previewTables()), WS, { when: 'deal_closed_won', steps });
  assert.deepEqual(intelOf(none), ['They need SSO before signing']);
});

test('a teammate\'s personal record is not offered as a preview sample', async () => {
  const d = db(previewTables(), { hiddenFor: { [THEO]: ['acc-2'] } });
  const out = await previewAutomationVars(d, `${WS}-samples`, { when: 'deal_closed_won', steps: [], as: { visibility: 'personal', user_id: THEO } });
  assert.deepEqual(out.samples.map(s => s.entity_id), ['acc-1']);
});

// ---- 3. Mixed points ----

const claim = (id, visibility, owner, content) => ({ id, entity_id: 'rec-1', invalid_at: null, valid_from: '2026-11-0' + id.slice(-1) + 'T00:00:00Z',
  value: { content, metadata: { visibility, owner_user_id: owner, quote: `${content} (words)` } } });
const mixedTables = () => ({
  claims: [
    claim('c1', 'shared', THEO, 'Partner wants a revenue share'),
    claim('c2', 'shared', THEO, 'Partner asked for an API'),
    claim('c3', 'personal', THEO, 'SECRET equity split is 60/40'),
  ],
  memory_beliefs: [{ id: 'b-mixed', workspace_id: WS, topic_id: 't1', scope_entity_id: null, status: 'current', audience: 'mixed',
    text: 'Partner deal: revenue share, API, SECRET equity split 60/40', source_claim_ids: ['c1', 'c2', 'c3', 'c-gone'], tags: [] }],
  memory_topics: [{ id: 't1', workspace_id: WS, name: 'Partnerships', kind: 'shared' }],
  memory_belief_history: [], fact_topics: [], memory_consolidated: [],
  contacts: [], companies: [], workspace_members: [], users: [], workspaces: [{ id: WS, name: 'Harborline' }], workspace_context_files: [],
});

test('a mixed point splits by audience: the team\'s part first, retired facts nowhere', () => {
  const facts = new Map(mixedTables().claims.map(c => [c.id, { id: c.id, metadata: c.value.metadata }]));
  assert.deepEqual(splitByAudience(mixedTables().memory_beliefs[0], facts), [
    { audience: 'shared', factIds: ['c1', 'c2'] },
    { audience: `personal:${THEO}`, factIds: ['c3'] },
  ]);
});

test('a dry run reads only and counts what would change', async () => {
  const writes = [];
  const t = mixedTables();
  const out = await splitMixedPoints(db(t, { writes }), WS, { apply: false });
  assert.equal(out.points, 1);
  assert.equal(out.shared_parts, 1); assert.equal(out.private_parts, 1);
  assert.equal(out.shared_facts, 2); assert.equal(out.private_facts, 1);
  assert.deepEqual(out.results[0].parts, [{ audience: 'shared', facts: 2 }, { audience: 'personal', facts: 1 }]);
  assert.equal(writes.length, 0);
  assert.equal(t.memory_beliefs[0].status, 'current');
});

// The model stand-in: makes one point from whatever facts it is shown, in their words.
function fakeModel(prompts) {
  return async (prompt, feature) => {
    prompts.push({ feature, prompt });
    const ids = [...prompt.matchAll(/^\[(c\d+)\]/gm)].map(m => m[1]);
    return JSON.stringify({ creates: [{ text: `Point from ${ids.join('+')}`, source_fact_ids: ids, reason: 'new' }], updates: [], merges: [] });
  };
}

test('applied: a shared point from shared facts only, the private fact in its owner\'s layer, the mixed point retired; a second run does nothing', async () => {
  const t = mixedTables();
  const prompts = [];
  const out = await splitMixedPoints(db(t), WS, { apply: true, ask: fakeModel(prompts) });
  assert.equal(out.split, 1); assert.equal(out.failed, 0); assert.equal(out.beliefs_created, 2);
  // No private words in what the model saw for the team's point, and not the old mixed text either.
  const sharedPrompt = prompts[0].prompt;
  assert.ok(!sharedPrompt.includes('SECRET'), 'the team\'s prompt holds no private fact or private point');
  const made = t.memory_beliefs.filter(b => b.id !== 'b-mixed');
  const shared = made.find(b => b.audience === 'shared');
  const mine = made.find(b => b.audience === `personal:${THEO}`);
  assert.deepEqual(shared.source_claim_ids, ['c1', 'c2']);
  assert.deepEqual(mine.source_claim_ids, ['c3']);
  assert.ok(!shared.text.includes('SECRET'));
  assert.equal(t.memory_beliefs.find(b => b.id === 'b-mixed').status, 'merged');
  // A teammate now sees the shared point; the private one stays its owner's.
  const teammateSees = new Set(['c1', 'c2']), current = new Set(['c1', 'c2', 'c3']), blocked = new Set();
  assert.equal(beliefVisible(shared, teammateSees, current, blocked), true);
  assert.equal(beliefVisible(mine, teammateSees, current, blocked), false);
  // Idempotent.
  const again = await splitMixedPoints(db(t), WS, { apply: true, ask: fakeModel(prompts) });
  assert.equal(again.points, 0);
  assert.equal(prompts.length, 2);
});

test('a failed model read leaves the mixed point for the next run', async () => {
  const t = mixedTables();
  const out = await splitMixedPoints(db(t), WS, { apply: true, ask: async () => null });
  assert.equal(out.failed, 1); assert.equal(out.split, 0);
  assert.equal(t.memory_beliefs.find(b => b.id === 'b-mixed').status, 'current');
});

test('applying without a model call is refused', async () => {
  await assert.rejects(() => splitMixedPoints(db(mixedTables()), WS, { apply: true }), /ask is required/);
});

// ---- 2. Profile: the memory rule with the record check ----

test('Profile: a shared point shows with the sources the reader may see; a fact on a record they may not open hides it', async () => {
  const t = {
    memory_beliefs: [
      { id: 'p-shared', workspace_id: WS, topic_id: 't1', scope_entity_id: 'rec-1', status: 'current', audience: 'shared', text: 'Wants SSO', source_claim_ids: ['c1', 'c2'], tags: [] },
      { id: 'p-blocked', workspace_id: WS, topic_id: 't1', scope_entity_id: 'rec-1', status: 'current', audience: 'shared', text: 'Names a private record', source_claim_ids: ['c1', 'c9'], tags: [] },
    ],
    claims: [
      { id: 'c1', entity_id: 'rec-1', invalid_at: null, value: { content: 'Needs SSO', metadata: { visibility: 'shared', owner_user_id: FERN } } },
      { id: 'c2', entity_id: 'rec-1', invalid_at: null, value: { content: 'Fern\'s own note', metadata: { visibility: 'personal', owner_user_id: FERN } } },
      { id: 'c9', entity_id: 'rec-private', invalid_at: null, value: { content: 'On Fern\'s friend', metadata: { visibility: 'shared', owner_user_id: FERN } } },
    ],
    fact_entities: [], memory_topics: [{ id: 't1', workspace_id: WS, name: 'Security', kind: 'record' }], memory_belief_history: [],
  };
  const canSee = (meta, f) => f.entity_id !== 'rec-private' && (meta.visibility !== 'personal' || meta.owner_user_id === THEO);
  const blocked = (f) => f.entity_id === 'rec-private';
  const topics = await recordTopics(db(t), WS, 'rec-1', { canSee, blocked, viewerUserId: THEO });
  const ids = topics.flatMap(x => x.beliefs.map(b => b.id));
  assert.deepEqual(ids, ['p-shared']);
  assert.deepEqual(topics[0].beliefs[0].sources.map(s => s.id), ['c1'], 'only the source the reader may read');
});
