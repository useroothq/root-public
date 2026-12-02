// GET-1660: GET /v2/metrics/definitions, the semantic layer read. Every number's meaning in this
// workspace, the settings behind it, and whether the team has written its own Metrics file.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readDefinitions } from '../src/routes/v2/metrics.mjs';

const db = (row) => ({
  from: () => {
    const q = { select: () => q, eq: () => q, limit: () => q, maybeSingle: async () => ({ data: row }) };
    return q;
  },
});

test('no Metrics file: the defaults, and the template to propose', async () => {
  const r = await readDefinitions(db(null), 'w1');
  assert.equal(r.settings.no_decision_counts_as_loss, true);
  assert.equal(r.settings_file.exists, false);
  assert.match(r.settings_file.template, /no_decision_counts_as_loss: true/);
  const wr = r.metrics.find(m => m.key === 'win_rate');
  assert.match(wr.definition, /no decision counts as one we did not win/);
  assert.ok(r.metrics.find(m => m.key === 'days_quiet'));
});

test('the workspace\'s own settings change the definitions it reads', async () => {
  const body = '---\nno_decision_counts_as_loss: false\n---\n# Metrics\n';
  const r = await readDefinitions(db({ id: 'f1', body }), 'w1');
  assert.equal(r.settings_file.exists, true);
  assert.equal(r.settings_file.template, undefined);
  assert.match(r.metrics.find(m => m.key === 'win_rate').definition, /left out/);
});
