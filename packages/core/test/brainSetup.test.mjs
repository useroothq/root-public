// The GTM Brain's research setup (GET-1400, PR 2): seven steps, the agent's plan, the server's run
// (website read, own plan or credits, honest "needs your agent" without a web search), answers parsed
// into PROPOSALS with real source URLs only, and Voice reading only the starter's own business email.
//
// Run: pnpm --filter @useroothq/core build && node --test packages/core/test/brainSetup.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SETUP_STEPS, STEP_CONFIRM, runSteps, runStatus, nextStep, serverCan, agentPlan, stepPrompt, parseStepAnswer, readSite, ownBusinessEmails,
  startRun, markStep, latestRun, marketKeyOf, cleanInput } from '../dist/brain/index.mjs';
import { memDb } from './helpers/memDb.mjs';

const WS = 'ws1';

test('eight steps, in order, each writing to its sections', () => {
  assert.deepEqual(SETUP_STEPS.map(s => s.label), ['Research your company', 'Shape your ICP and personas', 'Research competitors', 'Learn how you sell', 'Check hiring and tech stack',
    'Propose keywords', 'Configure buying signals', 'Learn your voice']);
  const steps = runSteps([{ id: 'company', status: 'done', proposals: 3 }, { id: 'bogus', status: 'done' }]);
  assert.equal(steps.length, 8);
  assert.equal(steps[0].proposals, 3);
  assert.equal(runStatus(steps), 'running');
  assert.equal(nextStep(steps).id, 'icp');
  assert.equal(runStatus(runSteps([])), 'queued');
  assert.equal(runStatus(runSteps(SETUP_STEPS.map(s => ({ id: s.id, status: 'needs_agent' })))), 'done');
});

test('the server does what it can: no web search means the agent does competitors, stack and keywords', () => {
  assert.equal(serverCan({ id: 'company' }, { website: 'harborline.example' }), true);
  assert.equal(serverCan({ id: 'company' }, {}), 'no_website');
  assert.equal(serverCan({ id: 'competitors' }, { website: 'harborline.example' }), 'needs_web_search');
  assert.equal(serverCan({ id: 'competitors' }, { website: 'x.example', webSearch: true }), true);
  assert.equal(serverCan({ id: 'voice' }, {}), true, 'voice can read email alone');
  assert.equal(serverCan({ id: 'signals' }, {}), true);
});

test("the agent's plan: every open step with how to do it, how to propose, how to mark a step done", () => {
  const p = agentPlan({ run: { id: 'r1', steps: [{ id: 'company', status: 'done' }] }, website: 'harborline.example', company: 'Harborline', brain: '## Personas (0)' });
  assert.equal(p.run_id, 'r1');
  assert.match(p.text, /Set up the GTM Brain for Harborline \(harborline\.example\)/);
  assert.match(p.text, /\[done\] company: Research your company/);
  assert.match(p.text, /\[ \] competitors: Research competitors → competitors\n {3}Find the competitors buyers really compare/);
  assert.match(p.text, /step: "<step id>", status: "done" \| "skipped"/);
  assert.ok(!/\[done\] company[^\n]*\n {3}Read the company/.test(p.text), 'a done step has no instructions');
});

test('the plan asks for the website first when there is none, and lets the user choose what goes in (GET-1675)', () => {
  const none = agentPlan({ run: { id: 'r1', steps: [] }, company: null });
  assert.match(none.text, /^FIRST: ask the user for their company website/);
  assert.match(none.text, /The user decides what goes in/);
  assert.match(none.text, /THE USER APPROVES EVERYTHING/);
  const withSite = agentPlan({ run: { id: 'r1', steps: [] }, website: 'harborline.example', company: 'Harborline' });
  assert.ok(!/^FIRST:/.test(withSite.text));
});

test('in a chat the user approves each step before it goes in, in a set order, and gets the Brain link at the end (GET-1675)', () => {
  // Every step has its question, like the cards in /welcome; only the audience asks before researching.
  for (const s of SETUP_STEPS) assert.ok(STEP_CONFIRM[s.id]?.ask, `${s.id} asks`);
  assert.deepEqual(SETUP_STEPS.filter(s => STEP_CONFIRM[s.id].before).map(s => s.id), ['icp', 'selling']);
  const p = agentPlan({ run: { id: 'r1', steps: [{ id: 'company', status: 'done' }] }, website: 'harborline.example', company: 'Harborline', brainUrl: 'https://app.harborline.example/brain' });
  assert.match(p.text, /confirmed: true/);
  assert.match(p.text, /What they drop is never proposed/);
  assert.match(p.text, /THE ORDER[^\n]*\n1\. Your company \(done\)\n2\. Your ideal customer and buyer personas\n3\. Your competitors\n4\. How you sell\n5\. Market signals and keywords\n6\. Your voice\n/);
  assert.match(p.text, /\[ \] icp:[^\n]*\n {3}FIRST ASK: Before you research: ask who their best customers are/);
  assert.match(p.text, /\n {3}CONFIRM: List the competitors as a numbered list/);
  assert.match(p.text, /WHEN EVERY STEP IS DONE: give the user the link to see their Brain: https:\/\/app\.harborline\.example\/brain/);
  assert.equal(p.brain_url, 'https://app.harborline.example/brain');
  assert.equal(p.finished, false);
  const done = agentPlan({ run: { id: 'r1', steps: SETUP_STEPS.map(s => ({ id: s.id, status: s.id === 'stack' ? 'skipped' : 'done' })) }, website: 'harborline.example', company: 'Harborline', brainUrl: 'https://app.harborline.example/brain' });
  assert.equal(done.finished, true);
  assert.match(done.text, /THE BRAIN IS READY\. Give the user the link to see it: https:\/\/app\.harborline\.example\/brain/);
  assert.ok(!/CONFIRM:/.test(done.text), 'nothing left to ask');
});

test('an answer becomes proposals for the step\'s sections only, each with a source the step read', () => {
  const text = 'Here you go: {"items":[' +
    '{"section":"personas","title":"RevOps leader","body":"Owns the CRM.","fields":{"problems":["Dirty CRM"]},"sources":["https://harborline.example/customers"],"reason":"Named on the customers page"},' +
    '{"section":"competitors","title":"Wrong section","sources":["https://harborline.example"]},' +
    '{"section":"personas","title":"Made up","sources":["https://invented.example/page"]},' +
    '{"section":"personas","title":"No source"}]}';
  const items = parseStepAnswer('icp', text, { allowed: ['https://harborline.example'] });
  assert.deepEqual(items.map(i => i.title), ['RevOps leader']);
  assert.deepEqual(items[0].evidence.sources, [{ url: 'https://harborline.example/customers' }]);
  assert.deepEqual(parseStepAnswer('icp', 'no json'), []);
  assert.deepEqual(parseStepAnswer('icp', '{"items": "x"}'), []);
});

test('the prompt holds the sources and the brain, and asks for JSON with sources', () => {
  const r = stepPrompt('company', { company: 'Harborline', website: 'harborline.example', site: [{ url: 'https://harborline.example', text: 'We help fleets.' }], brain: '(empty)' });
  assert.equal(r.feature, 'brain-setup:company');
  assert.match(r.system, /Answer with JSON only/);
  assert.match(r.system, /Sections allowed: company, market, pillars/);
  // Each part of the company step is its own call, with its own sections and room (GET-1734).
  const o = stepPrompt('company', { company: 'Harborline', part: 'overview' });
  assert.equal(o.feature, 'brain-setup:company:overview');
  assert.match(o.system, /Sections allowed: company, market, products\./);
  assert.equal(o.tier, 'brain_strong');
  assert.equal(o.max_tokens, 6000);
  assert.match(stepPrompt('company', { part: 'positioning' }).system, /Sections allowed: value-prop, pillars\./);
  assert.equal(stepPrompt('voice', {}).tier, 'brain');
  assert.match(r.messages[0].content, /SOURCE https:\/\/harborline\.example\nWe help fleets\./);
});

test('the Market profile keeps its own keys: "ICP" is the ICP', () => {
  assert.equal(marketKeyOf('Ideal customer profile'), 'icp');
  assert.equal(marketKeyOf('ICP'), 'icp');
  assert.equal(marketKeyOf('Overview'), 'overview');
  assert.equal(marketKeyOf('Pricing'), null);
  assert.equal(cleanInput({ section: 'market', title: 'Ideal customer profile' }).value.key, 'icp');
  assert.equal(cleanInput({ section: 'personas', title: 'Company' }).value.key, 'company');
});

test('the site: home and its main pages, as text', async () => {
  const html = { 'https://harborline.example': '<a href="/pricing">p</a><a href="/blog/x">b</a><script>x()</script><p>' + 'Fleet routing for logistics teams. '.repeat(10) + '</p>',
    'https://harborline.example/pricing': '<p>' + 'Team plan, per fleet. '.repeat(20) + '</p>' };
  const pages = await readSite('https://www.harborline.example/', { get: async (u) => html[u] ?? '' });
  assert.deepEqual(pages.map(p => p.url), ['https://harborline.example', 'https://harborline.example/pricing']);
  assert.ok(!pages[0].text.includes('x()'));
});

test('voice reads only the starter\'s own sent business email: no free mail, no personal mailbox, no internal mail', async () => {
  const body = (t) => `${t} `.repeat(12);
  const db = memDb({
    workspace_members: [{ workspace_id: WS, user_id: 'u1', personal_mailboxes: ['jordan.side@harborline.example'] }],
    workspace_own_domains: [{ workspace_id: WS, domain: 'harborline.example' }],
    observations: [
      { workspace_id: WS, property: 'interaction.email_sent', owner_user_id: 'u1', raw: { from: 'jordan@harborline.example', to: ['dana@fernpoint.example'], text: body('Happy to send the pilot plan') } },
      { workspace_id: WS, property: 'interaction.email_sent', owner_user_id: 'u1', raw: { from: 'jordan@mail.gmail.example', to: ['x@fernpoint.example'], text: body('free mail') } },
      { workspace_id: WS, property: 'interaction.email_sent', owner_user_id: 'u1', raw: { from: 'jordan@gmail.com', to: ['x@fernpoint.example'], text: body('personal') } },
      { workspace_id: WS, property: 'interaction.email_sent', owner_user_id: 'u1', raw: { from: 'jordan.side@harborline.example', to: ['x@fernpoint.example'], text: body('marked personal') } },
      { workspace_id: WS, property: 'interaction.email_sent', owner_user_id: 'u1', raw: { from: 'jordan@harborline.example', to: ['avery@harborline.example'], text: body('internal') } },
      { workspace_id: WS, property: 'interaction.email_sent', owner_user_id: 'u2', raw: { from: 'imogen@harborline.example', to: ['x@fernpoint.example'], text: body('someone else') } },
    ],
  });
  const out = await ownBusinessEmails(db, WS, 'u1');
  assert.equal(out.length, 1);
  assert.match(out[0], /^Happy to send the pilot plan/);
  assert.deepEqual(await ownBusinessEmails(db, WS, null), []);
});

test('an agent marks steps done on its run', async () => {
  const db = memDb();
  const run = await startRun(db, WS, { userId: 'u1', mode: 'agent' });
  const after = await markStep(db, WS, run.id, 'competitors', { status: 'done', add: 4 });
  assert.equal(after.steps.find(s => s.id === 'competitors').proposals, 4);
  assert.equal(after.status, 'running');
  await assert.rejects(() => markStep(db, WS, run.id, 'bogus', { status: 'done' }), (e) => e.code === 'unknown_step');
});

test('the company step: how it is different, and pillars as pain, value proposition and proof (GET-1471)', async () => {
  const answer = JSON.stringify({ items: [
    { section: 'value-prop', title: "How it's different", body: '- **Not a CRM.** A CRM stores fields; this keeps what buyers said.', sources: ['https://acme.com'] },
    { section: 'pillars', title: 'Pipeline reviews run on stale CRM fields', fields: { pain: 'Reviews run on stale fields.', value: 'One record per account that updates itself.', for: ['Head of RevOps'], proof: [] }, sources: ['https://acme.com/product'] },
  ] });
  const items = parseStepAnswer('company', answer, { allowed: ['https://acme.com'] });
  assert.deepEqual(items.map(i => i.section), ['value-prop', 'pillars']);
  assert.equal(items[1].fields.value, 'One record per account that updates itself.');
  const s = SETUP_STEPS.find(x => x.id === 'icp').agent;
  for (const part of ['Tools they already use', 'Technical capacity', 'Not a fit when', 'buying role']) assert.ok(s.includes(part), part);
});

test('the site\'s pages are read at the same time, in rank order, and each read page is counted as it lands (GET-1508)', async () => {
  const paths = ['about', 'product', 'pricing', 'customers'];
  const html = { 'https://harborline.example': paths.map(p => `<a href="/${p}">${p}</a>`).join('') + '<p>' + 'Fleet routing for logistics teams. '.repeat(10) + '</p>' };
  for (const p of paths) html[`https://harborline.example/${p}`] = '<p>' + `The ${p} page. `.repeat(20) + '</p>';
  const get = async (u) => { await new Promise(r => setTimeout(r, 80)); return html[u] ?? ''; };
  const counted = [];
  const t0 = Date.now();
  const pages = await readSite('harborline.example', { get, onPage: (n) => counted.push(n) });
  const took = Date.now() - t0;
  assert.deepEqual(pages.map(p => p.url.replace('https://harborline.example', '') || '/'), ['/', '/about', '/product', '/pricing', '/customers']);
  assert.ok(took < 300, `home, then the four pages at once (${took}ms; one by one would be 400ms)`);
  assert.deepEqual(counted, [1, 2, 3, 4, 5]);
});
