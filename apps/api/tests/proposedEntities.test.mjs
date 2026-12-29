import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  listProposedEntities,
  confirmProposedEntity,
  mergeProposedEntity,
  dismissProposedEntity,
} from '../src/lib/proposedEntities.mjs';

const WS = '88129c52-d80c-4d4b-92ae-e7f1f4ca2ce2';
const ENT_1 = '11111111-1111-4111-8111-111111111111';
const ENT_ORPHAN = '22222222-2222-4222-8222-222222222222';
const ENT_TARGET = '33333333-3333-4333-8333-333333333333';
const ACTOR = '44444444-4444-4444-8444-444444444444';

function makeMockSupabase(tables) {
  const ops = { updates: [], inserts: [], upserts: [], deletes: [], rpcs: [] };

  function queryBuilder(table) {
    const state = { filters: [], orderBy: null, limitN: null, action: 'select', payload: null };

    const applyFilters = (rows) => rows.filter((row) => state.filters.every((f) => {
      if (f.op === 'eq') return row[f.col] === f.val;
      if (f.op === 'in') return f.val.includes(row[f.col]);
      if (f.op === 'is') return f.val === null ? row[f.col] == null : row[f.col] === f.val;
      return true;
    }));

    const execute = async () => {
      const list = tables[table] ?? [];
      if (state.action === 'update') {
        const matched = applyFilters(list);
        for (const r of matched) Object.assign(r, state.payload);
        ops.updates.push({ table, payload: state.payload, count: matched.length });
        return { data: matched, error: null };
      }
      if (state.action === 'insert') {
        const rows = Array.isArray(state.payload) ? state.payload : [state.payload];
        tables[table] = [...list, ...rows];
        ops.inserts.push({ table, rows });
        return { data: rows, error: null };
      }
      if (state.action === 'upsert') {
        const rows = Array.isArray(state.payload) ? state.payload : [state.payload];
        ops.upserts.push({ table, rows });
        tables[table] = [...list, ...rows];
        return { data: rows, error: null };
      }
      if (state.action === 'delete') {
        const matched = applyFilters(list);
        tables[table] = list.filter((r) => !matched.includes(r));
        ops.deletes.push({ table, count: matched.length });
        return { data: matched, error: null };
      }
      let out = applyFilters(list);
      if (state.orderBy) {
        const { col, ascending } = state.orderBy;
        out = [...out].sort((a, b) => {
          const av = String(a[col] ?? '');
          const bv = String(b[col] ?? '');
          return ascending ? av.localeCompare(bv) : bv.localeCompare(av);
        });
      }
      if (state.limitN != null) out = out.slice(0, state.limitN);
      return { data: out, error: null };
    };

    const chain = {
      select() { return chain; },
      eq(col, val) { state.filters.push({ op: 'eq', col, val }); return chain; },
      in(col, val) { state.filters.push({ op: 'in', col, val }); return chain; },
      is(col, val) { state.filters.push({ op: 'is', col, val }); return chain; },
      order(col, { ascending = true } = {}) { state.orderBy = { col, ascending }; return chain; },
      limit(n) { state.limitN = n; return chain; },
      update(payload) { state.action = 'update'; state.payload = payload; return chain; },
      insert(payload) { state.action = 'insert'; state.payload = payload; return chain; },
      upsert(payload) { state.action = 'upsert'; state.payload = payload; return chain; },
      delete() { state.action = 'delete'; return chain; },
      async maybeSingle() {
        const res = await execute();
        return { data: res.data[0] ?? null, error: res.error };
      },
      async single() {
        const res = await execute();
        return { data: res.data[0] ?? null, error: res.error };
      },
      then(resolve, reject) {
        return execute().then(resolve, reject);
      },
    };
    return chain;
  }

  return {
    ops,
    from: (table) => queryBuilder(table),
    async rpc(name, params) {
      ops.rpcs.push({ name, params });
      return { data: null, error: null };
    },
  };
}

test('listProposedEntities returns parked companies with mention context and drops empty orphans', async () => {
  const sb = makeMockSupabase({
    entities: [
      { id: ENT_1, workspace_id: WS, type: 'company', status: 'parked', created_at: '2026-12-27T10:00:00Z', updated_at: '2026-12-27T10:00:00Z' },
      { id: ENT_ORPHAN, workspace_id: WS, type: 'company', status: 'parked', created_at: '2026-12-23T10:00:00Z', updated_at: '2026-12-23T10:00:00Z' },
      { id: ENT_TARGET, workspace_id: WS, type: 'company', status: 'active', created_at: '2026-12-20T10:00:00Z', updated_at: '2026-12-20T10:00:00Z' },
    ],
    claims: [
      { id: 'c1', workspace_id: WS, entity_id: ENT_1, property: 'name', value: 'Clay', invalid_at: null, computed_at: '2026-12-27T10:00:00Z' },
      { id: 'c2', workspace_id: WS, entity_id: ENT_1, property: 'domain', value: 'clay.com', invalid_at: null, computed_at: '2026-12-27T10:00:00Z' },
      {
        id: 'c3',
        workspace_id: WS,
        entity_id: ENT_1,
        property: 'third_party_mention',
        invalid_at: null,
        valid_from: '2026-12-27T11:00:00Z',
        computed_at: '2026-12-27T11:00:00Z',
        value: {
          label: 'Clay',
          content: 'Prospect uses Clay for enrichment workflows.',
          metadata: {
            company_name: 'Clay',
            company_domain: 'clay.com',
            mention_kind: 'vendor_tool',
            mentioned_by: 'Daniel Murray',
            quote: 'We pipe everything through Clay before HubSpot.',
            source: 'fireflies',
            source_ref: 'call:123',
          },
        },
      },
    ],
    entity_identifiers: [],
  });

  const res = await listProposedEntities(sb, WS, 'company');
  assert.equal(res.total, 1);
  assert.equal(res.entities[0].id, ENT_1);
  assert.equal(res.entities[0].name, 'Clay');
  assert.equal(res.entities[0].domain, 'clay.com');
  assert.equal(res.entities[0].mentionKind, 'vendor_tool');
  assert.equal(res.entities[0].mentionedBy, 'Daniel Murray');
  assert.equal(res.entities[0].quote, 'We pipe everything through Clay before HubSpot.');
  assert.equal(res.entities[0].sourceLabel, 'Call');
  assert.equal(res.entities[0].mentionCount, 1);
});

test('confirmProposedEntity promotes parked -> active, upserts entity_list_rows, and triggers enrichment', async () => {
  const sb = makeMockSupabase({
    entities: [
      { id: ENT_1, workspace_id: WS, type: 'company', status: 'parked', created_at: '2026-12-27T10:00:00Z' },
    ],
    claims: [
      { id: 'c1', workspace_id: WS, entity_id: ENT_1, property: 'name', value: 'Clay', invalid_at: null },
    ],
    entity_identifiers: [],
    entity_list_rows: [],
  });

  let enriched = null;
  const out = await confirmProposedEntity(sb, WS, ENT_1, 'company', {
    domain: 'https://www.clay.com/',
    actorUserId: ACTOR,
    shared: true,
    onEnrich: (info) => { enriched = info; },
  });

  assert.equal(out.ok, true);
  assert.equal(out.domain, 'clay.com');
  assert.equal(sb.ops.updates.some((u) => u.table === 'entities' && u.payload.status === 'active'), true);
  assert.equal(sb.ops.upserts.some((u) => u.table === 'entity_list_rows' && u.rows[0].kind === 'account' && u.rows[0].domain === 'clay.com'), true);
  assert.deepEqual(enriched, { id: ENT_1, domain: 'clay.com', name: 'Clay' });
});

test('mergeProposedEntity calls mergeFn with human_review and rejects invalid targets', async () => {
  const sb = makeMockSupabase({
    entities: [
      { id: ENT_1, workspace_id: WS, type: 'company', status: 'parked' },
      { id: ENT_TARGET, workspace_id: WS, type: 'company', status: 'active' },
    ],
  });

  let called = null;
  const out = await mergeProposedEntity(sb, WS, ENT_1, ENT_TARGET, 'company', {
    actorUserId: ACTOR,
    mergeFn: async (client, ws, keepId, dropId, why) => {
      called = { ws, keepId, dropId, why };
      return { keep_id: keepId, drop_id: dropId, claims_moved: 3 };
    },
  });

  assert.equal(out.ok, true);
  assert.deepEqual(called, {
    ws: WS,
    keepId: ENT_TARGET,
    dropId: ENT_1,
    why: { reason: 'human_review', actor: ACTOR },
  });

  const selfRes = await mergeProposedEntity(sb, WS, ENT_1, ENT_1, 'company');
  assert.equal(selfRes.ok, false);
  assert.equal(selfRes.status, 400);
});

test('dismissProposedEntity archives parked entity and records proposed_dismissed claim', async () => {
  const sb = makeMockSupabase({
    entities: [
      { id: ENT_1, workspace_id: WS, type: 'company', status: 'parked' },
    ],
    claims: [],
    entity_list_rows: [{ workspace_id: WS, entity_id: ENT_1, kind: 'account' }],
  });

  const out = await dismissProposedEntity(sb, WS, ENT_1, 'company', { actorUserId: ACTOR });
  assert.equal(out.ok, true);
  assert.equal(out.status, 'archived');
  assert.equal(sb.ops.updates.some((u) => u.table === 'entities' && u.payload.status === 'archived'), true);
  assert.equal(sb.ops.inserts.some((i) => i.table === 'claims' && i.rows[0].property === 'proposed_dismissed'), true);
  assert.equal(sb.ops.deletes.some((d) => d.table === 'entity_list_rows' && d.count === 1), true);
});
