// Data steps in Plays (GET-1480): capped, behind the credit gate, charged per hit, rows to the next
// step, and outside rows checked against the ICP before anything leaves the Play. No network: fetch is faked.
// Run: pnpm --filter @useroothq/core build && node --test packages/core/test/dataSteps.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runDataStep, dataStepsProblem, dataCreditsMax, capOf, engagerRows, parseIcpAnswer, TEST_MAX } from '../dist/services/dataSteps.mjs';
import { memDb } from './helpers/memDb.mjs';

const WS = 'ws1';
const ENV = { APIFY_TOKEN: 'a', EXA_API_KEY: 'e', BLITZ_API_KEY: 'b' };
const ok = (body) => ({ ok: true, status: 200, text: async () => JSON.stringify(body) });
const fakeFetch = (routes) => { const calls = []; const f = async (url, init) => { calls.push({ url: String(url), body: JSON.parse(init.body) }); const hit = routes.find(([re]) => re.test(String(url))); return hit ? ok(hit[1](JSON.parse(init.body))) : { ok: false, status: 404, text: async () => '{"message":"nope"}' }; }; f.calls = calls; return f; };

test('caps: a default, a ceiling, and 5 in a test run', () => {
  assert.equal(capOf('linkedin_engagers'), 100);
  assert.equal(capOf('linkedin_engagers', 9999), 500);
  assert.equal(capOf('find_companies', 40, { test: true }), TEST_MAX);
});

test('the server refuses outside rows that skip the ICP check, and steps without their input', () => {
  const engagers = [{ type: 'linkedin_posts', config: { creators: ['https://www.linkedin.com/in/x/'] } }, { type: 'linkedin_engagers', config: {} }];
  assert.equal(dataStepsProblem([...engagers, { type: 'save_rows', config: {} }]).error, 'icp_check_required');
  assert.equal(dataStepsProblem([...engagers, { type: 'icp_check' }, { type: 'save_rows' }]), null);
  // find_people after a check brings new people in: checked again.
  assert.equal(dataStepsProblem([{ type: 'find_companies', config: { like: 'icp' } }, { type: 'icp_check' }, { type: 'find_people', config: { titles: ['CRO'] } }, { type: 'gmail' }]).error, 'icp_check_required');
  assert.equal(dataStepsProblem([{ type: 'find_companies', config: {} }]).error, 'query_required');
  // Since GET-1520 neither is an error: with no `signal` the Brain's Signals are looked for, and with
  // no `creators` LinkedIn is searched for the Brain's Signals and Keywords. An empty Brain stops at
  // run time with no_signals_in_brain, the way a missing ICP stops with no_icp_in_brain.
  assert.equal(dataStepsProblem([{ type: 'company_signals', config: {} }]), null);
  assert.equal(dataStepsProblem([{ type: 'linkedin_posts', config: {} }]), null);
  // ...but leaving the Play still needs the ICP check, whatever started it.
  assert.equal(dataStepsProblem([{ type: 'linkedin_posts', config: { search: ['launched our podcast'] } }, { type: 'save_rows' }]).error, 'icp_check_required');
});

test('the most one run can cost is summed from the caps', () => {
  const steps = [{ type: 'linkedin_posts', config: { max: 5 } }, { type: 'linkedin_engagers', config: { max: 200 } }, { type: 'icp_check' }, { type: 'find_email', config: { max: 50 } }];
  assert.equal(dataCreditsMax(steps), 5 * 1 + 200 * 1 + 50 * 6);
});

test('LinkedIn engagers: one row per person, comment kept, charged one credit each', async () => {
  const items = [
    { commentary: 'We fight this every quarter', actor: { name: 'Dana Whitlow', linkedinUrl: 'https://www.linkedin.com/in/dana/', position: 'VP Sales at Harborline' } },
    { commentary: 'Same here', actor: { name: 'Dana Whitlow', linkedinUrl: 'https://linkedin.com/in/dana' } },
    { commentary: 'Interesting', actor: { name: 'Leo Park', linkedinUrl: 'https://www.linkedin.com/in/leo/', position: 'RevOps' } },
    { commentary: 'Great post', actor: { name: 'The Marketing Lens', linkedinUrl: 'https://www.linkedin.com/company/themarketing' } },
  ];
  assert.equal(engagerRows(items, 'comments').length, 2);
  const db = memDb({ data_credit_usage: [] });
  const fetch = fakeFetch([[/linkedin-post-comments/, () => items]]);
  const r = await runDataStep({ id: 'people', type: 'linkedin_engagers', config: { posts: ['https://www.linkedin.com/posts/x'], max: 50 } }, { supabase: db, workspaceId: WS, ctx: { runId: 'run1' }, env: ENV, fetch });
  assert.deepEqual(r.rows.map((x) => x.name), ['Dana Whitlow', 'Leo Park']);
  assert.equal(r.rows[0].comment, 'We fight this every quarter');
  assert.equal(r.credits, 2);
  assert.equal(r.detail, 'Found 2 people');
  assert.equal(db.tables.data_credit_usage[0].credits, 2);
  assert.equal(fetch.calls[0].body.maxItems, 50);
  assert.match(fetch.calls[0].url, /harvestapi~linkedin-post-comments\/run-sync-get-dataset-items\?timeout=280&limit=50/);
});

test('a test run is capped at 10 and charges nothing; no key stops the step; the credit gate stops it', async () => {
  const db = memDb({ data_credit_usage: [] });
  const fetch = fakeFetch([[/api\.exa\.ai/, () => ({ results: Array.from({ length: 14 }, (_, i) => ({ title: `Co ${i}`, url: `https://co${i}.example` })) })]]);
  const step = { id: 'c', type: 'find_companies', config: { query: 'fleet software', max: 25 } };
  const r = await runDataStep(step, { supabase: db, workspaceId: WS, ctx: { test: true }, env: ENV, fetch });
  assert.equal(fetch.calls[0].body.numResults, 10);
  assert.equal(r.rows.length, 10);
  assert.equal(db.tables.data_credit_usage.length, 0);
  assert.deepEqual(await runDataStep(step, { supabase: db, workspaceId: WS, env: {}, fetch }), { stop: 'exa_not_set_up' });
  assert.deepEqual(await runDataStep(step, { supabase: db, workspaceId: WS, env: ENV, fetch, handlers: { data_credit_gate: async () => ({ allowed: false }) } }), { stop: 'credits_paused' });
});

test('find_email reads the rows before it; only found emails are charged', async () => {
  const db = memDb({ data_credit_usage: [] });
  const fetch = fakeFetch([[/enrichment\/email/, (b) => (b.person_linkedin_url.includes('dana') ? { found: true, email: 'dana@harborline.example' } : { found: false, email: null })]]);
  const rows = [{ name: 'Dana', linkedin_url: 'https://www.linkedin.com/in/dana/' }, { name: 'Leo', linkedin_url: 'https://www.linkedin.com/in/leo/' }];
  const r = await runDataStep({ id: 'e', type: 'find_email', config: {} }, { supabase: db, workspaceId: WS, ctx: { runId: 'r' }, env: ENV, fetch, extraVars: { 'rows.last': JSON.stringify(rows) } });
  assert.deepEqual(r.rows.map((x) => x.email), ['dana@harborline.example', null]);
  assert.equal(r.credits, 6);
  assert.equal(fetch.calls[0].body.person_linkedin_url, 'https://www.linkedin.com/in/dana/');
});

test('icp_check: the misfits and the ones already in the CRM are dropped, each kept row says why it fits', async () => {
  const db = memDb({
    workspace_context_files: [{ workspace_id: WS, path: 'brain/icp/core.md', body: '---\ntitle: ICP\n---\n\nB2B SaaS sales leaders, 20 to 200 people.' }],
    contacts: [{ workspace_id: WS, email: 'known@harborline.example', linkedin_url: null }],
  });
  const rows = [
    { name: 'Dana', title: 'VP Sales', email: 'dana@fernpoint.example' },
    { name: 'Kim', title: 'Intern', email: 'kim@fernpoint.example' },
    { name: 'Known', title: 'CRO', email: 'known@harborline.example' },
  ];
  let prompt = '';
  const ask = async (p) => { prompt = p; return '[{"n":1,"fits":true,"line":"VP Sales at a 60-person SaaS company."},{"n":2,"fits":false,"line":"An intern, not a buyer"}]'; };
  const r = await runDataStep({ id: 'check', type: 'icp_check', config: {} }, { supabase: db, workspaceId: WS, env: ENV, ask, extraVars: { 'rows.last': JSON.stringify(rows) } });
  assert.doesNotMatch(prompt, /Known/, 'a row already in the CRM is never sent to the model');
  assert.deepEqual(r.rows.map((x) => [x.name, x.why_it_fits]), [['Dana', 'VP Sales at a 60-person SaaS company']]);
  assert.equal(r.detail, "1 fit the ICP, 1 didn't, 1 already in your CRM");
  assert.equal(r.credits, 0);
  const none = memDb({ workspace_context_files: [] });
  assert.deepEqual(await runDataStep({ type: 'icp_check', config: {} }, { supabase: none, workspaceId: WS, ask, extraVars: { 'rows.last': '[{"name":"x"}]' } }), { stop: 'no_icp_in_brain' });
});

test('find_companies like customers: the search is written from the ICP and the won accounts', async () => {
  const db = memDb({
    workspace_context_files: [{ workspace_id: WS, path: 'brain/icp/core.md', body: 'Fleet operators.' }],
    entity_list_rows: [
      { workspace_id: WS, kind: 'deal', company_id: 'c1', name: 'Harborline pilot', stage: 'Closed Won' },
      { workspace_id: WS, kind: 'account', entity_id: 'c1', name: 'Harborline', domain: 'harborline.example' },
    ],
  });
  const fetch = fakeFetch([[/api\.exa\.ai/, () => ({ results: [{ title: 'Tidewater Fleet | Home', url: 'https://www.tidewater.example/' }] })]]);
  let asked = '';
  const r = await runDataStep({ type: 'find_companies', config: { like: 'customers' } }, { supabase: db, workspaceId: WS, env: ENV, fetch, ask: async (p) => { asked = p; return '"Mid-size fleet operators in Europe"'; } });
  assert.match(asked, /Harborline/);
  assert.equal(fetch.calls[0].body.query, 'Mid-size fleet operators in Europe');
  assert.deepEqual(r.rows[0], { name: 'Tidewater Fleet', domain: 'tidewater.example', url: 'https://www.tidewater.example/', about: null });
});

test('prices: companies per company returned, signals per account checked (news or not)', async () => {
  const db = memDb({ data_credit_usage: [] });
  const fetch = fakeFetch([[/api\.exa\.ai/, (b) => (b.category === 'company'
    ? { results: [{ title: 'A', url: 'https://a.example' }, { title: 'B', url: 'https://b.example' }] }
    : { results: b.query.startsWith('Harborline') ? [{ title: 'Harborline is hiring a VP Sales', summary: 'Harborline posted a VP of Sales role in Berlin.', url: 'https://n.example', publishedDate: '2026-11-10' }] : [] })]]);
  const c = await runDataStep({ id: 'c', type: 'find_companies', config: { query: 'x' } }, { supabase: db, workspaceId: WS, ctx: { runId: 'r1' }, env: ENV, fetch });
  assert.equal(c.credits, 2);
  const rows = [{ name: 'Harborline', domain: 'harborline.example' }, { name: 'Fernpoint' }, { name: 'Meridian' }];
  const s = await runDataStep({ id: 's', type: 'company_signals', config: { signal: 'is hiring a VP Sales', accounts: 'rows' } }, { supabase: db, workspaceId: WS, ctx: { runId: 'r1' }, env: ENV, fetch, extraVars: { 'rows.last': JSON.stringify(rows) } });
  assert.deepEqual(s.rows.map((r) => r.name), ['Harborline']);
  assert.equal(s.rows[0].signal, 'Harborline posted a VP of Sales role in Berlin.');
  assert.equal(s.credits, 6, 'three accounts checked, two credits each');
  assert.equal(fetch.calls.at(-1).body.numResults, 2);
});

test('parseIcpAnswer keeps numbered rows only', () => {
  const m = parseIcpAnswer('x [{"n":1,"fits":true,"line":"Fits."},{"n":9,"fits":true,"line":"out of range"}]', 2);
  assert.deepEqual([...m.entries()], [[0, { fits: true, line: 'Fits', segment: null }]]);
});
