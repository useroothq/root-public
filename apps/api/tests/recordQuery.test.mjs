// GET-1247: what a records page or an aggregate asks for, checked and turned into the SQL functions'
// shapes; and the same filter, sort and aggregate rules in JS. Invented names only.
//
// Run: cd apps/api && node --test tests/recordQuery.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  queryContext, resolveKey, resolveDate, parseFilters, parseSorts, parseListQuery, parseAggregateSpec,
  passesFilter, applyFilters, applySorts, applySearch, aggregateRows,
} from '../src/lib/recordQuery.mjs';

const field = (key, type, extra = {}) => ({ object: 'shipment', key, label: key, type, archived_at: null, ...extra });
const ctx = queryContext('shipment', [
  field('status', 'select'), field('weight', 'number'), field('due', 'date'), field('tags', 'multi_select'),
  field('port_name', 'lookup', { config: { link: 'shipment_port', dir: 'out', result_type: 'text' } }),
  field('old', 'text', { archived_at: '2026-01-01' }),
  { object: 'port', key: 'depth', type: 'number', archived_at: null },
], [
  { key: 'shipment_port', from_object: 'shipment', to_object: 'port', archived_at: null },
  { key: 'claim_shipment', from_object: 'claim', to_object: 'shipment', archived_at: null },
  { key: 'gone', from_object: 'shipment', to_object: 'port', archived_at: '2026-01-01' },
]);
const NOW = new Date('2026-11-09T12:00:00Z');

test('keys: name, created, fields with or without the prefix, links both ways', () => {
  assert.deepEqual(resolveKey('name', ctx).sql, { kind: 'name' });
  assert.deepEqual(resolveKey('created_at', ctx).sql, { kind: 'created' });
  assert.deepEqual(resolveKey('status', ctx).sql, { kind: 'field', prop: 'field.status' });
  assert.deepEqual(resolveKey('field.status', ctx).sql, { kind: 'field', prop: 'field.status' });
  assert.deepEqual(resolveKey('out:shipment_port', ctx).sql, { kind: 'link', type: 'link:shipment_port', dir: 'out' });
  assert.deepEqual(resolveKey('link:claim_shipment', ctx).sql, { kind: 'link', type: 'link:claim_shipment', dir: 'in' });
  assert.equal(resolveKey('link:claim_shipment', ctx).id, 'in:claim_shipment');
  assert.equal(resolveKey('port_name', ctx).computed, true);
  for (const bad of ['old', 'depth', 'out:claim_shipment', 'in:shipment_port', 'link:gone', '', 'nope']) {
    assert.equal(resolveKey(bad, ctx).error, 'bad_key', bad);
  }
});

test('dates: absolute, today, and relative to now', () => {
  assert.equal(resolveDate('2026-01-05', NOW), '2026-01-05T00:00:00.000Z');
  assert.equal(resolveDate('today', NOW), '2026-11-09T00:00:00.000Z');
  assert.equal(resolveDate('-30d', NOW), '2026-10-10T12:00:00.000Z');
  assert.equal(resolveDate('-2w', NOW), '2026-10-26T12:00:00.000Z');
  assert.equal(resolveDate('-6m', NOW), '2026-05-09T12:00:00.000Z');
  assert.equal(resolveDate('-1y', NOW), '2025-11-09T12:00:00.000Z');
  assert.equal(resolveDate('soon', NOW), null);
  assert.equal(resolveDate('2026-02-31x', NOW), null);
});

test('filters: lowercased values, numbers typed, dates resolved, empty values dropped, lookups apart', () => {
  const f = parseFilters(JSON.stringify([
    { key: 'status', op: 'is', value: ['In Transit', 'Held'] },
    { key: 'name', op: 'contains', value: ' Harbor ' },
    { key: 'weight', op: 'gt', value: '1,200' },
    { key: 'weight', op: 'is', value: '5' },
    { key: 'due', op: 'after', value: '-30d' },
    { key: 'tags', op: 'empty' },
    { key: 'status', op: 'is', value: [] },
    { key: 'port_name', op: 'contains', value: 'fern' },
  ]), ctx, NOW);
  assert.equal(f.error, undefined);
  assert.deepEqual(f.sql, [
    { kind: 'field', prop: 'field.status', op: 'is', values: ['in transit', 'held'], typed: false },
    { kind: 'name', op: 'contains', values: ['harbor'], typed: false },
    { kind: 'field', prop: 'field.weight', op: 'gt', num: 1200 },
    { kind: 'field', prop: 'field.weight', op: 'is', values: ['5'], typed: true },
    { kind: 'field', prop: 'field.due', op: 'after', ts: '2026-10-10T12:00:00.000Z' },
    { kind: 'field', prop: 'field.tags', op: 'empty' },
  ]);
  assert.deepEqual(f.computed, [{ key: 'field.port_name', type: 'text', op: 'contains', value: 'fern' }]);
  assert.equal(f.js.length, 7);
  // The agent-friendly shorthands.
  assert.deepEqual(parseFilters([{ field: 'status', in: ['Held'] }], ctx).sql[0].values, ['held']);
  assert.deepEqual(parseFilters([{ field: 'status', equals: 'Held' }], ctx).sql[0].op, 'is');
  assert.equal(parseFilters([{ key: 'status', op: 'like', value: 'x' }], ctx).error, 'bad_filter_op');
  assert.equal(parseFilters([{ key: 'nope', op: 'is', value: 'x' }], ctx).error, 'bad_filter_key');
  assert.equal(parseFilters([{ key: 'due', op: 'after', value: 'whenever' }], ctx).error, 'bad_filter_date');
  assert.equal(parseFilters([{ key: 'weight', op: 'gt', value: 'lots' }], ctx).error, 'bad_filter_number');
  assert.equal(parseFilters('not json', ctx).error, 'bad_filter');
});

test('sorts: a string or a list, at most three, lookups flagged', () => {
  assert.deepEqual(parseSorts('weight:desc,name', ctx).sql, [
    { kind: 'field', prop: 'field.weight', dir: 'desc' }, { kind: 'name', dir: 'asc' },
  ]);
  assert.deepEqual(parseSorts(JSON.stringify([{ key: 'created', dir: 'desc' }]), ctx).sql, [{ kind: 'created', dir: 'desc' }]);
  assert.equal(parseSorts('port_name', ctx).computed, true);
  assert.equal(parseSorts('a,b,c,d', ctx).error, 'too_many_sorts');
  assert.equal(parseSorts('weight:sideways', ctx).error, 'bad_sort_dir');
  assert.equal(parseSorts('nope', ctx).error, 'bad_sort_key');
});

test('a list query: paging bounds, the search, and when the API must filter itself', () => {
  const p = parseListQuery({ limit: '100', offset: '200', q: ' fern ', sort: 'weight:desc' }, ctx);
  assert.equal(p.limit, 100);
  assert.equal(p.offset, 200);
  assert.equal(p.q, 'fern');
  assert.equal(p.inJs, false);
  assert.equal(parseListQuery({}, ctx).limit, null);
  assert.equal(parseListQuery({ sort: 'port_name' }, ctx).inJs, true);
  assert.equal(parseListQuery({ limit: '0' }, ctx).error, 'bad_limit');
  assert.equal(parseListQuery({ limit: '60000' }, ctx).error, 'bad_limit');
  assert.equal(parseListQuery({ offset: '-1' }, ctx).error, 'bad_offset');
});

test('an aggregate spec: group by a field, a link, a month; metrics named fn_field', () => {
  const s = parseAggregateSpec({ group_by: 'status', metrics: [{ fn: 'count' }, { fn: 'sum', field: 'weight' }] }, ctx);
  assert.deepEqual(s.group, { kind: 'field', prop: 'field.status' });
  assert.deepEqual(s.metrics, [{ fn: 'count' }, { fn: 'sum', prop: 'field.weight', as: 'sum_weight' }]);
  assert.deepEqual(parseAggregateSpec({ group_by: 'link:shipment_port' }, ctx).group, { kind: 'link', type: 'link:shipment_port', dir: 'out' });
  assert.deepEqual(parseAggregateSpec({ group_by: 'month:due' }, ctx).group, { kind: 'month', key: { kind: 'field', prop: 'field.due' } });
  assert.deepEqual(parseAggregateSpec({ group_by: 'month:created_at' }, ctx).group, { kind: 'month', key: { kind: 'created' } });
  assert.equal(parseAggregateSpec({}, ctx).group, null);
  assert.deepEqual(parseAggregateSpec({}, ctx).metrics, [{ fn: 'count' }]);
  assert.equal(parseAggregateSpec({ group_by: 'month:status' }, ctx).error, 'bad_group_by');
  assert.equal(parseAggregateSpec({ group_by: 'port_name' }, ctx).error, 'computed_not_supported');
  assert.equal(parseAggregateSpec({ metrics: [{ fn: 'sum', field: 'port_name' }] }, ctx).error, 'computed_not_supported');
  assert.equal(parseAggregateSpec({ metrics: [{ fn: 'median', field: 'weight' }] }, ctx).error, 'bad_metric_fn');
  assert.equal(parseAggregateSpec({ metrics: [{ fn: 'sum' }] }, ctx).error, 'bad_metric_field');
});

const row = (id, name, created_at, values = {}, links = {}) => ({ id, name, created_at, archived: false, values, links });
const rows = [
  row('a', 'Harbor One', '2026-01-02', { status: 'Held', weight: '1,200', tags: ['cold', 'fragile'], due: '2026-11-01' }, { 'out:shipment_port': [{ id: 'p1', name: 'Fernpoint' }] }),
  row('b', 'Lumen Two', '2026-01-01', { status: 'In transit', weight: 300, due: '2026-02-01' }, { 'out:shipment_port': [{ id: 'p1', name: 'Fernpoint' }] }),
  row('c', 'Harbor Three', '2026-01-03', { status: 'Held', weight: 'n/a' }),
];

test('the JS rules match the app: is, contains, numbers, dates, empty last', () => {
  assert.equal(passesFilter({ type: 'select', op: 'is', value: ['held'] }, 'Held'), true);
  assert.equal(passesFilter({ type: 'boolean', op: 'is', value: ['yes'] }, true), true);
  assert.equal(passesFilter({ type: 'number', op: 'is', value: '1200' }, '1,200'), true);
  assert.equal(passesFilter({ type: 'multi_select', op: 'is_not', value: ['cold'] }, ['cold', 'fragile']), false);
  const f = parseFilters([{ key: 'due', op: 'after', value: '2026-10-01' }, { key: 'out:shipment_port', op: 'contains', value: 'fern' }], ctx);
  assert.deepEqual(applyFilters(rows, f.js).map(r => r.id), ['a']);
  assert.deepEqual(applySearch(rows, 'harbor').map(r => r.id), ['a', 'c']);
  // As the app sorts: a number stored as text with a comma compares as text.
  assert.deepEqual(applySorts(rows, [{ key: 'field.weight', dir: 'desc' }]).map(r => r.id), ['c', 'b', 'a']);
  assert.deepEqual(applySorts(rows, [{ key: 'field.due', dir: 'asc' }]).map(r => r.id), ['b', 'a', 'c']);
});

test('the JS aggregate: lists count in each item, links by the linked record, numbers as the app reads them', () => {
  const byStatus = aggregateRows(rows, parseAggregateSpec({ group_by: 'status', metrics: [{ fn: 'sum', field: 'weight' }] }, ctx));
  assert.deepEqual(byStatus, [
    { group: 'Held', label: 'Held', count: 2, sum_weight: 1200 },
    { group: 'In transit', label: 'In transit', count: 1, sum_weight: 300 },
  ]);
  const byTag = aggregateRows(rows, parseAggregateSpec({ group_by: 'tags' }, ctx));
  assert.deepEqual(byTag.map(g => [g.group, g.count]), [[null, 2], ['cold', 1], ['fragile', 1]]);
  const byPort = aggregateRows(rows, parseAggregateSpec({ group_by: 'out:shipment_port' }, ctx));
  assert.deepEqual(byPort, [{ group: 'p1', label: 'Fernpoint', count: 2 }, { group: null, label: null, count: 1 }]);
  const byMonth = aggregateRows(rows, parseAggregateSpec({ group_by: 'month:due' }, ctx));
  assert.deepEqual(byMonth.map(g => [g.group, g.count]), [['2026-02', 1], ['2026-11', 1], [null, 1]]);
});
