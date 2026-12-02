// The Brain changelog's account rows (GET-1467): shared points on accounts this person may see,
// one row per account per run of updates.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { memDb } from './memDb.mjs';
import { accountChanges } from '../src/lib/gtmBrain.mjs';

const WS = 'ws1';
const b = (id, entity, at, extra = {}) => ({ id, workspace_id: WS, topic_id: 't1', scope_entity_id: entity, text: `point ${id}`, status: 'current', audience: 'shared', created_at: at, updated_at: at, ...extra });

test('account updates: grouped per account and run, private points and hidden accounts left out', async () => {
  const db = memDb({
    memory_beliefs: [
      b('1', 'acme', '2026-11-20T14:34:00Z'), b('2', 'acme', '2026-11-20T14:31:00Z'), b('3', 'acme', '2026-11-20T10:00:00Z'),
      b('4', 'globex', '2026-11-20T14:33:00Z', { audience: 'personal:u2' }),
      b('5', 'secret', '2026-11-20T14:32:00Z'),
      b('6', 'outside', '2026-11-20T14:30:00Z'),
    ],
    claims: [
      { workspace_id: WS, entity_id: 'acme', property: 'name', value: 'Acme', invalid_at: null },
      { workspace_id: WS, entity_id: 'acme', property: 'domain', value: 'acme.com', invalid_at: null },
      { workspace_id: WS, entity_id: 'globex', property: 'name', value: 'Globex', invalid_at: null },
      { workspace_id: WS, entity_id: 'secret', property: 'name', value: 'Secret Co', invalid_at: null },
      { workspace_id: WS, entity_id: 'outside', property: 'name', value: 'Outside', invalid_at: null },
    ],
    memory_topics: [{ id: 't1', name: 'Pricing' }],
  });
  const rows = await accountChanges(db, WS, { userId: 'u1' }, { visibility: { book: new Set(['acme', 'globex', 'secret']), hidden: new Set(['secret']) } });
  assert.deepEqual(rows.map((r) => [r.name, r.edits]), [['Acme', 2], ['Acme', 1]]);
  assert.equal(rows[0].domain, 'acme.com');
  assert.equal(rows[0].kind, 'account');
  assert.equal(rows[0].created, true);
  assert.deepEqual(rows[0].points[0], { topic: 'Pricing', text: 'point 1' });
  const open = await accountChanges(db, WS, { userId: 'u1' }, { visibility: { book: null, hidden: new Set() } });
  assert.ok(open.some((r) => r.name === 'Outside'), 'an open workspace shows every account');
  assert.ok(!open.some((r) => r.name === 'Globex'), "someone's private point never shows");
});

test('facts read onto an account show too, only those the reader may see (GET-1467)', async () => {
  const f = (id, entity, at, meta = {}) => ({ id, workspace_id: WS, entity_id: entity, property: `note.${id}`, value: { content: `fact ${id}`, metadata: meta }, computed_at: at, invalid_at: null });
  const db = memDb({
    memory_beliefs: [],
    claims: [
      f('f1', 'acme', '2026-11-20T14:34:00Z'), f('f2', 'acme', '2026-11-20T14:33:00Z', { private: true }), f('f3', 'acme', '2026-11-20T14:32:00Z'),
      { workspace_id: WS, entity_id: 'acme', property: 'name', value: 'Acme', invalid_at: null },
    ],
    memory_topics: [],
  });
  const factRule = { canSee: (x) => !x.metadata.private };
  const rows = await accountChanges(db, WS, { userId: 'u1' }, { factRule, visibility: { book: null, hidden: new Set() } });
  assert.deepEqual(rows.map((r) => [r.name, r.edits, r.points.map((p) => p.text)]), [['Acme', 2, ['fact f1', 'fact f3']]]);
  assert.equal((await accountChanges(db, WS, { userId: 'u1' }, { visibility: { book: null, hidden: new Set() } })).length, 0, 'no rule, no facts');
});
