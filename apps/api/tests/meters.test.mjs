// The two meters read from the database (GET-1446): usage from llm_usage at 5x, data credits from
// data_credit_usage, top-ups from credit_grants, the level's allowance from the catalogue, and the
// two gates that pause only their own meter.
process.env.STRIPE_SECRET_KEY = 'sk_test_meters';
delete process.env.SELF_HOSTED;
delete process.env.BILLING_ENABLED;

import { test, beforeEach, afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import {
  computeTeamMeters, requireUsage, requireDataCredits, spendDataCredits, billingStateBody, dailyBody,
  forgetTeamMeters, parseDays,
} from '../src/lib/meters.mjs';

// A small chainable stand-in for the supabase client: the filters meters.mjs uses, nothing else.
function fakeDb(tables, { rpcError = true } = {}) {
  const query = (name) => {
    const filters = [];
    let rangeFrom = 0; let rangeTo = Infinity; let pending = null;
    const rows = () => (tables[name] ?? []).filter((r) => filters.every((f) => f(r)));
    const q = {
      select() { return q; },
      eq(c, v) { filters.push((r) => String(r[c]) === String(v)); return q; },
      in(c, vs) { filters.push((r) => vs.map(String).includes(String(r[c]))); return q; },
      gte(c, v) { filters.push((r) => r[c] != null && String(r[c]) >= String(v)); return q; },
      gt(c, v) { filters.push((r) => r[c] != null && String(r[c]) > String(v)); return q; },
      not(c, op, v) { if (op === 'is' && v === null) filters.push((r) => r[c] != null); return q; },
      or(expr) {
        // Only the shape meters.mjs sends: `expires_at.is.null,expires_at.gt.<iso>`.
        const m = /^(\w+)\.is\.null,\1\.gt\.(.+)$/.exec(expr);
        if (m) filters.push((r) => r[m[1]] == null || String(r[m[1]]) > m[2]);
        return q;
      },
      order() { return q; },
      range(a, b) { rangeFrom = a; rangeTo = b; return q; },
      limit() { return q; },
      maybeSingle() { const r = rows(); return Promise.resolve({ data: r[0] ?? null, error: null }); },
      insert(row) {
        const list = (tables[name] ??= []);
        if (row.ref && list.some((r) => r.workspace_id === row.workspace_id && r.ref === row.ref)) {
          pending = { data: null, error: { code: '23505', message: 'duplicate' } };
        } else { list.push({ occurred_at: new Date().toISOString(), ...row }); pending = { data: null, error: null }; }
        return q;
      },
      then(res, rej) {
        const out = pending ?? { data: rows().slice(rangeFrom, rangeTo + 1), error: null };
        return Promise.resolve(out).then(res, rej);
      },
    };
    return q;
  };
  return {
    from: query,
    rpc: () => ({ range: async () => (rpcError ? { data: null, error: { message: 'function does not exist' } } : { data: [], error: null }) }),
  };
}

const NOW = Date.parse('2026-11-20T12:00:00Z');
const TEAM = 'team-1';
const WS = 'ws-1';

function baseTables({ planId = 'level_1', sub = {} } = {}) {
  return {
    workspaces: [{ id: WS, team_id: TEAM, reading: null }],
    subscriptions: [{
      team_id: TEAM, plan_id: planId, status: 'active', stripe_subscription_id: 'sub_1', is_comp: false,
      current_period_start: '2026-11-01T00:00:00Z', current_period_end: '2026-12-01T00:00:00Z', created_at: '2026-11-01T00:00:00Z', ...sub,
    }],
    llm_usage: [],
    data_credit_usage: [],
    credit_grants: [],
    own_model_runners: [],
  };
}

// The fixtures' billing period is November 2026. The gates and the alert read the clock themselves,
// so without this they went quiet the day the period ended (GET-1494): the clock is held at NOW.
beforeEach(() => { forgetTeamMeters(); mock.timers.enable({ apis: ['Date'], now: NOW }); });
afterEach(() => mock.timers.reset());

test('usage is llm_usage cost at 5x against the level allowance', async () => {
  const t = baseTables();
  t.llm_usage.push(
    { workspace_id: WS, feature: 'meeting-signals-extract', request_id: null, model: 'kimi-k2', cost_usd: 1, occurred_at: '2026-11-05T10:00:00Z' },
    { workspace_id: WS, feature: 'automation-handoff', request_id: 'automation-run:x:step:1', model: 'kimi-k2', cost_usd: 0.4, occurred_at: '2026-11-06T10:00:00Z' },
    // A run on the person's own subscription: zero, whatever it says.
    { workspace_id: WS, feature: 'meeting-signals-extract', request_id: null, model: 'own-model', cost_usd: 0, occurred_at: '2026-11-07T10:00:00Z' },
    // Telemetry is never the customer's.
    { workspace_id: WS, feature: 'home-agent-classify', request_id: null, model: 'claude-haiku', cost_usd: 0.5, occurred_at: '2026-11-07T10:00:00Z' },
  );
  const m = await computeTeamMeters(fakeDb(t), TEAM, { now: NOW });
  assert.equal(m.usage.included, 20);
  assert.equal(m.usage.used, 7);
  assert.equal(m.usage.remaining, 13);
  assert.equal(m.usage.paused, false);
  assert.equal(m.usage.byCategory.reading, 5);
  assert.equal(m.usage.byCategory.workflows, 2);
  assert.equal(m.credits.included, 3000); // level 1, since GET-1488
});

test('running out of usage pauses usage only: the credit gate stays open', async () => {
  const t = baseTables();
  t.llm_usage.push({ workspace_id: WS, feature: 'meeting-signals-extract', request_id: null, model: 'kimi-k2', cost_usd: 4.5, occurred_at: '2026-11-05T10:00:00Z' });
  const db = fakeDb(t);
  const u = await requireUsage(db, WS);
  assert.equal(u.ok, false);
  assert.equal(u.status, 402);
  assert.equal(u.body.error, 'usage_paused');
  assert.equal(u.body.meter, 'usage');
  assert.match(u.body.message, /MCP/);
  const c = await requireDataCredits(db, WS, 10);
  assert.equal(c.ok, true);
});

test('running out of credits pauses credits only: the usage gate stays open', async () => {
  const t = baseTables();
  t.data_credit_usage.push({ workspace_id: WS, team_id: TEAM, category: 'enrichment', credits: 2995, reason: 'work_email', occurred_at: '2026-11-05T10:00:00Z' });
  const db = fakeDb(t);
  const c = await requireDataCredits(db, WS, 10);
  assert.equal(c.ok, false);
  assert.equal(c.body.error, 'credits_paused');
  assert.equal(c.body.credits.remaining, 5);
  assert.equal((await requireUsage(db, WS)).ok, true);
});

test('a top-up in credit_grants adds to its meter and reopens it', async () => {
  const t = baseTables();
  t.llm_usage.push({ workspace_id: WS, feature: 'meeting-signals-extract', request_id: null, model: 'kimi-k2', cost_usd: 4.5, occurred_at: '2026-11-05T10:00:00Z' });
  t.credit_grants.push({ team_id: TEAM, meter: 'usage', amount: 10, kind: 'usage_topup', created_at: '2026-11-10T00:00:00Z', expires_at: '2027-01-01T00:00:00Z' });
  // An old-meter row (meter null) is history and is never read.
  t.credit_grants.push({ team_id: TEAM, meter: null, amount: null, credits: 2000, kind: 'base', created_at: '2026-11-01T00:00:00Z' });
  const m = await computeTeamMeters(fakeDb(t), TEAM, { now: NOW });
  assert.equal(m.usage.topup, 10);
  assert.equal(m.usage.used, 22.5);
  // 20 included spent by Nov 5 (2.5 absorbed), the 10 bought on Nov 10 is whole.
  assert.equal(m.usage.remaining, 10);
  assert.equal(m.usage.paused, false);
  assert.equal(m.credits.topup, 0);
});

test('last month\'s unused allowance rolls over one month', async () => {
  const t = baseTables({ sub: { current_period_start: '2026-11-01T00:00:00Z', created_at: '2026-10-01T00:00:00Z' } });
  // October: $5 used of $20. November: nothing yet.
  t.llm_usage.push({ workspace_id: WS, feature: 'meeting-signals-extract', request_id: null, model: 'kimi-k2', cost_usd: 1, occurred_at: '2026-10-10T10:00:00Z' });
  const m = await computeTeamMeters(fakeDb(t), TEAM, { now: NOW });
  assert.equal(m.usage.used, 0);
  assert.equal(m.usage.remaining, 35);
  assert.equal(m.usage.expiresAt.slice(0, 10), '2026-12-01');
});

test('the trial is half of level 1 and ends with the trial', async () => {
  const t = baseTables({ planId: 'trial', sub: { status: 'trialing', stripe_subscription_id: null, trial_ends_at: '2026-11-24T00:00:00Z', current_period_start: null } });
  const m = await computeTeamMeters(fakeDb(t), TEAM, { now: NOW });
  assert.equal(m.resolved.kind, 'trial');
  assert.equal(m.usage.remaining, 10);
  assert.equal(m.credits.remaining, 1000);
  const after = await computeTeamMeters(fakeDb(t), TEAM, { now: Date.parse('2026-11-25T00:00:00Z') });
  assert.equal(after.usage.paused, true);
  forgetTeamMeters();
  const gate = await requireUsage(fakeDb(t), WS, { meters: async () => after });
  assert.equal(gate.body.error, 'trial_ended');
});

test('no plan: both meters paused, the gates say why', async () => {
  const t = baseTables();
  t.subscriptions = [];
  const m = await computeTeamMeters(fakeDb(t), TEAM, { now: NOW });
  assert.equal(m.usage.paused, true);
  assert.equal(m.credits.paused, true);
  const gate = await requireUsage(fakeDb(t), WS, { meters: async () => m });
  assert.equal(gate.body.error, 'no_plan');
});

test('Enterprise and billing off are unlimited and never pause', async () => {
  const t = baseTables({ planId: 'enterprise' });
  t.llm_usage.push({ workspace_id: WS, feature: 'x', request_id: null, model: 'kimi-k2', cost_usd: 1000, occurred_at: '2026-11-05T10:00:00Z' });
  const m = await computeTeamMeters(fakeDb(t), TEAM, { now: NOW });
  assert.equal(m.usage.paused, false);
  assert.equal(m.usage.remaining, null);
  const saved = process.env.STRIPE_SECRET_KEY;
  delete process.env.STRIPE_SECRET_KEY;
  try {
    const off = await computeTeamMeters(fakeDb(baseTables()), TEAM, { now: NOW });
    assert.equal(off.unlimited, true);
    assert.equal(off.usage.paused, false);
  } finally { process.env.STRIPE_SECRET_KEY = saved; }
});

test('billing off still shows the level and balances, and nothing pauses (GET-1449)', async () => {
  const t = baseTables();
  t.llm_usage.push({ workspace_id: WS, feature: 'x', request_id: null, model: 'kimi-k2', cost_usd: 1000, occurred_at: '2026-11-05T10:00:00Z' });
  const saved = process.env.STRIPE_SECRET_KEY;
  delete process.env.STRIPE_SECRET_KEY;
  try {
    const m = await computeTeamMeters(fakeDb(t), TEAM, { now: NOW });
    assert.equal(m.unlimited, true, 'nothing is enforced');
    assert.equal(m.usage.included, 20, 'level 1 still shows its $20');
    const body = billingStateBody(m, { levels: true });
    assert.equal(body.unlimited, false, 'the balances are not "Unlimited"');
    assert.equal(body.enforced, false);
    assert.equal(body.usage.includedUsd, 20);
    assert.equal(body.usage.paused, false, 'spent past the allowance, but not paused');
    assert.equal(body.levels.length > 5, true);
    assert.equal((await requireUsage(fakeDb(t), WS, { meters: async () => m })).ok, true);
  } finally { process.env.STRIPE_SECRET_KEY = saved; }
});

test('the gates fail open when the count errors', async () => {
  const boom = async () => { throw new Error('db down'); };
  assert.equal((await requireUsage(null, WS, { meters: boom })).ok, true);
  assert.equal((await requireDataCredits(null, WS, 75, { meters: boom })).ok, true);
});

test('spendDataCredits records once per ref', async () => {
  const t = baseTables();
  const db = fakeDb(t);
  assert.equal((await spendDataCredits(db, { workspaceId: WS, category: 'signals', credits: 10, reason: 'account_signals', ref: 'signals:e1:2026-11' })).ok, true);
  const again = await spendDataCredits(db, { workspaceId: WS, category: 'signals', credits: 10, reason: 'account_signals', ref: 'signals:e1:2026-11' });
  assert.equal(again.duplicate, true);
  assert.equal(t.data_credit_usage.length, 1);
  assert.equal(t.data_credit_usage[0].team_id, TEAM);
  assert.equal((await spendDataCredits(db, { workspaceId: WS, category: 'nope', credits: 10 })).ok, false);
});

test('GET /api/billing/state body is the contract', async () => {
  const t = baseTables();
  const m = await computeTeamMeters(fakeDb(t), TEAM, { now: NOW });
  const body = billingStateBody(m, { aiSource: 'subscription', portalAvailable: true });
  assert.deepEqual(Object.keys(body).filter((k) => k !== 'unlimited' && k !== 'enforced').sort(),
    ['aiSource', 'credits', 'level', 'levels', 'period', 'portalAvailable', 'trial', 'usage'].sort());
  assert.deepEqual(body.level, { id: 'level_1', name: 'Level 1', priceUsd: 79, includedUsageUsd: 20, includedCredits: 3000 });
  assert.equal(body.trial, null);
  assert.deepEqual(Object.keys(body.period), ['start', 'end']);
  assert.deepEqual(Object.keys(body.usage), ['includedUsd', 'topupUsd', 'usedUsd', 'remainingUsd', 'expiresAt', 'paused', 'byCategory']);
  assert.deepEqual(Object.keys(body.usage.byCategory), ['reading', 'backfill', 'workflows', 'brain', 'signals']);
  assert.deepEqual(Object.keys(body.credits), ['included', 'topup', 'used', 'remaining', 'expiresAt', 'paused', 'byCategory']);
  assert.deepEqual(Object.keys(body.credits.byCategory), ['enrichment', 'signals', 'research']);
  assert.equal(body.aiSource, 'subscription');
  assert.equal(body.portalAvailable, true);
  assert.ok(body.levels.length >= 6);
  assert.deepEqual(Object.keys(body.levels[0]), ['id', 'name', 'priceUsd', 'includedUsageUsd', 'includedCredits']);
});

test('GET /api/usage/daily body: every day, usage dollars and credits', async () => {
  const t = baseTables();
  t.llm_usage.push({ workspace_id: WS, feature: 'meeting-signals-extract', request_id: null, model: 'kimi-k2', cost_usd: 0.2, occurred_at: '2026-11-19T10:00:00Z' });
  t.data_credit_usage.push({ workspace_id: WS, team_id: TEAM, category: 'enrichment', credits: 75, reason: 'phone', occurred_at: '2026-11-20T10:00:00Z' });
  const m = await computeTeamMeters(fakeDb(t), TEAM, { now: NOW, historyDays: 3 });
  const { days } = dailyBody(m, 3, NOW);
  assert.deepEqual(days, [
    { date: '2026-11-18', usageUsd: 0, credits: 0 },
    { date: '2026-11-19', usageUsd: 1, credits: 0 },
    { date: '2026-11-20', usageUsd: 0, credits: 75 },
  ]);
  assert.equal(parseDays(undefined), 30);
  assert.equal(parseDays('91'), null);
});

test('the usage_low alert reads included, top-ups, used and the period, in dollars', async () => {
  const { teamUsageForAlert } = await import('../src/lib/meters.mjs');
  const t = baseTables();
  t.llm_usage.push({ workspace_id: WS, feature: 'meeting-signals-extract', request_id: null, model: 'kimi-k2', cost_usd: 3.2, occurred_at: '2026-11-05T10:00:00Z' });
  t.credit_grants.push({ team_id: TEAM, meter: 'usage', amount: 10, kind: 'usage_topup', created_at: '2026-11-03T00:00:00Z', expires_at: '2027-01-01T00:00:00Z' });
  const u = await teamUsageForAlert(fakeDb(t), TEAM, t.subscriptions[0]);
  assert.deepEqual(Object.keys(u), ['includedUsd', 'topupUsd', 'usedUsd', 'periodStart']);
  assert.equal(u.includedUsd, 20);
  assert.equal(u.topupUsd, 10);
  assert.equal(u.usedUsd, 16);
});

test('a trial that converted counts the level from the trial\'s end, not its start', async () => {
  const t = baseTables({ sub: { created_at: '2026-10-25T00:00:00Z', trial_ends_at: '2026-11-01T00:00:00Z', current_period_start: '2026-11-01T00:00:00Z' } });
  const m = await computeTeamMeters(fakeDb(t), TEAM, { now: NOW });
  assert.equal(m.usage.remaining, 20, 'one month of level 1, no October grant rolled over');
});

test('a grant by hand with no expiry counts and never expires', async () => {
  const t = baseTables();
  t.credit_grants.push({ team_id: TEAM, meter: 'credits', amount: 500, kind: 'grant', created_at: '2026-11-02T00:00:00Z', expires_at: null });
  const m = await computeTeamMeters(fakeDb(t), TEAM, { now: NOW });
  assert.equal(m.credits.remaining, 3500);
});

test('the daily usage rpc is read page by page', async () => {
  const t = baseTables();
  const pages = [];
  const db = fakeDb(t);
  db.rpc = () => ({ range: async (a, b) => { pages.push([a, b]); return { data: a === 0 ? Array.from({ length: 1000 }, () => ({ day: '2026-11-05', feature: 'x', request_kind: null, model: 'm', cost_usd: 0.001 })) : [{ day: '2026-11-06', feature: 'x', request_kind: null, model: 'm', cost_usd: 1 }], error: null }; } });
  const m = await computeTeamMeters(db, TEAM, { now: NOW });
  assert.deepEqual(pages, [[0, 999], [1000, 1999]]);
  assert.equal(m.usage.used, 10);
});
