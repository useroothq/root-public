// GET-1554: messaging and learning per segment x buyer. A writer gets the cell its leads sit in; lead
// feedback is counted per segment and its rules can name one.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { brainCellsText } from '../dist/brain/read.mjs';
import { segmentTally, leadRulePrompt } from '../dist/brain/learnLeads.mjs';
import { targetOf, applyChange } from '../dist/brain/markdown.mjs';
import { memDb } from './helpers/memDb.mjs';

const WS = 'ws1';
const persona = (title, fields) => { const t = targetOf({ section: 'personas', title }); return { id: `p-${title}`, workspace_id: WS, path: t.path, body: applyChange(t, '', { title, fields }) }; };
const db = () => memDb({ workspace_context_files: [
  { id: 'c', workspace_id: WS, path: 'brain/icp/core.md', body: '---\ntitle: ICP\n---\n\n# ICP\n\nMSPs.\n' },
  { id: 'm', workspace_id: WS, path: 'brain/icp/mid-market-20-80.md', body: '---\ntitle: Mid-market (20-80)\n---\n\n# Mid-market (20-80)\n\n## Why they buy\n\nA small sales team shares the accounts and history is split across inboxes.\n\n## Buyers\n\n- VP Sales / CRO\n' },
  { id: 'f', workspace_id: WS, path: 'brain/icp/founder-led-5-20.md', body: '---\ntitle: Founder-led (5-20)\n---\n\n# Founder-led (5-20)\n\n## Why they buy\n\nThe founder still sells and everything sits in their inbox.\n' },
  persona('VP Sales / CRO', { problems: ['Deals go quiet and nobody knows why'], how_they_buy: 'Wants proof on their own pipeline', words: ['forecast is a guess'] }),
  persona('Founder who still sells', { problems: ['Customer knowledge sits in my head'] }),
] });

test('a writer gets the cell its leads sit in: why that segment buys, that buyer\'s problems and words', async () => {
  const rows = [
    { name: 'Dana', segment: 'Mid-market (20-80)', found_as: 'VP Sales / CRO' },
    { name: 'Leo', segment: 'Founder-led (5-20)', found_as: 'Founder who still sells' },
    { name: 'Ann', segment: 'Mid-market (20-80)', found_as: 'VP Sales / CRO' },
  ];
  const t = await brainCellsText(db(), WS, rows);
  assert.match(t, /## Mid-market \(20-80\)\nA small sales team shares the accounts/);
  assert.match(t, /### VP Sales \/ CRO in Mid-market \(20-80\)\nTheir problems: Deals go quiet[\s\S]*How they buy: Wants proof[\s\S]*In their words: "forecast is a guess"/);
  assert.match(t, /## Founder-led \(5-20\)[\s\S]*### Founder who still sells in Founder-led/);
  assert.equal(t.match(/### VP Sales/g).length, 1, 'one cell per segment x buyer, however many leads');
});

test('rows with no segment or buyer get nothing extra, as before', async () => {
  assert.equal(await brainCellsText(db(), WS, [{ name: 'X' }, { name: 'Y', found_as: 'Asked titles' }]), null);
  assert.equal(await brainCellsText(db(), WS, []), null);
});

test('lead feedback is counted per segment, and a rule can name its segment', () => {
  const lead = (segment, name) => ({ name, row: { name, segment } });
  const kept = [lead('Mid-market (20-80)', 'A'), lead('Mid-market (20-80)', 'B'), lead('Founder-led (5-20)', 'C')];
  const dropped = [lead('Founder-led (5-20)', 'D'), lead('Founder-led (5-20)', 'E'), { name: 'F', row: { name: 'F' } }];
  assert.deepEqual(segmentTally(kept, dropped), [
    { segment: 'Founder-led (5-20)', kept: 1, dropped: 2 },
    { segment: 'Mid-market (20-80)', kept: 2, dropped: 0 },
  ]);
  const p = leadRulePrompt('MSPs.', kept, dropped);
  assert.match(p, /By segment of the profile: Founder-led \(5-20\): 1 kept, 2 dropped; Mid-market \(20-80\): 2 kept, 0 dropped\./);
  assert.match(p, /start it with that segment's name and a colon/);
  assert.doesNotMatch(leadRulePrompt('MSPs.', [{ name: 'A', row: { name: 'A' } }], []), /By segment/, 'no segments: unchanged');
});
