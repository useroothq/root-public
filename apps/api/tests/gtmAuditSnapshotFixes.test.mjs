// GET-1778: what running the audit on an agent's CRM snapshot turned up (records mode and count mode).
// Pure: no database. Invented names only (Harborline, Fernpoint, Lumen, .example domains).
//
// Run: node --test apps/api/tests/gtmAuditSnapshotFixes.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { monthsBefore } from '@useroothq/core';
import { RULES, runChecks, runCounts } from '../src/lib/gtmAudit/rules.mjs';
import { countPlan, NOT_COUNTABLE } from '../src/lib/gtmAudit/countPlan.mjs';
import { interviewAudit, CAUSES } from '../src/lib/gtmAudit/interview.mjs';
import { runAgentAudit, runGtmAudit, answerGtmAudit } from '../src/lib/gtmAudit/index.mjs';
import { latestKeptSnapshot } from '../src/lib/gtmAudit/agentSnapshot.mjs';
import { winLossFromSnapshot } from '../src/lib/agentCrm.mjs';

const NOW = Date.parse('2026-12-01T09:00:00Z');
const DAY = 86400000;
const ago = (d) => new Date(NOW - d * DAY).toISOString();
const ahead = (d) => new Date(NOW + d * DAY).toISOString();

let n = 0;
const deal = (o = {}) => ({ id: `d${++n}`, name: `Harborline ${n}`, amount: 10000, pipeline_id: 'p', stage: 'discovery', stage_label: 'Discovery',
  close_date: ahead(30), opened_at: ago(60), owner_id: 'o1', account_id: 'a1', lost_reason: null, archived: false, last_touch_at: ago(3), ...o });
const snap = (deals, extra = {}) => ({ as_of: new Date(NOW).toISOString(), source: 'agent_connector', deals, accounts: [], stage_history: [], icp: { written: true, scored: false }, ...extra });
const byId = (results) => Object.fromEntries(results.map(r => [r.id, r]));

// ── 1. PIPE-07 with no owners ──
test('PIPE-07 is not applicable when no open deal has an owner, never green', () => {
  const deals = [
    ...Array.from({ length: 6 }, () => deal({ owner_id: null, last_touch_at: ago(2) })),
    ...Array.from({ length: 5 }, () => deal({ owner_id: null, last_touch_at: ago(200) })),
  ];
  const r = byId(runChecks(snap(deals), { now: NOW }))['PIPE-07'];
  assert.equal(r.status, 'not_applicable');
  assert.equal(r.rag, null);
  const { interview } = interviewAudit(snap(deals), [], { now: NOW });
  assert.ok(!interview.working.some(w => w.rule_id === 'PIPE-07'), 'not listed as working');
});

// ── 2. not_yet_checked after the interview ──
test('not_yet_checked drops what people can say once the interview answered it', () => {
  const s = snap(Array.from({ length: 4 }, () => deal()));
  const before = interviewAudit(s, [], { now: NOW }).audit.not_yet_checked;
  assert.ok(before.some(x => /written exit criteria/.test(x)));
  const answers = [['Q-EXIT', 'written'], ['Q-FORECAST', 'crm'], ['Q-REVIEW', 'weekly']]
    .map(([question_id, choice]) => ({ question_id, choice, round: 1, at: new Date(NOW).toISOString() }));
  const after = interviewAudit(s, answers, { now: NOW }).audit.not_yet_checked;
  assert.ok(!after.some(x => /exit criteria|forecast is built|pipeline review/.test(x)), JSON.stringify(after));
  const partial = interviewAudit(s, answers.slice(0, 1), { now: NOW }).audit.not_yet_checked;
  assert.ok(partial.some(x => /where the forecast is built, a weekly pipeline review/.test(x)), JSON.stringify(partial));
  assert.ok(!partial.some(x => /exit criteria/.test(x)));
});

// ── 3. the ICP checks on a snapshot: no mode promises a score the other cannot give ──
test('a snapshot carries no ICP score in either mode, and neither mode says the other gives one', () => {
  const recordsReason = byId(runChecks(snap([deal()]), { now: NOW }))['ICP-06'].reason;
  assert.match(recordsReason, /synced to Root/);
  for (const id of ['ICP-02', 'ICP-03', 'ICP-05', 'ICP-06']) {
    assert.doesNotMatch(NOT_COUNTABLE[id], /records mode gives|send the records/i, id);
    assert.match(NOT_COUNTABLE[id], /synced to Root/, id);
  }
});

// ── 4. every red check's cause question has real choices ──
test('every rule a cause question can be asked about offers real causes, not only other and unknown', () => {
  for (const r of RULES) {
    if (r.id === 'PIPE-07') continue; // it carries a suspected cause, so no cause question is asked
    const choices = CAUSES[r.id] ?? [];
    assert.ok(choices.filter(c => c !== 'other' && c !== 'unknown').length >= 2, r.id);
  }
});

// ── 5. PIPE-01 in count mode ──
test('count mode counts quiet deals from the CRM\'s last-contacted date (or created date when never contacted), at quiet_after_days (GET-1826)', () => {
  const plan = countPlan(RULES, { crm: 'hubspot', now: NOW });
  const c = plan.checks.find(x => x.rule_id === 'PIPE-01');
  assert.ok(c, 'PIPE-01 is countable');
  assert.ok(!plan.not_countable.some(x => x.rule_id === 'PIPE-01'));
  const f = c.affected.body.filterGroups[0].filters.find(x => x.propertyName === 'notes_last_contacted');
  assert.equal(f.operator, 'LT');
  assert.equal(Number(f.value), NOW - 21 * DAY, 'the registry default, quiet_after_days 21');
  const never = c.affected.body.filterGroups[1].filters;
  assert.ok(never.some(x => x.propertyName === 'notes_last_contacted' && x.operator === 'NOT_HAS_PROPERTY'));
  assert.equal(Number(never.find(x => x.propertyName === 'createdate').value), NOW - 21 * DAY, 'a deal never contacted counts from when it was created');
  const sf = countPlan(RULES, { crm: 'salesforce', now: NOW }).checks.find(x => x.rule_id === 'PIPE-01');
  assert.match(sf.affected, /LastActivityDate < LAST_N_DAYS:21/);
  assert.match(sf.affected, /CreatedDate < LAST_N_DAYS:21/);
  // The workspace's own setting reaches the queries.
  const slow = countPlan(RULES, { crm: 'hubspot', now: NOW, settings: { quiet_after_days: 45 } }).checks.find(x => x.rule_id === 'PIPE-01');
  assert.equal(Number(slow.affected.body.filterGroups[0].filters.find(x => x.propertyName === 'notes_last_contacted').value), NOW - 45 * DAY);

  const scored = byId(runCounts({ mode: 'counts', icp: { written: true }, checks: { 'ACT-01': { eligible: 20, affected: 2 }, 'PIPE-01': { eligible: 20, affected: 6, sample_ids: [] } } }, { now: NOW }))['PIPE-01'];
  assert.equal(scored.status, 'ok');
  assert.equal(scored.affected, 6);
  assert.equal(scored.extra.threshold_days, 21);
  assert.equal(byId(runCounts({ mode: 'counts', metric_settings: { quiet_after_days: 45 }, icp: { written: true }, checks: { 'PIPE-01': { eligible: 20, affected: 6 } } }, { now: NOW }))['PIPE-01'].extra.threshold_days, 45);
  // Fewer than half the open deals carry a last-contacted date (ACT-01: 14 of 20 never contacted): quiet cannot be told from unrecorded.
  const thin = byId(runCounts({ mode: 'counts', icp: { written: true }, checks: { 'ACT-01': { eligible: 20, affected: 14 }, 'PIPE-01': { eligible: 20, affected: 16 } } }, { now: NOW }))['PIPE-01'];
  assert.equal(thin.status, 'not_assessed');
});

// ── 6 + the re-test: a count run never replaces a records reading, and re-runs read the records ──
function memoryStore() {
  const s = { kept: [], readings: new Map() };
  const key = (r) => `${r.taken_on}|${r.rubric_version}`;
  s.store = {
    loadAnswers: async () => [], lastReadingBefore: async () => null, listReadings: async () => [...s.readings.values()],
    saveReading: async (_s, _w, r) => { s.readings.set(key(r), r); },
    readingOn: async (_s, _w, takenOn, rubricVersion) => s.readings.get(`${takenOn}|${rubricVersion}`) ?? null,
    keepSnapshot: async (_s, _w, snapshot) => { s.kept.push(JSON.parse(JSON.stringify(snapshot))); return `snap-${s.kept.length}`; },
    workspaceIcp: async () => ({ written: true }),
    loadIcpCriteria: async () => ({ criteria: [] }),
  };
  return s;
}
const agentRecords = () => ({
  as_of: new Date(NOW).toISOString(),
  deals: Array.from({ length: 8 }, (_, i) => ({ id: `h${i}`, name: i === 0 ? 'Fernpoint renewal' : `Fernpoint ${i}`, amount: 5000, stage: 'demo', is_closed: false,
    close_date: ahead(20), opened_at: ago(50), owner_id: 'o1', account_id: 'a1', last_touch_at: i < 3 ? ago(150) : ago(2) })),
  accounts: [{ id: 'a1', name: 'Fernpoint', domain: 'fernpoint.example', owner_id: 'o1' }],
});

test('a same-day count run keeps the records reading; the count run says why it was not kept', async () => {
  const m = memoryStore();
  const rec = await runAgentAudit(null, 'ws', { snapshot: agentRecords() }, { now: NOW, store: m.store });
  assert.equal(rec.body.readings.kept, true);
  const cnt = await runAgentAudit(null, 'ws', { counts: { crm: 'hubspot', checks: { 'PIPE-02': { eligible: 8, affected: 0 } } } }, { now: NOW + 3600_000, store: m.store });
  assert.equal(cnt.status, 200);
  assert.equal(cnt.body.readings.kept, false);
  assert.match(cnt.body.readings.reason, /records/);
  const [only] = [...m.readings.values()];
  assert.equal(only.source, 'agent_connector', 'the records reading stands');
  assert.ok(only.results.find(r => r.id === 'PIPE-01').status === 'ok');
  // A count run on a day with no records reading is kept as usual.
  const m2 = memoryStore();
  const c2 = await runAgentAudit(null, 'ws', { counts: { crm: 'hubspot', checks: { 'PIPE-02': { eligible: 8, affected: 0 } } } }, { now: NOW, store: m2.store });
  assert.equal(c2.body.readings.kept, true);
});

function fakeSnapshots(rows) {
  const q = {
    filters: [], ordered: null, n: null,
    select() { return q; },
    eq(k, v) { q.filters.push([k, v]); return q; },
    order(k, o) { q.ordered = [k, o]; return q; },
    limit(x) {
      const data = rows.filter(r => q.filters.every(([k, v]) => r[k] === v))
        .sort((a, b) => Date.parse(b.taken_at) - Date.parse(a.taken_at)).slice(0, x);
      q.filters = [];
      return Promise.resolve({ data, error: null });
    },
  };
  return { from: () => q };
}

test('the re-run and the roadmap read the newest records snapshot over a newer count one', async () => {
  const records = { as_of: ago(2), source: 'agent_connector', deals: [deal()], accounts: [], stage_history: [] };
  const db = fakeSnapshots([
    { id: 'c1', workspace_id: 'ws', source: 'agent_count', taken_at: ago(0), snapshot: { mode: 'counts', source: 'agent_count', checks: {} } },
    { id: 'r1', workspace_id: 'ws', source: 'agent_connector', taken_at: ago(2), snapshot: records },
  ]);
  assert.equal((await latestKeptSnapshot(db, 'ws')).kept_snapshot_id, 'r1');
  const onlyCounts = fakeSnapshots([{ id: 'c1', workspace_id: 'ws', source: 'agent_count', taken_at: ago(0), snapshot: { mode: 'counts', source: 'agent_count', checks: {} } }]);
  assert.equal((await latestKeptSnapshot(onlyCounts, 'ws')).kept_snapshot_id, 'c1', 'no records snapshot: the count one');
  assert.equal(await latestKeptSnapshot(fakeSnapshots([]), 'ws'), null);
});

// ── 7. audit_answers is the interview, not the whole register ──
test('audit_answers answers with the interview and the scorecard, not every record; full gives everything', async () => {
  const m = memoryStore();
  const s = snap(Array.from({ length: 6 }, () => deal()));
  let criteriaRead = 0;
  const store = { ...m.store, loadIcpCriteria: async () => { criteriaRead++; return { criteria: [] }; } };
  const r = await answerGtmAudit(null, 'ws', { answers: [{ question_id: 'Q-FORECAST', choice: 'crm' }] }, { now: NOW, load: async () => s, store, save: async () => {} });
  assert.equal(r.status, 200);
  assert.ok(r.body.interview && r.body.scorecard);
  assert.equal(r.body.results, undefined);
  assert.equal(r.body.icp_criteria, undefined);
  assert.equal(criteriaRead, 0, 'the ICP criteria are not read for an answer round');
  assert.match(r.body.full_audit, /metrics/);
  const full = await answerGtmAudit(null, 'ws', { answers: [{ question_id: 'Q-REVIEW', choice: 'weekly' }], full: true }, { now: NOW, load: async () => s, store, save: async () => {} });
  assert.ok(Array.isArray(full.body.results));
  assert.ok(full.body.icp_criteria);
});

// ── one window: calendar months, for win/loss and the audit ──
test('the last N months are calendar months, the same in win/loss and the audit', () => {
  assert.equal(new Date(monthsBefore(NOW, 12)).toISOString(), '2025-12-01T09:00:00.000Z');
  assert.equal(new Date(monthsBefore(Date.parse('2026-03-31T00:00:00Z'), 1)).toISOString(), '2026-02-28T00:00:00.000Z');
  assert.equal(new Date(monthsBefore(Date.parse('2026-01-15T00:00:00Z'), 18)).toISOString(), '2024-07-15T00:00:00.000Z');
  // Inside 12 calendar months but outside 360 days; and one just outside.
  const lost = [
    deal({ stage: 'closed_lost', close_date: '2025-12-03T00:00:00Z', lost_reason: null }),
    deal({ stage: 'closed_lost', close_date: '2025-11-30T00:00:00Z', lost_reason: null }),
    deal({ stage: 'closed_lost', close_date: ago(10), lost_reason: 'Price' }),
  ];
  const pipe04 = byId(runChecks(snap(lost), { now: NOW }))['PIPE-04'];
  const wl = winLossFromSnapshot(snap(lost), { months: 12, now: NOW });
  assert.equal(pipe04.eligible, 2);
  assert.equal(wl.headline.lost, pipe04.eligible);
  assert.equal(wl.window.from, '2025-12-01T09:00:00.000Z');
});

test('metrics { kind: "audit" } with nothing synced re-runs on the snapshot the agent sent, records first', async () => {
  const m = memoryStore();
  const records = { as_of: ago(1), source: 'agent_connector', deals: [deal(), deal()], accounts: [], stage_history: [], kept_snapshot_id: 'r1' };
  const store = { ...m.store, loadWarehouse: async () => ({ source: 'warehouse', deals: [], accounts: [], stage_history: [] }), latestKeptSnapshot: async () => records };
  const audit = await runGtmAudit(null, 'ws', { now: NOW, store });
  assert.equal(audit.snapshot.source, 'agent_connector');
  assert.equal(audit.snapshot.counts.deals, 2);
  assert.equal(audit.snapshot.kept_snapshot_id, 'r1');
});

// ── found in the fresh review ──
test('count mode: no open deal with a last-contacted date is not assessed, never not applicable', () => {
  const none = byId(runCounts({ mode: 'counts', icp: { written: true }, checks: { 'PIPE-02': { eligible: 20, affected: 1 }, 'PIPE-01': { eligible: 0, affected: 0 } } }, { now: NOW }))['PIPE-01'];
  assert.equal(none.status, 'not_assessed');
  const noOpen = byId(runCounts({ mode: 'counts', icp: { written: true }, checks: { 'PIPE-02': { eligible: 0, affected: 0 }, 'PIPE-01': { eligible: 0, affected: 0 } } }, { now: NOW }))['PIPE-01'];
  assert.equal(noOpen.status, 'not_applicable', 'no open deals at all is still not applicable');
  // The plan since GET-1826: every open deal is eligible, and ACT-01 says none was ever contacted.
  const never = byId(runCounts({ mode: 'counts', icp: { written: true }, checks: { 'ACT-01': { eligible: 20, affected: 20 }, 'PIPE-01': { eligible: 20, affected: 20 } } }, { now: NOW }))['PIPE-01'];
  assert.equal(never.status, 'not_assessed');
});

test('an empty warehouse reading earlier the same day does not stop a count run from being kept', async () => {
  const m = memoryStore();
  const store = { ...m.store, loadWarehouse: async () => ({ source: 'warehouse', deals: [], accounts: [], stage_history: [] }), latestKeptSnapshot: async () => null };
  const empty = await runGtmAudit(null, 'ws', { now: NOW, store });
  assert.equal(empty.readings.kept, true);
  const cnt = await runAgentAudit(null, 'ws', { counts: { crm: 'hubspot', checks: { 'PIPE-02': { eligible: 8, affected: 0 } } } }, { now: NOW + 3600_000, store });
  assert.equal(cnt.body.readings.kept, true, JSON.stringify(cnt.body.readings));
});

test('a reader held to a book never falls back to the whole-CRM snapshot the agent sent', async () => {
  const m = memoryStore();
  const records = { as_of: ago(1), source: 'agent_connector', deals: [deal(), deal()], accounts: [], stage_history: [], kept_snapshot_id: 'r1' };
  const store = { ...m.store, loadWarehouse: async () => ({ source: 'warehouse', deals: [], accounts: [], stage_history: [] }), latestKeptSnapshot: async () => records };
  const audit = await runGtmAudit(null, 'ws', { now: NOW, store, area: 'pipeline', scope: { member: { userId: 'u1' }, book: ['e1'], hidden: [] } });
  assert.equal(audit.snapshot.source, 'warehouse');
  assert.equal(audit.snapshot.counts.deals, 0);
  assert.ok(audit.snapshot.caveats.some(c => /whole CRM/.test(c)));
});

test('PIPE-07 judges concentration among real owners: unowned quiet deals are nobody\'s book', () => {
  const deals = [
    ...Array.from({ length: 6 }, () => deal({ owner_id: 'o1', last_touch_at: ago(2) })),
    ...Array.from({ length: 2 }, () => deal({ owner_id: 'o2', last_touch_at: ago(2) })),
    ...Array.from({ length: 5 }, () => deal({ owner_id: null, last_touch_at: ago(200) })),
    ...Array.from({ length: 3 }, () => deal({ owner_id: 'o2', last_touch_at: ago(200) })),
  ];
  const r = byId(runChecks(snap(deals), { now: NOW }))['PIPE-07'];
  assert.equal(r.extra.owner_id, 'o2', 'the owner behind the unowned bucket is seen');
  const allUnowned = [
    ...Array.from({ length: 6 }, () => deal({ owner_id: 'o1', last_touch_at: ago(2) })),
    ...Array.from({ length: 4 }, () => deal({ owner_id: null, last_touch_at: ago(200) })),
  ];
  assert.equal(byId(runChecks(snap(allUnowned), { now: NOW }))['PIPE-07'].status, 'not_applicable');
});
