import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildHeatmap,
  buildThemeTimeline,
  classifyObservationChannel,
  computeStreak,
} from '../src/routes/api/insights.mjs';

test('classifyObservationChannel separates calls and emails', () => {
  assert.equal(classifyObservationChannel('interaction.meeting_held', 'granola'), 'call');
  assert.equal(classifyObservationChannel('interaction.call', 'zoom'), 'call');
  assert.equal(classifyObservationChannel('interaction.email_sent', 'gmail_oauth'), 'email');
  assert.equal(classifyObservationChannel('interaction.note', 'slack'), null);
});

test('computeStreak computes current and longest active day streaks', () => {
  const now = new Date('2026-12-29T12:00:00Z');
  const active = new Set([
    '2026-12-10', '2026-12-11', '2026-12-12', '2026-12-13', '2026-12-14',
    '2026-12-27', '2026-12-28', '2026-12-29',
  ]);
  assert.deepEqual(computeStreak(active, now), { current: 3, longest: 5 });

  // Streak still counts when today has no activity yet if yesterday did.
  const withoutToday = new Set(['2026-12-27', '2026-12-28']);
  assert.deepEqual(computeStreak(withoutToday, now), { current: 2, longest: 2 });
});

test('buildHeatmap builds a 16-week Sunday-aligned grid with totals', () => {
  const now = new Date('2026-12-29T12:00:00Z');
  const byDay = new Map([
    ['2026-12-29', { calls: 2, emails: 5, facts: 12 }],
    ['2026-12-28', { calls: 1, emails: 0, facts: 3 }],
  ]);
  const grid = buildHeatmap({ byDay, nowDate: now, offsetWindows: 0, weeks: 16 });
  assert.equal(grid.days.length, 112);
  assert.equal(grid.canGoForward, false);
  assert.equal(grid.totals.calls, 3);
  assert.equal(grid.totals.emails, 5);
  assert.equal(grid.totals.facts, 15);
  assert.equal(grid.totals.activeDays, 2);
  const todayCell = grid.days.find((d) => d.isToday);
  assert.equal(todayCell?.date, '2026-12-29');
  assert.equal(todayCell?.total, 19);
});

test('buildThemeTimeline ranks top themes, builds weekly series and category drill-down', () => {
  const now = new Date('2026-12-29T12:00:00Z');
  const themes = [
    { id: 't1', name: 'Pricing structure', description: 'Questions about seat pricing.' },
    { id: 't2', name: 'Setup speed', description: 'Onboarding time.' },
  ];
  const claimsById = new Map([
    ['c1', { id: 'c1', entity_id: 'e1', valid_from: '2026-12-28T10:00:00Z', value: { category: 'objection', content: 'Seat pricing feels high.' } }],
    ['c2', { id: 'c2', entity_id: 'e2', valid_from: '2026-12-22T10:00:00Z', value: { category: 'pricing', content: 'Asked for annual discount.' } }],
    ['c3', { id: 'c3', entity_id: 'e1', valid_from: '2026-12-28T14:00:00Z', value: { category: 'pain', content: 'Setup took two weeks.' } }],
  ]);
  const links = [
    { claim_id: 'c1', theme_id: 't1', category: 'objection' },
    { claim_id: 'c2', theme_id: 't1', category: 'pricing' },
    { claim_id: 'c3', theme_id: 't2', category: 'pain' },
  ];
  const accountOf = new Map([['e1', 'a1'], ['e2', 'a2']]);
  const names = new Map([['a1', 'Acme'], ['a2', 'Northwind']]);

  const res = buildThemeTimeline({
    themes,
    links,
    claimsById,
    accountOf,
    names,
    hidden: new Set(),
    anonFacts: new Set(),
    weeks: 4,
    nowDate: now,
  });

  assert.equal(res.weeks.length, 4);
  assert.equal(res.weeks[3].label, 'This week');
  assert.equal(res.series.length, 2);
  assert.equal(res.series[0].id, 't1');
  assert.equal(res.series[0].totalFacts, 2);
  assert.equal(res.series[0].totalAccounts, 2);
  assert.equal(res.series[0].sharePct, 67);
  assert.equal(res.series[0].subSeries.length, 2);
  assert.equal(res.headline, 'Pricing structure came up most recently');
});
