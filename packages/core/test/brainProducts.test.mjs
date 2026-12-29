// The GTM Brain's products folder (GET-1592): what we sell, one file per offering, one `### ` block
// per capability with what it solves (links to pillars), its outcome, its proof and the shipped
// feature. A pillar links back to the capability that answers it, so a message reads pain →
// capability → outcome.
//
// Run: pnpm --filter @useroothq/core build && node --test packages/core/test/brainProducts.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FOLDERS, FOLDER_KEYS, folderOf, folderKeyOf, kindOfPath, readFile, targetOf, applyChange, brainMap, capabilitiesOf,
  relatedLinks, SETUP_STEPS, parseStepAnswer, writeFile, propose, decideProposal, getFile, listFolders } from '../dist/brain/index.mjs';
import { memDb } from './helpers/memDb.mjs';

const PRODUCT = 'brain/products/lumen-pulse.md';
const PILLAR = 'brain/pillars/stale-pipeline.md';
const AT = new Date('2026-11-26T10:00:00Z');

const productText = `---
section: products
title: Lumen Pulse
status: hypothesis
updated: 2026-11-26
---

# Lumen Pulse

The pipeline view Harborline's sales team opens every Monday.

## Use cases

- Weekly pipeline review (research: lumen.example/pulse, Nov 26 2026)
- Forecast call prep

## Capabilities

### Live pipeline review

Every open deal with what changed since last week.

- **Solves:** [Stale pipeline](../pillars/stale-pipeline.md); [Forecast guesswork](../pillars/forecast-guesswork.md)
- **Outcome:** Reviews take 20 minutes, not an afternoon
- **Proof:** Fernpoint cut review time in half; Harborline runs it weekly
- **Feature:** Pulse board

### Deal risk alerts

- **Outcome:** Slipping deals are caught a week earlier
`;

const pillarText = `---
section: pillars
title: Stale pipeline
status: hypothesis
updated: 2026-11-26
---

# Stale pipeline

## Pain

Pipeline reviews run on CRM fields that went stale a month ago

## Value proposition

A pipeline that updates itself from calls and email

## Capability

[Live pipeline review](../products/lumen-pulse.md)

## Outcome

Reviews take 20 minutes, not an afternoon
`;

test('products is a built-in folder, after icp and personas, before pillars', () => {
  assert.deepEqual(FOLDER_KEYS, ['icp', 'personas', 'products', 'pillars', 'competitors', 'objections', 'pain-points', 'product-feedback', 'customer-language', 'signals', 'reports', 'domains', 'motions', 'skills']);
  assert.deepEqual(FOLDERS.map(f => f.key), FOLDER_KEYS);
  assert.equal(folderOf('products').label, 'Products');
  assert.match(folderOf('Products').about, /capabilit/);
  assert.equal(folderKeyOf(PRODUCT), 'products');
  assert.equal(kindOfPath(PRODUCT), 'product');
  const t = targetOf({ section: 'products', title: 'Lumen Pulse' });
  assert.equal(t.path, PRODUCT);
  assert.equal(t.kind, 'product');
  // The map lists products between personas and pillars.
  const map = brainMap([{ path: 'brain/personas/revops-lead.md', title: 'RevOps lead' }, { path: PILLAR, title: 'Stale pipeline' }, { path: PRODUCT, title: 'Lumen Pulse' }]);
  const lines = map.split('\n');
  assert.equal(lines.length, 3);
  assert.match(lines[1], /\(products\/\) → \[Lumen Pulse\]\(products\/lumen-pulse\.md\)/);
});

test('a products file parses: its use cases, and one block per capability with Solves, Outcome, Proof and Feature', () => {
  const f = readFile(PRODUCT, productText);
  assert.equal(f.kind, 'product');
  assert.equal(f.title, 'Lumen Pulse');
  assert.deepEqual(f.fields.use_cases, ['Weekly pipeline review', 'Forecast call prep']);
  assert.equal(f.blocks.length, 2);
  const [live, risk] = f.blocks;
  assert.equal(live.title, 'Live pipeline review');
  assert.equal(live.text, 'Every open deal with what changed since last week.');
  assert.deepEqual(live.fields.solves, ['[Stale pipeline](../pillars/stale-pipeline.md)', '[Forecast guesswork](../pillars/forecast-guesswork.md)']);
  assert.equal(live.fields.outcome, 'Reviews take 20 minutes, not an afternoon');
  assert.deepEqual(live.fields.proof, ['Fernpoint cut review time in half', 'Harborline runs it weekly']);
  assert.equal(live.fields.feature, 'Pulse board');
  assert.deepEqual(risk.fields, { outcome: 'Slipping deals are caught a week earlier' });
  // The Solves links are the file's links, so they are backlinks on the pillars.
  assert.deepEqual(f.links.map(l => l.path), [PILLAR, 'brain/pillars/forecast-guesswork.md']);
  // The capabilities with the pillars each one answers, resolved to paths.
  const caps = capabilitiesOf(f);
  assert.equal(caps.length, 2);
  assert.deepEqual(caps[0], { path: PRODUCT, product: 'Lumen Pulse', title: 'Live pipeline review', outcome: 'Reviews take 20 minutes, not an afternoon',
    solves: [{ path: PILLAR, label: 'Stale pipeline' }, { path: 'brain/pillars/forecast-guesswork.md', label: 'Forecast guesswork' }],
    proof: ['Fernpoint cut review time in half', 'Harborline runs it weekly'], feature: 'Pulse board' });
  assert.deepEqual(caps[1].solves, []);
});

test('a capability is changed as a block of its products file; a Solves path is written as a link', () => {
  const t = targetOf({ path: PRODUCT, block: 'Deal risk alerts' });
  assert.equal(t.blockFile, true);
  assert.equal(t.kind, 'capability');
  assert.equal(t.block, 'Deal risk alerts');
  assert.equal(t.blockSection, 'Capabilities');
  assert.equal(t.path, PRODUCT);
  const next = applyChange(t, productText, { fields: { solves: ['brain/pillars/stale-pipeline.md'], feature: 'Risk feed' } }, { at: AT, origin: 'agent' });
  const risk = readFile(PRODUCT, next).blocks.find(b => b.title === 'Deal risk alerts');
  assert.deepEqual(risk.fields.solves, ['[Stale pipeline](../pillars/stale-pipeline.md)']);
  assert.equal(risk.fields.feature, 'Risk feed');
  assert.equal(risk.fields.outcome, 'Slipping deals are caught a week earlier');
  // The other capability and the use cases are untouched.
  assert.equal(readFile(PRODUCT, next).blocks[0].fields.feature, 'Pulse board');
  assert.deepEqual(readFile(PRODUCT, next).fields.use_cases, ['Weekly pipeline review', 'Forecast call prep']);
  // A path without a block is the whole file, its use cases a field.
  const whole = targetOf({ path: PRODUCT });
  assert.equal(whole.kind, 'product');
  assert.equal(whole.blockFile, false);
  const more = applyChange(whole, productText, { fields: { use_cases: ['Board reporting'] } }, { at: AT, origin: 'agent' });
  assert.deepEqual(readFile(PRODUCT, more).fields.use_cases, ['Weekly pipeline review', 'Forecast call prep', 'Board reporting']);
  assert.equal(readFile(PRODUCT, more).blocks.length, 2);
  // A new products file from a proposal.
  const fresh = applyChange(targetOf({ section: 'products', title: 'Lumen Signals' }), '', { title: 'Lumen Signals', fields: { use_cases: ['Account research'] } }, { at: AT, origin: 'setup' });
  const nf = readFile('brain/products/lumen-signals.md', fresh);
  assert.equal(nf.title, 'Lumen Signals');
  assert.equal(nf.meta.section, 'products');
  assert.deepEqual(nf.fields.use_cases, ['Account research']);
});

test("a pillar's Capability and Outcome parse and link into the products file", () => {
  const f = readFile(PILLAR, pillarText);
  assert.equal(f.kind, 'pillar');
  assert.equal(f.fields.capability, '[Live pipeline review](../products/lumen-pulse.md)');
  assert.equal(f.fields.outcome, 'Reviews take 20 minutes, not an afternoon');
  assert.equal(f.fields.pain, 'Pipeline reviews run on CRM fields that went stale a month ago');
  assert.deepEqual(f.links, [{ path: PRODUCT, label: 'Live pipeline review', raw: '[Live pipeline review](../products/lumen-pulse.md)' }]);
  // Proposed as a path, the Capability is written as a link (the anchor names the capability).
  const t = targetOf({ path: 'brain/pillars/forecast-guesswork.md' });
  const text = applyChange(t, '', { title: 'Forecast guesswork', fields: { pain: 'Forecasts are a guess', capability: 'products/lumen-pulse.md#live-pipeline-review', outcome: 'A forecast the CRO trusts' } }, { at: AT, origin: 'setup' });
  const p = readFile('brain/pillars/forecast-guesswork.md', text);
  assert.equal(p.fields.capability, '[Live pipeline review](../products/lumen-pulse.md#live-pipeline-review)');
  assert.equal(p.fields.outcome, 'A forecast the CRO trusts');
  assert.deepEqual(p.links.map(l => l.path), [PRODUCT]);
  // Plain text stays text: "and/or" is not a path.
  const plain = applyChange(t, text, { fields: { capability: 'and/or' } }, { at: AT, origin: 'agent' });
  assert.equal(readFile('brain/pillars/forecast-guesswork.md', plain).fields.capability, 'and/or');
  const named = applyChange(t, text, { fields: { capability: 'Live pipeline review' } }, { at: AT, origin: 'agent' });
  assert.equal(readFile('brain/pillars/forecast-guesswork.md', named).fields.capability, 'Live pipeline review');
});

test('relatedLinks links a pillar to the capability that answers it', () => {
  const caps = capabilitiesOf(readFile(PRODUCT, productText));
  const proposals = [
    { section: 'pillars', title: 'Stale pipeline', path: PILLAR },
    { section: 'pillars', title: 'Nobody reads the dashboard' },
    { section: 'competitors', title: 'Quillbridge' },
  ];
  relatedLinks(proposals, { capabilities: caps });
  assert.deepEqual(proposals[0].links, [{ path: PRODUCT, label: 'Live pipeline review' }]);
  assert.equal(proposals[1].links, undefined, 'no capability answers it');
  assert.equal(proposals[2].links, undefined);
  // Without capabilities, nothing changes.
  const bare = [{ section: 'pillars', title: 'Stale pipeline', path: PILLAR }];
  relatedLinks(bare, {});
  assert.equal(bare[0].links, undefined);
  // A pillar named by title (a new one) matches the Solves label.
  const byTitle = [{ section: 'pillars', title: 'Forecast guesswork' }];
  relatedLinks(byTitle, { capabilities: caps });
  assert.deepEqual(byTitle[0].links, [{ path: PRODUCT, label: 'Live pipeline review' }]);
});

test('setup: the company step drafts the offerings and their capabilities', () => {
  const company = SETUP_STEPS.find(s => s.id === 'company');
  assert.ok(company.sections.includes('products'));
  assert.match(company.agent, /section products/);
  const items = parseStepAnswer('company', JSON.stringify({ items: [{ section: 'products', title: 'Lumen Pulse', body: '## Capabilities\n\n### Live pipeline review\n\n- **Outcome:** Faster reviews', fields: { use_cases: ['Weekly pipeline review'] }, sources: ['https://lumen.example/pulse'] }] }), { allowed: ['https://lumen.example'] });
  assert.equal(items.length, 1);
  assert.equal(items[0].section, 'products');
});

test('the store: a capability proposed by path and block lands in its products file, and the pillar it solves shows it as a backlink', async () => {
  const db = memDb();
  const ME = { userId: 'u1', kind: 'person' };
  await writeFile(db, 'ws1', { path: PRODUCT, text: productText }, ME);
  await writeFile(db, 'ws1', { path: PILLAR, text: pillarText }, ME);
  const { proposal } = await propose(db, 'ws1', { path: PRODUCT, block: 'Board-ready forecast', fields: { solves: ['pillars/stale-pipeline.md'], outcome: 'The CRO trusts the number' },
    evidence: { sources: [{ url: 'https://lumen.example/pulse', title: 'Lumen Pulse page' }] } }, ME, { origin: 'agent' });
  assert.equal(proposal.path, PRODUCT);
  await decideProposal(db, 'ws1', proposal.id, 'accept', ME);
  const f = await getFile(db, 'ws1', PRODUCT, ME);
  assert.deepEqual(f.blocks.map(b => b.title), ['Live pipeline review', 'Deal risk alerts', 'Board-ready forecast']);
  assert.deepEqual(f.blocks[2].fields.solves, ['[Stale pipeline](../pillars/stale-pipeline.md)']);
  const pillar = await getFile(db, 'ws1', PILLAR, ME);
  assert.deepEqual(pillar.backlinks.map(b => b.path), [PRODUCT]);
  assert.deepEqual(pillar.links.map(l => [l.path, l.exists]), [[PRODUCT, true]]);
  const folders = await listFolders(db, 'ws1', ME);
  assert.equal(folders.find(x => x.key === 'products').count, 1);
});
