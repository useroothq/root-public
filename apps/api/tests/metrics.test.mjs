import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  touchType, isTouch, channelOf, dayKey, addDays, weekKey, windowFor, timeBuckets, timeLabel,
  changePct, suggestBlock, summarize, stageEntries, stageRanks, resolveRequest, snapshot,
} from '../src/lib/metrics.mjs';

// The windowed metrics behind chat widgets. Pure functions only — no DB — so this runs
// everywhere. The DB half is a thin fetch around these.

const NOW = Date.parse('2026-09-11T15:00:00Z');   // a Friday

test('touch types: conversations count, signals do not', () => {
  assert.equal(touchType('interaction.email_sent'), 'email_sent');
  assert.equal(touchType('pipeline_stage'), null);
  assert.equal(isTouch('interaction.meeting_held'), true);
  assert.equal(isTouch('interaction.email_opened'), false, 'an open is tracking, not a conversation');
  assert.equal(isTouch('interaction.enrichment_run'), false);
  assert.equal(isTouch('interaction.deal_won'), false, 'an outcome is not a touch');
  assert.equal(isTouch('icp.fit'), false);
});

test('channels follow the touch type', () => {
  assert.equal(channelOf('email_reply'), 'email');
  assert.equal(channelOf('positive_reply'), 'email');
  assert.equal(channelOf('linkedin_message'), 'linkedin');
  assert.equal(channelOf('meeting_scheduled'), 'meeting');
  assert.equal(channelOf('call_made'), 'call');
  assert.equal(channelOf('website_visit'), 'other');
});

test('calendar days respect the timezone', () => {
  // 23:30 UTC on Sep 10 is already Sep 11 in Berlin.
  const t = Date.parse('2026-09-10T23:30:00Z');
  assert.equal(dayKey(t, 'UTC'), '2026-09-10');
  assert.equal(dayKey(t, 'Europe/Berlin'), '2026-09-11');
  assert.equal(dayKey(t, 'Not/AZone'), '2026-09-10', 'a bad timezone falls back to UTC rather than throwing');
});

test('day arithmetic crosses months and finds the Monday', () => {
  assert.equal(addDays('2026-09-01', -1), '2026-08-31');
  assert.equal(weekKey('2026-09-11'), '2026-09-07');
  assert.equal(weekKey('2026-09-07'), '2026-09-07', 'a Monday is its own week');
  assert.equal(weekKey('2026-09-06'), '2026-08-31', 'a Sunday belongs to the week before');
});

test('last 7 days is today and the six before it, with the previous seven behind', () => {
  const w = windowFor(7, NOW, 'UTC');
  assert.deepEqual(
    { from: w.from, to: w.to, prev_from: w.prev_from, prev_to: w.prev_to },
    { from: '2026-09-05', to: '2026-09-11', prev_from: '2026-08-29', prev_to: '2026-09-04' },
  );
});

test('buckets cover every day, including the empty ones', () => {
  assert.equal(timeBuckets('2026-09-05', '2026-09-11', 'day').length, 7);
  assert.deepEqual(timeBuckets('2026-09-05', '2026-09-11', 'week'), ['2026-08-31', '2026-09-07']);
  assert.equal(timeLabel('2026-09-05', 'day'), 'Sep 5');
  assert.equal(timeLabel('2026-09-07', 'week'), 'Wk of Sep 7');
});

test('change against the previous window, and null when there is nothing to compare', () => {
  assert.equal(changePct(15, 10), 50);
  assert.equal(changePct(5, 10), -50);
  assert.equal(changePct(5, 0), null, 'up from zero is not a percentage');
  assert.equal(changePct(5, null), null);
});

test('the block follows the shape of the rows, not the question', () => {
  const rows = (n) => Array.from({ length: n }, (_, i) => ({ label: String(i), value: i + 1 }));
  assert.equal(suggestBlock('day', rows(0)), 'none');
  assert.equal(suggestBlock('day', rows(3)), 'metrics', 'three points is a sentence, not a chart');
  assert.equal(suggestBlock('day', rows(7)), 'column');
  assert.equal(suggestBlock('day', rows(30)), 'line');
  assert.equal(suggestBlock('channel', rows(5)), 'bar');
  const zeros = Array.from({ length: 7 }, (_, i) => ({ label: String(i), value: 0 }));
  assert.equal(suggestBlock('day', zeros), 'none', 'seven empty columns say nothing a sentence cannot');
});

test('summarize: splits the windows, zero-fills days, counts accounts once', () => {
  const w = windowFor(7, NOW, 'UTC');
  const at = (iso) => Date.parse(iso);
  const items = [
    { at: at('2026-09-10T09:00:00Z'), entity: 'a', channel: 'email' },
    { at: at('2026-09-10T11:00:00Z'), entity: 'a', channel: 'email' },
    { at: at('2026-09-11T08:00:00Z'), entity: 'b', channel: 'linkedin' },
    { at: at('2026-09-01T08:00:00Z'), entity: 'c', channel: 'email' },   // previous window
    { at: at('2026-08-01T08:00:00Z'), entity: 'd', channel: 'email' },   // outside both
  ];
  const byDay = summarize(items, { by: 'day', window: w });
  assert.equal(byDay.rows.length, 7, 'a column for every day');
  assert.equal(byDay.rows.find((r) => r.key === '2026-09-10').value, 2);
  assert.equal(byDay.rows.find((r) => r.key === '2026-09-06').value, 0);
  assert.equal(byDay.total, 3);
  assert.equal(byDay.accounts_total, 2);
  assert.equal(byDay.previous_total, 1);
  assert.equal(byDay.change_pct, 200);

  const byChannel = summarize(items, { by: 'channel', window: w, categoryOf: (it) => it.channel });
  assert.deepEqual(byChannel.rows.map((r) => [r.key, r.value, r.accounts]), [['email', 2, 1], ['linkedin', 1, 1]]);
});

test('summarize carries dollars only when the record has them', () => {
  const w = windowFor(7, NOW, 'UTC');
  const at = Date.parse('2026-09-09T12:00:00Z');
  const withUsd = summarize([
    { at, entity: 'x', outcome: 'won', value_usd: 12000 },
    { at, entity: 'y', outcome: 'won', value_usd: 8000 },
    { at, entity: 'z', outcome: 'lost', value_usd: null },
  ], { by: 'outcome', window: w, categoryOf: (it) => it.outcome });
  assert.equal(withUsd.value_usd_total, 20000);
  assert.equal(withUsd.rows.find((r) => r.key === 'won').value_usd, 20000);
  assert.equal('value_usd' in withUsd.rows.find((r) => r.key === 'lost'), false, 'no value is not $0');

  const counts = summarize([{ at, entity: 'x', outcome: 'won' }], { by: 'outcome', window: w, categoryOf: (it) => it.outcome });
  assert.equal('value_usd_total' in counts, false);
});

test('a re-sync writing the same stage again is not a move', () => {
  const entries = stageEntries([
    { entity: 'a', value: 'discovery', at: '2026-09-01T00:00:00Z' },
    { entity: 'a', value: 'discovery', at: '2026-09-05T00:00:00Z' },
    { entity: 'a', value: { value: 'demo' }, at: '2026-09-08T00:00:00Z' },
    { entity: 'b', value: 'discovery', at: '2026-09-09T00:00:00Z' },
    { entity: 'b', value: null, at: '2026-09-10T00:00:00Z' },
  ]);
  assert.deepEqual(entries.map((e) => `${e.entity}:${e.stage}`), ['a:discovery', 'a:demo', 'b:discovery']);
});

test('ties in a ranking fall back to the funnel order, never the alphabet', () => {
  // Two deals walking the team's own ladder, in their CRM's names.
  const walk = (entity, stages) => stages.map((stage, i) => ({ entity, value: stage, at: `2026-08-0${i + 1}T00:00:00Z` }));
  const ranks = stageRanks(stageEntries([
    ...walk('d1', ['Appointment Scheduled', 'Qualified To Buy', 'Contract Sent']),
    ...walk('d2', ['Appointment Scheduled', 'Qualified To Buy']),
  ]));
  assert.equal(ranks.get('Appointment Scheduled'), 0);
  assert.equal(ranks.get('Contract Sent'), 2);

  const s = snapshot(
    [{ stage: 'Contract Sent' }, { stage: 'Appointment Scheduled' }, { stage: 'Qualified To Buy' }],
    undefined,
    (k) => ranks.get(k),
  );
  assert.deepEqual(s.rows.map((r) => r.label), ['Appointment Scheduled', 'Qualified To Buy', 'Contract Sent']);
});

test('snapshot ranks stages and has no previous window', () => {
  const s = snapshot([
    { stage: 'Demo', value_usd: 10000 }, { stage: 'Demo', value_usd: 5000 }, { stage: 'Discovery' },
  ]);
  assert.deepEqual(s.rows.map((r) => [r.label, r.value]), [['Demo', 2], ['Discovery', 1]]);
  assert.equal(s.value_usd_total, 15000);
  assert.equal(s.previous_total, null);
});

test('the request is normalised, and every change is said out loud', () => {
  assert.equal(resolveRequest({ measure: 'nope' }).error, 'unknown_measure');
  const r = resolveRequest({ measure: 'touches' });
  assert.deepEqual([r.days, r.by, r.channel], [7, 'day', null]);
  const bad = resolveRequest({ measure: 'deals_closed', group_by: 'channel' });
  assert.equal(bad.by, 'outcome');
  assert.equal(bad.notes.length, 1);
  const long = resolveRequest({ measure: 'touches', since_days: 180, group_by: 'day' });
  assert.equal(long.by, 'week', 'too many days for columns');
  assert.equal(resolveRequest({ measure: 'touches', since_days: 9999 }).days, 365);
  assert.equal(resolveRequest({ measure: 'touches', channel: 'meeting' }).channel, 'meeting');
});
