// The backfill report (GET-1340): memory first, private, counted in code, written on the person's plan.
//
// Run: node --test apps/worker/tests/backfillReport.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { backfillReport } from '@useroothq/core';

const { buildMemory, buildBackfillReport, withBackfillWriting, renderBackfillHtml, backfillReportTitle, writeBackfillReport, weeklyActivity } = backfillReport;
const NOW = Date.parse('2026-11-13T12:00:00Z');
const ctx = { entities: new Map([['c1', { type: 'company', name: 'Northwind' }], ['p1', { type: 'person', name: 'Ada Park' }], ['c2', { type: 'company', name: 'Fernway' }]]), employer: new Map([['p1', 'c1']]) };

test('the title follows Historical backfill', () => {
  assert.equal(backfillReportTitle(90), 'Backfill report · 3 months');
  assert.equal(backfillReportTitle(180), 'Backfill report · 6 months');
  assert.equal(backfillReportTitle(365), 'Backfill report · 12 months');
});

test('topics rank by mentions; shifts show before and now; pulse groups by kind', () => {
  const beliefs = [
    { id: 'b1', topic_id: 't1', scope_entity_id: 'p1', text: 'Usage based pricing preferred', proof_count: 5, last_said_at: '2026-11-01T00:00:00Z', tags: ['pricing', 'objection'] },
    { id: 'b2', topic_id: 't2', scope_entity_id: 'c2', text: 'Pilot starts in December', proof_count: 2, last_said_at: '2026-10-20T00:00:00Z', tags: ['buying_signal'] },
    { id: 'b3', topic_id: 't1', scope_entity_id: 'c2', text: 'Budget approved for Q1', proof_count: 1, last_said_at: '2026-10-02T00:00:00Z', tags: ['pricing'] },
  ];
  const topics = new Map([['t1', 'Pricing'], ['t2', 'Pilot']]);
  const history = [{ belief_id: 'b1', text: 'Per seat pricing preferred', changed_at: '2026-10-12T00:00:00Z' }];
  const m = buildMemory({ beliefs, topics, history }, ctx);
  assert.deepEqual(m.topics.map((t) => [t.topic, t.mentions]), [['Pricing', 6], ['Pilot', 2]]);
  assert.equal(m.topics[0].stands, 'Usage based pricing preferred');
  assert.deepEqual(m.topics[0].accounts, ['Northwind', 'Fernway']);
  assert.deepEqual(m.shifts, [{ topic: 'Pricing', account: 'Northwind', before: 'Per seat pricing preferred', now: 'Usage based pricing preferred', since: '2026-10-12' }]);
  assert.deepEqual(m.pulse.map((p) => [p.label, p.count]), [['Pricing', 2], ['Objection', 1], ['Buying signal', 1]]);
});

test('activity counts emails and meetings per week', () => {
  const w = weeklyActivity([{ at: '2026-11-12T10:00:00Z', kind: 'email' }, { at: '2026-11-11T10:00:00Z', kind: 'meeting' }, { at: '2026-01-01T00:00:00Z', kind: 'email' }], { now: NOW, days: 14 });
  assert.equal(w.length, 2);
  assert.deepEqual(w.map((x) => [x.email, x.meeting]), [[0, 0], [1, 1]]);
});

const inputs = { facts: [], tasks: [], activity: [{ entity_id: 'p1', at: '2026-11-10T10:00:00Z', kind: 'email' }], entities: ctx.entities, employer: ctx.employer };
const memory = { beliefs: [{ id: 'b1', topic_id: 't1', scope_entity_id: 'p1', text: 'Usage based pricing preferred', proof_count: 3, last_said_at: '2026-11-01T00:00:00Z', tags: ['pricing'] }], topics: new Map([['t1', 'Pricing']]), history: [] };

test('the model writes the headline, notes and steps; an answer without three steps is not used', () => {
  const r = buildBackfillReport(inputs, memory, { now: NOW, days: 90, sources: ['Gmail'] });
  assert.equal(r.written_by, 'rules');
  assert.match(r.headline, /Pricing/);
  const ok = withBackfillWriting(r, JSON.stringify({ headline: 'Pricing dominates — usage based is preferred.', notes: { topics: 'Pricing leads.', bogus: 'x' },
    next_steps: [{ text: 'Send pricing', account_id: 'nope' }, { text: 'Book the pilot' }, { text: 'Follow up' }] }), 'm');
  assert.equal(ok.headline, 'Pricing dominates, usage based is preferred.');
  assert.deepEqual(Object.keys(ok.notes), ['topics']);
  assert.equal(ok.next_steps[0].account, null, 'only an account in the report is named');
  assert.equal(withBackfillWriting(r, '{"headline":"x","next_steps":[{"text":"a"}]}'), null);
  assert.equal(withBackfillWriting(r, 'not json'), null);
});

test('the page uses the kit, escapes text and leaves out sections with nothing in them', () => {
  const r = buildBackfillReport(inputs, { ...memory, beliefs: [{ ...memory.beliefs[0], text: '<script>alert(1)</script>' }] }, { now: NOW, days: 90, sources: ['Gmail'] });
  const html = renderBackfillHtml(r);
  assert.match(html, /ownable-headline/);
  assert.match(html, />Topics</);
  assert.doesNotMatch(html, />Shifts</);
  assert.doesNotMatch(html, /span-4"><h3 class="ownable-tile-title">Commitments/);
  assert.match(html, /1 conversation read/);
  assert.doesNotMatch(html, /<script>alert/);
  assert.match(html, /Gmail · /);
});

test('a finished history read saves one private report on the job; a live read none (GET-1340)', async () => {
  const updates = [];
  const db = { from: () => { const c = { select: () => c, eq: () => c, maybeSingle: async () => ({ data: { state: { own_model: { owner_user_id: 'u' } } } }), update: (v) => { updates.push(v); return c; }, then: (r) => r({ error: null }) }; return c; } };
  const saved = [];
  const deps = { load: async () => inputs, loadMemory: async () => memory, sources: async () => ['Gmail'],
    write: async () => JSON.stringify({ headline: 'Pricing leads.', next_steps: [{ text: 'a' }, { text: 'b' }, { text: 'c' }] }),
    save: async (_db, ws, owner, input) => { saved.push({ ws, owner, input }); return { id: 'r1' }; } };
  const job = { job_id: 'j', workspace_id: 'w', window_days: 90, state: { own_model: { owner_user_id: 'u' } } };
  assert.equal(await writeBackfillReport(db, job, { now: NOW, deps }), 'r1');
  assert.equal(saved[0].owner, 'u');
  assert.equal(saved[0].input.kind, 'report');
  assert.equal(saved[0].input.visibility, 'private');
  assert.equal(saved[0].input.title, 'Backfill report · 3 months');
  assert.equal(updates[0].state.report_artifact_id, 'r1');
  assert.equal(await writeBackfillReport(db, { ...job, state: { ...job.state, live: true } }, { now: NOW, deps }), null);
  assert.equal(await writeBackfillReport(db, { ...job, state: { ...job.state, report_artifact_id: 'r0' } }, { now: NOW, deps }), 'r0');
  assert.equal(saved.length, 1);
});
