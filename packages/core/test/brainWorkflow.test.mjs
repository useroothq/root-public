// The Objection playbook workflow writes the GTM Brain (GET-1409): the brain's Objections section is the
// one source. An AI step with `brain: "objections"`, or the old `page: { key: "objection-playbook" }`,
// sends its answer to the brain: an admin's workflow updates the items (a version each), anyone else's
// suggests updates. No page is written. A test run writes nothing. A database without the brain's
// tables keeps the page as before. The memory step reads the section.
//
// Run: pnpm --filter @useroothq/core build && node --test packages/core/test/brainWorkflow.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { brainStepOf, memoryBrainSections, parseBrainObjections, matchItem, writeWorkflowToBrain, brainDetail, brainOutputText,
  saveItem, listItems, listProposals, getItem } from '../dist/brain/index.mjs';
import { memorySpec } from '../dist/services/workflowMemory.mjs';
import { readMemory } from '../dist/services/automationRun.mjs';
import { memDb } from './helpers/memDb.mjs';

const WS = 'ws1';
const ANSWER = JSON.stringify({ objections: [
  { title: 'Security review', response: 'EU hosting in Frankfurt, then the SOC 2 report.', status: 'proven', raised: 4, trend: 'rising',
    what_buyers_say: 'Who hosts the data and where.', proof: 'Harborline passed review in a week.', dont_say: 'Do not promise on-prem.',
    quotes: [{ text: 'Legal will ask who hosts this before anything else.', label: 'Dana Whitlow, call, 4 Nov', account: 'Harborline' }], accounts: ['Harborline', 'Fernpoint'] },
  { title: 'Per-seat pricing', response: 'No answer has worked yet', status: 'hunch', raised: 2, trend: 'new',
    quotes: [{ text: 'Per seat gets expensive fast for a team our size.', label: 'Leo Brandt, email, 6 Nov', account: 'Atlas' }] },
] });
// What an old workflow's prompt asks for: the page's format.
const PAGE_ANSWER = `## Security review\n\n- What buyers say: "Legal will ask who hosts this before anything else." (Dana Whitlow, call, 4 Nov)\n- The answer that worked (Proven): EU hosting in Frankfurt.\n- What not to say: on-prem.\n\n## Pricing\n\n- The answer that worked (Hunch): start with one team.\n`;

const members = (role) => ({ workspace_members: [{ workspace_id: WS, user_id: 'u1', role }] });

test('which AI step writes the brain: brain "objections", or the old Objection playbook page; any other page stays a page', () => {
  assert.deepEqual(brainStepOf({ brain: 'objections' }), { section: 'objections', legacy: false });
  assert.deepEqual(brainStepOf({ brain: { section: 'Objections' } }), { section: 'objections', legacy: false });
  assert.deepEqual(brainStepOf({ page: { key: 'objection-playbook', title: 'Objection playbook' } }), { section: 'objections', legacy: true });
  assert.deepEqual(brainStepOf({ page: 'objection-playbook' }), { section: 'objections', legacy: true });
  assert.equal(brainStepOf({ page: { key: 'pricing-faq' } }), null);
  assert.equal(brainStepOf({ page: true }), null);
  assert.equal(brainStepOf({ brain: 'personas' }), null, 'only the sections a workflow may write');
  assert.equal(brainStepOf({}), null);
});

test('the memory step reads the brain: any section, and the old Objection playbook page key', () => {
  // Since GET-1513 a memory step reads ANY section, not objections alone: a draft needs the Voice
  // and the Message pillars. Case is normalised and the duplicate collapses.
  assert.deepEqual(memorySpec({ brain: ['objections', 'Objections', 'voice'] }).brain, ['objections', 'voice']);
  // A name that is not a section is still dropped.
  assert.equal(memorySpec({ brain: ['not_a_section'] }).brain, undefined);
  assert.equal(memorySpec({}).brain, undefined);
  assert.deepEqual(memoryBrainSections(memorySpec({ brain: 'objections' })), ['objections']);
  assert.deepEqual(memoryBrainSections(memorySpec({ pages: ['objection-playbook'] })), ['objections']);
  assert.deepEqual(memoryBrainSections(memorySpec({ pages: ['pricing-faq'] })), []);
});

test('the answer reads as items: the JSON format, else the old page format', () => {
  const items = parseBrainObjections(`\`\`\`json\n${ANSWER}\n\`\`\``);
  assert.deepEqual(items.map(i => i.title), ['Security review', 'Per-seat pricing']);
  assert.deepEqual(items[0].fields, { response: 'EU hosting in Frankfurt, then the SOC 2 report.', status: 'proven', raised: 4, trend: 'rising' });
  assert.match(items[0].body, /\*\*What buyers say:\*\* Who hosts the data/);
  assert.match(items[0].body, /\*\*What not to say:\*\* Do not promise on-prem\./);
  assert.equal(items[0].evidence.quotes[0].label, 'Dana Whitlow, call, 4 Nov');
  const old = parseBrainObjections(PAGE_ANSWER);
  assert.deepEqual(old.map(i => i.title), ['Security review', 'Pricing']);
  assert.deepEqual(old[0].fields, { response: 'EU hosting in Frankfurt.', status: 'proven' });
  assert.equal(old[0].evidence.quotes[0].text, 'Legal will ask who hosts this before anything else.');
  assert.equal(old[1].fields.status, 'hunch');
  assert.deepEqual(parseBrainObjections('No objections this month.'), []);
});

test('an answer finds the item it is about: same key, or mostly the same words', () => {
  const items = [{ id: 'a', key: 'security-review', title: 'Security review' }, { id: 'b', key: 'pricing', title: 'Pricing per seat' }];
  assert.equal(matchItem(items, 'Security Review').id, 'a');
  assert.equal(matchItem(items, 'Per seat pricing').id, 'b');
  assert.equal(matchItem(items, 'Timing'), null);
});

test("a member's workflow suggests updates: an update for the item it names, a new one otherwise; a second run merges", async () => {
  const db = memDb(members('member'));
  const sec = await saveItem(db, WS, { section: 'objections', title: 'Security review', body: 'Old text.', fields: { response: 'SOC 2 report.' } }, { userId: 'u0', kind: 'person' });
  const r = await writeWorkflowToBrain(db, WS, { text: ANSWER, owner: 'u1', workflow: { name: 'Objection playbook' } });
  assert.equal(r.mode, 'proposals');
  assert.equal(r.proposed, 2);
  assert.equal(r.detail, 'Suggested 2 updates to Objections in the GTM Brain');
  const props = await listProposals(db, WS, { section: 'objections' });
  // item_id is the old model's (GET-1425): the update is the one on the item's file.
  const update = props.find(p => p.path === sec.path);
  assert.equal(update.kind, 'update');
  assert.equal(update.origin, 'workflow');
  assert.equal(update.reason, 'From the workflow "Objection playbook"');
  assert.equal(update.path, 'brain/objections/security-review.md');
  assert.match(update.body, /## The answer that works\n\nEU hosting in Frankfurt, then the SOC 2 report\. \(workflow: Objection playbook, [A-Z][a-z]{2} \d+ \d{4}\)/);
  assert.ok(update.evidence.sources.some(s => s.title === 'Workflow: Objection playbook'));
  assert.equal(props.find(p => p.kind === 'new').title, 'Per-seat pricing');
  const now = (await getItem(db, WS, sec.id, { versions: false })).body;
  assert.match(now, /Old text\./);
  assert.doesNotMatch(now, /EU hosting/, 'nothing rewritten silently');
  const again = await writeWorkflowToBrain(db, WS, { text: ANSWER, owner: 'u1', workflow: { name: 'Objection playbook' } });
  assert.equal(again.merged + again.skipped, 2, 'one open suggestion per objection: the same answer again changes nothing');
  assert.equal((await listProposals(db, WS, { section: 'objections' })).length, 2);
});

test("an admin's workflow updates the items, a version each; the same answer again is no new version", async () => {
  const db = memDb(members('owner'));
  const sec = await saveItem(db, WS, { section: 'objections', title: 'Security review', body: 'Old text.' }, { userId: 'u0', kind: 'person' });
  const r = await writeWorkflowToBrain(db, WS, { text: ANSWER, owner: 'u1', workflow: { name: 'Objection playbook' } });
  assert.equal(r.mode, 'updates');
  assert.equal(r.saved, 2);
  assert.equal(r.detail, 'Updated 2 objections in the GTM Brain');
  const item = await getItem(db, WS, sec.id);
  assert.equal(item.version, 2);
  assert.equal(item.fields.status, 'proven');
  assert.equal(item.versions[0].changelog, 'From the workflow "Objection playbook"');
  assert.equal(item.versions[0].author_kind, 'root');
  assert.deepEqual((await listItems(db, WS, 'objections')).map(i => i.title), ['Per-seat pricing', 'Security review']);
  assert.equal((await listProposals(db, WS)).length, 0, 'no suggestions for an admin');
  const again = await writeWorkflowToBrain(db, WS, { text: ANSWER, owner: 'u1', workflow: { name: 'Objection playbook' } });
  assert.equal(again.saved, 0);
  assert.equal(again.detail, 'No change to Objections in the GTM Brain');
});

test('a test run writes nothing; the step says what it would do', async () => {
  const db = memDb(members('member'));
  const r = await writeWorkflowToBrain(db, WS, { text: ANSWER, owner: 'u1', workflow: { name: 'Objection playbook' }, dry: true });
  assert.equal(r.detail, 'Would suggest 2 updates to Objections in the GTM Brain');
  assert.equal((db.tables.brain_proposals ?? []).length, 0);
  assert.equal((db.tables.workspace_context_files ?? []).length, 0);
  assert.equal(brainDetail({ section: 'objections', mode: 'proposals', found: 0 }), 'Found no objection to add to Objections in the GTM Brain');
  assert.match(brainOutputText({ mode: 'proposals' }, parseBrainObjections(ANSWER)), /^Suggested updates to Objections in the GTM Brain.*\n- Security review: EU hosting in Frankfurt, then the SOC 2 report\. \(Proven\)/);
});

test('the old Objection playbook page goes into the brain once before the first write', async () => {
  const db = memDb({ ...members('member'), documents: [{ id: 'd1', workspace_id: WS, series: 'page:objection-playbook', status: 'live', title: 'Objection playbook', version: 3,
    sections: [{ label: 'Security review', body: 'Buyers ask who hosts the data.\n- **Answer:** EU hosting.' }] }] });
  const r = await writeWorkflowToBrain(db, WS, { text: ANSWER, owner: 'u1', workflow: { name: 'Objection playbook' } });
  assert.equal(r.proposed, 2);
  const props = await listProposals(db, WS);
  assert.equal(props.find(p => p.title === 'Security review').kind, 'update', 'the imported item is the one updated');
});

// ── The runner ─────────────────────────────────────────────────────────────

// Bennet's workflow as it was saved before GET-1409: the memory step reads the page, the AI step keeps it.
const LEGACY_STEPS = [
  { id: 'memory', type: 'memory', config: { pages: ['objection-playbook'], objections: { since: 'quarter' } } },
  { id: 'playbook', type: 'agent', config: { job: null, mode: 'write', page: { key: 'objection-playbook', title: 'Objection playbook' }, label: 'Rewrite the Objection playbook', model: 'sonnet', effort: 'high',
    prompt: 'Rewrite the Objection playbook page from the objections in memory and the current page. One section per objection, biggest first, each a ## heading.' } },
];

async function withModel(answer, fn) {
  const { registerAnthropicClient } = await import('../dist/llm/modelDoor.mjs');
  const before = process.env.WRITING_MODEL;
  process.env.WRITING_MODEL = 'claude-haiku-4-5-20251001';
  const asked = [];
  registerAnthropicClient({ messages: { create: async (req) => { asked.push(req); return { model: 'm', stop_reason: 'end_turn', usage: {}, content: [{ type: 'text', text: answer }] }; } } }, { acceptsFeature: false });
  try { return await fn(asked); } finally {
    if (before === undefined) delete process.env.WRITING_MODEL; else process.env.WRITING_MODEL = before;
    registerAnthropicClient(null);
  }
}

async function run(db, steps, { hold = false } = {}) {
  const { runStepsForTest: runSteps } = await import('../dist/services/automationRun.mjs');
  const logs = [];
  const auto = { id: 'wf1', name: 'Objection playbook', user_id: 'u1', steps };
  const ctx = { supabase: db, workspaceId: WS, entityId: null, writeAllInLoop: true, holdSends: hold, onLog: (l) => logs.splice(0, logs.length, ...l),
    seedData: [{ id: 'r', step: 1, label: 'Objections', text: 'Security review: 4 accounts' }] };
  await runSteps(auto, null, { stage: 'scheduled', ctx });
  return logs;
}

test('an old Objection playbook workflow keeps running and writes the brain, not the page (an owner: updates)', async () => {
  await withModel(ANSWER, async (asked) => {
    const db = memDb({ ...members('owner'), documents: [{ id: 'pg', workspace_id: WS, kind: 'report', series: 'page:objection-playbook', status: 'live', title: 'Objection playbook', version: 3,
      sections: [{ label: 'Security review', body: 'Old answer.\n- **Answer:** SOC 2 report.' }], body_md: '## Security review\n\nOld answer.' }] });
    const logs = await run(db, LEGACY_STEPS);
    assert.equal(db.tables.documents.length, 1, 'no page written');
    assert.equal(db.tables.documents[0].version, 3);
    const items = await listItems(db, WS, 'objections');
    assert.deepEqual(items.map(i => i.title), ['Per-seat pricing', 'Security review']);
    assert.equal(items.find(i => i.title === 'Security review').fields.response, 'EU hosting in Frankfurt, then the SOC 2 report.');
    const ai = logs.find(l => l.id === 'playbook');
    assert.equal(ai.status, 'ok');
    assert.equal(ai.detail, 'Updated 2 objections in the GTM Brain');
    assert.equal(ai.brain.mode, 'updates');
    // The brain's format comes last and wins over the old prompt's page format.
    const system = asked.at(-1).system;
    const sys = Array.isArray(system) ? system.map(b => b.text ?? '').join('\n') : String(system);
    assert.ok(sys.lastIndexOf('Answer with JSON only') > sys.lastIndexOf('Rewrite the Objection playbook page'));
    // The memory step read the brain (the page imported into it once), not the page.
    const mem = logs.find(l => l.id === 'memory');
    assert.match(mem.detail ?? '', /in the GTM Brain/);
  });
});

test("the new shape on a member's workflow suggests updates; a test run writes nothing", async () => {
  const steps = [
    { id: 'memory', type: 'memory', config: { objections: { since: 'quarter' }, brain: ['objections'] } },
    { id: 'playbook', type: 'agent', config: { mode: 'write', brain: 'objections', prompt: 'Update the GTM Brain\'s Objections.' } },
  ];
  await withModel(ANSWER, async () => {
    const db = memDb(members('member'));
    const held = await run(db, steps, { hold: true });
    assert.equal(held.find(l => l.id === 'playbook').detail, 'Would suggest 2 updates to Objections in the GTM Brain');
    assert.equal((db.tables.brain_proposals ?? []).length, 0);
    const logs = await run(db, steps);
    assert.equal(logs.find(l => l.id === 'playbook').detail, 'Suggested 2 updates to Objections in the GTM Brain');
    assert.equal((await listProposals(db, WS)).length, 2);
    assert.equal((db.tables.documents ?? []).length, 0, 'no page, no report');
  });
});

test('a database without the brain tables keeps the page as before', async () => {
  await withModel(PAGE_ANSWER, async () => {
    const db = memDb(members('owner'));
    const from = db.from.bind(db);
    const gone = { data: null, error: { code: '42P01', message: 'relation "brain_items" does not exist' } };
    const missing = new Proxy({}, { get: (_, k) => (k === 'then' ? (ok, bad) => Promise.resolve(gone).then(ok, bad) : k === 'single' || k === 'maybeSingle' ? async () => gone : () => missing) });
    db.from = (t) => (String(t).startsWith('brain_') ? missing : from(t));
    await run(db, LEGACY_STEPS);
    const live = (db.tables.documents ?? []).filter(d => d.status === 'live');
    assert.equal(live.length, 1);
    assert.equal(live[0].title, 'Objection playbook');
  });
});

test('the memory step hands the AI step what the brain holds', async () => {
  const db = memDb();
  await saveItem(db, WS, { section: 'objections', title: 'Security review', body: 'Who hosts it.', fields: { response: 'EU hosting.', status: 'proven' } }, { userId: 'u0', kind: 'person' });
  const m = await readMemory(db, WS, memorySpec({ brain: ['objections'] }), {});
  assert.match(m.primer, /The GTM Brain's Objections \(1\)/);
  assert.match(m.primer, /### Security review/);
  assert.match(m.primer, /response: EU hosting\./);
  assert.match(m.found, /1 in the GTM Brain/);
});
