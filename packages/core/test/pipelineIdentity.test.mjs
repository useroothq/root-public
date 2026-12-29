// Pipeline identity: which pipeline is "the pipeline", and how a deal learns which one it is in.
// Pure tests of the picker and the stage index, the two definitions every reader relies on.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pickPrimaryPipeline, primaryPipelineRef, resolvePrimaryPipeline, buildStageIndex, hubspotPipelineToCrm } from '../dist/integrations/crm/index.js';

// An invented portal shape: primary is `default` but NOT first by display order once
// the list is re-sorted, names carry stray whitespace, and two pipelines share a displayOrder.
const raw = [
  { id: '815000004',  label: 'Enterprise Pipeline', displayOrder: 2, stages: [{ id: 'ent-1', label: 'Inbound/Lead', displayOrder: 0, metadata: { probability: '0.2' } }] },
  { id: 'default',    label: ' Main Pipeline',      displayOrder: 0, stages: [
    { id: 'sp-1', label: 'Walkthrough Set', displayOrder: 1, metadata: { probability: '0.3', isClosed: 'false' } },
    { id: 'sp-won', label: 'Closed Won', displayOrder: 7, metadata: { probability: '1.0', isClosed: 'true' } },
  ] },
  { id: '1290000071', label: 'Expansion pipeline ', displayOrder: 3, stages: [{ id: 'exp-won', label: 'Won', displayOrder: 2, metadata: { probability: '0.9' } }] },
];
const pipelines = raw.map(hubspotPipelineToCrm);

test('pickPrimaryPipeline: HubSpot picks `default` wherever it sits in the list', () => {
  assert.equal(pickPrimaryPipeline('hubspot', pipelines)?.id, 'default');
  assert.equal(primaryPipelineRef('hubspot', pipelines), 'default');
});

test('pickPrimaryPipeline: without a `default`, HubSpot falls back to the first; other providers always take the first', () => {
  const noDefault = pipelines.filter(p => p.id !== 'default');
  assert.equal(pickPrimaryPipeline('hubspot', noDefault)?.id, '815000004');
  assert.equal(pickPrimaryPipeline('pipedrive', pipelines)?.id, '815000004');
  assert.equal(pickPrimaryPipeline('pipedrive', [])?.id, undefined);
  assert.equal(primaryPipelineRef('pipedrive', []), null);
});

// GET-1828: every HubSpot portal has a `default` pipeline, even one whose team sells somewhere
// else. Recording an empty `default` as primary scoped the funnel to a pipeline with no deals.
test('pickPrimaryPipeline: a marked primary with no deals gives way to the pipeline with the most', () => {
  const counts = new Map([['default', 0], ['815000004', 12], ['1290000071', 40]]);
  assert.equal(pickPrimaryPipeline('hubspot', pipelines, counts)?.id, '1290000071');
  assert.equal(primaryPipelineRef('hubspot', pipelines, counts), '1290000071');
});

test('pickPrimaryPipeline: the marker holds when it has deals, when its count is unknown, or when no pipeline has any', () => {
  assert.equal(pickPrimaryPipeline('hubspot', pipelines, new Map([['default', 1], ['1290000071', 40]]))?.id, 'default');
  assert.equal(pickPrimaryPipeline('hubspot', pipelines, new Map([['1290000071', 40]]))?.id, 'default');
  assert.equal(pickPrimaryPipeline('hubspot', pipelines, new Map([['default', 0], ['815000004', 0]]))?.id, 'default');
  assert.equal(pickPrimaryPipeline('hubspot', pipelines, null)?.id, 'default');
});

test('pickPrimaryPipeline: a tie goes to the pipeline first in display order', () => {
  const counts = new Map([['default', 0], ['815000004', 7], ['1290000071', 7]]);
  assert.equal(pickPrimaryPipeline('hubspot', pipelines, counts)?.id, '815000004');
});

test('resolvePrimaryPipeline: counts only when the marked primary is empty, and fails soft to the marker', async () => {
  const asked = [];
  const has = async (_t, id) => { asked.push(id); return id === 'default' ? 3 : 50; };
  assert.equal((await resolvePrimaryPipeline('hubspot', pipelines, 'tok', has))?.id, 'default');
  assert.deepEqual(asked, ['default'], 'a primary with deals needs one count, not one per pipeline');

  const empty = async (_t, id) => ({ default: 0, '815000004': 9, '1290000071': 2 })[id];
  assert.equal((await resolvePrimaryPipeline('hubspot', pipelines, 'tok', empty))?.id, '815000004');

  const unknown = async () => null;
  assert.equal((await resolvePrimaryPipeline('hubspot', pipelines, 'tok', unknown))?.id, 'default');
  const broken = async () => { throw new Error('403'); };
  assert.equal((await resolvePrimaryPipeline('hubspot', pipelines, 'tok', broken))?.id, 'default');

  let called = false;
  const never = async () => { called = true; return 0; };
  assert.equal((await resolvePrimaryPipeline('pipedrive', pipelines, 'tok', never))?.id, '815000004');
  assert.equal(called, false, 'only HubSpot has a marker that can point at an empty pipeline');
});

test('buildStageIndex: a stage id resolves to its pipeline id, not just its label', () => {
  const index = buildStageIndex(pipelines);
  assert.equal(index.get('sp-1')?.pipelineId, 'default');
  assert.equal(index.get('ent-1')?.pipelineId, '815000004');
  assert.equal(index.get('exp-won')?.pipelineId, '1290000071');
  // The name still comes through, whitespace and all: readers must key on the id.
  assert.equal(index.get('exp-won')?.pipelineName, 'Expansion pipeline ');
});

test('buildStageIndex: a Won stage with no closed flag is NOT won by the provider verdict (the live Expansion pipeline shape)', () => {
  const index = buildStageIndex(pipelines);
  assert.equal(index.get('exp-won')?.isWon, false);
  assert.equal(index.get('sp-won')?.isWon, true);
});

test('a sending host is not a company you sell to; a company root, a two-part TLD root and www are (GET-1751)', async () => {
  const { isSendingHost } = await import('../dist/utils/identity.js');
  assert.equal(isSendingHost('calendar.luma-mail.com'), true);
  assert.equal(isSendingHost('notifications.harborline.example'), true);
  assert.equal(isSendingHost('mail.fernpoint.co.uk'), true);
  assert.equal(isSendingHost('harborline.example'), false);
  assert.equal(isSendingHost('mail.co.uk'), false);
  assert.equal(isSendingHost('www.harborline.example'), false);
  assert.equal(isSendingHost('eu.harborline.example'), false);
  assert.equal(isSendingHost(null), false);
});
