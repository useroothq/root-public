// Home (GET-1361): what changed this week, and the small picture of the workspace.
// Run: node --test apps/api/tests/homeMemory.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { changesOf, graphOf, GRAPH_COMPANIES } from '../src/lib/homeMemory.mjs';

const scope = (over = {}) => ({ visibleFacts: new Set(['f1', 'f2', 'f3']), currentFacts: new Set(['f1', 'f2', 'f3', 'p1']), hidden: new Set(), names: new Map([['r1', 'Mara Quill']]), kinds: new Map([['r1', 'person']]), ...over });

test('a changed point shows what it said before and now, once, newest first', () => {
  const beliefs = new Map([
    ['b1', { id: 'b1', topic_id: 't1', scope_entity_id: null, text: 'C corp, both founders', source_claim_ids: ['f1'] }],
    ['b2', { id: 'b2', topic_id: 't2', scope_entity_id: 'r1', text: 'Advisor', source_claim_ids: ['f2'] }],
  ]);
  const history = [
    { belief_id: 'b1', text: 'LLC with one owner', changed_at: '2026-11-14T10:00:00Z' },
    { belief_id: 'b1', text: 'Not registered', changed_at: '2026-11-10T10:00:00Z' },
    { belief_id: 'b2', text: 'Co-founder', changed_at: '2026-11-15T09:00:00Z' },
  ];
  const out = changesOf({ history, beliefs, topics: new Map([['t1', 'Registration'], ['t2', 'Team']]), scope: scope() });
  assert.deepEqual(out.map(c => [c.topic, c.before, c.now]), [['Team', 'Co-founder', 'Advisor'], ['Registration', 'LLC with one owner', 'C corp, both founders']]);
  assert.deepEqual(out[0].record, { id: 'r1', name: 'Mara Quill', kind: 'person' });
});

test('a point the viewer may not read, or on a hidden record, or with the same words, is left out', () => {
  const beliefs = new Map([
    ['b1', { id: 'b1', topic_id: 't1', scope_entity_id: null, text: 'Now', source_claim_ids: ['p1'] }],
    ['b2', { id: 'b2', topic_id: 't1', scope_entity_id: 'r1', text: 'Now', source_claim_ids: ['f1'] }],
    ['b3', { id: 'b3', topic_id: 't1', scope_entity_id: null, text: 'Same', source_claim_ids: ['f3'] }],
  ]);
  const history = [{ belief_id: 'b1', text: 'Then', changed_at: '2026-11-14' }, { belief_id: 'b2', text: 'Then', changed_at: '2026-11-14' }, { belief_id: 'b3', text: 'Same', changed_at: '2026-11-14' }];
  const out = changesOf({ history, beliefs, topics: new Map([['t1', 'Topic']]), scope: scope({ hidden: new Set(['r1']) }) });
  assert.equal(out.length, 0);
});

test('the picture: the most recent companies, a few people each, no hidden records', () => {
  const companies = Array.from({ length: 10 }, (_, i) => ({ entity_id: `c${i}`, name: `Co ${i}` }));
  const people = [
    { entity_id: 'p1', name: 'A', company_id: 'c0' }, { entity_id: 'p2', name: 'B', company_id: 'c0' }, { entity_id: 'p3', name: 'C', company_id: 'c0' },
    { entity_id: 'p4', name: 'D', company_id: 'c0' }, { entity_id: 'p5', name: 'E', company_id: 'c9' }, { entity_id: 'p6', name: 'F', company_id: 'c1' },
  ];
  const g = graphOf({ companies, people, hidden: new Set(['c1', 'p2']) });
  const cos = g.nodes.filter(n => n.kind === 'company');
  assert.equal(cos.length, GRAPH_COMPANIES);
  assert.ok(!cos.some(n => n.id === 'c1'));
  assert.deepEqual(g.edges.filter(e => e.to === 'c0').map(e => e.from), ['p1', 'p3', 'p4']);
  assert.ok(!g.nodes.some(n => n.id === 'p5'), 'a company past the picture brings no people');
});

test('shifts become one chip per topic, or per record for its own points, newest first (GET-1363)', async () => {
  const { shiftedOf } = await import('../src/lib/homeMemory.mjs');
  const out = shiftedOf([
    { topic_id: 't1', topic: 'Registration', record: null, changed_at: '2026-11-14' },
    { topic_id: 't1', topic: 'Registration', record: null, changed_at: '2026-11-12' },
    { topic_id: 't2', topic: 'Team', record: { id: 'r1', name: 'Mara Quill', kind: 'person' }, changed_at: '2026-11-15' },
  ]);
  assert.deepEqual(out.map(g => [g.kind, g.name, g.count]), [['record', 'Mara Quill', 1], ['topic', 'Registration', 2]]);
});
