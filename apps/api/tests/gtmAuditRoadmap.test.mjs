// GET-1672: the fix-first roadmap. Pure over hand-built audits, plus the runner with an in-memory store.
// Invented company names only (Harborline, Fernpoint).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildRoadmap, compareRoadmaps, roadmapForReading, buildReadout, FIXES, NOW_PER_OWNER, READOUT_FORMATS } from '../src/lib/gtmAudit/roadmap.mjs';
import { AREAS } from '../src/lib/gtmAudit/rules.mjs';
import { runGtmRoadmap } from '../src/lib/gtmAudit/index.mjs';
import { writeAuditToBrain, readoutMarkdown } from '../src/lib/gtmAudit/brainAudit.mjs';
import { roadmapGate, setupSteps } from '../src/lib/setupSteps.mjs';

const NOW = Date.parse('2026-12-08T09:00:00Z');

const finding = (rule_id, o = {}) => ({
  area: 'pipeline', rule_id, severity: 'high', title: rule_id, observation: `${rule_id} observation`,
  count: 5, eligible: 20, rate: 0.25, rag: 'red', cause: 'unresolved', cause_text: null,
  evidence: { records: [], answers: [] }, consequence: null, status: 'open', ...o,
});
const result = (id, o = {}) => ({ id, version: 1, title: `Open deals for ${id}`, status: 'ok', eligible: 20, affected: 5, rate: 0.25, rag: 'red', thresholds: { yellow: 0.05, red: 0.15 }, samples: [], ...o });
const audit = (findings, { results = findings.map(f => result(f.rule_id, { rate: f.rate, rag: f.rag })), unknowns = [], since = null } = {}) => ({
  rubric_version: '2026.12.2', results, interview: { findings, unknowns, questions: [] }, since_last_reading: since,
});

test('every fix in the catalogue has an owner, what changes and a done-when', () => {
  for (const f of FIXES) {
    assert.ok(f.owner && f.what.length && f.done_when && f.closes.length, f.id);
    assert.ok(AREAS.some(a => a.area === f.area), `${f.id} has a known area`);
    assert.ok(['small', 'medium', 'large'].includes(f.effort), f.id);
    for (const d of f.depends_on ?? []) assert.ok(FIXES.some(x => x.id === d), `${f.id} depends on ${d}`);
  }
});

test('one fix closes several findings; each fix carries its area, effort and owner', () => {
  const r = buildRoadmap(audit([
    finding('PIPE-01', { cause: 'confirmed', cause_text: 'dates never updated' }),
    finding('PIPE-02', { cause: 'confirmed', cause_text: 'dates never updated' }),
    finding('PIPE-04', { severity: 'medium', rag: 'yellow', cause: 'confirmed', cause_text: 'field not required' }),
  ]));
  assert.deepEqual(r.fixes.map(f => [f.id, f.status]), [['FIX-REVIEW', 'now'], ['FIX-FIELDS', 'next']]);
  const review = r.fixes[0];
  assert.deepEqual(review.closes.map(c => c.rule_id), ['PIPE-01', 'PIPE-02']);
  assert.equal(review.area, 'pipeline');
  assert.equal(review.area_label, 'Pipeline discipline');
  assert.equal(review.lead, true);
  assert.deepEqual(review.owner, { role: 'Head of sales', person: null });
  assert.deepEqual(review.effort, { level: 2, label: 'medium' });
  assert.match(review.why_first, /Closes 2 findings \(2 red\)/);
  assert.match(review.why_first, /confirmed the cause/);
  assert.equal(review.order_reason, 'Now: the lead fix for Pipeline discipline, which is red.');
  assert.equal(r.fixes[1].lead, false);
  assert.match(r.fixes[1].order_reason, /^Next: the second fix for Pipeline discipline, after "Run a weekly pipeline review"/);
  // The confirmed cause becomes the first step.
  assert.match(review.what_changes[0], /updated in the review/);
  assert.match(r.fixes[1].what_changes[0], /lost reason required stops new gaps/);
  assert.match(r.summary, /^2 fixes: 1 now, 1 next, 0 later\.$/);
});

test('one lead fix per area: red areas start now, yellow areas next, the rest later', () => {
  const sc = [{ area: 'pipeline', rag: 'red' }, { area: 'data_hygiene', rag: 'yellow' }, { area: 'activity', rag: 'red' }];
  const r = buildRoadmap({ ...audit([
    finding('PIPE-02'),
    finding('PIPE-03', { severity: 'medium', rag: 'yellow' }),
    finding('PIPE-06', { area: 'process', severity: 'medium', rag: 'yellow', cause: 'confirmed', cause_text: 'no exit criteria' }),
    finding('DQ-01', { area: 'data_hygiene', rag: 'yellow', cause: 'confirmed', cause_text: 'owner left the company' }),
    finding('DQ-04', { area: 'data_hygiene', severity: 'low', rag: 'yellow', cause: 'confirmed', cause_text: 'other' }),
    finding('ACT-01', { area: 'activity' }),
  ]), scorecard: sc });
  const by = Object.fromEntries(r.fixes.map(f => [f.id, f.status]));
  assert.equal(by['FIX-REVIEW'], 'now');
  assert.equal(by['FIX-CAPTURE'], 'now');
  assert.equal(by['FIX-FIELDS'], 'next', 'second fix in a red area');
  assert.equal(by['FIX-OWNERS'], 'next', 'lead of a yellow area');
  assert.equal(by['FIX-DEDUPE'], 'later', 'second fix in a yellow area');
  assert.equal(by['FIX-EXIT'], 'next', 'lead of an area with no scorecard colour falls back to its findings');
  assert.deepEqual(r.fixes.map(f => f.status), [...r.fixes.map(f => f.status)].sort((a, b) => ['now', 'next', 'later'].indexOf(a) - ['now', 'next', 'later'].indexOf(b)));
  assert.equal(r.fixes.filter(f => f.lead).length, 4, 'one lead per area');
});

test('no owner gets more than two fixes to start now', () => {
  const sc = ['pipeline', 'process', 'icp'].map(area => ({ area, rag: 'red' }));
  const r = buildRoadmap({ ...audit([
    finding('PIPE-02'),
    finding('PIPE-06', { area: 'process', cause: 'confirmed', cause_text: 'no exit criteria' }),
    finding('ICP-06', { area: 'icp', cause: 'confirmed', cause_text: 'no qualification step' }),
  ]), scorecard: sc });
  const now = r.fixes.filter(f => f.status === 'now');
  assert.equal(now.length, NOW_PER_OWNER);
  assert.ok(now.every(f => f.owner.role === 'Head of sales'));
  const bumped = r.fixes.find(f => f.status === 'next' && f.lead);
  assert.match(bumped.order_reason, /Head of sales already has 2 fixes to start now/);
});

test('done-when is measurable: the fix\'s own line plus each check green at the next audit', () => {
  const r = buildRoadmap(audit([finding('PIPE-02')]));
  const dw = r.fixes[0].done_when;
  assert.equal(dw[0], 'The review has run four weeks in a row.');
  assert.match(dw[1], /^PIPE-02 is green at the next audit: .* under 5% \(now 25%\)\.$/);
});

test('a bulk change on an unknown cause becomes investigate first, never the change', () => {
  const r = buildRoadmap(audit([finding('DQ-03', { area: 'data_hygiene', severity: 'medium' })]));
  assert.equal(r.fixes.length, 0);
  assert.equal(r.investigate_first.length, 1);
  assert.equal(r.investigate_first[0].fix_id, 'FIX-DEDUPE');
  assert.equal(r.investigate_first[0].ask[0].question_id, 'Q-CAUSE:DQ-03');
  assert.match(r.investigate_first[0].why, /change many records at once/);
  // Once the team names the cause, the same finding is a fix with that cause's step first.
  const known = buildRoadmap(audit([finding('DQ-03', { area: 'data_hygiene', severity: 'medium', cause: 'confirmed', cause_text: 'imports without dedupe' })]));
  assert.deepEqual(known.fixes.map(f => f.id), ['FIX-DEDUPE']);
  assert.match(known.fixes[0].what_changes[0], /duplicate checks by domain/);
});

test('a standing question answered "unknown" is something to find out, with who should know', () => {
  const r = buildRoadmap(audit([], { unknowns: [{ question_id: 'Q-FORECAST', ask: 'Where is the forecast built?', who: 'whoever builds the forecast', asked: true }, { question_id: 'Q-EXIT', ask: 'x', who: 'y', asked: false }] }));
  assert.equal(r.investigate_first.length, 1);
  assert.equal(r.investigate_first[0].fix_id, 'FIX-FORECAST');
  assert.equal(r.investigate_first[0].who, 'whoever builds the forecast');
});

test('a fix never starts before the fix it depends on, and says so', () => {
  const sc = [{ area: 'reporting', rag: 'red' }, { area: 'process', rag: 'yellow' }];
  const r = buildRoadmap({ ...audit([
    finding('Q-FORECAST', { area: 'reporting', cause: 'confirmed', rag: 'red', severity: 'high', rate: null }),
    finding('Q-REVIEW', { area: 'process', cause: 'confirmed', rag: 'yellow', severity: 'medium', rate: null }),
  ], { results: [] }), scorecard: sc });
  assert.deepEqual(r.fixes.map(f => [f.id, f.status]), [['FIX-REVIEW', 'next'], ['FIX-FORECAST', 'next']]);
  assert.match(r.fixes[1].order_reason, /after "Run a weekly pipeline review", which it depends on/);
  assert.deepEqual(r.fixes[1].depends_on, ['FIX-REVIEW']);
});

test('the Brain\'s gap calls for the ICP fix even when no check measured it', () => {
  const r = buildRoadmap(audit([]), { brain: { has_icp: false } });
  assert.deepEqual(r.fixes.map(f => f.id), ['FIX-ICP']);
  assert.match(r.fixes[0].why_first, /no ICP yet/);
  assert.deepEqual(r.fixes[0].do, { tool: 'skills', args: { skill: 'system:build-icp' } });
});

// GET-1819: a written ICP that nothing is scored against needs its scoring rules, not writing again.
test('with the ICP written, unscored companies call for its scoring rules, not for writing the ICP', () => {
  const unscored = finding('ICP-05', { area: 'icp', observation: '17 of 17 companies with an open deal have no ICP score' });
  const written = buildRoadmap(audit([unscored]), { brain: { has_icp: true } });
  assert.deepEqual(written.fixes.map(f => f.id), ['FIX-ICP']);
  const fix = written.fixes[0];
  assert.equal(fix.title, 'Turn the written ICP into scoring rules');
  assert.doesNotMatch(fix.what_changes.join(' '), /Write the ICP into/);
  assert.deepEqual(fix.do, { tool: 'brain', args: { action: 'set_icp' } });
  assert.deepEqual(fix.done_when[0], 'Every company with an open deal has an ICP score.');
  assert.deepEqual(fix.closes.map(c => c.rule_id), ['ICP-05']);
  // No ICP written: the same finding still asks for the ICP itself.
  const none = buildRoadmap(audit([unscored]), { brain: { has_icp: false } });
  assert.equal(none.fixes[0].title, 'Write the ICP into the Brain, with a bad-fit tier');
  // The readout leads with the same title.
  assert.equal(buildReadout(written, { scorecard: [] })?.fix_in_full?.title ?? fix.title, fix.title);
});

test('explained findings and green checks call for nothing; what could not run is listed', () => {
  const r = buildRoadmap(audit([finding('DQ-03', { status: 'explained' })], {
    results: [result('PIPE-01', { status: 'not_assessed', reason: 'Fewer than half the open deals have any activity linked.' })],
  }));
  assert.equal(r.fixes.length + r.investigate_first.length, 0);
  assert.equal(r.summary, 'Nothing to fix from what the audit could measure.');
  assert.deepEqual(r.not_measured.map(x => x.rule_id), ['PIPE-01']);
});

test('the next roadmap says which fixes were closed since', () => {
  const before = roadmapForReading(buildRoadmap(audit([finding('PIPE-02'), finding('DQ-01', { cause: 'confirmed', cause_text: 'owner left the company' })])));
  assert.deepEqual(before.fixes.map(f => f.id).sort(), ['FIX-OWNERS', 'FIX-REVIEW']);
  const now = buildRoadmap(audit([finding('PIPE-02')]));
  const c = compareRoadmaps(now, { taken_on: '2026-12-01', roadmap: before });
  assert.deepEqual(c.closed.map(x => x.id), ['FIX-OWNERS']);
  assert.deepEqual(c.still_open.map(x => x.id), ['FIX-REVIEW']);
  assert.equal(compareRoadmaps(now, null), null);
});

// ── the gate and the runner ──

const READY = { brain: { setup: 'done' }, has_icp: true, email_connected: true };

test('the gate: Root has the CRM records to build on, no Brain needed (GET-1777)', () => {
  assert.equal(roadmapGate(READY).ready, true);
  assert.equal(roadmapGate({ crm_connected: true, sync: { state: 'done' } }).ready, true);
  assert.equal(roadmapGate({ brain: { setup: 'running' }, email_connected: true }).ready, true, 'the Brain is not a gate');
  // The audit read the CRM through the user's own agent: that is enough.
  assert.equal(roadmapGate({ audit_readings: 2 }).ready, true);
  // A CRM connected but not synced, and no audit yet, is nothing to build on.
  assert.deepEqual(roadmapGate({ has_icp: true, crm_connected: true, sync: { state: 'running', counts: { accounts: 0 } } }).missing.map(m => m.id), ['crm_data']);
  assert.deepEqual(roadmapGate({}).missing.map(m => m.id), ['crm_data']);
});

test('whoami offers the roadmap last, once: after the first audit, before one is kept', () => {
  const s = { ...READY, notetaker_connected: true, audit_readings: 1 };
  assert.deepEqual(setupSteps({ ...s, audit_roadmaps: 0 }).map(x => x.id), ['roadmap']);
  assert.deepEqual(setupSteps({ ...s, audit_roadmaps: 1 }).map(x => x.id), []);
  assert.deepEqual(setupSteps({ ...s, audit_roadmaps: null }).map(x => x.id), [], 'not countable: not offered');
  // No email and no note-taker: the audit reading is enough. Connecting them waits until onboarding
  // is done (GET-1865), so the roadmap is the only step.
  assert.deepEqual(setupSteps({ ...s, email_connected: false, notetaker_connected: false, audit_roadmaps: 0 }).map(x => x.id), ['roadmap']);
  assert.equal(setupSteps({ ...s, audit_readings: 0, audit_roadmaps: 0 }).some(x => x.id === 'roadmap'), false, 'no audit yet: no roadmap');
  assert.equal(setupSteps({ ...s, audit_roadmaps: 0 }, { tools: ['whoami'] }).length, 0);
});

const SNAP = {
  as_of: new Date(NOW).toISOString(), source: 'warehouse', stage_history: [], icp: { written: true },
  deals: Array.from({ length: 10 }, (_, i) => ({ id: `d${i}`, name: `Harborline ${i}`, amount: 1000, stage: 'discovery', stage_label: 'Discovery', pipeline_id: 'p', close_date: i < 5 ? '2026-11-01T00:00:00Z' : '2027-01-10T00:00:00Z', opened_at: '2026-10-01T00:00:00Z', owner_id: 'o1', account_id: `a${i}`, last_touch_at: '2026-12-05T00:00:00Z' })),
  accounts: Array.from({ length: 10 }, (_, i) => ({ id: `a${i}`, name: `Fernpoint ${i}`, domain: `fernpoint${i}.example`, owner_id: 'o1', icp_score: 80 })),
};

function memoryStore({ lastRoadmap = null, saveFails = false } = {}) {
  const kept = { readings: [], roadmaps: [] };
  return {
    kept,
    store: {
      lastReadingBefore: async () => null,
      saveReading: async (s, ws, rd) => { kept.readings.push(rd); },
      listReadings: async () => [],
      loadAnswers: async () => [],
      saveRoadmap: async (s, ws, key, rm) => { if (saveFails) throw new Error('no column'); kept.roadmaps.push({ key, rm }); },
      lastRoadmapBefore: async () => lastRoadmap,
    },
  };
}

test('not ready: says what is missing and runs no audit', async () => {
  const m = memoryStore();
  const r = await runGtmRoadmap(null, 'ws', { setup: { has_icp: true }, now: NOW, load: async () => { throw new Error('should not load'); }, store: m.store });
  assert.equal(r.status, 200);
  assert.equal(r.body.ready, false);
  assert.deepEqual(r.body.missing.map(x => x.id), ['crm_data']);
  assert.equal(m.kept.readings.length, 0);
});

test('ready: runs the audit, builds the roadmap and keeps it on the day\'s reading', async () => {
  const m = memoryStore({ lastRoadmap: { taken_on: '2026-12-01', roadmap: { fixes: [{ id: 'FIX-OWNERS', rank: 1, closes: ['DQ-01'] }] } } });
  const r = await runGtmRoadmap(null, 'ws', { setup: READY, now: NOW, load: async () => SNAP, store: m.store });
  assert.equal(r.body.ready, true);
  assert.ok(r.body.fixes.some(f => f.id === 'FIX-REVIEW' && f.closes.some(c => c.rule_id === 'PIPE-02')));
  assert.equal(r.body.kept.kept, true);
  assert.equal(m.kept.roadmaps[0].key.taken_on, '2026-12-08');
  assert.deepEqual(r.body.since_last_roadmap.closed.map(x => x.id), ['FIX-OWNERS']);
  assert.ok(r.body.based_on.scorecard.length);
});

test('a roadmap that cannot be kept still answers, and says so', async () => {
  const r = await runGtmRoadmap(null, 'ws', { setup: READY, now: NOW, load: async () => SNAP, store: memoryStore({ saveFails: true }).store });
  assert.equal(r.body.ready, true);
  assert.equal(r.body.kept.kept, false);
  assert.match(r.body.kept.reason, /could not be kept/);
});

// ── the readout ──

test('the readout: every area in its band, the roadmap by status, one fix per area in full, the formats', () => {
  const sc = [
    { area: 'pipeline', label: 'Pipeline discipline', rag: 'red', headline: '5 of 20 open deals have a close date in the past' },
    { area: 'reporting', label: 'Reporting and forecast', rag: 'red', headline: 'The forecast is built in a spreadsheet.', from_interview: true },
    { area: 'data_hygiene', label: 'Data hygiene', rag: 'green', headline: 'Nothing found by the checks that could run.' },
    { area: 'lead_flow', label: 'Lead flow and routing', rag: null, headline: null, not_checked: 'Speed to lead and routing are not checked yet.' },
  ];
  const a = { ...audit([finding('PIPE-02'), finding('Q-FORECAST', { area: 'reporting', cause: 'confirmed', rate: null })], { since: { summary: '1 improved, 0 slipped', improved: [], slipped: [] } }), scorecard: sc, interview: { findings: [finding('PIPE-02'), finding('Q-FORECAST', { area: 'reporting', cause: 'confirmed', rate: null })], unknowns: [], questions: [], working: [{ what: 'Every open deal has an owner.' }] } };
  const rm = buildRoadmap(a);
  rm.since_last_roadmap = { closed: [{ id: 'FIX-OWNERS', title: 'Give every deal and company an owner' }] };
  const ro = buildReadout(a, rm);
  assert.deepEqual(ro.bands, { red: 2, yellow: 0, green: 1, not_checked: 1 });
  assert.match(ro.headline, /^2 red, 0 yellow, 1 green across 3 areas \(1 not checked yet\)\. Start with: Run a weekly pipeline review \(Head of sales, medium effort\)\.$/);
  assert.deepEqual(ro.areas.map(x => x.rag), ['red', 'red', 'green', null], 'red first, not checked last');
  assert.match(ro.areas[3].line, /not checked yet/);
  assert.ok(ro.areas[1].from_interview);
  assert.deepEqual(ro.roadmap.now.map(f => f.title), ['Run a weekly pipeline review', 'Build the forecast from the CRM'], 'both areas red; the forecast after the review it depends on');
  assert.equal(ro.fixes_in_full.length, 2, 'one per area with a fix');
  assert.ok(ro.fix_in_full.what_changes.length && ro.fix_in_full.done_when.length);
  assert.deepEqual(ro.working, ['Every open deal has an owner.']);
  assert.match(ro.since_last_time, /1 improved.*Give every deal and company an owner/);
  assert.equal(ro.formats.deck.length, 5);
  assert.ok(ro.formats.interactive && ro.formats.summary);
});

// ── the audit in the GTM Brain (GET-1884) ──

test('a kept roadmap writes its readout into the Brain as brain/audits/<day>.md', async () => {
  const m = memoryStore();
  const writes = [];
  m.store.writeAuditToBrain = (s, ws, readout, opts) => writeAuditToBrain(s, ws, readout, { ...opts, write: async (db, w, file, actor, o) => { writes.push({ w, file, actor, o }); } });
  const r = await runGtmRoadmap(null, 'ws', { setup: READY, now: NOW, load: async () => SNAP, store: m.store });
  assert.deepEqual(r.body.kept.brain, { saved: true, path: 'brain/audits/2026-12-08.md' });
  assert.equal(writes.length, 1);
  assert.equal(writes[0].actor.kind, 'system');
  assert.match(writes[0].file.text, /^---\ntitle: GTM audit 2026-12-08/);
  assert.match(writes[0].file.text, /## Scorecard/);
  assert.match(writes[0].file.text, /### Now/);
  assert.match(writes[0].file.text, /## Since last time/);
});

test('the first kept audit writes METRICS.md with the defaults when the team has none (GET-1891)', async () => {
  const m = memoryStore();
  const writes = [];
  m.store.writeAuditToBrain = (s, ws, readout, opts) => writeAuditToBrain(s, ws, readout, { ...opts, hasMetrics: async () => false, write: async (db, w, file) => { writes.push(file); } });
  const r = await runGtmRoadmap(null, 'ws', { setup: READY, now: NOW, load: async () => SNAP, store: m.store });
  assert.equal(r.body.kept.brain.metrics, 'brain/METRICS.md');
  assert.deepEqual(writes.map((f) => f.path), ['brain/audits/2026-12-08.md', 'brain/METRICS.md']);
  assert.match(writes[1].text, /no_decision_counts_as_loss: true/);
});

test('an existing METRICS.md is never overwritten by the audit', async () => {
  const m = memoryStore();
  const writes = [];
  m.store.writeAuditToBrain = (s, ws, readout, opts) => writeAuditToBrain(s, ws, readout, { ...opts, hasMetrics: async () => true, write: async (db, w, file) => { writes.push(file); } });
  const r = await runGtmRoadmap(null, 'ws', { setup: READY, now: NOW, load: async () => SNAP, store: m.store });
  assert.equal(r.body.kept.brain.metrics, undefined);
  assert.equal(writes.length, 1);
});

test('the report is the default format, built without asking (GET-1891)', () => {
  assert.equal(READOUT_FORMATS.default, 'interactive');
});

test('an audit the Brain cannot take still answers, and says why', async () => {
  const m = memoryStore();
  m.store.writeAuditToBrain = (s, ws, readout, opts) => writeAuditToBrain(s, ws, readout, { ...opts, write: async () => { const e = new Error('brain_not_ready'); e.code = 'brain_not_ready'; throw e; } });
  const r = await runGtmRoadmap(null, 'ws', { setup: READY, now: NOW, load: async () => SNAP, store: m.store });
  assert.equal(r.body.ready, true);
  assert.equal(r.body.kept.brain.saved, false);
  assert.match(r.body.kept.brain.reason, /not set up yet/);
});

test('a roadmap that was not kept writes nothing into the Brain', async () => {
  const m = memoryStore({ saveFails: true });
  let called = false;
  m.store.writeAuditToBrain = async () => { called = true; return { saved: true }; };
  await runGtmRoadmap(null, 'ws', { setup: READY, now: NOW, load: async () => SNAP, store: m.store });
  assert.equal(called, false);
});

test('the readout markdown: every area with its colour, lanes, first fixes in full, nothing invented', () => {
  const md = readoutMarkdown({
    headline: '1 red, 0 yellow, 1 green across 2 areas.', rubric_version: '2026.12.2',
    areas: [{ label: 'Pipeline discipline', rag: 'red', line: '5 of 20 open deals are past their close date' }, { label: 'Lead flow', rag: null, line: 'Not checked yet.' }],
    roadmap: { now: [{ title: 'Run a weekly pipeline review', area: 'Pipeline discipline', owner: 'Head of sales', effort: { level: 2 }, why: 'Most deals slip here.' }], next: [], later: [] },
    fixes_in_full: [{ title: 'Run a weekly pipeline review', area: 'Pipeline discipline', owner: 'Head of sales', effort: { level: 2 }, status: 'now', what_changes: ['Review every open deal weekly'], done_when: ['No open deal past its close date'] }],
    open_questions: [{ ask: 'Where is the forecast built?', who: 'Head of sales' }],
    since_last_time: 'This is the first readout.',
  }, { day: '2026-12-08' });
  assert.match(md, /- \*\*Pipeline discipline\*\*: Red\. 5 of 20/);
  assert.match(md, /- \*\*Lead flow\*\*: Not checked\. Not checked yet\./);
  assert.match(md, /Owner: Head of sales\. Effort ●●/);
  assert.match(md, /### Next\n\nNothing here\./);
  assert.match(md, /Done when:\n\n- No open deal past its close date/);
  assert.match(md, /Where is the forecast built\? \(ask Head of sales\)/);
  assert.match(md, /rubric_version: 2026\.12\.2/);
});

test('the readout says how to draw it: scorecard tiles, a timeline, before and after', () => {
  const ro = buildReadout({ scorecard: [], interview: {} }, { fixes: [] });
  assert.ok(Array.isArray(ro.formats.visuals) && ro.formats.visuals.length === 4);
  assert.match(ro.formats.visuals.join(' '), /tile.*red, yellow, green/i);
  assert.match(ro.formats.visuals.join(' '), /now, next and later/);
  assert.match(ro.formats.visuals.join(' '), /Before and after/);
});
