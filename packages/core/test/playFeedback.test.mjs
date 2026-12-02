// GET-1568: a Play's ICP check learns from that Play's own thumbs, from its next run.
// GET-1569: a lesson that holds in one segment is suggested into that segment's file.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runDataStep, playExamples, icpPrompt } from '../dist/services/dataSteps.mjs';
import { leadProposals } from '../dist/brain/learnLeads.mjs';
import { memDb } from './helpers/memDb.mjs';

const WS = 'ws1';
const verdict = (play, who, v, row, note = null) => ({ decision_id: `lead:${play}:${who}`, workspace_id: WS, category: 'lead_feedback', verdict: v, verdict_note: note, payload: { row }, updated_at: '2026-11-24T10:00:00Z' });
const db = () => memDb({ companies: [], contacts: [],
  workspace_context_files: [{ id: 'c', workspace_id: WS, path: 'brain/icp/core.md', body: '---\ntitle: ICP\n---\n\n# ICP\n\nGTM agencies and MSPs.\n' }],
  ri_decisions: [
    verdict('p1', 'a', 'accepted', { name: 'Ada', title: 'Founder', company: 'Harborline Outbound' }),
    verdict('p1', 'b', 'rejected', { name: 'Ben', title: 'Fractional GTM consultant', company: 'Self-employed' }, 'freelancers are not buyers'),
    verdict('p2', 'c', 'rejected', { name: 'Cal', title: 'VP Sales', company: 'Fernpoint' }, 'news play noise'),
  ] });

test('a Play reads only its own judged leads, with the reason given', async () => {
  const ex = await playExamples(db(), WS, 'p1');
  assert.deepEqual(ex.kept, ['Ada | Founder | Harborline Outbound']);
  assert.deepEqual(ex.dropped, ['Ben | Fractional GTM consultant | Self-employed (why not: "freelancers are not buyers")']);
  assert.deepEqual(await playExamples(db(), WS, null), { kept: [], dropped: [] });
});

test('the check is shown them, and judges like them from the next run', async () => {
  let prompt = '';
  await runDataStep({ id: 'check', type: 'icp_check', config: {} }, { supabase: db(), workspaceId: WS, ctx: {}, env: {}, playId: 'p1',
    ask: async (p) => { prompt = p; return '[{"n":1,"fits":false,"line":"Freelancer"}]'; }, extraVars: { 'rows.last': JSON.stringify([{ name: 'Dee', headline: 'Fractional RevOps' }]) } });
  assert.match(prompt, /already judged leads from this same Play/);
  assert.match(prompt, /Kept:\n- Ada \| Founder/);
  assert.match(prompt, /freelancers are not buyers/);
  assert.doesNotMatch(prompt, /news play noise/, 'another Play\'s thumbs stay there');
  assert.doesNotMatch(icpPrompt('ICP', [{ name: 'X' }]), /already judged/, 'no thumbs yet: unchanged');
});

test('a rule that names a segment goes to that segment\'s file; the rest to the core ICP', () => {
  const lead = (name, segment) => ({ name, row: { name, segment } });
  const kept = Array.from({ length: 6 }, (_, i) => lead(`K${i}`, 'Founder-led (5-20)'));
  const dropped = Array.from({ length: 6 }, (_, i) => lead(`D${i}`, i < 4 ? 'Founder-led (5-20)' : 'Mid-market (20-80)'));
  const rules = [
    { kind: 'leave_out', rule: 'Founder-led (5-20): agencies under 5 people', kept: new Set(), dropped: new Set([0, 1, 2]) },
    { kind: 'leave_out', rule: 'Fractional consultants', kept: new Set(), dropped: new Set([3, 4, 5]) },
  ];
  const segments = [{ title: 'Founder-led (5-20)', path: 'brain/icp/founder-led-5-20.md' }, { title: 'Mid-market (20-80)', path: 'brain/icp/mid-market-20-80.md' }];
  const out = leadProposals({ kept, dropped, rules, segments });
  const seg = out.find((p) => p.path === 'brain/icp/founder-led-5-20.md');
  const core = out.find((p) => p.path !== 'brain/icp/founder-led-5-20.md');
  assert.ok(seg && core, JSON.stringify(out.map((p) => p.path)));
  assert.match(seg.body, /Leave out: agencies under 5 people/);
  assert.doesNotMatch(seg.body, /Fractional/);
  assert.match(seg.body, /in Founder-led \(5-20\): 6 kept, 4 dropped/);
  assert.match(core.body, /Leave out: Fractional consultants/);
  assert.doesNotMatch(core.body, /agencies under 5/);
  assert.ok(!out.some((p) => p.path === 'brain/icp/mid-market-20-80.md'), 'a segment with no rule of its own gets nothing');
});
