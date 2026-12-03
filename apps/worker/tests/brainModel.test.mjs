// The GTM Brain research on its own model, look-alike companies dropped from search, and a site that
// serves its pages only on www (GET-1442).
//
// Run: cd apps/worker && node --test tests/brainModel.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { gtmBrain, tierModels } from '@useroothq/core';

test('the brain tier is GPT-5.6 Luna with DeepSeek V4.1 Flash behind it, and is config', () => {
  delete process.env.BRAIN_MODEL; delete process.env.BRAIN_FALLBACK_MODEL;
  assert.deepEqual(tierModels('brain'), ['openai/gpt-5.6-luna', 'deepseek/deepseek-v4.1-flash']);
  process.env.BRAIN_MODEL = 'anthropic/claude-haiku-5.5';
  assert.deepEqual(tierModels('brain'), ['anthropic/claude-haiku-5.5', 'deepseek/deepseek-v4.1-flash']);
  process.env.BRAIN_FALLBACK_MODEL = 'anthropic/claude-haiku-5.5';
  assert.deepEqual(tierModels('brain'), ['anthropic/claude-haiku-5.5', null]);
  delete process.env.BRAIN_MODEL; delete process.env.BRAIN_FALLBACK_MODEL;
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

test('competitors are searched by what the company does, once the company step wrote it', () => {
  const digest = [
    '# Brain', '', '## Files (2)',
    '- Company [brain/COMPANY.md]: Rev-Box',
    '- Market [brain/MARKET.md] (2 sources): ## Overview Rev-Box is a system architecture firm for independent P&C insurance agencies. It connects CRMs and agency management systems.',
  ].join('\n');
  const about = gtmBrain.aboutFromDigest(digest, 'Rev-Box');
  assert.equal(about, 'a system architecture firm for independent P&C insurance agencies');
  assert.equal(gtmBrain.aboutFromDigest('- Market [brain/MARKET.md]: Acme helps sales teams forecast pipeline. More.', 'Acme'), 'a company that helps sales teams forecast pipeline');
  assert.equal(gtmBrain.aboutFromDigest('## Files (0)\n(none yet)', 'Rev-Box'), null);
  const q = gtmBrain.searchQueries('competitors', { company: 'Rev-Box', website: 'rev-box.com', about });
  assert.ok(q.every(x => x.includes('insurance agencies')));
  assert.match(q[0], /^Direct competitors of Rev-Box \(rev-box\.com\), a system architecture firm/);
  // No overview yet: the name searches; never the category's best-known names (GET-1734).
  assert.deepEqual(gtmBrain.searchQueries('competitors', { company: 'Rev-Box', website: 'rev-box.com' }), ['Rev-Box (rev-box.com) competitors and alternatives', 'Alternatives to Rev-Box (rev-box.com)']);
});

test('competitor results leave out the company\'s own pages and repeats', () => {
  const r = (url) => ({ url, title: url, text: '' });
  const got = gtmBrain.searchResults([r('https://www.rev-box.com/faq'), r('https://swoftops.com/'), r('https://swoftops.com'), r('https://blog.rev-box.com/x'), r('https://linchpininsurtech.com/')], 'rev-box.com', { ownSite: false });
  assert.deepEqual(got.map(x => x.url), ['https://swoftops.com/', 'https://linchpininsurtech.com/']);
  assert.equal(gtmBrain.searchResults([r('https://www.rev-box.com/faq')], 'rev-box.com').length, 1);
});
