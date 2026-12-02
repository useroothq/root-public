// "Save to a dashboard" (GET-1376): a workflow's live dashboard in Artifacts, made once from a built-in
// layout over the table it fills, then left to read live.
//
// Run: pnpm --filter @useroothq/core build && node --test packages/core/test/workflowDashboards.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dashboardFor, runSaveDashboardStep } from '../dist/services/workflowDashboards.mjs';
import { runStepsForTest as runSteps } from '../dist/services/automationRun.mjs';

test('the built-in layouts read live through the bridge and type no numbers', () => {
  const wl = dashboardFor({ template: 'win_loss' });
  assert.equal(wl.title, 'Win/loss');
  assert.deepEqual(wl.data_sources, ['win_loss']);
  assert.match(wl.html, /ownable\.aggregate\(T, \{ group_by: "won_lost"/);
  assert.match(wl.html, /agrees_with_crm/);
  assert.ok(!/\d{2,}%/.test(wl.html), 'no typed percentages');
  assert.deepEqual(dashboardFor({ template: 'pipeline' }).data_sources, ['deal']);
  assert.deepEqual(dashboardFor({ table: 'Quiet deals', group_by: 'owner' }).data_sources, ['quiet_deal']);
  assert.equal(dashboardFor({ template: 'nope' }).error, 'dashboard_template_unknown');
});

function db(existing = []) {
  const inserted = [];
  return {
    inserted,
    from(table) {
      let row = null;
      const q = {
        select: () => q, eq: () => q, limit: () => q,
        insert: (r) => { row = { id: 'dash-1', version: 1, ...r }; inserted.push({ table, row }); return q; },
        single: async () => ({ data: row, error: null }),
        then: (ok, bad) => Promise.resolve({ data: table === 'dashboards' && !row ? existing : [], error: null }).then(ok, bad),
      };
      return q;
    },
  };
}

test('made once, shared when the workflow is, kept after; a test only says what it would make', async () => {
  const automation = { id: 'wf1', name: 'Quarterly win/loss', user_id: 'u1', visibility: 'shared' };
  const s = { id: 'dash', type: 'save_dashboard', config: { template: 'win_loss' } };
  const fresh = db();
  const made = await runSaveDashboardStep(s, { supabase: fresh, workspaceId: 'ws1', automation, ctx: {} });
  assert.equal(made.detail, 'Made the Win/loss dashboard');
  assert.equal(made.extra.dashboard_id, 'dash-1');
  const row = fresh.inserted[0].row;
  assert.equal(row.visibility, 'workspace');
  assert.equal(row.created_by, 'u1');
  assert.equal(row.kind, 'dashboard');
  assert.deepEqual(row.data_sources, ['win_loss']);
  assert.equal(made.vars['steps.dash.dashboard_id'], 'dash-1');

  const kept = await runSaveDashboardStep(s, { supabase: db([{ id: 'dash-9', title: 'Win/loss' }]), workspaceId: 'ws1', automation, ctx: {} });
  assert.equal(kept.detail, 'Win/loss is live');
  assert.equal(kept.extra.dashboard_id, 'dash-9');

  const test_ = await runSaveDashboardStep(s, { supabase: db(), workspaceId: 'ws1', automation, ctx: { test: true } });
  assert.equal(test_.held, true);
  assert.match(test_.detail, /Would make the Win\/loss dashboard/);
});

test('in a run, the step logs the dashboard for the Output panel', async () => {
  const r = await runSteps({ id: 'wf1', name: 'W', user_id: 'u1', visibility: 'personal', steps: [{ id: 'd', type: 'save_dashboard', config: { template: 'pipeline' } }] }, null,
    { stage: 'scheduled', ctx: { supabase: db(), workspaceId: 'ws1', runId: 'run1', writeAllInLoop: true } });
  assert.deepEqual(r.log.map(l => [l.type, l.status, l.detail, l.dashboard_id]), [['save_dashboard', 'ok', 'Made the Pipeline dashboard', 'dash-1']]);
});
