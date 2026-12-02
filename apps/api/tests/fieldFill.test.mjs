// A field's prompt over past calls (GET-1165): which calls speak for a record, the test that writes
// nothing, and the fill that writes a value with its words and leaves a person's value alone.
// Invented names only.
//
// Run: cd apps/api && node --test tests/fieldFill.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { peopleFor, callsOf, recordsWithCalls, fillOne } from '../src/lib/fieldFill.mjs';

const WS = 'ws1';

/** Just enough of supabase-js: eq / in / like / is filters on columns and json paths, order, limit. */
function fakeDb(tables) {
  const get = (row, path) => {
    const parts = path.split(/->>?/);
    return parts.reduce((v, k) => (v == null ? v : v[k]), row);
  };
  const from = (name) => {
    const filters = [];
    let order = null;
    let lim = Infinity;
    let single = false;
    const rows = () => {
      let out = (tables[name] ?? []).filter(r => filters.every(f => f(r)));
      if (order) out = [...out].sort((a, b) => String(get(b, order.k) ?? '').localeCompare(String(get(a, order.k) ?? '')) * (order.asc ? -1 : 1));
      return out.slice(0, lim);
    };
    const q = {
      select: () => q,
      eq: (k, v) => { filters.push(r => get(r, k) === v); return q; },
      in: (k, vs) => { filters.push(r => vs.includes(get(r, k))); return q; },
      like: (k, p) => { const re = new RegExp(`^${p.replace(/[.]/g, '\\.').replace(/%/g, '.*')}$`); filters.push(r => re.test(String(get(r, k) ?? ''))); return q; },
      is: (k, v) => { filters.push(r => (get(r, k) ?? null) === v); return q; },
      order: (k, o = {}) => { order = { k, asc: o.ascending !== false }; return q; },
      limit: (n) => { lim = n; return q; },
      maybeSingle: () => { single = true; return q; },
      then: (ok, bad) => Promise.resolve({ data: single ? rows()[0] ?? null : rows(), error: null }).then(ok, bad),
      insert: async (row) => { (tables[name] ??= []).push(row); return { error: null }; },
    };
    return q;
  };
  return { from };
}

const note = (entity_id, ref, date, content, doc_type = 'meeting_notes') => ({
  workspace_id: WS, entity_id, property: `note.${ref}.${entity_id}`, invalid_at: null, valid_from: date,
  value: { content, metadata: { doc_type, source_ref: ref, date, title: `Call ${ref}` } },
});
const rel = (from_entity_id, type, to_entity_id) => ({ workspace_id: WS, from_entity_id, type, to_entity_id, valid_to: null });

function world() {
  return {
    entities: [
      { workspace_id: WS, id: 'p1', type: 'person', status: 'active' },
      { workspace_id: WS, id: 'p2', type: 'person', status: 'active' },
      { workspace_id: WS, id: 'c1', type: 'company', status: 'active' },
      { workspace_id: WS, id: 'd1', type: 'deal', status: 'active' },
      { workspace_id: WS, id: 'x1', type: 'record', object: 'project', status: 'active' },
    ],
    relationships: [rel('p1', 'works_at', 'c1'), rel('p2', 'works_at', 'c1'), rel('d1', 'belongs_to', 'c1'), rel('x1', 'link:project_company', 'c1')],
    claims: [
      note('p1', 'm1', '2026-09-01', 'Mara Fenwick: We have about 40,000 dollars.'),
      note('p2', 'm1', '2026-09-01', 'Mara Fenwick: short copy'),
      note('p2', 'm2', '2026-10-20', 'Theo Lind: The budget is now 55,000 dollars.'),
    ],
    observations: [],
  };
}

test('the calls that speak for a company, a deal and a linked record are its people\'s, one per meeting, newest first', async () => {
  const db = fakeDb(world());
  for (const entity of [{ id: 'c1', type: 'company' }, { id: 'd1', type: 'deal' }, { id: 'x1', type: 'record', object: 'project' }]) {
    const people = await peopleFor(db, WS, entity);
    assert.deepEqual(people.sort(), ['p1', 'p2'], entity.type);
    const calls = await callsOf(db, WS, people);
    assert.deepEqual(calls.map(c => c.ref), ['m2', 'm1']);
    assert.match(calls[1].text, /40,000/);   // the fuller copy of the same meeting
  }
});

test('records with recent calls, carried to the object', async () => {
  const db = fakeDb(world());
  assert.deepEqual((await recordsWithCalls(db, WS, 'company')).map(r => r.id), ['c1']);
  assert.deepEqual((await recordsWithCalls(db, WS, 'deal')).map(r => r.id), ['d1']);
  assert.deepEqual((await recordsWithCalls(db, WS, 'project')).map(r => [r.id, r.object]), [['x1', 'project']]);
});

const field = { key: 'budget', label: 'Budget', type: 'currency', options: [], description: '' };
const ask = async () => '{"value":55000,"call":1,"quote":"The budget is now 55,000 dollars","reason":"Newest call."}';

test('a test writes nothing; a fill writes the value with its words, and a person\'s value stays', async () => {
  const tables = world();
  const db = fakeDb(tables);
  const t = await fillOne({ db, ws: WS, field, entity: { id: 'c1', type: 'company' }, name: 'Northwind', ask });
  assert.equal(t.value, 55000);
  assert.equal(t.call.ref, 'm2');
  assert.equal(tables.observations.length, 0);

  tables.claims.push({ workspace_id: WS, entity_id: 'c1', property: 'field.budget', invalid_at: null, value: 10, epistemic_class: 'asserted' });
  const kept = await fillOne({ db, ws: WS, field, entity: { id: 'c1', type: 'company' }, name: 'Northwind', ask, write: true });
  assert.equal(kept.written, false);
  assert.equal(tables.observations.length, 0);
});

test('a record with no calls says so without asking the model', async () => {
  const db = fakeDb(world());
  let asked = false;
  const r = await fillOne({ db, ws: WS, field, entity: { id: 'p9', type: 'person' }, name: 'Nobody', ask: async () => { asked = true; return '{}'; } });
  assert.equal(r.calls, 0);
  assert.equal(asked, false);
});
