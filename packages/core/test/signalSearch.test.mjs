// "Find companies like my ICP" finds ACTIVE buyers: companies in the Brain's segments that just did
// one of the Brain's Signals, one search per segment and signal (GET-1537).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runDataStep, searchPlanPrompt, parseSearchPlan, parseSignalSummary } from '../dist/services/dataSteps.mjs';
import { targetOf, applyChange } from '../dist/brain/markdown.mjs';
import { memDb } from './helpers/memDb.mjs';

const WS = 'ws1';
const ENV = { APIFY_TOKEN: 'a', EXA_API_KEY: 'e', BLITZ_API_KEY: 'b' };
const file = (section, title, fields) => { const t = targetOf({ section, title }); return { id: `${section}-${title}`, workspace_id: WS, path: t.path, body: applyChange(t, '', { title, fields }) }; };
const ICP = { id: 'icp', workspace_id: WS, path: 'brain/icp/core.md', body: '---\ntitle: ICP\n---\n\n# ICP\n\nB2B companies, 5 to 80 employees, US or Canada. Industries: managed IT service providers, cybersecurity services. Never AI infrastructure.\n' };
const brain = ({ signals = true } = {}) => memDb({ data_credit_usage: [], workspace_context_files: [
  ICP,
  file('competitors', 'Fernpoint', { aliases: [] }),
  ...(signals ? [
    file('signals', 'New funding', { type: 'funding', look_for: ['A seed or Series A round.'], why: 'New money, new tools.' }),
    file('signals', 'Revenue leadership hire', { type: 'leadership', look_for: ['A new VP Sales or CRO.'], why: 'A new leader reviews the stack.' }),
  ] : []),
] });
const PLAN = JSON.stringify({
  segments: ['managed IT service provider in the US', 'cybersecurity services firm in the US or Canada'],
  signals: [{ title: 'New funding', search: 'raises seed or Series A funding', did: 'raised a seed or Series A round' },
            { title: 'Revenue leadership hire', search: 'appoints new VP of Sales or CRO', did: 'hired a new VP Sales or CRO' }],
});

const ok = (body) => ({ ok: true, status: 200, text: async () => JSON.stringify(body) });
function fakeExa(answer) {
  const calls = [];
  const fetch = async (url, init) => { const body = JSON.parse(init.body); calls.push(body); return ok({ results: answer(body) }); };
  return { fetch, calls };
}
const article = (summary, date, url = 'https://news.example/a') => ({ url, title: 'A headline', publishedDate: `${date}T00:00:00.000Z`, summary });

test('the plan is written from the Brain: segments in their own words, the Brain\'s signals, no titles or sales words', () => {
  const p = searchPlanPrompt({ icp: 'MSPs, 5-80 employees.', ours: 'Harborline is a GTM brain.', signals: [{ title: 'New funding', type: 'funding', look_for: ['A seed round.'], why: null }], competitors: ['fernpoint'] });
  assert.match(p, /New funding[\s\S]*A seed round/);
  assert.match(p, /THEIR OWN business/);
  assert.match(p, /no job titles/i);
  assert.match(p, /fernpoint/);
});

test('a plan is read from the model\'s JSON, fenced or not, and capped', () => {
  const got = parseSearchPlan('```json\n' + PLAN + '\n```');
  assert.equal(got.segments.length, 2);
  assert.equal(got.signals[1].search, 'appoints new VP of Sales or CRO');
  assert.deepEqual(parseSearchPlan('not json'), { segments: [], signals: [], employees: null, countries: [] });
  assert.equal(parseSearchPlan(JSON.stringify({ segments: Array(9).fill('x'), signals: [] })).segments.length, 4);
});

test('an article\'s answer becomes a company with what happened; "no" is nothing', () => {
  assert.deepEqual(parseSignalSummary('Harborline | harborline.example | managed IT for clinics | Raised a $4M seed.'),
    { name: 'Harborline', domain: 'harborline.example', about: 'managed IT for clinics', happened: 'Raised a $4M seed.' });
  assert.equal(parseSignalSummary('no'), null);
  assert.equal(parseSignalSummary('No.'), null);
  assert.equal(parseSignalSummary('just a sentence'), null);
});

test('one news search per segment and signal; each row says which signal fired, when, and where it was read', async () => {
  const { fetch, calls } = fakeExa((b) => {
    if (b.query.includes('managed IT') && b.query.includes('funding')) return [
      article('Harborline | harborline.example | managed IT for clinics | Raised a $4M seed.', '2026-11-10', 'https://news.example/harborline'),
      article('Fernpoint | fernpoint.example | GTM software | Raised a Series A.', '2026-11-11'),
      article('no', '2026-11-01'),
    ];
    if (b.query.includes('cybersecurity') && b.query.includes('CRO')) return [
      article('Lumen Shield | lumenshield.example | security services for banks | Hired a new CRO.', '2026-11-18', 'https://news.example/lumen'),
      article('Harborline | harborline.example | managed IT for clinics | Named a VP Sales.', '2026-11-05'),
    ];
    return [];
  });
  const r = await runDataStep({ id: 'find', type: 'find_companies', config: { like: 'icp', max: 10 } },
    { supabase: brain(), workspaceId: WS, ctx: { runId: 'r1' }, env: ENV, fetch, ask: async () => PLAN });
  assert.equal(calls.length, 4, '2 segments x 2 signals');
  assert.ok(calls.every((b) => b.category === 'news' && b.startPublishedDate), 'recent news only');
  assert.ok(calls.every((b) => !/vp sales|founder|ceo|crm/i.test(b.query.replace('VP of Sales or CRO', ''))), 'no titles or sales words in the company part');
  assert.deepEqual(r.rows.map((x) => x.name), ['Lumen Shield', 'Harborline'], 'newest first, a company once, the competitor left out');
  const lumen = r.rows[0];
  assert.equal(lumen.brain_signal, 'Revenue leadership hire');
  assert.equal(lumen.signal, 'Hired a new CRO.');
  assert.equal(lumen.source, 'https://news.example/lumen');
  assert.equal(lumen.published, '2026-11-18');
  assert.equal(lumen.market, 'cybersecurity services firm in the US or Canada');
  assert.equal(lumen.why_it_matters, 'A new leader reviews the stack.');
  assert.equal(r.credits, 2, 'charged for the two buyers only, never the competitor');
  assert.match(r.detail, /Found 2 companies: 1 Revenue leadership hire, 1 New funding, 1 competitor left out/);
});

test('no Signals in the Brain: one company search per segment, never one blended sentence', async () => {
  const { fetch, calls } = fakeExa((b) => b.query.includes('managed IT')
    ? [{ url: 'https://harborline.example', title: 'Harborline', summary: 'Managed IT for clinics.' }] : []);
  const r = await runDataStep({ id: 'find', type: 'find_companies', config: { like: 'icp', max: 5 } },
    { supabase: brain({ signals: false }), workspaceId: WS, ctx: {}, env: ENV, fetch, ask: async () => JSON.stringify({ segments: ['managed IT service provider in the US', 'cybersecurity services firm'], signals: [] }) });
  assert.equal(calls.length, 2);
  assert.ok(calls.every((b) => b.category === 'company'));
  assert.equal(r.rows[0].name, 'Harborline');
  assert.equal(r.rows[0].market, 'managed IT service provider in the US');
});

test('signals:false searches the segments even when the Brain has Signals', async () => {
  const { fetch, calls } = fakeExa(() => []);
  await runDataStep({ id: 'find', type: 'find_companies', config: { like: 'icp', signals: false } },
    { supabase: brain(), workspaceId: WS, ctx: {}, env: ENV, fetch, ask: async () => PLAN });
  assert.equal(calls.length, 2);
  assert.ok(calls.every((b) => b.category === 'company'));
});

test('a signal with lots of news does not crowd out the others: they take turns', async () => {
  const { fetch } = fakeExa((b) => b.query.includes('CRO')
    ? ['a', 'b', 'c', 'd'].map((x, i) => article(`Co ${x} | co${x}.example | security services | Hired a CRO.`, `2026-11-2${i}`))
    : b.query.includes('funding') && b.query.includes('managed IT') ? [article('Harborline | harborline.example | managed IT | Raised a seed.', '2026-10-01')] : []);
  const r = await runDataStep({ id: 'find', type: 'find_companies', config: { like: 'icp', max: 3 } },
    { supabase: brain(), workspaceId: WS, ctx: {}, env: ENV, fetch, ask: async () => PLAN });
  assert.ok(r.rows.some((x) => x.name === 'Harborline'), 'the older funding round still makes the cut');
  assert.equal(r.rows.length, 3);
});

test('one noisy segment cannot fill the run: every search takes a turn, every segment comes first', async () => {
  const { fetch, calls } = fakeExa((b) => b.query.startsWith('managed IT')
    ? ['a', 'b', 'c', 'd', 'e'].map((x, i) => article(`Agency ${x} | agency${x}.example | marketing agency | Hired a director.`, `2026-11-2${i}`))
    : b.query.startsWith('cybersecurity') && b.query.includes('funding') ? [article('Lumen Shield | lumenshield.example | security services | Raised a seed.', '2026-09-01')] : []);
  const r = await runDataStep({ id: 'find', type: 'find_companies', config: { like: 'icp', max: 3 } },
    { supabase: brain(), workspaceId: WS, ctx: {}, env: ENV, fetch, ask: async () => PLAN });
  assert.ok(r.rows.some((x) => x.name === 'Lumen Shield'), 'the quiet segment still gets its company in');
  const firstTwo = calls.slice(0, 2).map((b) => b.query);
  assert.ok(firstTwo.some((q) => q.startsWith('managed IT')) && firstTwo.some((q) => q.startsWith('cybersecurity')), 'the first searches cover both segments');
});

test('the plan keeps the Brain\'s industry words', () => {
  assert.match(searchPlanPrompt({ icp: 'x', signals: [] }), /never broaden it: an outbound sales agency is not a marketing agency/);
});
