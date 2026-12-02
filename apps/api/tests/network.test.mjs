// The network (GET-1174): which records a fact names, conservatively, and the graph around a record.
// Invented names only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { nameIndex, namesIn, buildNetwork, around } from '../src/lib/network.mjs';

const recs = [
  { id: 'p1', kind: 'person', name: 'Noa Quill', first_name: 'Ana', last_name: 'Ruiz' },
  { id: 'p2', kind: 'person', name: 'Marek Voss', first_name: 'Marek', last_name: 'Voss' },
  { id: 'p3', kind: 'person', name: 'Marek Gray', first_name: 'Marek', last_name: 'Gray' },
  { id: 'p4', kind: 'person', name: 'Ilse Varga', first_name: 'Ilse', last_name: 'Varga', aliases: ['Ilsa'] },
  { id: 'c1', kind: 'company', name: 'Northwind Labs', domain: 'northwind.io' },
];

test('a fact names people by full name, a unique first name, an alias, an account; a shared first name names no one', () => {
  const idx = nameIndex(recs);
  const ids = (t, self) => namesIn(t, idx, self).map(n => n.id).sort();
  assert.deepEqual(ids("Considers giving Ana 5% advisory shares alongside Marek's 7%"), ['p1']);
  assert.deepEqual(ids('Marek Gray signs off; Ilsa from Northwind joins'), ['c1', 'p3', 'p4']);
  assert.deepEqual(ids('Moved from northwind.io to a rival'), ['c1']);
  assert.deepEqual(ids("Noa Quill's own plan", 'p1'), []);
});

test('the graph merges links per pair and type, and the local view stays within its hops', () => {
  const net = buildNetwork({
    records: recs,
    relationships: [{ from_entity_id: 'p1', to_entity_id: 'c1', type: 'works_at' }, { from_entity_id: 'p4', to_entity_id: 'p1', type: 'rel:advisor' }],
    links: [{ claim_id: 'f1', subject_id: 'p1', entity_id: 'p2' }, { claim_id: 'f2', subject_id: 'p2', entity_id: 'p1' }, { claim_id: 'f3', subject_id: 'p2', entity_id: 'p3' }],
    factCounts: new Map([['p1', 4]]),
  });
  const mention = net.edges.find(e => e.type === 'mentions' && e.a === 'p1' && e.b === 'p2');
  assert.equal(mention.weight, 2);
  assert.equal(net.edges.find(e => e.type === 'rel:advisor').label, 'advisor');
  const local = around(net, 'p4', 1);
  assert.deepEqual(local.nodes.map(n => n.id).sort(), ['p1', 'p4']);
  assert.equal(around(net, 'p4', 2).nodes.length, 4);
});

// GET-1286: "Avery will ask Sor to help with leads" never reached Soren. (The GET-761 scrub renamed
// the people here and left the old short names in the sentences, so the short names follow them now.)
test('a short name finds the one person whose first name starts that way, never an ordinary word', async () => {
  const { nameIndex: ix, namesIn: find } = await import('../../../packages/core/src/network/graph.mjs');
  const index = ix([
    { id: 'dom', kind: 'person', first_name: 'Soren', last_name: 'Brummell' },
    { id: 'andy', kind: 'person', first_name: 'Andy', last_name: 'MX' },
    { id: 'c1', kind: 'person', first_name: 'Devin', last_name: 'Glass' },
    { id: 'c2', kind: 'person', first_name: 'Devin', last_name: 'Voronov' },
    { id: 'st', kind: 'company', name: 'Steply', domain: 'step.io' },
  ]);
  assert.deepEqual(find('Avery will ask Sor to help with leads', index).map(n => n.id), ['dom']);
  assert.deepEqual(find('Leads and outreach', index), []);
  assert.deepEqual(find('Sorting names', index), []);
  assert.deepEqual(find('Dev asked', index), [], 'two Devins: ambiguous, so nobody');
  assert.deepEqual(find('the next step is a call', index), []);
});
