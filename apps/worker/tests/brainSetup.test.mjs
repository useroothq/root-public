// The GTM Brain's research setup in the worker (GET-1400, PR 2): open server runs work their steps,
// agent runs are left to the agent, and Exa is used only with a key.
//
// Run: cd apps/worker && node --test tests/brainSetup.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { gtmBrain } from '@useroothq/core';
import { advanceBrainSetups, kickBrainSetup, exaSearch, exaContents, getLink, isFirstServerRun, setupDeps } from '../src/workers/brainSetup.mjs';
import { memDb } from '../../../packages/core/test/helpers/memDb.mjs';

const WS = 'ws1';

test('one pass: a server run on credits works all seven steps (GET-1418); an agent run is not touched', async () => {
  const db = memDb({ workspaces: [{ id: WS, name: 'Harborline', website: 'harborline.example' }] });
  await gtmBrain.startRun(db, WS, { userId: 'u1', mode: 'server', aiSource: 'credits' });
  await gtmBrain.startRun(db, 'ws2', { userId: 'u2', mode: 'agent' });
  const deps = () => ({
    readSite: async () => [{ url: 'https://harborline.example', text: 'Fleet routing.' }], search: null, emails: async () => [],
    credits: async (req) => JSON.stringify({ items: req.feature.startsWith('brain-setup:company') ? [{ section: 'pillars', title: 'Fewer empty miles', sources: ['https://harborline.example'] }] : [] }),
  });
  assert.equal(await advanceBrainSetups(db, { deps }), 7);
  const run = await gtmBrain.latestRun(db, WS);
  assert.deepEqual(run.steps.map(s => s.status), ['done', 'done', 'needs_agent', 'needs_agent', 'done', 'needs_agent', 'done']);
  assert.equal(run.status, 'done');
  assert.equal((await gtmBrain.latestRun(db, 'ws2')).steps.every(s => s.status === 'pending'), true);
  // Setup research is written into its file, not suggested (GET-1425).
  assert.equal((await gtmBrain.listProposals(db, WS)).length, 0);
  assert.match(db.tables.workspace_context_files.find(f => f.path.startsWith('brain/pillars/')).body, /Fewer empty miles/, 'a pillar is a file of its own (GET-1472)');
});

test('no Exa key, no web search', async () => {
  assert.equal(exaSearch(''), null);
  const search = exaSearch('k', { fetchImpl: async (_u, init) => ({ ok: true, json: async () => ({ results: [{ url: 'https://tallyline.example', title: 'Tallyline', text: 'x', q: JSON.parse(init.body).query }] }) }) });
  assert.deepEqual(await search('harborline competitors'), [{ url: 'https://tallyline.example', title: 'Tallyline', text: 'x' }]);
});

test('the Exa request is the one Exa recommends: query, type auto, highlights, the objective, nothing else (GET-1424)', async () => {
  let sent = null;
  const search = exaSearch('k', { fetchImpl: async (_u, init) => { sent = { headers: init.headers, body: JSON.parse(init.body) }; return { ok: true, json: async () => ({ results: [{ url: 'https://tallyline.example', title: 'Tallyline', highlights: ['Fleet routing for regional carriers.', 'Cheaper than Harborline.'] }] }) }; } });
  const out = await search('harborline competitors', 'Find the direct competitors.');
  assert.deepEqual(sent.body, { query: 'harborline competitors', type: 'auto', objective: 'Find the direct competitors.', contents: { highlights: true } });
  assert.equal(sent.headers['x-api-key'], 'k');
  assert.deepEqual(out, [{ url: 'https://tallyline.example', title: 'Tallyline', text: 'Fleet routing for regional carriers.\nCheaper than Harborline.' }]);
  await search('harborline competitors');
  assert.equal('objective' in sent.body, false);
});

test('a pasted link that needs a browser is read through Exa contents; no key, no fallback (GET-1518)', async () => {
  assert.equal(exaContents(''), null);
  let sent = null;
  const read = exaContents('k', { fetchImpl: async (u, init) => { sent = { u, body: JSON.parse(init.body) }; return { ok: true, json: async () => ({ results: [{ url: 'https://harborline.notion.site/ICP', title: 'ICP', text: 'Regional carriers.' }] }) }; } });
  assert.deepEqual(await read('https://harborline.notion.site/ICP'), { title: 'ICP', text: 'Regional carriers.' });
  assert.equal(sent.u, 'https://api.exa.ai/contents');
  assert.deepEqual(sent.body, { urls: ['https://harborline.notion.site/ICP'], text: true });
  const none = exaContents('k', { fetchImpl: async () => ({ ok: false, status: 500 }) });
  assert.equal(await none('https://x.example'), null);
});

test('a pasted link never reaches a private address, not even through a redirect (GET-1518)', async () => {
  const asked = [];
  const fetchImpl = async (u) => { asked.push(u); return u === 'https://fernpoint.example/a'
    ? { status: 302, ok: false, headers: { get: () => 'http://169.254.169.254/latest/meta-data' } }
    : u === 'https://fernpoint.example/b' ? { status: 301, ok: false, headers: { get: () => '/c' } }
    : { status: 200, ok: true, text: async () => 'page ' + u }; };
  assert.equal(await getLink('https://fernpoint.example/a', { fetchImpl }), '');
  assert.equal(await getLink('http://localhost:8080/x', { fetchImpl }), '');
  assert.equal(await getLink('https://fernpoint.example/b', { fetchImpl }), 'page https://fernpoint.example/c');
  assert.ok(!asked.some(u => /169\.254|localhost/.test(u)), asked.join(' '));
});

test("a run reads the company's own docs once per pass: its repo's markdown and its pasted links (GET-1518)", async () => {
  const db = memDb({
    workspace_context_repos: [{ workspace_id: WS, github_repo: 'harborline/gtm', github_branch: 'main' }],
    workspace_context_files: [{ id: 'f1', workspace_id: WS, repo_path: 'gtm/voice.md', title: 'Voice', body: 'We write plainly. '.repeat(20), visibility: 'workspace' }],
  });
  const run = await gtmBrain.startRun(db, WS, { userId: 'u1', mode: 'server', aiSource: 'credits', sources: { links: ['https://fernpoint.example/deck'] } });
  let gets = 0;
  const deps = setupDeps(db, run, { search: null, get: async () => { gets++; return 'Our deck. '.repeat(40); }, contents: null });
  const a = await deps.ownDocs();
  const b = await deps.ownDocs();
  assert.deepEqual(a.map(d => d.url), ['https://github.com/harborline/gtm/blob/main/gtm/voice.md', 'https://fernpoint.example/deck']);
  assert.equal(a, b, 'read once');
  assert.equal(gets, 1);
});

// PR 3: the daily update loop runs for workspaces with a brain only.
test('the daily loop learns for every workspace with a brain, and only those', async () => {
  const { learnBrains } = await import('../src/workers/brainLearn.mjs');
  const db = memDb({ brain_items: [{ workspace_id: 'w1', status: 'live' }, { workspace_id: 'w1', status: 'live' }, { workspace_id: 'w2', status: 'archived' }],
    workspace_context_files: [{ workspace_id: 'w3', path: 'brain/BRAIN.md' }, { workspace_id: 'w4', path: null }] });
  const seen = [];
  const r = await learnBrains(db, { learn: async (_db, ws) => { seen.push(ws); return { proposed: 2 }; } });
  assert.deepEqual(seen.sort(), ['w1', 'w3']);
  assert.deepEqual(r, { workspaces: 2, proposed: 4 });
});

test('the first server research is on us; a later run is paid from usage (GET-1454)', async () => {
  const db = memDb({ workspaces: [{ id: WS, name: 'Harborline', website: 'harborline.example' }] });
  const first = await gtmBrain.startRun(db, WS, { userId: 'u1', mode: 'server', aiSource: 'credits' });
  assert.equal(await isFirstServerRun(db, first), true);
  const firstRow = db.tables.brain_setup_runs.find(r => r.id === first.id);
  firstRow.status = 'done'; firstRow.steps[0].status = 'done';   // it researched something
  await new Promise(r => setTimeout(r, 5));
  const second = await gtmBrain.startRun(db, WS, { userId: 'u1', mode: 'server', aiSource: 'credits' });
  assert.notEqual(second.id, first.id);
  assert.equal(await isFirstServerRun(db, second), false);
  assert.equal(await isFirstServerRun(db, first), true);
});

test('a run that says own_plan still researches on our models: no runner, every step answered (2026-11-20)', async () => {
  const db = memDb({ workspaces: [{ id: WS, name: 'Harborline', website: 'harborline.example' }] });
  await gtmBrain.startRun(db, WS, { userId: 'u1', mode: 'server', aiSource: 'own_plan' });
  const { setupDeps } = await import('../src/workers/brainSetup.mjs');
  let ours = 0;
  const deps = (sb, run) => ({ ...setupDeps(sb, run, { search: null }),
    readSite: async () => [{ url: 'https://harborline.example', text: 'Fleet routing.' }], emails: async () => [],
    credits: async () => { ours++; return JSON.stringify({ items: [] }); } });
  await advanceBrainSetups(db, { deps });
  const run = await gtmBrain.latestRun(db, WS);
  assert.ok(ours > 0, 'answered on our models');
  assert.equal(run.steps.some((s) => s.status === 'failed' || s.status === 'waiting'), false);
});

test('a run where every step failed does not use up the free research (2026-11-20)', async () => {
  const db = memDb({ workspaces: [{ id: WS, name: 'Harborline', website: 'harborline.example' }] });
  const first = await gtmBrain.startRun(db, WS, { userId: 'u1', mode: 'server', aiSource: 'credits' });
  const row = db.tables.brain_setup_runs.find((r) => r.id === first.id);
  row.status = 'done'; row.steps = row.steps.map((s) => ({ ...s, status: 'failed' }));
  await new Promise((r) => setTimeout(r, 5));
  const second = await gtmBrain.startRun(db, WS, { userId: 'u1', mode: 'server', aiSource: 'credits' });
  assert.equal(await isFirstServerRun(db, second), true);
  db.tables.brain_setup_runs.find((r) => r.id === second.id).steps[0].status = 'done';
  db.tables.brain_setup_runs.find((r) => r.id === second.id).status = 'done';
  await new Promise((r) => setTimeout(r, 5));
  const third = await gtmBrain.startRun(db, WS, { userId: 'u1', mode: 'server', aiSource: 'credits' });
  assert.equal(await isFirstServerRun(db, third), false);
});

test('after the company step, the other steps run at the same time and none overwrites another (GET-1463)', async () => {
  const db = memDb({ workspaces: [{ id: WS, name: 'Harborline', website: 'harborline.example' }] });
  await gtmBrain.startRun(db, WS, { userId: 'u1', mode: 'server', aiSource: 'credits' });
  let inFlight = 0, most = 0;
  const order = [];
  const deps = () => ({
    readSite: async () => [{ url: 'https://harborline.example', text: 'Fleet routing.' }],
    search: async () => [{ url: 'https://news.example/a', text: 'Fleet routing news.' }], emails: async () => [], judge: async () => null,
    credits: async (req) => {
      order.push(req.feature); inFlight++; most = Math.max(most, inFlight);
      await new Promise((r) => setTimeout(r, 20));
      inFlight--;
      return '{"items":[]}';
    },
  });
  assert.equal(await advanceBrainSetups(db, { deps }), 7);
  assert.deepEqual(order.slice(0, 2), ['brain-setup:company:overview', 'brain-setup:company:positioning'], 'the company step goes first, in two passes (GET-1734)');
  assert.ok(most >= 5, `steps after the company ran together (most at once: ${most})`);
  const run = await gtmBrain.latestRun(db, WS);
  assert.deepEqual(run.steps.map(s => s.status), ['done', 'done', 'done', 'done', 'done', 'done', 'done']);
  assert.equal(run.status, 'done');
});

test('a step that hangs is marked failed after the time limit; the others finish (GET-1463)', async () => {
  const db = memDb({ workspaces: [{ id: WS, name: 'Harborline', website: 'harborline.example' }] });
  await gtmBrain.startRun(db, WS, { userId: 'u1', mode: 'server', aiSource: 'credits' });
  const deps = () => ({
    readSite: async () => [{ url: 'https://harborline.example', text: 'Fleet routing.' }], search: null, emails: async () => [], judge: async () => null,
    credits: (req) => (req.feature === 'brain-setup:icp' ? new Promise(() => {}) : Promise.resolve('{"items":[]}')),
  });
  await advanceBrainSetups(db, { deps, limitMs: 50 });
  const run = await gtmBrain.latestRun(db, WS);
  const icp = run.steps.find(s => s.id === 'icp');
  assert.equal(icp.status, 'failed');
  assert.match(icp.note, /Took too long/);
  assert.equal(run.steps.find(s => s.id === 'signals').status, 'done');
  assert.equal(run.status, 'done');
});

test("the research's duplicate check asks our models, never the person's runner (GET-1463)", async () => {
  const db = memDb({ workspaces: [{ id: WS, name: 'Harborline', website: 'harborline.example', workflow_ai_source: 'own_plan' }] });
  const judge = gtmBrain.brainJudge(db, WS, { userId: 'u1', source: 'credits', waitMs: 10 });
  await judge({ system: 's', prompt: 'p' }).catch(() => null);
  assert.equal((db.tables.own_model_calls ?? []).length, 0, 'nothing queued for the runner');
});

// GET-1508: a new run starts the moment it is created, not at the next 15 second pass.
const quickDeps = (onAsk = () => '{"items":[]}') => () => ({
  readSite: async () => [{ url: 'https://harborline.example', text: 'Fleet routing.' }], search: null, emails: async () => [], judge: async () => null,
  credits: async (req) => onAsk(req),
});

test('a kick works a new run straight away; an agent run, a finished run or an unknown id is left alone (GET-1508)', async () => {
  const db = memDb({ workspaces: [{ id: WS, name: 'Harborline', website: 'harborline.example' }] });
  const run = await gtmBrain.startRun(db, WS, { userId: 'u1', mode: 'server', aiSource: 'credits' });
  const agent = await gtmBrain.startRun(db, 'ws2', { userId: 'u2', mode: 'agent' });
  assert.equal(await kickBrainSetup(db, agent.id, { deps: quickDeps() }), 0);
  assert.equal(await kickBrainSetup(db, 'nope', { deps: quickDeps() }), 0);
  assert.equal(await kickBrainSetup(db, run.id, { deps: quickDeps() }), 7);
  assert.equal((await gtmBrain.latestRun(db, WS)).status, 'done');
  assert.equal(await kickBrainSetup(db, run.id, { deps: quickDeps() }), 0, 'done: nothing left');
});

test('the 15 second pass and a kick never work the same run at once, and a long run does not hold up a new one (GET-1508)', async () => {
  const db = memDb({ workspaces: [{ id: WS, name: 'Harborline', website: 'harborline.example' }, { id: 'ws3', name: 'Fernpoint', website: 'fernpoint.example' }] });
  const slow = await gtmBrain.startRun(db, WS, { userId: 'u1', mode: 'server', aiSource: 'credits' });
  let release;
  const gate = new Promise((r) => { release = r; });
  let asked = 0;
  const deps = (sb, run) => quickDeps(async () => { asked++; if (run.id === slow.id) await gate; return '{"items":[]}'; })(sb, run);
  const pass = advanceBrainSetups(db, { deps });               // stuck on the slow run's company step
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(await kickBrainSetup(db, slow.id, { deps }), 0, 'already being worked');
  assert.equal(await advanceBrainSetups(db, { deps }), 0, 'a second pass skips it too');
  const fresh = await gtmBrain.startRun(db, 'ws3', { userId: 'u3', mode: 'server', aiSource: 'credits' });
  assert.equal(await kickBrainSetup(db, fresh.id, { deps }), 7, 'the new run finishes while the slow one is still going');
  release();
  assert.equal(await pass, 7);
  assert.equal(asked, 10, 'five answers per run (the company in two passes, icp, voice, signals), none twice');
  assert.equal(await advanceBrainSetups(db, { deps }), 0);
});

test('a pass that selected a run before a kick finished it does not research it again (GET-1508)', async () => {
  const db = memDb({ workspaces: [{ id: WS, name: 'Harborline', website: 'harborline.example' }] });
  const run = await gtmBrain.startRun(db, WS, { userId: 'u1', mode: 'server', aiSource: 'credits' });
  let asked = 0;
  const deps = quickDeps(() => { asked++; return '{"items":[]}'; });
  const stale = { ...db.tables.brain_setup_runs.find(r => r.id === run.id), steps: structuredClone(run.steps) };
  assert.equal(await kickBrainSetup(db, run.id, { deps }), 7);
  // The pass's select happened before the kick finished: hand it the old row.
  const from = db.from.bind(db);
  const staleDb = { ...db, from: (t) => { const q = from(t); if (t !== 'brain_setup_runs') return q; const sel = q.select; q.select = (...a) => { const r = sel(...a); r.in = () => ({ order: () => ({ limit: async () => ({ data: [stale], error: null }) }) }); return r; }; return q; } };
  assert.equal(await advanceBrainSetups(staleDb, { deps }), 0);
  assert.equal(asked, 5);
});

test('a step past its time limit writes no more notes over its failed status (GET-1508)', async () => {
  const db = memDb({ workspaces: [{ id: WS, name: 'Harborline', website: 'harborline.example' }] });
  await gtmBrain.startRun(db, WS, { userId: 'u1', mode: 'server', aiSource: 'credits' });
  let late;
  const deps = () => ({ ...quickDeps()(), readSite: (_d, { onPage } = {}) => new Promise((r) => { late = () => { onPage?.(1); r([{ url: 'https://harborline.example', text: 'Fleet routing.' }]); }; }) });
  await kickBrainSetup(db, (await gtmBrain.latestRun(db, WS)).id, { deps, limitMs: 30 });
  late();
  await new Promise((r) => setTimeout(r, 30));
  const company = (await gtmBrain.latestRun(db, WS)).steps.find(s => s.id === 'company');
  assert.equal(company.status, 'failed');
  assert.match(company.note, /Took too long/);
});

test("a step the model couldn't answer says so in plain words, never the provider's error (GET-1733)", async () => {
  const db = memDb({ workspaces: [{ id: WS, name: 'Harborline', website: 'harborline.example' }] });
  await gtmBrain.startRun(db, WS, { userId: 'u1', mode: 'server', aiSource: 'credits' });
  const deps = () => ({
    readSite: async () => [{ url: 'https://harborline.example', text: 'Fleet routing.' }], search: null, emails: async () => [],
    credits: async () => { throw new Error('openai/gpt-x unavailable: openrouter 402: This request requires more credits'); },
  });
  const warn = console.warn; console.warn = () => {};
  try { await advanceBrainSetups(db, { deps }); } finally { console.warn = warn; }
  const failed = (await gtmBrain.latestRun(db, WS)).steps.filter(s => s.status === 'failed');
  assert.ok(failed.length > 0);
  for (const s of failed) {
    assert.doesNotMatch(s.note, /openrouter|402|credits/i);
    assert.match(s.note, /research/i);
  }
});
