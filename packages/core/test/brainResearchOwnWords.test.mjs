// The Brain research reads the company's own words (GET-1734): llms-full.txt and llms.txt first, then
// the sitemap's main pages; its own vocabulary in every prompt; the competitors it names itself (its
// compare pages) before any web search, read on their own sites; a search only for what its own text
// leaves out; inferred items said so; and a stronger model for the calls that decide how the Brain reads.
//
// Run: pnpm --filter @useroothq/core build && node --test packages/core/test/brainResearchOwnWords.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readSite, companyVocabulary, vocabularyText, namedCompetitors, researchGaps, isComparePath, stepPrompt, parseStepAnswer, agentPlan,
  startRun, advanceRun, searchQueries, rivalDomains, latestRun } from '../dist/brain/index.mjs';
import { tierModels } from '../dist/llm/modelDoor.mjs';
import { memDb } from './helpers/memDb.mjs';

const WS = 'ws1';
const SITE = 'harborline.example';
const LLMS_FULL = `# Harborline\n\n> Harborline is the route intelligence platform for regional carriers, so dispatchers stop guessing.\n\n` +
  `Harborline Pulse plans routes. Route intelligence for dispatchers. Harborline Pulse reads every stop. ` +
  `Empty miles cost regional carriers. Route intelligence, not a TMS. Compared to Fernpoint, Harborline Pulse plans live. `.repeat(3);
const page = (t) => `<html><body><p>${`${t} `.repeat(20)}</p></body></html>`;
const html = {
  [`https://${SITE}`]: `<a href="/pricing">Pricing</a><a href="/blog/a">blog</a><p>${'Route intelligence for regional carriers. '.repeat(10)}</p>`,
  [`https://${SITE}/llms-full.txt`]: LLMS_FULL,
  [`https://${SITE}/llms.txt`]: `# Harborline\n\n> Route intelligence for regional carriers.\n\n- [Pricing](https://${SITE}/pricing)\n${'Docs index line. '.repeat(20)}`,
  [`https://${SITE}/sitemap.xml`]: `<?xml version="1.0"?><urlset><url><loc>https://${SITE}/customers</loc></url><url><loc>https://${SITE}/vs/fernpoint</loc></url>` +
    `<url><loc>https://${SITE}/compare/harborline-vs-tallyline</loc></url><url><loc>https://${SITE}/quillbridge-alternative</loc></url></urlset>`,
  [`https://${SITE}/pricing`]: page('Per truck pricing.'),
  [`https://${SITE}/customers`]: page('Regional carriers use Harborline Pulse.'),
  [`https://${SITE}/vs/fernpoint`]: page('Harborline vs Fernpoint: live routes against nightly batches.'),
  [`https://${SITE}/compare/harborline-vs-tallyline`]: page('Harborline vs Tallyline: dispatch, not spreadsheets.'),
  [`https://${SITE}/quillbridge-alternative`]: page('The Quillbridge alternative for regional carriers.'),
  'https://fernpoint.example': page('Fernpoint plans routes overnight for national fleets.'),
};
const get = async (u) => html[u] ?? '';

test('the site is read in its own order: llms-full.txt, llms.txt, the home page, its main pages (sitemap too), its compare pages', async () => {
  const pages = await readSite(SITE, { get });
  const at = (u) => pages.findIndex(p => p.url === u);
  assert.equal(pages[0].url, `https://${SITE}/llms-full.txt`);
  assert.equal(pages[0].kind, 'llms');
  assert.equal(pages[1].url, `https://${SITE}/llms.txt`);
  assert.ok(pages[0].text.includes('route intelligence platform'), 'the llms text is kept as written');
  assert.ok(at(`https://${SITE}/customers`) > 0, 'a page only the sitemap names is read');
  const compare = pages.filter(p => p.kind === 'compare').map(p => p.url);
  assert.deepEqual(compare.sort(), [`https://${SITE}/compare/harborline-vs-tallyline`, `https://${SITE}/quillbridge-alternative`, `https://${SITE}/vs/fernpoint`]);
  assert.ok(!pages.some(p => p.url.includes('/blog/')), 'a blog post is not a main page');
  // A site that answers every path with its home page has no llms.txt.
  const spa = await readSite(SITE, { get: async (u) => (u.endsWith('.txt') ? '<!doctype html><html>' + 'x'.repeat(400) : html[u] ?? '') });
  assert.ok(!spa.some(p => p.kind === 'llms'));
  // A competitor's site: its home page and its llms.txt only.
  const light = await readSite('fernpoint.example', { get, light: true });
  assert.deepEqual(light.map(p => p.url), ['https://fernpoint.example']);
});

test('compare pages and the competitors a company names itself', async () => {
  assert.equal(isComparePath('/vs/fernpoint'), true);
  assert.equal(isComparePath('/compare/a-vs-b'), true);
  assert.equal(isComparePath('/tallyline-alternative'), true);
  assert.equal(isComparePath('/versatile-routing'), false);
  assert.equal(isComparePath('/pricing'), false);
  assert.equal(isComparePath('/docs/data/anonymous-vs-identified-events'), false, 'a docs page is never a compare page');
  // A post comparing two other things names no competitor; an index page under /compare is no name.
  assert.deepEqual(namedCompetitors([{ url: `https://${SITE}/blog/anonymous-vs-identified-events` }, { url: `https://${SITE}/compare/roundups` }, { url: `https://${SITE}/blog/harborline-vs-brightwater` }], { company: 'Harborline', website: SITE }).map(n => n.name), ['Brightwater']);
  const pages = await readSite(SITE, { get });
  const named = namedCompetitors(pages, { company: 'Harborline', website: SITE });
  assert.deepEqual(named.map(n => n.name).sort(), ['Fernpoint', 'Quillbridge', 'Tallyline']);
  assert.ok(named.every(n => n.source.startsWith('https://')));
  assert.ok(!named.some(n => n.key === 'harborline'), 'never itself');
});

test('the company\'s own vocabulary: its category, its buyers, its names, the phrases it repeats', () => {
  const v = companyVocabulary([LLMS_FULL], { company: 'Harborline' });
  assert.equal(v.category[0], 'route intelligence platform');
  assert.match(v.buyers[0], /^regional carriers/);
  assert.ok(v.names.includes('Harborline Pulse'));
  assert.ok(v.terms.includes('route intelligence'));
  assert.ok(!v.terms.some(t => /^(the|and|for) |( the| and| for)$/.test(t)), 'no phrase starts or ends on a filler word');
  const text = vocabularyText(v);
  assert.match(text, /How they name their category: "route intelligence platform"/);
  assert.equal(vocabularyText(null), '');
  // A sentence with only generic words names no category.
  assert.deepEqual(companyVocabulary(['Fernpoint is a single platform for people who build things.']).category, []);
});

test('the web search fills only what their own text leaves out', () => {
  const four = [{ name: 'A' }, { name: 'B' }, { name: 'C' }, { name: 'D' }];
  assert.deepEqual(researchGaps('competitors', { named: four }), []);
  assert.deepEqual(researchGaps('competitors', { named: four.slice(0, 2) }), ['direct']);
  assert.deepEqual(researchGaps('competitors', { named: [] }), ['direct', 'alternatives']);
  assert.deepEqual(searchQueries('competitors', { company: 'Harborline', website: SITE, gaps: [] }), []);
  const q = searchQueries('competitors', { company: 'Harborline', website: SITE, category: 'route intelligence platform', buyers: 'regional carriers', gaps: ['direct'], named: [{ name: 'Fernpoint' }] });
  assert.deepEqual(q, ['Direct competitors of Harborline (harborline.example): other route intelligence platform for regional carriers. Not Fernpoint.']);
  assert.equal(searchQueries('keywords', { company: 'Harborline', gaps: ['buyer_words'] }).length, 1);
  assert.deepEqual(rivalDomains([{ name: 'Fernpoint', key: 'fernpoint' }], [{ url: 'https://www.fernpoint.io/x' }]).map(r => r.domain), ['fernpoint.io']);
});

test('every prompt carries their words; an inferred item says so; a competitor is direct or indirect', () => {
  const v = companyVocabulary([LLMS_FULL], { company: 'Harborline' });
  const r = stepPrompt('company', { company: 'Harborline', part: 'overview', vocab: v, own: [{ url: `https://${SITE}/llms-full.txt`, title: 'llms-full.txt', text: LLMS_FULL, kind: 'llms' }] });
  assert.match(r.messages[0].content, /THEIR WORDS \(reuse them\)\nHow they name their category: "route intelligence platform"/);
  assert.match(r.messages[0].content, /THEIR OWN DOCS[\s\S]*SOURCE https:\/\/harborline\.example\/llms-full\.txt/);
  assert.match(r.system, /Never rename its category/);
  assert.match(r.system, /"inferred": true/);
  const c = stepPrompt('competitors', { company: 'Harborline', named: [{ name: 'Fernpoint', source: `https://${SITE}/vs/fernpoint` }], rivals: [{ url: 'https://fernpoint.example', name: 'Fernpoint', text: 'Overnight routes.' }] });
  assert.match(c.messages[0].content, /COMPETITORS THEY NAME THEMSELVES\n- Fernpoint \(https:\/\/harborline\.example\/vs\/fernpoint\)/);
  assert.match(c.messages[0].content, /SOURCE https:\/\/fernpoint\.example \(Fernpoint's own site\)/);
  assert.equal(c.tier, 'brain_strong');
  const answer = JSON.stringify({ items: [
    { section: 'competitors', title: 'Fernpoint', fields: { type: 'Direct', named_by_company: 'true' }, sources: [`https://${SITE}/vs/fernpoint`], reason: 'Their own compare page' },
    { section: 'competitors', title: 'Spreadsheets', fields: { type: 'indirect' }, sources: [`https://${SITE}`], reason: 'What buyers use instead', inferred: true },
  ] });
  const items = parseStepAnswer('competitors', answer, { allowed: [`https://${SITE}`, `https://${SITE}/vs/fernpoint`] });
  assert.deepEqual(items.map(i => [i.fields.type, i.fields.named_by_company ?? null]), [['direct', true], ['indirect', null]]);
  assert.equal(items[0].reason, 'Their own compare page');
  assert.equal(items[1].reason, 'Inferred: What buyers use instead');
});

test('the agent-run plan says the same: read order, their words, search only for gaps, three tiers', () => {
  const p = agentPlan({ run: { id: 'r1', steps: [] }, website: SITE, company: 'Harborline' }).text;
  assert.match(p, /READ IN THIS ORDER: their own docs, then https:\/\/harborline\.example\/llms-full\.txt and \/llms\.txt/);
  assert.match(p, /USE THEIR WORDS/);
  assert.match(p, /SEARCH ONLY FOR GAPS/);
  assert.match(p, /in three tiers/);
  assert.match(p, /fields\.type: 'direct' or 'indirect'/);
});

test('a server run: the competitors the company names are read on their own sites, and no web search runs when it names enough', async () => {
  const db = memDb();
  const four = { ...html, [`https://${SITE}/sitemap.xml`]: html[`https://${SITE}/sitemap.xml`].replace('</urlset>', `<url><loc>https://${SITE}/vs/brightwater</loc></url></urlset>`),
    [`https://${SITE}/vs/brightwater`]: page('Harborline vs Brightwater.') };
  const reads = [], searches = [], asked = [];
  const deps = {
    readSite: (d, opts = {}) => { reads.push(`${d}${opts.light ? ' (light)' : ''}`); return readSite(d, { get: async (u) => four[u] ?? '', ...opts }); },
    search: async (q) => { searches.push(q); return []; },
    emails: async () => [], judge: async () => null,
    credits: async (req) => { asked.push(req); return JSON.stringify({ items: [{ section: 'competitors', title: 'Fernpoint', fields: { type: 'direct', named_by_company: true }, sources: [`https://${SITE}/vs/fernpoint`] }] }); },
  };
  const run = await startRun(db, WS, { userId: 'u1', mode: 'server', aiSource: 'credits' });
  const r = await advanceRun(db, run, { website: SITE, company: 'Harborline' }, deps, { stepId: 'competitors' });
  assert.equal(r.status, 'done');
  assert.deepEqual(searches, [], 'four named competitors: nothing to search for');
  // No search result names its domain, so the site is guessed from its name and read lightly.
  assert.ok(reads.includes('fernpoint.com (light)'), 'the named competitor\'s site is read');
  assert.equal(asked[0].tier, 'brain_strong');
  assert.match(asked[0].messages[0].content, /COMPETITORS THEY NAME THEMSELVES/);
  const files = (db.tables.workspace_context_files ?? []).map(f => f.path);
  assert.ok(files.includes('brain/competitors/fernpoint.md'), 'cited from their own compare page');
  assert.equal((await latestRun(db, WS)).steps.find(s => s.id === 'competitors').status, 'done');
});

test('the strong brain tier: GLM 5.2 with Luna behind it, and is config', () => {
  const was = process.env.BRAIN_STRONG_MODEL;
  delete process.env.BRAIN_STRONG_MODEL;
  try {
    assert.deepEqual(tierModels('brain_strong'), ['z-ai/glm-5.2', 'openai/gpt-5.6-luna']);
    process.env.BRAIN_STRONG_MODEL = 'deepseek/deepseek-v4.1-flash';
    assert.equal(tierModels('brain_strong')[0], 'deepseek/deepseek-v4.1-flash');
  } finally { if (was == null) delete process.env.BRAIN_STRONG_MODEL; else process.env.BRAIN_STRONG_MODEL = was; }
});
