// `root backfill` writes the same memory as the live pipeline (GET-1152). One own-plan run over a
// team-only call with an aside, a call with a customer, and an email thread naming a third party:
// each source gets its memory_mentions rows, personal to the person whose backfill it is; every
// model call, the extraction and the one judge call per conversation included, goes to that
// person's own plan (counted on the fake bridge); and a run that ends right after its last read
// still waits for the mention writes it set going. Invented names; a fake plan, no model.
//
// Run: node --test apps/worker/tests/ownBackfillMemory.test.mjs
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { forgetPrivateIds } from '@useroothq/core';
import { fakeDb } from './fakeDb.mjs';
import { runOwnBackfill } from '../src/ownBackfillRun.mjs';
import { readJobMeetings } from '../src/workers/contactEnrichmentJobs.mjs';
import { readFiledMeetings } from '../src/workers/readFiledMeetings.mjs';
import { readGmailThread } from '../src/noema/gmailRead.mjs';
import { pendingMemoryWrites } from '../src/memory/pending.mjs';

const WS = '00000000-0000-4000-8000-000000000003';
const OWNER = '00000000-0000-4000-8000-0000000000c1';
const C = 'aaaaaaaa-2222-3333-4444-555555555555';

// These pin the reader engine v2 falls back to when it cannot read a call (v2CannotRead), which is
// what the fake plan below answers for. Engine v2 is live by default since GET-1174, so it is
// switched off here. Nothing yet tests the memory rows an own-plan backfill writes through engine v2.
const v2Was = process.env.ENGINE_V2_LIVE;
before(() => { process.env.ENGINE_V2_LIVE = 'false'; });
after(() => { if (v2Was === undefined) delete process.env.ENGINE_V2_LIVE; else process.env.ENGINE_V2_LIVE = v2Was; });
beforeEach(() => forgetPrivateIds());

const seed = () => ({
  workspaces: [{ id: WS, name: 'Lumen', open_account_visibility: null }],
  workspace_members: [{ workspace_id: WS, user_id: OWNER, users: { name: 'Avery Castellan' } }],
  entities: [{ id: 'self', workspace_id: WS, type: 'workspace' }],
  entity_aliases: [],
  companies: [
    { id: 'c-tess', workspace_id: WS, name: 'Tessmoor', location: 'Bristol, UK', industry: 'Retail', domain: 'tessmoor.example' },
    { id: 'c-fern', workspace_id: WS, name: 'Fernway', location: 'York, UK', industry: 'Logistics', domain: 'fernway.example' },
    { id: 'c-harbor', workspace_id: WS, name: 'Harborline', location: 'Leeds, UK', industry: 'Freight', domain: 'harborline.example' },
  ],
  contacts: [
    { id: 'p-odile', workspace_id: WS, first_name: 'Odile', last_name: 'Varga', job_title: 'Head of Ops', company: 'Tessmoor', company_id: 'c-tess', email: 'odile@tessmoor.example' },
    { id: 'p-corwin', workspace_id: WS, first_name: 'Corwin', last_name: 'Hale', job_title: 'COO', company: 'Fernway', company_id: 'c-fern' },
    { id: 'p-avery', workspace_id: WS, first_name: 'Avery', last_name: 'Castellan', job_title: 'Founder', company: 'Lumen', company_id: null },
    { id: 'p-theo', workspace_id: WS, first_name: 'Theo', last_name: 'Brandt', job_title: 'Co-founder', company: 'Lumen', company_id: null },
    // A co-founder with no seat and no internal mark: an outsider on record.
    { id: 'p-kian', workspace_id: WS, first_name: 'Kian', last_name: 'Osei', job_title: null, company: null, company_id: null, email: 'kian@personal.example' },
  ],
  claims: [
    { workspace_id: WS, entity_id: 'p-avery', property: 'is_internal', value: true, invalid_at: null },
    { workspace_id: WS, entity_id: 'p-theo', property: 'is_internal', value: true, invalid_at: null },
  ],
  // The filed rows carry no owner: a call nobody could place, on the person's own notetaker. The
  // person whose backfill it is still owns what it reads.
  observations: [
    { id: 'act-call', workspace_id: WS, owner_user_id: null },
    { id: 'act-kian', workspace_id: WS, owner_user_id: null },
    { id: 'e1', workspace_id: WS, owner_user_id: OWNER },
    { id: 'e2', workspace_id: WS, owner_user_id: OWNER },
  ],
  // Their own Wispr: what places an owner-less call in their read.
  workflow_provider_connections: [{ workspace_id: WS, owner_user_id: OWNER, workflow_providers: { name: 'wispr' } }],
  memory_mentions: [],
});

/** replace_memory_mentions, as meetingMentions.test.mjs stands it in. */
function replaceMentions({ p_workspace, p_source_kind, p_source_id, p_rows }, tables) {
  const all = (tables.memory_mentions ??= []);
  tables.memory_mentions = all.filter(r => !(r.workspace_id === p_workspace && r.source_kind === p_source_kind && r.source_id === p_source_id));
  for (const r of p_rows ?? []) tables.memory_mentions.push({ id: `mm-${tables.memory_mentions.length + 1}`, ...r, workspace_id: p_workspace, source_kind: p_source_kind, source_id: p_source_id });
  return (p_rows ?? []).length;
}

/** The fake db, its memory write slowed down: the run's last read is long over when it lands. */
function slowDb() {
  const d = fakeDb(seed(), { rpc: { replace_memory_mentions: replaceMentions, private_entity_ids: () => [] } });
  const rpc = d.rpc.bind(d);
  d.rpc = (name, args) => (name === 'replace_memory_mentions'
    ? new Promise(r => setTimeout(r, 25)).then(() => rpc(name, args))
    : rpc(name, args));
  return d;
}

const INTERNAL = [
  'Avery: Harborline wants the pilot extended through December, that is the main thing this week.',
  'Theo: Agreed, and we keep the price as it is for them until the board signs off on the new plan.',
  'Avery: Side note, Fernway runs the same setup as us, so ask them for a reference when we can.',
  'Theo: Fine. I will draft the reference ask on Monday and send it to both of you before lunch.',
].join('\n');
const EXTERNAL = [
  'Avery: Thanks for making time, Odile. How is the rollout going on your side?',
  'Odile: Slowly. Corwin Hale at Fernway told me they cut their onboarding time in half with you.',
  'Avery: Good to hear. What would you need from us to move faster before the quarter ends?',
  'Odile: A pilot plan for two sites, and a price we can take to finance by the end of the month.',
].join('\n');
const EMAIL_SAID = 'Corwin Hale at Fernway owns the renewal now';
const thread = {
  threadId: 'th-1', subject: 'Renewal', externalIds: ['p-odile'],
  messages: [
    { id: 'e1', side: 'us', from: 'avery@lumen.example', to: 'Odile Varga <odile@tessmoor.example>', observedAt: '2026-10-01T09:00:00Z', owner_user_id: OWNER,
      body: `Hi Odile,\n${EMAIL_SAID}, so I will loop him in.\nAvery` },
    { id: 'e2', side: 'them', from: 'odile@tessmoor.example', to: 'avery@lumen.example', observedAt: '2026-10-02T09:00:00Z', owner_user_id: OWNER,
      body: 'Thanks, fine by me.' },
  ],
};

const mention = (name, kind, quote, extra = {}) => ({ name, kind, quote, why: 'came up', share: 'main', speaker: '', standing: 'first_hand', ...extra });
const dataLines = (prompt) => {
  const lines = prompt.split('\n');
  return lines.slice(lines.indexOf('<<<DATA') + 1, lines.indexOf('DATA>>>')).map(l => JSON.parse(l));
};
const JUDGE = { Harborline: 'Harborline', Fernway: 'Fernway', 'Corwin Hale': 'Corwin Hale' };

/** The person's plan: answers by feature, as their CLI would, and counts every call. */
function fakePlan({ teammates = false } = {}) {
  const calls = [];
  const ask = async ({ feature, messages }) => {
    calls.push(feature);
    const prompt = messages.map(m => m.content).join('\n');
    // The relationship read (GET-1147): sure that everyone from outside is one of us.
    if (feature === 'call-relationship' && teammates) {
      return { text: JSON.stringify({ call: 'teammate', confidence: 0.95, why: 'co-founder', people: [{ n: 1, group: 'teammate' }] }) };
    }
    if (feature === 'memory-resolve') {
      const answers = [];
      for (const it of dataLines(prompt).filter(x => x.mention)) {
        const want = JUDGE[it.said_as];
        const c = want && it.candidates.find(c => c.record.split(' · ')[1].replace(/ \(aka .*$/, '') === want);
        if (c) answers.push({ mention: it.mention, pick: c.key, evidence: it.said_as, confidence: 0.92 });
      }
      return { text: JSON.stringify({ answers }) };
    }
    if (feature === 'internal-meeting-summary') {
      return { text: JSON.stringify({ summary: ['Harborline pilot extension; a reference from Fernway.'], mentions: [
        mention('Harborline', 'company', 'Harborline wants the pilot extended through December', { speaker: 'Avery' }),
        mention('Fernway', 'company', 'Fernway runs the same setup as us', { speaker: 'Avery', share: 'aside' }),
      ] }) };
    }
    if (/extract/.test(feature)) {
      const said = prompt.includes(EMAIL_SAID) ? EMAIL_SAID : 'Corwin Hale at Fernway told me they cut their onboarding time in half';
      return { text: JSON.stringify([{ mentions: [mention('Corwin Hale', 'person', said)] }]) };
    }
    return { text: '[]' };
  };
  return { ask, calls };
}

const filedRow = (id, ref, over = {}) => ({ id, entity_id: 'p-avery', source: 'wispr', external_id: `wispr_${ref}_${C}`, observed_at: '2026-10-01T10:00:00Z', owner_user_id: null, title: 'Call', ...over });

const ROOMS = {
  team: { text: INTERNAL, room: { externals: [], internals: [{ id: 'p-avery', name: 'Avery Castellan' }, { id: 'p-theo', name: 'Theo Brandt' }], contacts: [] } },
  cust: { text: EXTERNAL, row: { entity_id: 'p-odile' }, room: {
    externals: [{ contactId: 'p-odile', activityId: 'act-call', name: 'Odile Varga', company: 'Tessmoor', companyId: 'c-tess' }],
    internals: [{ id: 'p-avery', name: 'Avery Castellan' }], contacts: [{ id: 'p-odile' }],
  } },
  // A co-founder who is no seat here: on record as an outsider, read as a teammate.
  cofounder: { text: INTERNAL.replaceAll('Theo:', 'Kian:'), row: { entity_id: 'p-kian' }, room: {
    externals: [{ contactId: 'p-kian', activityId: 'act-kian', name: 'Kian Osei', company: null, companyId: null }],
    internals: [{ id: 'p-avery', name: 'Avery Castellan' }], contacts: [{ id: 'p-kian' }],
  } },
};

/** One own-plan run, after a sync: meetings, then email, as the real run reads them. */
async function backfill(d, plan, { meetings = ['team', 'cust'], mail = thread, route = async () => null } = {}) {
  const job = { job_id: 'job-1', workspace_id: WS, contacts: [], window_days: 180,
    state: { owner_user_id: OWNER, filed_only: true, own_model: { owner_user_id: OWNER, started_at: '2026-11-01T00:00:00Z' } } };
  d.tables.contact_enrichment_jobs = [job];
  let current = null;
  const deps = {
    loadRows: async () => meetings.map(k => filedRow(`o-${k}`, k, ROOMS[k].row)),
    loadRead: async () => new Set(),
    fetchText: async (_s, _w, _src, id) => { current = id; return ROOMS[id].text; },
    room: async () => ROOMS[current].room,
    score: async () => null,
  };
  return runOwnBackfill(d, 'job-1', {
    ask: plan.ask, sleep: async () => {}, flushSummaries: async () => {}, readSlack: null,
    readMeetings: (s, j) => readJobMeetings(s, j, { read: (s2, w, o) => readFiledMeetings(s2, w, { ...o, concurrency: 1, deps }) }),
    readEmail: async (s) => { if (mail) await readGmailThread({ supabase: s, workspaceId: WS, thread: mail }, route ? { route } : {}); },
  });
}

const rowsFor = (d, sourceId) => d.tables.memory_mentions.filter(r => r.source_id === sourceId);

test("a backfill writes every source's memory, personal to the person, judged on their plan", async () => {
  const d = slowDb();
  const plan = fakePlan();
  assert.equal(await backfill(d, plan), "done");

  // Team-only call, aside included: the internal summary's mentions.
  const team = rowsFor(d, 'source://wispr/team');
  assert.deepEqual(team.map(r => [r.spoken_name, r.resolved_entity_id]).sort(), [['Fernway', 'c-fern'], ['Harborline', 'c-harbor']]);
  // The customer call: the extraction's mentions, the customer herself never one.
  const cust = rowsFor(d, 'source://wispr/cust');
  assert.deepEqual(cust.map(r => [r.spoken_name, r.resolved_entity_id]), [['Corwin Hale', 'p-corwin']]);
  // The email thread.
  const mail = d.tables.memory_mentions.filter(r => r.channel === 'email');
  assert.deepEqual(mail.map(r => [r.spoken_name, r.resolved_entity_id]), [['Corwin Hale', 'p-corwin']]);

  for (const r of [...team, ...cust, ...mail]) {
    assert.equal(r.owner_user_id, OWNER, `${r.source_id}: personal to the person whose backfill it is`);
    assert.equal(r.visibility, 'personal');
  }

  // Every model call went to the person's plan: one summary, the extractions, one judge per source.
  const count = (f) => plan.calls.filter(c => c === f).length;
  assert.equal(count('internal-meeting-summary'), 1);
  assert.ok(plan.calls.filter(c => /extract/.test(c)).length >= 2, `extraction on the plan: ${plan.calls.join(', ')}`);
  // Plus the end-of-backfill re-resolve (cold start), also on the plan.
  assert.equal(count('memory-resolve'), 4, 'one judge call per conversation and one cold-start pass, all on the plan');
  assert.equal(pendingMemoryWrites(), 0);
  assert.equal(d.tables.contact_enrichment_jobs[0].status, 'done');
});

test('a run that ends right after its last read still lands every mention row', async () => {
  const d = slowDb();
  let doneWhileWriting = null;
  const update = d.from.bind(d);
  // The moment the job is marked done, every mention write must already have landed.
  d.from = (t) => {
    const b = update(t);
    if (t !== 'contact_enrichment_jobs') return b;
    const up = b.update.bind(b);
    b.update = (p) => { if (p?.status === 'done') doneWhileWriting = pendingMemoryWrites(); return up(p); };
    return b;
  };
  await backfill(d, fakePlan());
  assert.equal(doneWhileWriting, 0, 'nothing still writing when the job is done');
  assert.equal(d.tables.memory_mentions.length, 4);
});

// ── A co-founder who is not a seat (GET-1147 reads them as a teammate) ──────────────────────────

test('a call the relationship read places with our own team gets the internal summary and its mentions', async () => {
  const d = slowDb();
  const plan = fakePlan({ teammates: true });
  await backfill(d, plan, { meetings: ['cofounder'], mail: null });
  const count = (f) => plan.calls.filter(c => c === f).length;
  assert.equal(count('call-relationship'), 1);
  assert.equal(count('internal-meeting-summary'), 1, 'the internal record, on the plan');
  assert.equal(plan.calls.filter(c => /signals-extract/.test(c)).length, 0, 'no buyer extraction');
  const summary = (d.tables.documents ?? []).filter(x => x.kind === 'call_summary');
  assert.equal(summary.length, 1, 'the internal summary is saved');
  assert.equal(summary[0].subject_entity_id, 'p-avery', 'filed on our own person on the call');
  const rows = rowsFor(d, 'source://wispr/cofounder');
  assert.deepEqual(rows.map(r => [r.spoken_name, r.resolved_entity_id, r.share]).sort(), [['Fernway', 'c-fern', 'aside'], ['Harborline', 'c-harbor', 'main']]);
  for (const r of rows) assert.equal(r.owner_user_id, OWNER);
  assert.equal(rows.some(r => r.resolved_entity_id === 'p-kian'), false, 'the co-founder is never a mention');
});

test('an email thread with only a teammate on it reads no facts, and keeps its mentions', async () => {
  const d = slowDb();
  const plan = fakePlan({ teammates: true });
  const cofounderThread = { ...thread, externalIds: ['p-kian'], messages: thread.messages.map(m => ({ ...m,
    to: m.to.replace(/Odile Varga <odile@tessmoor.example>|odile@tessmoor.example/, 'kian@personal.example'),
    from: m.from.replace('odile@tessmoor.example', 'kian@personal.example'), body: m.body.replace('Odile', 'Kian') })) };
  // The real relationship read, on the person's plan.
  await backfill(d, plan, { meetings: [], mail: cofounderThread, route: null });
  assert.equal(plan.calls.filter(c => c === 'email-signals-extract' || c === 'activity-signals-extract').length, 0, 'no fact extraction');
  assert.equal(plan.calls.filter(c => c === 'memory-mentions-extract').length, 1, 'one mentions-only read, on the plan');
  assert.equal(plan.calls.filter(c => c === 'memory-resolve').length, 1, 'one judge call, on the plan');
  assert.deepEqual(d.writes.filter(w => w.table === 'claims' || w.rpc === 'persist_claims'), [], 'no claims');
  const mail = d.tables.memory_mentions.filter(r => r.channel === 'email');
  assert.deepEqual(mail.map(r => [r.spoken_name, r.resolved_entity_id]), [['Corwin Hale', 'p-corwin']]);
  assert.equal(mail[0].owner_user_id, OWNER);
});
