// A draft is written in the workspace's own voice (GET-1513).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { memorySpec } from '../dist/services/workflowMemory.mjs';
import { memoryBrainSections, brainVoiceText, WORKFLOW_BRAIN_SECTIONS, READABLE_BRAIN_SECTIONS } from '../dist/brain/workflow.mjs';

test('a memory step may read any Brain section, not just objections', () => {
  // Before GET-1513 everything but objections was dropped silently.
  assert.deepEqual(memorySpec({ brain: ['voice', 'pillars'] }).brain, ['voice', 'pillars']);
  assert.deepEqual(memorySpec({ brain: 'personas' }).brain, ['personas']);
  assert.deepEqual(memorySpec({ brain: ['objections'] }).brain, ['objections']);
  // Still filtered: a section that does not exist is not a section.
  assert.equal(memorySpec({ brain: ['not_a_section'] }).brain, undefined);
  // And the reader agrees with the cleaner, which is the bug that made the drop silent.
  assert.deepEqual(memoryBrainSections(memorySpec({ brain: ['voice', 'pillars'] })), ['voice', 'pillars']);
});

test('reading the Brain is wide, writing it stays one section', () => {
  // A Play may keep objection answers current; it must never rewrite the Voice someone wrote.
  assert.deepEqual(WORKFLOW_BRAIN_SECTIONS, ['objections']);
  for (const k of ['voice', 'pillars', 'personas', 'competitors', 'objections']) {
    assert.ok(READABLE_BRAIN_SECTIONS.includes(k), `${k} should be readable`);
  }
  assert.ok(READABLE_BRAIN_SECTIONS.length > WORKFLOW_BRAIN_SECTIONS.length);
});

test('a workspace with no Voice written drafts exactly as before', async () => {
  // Empty is not failure: the draft must go out unchanged, never stopped and never apologising.
  const noBrain = { from() { throw new Error('no brain tables'); } };
  assert.equal(await brainVoiceText(noBrain, 'ws'), null);
});
