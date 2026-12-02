// The ICP check runs on Jev when it is set up (GET-1546): two typed questions per lead, the line a
// person reads built from the answers, and a lead Jev can't answer falls back to the model check.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runDataStep, jevVerdict, jevIcpState, JEV_ICP_QUESTIONS } from '../dist/services/dataSteps.mjs';
import { JEV_URL } from '../dist/llm/jev.mjs';
import { memDb } from './helpers/memDb.mjs';

const WS = 'ws1';
const ICP = { id: 'icp', workspace_id: WS, path: 'brain/icp/core.md', body: '---\ntitle: ICP\n---\n\n# ICP\n\nManaged IT service providers, 5 to 80 employees, US or Canada.\n' };
const db = () => memDb({ data_credit_usage: [], workspace_context_files: [ICP], companies: [], contacts: [] });
const ENV = { EXA_API_KEY: 'e', BLITZ_API_KEY: 'b', TYPESAFE_API_KEY: 'ts-test' };
const ok = (body) => ({ ok: true, status: 200, text: async () => JSON.stringify(body) });
const answer = (fit, reason = 'fits', p = 0.9) => ({ model: 'jev-1.14.0', usage: { input_tokens: 800, output_tokens: 2 }, answers: {
  fit: { type: 'choice', choice: fit, confidence: p, probabilities: { fit: fit === 'fit' ? p : 1 - p, not_fit: fit === 'fit' ? 1 - p : p } },
  reason: { type: 'choice', choice: reason, confidence: 0.8, probabilities: {} } } });

test('a fit reads from the row\'s own facts; a misfit names the reason; both carry the probability', () => {
  const row = { name: 'Harborline', market: 'managed IT service provider in the US', brain_signal: 'New funding' };
  assert.deepEqual(jevVerdict(row, answer('fit', 'fits', 0.88).answers), { fits: true, score: 88, line: 'Fits (88%): managed IT service provider in the US, New funding' });
  assert.deepEqual(jevVerdict({ name: 'Bigco' }, answer('not_fit', 'size', 0.91).answers), { fits: false, score: 9, line: 'Not a fit: headcount outside the ICP range (91%)' });
  const person = { name: 'Ada', title: 'CEO', company: 'Harborline' };
  assert.match(jevVerdict(person, answer('fit').answers).line, /CEO at Harborline/);
  assert.equal(jevVerdict(person, {}), null, 'no answer: no verdict, so the model check takes it');
});

test('Jev reads the ICP and the lead\'s own facts, never an earlier verdict', () => {
  const s = jevIcpState('the ICP', { name: 'Harborline', domain: 'harborline.example', why_it_fits: 'old', fits: true, employees: 24, empty: '' });
  assert.equal(s.ideal_customer_profile, 'the ICP');
  assert.deepEqual(s.candidate, { name: 'Harborline', domain: 'harborline.example', employees: 24 });
  assert.deepEqual(Object.keys(JEV_ICP_QUESTIONS), ['fit', 'reason']);
  assert.equal(JEV_ICP_QUESTIONS.fit.type, 'choice');
});

test('with the key set, each lead goes to Jev; one Jev fails on goes to the model check, in order', async () => {
  const calls = [];
  const fetch = async (url, init) => {
    const body = JSON.parse(init.body); calls.push({ url, body, auth: init.headers.authorization });
    if (url !== JEV_URL) return ok({});
    const name = body.state.candidate.name;
    if (name === 'Broken') return { ok: false, status: 503, text: async () => '{"detail":"down"}' };
    return ok(name === 'Bigco' ? answer('not_fit', 'size', 0.95) : answer('fit', 'fits', 0.9));
  };
  const asked = [];
  const ask = async (prompt) => { asked.push(prompt); return JSON.stringify([{ n: 1, fits: true, line: 'An MSP in Ohio' }]); };
  const rows = [{ name: 'Harborline', market: 'MSP in the US' }, { name: 'Bigco' }, { name: 'Broken' }];
  const r = await runDataStep({ id: 'check', type: 'icp_check', config: { model: 'claude-opus-4-8' } },
    { supabase: db(), workspaceId: WS, ctx: {}, env: ENV, fetch, ask, extraVars: { 'rows.last': JSON.stringify(rows) } });
  const jevCalls = calls.filter((c) => c.url === JEV_URL);
  assert.equal(jevCalls.length, 3);
  assert.equal(jevCalls[0].auth, 'Bearer ts-test');
  assert.equal(jevCalls[0].body.model, 'jev-latest');
  assert.deepEqual(Object.keys(jevCalls[0].body.questions), ['fit', 'reason']);
  assert.equal(asked.length, 1, 'only the lead Jev failed on went to the model');
  assert.match(asked[0], /Broken/);
  assert.doesNotMatch(asked[0], /Harborline|Bigco/);
  assert.deepEqual(r.rows.map((x) => x.name), ['Harborline', 'Broken'], 'input order kept, the misfit dropped');
  assert.equal(r.rows[0].fit_score, 90);
  assert.equal(r.rows[0].why_it_fits, 'Fits (90%): MSP in the US');
  assert.equal(r.excluded[0].why, 'Not a fit: headcount outside the ICP range (95%)');
});

test('without the key, the check is written by a model, as before', async () => {
  const fetch = async () => { throw new Error('no outside call expected'); };
  const ask = async () => JSON.stringify([{ n: 1, fits: false, line: 'Too big' }]);
  const r = await runDataStep({ id: 'check', type: 'icp_check', config: {} },
    { supabase: db(), workspaceId: WS, ctx: {}, env: { EXA_API_KEY: 'e' }, fetch, ask, extraVars: { 'rows.last': JSON.stringify([{ name: 'Bigco' }]) } });
  assert.equal(r.rows.length, 0);
  assert.equal(r.excluded[0].why, 'Not a fit: Too big');
});
