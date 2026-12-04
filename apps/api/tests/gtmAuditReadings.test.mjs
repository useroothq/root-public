// GET-1672: audit readings are kept and the next run says what improved and what slipped. No database.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readingFromAudit, compareReadings } from '../src/lib/gtmAudit/readings.mjs';
import { runGtmAudit } from '../src/lib/gtmAudit/index.mjs';

const NOW = Date.parse('2026-12-08T09:00:00Z');
const r = (id, o) => ({ id, version: 1, status: 'ok', eligible: 20, affected: 4, rate: 0.2, rag: 'yellow', samples: [], ...o });
const reading = (results, o = {}) => ({ taken_on: '2026-12-01', taken_at: '2026-12-01T09:00:00Z', rubric_version: '2026.12.2', source: 'warehouse', results, ...o });

test('a reading keeps counts, colours and sample ids, nothing more', () => {
  const audit = { rubric_version: 'v', snapshot: { source: 'warehouse', counts: { deals: 3 } }, scorecard: [{ area: 'pipeline', rag: 'red', hygiene_score: 60, headline: 'x', checks: {} }],
    results: [r('PIPE-02', { samples: [{ id: 'd1', name: 'Harborline', amount: 5 }], extra: { big: 1 } })] };
  const rd = readingFromAudit(audit, { now: NOW });
  assert.equal(rd.taken_on, '2026-12-08');
  assert.deepEqual(rd.results[0].samples, [{ id: 'd1', name: 'Harborline' }]);
  assert.ok(!('extra' in rd.results[0]));
  assert.deepEqual(Object.keys(rd.scorecard[0]).sort(), ['area', 'headline', 'hygiene_score', 'rag']);
});

test('improved and slipped by colour first, then rate; small wobbles are not news', () => {
  const prev = reading([r('PIPE-01', { rag: 'red', rate: 0.3, affected: 6 }), r('PIPE-02'), r('DQ-01', { rate: 0.2 }), r('DQ-02', { rag: 'green', rate: 0.01, affected: 0 })]);
  const cur = reading([
    r('PIPE-01', { rag: 'yellow', rate: 0.15, affected: 3 }),
    r('PIPE-02', { rag: 'red', rate: 0.3, affected: 6 }),
    r('DQ-01', { rate: 0.21 }),
    r('DQ-02', { rag: 'green', rate: 0.0, affected: 0 }),
  ], { taken_on: '2026-12-08' });
  const c = compareReadings(cur, prev);
  assert.equal(c.summary, '1 improved, 1 slipped');
  assert.deepEqual(c.improved.map(x => x.id), ['PIPE-01']);
  assert.deepEqual(c.slipped.map(x => x.id), ['PIPE-02']);
});

test('a lower rate with the same number affected is dilution, and it says so', () => {
  const c = compareReadings(reading([r('DQ-01', { eligible: 40, affected: 4, rate: 0.1 })]), reading([r('DQ-01', { eligible: 20, affected: 4, rate: 0.2 })]));
  assert.match(c.improved[0].note, /more records came in/);
});

test('a check whose definition changed is listed apart, never compared', () => {
  const c = compareReadings(reading([r('PIPE-01', { version: 2, rag: 'green', rate: 0 })], { rubric_version: '2026.12.3' }), reading([r('PIPE-01', { rag: 'red' })]));
  assert.equal(c.improved.length, 0);
  assert.deepEqual(c.changed_definition, [{ id: 'PIPE-01', from_version: 1, to_version: 2 }]);
  assert.match(c.caveat, /rubric changed/);
});

test('no previous reading: no comparison is invented', () => {
  assert.equal(compareReadings(reading([]), null), null);
});

const SNAP = { as_of: new Date(NOW).toISOString(), source: 'warehouse', deals: [], accounts: [], stage_history: [], icp: { written: true } };

test('a full run compares with the last reading and keeps this one; a one-area run does neither', async () => {
  const saved = [];
  const store = {
    lastReadingBefore: async () => reading([r('ICP-01', { rag: 'red', rate: 1, affected: 1, eligible: 1 })]),
    saveReading: async (s, ws, rd) => saved.push(rd),
    listReadings: async () => [{ taken_on: '2026-12-01', rubric_version: 'v', scorecard: [] }],
  };
  const a = await runGtmAudit({}, 'ws', { now: NOW, load: async () => SNAP, store });
  assert.equal(a.readings.kept, true);
  assert.equal(saved.length, 1);
  assert.deepEqual(a.since_last_reading.improved.map(x => x.id), ['ICP-01'], 'an ICP got written down');
  assert.equal(a.readings.past.length, 1);
  const one = await runGtmAudit({}, 'ws', { now: NOW, area: 'icp', load: async () => SNAP, store });
  assert.equal(saved.length, 1);
  assert.equal(one.readings, undefined);
});

test('when the reading cannot be kept the audit still answers, and says so', async () => {
  const store = { lastReadingBefore: async () => { throw new Error('relation does not exist'); }, saveReading: async () => { throw new Error('nope'); }, listReadings: async () => { throw new Error('nope'); } };
  const a = await runGtmAudit({}, 'ws', { now: NOW, load: async () => SNAP, store });
  assert.equal(a.since_last_reading, null);
  assert.equal(a.readings.kept, false);
  assert.match(a.readings.reason, /could not be kept/);
  assert.ok(a.scorecard.length > 0);
});
