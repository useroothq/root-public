// "Find companies like my ICP" looks for companies that would BUY what we sell (GET-1532).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runDataStep, likePrompt, isCompetitor } from '../dist/services/dataSteps.mjs';
import { brainCompetitorNames } from '../dist/brain/read.mjs';
import { targetOf, applyChange } from '../dist/brain/markdown.mjs';
import { memDb } from './helpers/memDb.mjs';

const WS = 'ws1';
const ENV = { APIFY_TOKEN: 'a', EXA_API_KEY: 'e', BLITZ_API_KEY: 'b' };
const competitor = (title, aliases = []) => { const t = targetOf({ section: 'competitors', title }); return { id: `c-${title}`, workspace_id: WS, path: t.path, body: applyChange(t, '', { title, fields: { aliases } }) }; };
const brain = () => memDb({ data_credit_usage: [], workspace_context_files: [
  { id: 'icp', workspace_id: WS, path: 'brain/icp/core.md', body: '---\ntitle: Ideal customer profile\n---\n\n# ICP\n\nRevenue teams using AI agents. Vertical SaaS, 20 to 80 people, US or Canada. Never AI infrastructure.\n' },
  { id: 'co', workspace_id: WS, path: 'brain/COMPANY.md', body: '---\ntitle: About Harborline\n---\n\n# About Harborline\n\nHarborline is a GTM brain that tells revenue teams who to reach out to and why.\n' },
  competitor('Fernpoint', ['Fernpoint AI']), competitor('Lumen Sales'),
] });

test('the search is written from the buyer\'s side: what we sell, who buys it, competitors off-limits', () => {
  const p = likePrompt({ icp: 'Revenue teams using AI agents.', ours: 'Harborline is a GTM brain for revenue teams.', competitors: ['fernpoint', 'lumen sales'] });
  assert.match(p, /What WE sell[\s\S]*Harborline is a GTM brain/, 'the writer knows what we sell');
  assert.match(p, /would BUY what we sell/);
  assert.match(p, /THEIR OWN business/);
  assert.match(p, /Never describe them by the problem we solve/, 'the trap: our own words find our competitors');
  assert.match(p, /NOT what we want: fernpoint, lumen sales/);
  assert.doesNotMatch(p, /and what they sell\. Name no company/, 'the old instruction that pointed at sellers is gone');
});

test('a competitor is left out by its exact name or its domain, never by a prefix', () => {
  const names = ['fernpoint', 'fernpoint ai', 'cargo'];
  assert.equal(isCompetitor({ name: 'Fernpoint', domain: 'fernpoint.example' }, names), true);
  assert.equal(isCompetitor({ name: 'Fernpoint AI', domain: 'getfernpoint.example' }, names), true, 'an alias');
  assert.equal(isCompetitor({ name: 'Something Else', domain: 'www.cargo.example' }, names), true, 'by its domain');
  assert.equal(isCompetitor({ name: 'Cargo Plus', domain: 'cargoplus.example' }, names), false, 'a logistics firm is not the competitor Cargo');
  assert.equal(isCompetitor({ name: 'Harbor Freight', domain: 'harborfreight.example' }, names), false);
});

test('competitor names come from the Brain, with what each is also called', async () => {
  assert.deepEqual((await brainCompetitorNames(brain(), WS)).sort(), ['fernpoint', 'fernpoint ai', 'lumen sales']);
  assert.deepEqual(await brainCompetitorNames(memDb({}), WS), []);
});

// "Like the ICP" is now one search per segment and signal (GET-1537, signalSearch.test.mjs); a step
// with its own query is still one search, and still keeps competitors out.
test('find_companies with a query: competitors are dropped and never charged', async () => {
  const ask = async () => { throw new Error('a step with its own query writes no search'); };
  const calls = [];
  const fetch = async (url, init) => {
    calls.push(JSON.parse(init.body));
    return { ok: true, status: 200, text: async () => JSON.stringify({ results: [
      { title: 'Fernpoint', url: 'https://fernpoint.example' },
      { title: 'Northwind Dental Software', url: 'https://northwind.example' },
      { title: 'Lumen Sales', url: 'https://lumensales.example' },
      { title: 'Meridian Clinic Systems', url: 'https://meridian.example' },
    ] }) };
  };
  const db = brain();
  const r = await runDataStep({ type: 'find_companies', config: { query: 'dental practice software companies in the US', max: 3 } }, { supabase: db, workspaceId: WS, ctx: { runId: 'r1' }, env: ENV, fetch, ask });
  assert.deepEqual(r.rows.map((x) => x.name), ['Northwind Dental Software', 'Meridian Clinic Systems'], 'the two competitors are gone');
  assert.equal(r.credits, 2, 'charged for the two buyers only');
  assert.match(r.detail, /2 competitors left out/, 'the run says so');
  assert.equal(calls[0].numResults, 8, 'a few extra asked for, so leaving competitors out does not leave the run short');
});

test('with no competitors on file, nothing extra is asked for and nothing is said', async () => {
  const db = memDb({ data_credit_usage: [], workspace_context_files: [] });
  const calls = [];
  const fetch = async (url, init) => { calls.push(JSON.parse(init.body)); return { ok: true, status: 200, text: async () => JSON.stringify({ results: [{ title: 'Northwind', url: 'https://northwind.example' }] }) }; };
  const r = await runDataStep({ type: 'find_companies', config: { query: 'dental software companies', max: 3 } }, { supabase: db, workspaceId: WS, ctx: {}, env: ENV, fetch });
  assert.equal(calls[0].numResults, 3);
  assert.doesNotMatch(r.detail, /competitor/);
});
