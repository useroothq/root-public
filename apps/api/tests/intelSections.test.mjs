// The personal page's Intel headings (GET-1147): the items come from the page's own facts, the
// sections are written from them and kept, and nothing is asked when there is nothing to group.
//
// Run: cd apps/api && node --test tests/intelSections.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { intelFacts, itemsFor, writeSections } from '../src/lib/intelSections.mjs';

const notes = [
  { id: 'f1', category: 'goal', label: 'Series A', content: 'Series A in 2027.' },
  { id: 'd1', category: 'general', content: 'Meeting notes', metadata: { doc_type: 'meeting_notes' } },
  { id: 'x1', category: 'general', content: 'Linked', metadata: { flag: 'speaker_name_link' } },
  { id: 'n1', category: 'general', content: 'hidden', intel: false },
];

test("the items are the Intel tab's own facts plus what we owe them and what they said about us", () => {
  assert.deepEqual(intelFacts(notes).map(n => n.id), ['f1']);
  const items = itemsFor(notes, { ours: [{ id: 'c1', category: 'our_commitment', content: 'Send the deck.' }], about_us: [] });
  assert.deepEqual(items.map(i => i.id), ['f1', 'o:c1']);
});

test('the sections are written and kept with what they were written from', async () => {
  const kept = [];
  const items = itemsFor(notes, null);
  const out = await writeSections({}, 'ws', 'e1', { name: 'Fernpoint', relationship: { label: 'Investor' }, items }, {
    ask: async (prompt) => { assert.match(prompt, /Fernpoint/); return '{"sections":[{"title":"Fundraising","ids":["f1"]}]}'; },
    save: async (_db, ws, entity, row) => { kept.push({ ws, entity, ...row }); },
  });
  assert.deepEqual(out.sections, [{ title: 'Fundraising', ids: ['f1'] }]);
  assert.equal(kept[0].entity, 'e1');
  assert.ok(kept[0].key);
});

test('nothing to group asks nothing', async () => {
  const out = await writeSections({}, 'ws', 'e1', { name: 'x', items: [] }, { ask: async () => { throw new Error('asked'); } });
  assert.equal(out, null);
});
