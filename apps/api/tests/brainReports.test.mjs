// A skill's result kept as a dated report in the GTM Brain (GET-1895).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { reportFile, REPORT_KINDS } from '../src/lib/brainReports.mjs';
import { gtmBrain } from '@useroothq/core';

const NOW = new Date('2026-12-09T15:00:00Z');

test('a report lands in its kind folder, dated, with its title as front matter', () => {
  const f = reportFile({ kind: 'pipeline-risk', title: 'Pipeline risk review: 13 quiet deals', text: '## Quiet deals\n\n- Orlean Cloud' }, NOW);
  assert.equal(f.path, 'brain/reports/pipeline-risk/2026-12-09-pipeline-risk-review-13-quiet-deals.md');
  assert.match(f.text, /^---\ntitle: "Pipeline risk review: 13 quiet deals"\nkind: pipeline-risk\ndate: 2026-12-09\n---\n\n## Quiet deals/);
  assert.ok(gtmBrain.isBrainPath(f.path));
  assert.equal(gtmBrain.folderKeyOf(f.path), 'reports');
});

test('a given day is used; a bad one falls back to today', () => {
  assert.match(reportFile({ kind: 'forecast', title: 'Q4', text: 'x', day: '2026-12-01' }, NOW).path, /forecasts\/2026-12-01-q4\.md$/);
  assert.match(reportFile({ kind: 'forecast', title: 'Q4', text: 'x', day: 'soon' }, NOW).path, /forecasts\/2026-12-09-q4\.md$/);
});

test('an unknown kind or an empty report is refused', () => {
  assert.equal(reportFile({ kind: 'dashboard', title: 't', text: 'x' }).error, 'invalid_kind');
  assert.equal(reportFile({ kind: 'win-loss', title: ' ', text: 'x' }).error, 'title_and_text_required');
  assert.equal(reportFile({ kind: 'win-loss', title: 't', text: '' }).error, 'title_and_text_required');
});

test('the MCP brain tool offers exactly these kinds', () => {
  const src = readFileSync(new URL('../../mcp/src/server.js', import.meta.url), 'utf8');
  const m = src.match(/kind: z\.enum\((\[[^\]]*"pipeline-review"[^\]]*\])\)/);
  assert.ok(m);
  assert.deepEqual(JSON.parse(m[1]), Object.keys(REPORT_KINDS));
});
