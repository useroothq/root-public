// GET-1665: the revenue report, CRM coverage, win/loss, customer success and window metrics are
// reads an agent can reach over /v2 and MCP, not only the retired in-app agent. In-memory builders
// only: no database.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readReport, REPORT_KINDS } from '../src/routes/v2/report.mjs';

const VIEWER = { userId: 'u1', emails: new Set() };

function stubs(overrides = {}) {
  const calls = [];
  const rec = (name, out) => async (...args) => { calls.push([name, ...args]); return typeof out === 'function' ? out(...args) : out; };
  return {
    calls,
    builders: {
      revenue: rec('revenue', { supports: { headline: true }, headline: { closed_won_usd: 1000 } }),
      crm_coverage: rec('crm_coverage', { supports: {}, conversations_not_in_crm: { n: 3 } }),
      win_loss: rec('win_loss', { supports: { report: false } }),
      customer_success: rec('customer_success', { at_risk: [] }),
      metric: rec('metric', { measure: 'touches', rows: [] }),
      ...overrides,
    },
  };
}

const ctx = (s) => ({ supabase: {}, workspaceId: 'ws', viewer: VIEWER, builders: s.builders, now: Date.parse('2026-12-01T09:00:00Z') });

test('the kinds are the ones an agent can ask for', () => {
  assert.deepEqual([...REPORT_KINDS].sort(), ['audit', 'capacity', 'complaints', 'coverage', 'crm_coverage', 'customer_success', 'forecast', 'metric', 'revenue', 'roadmap', 'win_loss']);
});

test('an unknown kind is refused with the valid list, not a 500', async () => {
  const s = stubs();
  const r = await readReport('forecastz', {}, ctx(s));
  assert.equal(r.status, 400);
  assert.equal(r.body.error, 'unknown_report');
  assert.deepEqual(r.body.valid.sort(), [...REPORT_KINDS].sort());
  assert.equal(s.calls.length, 0);
});

test('every answer says what it is, when it was computed and with which window', async () => {
  const s = stubs();
  const r = await readReport('revenue', { months: '3' }, ctx(s));
  assert.equal(r.status, 200);
  assert.equal(r.body.kind, 'revenue');
  assert.equal(r.body.as_of, '2026-12-01T09:00:00.000Z');
  assert.deepEqual(r.body.params, { months: 3 });
  assert.equal(r.body.headline.closed_won_usd, 1000);
});

test('windows are clamped: months 1..36, since_days 1..365', async () => {
  const s = stubs();
  await readReport('revenue', { months: '99' }, ctx(s));
  await readReport('win_loss', { months: '0' }, ctx(s));
  await readReport('crm_coverage', { since_days: '5000' }, ctx(s));
  assert.equal(s.calls[0][3].months, 36);
  assert.equal(s.calls[1][3].months, 6, '0 is not a window; the default applies');
  assert.equal(s.calls[2][3].sinceDays, 365);
});

test('a workspace with no pipeline history gets an honest answer, not a shape full of nulls', async () => {
  const s = stubs({ revenue: async () => ({ supports: { headline: false } }) });
  const r = await readReport('revenue', {}, ctx(s));
  assert.equal(r.status, 200);
  assert.equal(r.body.ok, false);
  assert.equal(r.body.error, 'no_pipeline_history');
  assert.match(r.body.detail, /Connect a CRM/);
});

test('reports that quote conversations read as the caller, so message privacy holds', async () => {
  const s = stubs();
  await readReport('crm_coverage', {}, ctx(s));
  await readReport('win_loss', {}, ctx(s));
  assert.equal(s.calls[0][3].viewer, VIEWER);
  assert.equal(s.calls[1][3].viewer, VIEWER);
});

test('metric passes measure, window, grouping and channel through, in the caller timezone', async () => {
  const s = stubs();
  const r = await readReport('metric', { measure: 'stage_moves', since_days: '14', group_by: 'week', channel: 'email', timezone: 'Europe/Berlin' }, ctx(s));
  assert.equal(r.status, 200);
  const [, , , input, opts] = s.calls[0];
  assert.deepEqual(input, { measure: 'stage_moves', since_days: 14, group_by: 'week', channel: 'email' });
  assert.equal(opts.timezone, 'Europe/Berlin');
});

test('metric without a measure is refused with the list of measures', async () => {
  const s = stubs();
  const r = await readReport('metric', {}, ctx(s));
  assert.equal(r.status, 400);
  assert.equal(r.body.error, 'measure_required');
  assert.ok(r.body.valid.includes('touches'));
});

// GET-1837: top complaints, counted by distinct customer, this quarter by default.
test('complaints reads as the caller, this quarter unless a window is named', async () => {
  const s = stubs({ complaints: async (...args) => { s.calls.push(['complaints', ...args]); return { period: { label: args[2].since }, complaints: [] }; } });
  const r = await readReport('complaints', {}, ctx(s));
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.params, { since: 'quarter' });
  assert.equal(s.calls[0][3].viewer, VIEWER);
  await readReport('complaints', { since: 'month' }, ctx(s));
  assert.equal(s.calls[1][3].since, 'month');
  await readReport('complaints', { since: 'drop table' }, ctx(s));
  assert.equal(s.calls[2][3].since, 'quarter', 'an unreadable window falls back to the quarter');
  await readReport('complaints', { since: '2026-10-01' }, ctx(s));
  assert.equal(s.calls[3][3].since, '2026-10-01');
});
