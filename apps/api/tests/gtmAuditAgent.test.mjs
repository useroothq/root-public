// GET-1677: the audit on CRM records the user's own agent read through its connector (records mode).
// Pure: no database. An invented portal (Harborline, Fernpoint, .example domains).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateAgentSnapshot, canonicalStage, LIMITS } from '../src/lib/gtmAudit/agentSnapshot.mjs';
import { runAgentAudit, runGtmAudit, answerGtmAudit, auditSnapshotLoader } from '../src/lib/gtmAudit/index.mjs';
import { buildSnapshot } from '../src/lib/gtmAudit/snapshot.mjs';
import { interviewAudit } from '../src/lib/gtmAudit/interview.mjs';
import { postAgentAudit } from '../src/routes/v2/report.mjs';

const NOW = Date.parse('2026-12-01T09:00:00Z');
const DAY = 86400000;
const ago = (d) => new Date(NOW - d * DAY).toISOString();
const ahead = (d) => new Date(NOW + d * DAY).toISOString();

/**
 * One portal, as HubSpot rows (what the agent reads) and as warehouse rows (what our sync would hold).
 * Same deals, same dates: the audit must say the same thing about both.
 */
function portal() {
  const deals = [];
  for (let i = 1; i <= 24; i++) {
    const kind = i <= 14 ? 'open' : i <= 19 ? 'lost' : 'won';
    deals.push({
      id: `d${i}`, name: i === 3 ? 'Harborline renewal' : `Fernpoint deal ${i}`, amount: i % 5 === 0 ? null : 10000 + i * 1000,
      pipeline: 'default', stageId: kind === 'open' ? (i % 2 ? 'appointmentscheduled' : 'presentationscheduled') : kind === 'won' ? 'closedwon' : 'closedlost',
      label: kind === 'open' ? (i % 2 ? 'Discovery' : 'Demo') : kind === 'won' ? 'Closed won' : 'Closed lost',
      canonical: kind === 'open' ? (i % 2 ? 'discovery' : 'demo') : kind === 'won' ? 'closed_won' : 'closed_lost',
      kind,
      close: kind === 'open' ? (i % 4 === 0 ? ago(10) : ahead(20)) : ago(30 + i),
      created: kind === 'won' && i === 20 ? ago(30 + i) : ago(120 + i),
      owner: i % 7 === 0 ? null : `o${i % 3}`,
      company: i % 6 === 0 ? null : `c${i}`,
      lostReason: kind === 'lost' && i % 2 ? 'Price' : null,
      touch: kind === 'open' ? ago(i % 3 === 0 ? 120 : 4 + i) : null,
    });
  }
  const history = deals.flatMap(d => [
    { deal: d.id, stageId: 'appointmentscheduled', label: 'Discovery', canonical: 'discovery', at: ago(110) },
    ...(d.kind !== 'open' || d.stageId === 'presentationscheduled' ? [{ deal: d.id, stageId: 'presentationscheduled', label: 'Demo', canonical: 'demo', at: ago(100 - Number(d.id.slice(1))) }] : []),
    ...(d.kind !== 'open' ? [{ deal: d.id, stageId: d.stageId, label: d.label, canonical: d.canonical, at: ago(30) }] : []),
  ]);
  const companies = deals.filter(d => d.company).map((d, i) => ({ id: d.company, name: `Company ${d.company}`, domain: i === 1 ? 'c1.example' : `${d.company}.example`, owner: i % 5 ? 'o1' : null }));

  const agent = {
    as_of: ago(0),
    deals: deals.map(d => ({
      id: d.id, name: d.name, amount: d.amount == null ? '' : String(d.amount), currency: 'USD', pipeline_id: d.pipeline,
      stage: d.stageId, stage_label: d.label,
      // HubSpot's stage metadata arrives as strings.
      is_closed: d.kind === 'open' ? 'false' : 'true', is_won: d.kind === 'won' ? 'true' : 'false',
      close_date: d.close, opened_at: d.created, owner_id: d.owner, account_id: d.company, lost_reason: d.lostReason,
      last_touch_at: d.touch,
    })),
    stage_history: history.map(h => ({ deal_id: h.deal, stage: h.stageId, stage_label: h.label, changed_at: h.at })),
    accounts: companies.map(c => ({ id: c.id, name: c.name, domain: c.domain, owner_id: c.owner })),
  };
  const warehouse = buildSnapshot({
    now: NOW, icpWritten: true,
    dealRows: deals.map(d => ({
      entity_id: d.id, crm_id: d.id, name: d.name, amount: d.amount, currency: 'USD', pipeline_id: d.pipeline,
      stage: d.canonical, stage_label: d.label, close_date: d.close, opened_at: d.created, owner_id: d.owner,
      account_entity_id: d.company, lost_reason: d.lostReason, archived: false,
    })),
    historyRows: history.map(h => ({ deal_entity_id: h.deal, stage: h.canonical, stage_label: h.label, changed_at: h.at })),
    accountRows: companies.map(c => ({ entity_id: c.id, name: c.name, domain: c.domain, owner_id: c.owner })),
    observations: deals.filter(d => d.touch).map(d => ({ entity_id: d.id, property: 'interaction.meeting_held', observed_at: d.touch })),
  });
  return { agent, warehouse };
}

function memoryStore() {
  const s = { kept: [], readings: [] };
  s.store = {
    loadAnswers: async () => [], lastReadingBefore: async () => null, listReadings: async () => [],
    saveReading: async (_s, _w, r) => { s.readings.push(r); },
    keepSnapshot: async (_s, _w, snap) => { s.kept.push(JSON.parse(JSON.stringify(snap))); return `snap-${s.kept.length}`; },
    latestKeptSnapshot: async () => (s.kept.length ? { ...s.kept.at(-1), kept_snapshot_id: `snap-${s.kept.length}` } : null),
    workspaceIcp: async () => ({ written: true }),
  };
  return s;
}

const ICP_SCORED = ['ICP-02', 'ICP-03', 'ICP-04', 'ICP-05', 'ICP-06', 'ICP-07'];
const comparable = (results) => results.filter(r => !ICP_SCORED.includes(r.id)).map(({ id, status, eligible, affected, rate, rag, samples }) => ({ id, status, eligible, affected, rate, rag, samples }));

test('an agent snapshot gives the same audit as the same portal read through the warehouse', async () => {
  const { agent, warehouse } = portal();
  const m = memoryStore();
  const r = await runAgentAudit(null, 'ws', { snapshot: agent }, { now: NOW, store: m.store });
  assert.equal(r.status, 200);
  const viaWarehouse = await runGtmAudit(null, 'ws', { now: NOW, load: async () => warehouse, store: memoryStore().store });
  assert.deepEqual(comparable(r.body.results), comparable(viaWarehouse.results));
  // Sanity: the fixture really exercises the register.
  const by = Object.fromEntries(r.body.results.map(x => [x.id, x]));
  for (const id of ['PIPE-01', 'PIPE-02', 'PIPE-03', 'PIPE-04', 'PIPE-05', 'PIPE-06', 'PROC-04', 'DQ-01', 'DQ-02', 'DQ-03', 'DQ-05']) {
    assert.equal(by[id].status, 'ok', `${id} ran`);
  }
  assert.ok(by['PIPE-04'].affected > 0 && by['PROC-04'].affected === 1 && by['DQ-03'].affected === 2);
  // No Root ICP score on the agent's companies: the checks that need one say so instead of flagging every company.
  for (const id of ICP_SCORED) assert.equal(by[id].status, 'not_assessed', id);
  assert.equal(by['ICP-01'].status, 'ok', 'whether an ICP is written comes from Root\'s Brain');
});

test('the snapshot is kept with its source, and the reading links to it', async () => {
  const { agent } = portal();
  const m = memoryStore();
  const r = await runAgentAudit(null, 'ws', { snapshot: agent }, { now: NOW, store: m.store });
  assert.equal(m.kept.length, 1);
  assert.equal(m.kept[0].source, 'agent_connector');
  assert.deepEqual(r.body.kept_snapshot, { kept: true, id: 'snap-1', counts: { deals: 24, stage_history_rows: m.kept[0].stage_history.length, companies: 20 }, stripped_fields: {} });
  assert.equal(m.readings[0].source, 'agent_connector');
  assert.equal(m.readings[0].snapshot_id, 'snap-1');
  assert.equal(r.body.snapshot.source, 'agent_connector');
  assert.ok(r.body.interview, 'the interview runs on an agent snapshot too');
});

test('a snapshot that cannot be kept still gets its audit, and says so', async () => {
  const { agent } = portal();
  const m = memoryStore();
  m.store.keepSnapshot = async () => { throw new Error('no table'); };
  const r = await runAgentAudit(null, 'ws', { snapshot: agent }, { now: NOW, store: m.store });
  assert.equal(r.status, 200);
  assert.equal(r.body.kept_snapshot.kept, false);
  assert.match(r.body.kept_snapshot.reason, /could not be kept/);
  assert.equal(m.readings[0].snapshot_id, undefined);
});

test('never content: fields outside the list are dropped before anything is read or kept', async () => {
  const m = memoryStore();
  const r = await runAgentAudit(null, 'ws', { snapshot: {
    deals: [{ id: '1', name: 'Harborline pilot', stage: 'appointmentscheduled', notes: 'SECRET NOTE', hs_email_body: 'SECRET BODY' }],
    accounts: [{ id: 'c1', name: 'Harborline', domain: 'harborline.example', description: 'SECRET ABOUT' }],
    stage_history: [{ deal_id: '1', stage: 'appointmentscheduled', changed_at: ago(3), by_user: 'x' }],
    transcript: 'SECRET TRANSCRIPT',
  } }, { now: NOW, store: m.store });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.kept_snapshot.stripped_fields, { snapshot: ['transcript'], deals: ['hs_email_body', 'notes'], stage_history: ['by_user'], accounts: ['description'] });
  assert.doesNotMatch(JSON.stringify(m.kept), /SECRET/);
  assert.doesNotMatch(JSON.stringify(r.body), /SECRET/);
});

test('text fields are capped, so nothing long rides in a name or a lost reason', () => {
  const v = validateAgentSnapshot({ deals: [{ id: '1', name: 'x'.repeat(5000), lost_reason: 'y'.repeat(5000) }] }, { now: NOW });
  assert.equal(v.ok, true);
  assert.equal(v.snapshot.deals[0].name.length, 300);
  assert.equal(v.snapshot.deals[0].lost_reason.length, 200);
});

test('over the caps is a 413 that points at count mode', () => {
  const deals = Array.from({ length: LIMITS.deals + 1 }, (_, i) => ({ id: String(i) }));
  const v = validateAgentSnapshot({ deals }, { now: NOW });
  assert.equal(v.ok, false);
  assert.equal(v.status, 413);
  assert.equal(v.body.error, 'snapshot_too_large');
  assert.match(v.body.detail, /count mode/);
  assert.equal(validateAgentSnapshot({ deals: [{ id: '1' }], stage_history: Array(LIMITS.stage_history + 1).fill({}) }, { now: NOW }).status, 413);
  assert.equal(validateAgentSnapshot({ deals: [{ id: '1' }], accounts: Array(LIMITS.accounts + 1).fill({}) }, { now: NOW }).status, 413);
});

test('strict validation: what is wrong, where', () => {
  assert.equal(validateAgentSnapshot(null).body.error, 'snapshot_required');
  assert.equal(validateAgentSnapshot({ deals: [] }).body.error, 'deals_required');
  assert.equal(validateAgentSnapshot({ deals: [{ id: '1' }], accounts: 'x' }).status, 400);
  const v = validateAgentSnapshot({
    deals: [{ name: 'no id' }, { id: '2', close_date: 'next tuesday' }, { id: '3', amount: 'lots' }, { id: '3' }, { id: '4', is_won: 'maybe' }, 'x'],
    stage_history: [{ deal_id: '2' }],
  }, { now: NOW });
  assert.equal(v.status, 400);
  assert.equal(v.body.error, 'invalid_snapshot');
  const paths = v.body.errors.map(e => e.path);
  assert.deepEqual(paths, ['deals[0].id', 'deals[1].close_date', 'deals[2].amount', 'deals[3].id', 'deals[4].is_won', 'deals[5]', 'stage_history[0].changed_at']);
  assert.ok(v.body.allowed_fields.deals.includes('is_closed'));
});

test("a CRM's stage ids map onto Root's closed stages", () => {
  assert.equal(canonicalStage('closedwon'), 'closed_won');
  assert.equal(canonicalStage('closedlost'), 'closed_lost');
  assert.equal(canonicalStage('12345', { isClosed: true, isWon: false }), 'closed_lost');
  assert.equal(canonicalStage('12345', { isClosed: true, isWon: true }), 'closed_won');
  assert.equal(canonicalStage('closedwon', { isClosed: false }), 'closedwon', 'the explicit flag wins: an open stage, whatever its id');
  assert.equal(canonicalStage('closed_won', { isClosed: false }), 'open');
  assert.equal(canonicalStage('appointmentscheduled'), 'appointmentscheduled');
  // History rows follow the deals: a custom closed stage id is closed in the history too.
  const v = validateAgentSnapshot({
    deals: [{ id: '1', stage: '98765', is_closed: 'true', is_won: 'false' }],
    stage_history: [{ deal_id: '1', stage: '98765', changed_at: '1764579600000' }],
  }, { now: NOW });
  assert.equal(v.snapshot.deals[0].stage, 'closed_lost');
  assert.equal(v.snapshot.stage_history[0].stage, 'closed_lost');
  assert.equal(v.snapshot.stage_history[0].changed_at, new Date(1764579600000).toISOString(), 'epoch ms as HubSpot sends it');
});

test('POST /v2/report/audit: a read-only key is refused; a member key gets the audit in the report envelope', async () => {
  let ran = 0;
  const run = async () => { ran++; return { status: 200, body: { rubric_version: 'v', results: [] } }; };
  const ro = await postAgentAudit({ snapshot: { deals: [{ id: '1' }] } }, { supabase: {}, workspaceId: 'ws', keyCapability: 'read_only', run });
  assert.equal(ro.status, 403);
  assert.equal(ran, 0);
  const ok = await postAgentAudit({ snapshot: { deals: [{ id: '1' }] } }, { supabase: {}, workspaceId: 'ws', keyCapability: 'member', run, now: NOW });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.kind, 'audit');
  assert.deepEqual(ok.body.params, { mode: 'records' });
  const bad = await postAgentAudit({ snapshot: { deals: [] } }, { supabase: {}, workspaceId: 'ws', now: NOW, run: (s, w, b, o) => runAgentAudit(s, w, b, { ...o, store: memoryStore().store }) });
  assert.equal(bad.status, 400);
  assert.equal(bad.body.error, 'deals_required');
});

test('answers re-run on the kept agent snapshot when the warehouse is empty', async () => {
  const { agent } = portal();
  const m = memoryStore();
  await runAgentAudit(null, 'ws', { snapshot: agent }, { now: NOW, store: m.store });
  const emptyWarehouse = async () => ({ as_of: ago(0), source: 'warehouse', deals: [], stage_history: [], accounts: [], caveats: ['The CRM warehouse is not set up'] });
  const kept = await m.store.latestKeptSnapshot();
  const q = interviewAudit(kept, [], { now: NOW }).interview.questions[0];
  m.readings.length = 0;
  const r = await answerGtmAudit(null, 'ws', { answers: [{ question_id: q.id, choice: q.choices[0] }] },
    { now: NOW, store: { ...m.store, loadWarehouse: emptyWarehouse }, save: async () => {} });
  assert.equal(r.status, 200);
  assert.equal(r.body.snapshot.source, 'agent_connector');
  assert.equal(r.body.snapshot.counts.deals, 24);
  assert.equal(m.readings[0].snapshot_id, 'snap-1', 'the re-run reading links the snapshot it read');
});

test('the warehouse wins whenever it holds records', async () => {
  const { warehouse } = portal();
  let askedKept = 0;
  const load = auditSnapshotLoader({ warehouse: async () => warehouse, kept: async () => { askedKept++; return null; } });
  assert.equal((await load(null, 'ws')).source, 'warehouse');
  assert.equal(askedKept, 0);
  const empty = auditSnapshotLoader({ warehouse: async () => ({ source: 'warehouse', deals: [], accounts: [] }), kept: async () => null });
  assert.equal((await empty(null, 'ws')).source, 'warehouse', 'nothing kept: the empty warehouse, with its caveat');
});
