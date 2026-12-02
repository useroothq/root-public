// Intel in the agent's own words (GET-1147): every item lands under exactly one heading, what the
// model leaves out goes under "Everything else", and a new item makes the sections stale.
//
// Run: node --test packages/core/test/intelSections.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { intelItems, intelSectionsKey, buildIntelSectionsPrompt, parseIntelSections, LEFTOVER_TITLE } from '../dist/extraction/intelSections.mjs';

const items = intelItems({
  facts: [{ id: 'f1', category: 'goal', label: 'Series A in 2027', content: 'Expects a Series A in early 2027.' },
    { id: 'f2', category: 'relationship', label: 'Intro to two CROs', content: 'Offered two CRO intros.' }],
  ours: [{ id: 'c1', category: 'our_commitment', content: 'Send the metrics deck by Friday.' }],
  aboutUs: [{ id: 'u1', label: 'Onboarding feels fast', content: 'Said onboarding felt fast.' }],
});

test('every item has an id the sections can name: facts as they are, ours as o:, about us as a:', () => {
  assert.deepEqual(items.map(i => i.id), ['f1', 'f2', 'o:c1', 'a:u1']);
  const prompt = buildIntelSectionsPrompt({ name: 'Fernpoint Ventures', relationship: 'Investor', items });
  assert.match(prompt, /f2 \| relationship \| Intro to two CROs/);
  assert.match(prompt, /o:c1 \| we owe them \| Send the metrics deck/);
  assert.match(prompt, /\(to them: investor\)/);
});

test('the answer is kept as headings over known ids; a duplicate stays first, the rest goes under Everything else', () => {
  const ids = items.map(i => i.id);
  const out = parseIntelSections('{"sections":[{"title":"Fundraising plans","ids":["f1","nope"]},{"title":"Intros","ids":["f2","f1"]},{"title":"Empty","ids":[]}]}', ids);
  assert.deepEqual(out, [
    { title: 'Fundraising plans', ids: ['f1'] },
    { title: 'Intros', ids: ['f2'] },
    { title: LEFTOVER_TITLE, ids: ['o:c1', 'a:u1'] },
  ]);
  assert.equal(parseIntelSections('not json', ids), null);
  assert.equal(parseIntelSections('{"sections":[{"title":"x","ids":["zzz"]}]}', ids), null);
});

test('a new item makes the kept sections stale; the same items in another order do not', () => {
  const key = intelSectionsKey(items);
  assert.equal(intelSectionsKey([...items].reverse()), key);
  assert.notEqual(intelSectionsKey([...items, { id: 'f3', text: 'x' }]), key);
});
