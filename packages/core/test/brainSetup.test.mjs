// The GTM Brain's research setup (GET-1400, PR 2): seven steps, the agent's plan, the server's run
// (website read, own plan or credits, honest "needs your agent" without a web search), answers parsed
// into PROPOSALS with real source URLs only, and Voice reading only the starter's own business email.
//
// Run: pnpm --filter @useroothq/core build && node --test packages/core/test/brainSetup.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { workingNote, SETUP_STEPS, runSteps, runStatus, nextStep, serverCan, agentPlan, stepPrompt, parseStepAnswer, readSite, ownBusinessEmails,
  startRun, markStep, latestRun, advanceRun, searchQueries, searchObjective, listProposals, marketKeyOf, cleanInput } from '../dist/brain/index.mjs';
import { memDb } from './helpers/memDb.mjs';

const WS = 'ws1';

test('seven steps, in order, each writing to its sections', () => {
  assert.deepEqual(SETUP_STEPS.map(s => s.label), ['Research your company', 'Shape your ICP and personas', 'Research competitors', 'Check hiring and tech stack',
    'Learn your voice', 'Propose keywords', 'Configure buying signals']);
  const steps = runSteps([{ id: 'company', status: 'done', proposals: 3 }, { id: 'bogus', status: 'done' }]);
  assert.equal(steps.length, 7);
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
  assert.deepEqual(searchQueries('company', { company: 'Harborline' }), []);
  assert.equal(searchQueries('competitors', { company: 'Harborline', website: 'harborline.example' }).length, 2, 'direct competitors, then alternatives (GET-1734)');
  // Every web search says what it is for (Exa's objective, GET-1424).
  for (const id of ['competitors', 'stack', 'keywords']) assert.match(searchObjective(id, { company: 'Harborline', website: 'harborline.example' }), /Harborline/);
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
  assert.match(none.text, /let them correct it before you propose it/);
  const withSite = agentPlan({ run: { id: 'r1', steps: [] }, website: 'harborline.example', company: 'Harborline' });
  assert.ok(!/^FIRST:/.test(withSite.text));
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
  assert.match(r.system, /Sections allowed: market, pillars/);
  // Each part of the company step is its own call, with its own sections and room (GET-1734).
  const o = stepPrompt('company', { company: 'Harborline', part: 'overview' });
  assert.equal(o.feature, 'brain-setup:company:overview');
  assert.match(o.system, /Sections allowed: market, products\./);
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

test('a server run on credits: website steps write their files (GET-1425), web search steps go to the agent, the run finishes', async () => {
  const db = memDb();
  const run = await startRun(db, WS, { userId: 'u1', mode: 'server', aiSource: 'credits' });
  assert.equal((await startRun(db, WS, { mode: 'server' })).id, run.id, 'one open run');
  const asked = [];
  const deps = {
    readSite: async () => [{ url: 'https://harborline.example', text: 'Fleet routing for logistics teams.' }],
    search: null,
    emails: async () => [],
    credits: async (req) => {
      asked.push(req.feature);
      if (req.feature === 'brain-setup:company:overview') return JSON.stringify({ items: [{ section: 'market', title: 'Overview', body: 'Routing for fleets.', fields: { shifting: ['EV fleets'] }, sources: ['https://harborline.example'] }] });
      if (req.feature === 'brain-setup:icp') return JSON.stringify({ items: [{ section: 'personas', title: 'Fleet manager', sources: ['https://harborline.example'] }] });
      return '{"items":[]}';
    },
  };
  const ctx = { website: 'harborline.example', company: 'Harborline' };
  const seen = [];
  for (let i = 0; i < 10; i++) {
    const cur = await latestRun(db, WS);
    const r = await advanceRun(db, cur, ctx, deps);
    if (!r) break;
    seen.push(`${r.step}:${r.status}`);
  }
  assert.deepEqual(seen, ['company:done', 'icp:done', 'competitors:needs_agent', 'stack:needs_agent', 'voice:done', 'keywords:needs_agent', 'signals:done']);
  // The company step is two calls (GET-1734): overview and products, then positioning and pillars.
  assert.deepEqual(asked, ['brain-setup:company:overview', 'brain-setup:company:positioning', 'brain-setup:icp', 'brain-setup:voice', 'brain-setup:signals']);
  const end = await latestRun(db, WS);
  assert.equal(end.status, 'done');
  assert.match(end.steps.find(s => s.id === 'competitors').note, /Ask your agent/);
  // The person asked for the research: what it finds is written, a version noted "From setup research".
  assert.deepEqual(await listProposals(db, WS), [], 'nothing left to accept');
  const paths = (db.tables.workspace_context_files ?? []).map(f => f.path);
  assert.ok(paths.includes('brain/MARKET.md') && paths.includes('brain/personas/fleet-manager.md'));
  const persona = db.tables.workspace_context_files.find(f => f.path === 'brain/personas/fleet-manager.md');
  assert.ok(db.tables.workspace_context_file_versions.some(v => v.file_id === persona.id && /^From setup research/.test(v.changelog)));
});

test('a server run on the own plan waits for the runner, then files the answer', async () => {
  const db = memDb();
  await startRun(db, WS, { userId: 'u1', mode: 'server', aiSource: 'own_plan' });
  let answer = null;
  const deps = {
    readSite: async () => [{ url: 'https://harborline.example', text: 'Fleet routing.' }], search: null, emails: async () => [],
    queueOwn: async () => ({ id: 'call-1', timeout_at: '2099-01-01T00:00:00Z' }),
    ownStatus: async () => (answer ? { state: 'answered', answer: { answer } } : { state: 'pending' }),
    dropOwn: async () => {},
  };
  const ctx = { website: 'harborline.example', company: 'Harborline' };
  assert.equal((await advanceRun(db, await latestRun(db, WS), ctx, deps)).status, 'waiting');
  assert.equal((await latestRun(db, WS)).status, 'waiting');
  assert.equal((await advanceRun(db, await latestRun(db, WS), ctx, deps)).status, 'waiting');
  answer = JSON.stringify({ items: [{ section: 'pillars', title: 'Fewer empty miles', sources: ['https://harborline.example'] }] });
  const r = await advanceRun(db, await latestRun(db, WS), ctx, deps);
  assert.deepEqual([r.step, r.status, r.proposals], ['company', 'done', 1]);
  const step = (await latestRun(db, WS)).steps[0];
  assert.equal(step.own_call, undefined, 'the call is let go');
});

test('an agent marks steps done on its run', async () => {
  const db = memDb();
  const run = await startRun(db, WS, { userId: 'u1', mode: 'agent' });
  const after = await markStep(db, WS, run.id, 'competitors', { status: 'done', add: 4 });
  assert.equal(after.steps.find(s => s.id === 'competitors').proposals, 4);
  assert.equal(after.status, 'running');
  await assert.rejects(() => markStep(db, WS, run.id, 'bogus', { status: 'done' }), (e) => e.code === 'unknown_step');
});

test('a website that cannot be opened stops the run: company failed with why, the rest skipped, no model asked', async () => {
  const db = memDb();
  await startRun(db, WS, { userId: 'u1', mode: 'server', aiSource: 'credits' });
  const asked = [];
  const deps = { readSite: async () => [], search: async () => [{ url: 'https://x.example', text: 'x' }], emails: async () => [],
    credits: async (req) => { asked.push(req.feature); return '{"items":[]}'; } };
  const r = await advanceRun(db, await latestRun(db, WS), { website: 'useroot.example', company: 'Root' }, deps);
  assert.deepEqual(r, { step: 'company', status: 'failed', stopped: 'website' });
  const end = await latestRun(db, WS);
  assert.equal(end.status, 'done');
  const company = end.steps.find(s => s.id === 'company');
  assert.equal(company.reason, 'website');
  assert.match(company.note, /Couldn't open useroot\.example\. Check your website/);
  assert.deepEqual(end.steps.slice(1).map(s => s.status), ['skipped', 'skipped', 'skipped', 'skipped', 'skipped', 'skipped']);
  assert.deepEqual(asked, []);
  assert.equal(await advanceRun(db, end, { website: 'useroot.example' }, deps), null, 'nothing left to do');
});

test('competitors are searched as direct competitors in the category, never as the best-known leaders; the ICP step may write segments to icp/ (GET-1463, GET-1734)', async () => {
  const q = searchQueries('competitors', { company: 'Harborline', website: 'harborline.example', category: 'fleet routing software', buyers: 'logistics teams' });
  assert.match(q[0], /^Direct competitors of Harborline \(harborline\.example\): other fleet routing software for logistics teams/);
  const sys = stepPrompt('competitors', { company: 'Harborline' }).system;
  assert.ok(!/best-known|market leaders/.test(sys));
  assert.match(sys, /three tiers/);
  assert.match(sys, /Never a broad platform just because it is famous/);
  const answer = JSON.stringify({ items: [
    { section: 'icp', title: 'Regional carriers', body: 'Logistics · 50 to 500 people · US\n\n## Why they buy\nEmpty miles cost them.', sources: ['https://harborline.example'] },
    { section: 'personas', title: 'Fleet manager', fields: { role: 'Runs the fleet.', problems: ['Empty miles.'] }, sources: ['https://harborline.example'] },
  ] });
  const items = parseStepAnswer('icp', answer, { allowed: ['https://harborline.example'] });
  assert.deepEqual(items.map(i => i.section), ['icp', 'personas']);
  const db = memDb();
  await startRun(db, WS, { userId: 'u1', mode: 'server', aiSource: 'credits' });
  const deps = { readSite: async () => [{ url: 'https://harborline.example', text: 'Fleet routing.' }], search: null, emails: async () => [], judge: async () => null,
    credits: async (req) => (req.feature === 'brain-setup:icp' ? answer : '{"items":[]}') };
  for (let i = 0; i < 3; i++) await advanceRun(db, await latestRun(db, WS), { website: 'harborline.example', company: 'Harborline' }, deps);
  const seg = db.tables.workspace_context_files.find(f => f.path === 'brain/icp/regional-carriers.md');
  assert.ok(seg, 'the segment has its own file');
  assert.match(seg.body, /## Why they buy/);
  const persona = db.tables.workspace_context_files.find(f => f.path === 'brain/personas/fleet-manager.md');
  assert.match(persona.body, /## Role/);
  assert.match(persona.body, /## Problems\n\n- Empty miles\./);
  assert.ok(!/\*\*Role:\*\*/.test(persona.body), 'fields are sections, not a bold-label paragraph');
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

test('a step says what it is doing before the model answers: reading the site, pages read, what it looks for (GET-1508)', async () => {
  const db = memDb();
  const run = await startRun(db, WS, { userId: 'u1', mode: 'server', aiSource: 'credits' });
  const note = () => db.tables.brain_setup_runs[0].steps.find(s => s.id === 'company').note;
  const seen = [];
  const deps = {
    readSite: async (_d, { onPage } = {}) => {
      seen.push(note());
      await onPage?.(1); await onPage?.(2); await onPage?.(3);
      seen.push(note());
      return [{ url: 'https://harborline.example', text: 'Fleet routing.' }];
    },
    search: null, emails: async () => [], judge: async () => null,
    credits: async () => { seen.push(note()); return '{"items":[]}'; },
  };
  await advanceRun(db, run, { website: 'harborline.example', company: 'Harborline' }, deps, { stepId: 'company' });
  assert.deepEqual(seen, ['Reading harborline.example', 'Read 3 pages', 'Looking for your market', "Finding how you're different"]);
  assert.equal(workingNote('icp'), 'Shaping your ICP and personas');
  assert.ok(SETUP_STEPS.every(s => workingNote(s.id)), 'every step has one');
});
