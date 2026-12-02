// GET-1552: Plays per segment. The ICP check names the segment a lead fits, a Play can keep one
// segment, and the company search checks size and country against each segment's own fields.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runDataStep, icpPrompt, parseIcpAnswer, jevIcpQuestions, resolveSegment, sizeFitsAny, countryCode } from '../dist/services/dataSteps.mjs';
import { JEV_URL } from '../dist/llm/jev.mjs';
import { memDb } from './helpers/memDb.mjs';

const WS = 'ws1';
const ENV = { EXA_API_KEY: 'e', BLITZ_API_KEY: 'b' };
const file = (id, path, body) => ({ id, workspace_id: WS, path, body });
const brain = () => memDb({ data_credit_usage: [], companies: [], contacts: [], workspace_context_files: [
  file('c', 'brain/icp/core.md', '---\ntitle: ICP\n---\n\n# ICP\n\nManaged IT service providers in the US or Canada. Never payments.\n'),
  file('f', 'brain/icp/founder-led-5-20.md', '---\ntitle: Founder-led (5-20)\n---\n\n# Founder-led (5-20)\n\n## Headcount\n\n5-20\n\n## Countries\n\n- United States\n- Canada\n\n## Buyers\n\n- Founder\n\nThe founder still sells.\n'),
  file('m', 'brain/icp/mid-market-20-80.md', '---\ntitle: Mid-market (20-80)\n---\n\n# Mid-market (20-80)\n\n## Headcount\n\n20-80\n\n## Countries\n\n- United States\n- Canada\n\n## Buyers\n\n- VP Sales\n\nA VP Sales leads a small team.\n'),
] });
const SEGS = [{ slug: 'founder-led-5-20', title: 'Founder-led (5-20)', fields: { headcount: '5-20' } }, { slug: 'mid-market-20-80', title: 'Mid-market (20-80)', fields: { headcount: '20-80' } }];
const ok = (body) => ({ ok: true, status: 200, text: async () => JSON.stringify(body) });

test('the model check is told the segments and names one per lead', () => {
  const p = icpPrompt('the ICP', [{ name: 'Harborline' }], SEGS);
  assert.match(p, /These segments|has these segments/);
  assert.match(p, /- Founder-led \(5-20\): 5-20 people/);
  assert.match(p, /"segment":"<segment name or null>"/);
  assert.doesNotMatch(icpPrompt('the ICP', [{ name: 'Harborline' }]), /segment/, 'one profile: unchanged');
  const got = parseIcpAnswer('[{"n":1,"fits":true,"line":"MSP, 12 people","segment":"Founder-led (5-20)"}]', 1);
  assert.equal(got.get(0).segment, 'Founder-led (5-20)');
});

test('a segment is found by slug or name, any case', () => {
  assert.equal(resolveSegment('mid-market-20-80', SEGS).title, 'Mid-market (20-80)');
  assert.equal(resolveSegment('founder-led (5-20)', SEGS).slug, 'founder-led-5-20');
  assert.equal(resolveSegment('none', SEGS), null);
  assert.equal(resolveSegment('enterprise', SEGS), null);
});

const rows = [
  { name: 'Harborline', domain: 'harborline.example', employees: 12 },
  { name: 'Fernpoint Managed', domain: 'fernpoint.example', employees: 45 },
];
const answer = JSON.stringify([
  { n: 1, fits: true, line: 'MSP, 12 people, founder sells', segment: 'Founder-led (5-20)' },
  { n: 2, fits: true, line: 'MSP, 45 people, VP Sales', segment: 'Mid-market (20-80)' },
]);

test('every lead that fits carries its segment, and the log counts them', async () => {
  let prompt = '';
  const r = await runDataStep({ id: 'check', type: 'icp_check', config: {} },
    { supabase: brain(), workspaceId: WS, ctx: {}, env: ENV, fetch: async () => ok({}), ask: async (p) => { prompt = p; return answer; }, extraVars: { 'rows.last': JSON.stringify(rows) } });
  assert.match(prompt, /Mid-market \(20-80\): 20-80 people/);
  assert.deepEqual(r.rows.map((x) => x.segment), ['Founder-led (5-20)', 'Mid-market (20-80)']);
  assert.match(r.detail, /2 fit the ICP \(1 Founder-led \(5-20\), 1 Mid-market \(20-80\)\)/);
});

test('a Play kept to one segment drops a lead that fits another, and says why', async () => {
  const r = await runDataStep({ id: 'check', type: 'icp_check', config: { segment: 'mid-market-20-80' } },
    { supabase: brain(), workspaceId: WS, ctx: {}, env: ENV, fetch: async () => ok({}), ask: async () => answer, extraVars: { 'rows.last': JSON.stringify(rows) } });
  assert.deepEqual(r.rows.map((x) => x.name), ['Fernpoint Managed']);
  assert.equal(r.excluded[0].why, 'Not a fit: Founder-led (5-20), not Mid-market (20-80)');
  assert.match(r.detail, /^1 fit Mid-market \(20-80\)/);
  const none = await runDataStep({ id: 'check', type: 'icp_check', config: { segment: 'enterprise' } },
    { supabase: brain(), workspaceId: WS, ctx: {}, env: ENV, fetch: async () => ok({}), ask: async () => answer, extraVars: { 'rows.last': JSON.stringify(rows) } });
  assert.deepEqual(none, { stop: 'segment_not_in_brain' });
});

test('on Jev, the segment is a choice question with every segment and none', async () => {
  const q = jevIcpQuestions(SEGS);
  assert.deepEqual(Object.keys(q.segment.criteria), ['founder-led-5-20', 'mid-market-20-80', 'none']);
  assert.equal(jevIcpQuestions([]).segment, undefined);
  const fetch = async (url, init) => {
    if (url !== JEV_URL) return ok({});
    const body = JSON.parse(init.body);
    assert.ok(body.questions.segment, 'the segment is asked');
    const small = body.state.candidate.employees < 20;
    return ok({ model: 'jev-1', usage: { input_tokens: 10 }, answers: {
      fit: { type: 'choice', choice: 'fit', probabilities: { fit: 0.9 } }, reason: { choice: 'fits' },
      segment: { type: 'choice', choice: small ? 'founder-led-5-20' : 'mid-market-20-80' } } });
  };
  const r = await runDataStep({ id: 'check', type: 'icp_check', config: {} },
    { supabase: brain(), workspaceId: WS, ctx: {}, env: { ...ENV, TYPESAFE_API_KEY: 'k' }, fetch, extraVars: { 'rows.last': JSON.stringify(rows) } });
  assert.deepEqual(r.rows.map((x) => x.segment), ['Founder-led (5-20)', 'Mid-market (20-80)']);
});

test('size fits a segment if any segment takes it; country names become codes', () => {
  const ranges = [{ min: 5, max: 20 }, { min: 20, max: 80 }];
  assert.equal(sizeFitsAny({ employees_on_linkedin: 12 }, ranges), true);
  assert.equal(sizeFitsAny({ employees_on_linkedin: 300 }, ranges), false, 'between none of them');
  assert.equal(sizeFitsAny({}, ranges), null);
  assert.deepEqual(['United States', 'Canada', 'uk', 'DE', 'North America', 'Atlantis'].map(countryCode), ['US', 'CA', 'GB', 'DE', null, null]);
});

// The company search: three candidates, sized 12, 45 and 300 by the company lookup.
const SIZES = { 'small.example': 12, 'mid.example': 45, 'big.example': 300 };
function world() {
  const calls = [];
  const fetch = async (url, init) => {
    const body = JSON.parse(init.body); calls.push({ url, body });
    if (url.includes('api.exa.ai')) return ok({ results: Object.keys(SIZES).map((d) => ({ url: `https://${d}`, title: d.split('.')[0], summary: 'An MSP.' })) });
    if (url.includes('domain-to-linkedin')) return ok({ found: true, company_linkedin_url: `https://www.linkedin.com/company/${body.domain.split('.')[0]}` });
    if (url.includes('/v2/enrichment/company')) { const d = Object.keys(SIZES).find((k) => body.company_linkedin_url.endsWith(k.split('.')[0])); return ok({ company: { employees_on_linkedin: SIZES[d], hq: { country_code: 'US' } } }); }
    return ok({});
  };
  return { fetch, calls };
}
const PLAN = JSON.stringify({ segments: ['managed IT service provider in the US'], employees: { min: 1, max: 100000 }, countries: [], signals: [] });

test('the search checks size against each segment\'s own range, not one range from the prose', async () => {
  const { fetch } = world();
  const r = await runDataStep({ id: 'find', type: 'find_companies', config: { like: 'icp', signals: false, max: 5 } },
    { supabase: brain(), workspaceId: WS, ctx: {}, env: ENV, fetch, ask: async () => PLAN });
  assert.deepEqual(r.rows.map((x) => x.domain).sort(), ['mid.example', 'small.example'], 'the plan said 1-100,000; the segments say 5-20 or 20-80');
  assert.equal(r.rows[0].market, 'managed IT service provider in the US', 'what it was searched as is its market, not its segment');
  assert.match(r.detail, /1 left out by size or HQ/);
});

test('a search kept to one segment plans for it and keeps only its size', async () => {
  const { fetch } = world();
  let prompt = '';
  const r = await runDataStep({ id: 'find', type: 'find_companies', config: { like: 'icp', signals: false, max: 5, segment: 'Founder-led (5-20)' } },
    { supabase: brain(), workspaceId: WS, ctx: {}, env: ENV, fetch, ask: async (p) => { prompt = p; return PLAN; } });
  assert.match(prompt, /Plan ONLY for this segment of the profile, and only its industries: Founder-led \(5-20\)/);
  assert.deepEqual(r.rows.map((x) => x.domain), ['small.example']);
});
