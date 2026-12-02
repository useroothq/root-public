// A teammate's Intel (GET-1159). Their calls with us are internal: the internal summary files tasks
// and a memory summary, never facts, so the record holds only system fields and action items, and
// the page read "Intel 0". Their Intel is the memory summary and what was said about them (memory
// mentions linked to them), never a system field, never a task, never a mention of someone else.
//
// Run: cd apps/api && node --test tests/teammateIntel.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { teammateMentionFacts, summaryFrom, intelFacts } from '../src/lib/intelSections.mjs';

const ME = '11111111-1111-4111-8111-111111111111';

test('what was said about them becomes their Intel items; mentions of others and empty ones do not', () => {
  const rows = [
    { id: 'a', resolved_entity_id: ME, why: 'Visa renewal due in March.', quote: 'my visa is up in March', speaker: 'Theo Marsh', said_at: '2026-11-01T10:00:00Z' },
    { id: 'b', resolved_entity_id: ME, why: null, quote: 'moving to Lisbon in spring', speaker: 'Ren Ashby', speaker_uncertain: true },
    { id: 'c', resolved_entity_id: 'someone-else', why: 'Their fund closes in May.' },
    { id: 'd', resolved_entity_id: ME, why: '', quote: '' },
  ];
  const facts = teammateMentionFacts(rows, ME);
  assert.deepEqual(facts.map(f => [f.id, f.content]), [['m:a', 'Visa renewal due in March.'], ['m:b', 'moving to Lisbon in spring']]);
  assert.equal(facts[1].metadata.speaker, null, 'an uncertain speaker is not named');
  assert.equal(intelFacts(facts).length, 2, 'the page filter keeps them');
});

test('the memory summary reads as text, in any of its stored shapes', () => {
  assert.deepEqual(summaryFrom({ value: 'Co-founder; runs product.', computed_at: 't' }), { text: 'Co-founder; runs product.', at: 't' });
  assert.equal(summaryFrom({ value: { summary: 'Runs product.' } }).text, 'Runs product.');
  assert.equal(summaryFrom({ value: '  ' }), null);
  assert.equal(summaryFrom(null), null);
});
