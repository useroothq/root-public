// Win/loss on a real CRM (GET-1381):
//
//   - the team's CRM profile: detected from HubSpot's pipelines and deal properties, confirmed or
//     edited by the agent, then followed by the sync (stages, reason and competitor properties) and
//     by the memory step (which pipelines count)
//   - the history check: a deal whose account memory is shorter than the deal starts a history read
//     and waits ("Reading history") instead of being filed "Not enough evidence"
//   - per-item run progress: the deals the memory step found, each deal's reason, each saved row
//   - the model each job asks for: Sonnet for the reasons, Opus thinking hard for the report
//   - the living Win/loss table: one row per deal, updated in place, hand edits kept
//
// Run: pnpm --filter @useroothq/core build && node --test packages/core/test/winLossLiving.test.mjs

import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  detectCrmProfile, propertyKinds, cleanProfileEdit, mergeProfile, pipelineCounts, profileDealFacts, profileDealProperties, stageOutcomes, profileText,
} from '../dist/services/crmProfile.mjs';
import { applyProfileStages, buildStageIndex, hubspotPipelineToCrm, dealStatusFromStage } from '../dist/integrations/crm/index.js';
import { historyGap, historyReadOf, HISTORY_GRACE_DAYS } from '../dist/services/workflowHistory.mjs';
import { winLossModel, WIN_LOSS_MODELS, reasonResults, NO_EVIDENCE } from '../dist/services/winLoss.mjs';
import { evidenceWords } from '../dist/services/workflowMemory.mjs';
import { upsertKeyOf, upsertPlan, tableIndex, runSaveRowsStep, UPDATED_FIELD } from '../dist/services/saveRows.mjs';
import { runStepsForTest as runSteps, registerStepHandler, readMemory, rowIsStale } from '../dist/services/automationRun.mjs';
import { revPlayTemplateById } from '../dist/services/revPlayTemplates.mjs';

afterEach(() => { registerStepHandler('workflow_ai_source', undefined); registerStepHandler('record_write', undefined); });

/** A small Supabase stand-in: eq / in filter on columns a row has; everything else passes. */
function fakeDb(tables = {}) {
  const inserted = [];
  const updated = [];
  return {
    inserted, updated, tables,
    from(table) {
      let row = null;
      const filters = [];
      const rows = () => (tables[table] ?? []).filter(r => filters.every(f => f(r)));
      const q = {
        select: () => q, order: () => q, limit: () => q, or: () => q, like: () => q, not: () => q, range: () => q,
        eq: (k, v) => { filters.push(r => !(k in r) || r[k] === v); return q; },
        in: (k, vs) => { filters.push(r => !(k in r) || vs.includes(r[k])); return q; },
        is: () => q, lte: () => q, gte: () => q, lt: () => q, neq: () => q,
        update: (p) => { updated.push({ table, patch: p }); return q; },
        upsert: (r) => { inserted.push({ table, row: r, upsert: true }); return q; },
        delete: () => q,
        insert: (r) => { row = { id: `${table}-${inserted.length + 1}`, ...r }; inserted.push({ table, row }); (tables[table] ??= []).push(row); return q; },
        single: async () => ({ data: row ?? rows()[0] ?? null, error: null }),
        maybeSingle: async () => ({ data: row ?? rows()[0] ?? null, error: null }),
        then: (ok, bad) => Promise.resolve({ data: row ? [row] : rows(), error: null }).then(ok, bad),
      };
      return q;
    },
  };
}

// ── The CRM profile ──────────────────────────────────────────────────────────

const PIPELINES = [
  hubspotPipelineToCrm({ id: 'default', label: 'New business', displayOrder: 0, stages: [
    { id: 'appt', label: 'Discovery', displayOrder: 0, metadata: { isClosed: 'false', probability: '0.2' } },
    { id: 'closedwon', label: 'Closed won', displayOrder: 1, metadata: { isClosed: 'true', probability: '1.0' } },
    { id: 'closedlost', label: 'Closed lost', displayOrder: 2, metadata: { isClosed: 'true', probability: '0.0' } },
    { id: '777', label: 'Closed - no decision', displayOrder: 3, metadata: { isClosed: 'true', probability: '0.1' } },
  ] }),
  hubspotPipelineToCrm({ id: '555', label: 'Partners', displayOrder: 1, stages: [
    { id: '901', label: 'Signed', displayOrder: 0, metadata: { isClosed: 'true', probability: '1.0' } },
  ] }),
];
const DEAL_PROPS = [
  { name: 'closed_lost_reason', label: 'Closed lost reason', type: 'string', custom: false, calculated: false },
  { name: 'closed_won_reason', label: 'Closed won reason', type: 'string', custom: false, calculated: false },
  { name: 'why_we_lost', label: 'Why we lost', type: 'enumeration', custom: true, calculated: false, options: ['price', 'timing'] },
  { name: 'primary_competitor', label: 'Primary competitor', type: 'enumeration', custom: true, calculated: false },
  { name: 'churn_cause', label: 'Churn cause', type: 'string', custom: true, calculated: false },
  { name: 'hs_closed_lost_reason_calc', label: 'Lost reason (calculated)', type: 'string', custom: false, calculated: true },
  { name: 'dealname', label: 'Deal name', type: 'string', custom: false, calculated: false },
];

test('crm profile: pipelines and won/lost stages from HubSpot metadata, reason and competitor properties by name', () => {
  const p = detectCrmProfile({ pipelines: PIPELINES, dealProperties: DEAL_PROPS, now: '2026-11-16T00:00:00Z' });
  assert.deepEqual(p.pipelines.map(x => [x.id, x.counts]), [['default', true], ['555', true]]);
  assert.deepEqual(p.pipelines[0].stages.map(s => [s.label, s.outcome]),
    [['Discovery', 'open'], ['Closed won', 'won'], ['Closed lost', 'lost'], ['Closed - no decision', 'open']], 'from isClosed + probability, never the name');
  assert.deepEqual(p.properties.lost_reason, ['closed_lost_reason', 'why_we_lost'], 'the standard field first, then the team\'s own');
  assert.deepEqual(p.properties.won_reason, ['closed_won_reason']);
  assert.deepEqual(p.properties.competitor, ['primary_competitor']);
  assert.deepEqual(p.properties.churn_reason, ['churn_cause']);
  assert.deepEqual(propertyKinds(DEAL_PROPS[5]), [], 'a calculated field never counts');
  assert.deepEqual(propertyKinds(DEAL_PROPS[6]), []);
  assert.equal(p.all_properties.dealname, 'Deal name');
  assert.match(profileText({ profile: p, confirmed_at: null }), /Not confirmed yet/);
});

test('crm profile: the agent edits it against what the CRM has; a later sync keeps the edits and adds what is new', () => {
  const detected = detectCrmProfile({ pipelines: PIPELINES, dealProperties: DEAL_PROPS });
  const bad = cleanProfileEdit({ pipelines: [{ id: 'nope', counts: false }] }, detected);
  assert.match(bad.error, /No pipeline "nope"/);
  assert.match(cleanProfileEdit({ properties: { competitor: ['made_up'] } }, detected).error, /No deal property "made_up"/);
  assert.match(cleanProfileEdit({ pipelines: [{ id: 'default', counts: false }, { id: '555', counts: false }] }, detected).error, /At least one pipeline/);
  const { profile } = cleanProfileEdit({
    pipelines: [{ name: 'Partners', counts: false }, { id: 'default', stages: [{ label: 'Closed - no decision', outcome: 'lost' }] }],
    properties: { competitor: ['primary_competitor', 'dealname'] },
  }, detected);
  assert.equal(pipelineCounts(profile, '555'), false);
  assert.equal(pipelineCounts(profile, 'default'), true);
  assert.equal(pipelineCounts(profile, 'brand-new'), true, 'a pipeline the profile has not seen counts');
  assert.equal(stageOutcomes(profile).get('777').outcome, 'lost');
  // The next sync finds a new stage; the confirmed choices stay.
  const later = detectCrmProfile({ pipelines: [{ ...PIPELINES[0], stages: [...PIPELINES[0].stages, { external_ref: '888', label: 'Churned', order: 4, isLost: true }] }, PIPELINES[1]], dealProperties: DEAL_PROPS });
  const merged = mergeProfile(profile, later);
  assert.equal(stageOutcomes(merged).get('777').outcome, 'lost');
  assert.equal(stageOutcomes(merged).get('888').outcome, 'lost');
  assert.equal(pipelineCounts(merged, '555'), false);
  assert.deepEqual(merged.properties.competitor, ['primary_competitor', 'dealname']);
});

test('crm profile in the sync: confirmed stages set the outcome, the team\'s properties are read as the stated reason and competitor', () => {
  const detected = detectCrmProfile({ pipelines: PIPELINES, dealProperties: DEAL_PROPS });
  const { profile } = cleanProfileEdit({ pipelines: [{ id: 'default', stages: [{ id: '777', outcome: 'lost' }] }] }, detected);
  const index = buildStageIndex(PIPELINES);
  assert.equal(dealStatusFromStage('777', index), 'open', 'HubSpot alone: a 10% closed stage is neither');
  applyProfileStages(index, profile);
  assert.equal(dealStatusFromStage('777', index), 'lost');
  assert.equal(dealStatusFromStage('closedwon', index), 'won');
  assert.deepEqual(profileDealProperties(profile).sort(), ['churn_cause', 'closed_lost_reason', 'closed_won_reason', 'primary_competitor', 'why_we_lost']);
  assert.deepEqual(profileDealFacts(profile, { closed_lost_reason: '', why_we_lost: 'price;timing', primary_competitor: 'Lumen Desk' }),
    { lost_reason_stated: 'price, timing', competitor_stated: 'Lumen Desk' }, 'the first property with a value, custom ones included');
});

// ── The history check ────────────────────────────────────────────────────────

test('history: memory that starts after the deal opened is short; the read reaches back to the deal', () => {
  const now = Date.parse('2026-11-16T00:00:00Z');
  assert.deepEqual(historyGap({ first: '2026-03-01', opened: '2026-03-10', now }), { short: false, days: 0 });
  assert.deepEqual(historyGap({ first: `2026-03-${10 + HISTORY_GRACE_DAYS - 1}`, opened: '2026-03-10', now }).short, false, 'a few days late is still covered');
  const gap = historyGap({ first: '2026-10-01', opened: '2026-02-01', now });
  assert.equal(gap.short, true);
  assert.equal(gap.days, 288 + HISTORY_GRACE_DAYS);
  assert.equal(historyGap({ first: null, opened: '2026-06-01', now }).short, true, 'nothing on file at all is short');
  assert.equal(historyGap({ first: null, opened: null, now }).short, false, 'no start date: nothing to compare');
  const jobs = [{ status: 'own_model_running', state: { workflow_history: { account_ids: ['co1'] } } }, { status: 'done', state: { workflow_history: { account_ids: ['co2'] } } }];
  assert.equal(historyReadOf(jobs, 'co1'), 'reading');
  assert.equal(historyReadOf(jobs, 'co2'), 'read');
  assert.equal(historyReadOf(jobs, 'co3'), 'none');
});

/** One closed deal on an account whose memory starts long after the deal opened. */
function shortHistoryDb() {
  return fakeDb({
    deal_outcomes: [{ entity_id: 'co1', outcome: 'lost', closed_at: '2026-10-20T00:00:00Z', opened_at: '2026-02-01T00:00:00Z', deal_id: 'd1' }],
    companies: [{ id: 'co1', name: 'Harborline', domain: 'harborline.example' }],
    contacts: [{ id: 'p1', workspace_id: 'ws1', company_id: 'co1', first_name: 'Dana', last_name: 'Reyes', email: 'dana@harborline.example' }],
    observations: [{ workspace_id: 'ws1', entity_id: 'p1', kind: 'email', observed_at: '2026-10-05T00:00:00Z', source: 'gmail', source_ref: 'r1' }],
    claims: [{ workspace_id: 'ws1', entity_id: 'd1', property: 'name', value: { value: 'Harborline renewal' } }],
    entity_identifiers: [{ workspace_id: 'ws1', entity_id: 'd1', kind: 'deal_hubspot', value: '1001' }],
    crm_sync_configs: [{ workspace_id: 'ws1', provider: 'hubspot', crm_portal_id: '42', crm_ui_domain: 'app.hubspot.com' }],
  });
}

test('history: a short memory starts a history read for that account and the deal waits, "Reading history"', async () => {
  const db = shortHistoryDb();
  const seen = [];
  const m = await readMemory(db, 'ws1', { tools: true, deals: { since: '365d', outcome: 'both', limit: 20, skip_table: null } },
    { automation: { id: 'wf1', user_id: 'u1', visibility: 'shared' }, history: { ownPlan: true, ownerUserId: 'u1' }, onItem: (items) => seen.push(items), now: Date.parse('2026-11-16T00:00:00Z') });
  assert.equal(m.deals.length, 0, 'not judged on half its history');
  assert.deepEqual(m.reading.map(d => d.name), ['Harborline renewal']);
  assert.equal(m.items[0].history, 'reading');
  assert.equal(m.items[0].url, 'https://app.hubspot.com/contacts/42/record/0-3/1001', 'the row links to the deal in HubSpot');
  assert.equal(seen.length, 1, 'the run table hears of the deal as it is read');
  const job = db.inserted.find(i => i.table === 'contact_enrichment_jobs').row;
  assert.equal(job.status, 'own_model_pending', 'on the owner\'s plan: the existing own-plan history read');
  assert.equal(job.state.reason, 'workflow_history');
  assert.deepEqual(job.state.workflow_history.account_ids, ['co1']);
  assert.deepEqual(job.contact_ids, ['p1']);
  assert.ok(job.window_days >= 288, 'reaches back to the deal\'s start');
  assert.match(m.found, /reading history for 1/);
  // A test never starts a read: it judges with what is there.
  const t = await readMemory(shortHistoryDb(), 'ws1', { tools: true, deals: { since: '365d', outcome: 'both', limit: 20, skip_table: null } },
    { automation: { id: 'wf1', user_id: 'u1' }, history: { test: true }, now: Date.parse('2026-11-16T00:00:00Z') });
  assert.equal(t.deals.length, 1);
  assert.equal(t.items[0].history, 'short');
});

test('history: once the read is under way the next run still waits; once done it judges, never asking again', async () => {
  const db = shortHistoryDb();
  db.tables.contact_enrichment_jobs = [{ job_id: 'j1', workspace_id: 'ws1', status: 'own_model_running', state: { reason: 'workflow_history', workflow_history: { account_ids: ['co1'] } } }];
  const opts = { automation: { id: 'wf1', user_id: 'u1' }, history: { ownPlan: true, ownerUserId: 'u1' }, now: Date.parse('2026-11-16T00:00:00Z') };
  const spec = { tools: true, deals: { since: '365d', outcome: 'both', limit: 20, skip_table: null } };
  const m = await readMemory(db, 'ws1', spec, opts);
  assert.equal(m.reading.length, 1);
  assert.equal(db.inserted.filter(i => i.table === 'contact_enrichment_jobs').length, 0, 'no second read');
  db.tables.contact_enrichment_jobs[0].status = 'done';
  const done = await readMemory(db, 'ws1', spec, opts);
  assert.equal(done.deals.length, 1);
  assert.equal(done.items[0].history, 'short');
});

test('crm profile in the memory step: a pipeline that does not count is left out', async () => {
  const db = shortHistoryDb();
  const detected = detectCrmProfile({ pipelines: PIPELINES, dealProperties: DEAL_PROPS });
  const { profile } = cleanProfileEdit({ pipelines: [{ id: '555', counts: false }] }, detected);
  db.tables.crm_profiles = [{ workspace_id: 'ws1', provider: 'hubspot', profile, detected, confirmed_at: '2026-11-16T00:00:00Z' }];
  db.tables.claims.push({ workspace_id: 'ws1', entity_id: 'd1', property: 'pipeline_id', value: { value: '555' } });
  const m = await readMemory(db, 'ws1', { tools: true, deals: { since: '365d', outcome: 'both', limit: 20, skip_table: null } },
    { automation: { id: 'wf1', user_id: 'u1' }, history: { test: true }, now: Date.parse('2026-11-16T00:00:00Z') });
  assert.equal(m.deals.length + m.reading.length, 0);
  assert.equal(m.left_out, 1);
});

// ── Models, per-item results, evidence ───────────────────────────────────────

test('models: Sonnet for the reasons, Opus thinking hard for the report; a step can say otherwise', () => {
  assert.deepEqual(winLossModel('win_loss_reason', {}), { model: 'sonnet', effort: 'medium' });
  assert.deepEqual(winLossModel('win_loss_report', {}), { model: 'opus', effort: 'high' });
  assert.deepEqual(winLossModel('win_loss_report', { model: 'root' }), WIN_LOSS_MODELS.win_loss_report, 'the default model name is no choice');
  assert.deepEqual(winLossModel('win_loss_reason', { model: 'opus', effort: 'high' }), { model: 'opus', effort: 'high' });
  assert.deepEqual(winLossModel('win_loss_report', { model: 'haiku' }), { model: 'haiku', effort: null });
  // The templates leave the model to the job.
  const steps = revPlayTemplateById('win_loss_quarterly').flow.steps;
  assert.deepEqual(steps.map(s => s.type), ['memory', 'agent', 'save_rows', 'agent', 'save_dashboard'], 'no second memory step: the report reads the table itself');
  assert.ok(steps.filter(s => s.type === 'agent').every(s => !s.config.model));
  assert.equal(steps[2].config.upsert_on, 'deal_id');
});

test('models: the report step asks the owner\'s runner for Opus at high effort', async () => {
  registerStepHandler('workflow_ai_source', () => 'own_plan');
  const rows = Array.from({ length: 6 }, (_, i) => ({ name: `Deal ${i}`, won_lost: i % 2 ? 'Won' : 'Lost', main_reason: 'Price or budget', confidence: 'Proven', agrees_with_crm: 'Agrees', amount: 1000, closed_on: '2026-10-10', created_at: '2026-10-11' }));
  const db = fakeDb({});
  const automation = { id: 'wf1', name: 'Win/loss', user_id: 'u1', visibility: 'shared', steps: [{ id: 'report', type: 'agent', config: { mode: 'pick', job: 'win_loss_report', since: 'quarter' } }] };
  // The report reads the table through readMemory; hand it a memory step's reading instead.
  automation.steps.unshift({ id: 'm', type: 'memory', config: { table: { name: 'Win/loss', since: 'quarter' } } });
  db.tables.entities = rows.map((r, i) => ({ id: `r${i}`, workspace_id: 'ws1', type: 'record', object: 'win_loss', status: 'active', created_at: r.created_at }));
  db.tables.claims = rows.flatMap((r, i) => Object.entries(r).filter(([k]) => k !== 'created_at').map(([k, v]) => ({ workspace_id: 'ws1', entity_id: `r${i}`, property: k === 'name' ? 'name' : `field.${k}`, value: { value: v } })));
  db.tables.deal_outcomes = [];
  const r = await runSteps(automation, null, { ctx: { supabase: db, workspaceId: 'ws1', runId: 'run1', writeAllInLoop: true } });
  assert.equal(r.waiting, true);
  const call = db.inserted.find(i => i.table === 'own_model_calls').row;
  assert.deepEqual(call.request.models.claude, { model: 'claude-opus-5-5', effort: 'high' });
});

test('per item: each deal\'s result for the run table, and evidence in a few words', () => {
  const deals = [{ id: 'd1', name: 'Harborline renewal' }, { id: 'd2', name: 'Fernpoint pilot' }, { id: 'd3', name: 'Lumen expansion' }];
  const rows = [
    { name: 'Harborline renewal', main_reason: 'Lost to a competitor: Lumen Desk', confidence: 'Proven', agrees_with_crm: 'Differs', competitor: 'Lumen Desk' },
    { name: 'Fernpoint pilot', main_reason: NO_EVIDENCE, confidence: 'Hunch', agrees_with_crm: 'No CRM reason', competitor: '' },
  ];
  const out = reasonResults(rows, deals, ['Lumen expansion isn\'t one of the deals read, so it was left out']);
  assert.deepEqual(out.map(x => [x.key, x.status]), [['d1', 'ok'], ['d2', 'no_evidence'], ['d3', 'failed']]);
  assert.match(out[2].why, /left out/);
  assert.equal(evidenceWords({ calls: 6, emails: 14, meetings: 0 }), '6 calls, 14 emails');
  assert.equal(evidenceWords(null), 'Nothing on file');
});

test('per item: the run log carries the deals found, each deal\'s reason, and each saved row', async () => {
  registerStepHandler('workflow_ai_source', () => 'credits');
  const db = fakeDb({
    companies: [{ id: 'co1', name: 'Harborline' }],
    claims: [{ workspace_id: 'ws1', entity_id: 'd1', property: 'name', value: { value: 'Harborline renewal' } }],
  });
  const saved = [];
  registerStepHandler('record_write', async (a) => { saved.push(a); return { ok: true, id: `rec${saved.length}`, name: a.name }; });
  const tpl = revPlayTemplateById('win_loss_each_deal');
  const automation = { id: 'wf1', name: 'Win/loss', user_id: 'u1', visibility: 'shared', steps: tpl.flow.steps };
  const logs = [];
  // Through the owner's runner: park, then resume with its answer.
  registerStepHandler('workflow_ai_source', () => 'own_plan');
  const parked = await runSteps(automation, null, { stage: 'closed_lost', ctx: { supabase: db, workspaceId: 'ws1', entityId: 'co1', dealId: 'd1', runId: 'run1', writeAllInLoop: true, onLog: (l) => logs.push(l) } });
  const mem = parked.log[0];
  assert.equal(mem.items.length, 1);
  assert.deepEqual([mem.items[0].key, mem.items[0].name, mem.items[0].outcome], ['d1', 'Harborline renewal', 'lost']);
  const answer = JSON.stringify({ deals: [{ deal: 'Harborline renewal', main_reason: 'competitor', competitor: 'Lumen Desk', quotes: [{ text: 'We picked Lumen Desk.', source: 'Call with Dana', kind: 'buyer' }] }] });
  const r = await runSteps(automation, null, { stage: 'closed_lost', ctx: { supabase: db, workspaceId: 'ws1', entityId: 'co1', dealId: 'd1', runId: 'run1', writeAllInLoop: true } },
    { startAt: 1, stepData: parked.resume.stepData, extraVars: parked.resume.extraVars, ownAnswer: { index: 1, answer, model: 'claude-sonnet-5' } });
  const reason = r.log.find(l => l.type === 'agent');
  assert.deepEqual(reason.item_results.map(x => [x.key, x.main_reason, x.confidence]), [['d1', 'Lost to a competitor: Lumen Desk', 'Proven']]);
  const save = r.log.find(l => l.type === 'save_rows');
  assert.deepEqual(save.saved.map(x => [x.key, x.state]), [['d1', 'created']]);
  assert.equal(saved[0].values.find(v => v.field === 'deal_id').value, 'd1');
  assert.ok(saved[0].values.some(v => v.field === UPDATED_FIELD.key), 'the row says when a run last wrote it');
});

// ── The living table ─────────────────────────────────────────────────────────

test('living table: matched on deal_id, updated with what changed only, hand edits kept', () => {
  assert.equal(upsertKeyOf({}, [{ name: 'A', deal_id: 'd1' }]), 'deal_id');
  assert.equal(upsertKeyOf({}, [{ name: 'A' }]), null, 'no key on the rows: the old dedupe');
  assert.equal(upsertKeyOf({ upsert_on: 'Deal id' }, []), 'deal_id');
  const index = {
    byKey: new Map([['d1', { id: 'rec1', name: 'Harborline renewal', values: { deal_id: 'd1', main_reason: 'Price or budget', confidence: 'Hunch', competitor: 'Lumen' }, edited: ['competitor'] }]]),
    byName: new Map([['fernpoint pilot', { id: 'rec2', name: 'Fernpoint pilot', values: { main_reason: 'Urgent pain' }, edited: [] }]]),
  };
  const fields = [{ key: 'deal_id' }, { key: 'main_reason' }, { key: 'confidence' }, { key: 'competitor' }];
  const plan = upsertPlan([
    { name: 'Harborline renewal', deal_id: 'd1', main_reason: 'Lost to a competitor: Lumen Desk', confidence: 'Hunch', competitor: 'Lumen Desk' },
    { name: 'Harborline renewal', deal_id: 'd1', main_reason: 'twice in one list' },
    { name: 'Fernpoint pilot', deal_id: 'd2', main_reason: 'Urgent pain' },
    { name: 'Quarry pilot', deal_id: 'd3', main_reason: 'Timing' },
  ], index, 'deal_id', fields);
  assert.equal(plan.length, 3, 'one row per deal, never twice');
  assert.equal(plan[0].match.id, 'rec1');
  assert.deepEqual(plan[0].writes.map(w => w.field), ['main_reason'], 'only what changed; the edited competitor is kept');
  assert.deepEqual(plan[0].kept, ['competitor']);
  assert.equal(plan[1].match.id, 'rec2', 'a row from before keys matches on its name and gets its key');
  assert.deepEqual(plan[1].writes.map(w => w.field), ['deal_id']);
  assert.equal(plan[2].match, null);
});

test('living table: the step makes new rows, updates changed ones, keeps hand edits and reads them from the write history', async () => {
  const db = fakeDb({
    object_definitions: [{ workspace_id: 'ws1', key: 'win_loss', archived_at: null }],
    field_definitions: [],
    entities: [{ id: 'rec1', workspace_id: 'ws1', type: 'record', object: 'win_loss', status: 'active', created_at: '2026-10-01' }],
    claims: [
      { workspace_id: 'ws1', entity_id: 'rec1', property: 'name', value: { value: 'Harborline renewal' } },
      { workspace_id: 'ws1', entity_id: 'rec1', property: 'field.deal_id', value: { value: 'd1' } },
      { workspace_id: 'ws1', entity_id: 'rec1', property: 'field.main_reason', value: { value: 'Price or budget' } },
      { workspace_id: 'ws1', entity_id: 'rec1', property: 'field.competitor', value: { value: 'Lumen (edited)' } },
    ],
    observations: [
      { workspace_id: 'ws1', entity_id: 'rec1', kind: 'state', property: 'field.competitor', method: 'automation', observed_at: '2026-10-01' },
      { workspace_id: 'ws1', entity_id: 'rec1', kind: 'state', property: 'field.competitor', method: 'user_input', observed_at: '2026-10-02' },
      { workspace_id: 'ws1', entity_id: 'rec1', kind: 'state', property: 'field.main_reason', method: 'automation', observed_at: '2026-10-01' },
    ],
  });
  const idx = await tableIndex(db, 'ws1', 'win_loss', 'deal_id');
  assert.deepEqual(idx.byKey.get('d1').edited, ['competitor'], 'the last write to competitor was a person\'s');
  const writes = [];
  const r = await runSaveRowsStep({ id: 'rows', type: 'save_rows', config: { table: 'Win/loss', upsert_on: 'deal_id' } }, {
    supabase: db, workspaceId: 'ws1', automation: { id: 'wf1' }, ctx: {}, hold: false,
    write: async (a) => { writes.push(a); return { ok: true, id: a.recordId ?? 'rec9', name: a.name }; },
    fallback: JSON.stringify([
      { name: 'Harborline renewal', deal_id: 'd1', main_reason: 'Lost to a competitor: Lumen Desk', competitor: 'Lumen Desk' },
      { name: 'Quarry pilot', deal_id: 'd3', main_reason: 'Timing' },
    ]),
  });
  assert.equal(writes.length, 2);
  const upd = writes.find(w => w.action === 'update');
  assert.equal(upd.recordId, 'rec1');
  assert.deepEqual(upd.values.map(v => v.field).sort(), ['main_reason', 'updated']);
  assert.ok(writes.find(w => w.action === 'create'));
  assert.deepEqual(r.extra.saved.map(x => [x.key, x.state, x.edited]), [['d1', 'updated', ['competitor']], ['d3', 'created', []]]);
  assert.match(r.detail, /1 new, 1 updated, kept your edits on 1/);
  // Nothing new on the next run: no write, the row says so.
  const again = await runSaveRowsStep({ id: 'rows', type: 'save_rows', config: { table: 'Win/loss' } }, {
    supabase: db, workspaceId: 'ws1', automation: { id: 'wf1' }, ctx: {}, hold: false, write: async () => { throw new Error('no write'); },
    fallback: JSON.stringify([{ name: 'Harborline renewal', deal_id: 'd1', main_reason: 'Price or budget', competitor: 'Something else' }]),
  });
  assert.deepEqual(again.extra.saved.map(x => x.state), ['unchanged']);
});

test('living table: a row is read again when the deal closed again or a conversation came in since it was written', () => {
  const row = { values: { updated: '2026-10-20' } };
  assert.equal(rowIsStale(row, { closed: '2026-10-18', lastEvidence: '2026-10-19T10:00:00Z' }), false);
  assert.equal(rowIsStale(row, { closed: '2026-10-20T16:00:00Z' }), false, 'written that same day');
  assert.equal(rowIsStale(row, { closed: '2026-11-02' }), true, 'reopened and closed again');
  assert.equal(rowIsStale(row, { lastEvidence: '2026-10-25T09:00:00Z' }), true, 'new evidence');
  assert.equal(rowIsStale({ created_at: '2026-10-01T00:00:00Z', values: {} }, { closed: '2026-09-01' }), false, 'an old row without Updated uses when it was made');
});
