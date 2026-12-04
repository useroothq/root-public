// GET-1549: an ICP's hard disqualifiers become knockout rules on the scorecard, a size limit can
// knock out, and a cold lead's country reaches the country rule.
import test from 'node:test';
import assert from 'node:assert/strict';
import { seedScorecardFromMemory, normalizeScorecardRule, knockoutTerms } from '../src/lib/scorecardSeed.mjs';
import { normalizeScoreAttributes, scoreFeaturesInline } from '../src/lib/scoreIdentifier.mjs';

const WS = '00000000-0000-0000-0000-000000000001';
function database(tables) {
  const chain = (table) => {
    const filters = []; let op = null; let value = null;
    const run = (single) => {
      if (op) return { data: single ? (Array.isArray(value) ? value[0] : value) : value ?? [], error: null };
      const rows = (tables[table] ?? []).filter(r => filters.every(([k, v]) => r[k] === undefined || r[k] === v));
      return { data: single ? rows[0] ?? null : rows, error: null };
    };
    const q = new Proxy({}, {
      get(_, prop) {
        if (prop === 'then') return (res, rej) => Promise.resolve(run(false)).then(res, rej);
        if (prop === 'maybeSingle' || prop === 'single') return () => Promise.resolve(run(true));
        if (prop === 'eq') return (k, v) => { filters.push([k, v]); return q; };
        if (['insert', 'update', 'upsert', 'delete'].includes(prop)) return (v) => { op = prop; value = v ?? null; return q; };
        return () => q;
      },
    });
    return q;
  };
  return { from: chain };
}
const icpDb = () => database({
  workspaces: [{ id: WS, icp_scorer: 'root', team_id: null }],
  scorecard_signals: [],
  claims: [],
  workspace_context_files: [{ id: 'f1', workspace_id: WS, kind: 'icp', title: 'ICP', body: 'Harborline ICP: MSPs, 5-80 employees, US or Canada. Hard disqualifiers: fewer than 5 or more than 80 employees; fintech or payments; developer tools.', document_id: null, visibility: 'workspace', updated_at: 't1' }],
});

// The model lists twelve inclusions first and the knockouts last: the way a real build came out
// with twelve positive rules and not one disqualifier.
const positives = Array.from({ length: 12 }, (_, i) => ({ key: `inc_${i}`, label: `Inclusion ${i}`, weight: 5, rule: { feature: 'industry', op: 'contains_any', value: [`term${i}`] } }));
const knockouts = [
  { key: 'too_small', label: 'Fewer than 5 employees', weight: -10, disqualify: true, rule: { feature: 'employee_count', op: '<', value: 5, disqualify: true } },
  { key: 'too_big', label: 'More than 80 employees', weight: -10, disqualify: true, rule: { feature: 'employee_count', op: '>', value: 80, disqualify: true } },
  { key: 'fintech', label: 'Fintech or payments', weight: -10, disqualify: true, rule: { feature: 'industry', op: 'contains_any', value: ['fintech', 'payments', 'financial services'], disqualify: true } },
];

test('every knockout the model gives survives, even after twelve inclusions', async () => {
  const out = await seedScorecardFromMemory(icpDb(), WS, { force: true, generate: async () => JSON.stringify([...positives, ...knockouts]) });
  assert.equal(out.status, 'created');
  const keys = out.signals.map((s) => s.key);
  for (const k of ['too_small', 'too_big', 'fintech']) assert.ok(keys.includes(k), `${k} kept`);
  assert.equal(out.signals.filter((s) => s.weight > 0).length, 12);
});

test('the build asks for every stated disqualifier, a size limit as two knockouts, knockouts first', async () => {
  let prompt = '';
  await seedScorecardFromMemory(icpDb(), WS, { force: true, generate: async (p) => { prompt = p; return JSON.stringify(knockouts); } });
  assert.match(prompt, /EVERY hard disqualifier/);
  assert.match(prompt, /employee_count.*"<".*"\>"|two knockouts on employee_count/);
  assert.match(prompt, /List the disqualifiers FIRST/);
});

test('a size limit can knock out: > and < keep the disqualify flag; != becomes not_in, which can too', () => {
  assert.equal(normalizeScorecardRule({ feature: 'employee_count', op: '>', value: 80, disqualify: true }).disqualify, true);
  assert.equal(normalizeScorecardRule({ feature: 'employee_count', op: '<', value: 5, disqualify: true }).disqualify, true);
  const ne = normalizeScorecardRule({ feature: 'industry', op: '!=', value: 'software', disqualify: true });
  assert.deepEqual([ne.op, ne.disqualify], ['not_in', true], 'not_in fires only on a known value outside the list, so it can knock out');
});

test('a cold lead\'s country reaches the country rule', () => {
  assert.equal(normalizeScoreAttributes({ country: 'US' }).country, 'US');
  assert.equal(normalizeScoreAttributes({ hq_country: 'CA' }).country, 'CA');
  assert.equal(normalizeScoreAttributes({ location: 'Austin', country: 'US' }).location, 'Austin');
});

// The three leads that exposed it, on a scorecard shaped like the real v4 one plus its knockouts.
const sig = (key, weight, rule) => ({ key, label: key, weight, rule, active: true, layer: 'fit' });
const scorecard = [
  sig('vp_sales', 10, { feature: 'job_title', op: 'contains_any', value: ['vp of sales', 'vp sales', 'head of sales'] }),
  sig('mid_market', 10, { feature: 'employee_count', op: '>=', value: 20 }),
  sig('cyber', 10, { feature: 'industry', op: 'contains_any', value: ['cybersecurity', 'security'] }),
  sig('us_ca', 10, { feature: 'country', op: 'in', value: ['United States', 'Canada', 'US', 'CA'] }),
  sig('too_big', -10, { feature: 'employee_count', op: '>', value: 80, disqualify: true }),
  sig('fintech', -10, { feature: 'industry', op: 'contains_any', value: ['fintech', 'payments', 'financial services'], disqualify: true }),
  sig('dev_tools', -10, { feature: 'industry', op: 'contains_any', value: ['developer tools', 'software development'], disqualify: true }),
];
const score = (lead) => scoreFeaturesInline(normalizeScoreAttributes(lead), scorecard).icp;

test('the payments company and the dev-tools company are Not ICP; the cybersecurity company is tier 1', () => {
  const payments = score({ job_title: 'VP of Sales', industry: 'Financial Services', employee_count: 400, country: 'US' });
  const cyber = score({ job_title: 'VP of Sales', industry: 'Computer and Network Security', employee_count: 45, country: 'US' });
  const devtools = score({ job_title: 'VP of Sales', industry: 'Software Development', employee_count: 30, country: 'US' });
  assert.ok(payments.score <= 15 && payments.fit === false, `payments: ${JSON.stringify(payments)}`);
  assert.ok(devtools.score <= 15 && devtools.fit === false, `devtools: ${JSON.stringify(devtools)}`);
  assert.equal(cyber.tier, 'tier_1');
  assert.match(cyber.reason, /us_ca/, 'the country rule fired');
});

// The rules a real rebuild stored (GET-1549, second half): the knockout flag sat on the signal,
// not the rule; size came back as "scaled" (full points for any 10+ person company); industry and
// country were exact matches that LinkedIn's "Computer and Network Security" and a "US" never meet.
test('a knockout flag on the signal reaches its rule', () => {
  assert.equal(normalizeScorecardRule({ feature: 'employee_count', op: '>', value: 80 }, { disqualify: true }).disqualify, true);
  assert.equal(normalizeScorecardRule({ feature: 'industry', op: 'in', value: ['fintech'] }, { disqualify: true }).disqualify, true);
});

test('a size range is a range, never "scaled"', () => {
  const r = normalizeScorecardRule({ feature: 'employee_count', op: 'scaled', value: { min: 20, max: 80 } });
  assert.equal(r.op, 'in');
  assert.equal(r.value[0], 20); assert.equal(r.value.at(-1), 80); assert.equal(r.value.length, 61);
  assert.equal(normalizeScorecardRule({ feature: 'employee_count', op: 'between', value: [5, 20] }).value.length, 16);
  assert.deepEqual(normalizeScorecardRule({ feature: 'industry', op: 'scaled', value: 5 }), {}, 'scaled grades a 0-10 signal only');
});

test('industry matches by words, country by name or code', () => {
  assert.deepEqual(normalizeScorecardRule({ feature: 'industry', op: 'in', value: ['Cybersecurity', 'security'] }), { feature: 'industry', op: 'contains_any', value: ['cybersecurity', 'security'] });
  const c = normalizeScorecardRule({ feature: 'country', op: 'in', value: ['United States', 'Canada'] });
  for (const v of ['united states', 'us', 'usa', 'canada', 'ca']) assert.ok(c.value.includes(v), v);
});

// What the model really answered for this ICP, trimmed: the shapes that went wrong.
const realReply = [
  { key: 'us_ca', label: 'Based in United States or Canada', weight: 10, rule: { feature: 'country', op: 'in', value: ['United States', 'Canada'] } },
  { key: 'founder_led', label: '5-20 employees', weight: 10, rule: { feature: 'employee_count', op: 'scaled', value: { min: 5, max: 20 } } },
  { key: 'mid_market', label: '20-80 employees', weight: 10, rule: { feature: 'employee_count', op: 'scaled', value: { min: 20, max: 80 } } },
  { key: 'cyber', label: 'Cybersecurity industry', weight: 10, rule: { feature: 'industry', op: 'in', value: ['cybersecurity', 'security'] } },
  { key: 'vp_sales', label: 'VP of Sales', weight: 10, rule: { feature: 'job_title', op: 'contains_any', value: ['vp of sales', 'vp sales', 'head of sales'] } },
  { key: 'too_large', label: 'More than 80 employees — not a fit', weight: -10, disqualify: true, rule: { feature: 'employee_count', op: '>', value: 80 } },
  { key: 'fintech', label: 'Fintech or payments — not a fit', weight: -10, disqualify: true, rule: { feature: 'industry', op: 'in', value: ['fintech', 'payments', 'financial services'] } },
  { key: 'dev_tools', label: 'Developer tools — not a fit', weight: -10, rule: { feature: 'keywords', op: 'contains_any', value: ['developer tools', 'api platform'], disqualify: true } },
];

test('built from the real answer, the three leads land where the ICP says', async () => {
  const out = await seedScorecardFromMemory(icpDb(), WS, { force: true, generate: async () => JSON.stringify(realReply) });
  const card = out.signals.map((s) => ({ ...s, active: true, layer: 'fit' }));
  const sc = (lead) => scoreFeaturesInline(normalizeScoreAttributes(lead), card).icp;
  const payments = sc({ job_title: 'VP of Sales', industry: 'Financial Services', employee_count: 400, country: 'US', keywords: 'payments platform' });
  const cyber = sc({ job_title: 'VP of Sales', industry: 'Computer and Network Security', employee_count: 45, country: 'US', keywords: 'cybersecurity services' });
  const devtools = sc({ job_title: 'VP of Sales', industry: 'Software Development', employee_count: 30, country: 'US', keywords: 'developer tools, API platform' });
  assert.ok(payments.fit === false && payments.score <= 15, `payments: ${JSON.stringify(payments)}`);
  assert.ok(devtools.fit === false && devtools.score <= 15, `devtools: ${JSON.stringify(devtools)}`);
  assert.equal(cyber.tier, 'tier_1', JSON.stringify(cyber));
  assert.match(cyber.reason, /us_ca/); assert.match(cyber.reason, /cyber/); assert.match(cyber.reason, /mid_market/);
  assert.doesNotMatch(cyber.reason, /founder_led/, 'a 45-person company is not 5-20');
});

// The second real rebuild's shapes (GET-1549): != on country, slug industries, counts as text.
test('"outside the US or Canada" fires only on a known country that is neither', () => {
  const r = normalizeScorecardRule({ feature: 'country', op: '!=', value: 'US|CA' }, { disqualify: true });
  assert.equal(r.op, 'not_in'); assert.equal(r.disqualify, true);
  for (const v of ['us', 'united states', 'ca', 'canada']) assert.ok(r.value.includes(v), v);
  const card = [{ key: 'outside', label: 'outside', weight: -10, rule: r, active: true, layer: 'fit' }];
  const sc = (lead) => scoreFeaturesInline(normalizeScoreAttributes(lead), card).icp;
  assert.ok(sc({ job_title: 'CEO', country: 'GB' }).score <= 15, 'a UK lead is out');
  assert.equal(sc({ job_title: 'CEO', country: 'US' }).score, 50, 'a US lead is untouched');
  assert.equal(sc({ job_title: 'CEO' }).score, 50, 'an unknown country is untouched');
});

test('counts written as text are numbers; slug industries become words', () => {
  assert.deepEqual(normalizeScorecardRule({ feature: 'employee_count', op: 'in', value: ['20', '45', '80'] }).value, [20, 45, 80]);
  assert.equal(normalizeScorecardRule({ feature: 'employee_count', op: '>', value: '80' }, { disqualify: true }).value, 80);
  assert.deepEqual(normalizeScorecardRule({ feature: 'industry', op: 'contains_any', value: ['it_services_msp'] }).value, ['it services msp']);
});

const secondReply = [
  { key: 'include_north_america', label: 'US or Canada', weight: 10, rule: { feature: 'country', op: 'in', value: ['US', 'CA'] } },
  { key: 'include_mid_market', label: '20-80 employees', weight: 10, rule: { feature: 'employee_count', op: 'in', value: Array.from({ length: 61 }, (_, i) => String(20 + i)) } },
  { key: 'include_cyber', label: 'Cybersecurity', weight: 10, rule: { feature: 'industry', op: 'in', value: ['cybersecurity', 'computer and network security'] } },
  { key: 'include_vp_sales_cro', label: 'VP Sales', weight: 10, rule: { feature: 'job_title', op: 'contains_any', value: ['vp of sales', 'head of sales'] } },
  { key: 'disqualify_outside_north_america', label: 'Outside US/Canada', weight: -10, disqualify: true, rule: { feature: 'country', op: '!=', value: 'US|CA' } },
  { key: 'disqualify_too_many', label: 'More than 80', weight: -10, disqualify: true, rule: { feature: 'employee_count', op: '>', value: 80 } },
];

test('built from the second real answer, a US cybersecurity company of 45 is tier 1 and a London one is out', async () => {
  const out = await seedScorecardFromMemory(icpDb(), WS, { force: true, generate: async () => JSON.stringify(secondReply) });
  const card = out.signals.map((s) => ({ ...s, active: true, layer: 'fit' }));
  const sc = (lead) => scoreFeaturesInline(normalizeScoreAttributes(lead), card).icp;
  const cyber = sc({ job_title: 'VP of Sales', industry: 'Computer and Network Security', employee_count: 45, country: 'US' });
  assert.equal(cyber.tier, 'tier_1', JSON.stringify(cyber));
  assert.doesNotMatch(cyber.reason, /outside/);
  assert.ok(sc({ job_title: 'Head of Sales', industry: 'Computer and Network Security', employee_count: 30, country: 'GB' }).score <= 15);
});

// GET-1551: an ICP of several groups gets one rule set per segment, each tagged with it.
const SEGS = [
  { slug: 'founder-led-5-20', title: 'Founder-led (5-20)', fields: { headcount: '5-20', buyers: ['Founder'] }, headcount: { min: 5, max: 20 }, text: 'The founder still sells.' },
  { slug: 'enterprise', title: 'Enterprise', fields: { headcount: '1,000+', buyers: ['CRO'] }, headcount: { min: 1000, max: Infinity }, text: 'Big revenue teams.' },
];
const ruleFor = (p) => p.includes('Emit ONLY the hard disqualifiers')
  ? [{ key: 'dev_tools', label: 'Dev tools', weight: -10, disqualify: true, rule: { feature: 'keywords', op: 'contains_any', value: ['developer tools'] } }]
  : p.includes('THIS SEGMENT: Enterprise')
  ? [{ key: 'cro', label: 'CRO', weight: 10, rule: { feature: 'job_title', op: 'contains_any', value: ['cro'] } },
     { key: 'too_small', label: 'Under 1,000', weight: -10, disqualify: true, rule: { feature: 'employee_count', op: '<', value: 1000 } }]
  : [{ key: 'founder', label: 'Founder', weight: 10, rule: { feature: 'job_title', op: 'contains_any', value: ['founder'] } },
     { key: 'too_big', label: 'Over 20', weight: -10, disqualify: true, rule: { feature: 'employee_count', op: '>', value: 20 } }];

test('an ICP with segments builds one rule set per segment, tagged, and scores each lead in its own', async () => {
  const prompts = [];
  const out = await seedScorecardFromMemory(icpDb(), WS, { force: true, segments: async () => SEGS, generate: async (p) => { prompts.push(p); return JSON.stringify(ruleFor(p)); } });
  assert.equal(out.status, 'created');
  assert.equal(prompts.length, 3, 'the shared knockouts once, then one translation per segment');
  assert.equal(prompts.filter((p) => /Build the scorecard for THIS SEGMENT ONLY/.test(p)).length, 2);
  assert.match(prompts.find((p) => /Enterprise/.test(p)), /Headcount: 1,000\+[\s\S]*Buyers: CRO/);
  const keys = out.signals.map((s) => s.key).sort();
  assert.deepEqual(keys, ['all__dev_tools', 'enterprise__below_1000', 'enterprise__cro', 'enterprise__too_small',
    'founder-led-5-20__above_20', 'founder-led-5-20__below_5', 'founder-led-5-20__founder', 'founder-led-5-20__too_big']);
  assert.equal(out.signals.find((s) => s.key === 'all__dev_tools').rule.segment, undefined, 'a shared knockout is untagged: it applies everywhere');
  assert.ok(out.signals.filter((s) => s.key !== 'all__dev_tools').every((s) => s.rule.segment && s.rule.segment_label));
  const card = out.signals.map((s) => ({ ...s, active: true, layer: 'fit' }));
  const sc = (lead) => scoreFeaturesInline(normalizeScoreAttributes(lead), card).icp;
  const ent = sc({ job_title: 'CRO', employee_count: 4000 });
  assert.ok(ent.fit && ent.score > 15, `founder-led's "over 20" knockout must not apply: ${JSON.stringify(ent)}`);
  assert.match(ent.reason, /^Enterprise · /);
  assert.match(sc({ job_title: 'Founder', employee_count: 12 }).reason, /^Founder-led \(5-20\) · /);
});

test('if one segment fails to build, the old scorecard stays', async () => {
  let n = 0;
  const out = await seedScorecardFromMemory(icpDb(), WS, { force: true, segments: async () => SEGS, generate: async (p) => (++n === 2 ? 'not json' : JSON.stringify(ruleFor(p))) });
  assert.equal(out.status, 'translation_failed');
});

test('an ICP without segments builds one rule set, as before', async () => {
  let calls = 0;
  const out = await seedScorecardFromMemory(icpDb(), WS, { force: true, segments: async () => [], generate: async () => { calls++; return JSON.stringify(knockouts); } });
  assert.equal(calls, 1);
  assert.ok(out.signals.every((s) => !s.rule.segment));
});

// The live miss: a 30-person dev-tools company landed in founder-led (5-20) at tier 2, because that
// segment's model call wrote "no dev tools" as a website-read flag and never limited size to 20.
test('a shared knockout applies in every segment, and a segment\'s headcount is its edge', async () => {
  const two = [
    { slug: 'founder-led-5-20', title: 'Founder-led (5-20)', fields: {}, headcount: { min: 5, max: 20 }, text: 'Founder sells.' },
    { slug: 'mid-market-20-80', title: 'Mid-market (20-80)', fields: {}, headcount: { min: 20, max: 80 }, text: 'VP Sales.' },
  ];
  const reply = (p) => p.includes('Emit ONLY the hard disqualifiers')
    ? [{ key: 'dev_tools', label: 'Dev tools', weight: -10, disqualify: true, rule: { feature: 'keywords', op: 'contains_any', value: ['developer tools', 'api platform'] } }]
    : p.includes('Founder-led')
      ? [{ key: 'us', label: 'US', weight: 10, rule: { feature: 'country', op: 'in', value: ['US'] } },
         { key: 'dev_flag', label: 'Dev tools (website read)', weight: -10, rule: { feature: 'exclusion.dev_tools', op: 'exists', disqualify: true } }]
      : [{ key: 'vp', label: 'VP Sales', weight: 10, rule: { feature: 'job_title', op: 'contains_any', value: ['vp of sales'] } },
         { key: 'us', label: 'US', weight: 10, rule: { feature: 'country', op: 'in', value: ['US'] } }];
  const out = await seedScorecardFromMemory(icpDb(), WS, { force: true, segments: async () => two, generate: async (p) => JSON.stringify(reply(p)) });
  const card = out.signals.map((s) => ({ ...s, active: true, layer: 'fit' }));
  const sc = (lead) => scoreFeaturesInline(normalizeScoreAttributes(lead), card).icp;
  const devtools = sc({ job_title: 'VP of Sales', industry: 'Software Development', employee_count: 30, country: 'US', keywords: 'developer tools, API platform' });
  assert.ok(devtools.fit === false && devtools.score <= 15, JSON.stringify(devtools));
  const cyber30 = sc({ job_title: 'VP of Sales', industry: 'Computer and Network Security', employee_count: 30, country: 'US' });
  assert.match(cyber30.reason, /^Mid-market \(20-80\) · /, 'a 30-person company is mid-market, never founder-led');
});

// The live miss: an 18-person US MSP, squarely the ICP, knocked out by the word "infrastructure".
test('a knockout never rules out on a generic word, or on a word the list already says more precisely', () => {
  assert.deepEqual(knockoutTerms(['developer tools', 'api platform', 'infrastructure', 'llm', 'ai infrastructure']), ['developer tools', 'api platform', 'llm', 'ai infrastructure']);
  assert.deepEqual(knockoutTerms(['Software', 'services', 'fintech']), ['fintech']);
  const r = normalizeScorecardRule({ feature: 'keywords', op: 'contains_any', value: ['developer tools', 'infrastructure', 'ai infrastructure'], disqualify: true });
  assert.deepEqual(r.value, ['developer tools', 'ai infrastructure']);
  assert.deepEqual(normalizeScorecardRule({ feature: 'industry', op: 'in', value: ['software', 'it'] }, { disqualify: true }), {}, 'nothing narrow left: no knockout');
  // An inclusion keeps its broad words: "IT services" is how an MSP describes itself.
  assert.deepEqual(normalizeScorecardRule({ feature: 'industry', op: 'contains_any', value: ['it services', 'msp'] }).value, ['it services', 'msp']);
  const card = [{ key: 'dev', label: 'dev', weight: -10, rule: r, active: true, layer: 'fit' }, { key: 'msp', label: 'msp', weight: 10, rule: { feature: 'industry', op: 'contains_any', value: ['it services'] }, active: true, layer: 'fit' }];
  const msp = scoreFeaturesInline(normalizeScoreAttributes({ industry: 'IT Services and IT Consulting', keywords: 'managed IT services, IT infrastructure, cloud infrastructure', employee_count: 18 }), card).icp;
  assert.ok(msp.fit, JSON.stringify(msp));
});
