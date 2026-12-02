// Who each person is, judged once per person and kept as a proposal (GET-1159): people with anything
// on file are never judged again, a bulk sender is kept as ignored and never asked about, a proposal
// never overwrites a person's word.
//
// Run: cd apps/worker && node --test tests/personRelationships.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildPersonEvidence } from '@useroothq/core';
import { proposePeople } from '../src/signals/personRelationships.mjs';

function fakeDb(tables) {
  const upserts = [];
  return {
    upserts,
    from(t) {
      const conds = [];
      const q = {
        select: () => q, order: () => q, limit: () => q, is: () => q, not: () => q,
        eq(k, v) { conds.push(r => !(k in r) || r[k] === v); return q; },
        in(k, vs) { conds.push(r => vs.includes(r[k])); return q; },
        upsert: async (row, opts) => { upserts.push({ t, row, opts }); return { error: null }; },
        then(res, rej) { return Promise.resolve({ data: (tables[t] ?? []).filter(r => conds.every(f => f(r))), error: null }).then(res, rej); },
      };
      return q;
    },
  };
}
const owner = { name: 'Ren Ashby', ownDomains: ['fernpoint.example'] };
const ev = (email, conversations = [{ kind: 'call', title: 'Demo' }, { kind: 'email', direction: 'in', title: 'Pricing' }]) => buildPersonEvidence({ person: { email }, owner, conversations });

test('each new person once; anyone on file, ignored or ours is skipped; proposals never overwrite', async () => {
  const db = fakeDb({
    contact_relationships: [{ workspace_id: 'ws', contact_id: 'c-set', group_key: 'friend', status: 'set' }, { workspace_id: 'ws', contact_id: 'c-bulk', group_key: 'prospect', status: 'ignored' }],
    claims: [{ workspace_id: 'ws', entity_id: 'c-ours', property: 'is_internal', value: true }],
    extraction_groups: [],
  });
  const gathered = [];
  let asked = 0;
  const out = await proposePeople(db, 'ws', ['c-set', 'c-bulk', 'c-ours', 'c-new', 'c-news'], {
    context: '', ask: async () => { asked++; return '{"group":"prospect","confidence":0.55,"reason":"Asked about pricing"}'; },
    deps: {
      learned: async () => ({ examples: [], rules: [] }),
      gather: async (_db, _ws, ids) => { gathered.push(...ids); return new Map([['c-new', ev('ivy@fernhill.example')], ['c-news', ev('no-reply@news.example', [{ kind: 'email', direction: 'in' }])]]); },
    },
  });
  assert.deepEqual(gathered, ['c-new', 'c-news']);
  assert.equal(asked, 1, 'the bulk sender is decided by evidence alone');
  assert.deepEqual([...out.keys()], ['c-new']);
  assert.deepEqual([out.get('c-new').group, out.get('c-new').status], ['prospect', 'proposed']);
  const rows = db.upserts.map(u => [u.row.contact_id, u.row.status, u.opts.ignoreDuplicates]);
  assert.deepEqual(rows, [['c-new', 'proposed', true], ['c-news', 'ignored', true]]);
  assert.equal(db.upserts[0].row.evidence, 'Asked about pricing');
  assert.ok(db.upserts[0].row.ask_priority > 0);
});
