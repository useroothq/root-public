// The Brain read by section, and the Plays that now start from it (GET-1520).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { brainSection, brainSignals, brainSearchPhrases, keywordBlocks } from '../dist/brain/read.mjs';
import { brainVoiceText, brainMemoryText } from '../dist/brain/workflow.mjs';
import { runDataStep, searchPostRows, brainSignalOf } from '../dist/services/dataSteps.mjs';
import { targetOf, applyChange } from '../dist/brain/markdown.mjs';
import { memDb } from './helpers/memDb.mjs';

const WS = 'ws1';
const ENV = { APIFY_TOKEN: 'a', EXA_API_KEY: 'e', BLITZ_API_KEY: 'b' };
const ok = (body) => ({ ok: true, status: 200, text: async () => JSON.stringify(body) });
const fakeFetch = (routes) => { const calls = []; const f = async (url, init) => { calls.push({ url: String(url), body: JSON.parse(init.body) }); const hit = routes.find(([re]) => re.test(String(url))); return hit ? ok(hit[1](JSON.parse(init.body))) : { ok: false, status: 404, text: async () => '{}' }; }; f.calls = calls; return f; };

const file = (section, title, fields, extra = {}) => {
  const t = targetOf({ section, title });
  return { id: `${section}-${title}`, workspace_id: WS, path: t.path, body: applyChange(t, '', { title, fields }), ...extra };
};
const signal = (title, type, look_for, why) => file('signals', title, { type, look_for, why });
const VOICE = { id: 'voice', workspace_id: WS, path: 'brain/VOICE.md', body: '---\ntitle: Voice\n---\n\n# Voice\n\nShort sentences. No hype. Say you, not we.\n' };
const market = () => { const t = targetOf({ section: 'keywords', title: 'revenue operations' }); let b = applyChange(t, '', { title: 'revenue operations', fields: { intent: 'category', where: ['LinkedIn'] } }); b = applyChange(targetOf({ section: 'keywords', title: 'pipeline hygiene' }), b, { title: 'pipeline hygiene', fields: { intent: 'problem' } }); return { id: 'market', workspace_id: WS, path: t.path, body: b }; };

test('regression (GET-1513): a Brain with a Voice and a pillar gives a draft both', async () => {
  // Shipped broken: the old reader only knew four legacy kinds, so this returned null in production.
  const db = memDb({ workspace_context_files: [VOICE, file('pillars', 'Pipeline you can trust', { pain: 'Reps guess what is real', value: 'Every deal backed by what the buyer said' })] });
  const v = await brainVoiceText(db, WS);
  assert.ok(v, 'not null');
  assert.match(v, /Say you, not we/);
  assert.match(v, /Pipeline you can trust/);
  assert.match(v, /value: Every deal backed by what the buyer said/);
  assert.doesNotMatch(v, /\(agent, /, 'the source tail on every line is not handed to the writer');
});

test('a memory step can now read sections the old reader could not see', async () => {
  const db = memDb({ workspace_context_files: [signal('Raised a Series A', 'funding', ['raised a Series A'], 'New budget'), VOICE] });
  assert.match((await brainMemoryText(db, WS, 'signals')).text, /Raised a Series A/);
  assert.match((await brainMemoryText(db, WS, 'voice')).text, /No hype/);
});

test('signals come back with their type, what to look for, and why', async () => {
  const db = memDb({ workspace_context_files: [
    signal('Raised a Series A', 'funding', ['raised a Series A', 'closed a funding round'], 'New budget for sales tooling'),
    signal('Hiring SDRs', 'hiring', ['hiring SDRs'], null),
    signal('Old idea', 'other', ['something'], null),
  ] });
  db.tables.workspace_context_files[2].body = db.tables.workspace_context_files[2].body.replace('status: hypothesis', 'status: archived');
  const s = await brainSignals(db, WS);
  // Files come back in path order, so compare as a set: the point is that the archived one is gone.
  assert.deepEqual(s.map((x) => x.title).sort(), ['Hiring SDRs', 'Raised a Series A'], 'an archived signal is not read');
  const a = s.find((x) => x.title === 'Raised a Series A');
  assert.equal(a.type, 'funding');
  assert.deepEqual(a.look_for, ['raised a Series A', 'closed a funding round']);
  assert.equal(a.why, 'New budget for sales tooling');
});

test('keywords are the ### blocks under ## Keywords in MARKET.md', async () => {
  const m = market();
  assert.deepEqual(keywordBlocks(m.body).map((k) => k.title), ['revenue operations', 'pipeline hygiene']);
  assert.equal(keywordBlocks(m.body)[0].fields.intent, 'category');
  assert.deepEqual(keywordBlocks('# Market\n\nNo keywords here.'), []);
});

test('search phrases: signals first, then keywords, deduplicated and capped', async () => {
  const db = memDb({ workspace_context_files: [signal('Raised a Series A', 'funding', ['raised a Series A', 'Raised a Series A'], null), market()] });
  assert.deepEqual(await brainSearchPhrases(db, WS), ['raised a Series A', 'revenue operations', 'pipeline hygiene']);
  assert.equal((await brainSearchPhrases(db, WS, { max: 2 })).length, 2);
});

test('an empty Brain is an empty list, never a throw', async () => {
  assert.deepEqual(await brainSection(memDb({}), WS, 'signals'), []);
  assert.deepEqual(await brainSection({ from() { throw new Error('no tables'); } }, WS, 'voice'), []);
  assert.equal(await brainVoiceText(memDb({}), WS), null);
});

// ── the Plays ──────────────────────────────────────────────────────────────

test('company_signals with no signal looks for the Brain\'s, once per account, and says which fired', async () => {
  const db = memDb({ data_credit_usage: [], workspace_context_files: [
    signal('Raised a Series A', 'funding', ['raised a Series A'], 'New budget for sales tooling'),
    signal('New VP of Sales', 'leadership', ['hired a VP of Sales'], null),
  ] });
  // The fake answers with whatever number the code gave "Raised a Series A" in its own prompt, so the
  // test checks the number-to-signal mapping rather than an assumed order.
  const fetch = fakeFetch([[/api\.exa\.ai/, (b) => {
    const n = /(\d+)\. Raised a Series A/.exec(b.contents.summary.query)?.[1] ?? '0';
    return { results: [{ title: 'Fernpoint news', url: 'https://news.example/fernpoint', publishedDate: '2026-11-20T00:00:00Z', summary: `${n}: Fernpoint raised a $20M Series A to grow its sales team.` }] };
  }]]);
  const r = await runDataStep({ id: 's', type: 'company_signals', config: { rows: JSON.stringify([{ name: 'Fernpoint', domain: 'fernpoint.example' }]) } }, { supabase: db, workspaceId: WS, ctx: { runId: 'r1' }, env: ENV, fetch });
  assert.equal(fetch.calls.length, 1, 'one search for the account, for all the Brain\'s signals');
  assert.match(fetch.calls[0].body.query, /raised a Series A/);
  assert.match(fetch.calls[0].body.query, /hired a VP of Sales/);
  assert.match(fetch.calls[0].body.query, / OR /, 'one query for every signal');
  assert.match(fetch.calls[0].body.contents.summary.query, /\d\. Raised a Series A/);
  assert.match(fetch.calls[0].body.contents.summary.query, /\d\. New VP of Sales/);
  assert.equal(r.rows.length, 1);
  assert.equal(r.rows[0].brain_signal, 'Raised a Series A');
  assert.equal(r.rows[0].signal_type, 'funding');
  assert.equal(r.rows[0].why_it_matters, 'New budget for sales tooling');
  assert.equal(r.rows[0].signal, 'Fernpoint raised a $20M Series A to grow its sales team.', 'the number is not left in the sentence');
  assert.equal(r.credits, 2, 'two credits for the account, as with one signal');
});

test('company_signals with a signal of its own works as before; an empty Brain stops with a reason', async () => {
  const fetch = fakeFetch([[/api\.exa\.ai/, () => ({ results: [{ title: 'Harborline hires', url: 'https://news.example/h', summary: 'Harborline is hiring a VP of Sales.' }] })]]);
  const own = await runDataStep({ type: 'company_signals', config: { signal: 'is hiring a VP of Sales', rows: JSON.stringify([{ name: 'Harborline' }]) } }, { supabase: memDb({ data_credit_usage: [] }), workspaceId: WS, ctx: {}, env: ENV, fetch });
  assert.equal(own.rows[0].brain_signal, undefined);
  assert.match(fetch.calls[0].body.query, /is hiring a VP of Sales/);
  assert.deepEqual(await runDataStep({ type: 'company_signals', config: { rows: '[{"name":"Harborline"}]' } }, { supabase: memDb({}), workspaceId: WS, ctx: {}, env: ENV, fetch }), { stop: 'no_signals_in_brain' });
});

const post = (id, author, query) => ({ id, linkedinUrl: `https://www.linkedin.com/posts/${id}`, content: 'We just launched our company podcast!', author: { name: author, linkedinUrl: `https://www.linkedin.com/in/${author.toLowerCase().replace(/\s+/g, '-')}`, info: 'Founder at Fernpoint' }, postedAt: { date: '2026-11-22' }, engagement: { likes: 12, comments: 3 }, query: { search: query } });

test('a LinkedIn search: the author is the lead, once, with their profile and headline', () => {
  const rows = searchPostRows([post('a', 'Dana Mercer', 'launched our podcast'), post('b', 'Dana Mercer', 'launched our podcast'), post('c', 'Leo Park', 'podcast launch'), { id: 'x' }]);
  assert.deepEqual(rows.map((r) => r.name), ['Dana Mercer', 'Leo Park'], 'two posts by one person is one lead; an item with no URL is dropped');
  assert.equal(rows[0].linkedin_url, 'https://www.linkedin.com/in/dana-mercer', 'what icp_check and find_email read');
  assert.equal(rows[0].headline, 'Founder at Fernpoint');
  assert.equal(rows[0].matched, 'launched our podcast');
  assert.equal(rows[0].post_url, 'https://www.linkedin.com/posts/a');
});

test('linkedin_posts with no creators searches what the step names, else the Brain', async () => {
  const fetch = fakeFetch([[/linkedin-post-search/, () => [post('a', 'Dana Mercer', 'launched our podcast')]]]);
  const named = await runDataStep({ type: 'linkedin_posts', config: { search: ['launched our podcast'], max: 10 } }, { supabase: memDb({ data_credit_usage: [] }), workspaceId: WS, ctx: {}, env: ENV, fetch });
  assert.deepEqual(fetch.calls[0].body.searchQueries, ['launched our podcast']);
  assert.equal(fetch.calls[0].body.sortBy, 'date');
  assert.equal(named.rows[0].name, 'Dana Mercer');
  const db = memDb({ data_credit_usage: [], workspace_context_files: [signal('Podcast launch', 'other', ['launched our podcast'], null), market()] });
  await runDataStep({ type: 'linkedin_posts', config: {} }, { supabase: db, workspaceId: WS, ctx: {}, env: ENV, fetch });
  assert.deepEqual(fetch.calls[1].body.searchQueries, ['launched our podcast', 'revenue operations', 'pipeline hygiene'], 'the Brain decides what to listen for');
  assert.deepEqual(await runDataStep({ type: 'linkedin_posts', config: {} }, { supabase: memDb({}), workspaceId: WS, ctx: {}, env: ENV, fetch }), { stop: 'no_signals_in_brain' });
});

test('linkedin_posts with creators still reads those creators, not a search', async () => {
  const fetch = fakeFetch([[/linkedin-profile-posts/, () => [post('a', 'Dana Mercer', null)]]]);
  await runDataStep({ type: 'linkedin_posts', config: { creators: ['https://www.linkedin.com/in/dana-mercer/'] } }, { supabase: memDb({ data_credit_usage: [] }), workspaceId: WS, ctx: {}, env: ENV, fetch });
  assert.match(fetch.calls[0].url, /linkedin-profile-posts/);
});

test('which Brain signal a numbered answer names', () => {
  const s = [{ title: 'A' }, { title: 'B' }];
  assert.equal(brainSignalOf('2: something', s).title, 'B');
  assert.equal(brainSignalOf('1. something', s).title, 'A');
  assert.equal(brainSignalOf('9: out of range', s), null);
  assert.equal(brainSignalOf('no number', s), null);
});
