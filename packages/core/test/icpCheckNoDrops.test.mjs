// GET-1558: the ICP check never drops a lead silently. A model that answers a batch with nothing (Jev
// Router did, for 25 LinkedIn commenters) gets the lead asked again on the fallback model, and anyone
// still unanswered is counted on the step's line.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runDataStep, ICP_BATCH } from '../dist/services/dataSteps.mjs';
import { memDb } from './helpers/memDb.mjs';

const WS = 'ws1';
const db = () => memDb({ companies: [], contacts: [], workspace_context_files: [{ id: 'c', workspace_id: WS, path: 'brain/icp/core.md', body: '---\ntitle: ICP\n---\n\n# ICP\n\nGTM agencies.\n' }] });
const rows = Array.from({ length: 23 }, (_, i) => ({ name: `Lead ${i + 1}`, headline: 'Founder, GTM agency' }));
const lines = (p) => [...p.matchAll(/^(\d+)\. /gm)].map((m) => Number(m[1]));

test('a batch answered with nothing is asked again, in batches of 10', async () => {
  let calls = 0;
  const ask = async (p) => { calls++; if (calls === 1) return ''; return JSON.stringify(lines(p).map((n) => ({ n, fits: true, line: 'GTM agency founder' }))); };
  const r = await runDataStep({ id: 'check', type: 'icp_check', config: {} }, { supabase: db(), workspaceId: WS, ctx: {}, env: {}, ask, extraVars: { 'rows.last': JSON.stringify(rows) } });
  assert.equal(ICP_BATCH, 10);
  assert.equal(r.rows.length, 23, 'every lead judged, the empty batch included');
  assert.equal(calls, 4, '3 batches, then the empty one again');
  assert.doesNotMatch(r.detail, /couldn't be checked/);
});

test('a lead no model answers is counted, never silently gone', async () => {
  // Every model leaves out Lead 2, whatever number the batch gives it.
  const ask = async (p) => JSON.stringify([...p.matchAll(/^(\d+)\. name: (Lead \d+)/gm)].filter((m) => m[2] !== 'Lead 2').map((m) => ({ n: Number(m[1]), fits: false, line: 'Not an agency' })));
  const r = await runDataStep({ id: 'check', type: 'icp_check', config: {} }, { supabase: db(), workspaceId: WS, ctx: {}, env: {}, ask, extraVars: { 'rows.last': JSON.stringify(rows.slice(0, 5)) } });
  assert.match(r.detail, /0 fit the ICP, 4 didn't, 1 couldn't be checked/);
});
