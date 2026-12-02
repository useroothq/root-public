// The company search checks headcount and HQ against the Brain, and a second run of a Play finds
// new companies, not the ones its table already has (GET-1542).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runDataStep, searchPlanPrompt, parseSearchPlan, sizeFits } from '../dist/services/dataSteps.mjs';
import { targetOf, applyChange } from '../dist/brain/markdown.mjs';
import { memDb } from './helpers/memDb.mjs';

const WS = 'ws1';
const ENV = { APIFY_TOKEN: 'a', EXA_API_KEY: 'e', BLITZ_API_KEY: 'b' };
const file = (section, title, fields) => { const t = targetOf({ section, title }); return { id: `${section}-${title}`, workspace_id: WS, path: t.path, body: applyChange(t, '', { title, fields }) }; };
const ICP = { id: 'icp', workspace_id: WS, path: 'brain/icp/core.md', body: '---\ntitle: ICP\n---\n\n# ICP\n\nB2B companies, 5 to 80 employees, US or Canada. Managed IT service providers.\n' };
const brain = (extra = {}) => memDb({ data_credit_usage: [], workspace_context_files: [ICP, file('signals', 'New funding', { type: 'funding', look_for: ['A seed round.'] })], ...extra });
const PLAN = JSON.stringify({ segments: ['managed IT service provider in the US'], employees: { min: 5, max: 80 }, countries: ['US', 'CA'],
  signals: [{ title: 'New funding', search: 'raises seed funding', did: 'raised a seed round' }] });
const ok = (body) => ({ ok: true, status: 200, text: async () => JSON.stringify(body) });
const art = (name, domain, date) => ({ url: `https://news.example/${domain}`, publishedDate: `${date}T00:00:00Z`, summary: `${name} | ${domain} | managed IT | Raised a seed.` });

// Four candidates: one too big, one in the UK, one that fits, one Blitz doesn't know.
const COMPANIES = {
  'bigco.example': { size: '1001-5000', employees_on_linkedin: 986, hq: { country_code: 'US' } },
  'ukco.example': { size: '11-50', employees_on_linkedin: 30, hq: { country_code: 'GB' } },
  'harborline.example': { size: '11-50', employees_on_linkedin: 24, hq: { country_code: 'US' }, industry: 'IT Services and IT Consulting' },
};
function world(articles) {
  const calls = [];
  const fetch = async (url, init) => {
    const body = JSON.parse(init.body); calls.push({ url, body });
    if (url.includes('api.exa.ai')) return ok({ results: articles });
    if (url.includes('domain-to-linkedin')) return ok(COMPANIES[body.domain] ? { found: true, company_linkedin_url: `https://www.linkedin.com/company/${body.domain.split('.')[0]}` } : { found: false });
    if (url.includes('/v2/enrichment/company')) { const d = Object.keys(COMPANIES).find((k) => body.company_linkedin_url.endsWith(k.split('.')[0])); return ok({ company: COMPANIES[d] }); }
    return ok({ results: [] });
  };
  return { fetch, calls };
}

test('the plan reads the size range and the countries out of the ICP', () => {
  assert.match(searchPlanPrompt({ icp: 'x' }), /"employees": \{"min"/);
  const p = parseSearchPlan(PLAN);
  assert.deepEqual(p.employees, { min: 5, max: 80 });
  assert.deepEqual(p.countries, ['US', 'CA']);
  assert.equal(parseSearchPlan(JSON.stringify({ segments: ['x'], signals: [] })).employees, null, 'none given: no size rule');
});

test('a size fits by its LinkedIn headcount with room, else by its range, else it is unknown and kept', () => {
  const r = { min: 5, max: 80 };
  assert.equal(sizeFits({ size: '1001-5000' }, r), false);
  assert.equal(sizeFits({ size: '51-200' }, r), true, 'overlaps the range');
  assert.equal(sizeFits({ size: '201-500' }, r), false);
  assert.equal(sizeFits({ employees_on_linkedin: 110 }, r), true, 'LinkedIn undercounts: some room');
  assert.equal(sizeFits({ employees_on_linkedin: 400 }, r), false);
  assert.equal(sizeFits({ size: '51-200', employees_on_linkedin: 159 }, r), false, 'the headcount decides, not the coarse range');
  assert.equal(sizeFits({}, r), null);
  assert.equal(sizeFits({ size: '1001-5000' }, null), null, 'no rule, no verdict');
});

test('too big or outside the countries is left out before it counts; the rest carry headcount and HQ', async () => {
  const { fetch, calls } = world([art('Bigco', 'bigco.example', '2026-11-20'), art('Ukco', 'ukco.example', '2026-11-19'), art('Harborline', 'harborline.example', '2026-11-18'), art('Quietco', 'quietco.example', '2026-11-17')]);
  const r = await runDataStep({ id: 'find', type: 'find_companies', config: { like: 'icp', max: 2 } },
    { supabase: brain(), workspaceId: WS, ctx: { runId: 'r1' }, env: ENV, fetch, ask: async () => PLAN });
  assert.deepEqual(r.rows.map((x) => x.name), ['Harborline', 'Quietco']);
  const h = r.rows[0];
  assert.equal(h.employees, 24);
  assert.equal(h.company_size, '11-50');
  assert.equal(h.hq_country, 'US');
  assert.equal(h.company_linkedin_url, 'https://www.linkedin.com/company/harborline', 'find people needs no second lookup');
  assert.equal(r.rows[1].employees, undefined, 'unknown size is kept, not guessed');
  assert.equal(r.credits, 2, 'the left-out ones are never charged');
  assert.match(r.detail, /2 left out by size or HQ/);
});

test('lookups stop once the run has enough that fit', async () => {
  const { fetch, calls } = world([art('Harborline', 'harborline.example', '2026-11-18'), art('Bigco', 'bigco.example', '2026-11-10')]);
  const r = await runDataStep({ id: 'find', type: 'find_companies', config: { like: 'icp', max: 1 } },
    { supabase: brain(), workspaceId: WS, ctx: {}, env: ENV, fetch, ask: async () => PLAN });
  assert.equal(r.rows.length, 1);
  assert.equal(calls.filter((c) => c.url.includes('domain-to-linkedin')).length, 1, 'Bigco was never looked up');
});

// The Play's own table: a record whose domain and LinkedIn are already saved.
const saved = () => ({
  entities: [{ id: 'rec1', workspace_id: WS, type: 'record', object: 'icp_buyer', status: 'active', created_at: '2026-11-20T00:00:00Z' }],
  claims: [
    { entity_id: 'rec1', workspace_id: WS, property: 'field.domain', value: 'https://harborline.example', invalid_at: null },
    { entity_id: 'rec1', workspace_id: WS, property: 'field.linkedin_url', value: 'https://www.linkedin.com/in/ada-founder/', invalid_at: null },
  ],
});

test('run it again: companies already in the Play\'s table are skipped, and the log says so', async () => {
  const { fetch } = world([art('Harborline', 'harborline.example', '2026-11-18'), art('Quietco', 'quietco.example', '2026-11-17')]);
  const r = await runDataStep({ id: 'find', type: 'find_companies', config: { like: 'icp', max: 5 } },
    { supabase: brain(saved()), workspaceId: WS, ctx: {}, env: ENV, fetch, ask: async () => PLAN, tables: ['icp_buyer'] });
  assert.deepEqual(r.rows.map((x) => x.name), ['Quietco']);
  assert.match(r.detail, /1 already in your table/);
});

test('run it again: a person already in the Play\'s table is not looked up twice', async () => {
  const fetch = async (url) => ok(url.includes('waterfall') ? { results: [
    { icp: 1, person: { full_name: 'Ada Founder', linkedin_url: 'https://www.linkedin.com/in/ada-founder', experiences: [{ job_is_current: true, job_title: 'CEO' }] } },
    { icp: 1, person: { full_name: 'Ben New', linkedin_url: 'https://www.linkedin.com/in/ben-new', experiences: [{ job_is_current: true, job_title: 'CEO' }] } },
  ] } : {});
  const rows = [{ name: 'Harborline', domain: 'harborline.example', company_linkedin_url: 'https://www.linkedin.com/company/harborline' }];
  const r = await runDataStep({ id: 'people', type: 'find_people', config: { titles: ['CEO'], max: 2 } },
    { supabase: brain(saved()), workspaceId: WS, ctx: {}, env: ENV, fetch, extraVars: { 'rows.last': JSON.stringify(rows) }, tables: ['icp_buyer'] });
  assert.deepEqual(r.rows.map((x) => x.name), ['Ben New']);
  assert.equal(r.credits, 1, 'charged for the new one only');
});
