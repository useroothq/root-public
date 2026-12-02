// How to build a Play (GET-1480): every recipe an agent copies passes the checks a create runs, so a
// recipe is never refused; and the server refuses the Plays the guide warns against.
import { test } from 'node:test';
import assert from 'node:assert/strict';

const { PLAY_RECIPES, playGuideText } = await import('../src/lib/playGuide.mjs');
const { stepsIn, triggerIn } = await import('../src/routes/v2/workflows.mjs');
const { customRefusal } = await import('../src/routes/v2/revPlays.mjs');
const { checkFlow } = await import('../src/lib/flows.mjs');
const { loadPlaybooks } = await import('../src/lib/workflowPlaybooks.mjs');

test('every recipe passes the create checks; every playbook it names exists', () => {
  const books = new Set(loadPlaybooks().map((p) => p.slug));
  for (const r of PLAY_RECIPES) {
    assert.ok(r.description && r.ask, `${r.slug} says what it does and what to ask`);
    if (r.playbook) { assert.ok(books.has(r.playbook), `${r.slug}: playbook ${r.playbook} exists`); continue; }
    const trig = triggerIn(r.trigger);
    assert.ok(trig, `${r.slug}: trigger`);
    const steps = stepsIn(r.steps);
    assert.equal(customRefusal({ when: trig.when, steps }, { slack: true }), null, `${r.slug}: not refused`);
    const flow = checkFlow({ when: trig.when, steps, trigger_config: trig.trigger_config });
    assert.equal(flow.ok, true, `${r.slug}: ${flow.message ?? flow.error ?? ''}`);
  }
});

test('refused: outside rows with no ICP check, a paid search on every call, data with nowhere to go', () => {
  const engagers = [{ id: 'a', type: 'linkedin_engagers', config: { posts: ['https://www.linkedin.com/posts/x'] } }];
  assert.equal(customRefusal({ when: 'clock', steps: [...engagers, { id: 's', type: 'save_rows', config: { table: 'Leads' } }] }, { slack: true }).body.error, 'icp_check_required');
  const signals = [{ id: 'a', type: 'company_signals', config: { signal: 'raised a round' } }, { id: 's', type: 'save_rows', config: { table: 'X' } }];
  assert.equal(customRefusal({ when: 'call_ended', steps: signals }, { slack: true }).body.error, 'data_source_needs_schedule');
  assert.equal(customRefusal({ when: 'clock', steps: [signals[0], { id: 'b', type: 'agent', config: { prompt: 'x' } }] }, { slack: true }).body.error, 'needs_delivery');
});

test('the guide names the rules and every recipe', () => {
  const t = playGuideText();
  assert.match(t, /icp_check after any step that brings in people or companies/);
  assert.match(t, /Never rebuild what already runs/);
  for (const r of PLAY_RECIPES) assert.ok(t.includes(r.slug), r.slug);
});
