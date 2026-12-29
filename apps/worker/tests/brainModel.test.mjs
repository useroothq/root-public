// The GTM Brain research on its own model, look-alike companies dropped from search, and a site that
// serves its pages only on www (GET-1442).
//
// Run: cd apps/worker && node --test tests/brainModel.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { gtmBrain, tierModels } from '@useroothq/core';

test('the brain tier converges on WRITING_MODEL and FALLBACK_MODEL, with legacy BRAIN_MODEL still honored', () => {
  const keys = ['BRAIN_MODEL', 'BRAIN_FALLBACK_MODEL', 'WRITING_MODEL', 'INGESTION_MODEL', 'EXTRACTION_MODEL', 'FALLBACK_MODEL', 'OPENROUTER_API_KEY', 'LLM_API_KEY', 'LLM_BASE_URL'];
  const saved = Object.fromEntries(keys.map(k => [k, process.env[k]]));
  try {
    for (const k of keys) delete process.env[k];
    assert.deepEqual(tierModels('brain'), ['z-ai/glm-5.2', 'claude-haiku-4-5-20251001']);
    process.env.WRITING_MODEL = 'moonshotai/kimi-k2.6';
    process.env.FALLBACK_MODEL = 'deepseek/deepseek-v4.1-flash';
    assert.deepEqual(tierModels('brain'), ['moonshotai/kimi-k2.6', 'deepseek/deepseek-v4.1-flash']);
    process.env.BRAIN_MODEL = 'anthropic/claude-haiku-4.5';
    assert.deepEqual(tierModels('brain'), ['anthropic/claude-haiku-4.5', 'deepseek/deepseek-v4.1-flash']);
    process.env.BRAIN_FALLBACK_MODEL = 'anthropic/claude-haiku-4.5';
    assert.deepEqual(tierModels('brain'), ['anthropic/claude-haiku-4.5', null]);
  } finally {
    for (const k of keys) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
  }
});

test('search results about another company with the same name are dropped', () => {
  const kept = gtmBrain.dropLookalikes([
    { url: 'https://revbox.ai/about' }, { url: 'https://www.revbox.co' }, { url: 'https://www.rev-box.com/faq' },
    { url: 'https://blog.rev-box.com/x' }, { url: 'https://www.g2.com/products/revbox/competitors' }, { url: 'https://agencyzoom.com' },
  ], 'rev-box.com').map(r => r.url);
  assert.deepEqual(kept, ['https://www.rev-box.com/faq', 'https://blog.rev-box.com/x', 'https://www.g2.com/products/revbox/competitors', 'https://agencyzoom.com']);
  // A short name is too common to judge by.
  assert.equal(gtmBrain.dropLookalikes([{ url: 'https://ab.io' }], 'ab.com').length, 1);
});

test('a site whose pages live only on www is read past its home page, best pages first', async () => {
  const body = (t) => `<html><body>${t} ${'word '.repeat(80)}</body></html>`;
  const pages = {
    'https://acme.example': `<a href="/blog">b</a><a href="/faq">f</a><a href="/programs">p</a><a href="https://www.acme.example/about">a</a><a href="/_next/x.css">c</a>${body('Home')}`,
    'https://www.acme.example/about': body('About'), 'https://www.acme.example/programs': body('Programs'), 'https://www.acme.example/faq': body('FAQ'),
  };
  const got = await gtmBrain.readSite('acme.example', { get: async (u) => pages[u] ?? '' });
  assert.deepEqual(got.map(p => p.url), ['https://acme.example', 'https://www.acme.example/about', 'https://www.acme.example/programs', 'https://www.acme.example/faq']);
});

test('the prompt tells the model a look-alike name is not a competitor', () => {
  const req = gtmBrain.stepPrompt('competitors', { company: 'Rev-Box', website: 'rev-box.com', site: [], search: [{ url: 'https://x.com', text: 't' }], emails: [], brain: '' });
  assert.match(req.system, /similar name is not about this one/);
});

test('a source on the www host of a page that was read counts as read, a look-alike host does not', () => {
  const answer = JSON.stringify({ items: [
    { section: 'voice', title: 'Plain', sources: ['https://www.rev-box.com/'] },
    { section: 'voice', title: 'Operator', sources: ['https://WWW.rev-box.com/programs/'] },
    { section: 'voice', title: 'Fake', sources: ['https://rev-box.com.evil.io/x', 'https://rev-boxing.com/'] },
  ] });
  const items = gtmBrain.parseStepAnswer('voice', answer, { allowed: ['https://rev-box.com', 'https://www.rev-box.com/programs'] });
  assert.deepEqual(items.map(i => i.title), ['Plain', 'Operator']);
  assert.equal(items[0].evidence.sources[0].url, 'https://www.rev-box.com/');
});
