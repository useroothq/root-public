// The warehouse's raw layer (GET-1615): a CRM record as the provider sent it, its property history,
// and one row per sync run. The pure row builders, pinned.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { keepRaw, rawOf, rawRecordRows, rawHistoryRows, rawObjectType, syncRunSummary } from '../dist/integrations/crm/rawStore.js';

const WS = 'ws-1';
const AT = '2026-11-27T12:00:00.000Z';

test('a mapped record carries its raw object without changing its shape', () => {
  const raw = { id: '7', properties: { name: 'Harborline' } };
  const mapped = keepRaw({ id: '7', name: 'Harborline' }, raw);
  assert.equal(rawOf(mapped), raw);
  assert.deepEqual(Object.keys(mapped), ['id', 'name'], 'nothing enumerable is added');
  assert.equal(JSON.stringify(mapped), '{"id":"7","name":"Harborline"}');
  assert.equal(rawOf({ id: '8' }), null);
});

test('raw rows: one per record, keyed by workspace, provider, object and id, with the source times', () => {
  const rows = rawRecordRows(WS, 'hubspot', 'deals', [
    { id: '201', properties: { dealname: 'Pilot', hs_lastmodifieddate: '2026-11-20T10:00:00Z' }, createdAt: '2026-01-02T00:00:00Z', updatedAt: '2026-11-20T10:00:00Z', archived: false },
    { id: '202', properties: { dealname: 'Renewal' } },
  ], AT);
  assert.equal(rows.length, 2);
  const [a, b] = rows;
  assert.deepEqual(
    { ws: a.workspace_id, p: a.provider, o: a.object_type, id: a.external_id, c: a.source_created_at, u: a.source_updated_at, x: a.archived, f: a.fetched_at },
    { ws: WS, p: 'hubspot', o: 'deals', id: '201', c: '2026-01-02T00:00:00Z', u: '2026-11-20T10:00:00Z', x: false, f: AT },
  );
  assert.deepEqual(a.properties, { dealname: 'Pilot', hs_lastmodifieddate: '2026-11-20T10:00:00Z' });
  assert.match(a.payload_hash, /^[0-9a-f]{40}$/);
  assert.equal(b.source_updated_at, null, 'no time we were not given');
});

test('raw rows: same payload, same hash; any change, a new hash; records with no id are left out', () => {
  const one = (p) => rawRecordRows(WS, 'hubspot', 'deals', [{ id: '1', properties: p }], AT)[0].payload_hash;
  assert.equal(one({ amount: '10' }), one({ amount: '10' }));
  assert.notEqual(one({ amount: '10' }), one({ amount: '11' }));
  assert.equal(rawRecordRows(WS, 'hubspot', 'deals', [{ properties: {} }, null], AT).length, 0);
});

test('a read of the deal roster is still contacts', () => {
  assert.equal(rawObjectType('contact_roster'), 'contacts');
  assert.equal(rawObjectType('calls'), 'calls');
});

test('history rows: one per property change, keyed on when it changed', () => {
  const rows = rawHistoryRows(WS, 'hubspot', 'deals', '201', {
    dealstage: [{ value: 'closedwon', timestamp: '2026-11-01T00:00:00Z', sourceType: 'CRM_UI', sourceId: 'userId:9' }, { value: 'qualified', timestamp: '2026-10-01T00:00:00Z' }],
    amount: [],
  }, AT);
  assert.equal(rows.length, 2);
  assert.deepEqual(rows[0], {
    workspace_id: WS, provider: 'hubspot', object_type: 'deals', external_id: '201', property: 'dealstage',
    value: 'closedwon', changed_at: '2026-11-01T00:00:00Z', source_type: 'CRM_UI', source_id: 'userId:9', fetched_at: AT,
  });
  assert.equal(rows[1].source_type, null);
});

// GET-1650: Postgres refuses a NUL character (\u0000) in text and JSONB, and a lone half of a UTF-16
// surrogate pair in JSON. One such value fails the whole upsert batch (500 records) it rides in, so a
// single note pasted from an old mail client, or a preview cut in the middle of an emoji, kept every
// record next to it out of the warehouse. The row builders drop NULs and turn a lone half into U+FFFD.
test('raw rows: text Postgres cannot store (NUL, a lone surrogate) is cleaned, everything else kept', () => {
  const [row] = rawRecordRows(WS, 'hubspot', 'notes', [{ id: '9', properties: {
    hs_note_body: 'before\u0000after', hs_body_preview: 'launch \uD83D', name: 'Lumen 🚀 株式会社 Ünïcödé',
    'odd\u0000key': 'x', list: ['a\u0000b', { deep: '\uDE80tail' }], n: 5, missing: null,
  } }], AT);
  assert.deepEqual(row.properties, {
    hs_note_body: 'beforeafter', hs_body_preview: 'launch �', name: 'Lumen 🚀 株式会社 Ünïcödé',
    oddkey: 'x', list: ['ab', { deep: '�tail' }], n: 5, missing: null,
  });
  assert.doesNotMatch(JSON.stringify(row), /\\u0000|\\ud[89ab][0-9a-f]{2}(?!\\ud[c-f])/i);
  const [h] = rawHistoryRows(WS, 'hubspot', 'deals', '201', { dealname: [{ value: 'Pilot\u0000 \uD83D', timestamp: '2026-11-01T00:00:00Z' }] }, AT);
  assert.equal(h.value, 'Pilot �');
});

test('a run summary: fetched and written per kind, and the status from errors and truncation', () => {
  const base = { contacts: { fetched: 3, created: 1, updated: 2 }, companies: { fetched: 2 }, deals: { fetched: 4 }, engagements: { calls: { fetched: 5 } }, commerce: {}, errors: [], warnings: ['w'], truncated: [] };
  const s = syncRunSummary(base);
  assert.equal(s.status, 'success');
  assert.deepEqual(s.counts.contacts, { fetched: 3, created: 1, updated: 2 });
  assert.deepEqual(s.counts.engagements, { calls: { fetched: 5 } });
  assert.equal(s.warnings, 1);
  assert.equal(syncRunSummary({ ...base, truncated: ['deals'] }).status, 'partial');
  assert.equal(syncRunSummary({ ...base, errors: ['boom'] }).status, 'failed');
});
