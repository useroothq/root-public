// The Brain read by section, and the Plays that now start from it (GET-1520).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { brainSection, brainSignals, brainSearchPhrases, keywordBlocks } from '../dist/brain/read.mjs';
import { brainVoiceText, brainMemoryText } from '../dist/brain/workflow.mjs';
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
