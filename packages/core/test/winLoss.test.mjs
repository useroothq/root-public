// Win/loss (GET-1375): the built-in job, the Root memory step, and what the runner is asked.
//
//   - the reason job's answer is checked: reasons from the fixed lists, a quote and source for each,
//     proven only on the buyer's words or two sources, the CRM's reason compared
//   - the report says when there are too few deals and names no pattern
//   - a memory step counts what memory holds, feeds the AI step after it, and that step's runner call
//     carries Sonnet and Root's read-only tools
//
// Run: pnpm --filter @useroothq/core build && node --test packages/core/test/winLoss.test.mjs

import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseReasonAnswer, reasonKey, confidenceOf, crmMatch, reportStats, thinReport, parseReportAnswer, winLossPage, NO_EVIDENCE, MIN_DEALS_FOR_PATTERNS, WIN_LOSS_TABLE,
} from '../dist/services/winLoss.mjs';
import { memorySpec, memoryCounts, memoryFound, toolsFor, MEMORY_TOOLS } from '../dist/services/workflowMemory.mjs';
import { runnerOptions, runnerRequest, ownAsk } from '../dist/services/workflowOwnPlan.mjs';
import { runStepsForTest as runSteps, registerStepHandler, writesInLoop, writeWinLossForTest } from '../dist/services/automationRun.mjs';

const WIN_LOSS_STEPS = [
  { id: 'mem', type: 'memory', config: { kind: 'account', facts: true, quotes: true, emails: true, calls: true } },
  { id: 'reason', type: 'agent', config: { mode: 'pick', job: 'win_loss_reason', model: 'sonnet' } },
  { id: 'save', type: 'save_rows', config: { table: 'Win/loss' } },
];

const DEALS = [
  { id: 'd1', name: 'Harborline renewal', outcome: 'lost', amount: 24000, crm_reason: 'Price', closed: '2026-10-20' },
  { id: 'd2', name: 'Fernpoint pilot', outcome: 'won', amount: 9000, crm_reason: null, closed: '2026-10-22' },
];
const answer = (deals) => JSON.stringify({ deals });

test('reasons come from the fixed lists, each with a quote and its source', () => {
  const { rows, problems } = parseReasonAnswer(answer([
    { deal: 'Harborline renewal', main_reason: 'Lost to a competitor', secondary: ['timing', 'legal'], competitor: 'Lumen Desk', agrees_with_crm: 'differs',
      quotes: [
        { reason: 'competitor', text: 'We went with Lumen Desk, it plugs into our ERP.', source: 'Call with Dana, 3 Oct', url: 'https://app.example/c/1', kind: 'buyer' },
        { reason: 'timing', text: 'Budget freezes until Q2.', source: 'Email from Leo, 5 Oct', kind: 'buyer' },
      ] },
    { deal: 'Fernpoint pilot', main_reason: 'urgent pain', quotes: [{ text: 'We need this live before audit season.', source: 'Call, 1 Oct', kind: 'buyer' }] },
  ]), { deals: DEALS });
  assert.equal(rows.length, 2);
  const [lost, won] = rows;
  assert.equal(lost.name, 'Harborline renewal');
  assert.equal(lost.won_lost, 'Lost');
  assert.equal(lost.amount, 24000, 'the amount comes from the CRM, not the model');
  assert.equal(lost.main_reason, 'Lost to a competitor: Lumen Desk');
  assert.equal(lost.secondary, 'Timing', 'legal had no quote, so it is left out');
  assert.equal(lost.competitor, 'Lumen Desk');
  assert.equal(lost.crm_reason, 'Price');
  assert.equal(lost.agrees_with_crm, 'Differs');
  assert.equal(lost.confidence, 'Proven');
  assert.match(lost.quotes, /"We went with Lumen Desk, it plugs into our ERP\." \(Call with Dana, 3 Oct, https:\/\/app\.example\/c\/1\)/);
  assert.ok(problems.some(p => /Legal or procurement had no quote/.test(p)));
  assert.equal(won.won_lost, 'Won');
  assert.equal(won.main_reason, 'Urgent pain');
  assert.equal(won.agrees_with_crm, 'No CRM reason');
  // Every column the table declares is a key the rows use.
  const keys = new Set(rows.flatMap(r => Object.keys(r)));
  // Closed, Evidence and HubSpot come with the deal when known; Updated is the save step's (GET-1381).
  for (const f of WIN_LOSS_TABLE.fields.filter(f => !['closed_on', 'evidence', 'hubspot_url', 'updated'].includes(f.key))) assert.ok(keys.has(f.key), f.key);
  assert.equal(lost.deal_id, 'd1', 'the row carries its deal: the living table matches on it');
});

test('a main reason with no quoted source is filed as not enough evidence, never guessed', () => {
  const { rows, problems } = parseReasonAnswer(answer([
    { deal: 'Harborline renewal', main_reason: 'price_budget', confidence: 'proven', quotes: [{ text: 'Too expensive.' }] },
  ]), { deals: DEALS });
  assert.equal(rows[0].main_reason, NO_EVIDENCE);
  assert.equal(rows[0].confidence, 'Hunch');
  assert.equal(rows[0].quotes, 'None found');
  assert.ok(problems.length);
});

test('a reason off the list is Other; a deal that was not read is left out', () => {
  const { rows, problems } = parseReasonAnswer(answer([
    { deal: 'Harborline renewal', main_reason: 'vibes', quotes: [{ text: 'It just did not click.', source: 'Call', kind: 'buyer' }] },
    { deal: 'Made-up deal', main_reason: 'timing', quotes: [{ text: 'x', source: 'y' }] },
  ]), { deals: DEALS });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].main_reason, 'Other');
  assert.ok(problems.some(p => /Made-up deal isn't one of the deals read/.test(p)));
});

test('not JSON: no rows, and it says so', () => {
  const r = parseReasonAnswer('I could not find anything.', { deals: DEALS });
  assert.deepEqual(r.rows, []);
  assert.match(r.problems[0], /not the JSON/);
});

test('proven is the buyer, or two independent sources; the CRM or a rep note alone is a hunch', () => {
  assert.equal(confidenceOf([{ kind: 'buyer', source: 'a' }]), 'Proven');
  assert.equal(confidenceOf([{ kind: 'rep', source: 'Call 1' }, { kind: 'rep', source: 'Call 2' }]), 'Proven');
  assert.equal(confidenceOf([{ kind: 'rep', source: 'Call 1' }]), 'Hunch');
  assert.equal(confidenceOf([{ kind: 'crm', source: 'CRM' }, { kind: 'crm', source: 'CRM note' }]), 'Hunch');
  assert.equal(reasonKey('Price or budget', 'lost'), 'price_budget');
  assert.equal(reasonKey('price', 'won'), 'price');
  assert.equal(crmMatch('', 'agrees', 'Price'), 'No CRM reason');
  assert.equal(crmMatch('Price too high', null, 'Price or budget'), 'Agrees');
});

test(`fewer than ${MIN_DEALS_FOR_PATTERNS} deals: the report says so and names no pattern`, async () => {
  const rows = [{ name: 'A', won_lost: 'Lost', amount: 10, main_reason: 'Timing', confidence: 'Hunch', agrees_with_crm: 'Differs' }];
  const stats = reportStats(rows);
  assert.equal(stats.thin, true);
  const page = thinReport(stats, 'in Q4 2026');
  assert.match(page.sections[0].body, /Only 1 closed deal with a reason in Q4 2026/);
  assert.match(page.sections[0].body, /too few to call anything a pattern/);
  // And the job does not ask the model at all.
  let asked = 0;
  const r = await writeWinLossForTest(null, 'ws1', { job: 'win_loss_report', mem: { stats, rows, period: { from: '2026-10-01T00:00:00Z' } }, ask: async () => { asked++; return {}; } });
  assert.equal(asked, 0);
  assert.match(r.detail, /too few for patterns/);
});

// GET-1379: a workspace with 0 closed deals got a "win/loss" report about its open deals. The job now says
// plainly that nothing is closed and asks the user to mark deals won or lost; it never asks the model.
test('no closed deals: the report says so and asks to mark deals won or lost, never reading open deals', async () => {
  const stats = reportStats([], { closed: null });
  const page = thinReport(stats, 'in Q4 2026');
  assert.equal(page.headline, 'No closed deals yet');
  assert.match(page.sections[0].body, /No deals were closed in Q4 2026/);
  assert.match(page.sections[0].body, /Mark the deals that ended as won or lost/);
  assert.match(page.sections[0].body, /never reads open deals/);
  let asked = 0;
  const ask = async () => { asked++; return {}; };
  const report = await writeWinLossForTest(null, 'ws1', { job: 'win_loss_report', mem: { stats, rows: [], period: { from: '2026-10-01T00:00:00Z' } }, ask });
  assert.match(report.detail, /No closed deals: mark deals won or lost in your CRM/);
  // The reason step over a period with nothing closed says the same, and asks nothing.
  const reason = await writeWinLossForTest(null, 'ws1', { job: 'win_loss_reason', mem: { deals: [], closed_total: 0, period: { from: '2026-10-01T00:00:00Z' } }, ask });
  assert.match(reason.detail, /No closed deals: mark deals won or lost/);
  assert.equal(asked, 0);
  // Closed deals with no row yet are a different case: run again, nothing to mark.
  const some = thinReport(reportStats([], { closed: { won: 2, lost: 1 } }), 'in Q4 2026');
  assert.match(some.sections[0].body, /3 deals closed in Q4 2026, but none has a reason row yet/);
});

test('the report counts themes, money, win rate against last period and where the CRM is wrong', () => {
  const row = (won, reason, amount, conf = 'Proven', crm = 'Agrees', competitor = '') => ({ name: `${reason}${amount}`, won_lost: won ? 'Won' : 'Lost', amount, main_reason: reason, confidence: conf, agrees_with_crm: crm, competitor });
  const stats = reportStats([
    row(false, 'Lost to a competitor: Lumen Desk', 10, 'Proven', 'Differs', 'Lumen Desk'), row(false, 'Lost to a competitor: Lumen Desk', 20, 'Proven', 'Differs', 'Lumen Desk'),
    row(false, 'Timing', 5, 'Hunch'), row(true, 'Urgent pain', 30), row(true, 'Urgent pain', 40), row(true, 'Product fit', 7),
  ], { closed: { won: 3, lost: 3 }, closedBefore: { won: 1, lost: 3 } });
  assert.equal(stats.thin, false);
  assert.deepEqual(stats.why_lose[0], { theme: 'Lost to a competitor', count: 2, amount: 30, proven: 2 });
  assert.equal(stats.why_win[0].theme, 'Urgent pain');
  assert.equal(stats.win_rate, 50);
  assert.equal(stats.win_rate_before, 25);
  assert.equal(stats.crm_differs, 2);
  assert.equal(stats.hunch, 1);
  assert.deepEqual(stats.competitors[0], { name: 'Lumen Desk', won: 0, lost: 2 });
  const page = parseReportAnswer('## Summary\nWin rate 50%.\n## Why you lose\nLumen Desk twice.');
  assert.deepEqual(page.sections.map(s => s.label), ['Summary', 'Why you lose']);
});

// ── The memory step and the runner request ───────────────────────────────────

test('memory counts what is there and says it in a few words', () => {
  const counts = memoryCounts([{ history: { calls: 12, emails: 40, meetings: 0, notes: 2 }, facts: [{ category: 'blockers', label: 'Objection: price' }, { category: 'buyer', label: 'Concern about SSO' }, { category: 'market', label: 'Competitor Lumen Desk' }] }]);
  assert.deepEqual(counts, { calls: 12, emails: 40, meetings: 0, notes: 2, objections: 2, competitors: 1 });
  assert.equal(memoryFound(counts), '12 calls, 40 emails, 2 notes, 2 objections, 1 competitor');
  assert.equal(memoryFound({}, { deals: 0 }), '0 deals');
  assert.equal(memoryFound({}), 'Nothing on file yet');
  assert.deepEqual(memorySpec({ deals: { since: '365d', limit: 99, skip_table: 'Win/loss' } }).deals, { since: '365d', outcome: 'both', limit: 20, skip_table: 'Win/loss' });
  assert.equal(memorySpec({ table: 'Win/loss' }).table.since, 'quarter');
});

test('a memory step feeds the AI step right after it, not one past another AI step', () => {
  const steps = [{ type: 'memory', config: {} }, { type: 'agent' }, { type: 'save_rows' }, { type: 'agent' }];
  assert.equal(toolsFor(steps, 1), MEMORY_TOOLS);
  assert.equal(toolsFor(steps, 3), null);
  assert.equal(toolsFor([{ type: 'memory', config: { tools: false } }, { type: 'agent' }], 1), null);
  assert.equal(writesInLoop(steps), true);
  assert.equal(writesInLoop([{ type: 'agent', config: { mode: 'pick', job: 'follow_up' } }]), false);
  assert.equal(writesInLoop([{ type: 'agent', config: { mode: 'pick', job: 'win_loss_report' } }]), true);
});

test('the runner request carries the model and the tools a step asks for', async () => {
  const opts = runnerOptions({ model: 'sonnet', tools: MEMORY_TOOLS });
  assert.deepEqual(opts.models.claude, { model: 'claude-sonnet-5', effort: 'medium' });
  assert.equal(opts.tools, 'revgraph_read');
  assert.equal(runnerOptions({}), null);
  assert.equal(runnerOptions({ model: 'root' }), null, 'the default model asks for nothing');
  assert.deepEqual(runnerOptions({ model: 'opus', effort: 'low' }).models.codex.effort, 'low');
  const req = runnerRequest({ system: 's', messages: [{ role: 'user', content: 'x' }], ...opts });
  assert.equal(req.tools, 'revgraph_read');
  await assert.rejects(ownAsk(null, opts)({ system: 's', messages: [] }), (e) => e.request.models.claude.model === 'claude-sonnet-5' && e.request.tools === 'revgraph_read');
});

function fakeDb(tables = {}) {
  const inserted = [];
  return {
    inserted, tables,
    from(table) {
      let row = null;
      const filters = [];
      const rows = () => (tables[table] ?? []).filter(r => filters.every(f => f(r)));
      const q = {
        select: () => q, order: () => q, limit: () => q, or: () => q, like: () => q, not: () => q, range: () => q,
        eq: (k, v) => { filters.push(r => !(k in r) || r[k] === v); return q; },
        in: (k, vs) => { filters.push(r => !(k in r) || vs.includes(r[k])); return q; },
        is: () => q, lte: () => q, gte: () => q, lt: () => q, neq: () => q,
        update: () => q, delete: () => q,
        insert: (r) => { row = { id: `${table}-${inserted.length + 1}`, ...r }; inserted.push({ table, row }); return q; },
        single: async () => ({ data: row ?? rows()[0] ?? null, error: null }),
        maybeSingle: async () => ({ data: row ?? rows()[0] ?? null, error: null }),
        then: (ok, bad) => Promise.resolve({ data: row ? [row] : rows(), error: null }).then(ok, bad),
      };
      return q;
    },
  };
}

afterEach(() => registerStepHandler('workflow_ai_source', undefined));

test('a closed deal runs memory, then the reason job on the runner with Sonnet and Root tools', async () => {
  registerStepHandler('workflow_ai_source', () => 'own_plan');
  const db = fakeDb({
    companies: [{ id: 'co1', name: 'Harborline', domain: 'harborline.example' }],
    claims: [
      { workspace_id: 'ws1', entity_id: 'd1', property: 'name', value: { value: 'Harborline renewal' } },
      { workspace_id: 'ws1', entity_id: 'd1', property: 'closed_lost_reason', value: { value: 'Price' } },
    ],
  });
  const automation = { id: 'wf1', name: 'Win/loss', user_id: 'u1', visibility: 'shared', steps: WIN_LOSS_STEPS };
  const r = await runSteps(automation, null, { stage: 'closed_lost', ctx: { supabase: db, workspaceId: 'ws1', entityId: 'co1', dealId: 'd1', runId: 'run1', writeAllInLoop: true } });
  assert.equal(r.waiting, true, 'it waits on the runner at the reason step');
  assert.deepEqual(r.log.map(l => [l.type, l.status]), [['memory', 'ok'], ['agent', 'waiting']]);
  assert.equal(r.log[0].name, 'Root memory');
  const call = db.inserted.find(i => i.table === 'own_model_calls').row;
  assert.equal(call.request.models.claude.model, 'claude-sonnet-5');
  assert.equal(call.request.tools, 'revgraph_read');
  assert.match(call.request.system, /fixed|main_reason/);
  assert.match(call.request.system, /read-only Root tools/);
  assert.match(call.request.messages[0].content, /Deal: Harborline renewal \(lost/);
  assert.match(call.request.messages[0].content, /CRM reason: Price/);
  // The memory step's reading survives the wait.
  assert.ok(r.resume.extraVars['memory.0']);
});

test("the runner's answer resumes the run: the rows are checked and saved in the Win/loss table", async () => {
  const { runOutcomeForTest: runOutcome } = await import('../dist/services/automationRun.mjs');
  const { resumeWaitingRuns } = await import('../dist/services/recordWorkflows.mjs');
  registerStepHandler('workflow_ai_source', () => 'own_plan');
  const automation = { id: 'wf1', name: 'Win/loss', user_id: 'u1', visibility: 'shared', steps: WIN_LOSS_STEPS, workspace_id: 'ws1', enabled: true };
  const tables = {
    companies: [{ id: 'co1', name: 'Harborline' }],
    claims: [{ workspace_id: 'ws1', entity_id: 'd1', property: 'name', value: { value: 'Harborline renewal' } }],
  };
  const parked = runOutcome(await runSteps(automation, null, { stage: 'closed_lost', ctx: { supabase: fakeDb(tables), workspaceId: 'ws1', entityId: 'co1', dealId: 'd1', runId: 'run1', writeAllInLoop: true } }));
  const saved = [];
  registerStepHandler('record_write', async (a) => { saved.push(a); return { ok: true, id: `r${saved.length}`, name: a.name }; });
  const db = fakeDb({
    ...tables,
    agent_routine_runs: [{ id: 'run1', workspace_id: 'ws1', routine_id: 'wf1', status: 'waiting', step_index: parked.step_index, resume_at: new Date(Date.now() - 1000).toISOString(), state: parked.state, step_log: parked.step_log }],
    agent_routines: [automation],
    own_model_calls: [{ id: parked.state.own_call.id, status: 'done', model: 'claude-sonnet-5', answer: answer([
      { deal: 'Harborline renewal', main_reason: 'competitor', competitor: 'Lumen Desk', quotes: [{ text: 'We picked Lumen Desk.', source: 'Call with Dana', kind: 'buyer' }] },
    ]) }],
  });
  db.from = ((orig) => (t) => { const q = orig(t); if (t === 'agent_routine_runs') { const u = q.update; q.update = (p) => { db.lastRun = p; return u(p); }; } return q; })(db.from.bind(db));
  const out = await resumeWaitingRuns({ supabase: db, now: Date.now() });
  registerStepHandler('record_write', undefined);
  assert.equal(out.resumed, 1);
  assert.equal(saved.length, 1);
  assert.equal(saved[0].object, 'win_loss');
  assert.equal(saved[0].name, 'Harborline renewal');
  const v = Object.fromEntries(saved[0].values.map(x => [x.field, x.value]));
  assert.equal(v.main_reason, 'Lost to a competitor: Lumen Desk');
  assert.equal(v.confidence, 'Proven');
  assert.equal(v.won_lost, 'Lost');
  assert.deepEqual(db.lastRun.step_log.map(l => [l.type, l.status]), [['memory', 'ok'], ['agent', 'ok'], ['save_rows', 'ok']]);
  assert.match(db.lastRun.step_log[1].detail, /Found the reason for 1 deal/);
});

// GET-1382: the report page opens in the artifact layout. The numbers counted in code lead as stat
// tiles (win rate, won, lost, money), the summary's first sentence is the headline, and later steps
// still read the numbers as text.
test('the win/loss report page carries its numbers as stat tiles and a headline', async () => {
  const rows = Array.from({ length: 6 }, (_, i) => ({ name: `D${i}`, won_lost: i < 4 ? 'Won' : 'Lost', amount: 1000 * (i + 1), main_reason: i < 4 ? 'Onboarding: fast' : 'Price: budget', confidence: 'Proven', agrees_with_crm: 'Agrees' }));
  const stats = { ...reportStats(rows), win_rate_before: 50 };
  const answer = '## Summary\nYou won 4 of 6 deals, up from last period. Onboarding decided most wins.\n\n## Why you win\n> "We were live in two weeks."\n> *Call with Dana, 12 Mar*';
  const r = await writeWinLossForTest(null, 'ws1', { job: 'win_loss_report', mem: { stats, rows, period: { from: '2026-10-01T00:00:00Z' } },
    ask: async () => ({ content: [{ type: 'text', text: answer }] }) });
  assert.equal(r.doc.headline, 'You won 4 of 6 deals, up from last period.');
  const [numbers, summary, why] = r.doc.sections;
  assert.equal(numbers.label, 'The numbers');
  const tiles = numbers.blocks[0];
  assert.equal(tiles.type, 'metrics');
  assert.deepEqual(tiles.items.map(i => i.label), ['Win rate', 'Won', 'Lost', 'Won amount']);
  assert.equal(tiles.items[0].value, 66.7, 'the registry rounds to a tenth (GET-1660)');
  assert.equal(tiles.items[0].tone, 'good');
  assert.equal(tiles.items[1].value, 4);
  assert.equal(tiles.items[2].value, 2);
  assert.equal(tiles.items[3].value, 10000);
  assert.equal(summary.label, 'Summary');
  assert.match(why.body, /\*Call with Dana, 12 Mar\*/);
  // No deals: nothing to tile, the page is left as it is.
  const empty = { headline: null, sections: [{ label: 'Summary', body: 'Nothing.' }] };
  assert.equal(winLossPage(empty, reportStats([])), empty);
});
