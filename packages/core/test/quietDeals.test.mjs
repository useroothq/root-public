// GET-1826: one definition of a quiet deal. An open deal is quiet when nothing has happened on it for
// more than the workspace's quiet_after_days (brain/METRICS.md, default 21); a deal never touched counts
// from the day it opened. The audit, the reports, the deals list and the skills all read it here.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  METRICS, METRIC_SETTINGS_DEFAULTS, metricSettings, metricSettingsFromText, metricsBrainTemplate,
  daysQuiet, isQuietDeal, quietDeals, describeMetric,
} from '../src/metrics/index.mjs';

const NOW = Date.parse('2026-12-07T12:00:00Z');
const ago = (d) => new Date(NOW - d * 86_400_000).toISOString();

test('the setting: 21 by default, a whole number of days from 1 to 365, anything else the default', () => {
  assert.equal(METRIC_SETTINGS_DEFAULTS.quiet_after_days, 21);
  assert.equal(metricSettings(null).quiet_after_days, 21);
  assert.equal(metricSettings({ quiet_after_days: 45 }).quiet_after_days, 45);
  for (const bad of [0, -3, 400, 2.5, '30', null]) assert.equal(metricSettings({ quiet_after_days: bad }).quiet_after_days, 21, String(bad));
  assert.equal(metricSettingsFromText('---\ntitle: Metrics\nquiet_after_days: 60\n---\n').quiet_after_days, 60);
  assert.equal(metricSettingsFromText(metricsBrainTemplate()).quiet_after_days, 21, 'the template parses to the default');
  assert.match(metricsBrainTemplate(), /## quiet_after_days/);
});

test('days quiet run from the last activity, or from the day the deal opened when it has none', () => {
  assert.equal(Math.round(daysQuiet({ last_activity_at: ago(10), opened_at: ago(200) }, NOW)), 10);
  assert.equal(Math.round(daysQuiet({ last_activity_at: null, opened_at: ago(40) }, NOW)), 40);
  assert.equal(daysQuiet({}, NOW), null, 'neither date: unknown, never zero');
});

test('quiet is more than the threshold; a never-touched deal is quiet once it is older than it', () => {
  assert.equal(isQuietDeal({ last_activity_at: ago(21) }, null, NOW), false, 'exactly 21 days is not over 21');
  assert.equal(isQuietDeal({ last_activity_at: ago(22) }, null, NOW), true);
  assert.equal(isQuietDeal({ opened_at: ago(30) }, null, NOW), true, 'never touched, opened 30 days ago');
  assert.equal(isQuietDeal({ opened_at: ago(5) }, null, NOW), false, 'never touched, but only 5 days old');
  assert.equal(isQuietDeal({ last_activity_at: ago(40) }, { quiet_after_days: 60 }, NOW), false, 'a team on long cycles');
  assert.equal(isQuietDeal({}, null, NOW), false, 'unknown is not quiet');
});

test('the measure: count, of, threshold and its definition with the setting filled in', () => {
  const r = quietDeals([{ last_activity_at: ago(3) }, { last_activity_at: ago(50) }, { opened_at: ago(90) }, {}], { quiet_after_days: 30 }, NOW);
  assert.deepEqual([r.count, r.of, r.threshold_days], [2, 3, 30]);
  assert.match(r.definition, /more than 30 days/);
  assert.equal(METRICS.quiet_deals.compute, 'quietDeals');
  assert.match(describeMetric('quiet_deals', { quiet_after_days: 45 }), /45 days/);
});
