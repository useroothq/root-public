// Who a stakeholder signal named (GET-944, lib/signalResearch.mjs): one web search, one model
// pick, read strictly. The search and the model are faked.
//
// Run: cd apps/api && node --test tests/signalResearch.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { researchQuery, pickRequest, parsePick, makeSignalResearch, RESEARCH_FEATURE } from '../src/lib/signalResearch.mjs';

const firing = {
  accountName: 'Acme',
  trigger: { kind: 'stakeholder_identified', role: 'decision_maker', domain: 'acme.test', text: 'CEO has a say in the decision (name not yet known)', quote: 'Our CEO signs off' },
};
const results = [
  { title: 'Acme leadership', url: 'https://acme.test/team', text: 'Dana Whitfield is the CEO and co-founder of Acme.' },
  { title: 'Other Acme', url: 'https://other.test', text: 'Jo Bloggs, CEO of Acme Plumbing.' },
];

test('the search asks for the role as the call said it, at the company and its domain', () => {
  // Only the title leaves for the search engine, never the call's own words.
  assert.equal(researchQuery(firing), 'CEO at Acme (acme.test)');
  assert.equal(researchQuery({ accountName: 'Acme', trigger: { text: 'Sign-off sits with the VP of Finance and legal' } }), 'vp of finance at Acme');
  assert.equal(researchQuery({ accountName: 'Acme', trigger: { role: 'economic_buyer', text: 'the money person decides, worried about the outage' } }), 'budget holder at Acme');
});

test('the model sees the company, what was said and the numbered results', () => {
  const req = pickRequest(firing, results);
  assert.match(req, /Company: Acme \(acme.test\)/);
  assert.match(req, /\("Our CEO signs off"\)/);
  assert.match(req, /\[2\] Other Acme https:\/\/other.test/);
});

test('a pick needs a name, a real source and at least medium confidence', () => {
  assert.deepEqual(parsePick('{"name":"Dana Whitfield","title":"CEO","source":1,"confidence":"high"}', results),
    { name: 'Dana Whitfield', title: 'CEO', source_url: 'https://acme.test/team', source_title: 'Acme leadership', confidence: 'high' });
  assert.equal(parsePick('{"name":"Dana Whitfield","source":1,"confidence":"low"}', results), null);
  assert.equal(parsePick('{"name":"Dana Whitfield","source":9,"confidence":"high"}', results), null, 'a source that is not a result');
  assert.equal(parsePick('{"name":null,"source":null,"confidence":"low"}', results), null);
  assert.equal(parsePick('not json', results), null);
  assert.equal(parsePick('```json\n{"name":"Ann Bloggs","source":2,"confidence":"medium"}\n```', results).source_url, 'https://other.test');
  assert.equal(parsePick('{"name":"Dana","source":1,"confidence":"high"}', results), null, 'a first name alone is not a person');
});

test('the hook: no key or no results is null; else one metered model call', async () => {
  const usage = [];
  const llm = {
    createMessage: async (req) => { assert.equal(req.feature, RESEARCH_FEATURE); return { model: 'm', usage: {}, text: '{"name":"Dana Whitfield","title":"CEO","source":1,"confidence":"high"}' }; },
    messageText: (r) => r.text,
  };
  const over = { llm, usage: { trackLlmUsage: (_s, row) => usage.push(row) } };
  assert.equal(await makeSignalResearch({ ...over, apiKey: '' })(null, 'ws', { firing }), null);
  assert.equal(await makeSignalResearch({ ...over, apiKey: 'k', search: async () => [] })(null, 'ws', { firing }), null);
  const queries = [];
  const out = await makeSignalResearch({ ...over, apiKey: 'k', search: async (q) => { queries.push(q); return results; } })(null, 'ws', { firing });
  assert.equal(out.name, 'Dana Whitfield');
  assert.equal(queries.length, 1);
  assert.deepEqual(usage.map((u) => u.feature), [RESEARCH_FEATURE]);
});
