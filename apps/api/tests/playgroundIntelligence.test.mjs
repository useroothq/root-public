// The in-app agent reads the Intelligence files (GET-1042): its read_intelligence tool, the
// Intelligence riding on its get_context, and the ICP tool no longer telling it competitors and
// positioning are "not in Root". The reader is stubbed through the public hook; the database is a
// small in-memory fake answering the few reads these tools make.
//
// Run: node --test apps/api/tests/playgroundIntelligence.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';

process.env.SUPABASE_URL = 'http://fake-supabase.test';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'service-role-test';
process.env.ENCRYPTION_KEY = 'a'.repeat(64);

const { executeTool, agentTool, buildSystemPrompt } = await import('../src/lib/playgroundAgent.mjs');
const { routineQuestion } = await import('../src/lib/routineRunner.mjs');
const { registerIntelligenceSource } = await import('@useroothq/core');
const { readIntelligence } = await import('@useroothq/core/features');
after(() => registerIntelligenceSource(readIntelligence));

const WS = '11111111-1111-4111-8111-111111111111';
const CO = 'a0000000-0000-4000-8000-00000000000a';     // Brightwater, a company
const PERSON = 'd0000000-0000-4000-8000-00000000000d'; // works at Brightwater
const LOOSE = 'e0000000-0000-4000-8000-00000000000e';  // at no company

// A PostgREST-shaped builder over in-memory rows: eq/is/in filter, everything else passes.
function fakeDb(tables) {
  const from = (table) => {
    let rows = [...(tables[table] ?? [])];
    const b = {
      select: () => b, order: () => b, limit: () => b, range: () => b, like: () => b, ilike: () => b, or: () => b,
      gte: () => b, lte: () => b, gt: () => b, lt: () => b, neq: () => b, not: () => b, contains: () => b, overlaps: () => b, filter: () => b,
      eq: (c, v) => { rows = rows.filter(r => r[c] === undefined || String(r[c]) === String(v)); return b; },
      is: (c, v) => { rows = rows.filter(r => (v === null ? r[c] == null : r[c] === v)); return b; },
      in: (c, vs) => { rows = rows.filter(r => vs.map(String).includes(String(r[c]))); return b; },
      maybeSingle: async () => ({ data: rows[0] ?? null, error: null }),
      single: async () => ({ data: rows[0] ?? null, error: rows[0] ? null : { code: 'PGRST116' } }),
      then: (ok, bad) => Promise.resolve({ data: rows, error: null, count: rows.length }).then(ok, bad),
    };
    return b;
  };
  return { from, rpc: async () => ({ data: null, error: null }) };
}
const db = fakeDb({
  entities: [
    { id: CO, workspace_id: WS, type: 'company', status: 'active' },
    { id: PERSON, workspace_id: WS, type: 'person', status: 'active' },
    { id: LOOSE, workspace_id: WS, type: 'person', status: 'active' },
  ],
  relationships: [{ workspace_id: WS, from_entity_id: PERSON, to_entity_id: CO, type: 'works_at', valid_to: null }],
});
const ctx = { canEditStages: true };

function stub() {
  const asked = [];
  registerIntelligenceSource(async (_sb, ws, opts) => {
    asked.push({ ws, ...opts });
    return { text: '## Intelligence\n\n### Battlecards — Northwind\n\nWe win on setup time. [battlecards:c3]', used: [{ key: 'battlecards', section: 'northwind', blocks: ['c3'] }] };
  });
  return asked;
}

test('read_intelligence: the files whole with no focus, the account cut with one', async () => {
  const asked = stub();
  const whole = await executeTool(db, WS, 'read_intelligence', {}, ctx);
  assert.match(whole.intelligence, /We win on setup time\. \[battlecards:c3\]/);
  assert.deepEqual(asked.at(-1), { ws: WS, companyId: null, purpose: 'agent', budget: 12000 });

  const forPerson = await executeTool(db, WS, 'read_intelligence', { focus: PERSON }, ctx);
  assert.equal(forPerson.account_id, CO);
  assert.match(forPerson.intelligence, /\[battlecards:c3\]/);
  assert.equal(asked.at(-1).companyId, CO, 'a person reads it for their company');

  const loose = await executeTool(db, WS, 'read_intelligence', { focus: LOOSE }, ctx);
  assert.equal(loose.intelligence, null);
  assert.match(loose.note, /no company/i);
});

test('read_intelligence: nothing learned yet says so', async () => {
  registerIntelligenceSource(async () => null);
  const out = await executeTool(db, WS, 'read_intelligence', {}, ctx);
  assert.equal(out.intelligence, null);
  assert.match(out.note, /nothing learned yet/i);
});

test('the agent is told the Intelligence exists: get_icp, win_loss_data and get_context point at it', () => {
  const icp = agentTool('get_icp').description;
  assert.doesNotMatch(icp, /competitors[^.]*NOT in Root/i);
  assert.match(icp, /read_intelligence/);
  assert.match(agentTool('win_loss_data').description, /read_intelligence/);
  assert.match(agentTool('get_context').description, /intelligence/i);
  assert.ok(agentTool('read_intelligence'), 'the tool is offered');
  assert.equal(agentTool('read_intelligence').input_schema.required, undefined, 'focus is optional');
  const system = buildSystemPrompt(null);
  assert.match(system, /read_intelligence/);
  assert.doesNotMatch(system, /competitors, differentiators — is NOT in Root/);
});

test('get_context carries the Intelligence first, for the account, with the draft cut for a draft', async () => {
  const asked = stub();
  const out = await executeTool(db, WS, 'get_context', { focus: PERSON, intent: 'draft_email' }, ctx);
  assert.equal(out.error, undefined, JSON.stringify(out).slice(0, 300));
  assert.equal(Object.keys(out)[0], 'intelligence', 'ahead of the assembled context, so the 24k cut never drops it');
  assert.match(out.intelligence.text, /\[battlecards:c3\]/);
  assert.deepEqual({ companyId: asked.at(-1).companyId, purpose: asked.at(-1).purpose }, { companyId: CO, purpose: 'draft' });
  assert.ok(out.entity, 'the assembled context is still there');
});

test('get_icp no longer tells the model competitors are not in Root', async () => {
  const out = await executeTool(db, WS, 'get_icp', {}, ctx);
  assert.doesNotMatch(out.note, /competitors[^.]*NOT in Root/i);
  assert.match(out.note, /read_intelligence/);
});

test('a meeting routine is told to read the Intelligence for the account', () => {
  const q = routineQuestion({ prompt: 'Brief me before the call.' }, {
    meeting: { title: 'Pricing review', when: '2026-11-02T15:00:00Z', with: 'Ada Quill', company: 'Brightwater', entity_id: PERSON },
  });
  assert.match(q, /^Brief me before the call\./);
  assert.match(q, /entity id: d0000000/);
  assert.match(q, /get_context[^\n]*meeting_prep[^\n]*Intelligence|read_intelligence/);
  // An account routine and a plain one keep their shape.
  assert.match(routineQuestion({ prompt: 'Check in.' }, { entityId: CO }), /entity id: a0000000.*get_account/s);
  assert.equal(routineQuestion({ prompt: 'Weekly digest.' }, {}), 'Weekly digest.');
});
