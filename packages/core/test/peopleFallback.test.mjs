// find_people falls back to the Brain's personas when the asked titles are not at a company (GET-1534).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runDataStep } from '../dist/services/dataSteps.mjs';
import { brainPersonaTitles } from '../dist/brain/read.mjs';
import { targetOf, applyChange } from '../dist/brain/markdown.mjs';
import { memDb } from './helpers/memDb.mjs';

const WS = 'ws1';
const ENV = { APIFY_TOKEN: 'a', EXA_API_KEY: 'e', BLITZ_API_KEY: 'b' };
const persona = (title, titles) => { const t = targetOf({ section: 'personas', title }); return { id: `p-${title}`, workspace_id: WS, path: t.path, body: applyChange(t, '', { title, fields: { titles } }) }; };
const brain = () => memDb({ data_credit_usage: [], workspace_context_files: [
  persona('Founder who still sells', ['Founder', 'CEO']),
  persona('VP Sales', ['VP Sales', 'Head of Sales']),
] });
const companies = [{ name: 'Harborline', domain: 'harborline.example', company_linkedin_url: 'https://www.linkedin.com/company/harborline' }];
const person = (name, title, icp) => ({ icp, person: { full_name: name, linkedin_url: `https://www.linkedin.com/in/${name.toLowerCase().replace(/ /g, '-')}`, experiences: [{ job_is_current: true, job_title: title, company_name: 'Harborline' }] } });

// The people search answers with the tier that matched (`icp`, 1-based), as the live one does.
const ok = (body) => ({ ok: true, status: 200, text: async () => JSON.stringify(body) });
function fakeBlitz(answer) {
  const calls = [];
  const fetch = async (url, init) => { const body = JSON.parse(init.body); calls.push({ url, body }); return { ok: true, status: 200, text: async () => JSON.stringify({ results: answer(body.cascade ?? []) }) }; };
  return { fetch, calls };
}

test('the persona titles come from the Brain, each persona its own tier', async () => {
  const got = await brainPersonaTitles(brain(), WS);
  assert.deepEqual(got.map((p) => p.titles).sort(), [['Founder', 'CEO'], ['VP Sales', 'Head of Sales']].sort());
  assert.deepEqual(await brainPersonaTitles(memDb({}), WS), []);
});

test('no VP Sales at a small company: the founder is found through the Brain, and the row says so', async () => {
  const { fetch, calls } = fakeBlitz((cascade) => [person('Ada Founder', 'Co-Founder & CEO', cascade.findIndex((t) => t.include_title.includes('Founder')) + 1)]);
  const r = await runDataStep({ id: 'people', type: 'find_people', config: { titles: ['VP Sales'], max: 1 } },
    { supabase: brain(), workspaceId: WS, ctx: { test: true }, env: ENV, fetch, extraVars: { 'rows.last': JSON.stringify(companies) } });
  const cascade = calls.find((c) => c.url.includes('waterfall')).body.cascade;
  assert.deepEqual(cascade[0].include_title, ['VP Sales'], 'what the Play asked for, first');
  const tiers = cascade.slice(1).map((t) => t.include_title);
  assert.ok(tiers.some((t) => t.includes('Founder') && t.includes('CEO')), 'the founder persona is a fallback tier');
  assert.ok(!tiers.flat().includes('VP Sales'), 'a title already asked for is not asked again');
  assert.ok(tiers.some((t) => t.includes('Head of Sales')), 'the rest of a persona that overlaps the ask stays');
  assert.equal(r.rows.length, 1);
  assert.equal(r.rows[0].name, 'Ada Founder');
  assert.equal(r.rows[0].found_as, 'Founder who still sells', 'which Brain persona found them');
  assert.match(r.detail, /Found 1 person, 1 through the Brain's personas/);
});

test('a match on the asked titles says so, and fallback:false asks for those titles only', async () => {
  const { fetch, calls } = fakeBlitz(() => [person('Ben Seller', 'VP Sales', 1)]);
  const r = await runDataStep({ id: 'people', type: 'find_people', config: { titles: ['VP Sales'], max: 1, fallback: false } },
    { supabase: brain(), workspaceId: WS, ctx: { test: true }, env: ENV, fetch, extraVars: { 'rows.last': JSON.stringify(companies) } });
  assert.equal(calls.find((c) => c.url.includes('waterfall')).body.cascade.length, 1);
  assert.equal(r.rows[0].found_as, 'Asked titles');
  assert.equal(r.detail, 'Found 1 person');
});

test('a company is found by its domain first, and one that is not on LinkedIn is named in the log', async () => {
  const calls = [];
  const fetch = async (url, init) => {
    const body = JSON.parse(init.body); calls.push({ url, body });
    if (url.includes('domain-to-linkedin')) return ok(body.domain === 'harborline.example' ? { found: true, company_linkedin_url: 'https://www.linkedin.com/company/harborline' } : { found: false });
    if (url.includes('/v2/search/companies')) return ok({ results: [{ name: 'Fernpoint Shield', domain: 'other.example', linkedin_url: 'https://www.linkedin.com/company/wrong' }] });
    return ok({ results: [person('Ada Founder', 'CEO', 1)] });
  };
  const rows = [{ name: 'Harborline', domain: 'harborline.example' }, { name: 'Fernpoint Shield', domain: 'fernpointshield.example' }];
  const r = await runDataStep({ id: 'people', type: 'find_people', config: { titles: ['CEO'], max: 1 } },
    { supabase: brain(), workspaceId: WS, ctx: { test: true }, env: ENV, fetch, extraVars: { 'rows.last': JSON.stringify(rows) } });
  const people = calls.filter((c) => c.url.includes('waterfall'));
  assert.equal(people.length, 1);
  assert.equal(people[0].body.company_linkedin_url, 'https://www.linkedin.com/company/harborline', 'the exact domain lookup, no name search needed');
  assert.ok(!calls.some((c) => c.url.includes('/v2/search/companies') && c.body.company.name.include[0] === 'Harborline'));
  assert.match(r.detail, /not found on LinkedIn: Fernpoint Shield/, 'a name search that matches a different domain is not used, and the log says so');
});
