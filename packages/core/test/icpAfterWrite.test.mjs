// The scorecard follows the ICP file (GET-1531): once the file is saved, and only when it changed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFile, archiveFile } from '../dist/brain/files.mjs';
import { ICP_PATH } from '../dist/brain/markdown.mjs';
import { memDb } from './helpers/memDb.mjs';

const WS = 'ws1';
const ICP = (prose) => `---\ntitle: Ideal customer profile\n---\n\n# Ideal customer profile\n\n${prose}\n`;
const flush = () => new Promise((r) => setTimeout(r, 0));
const owner = { kind: 'person', userId: 'u1', role: 'owner' };

test('the after hook runs once the file holds the NEW text, never the old', async () => {
  const db = memDb({ workspace_context_files: [{ id: 'f1', workspace_id: WS, path: ICP_PATH, body: ICP('B2B SaaS, 50 to 500 people.'), title: 'Ideal customer profile' }] });
  const seen = [];
  let duringIcp = null;
  const writers = {
    // The trap this hook exists for: writers.icp runs BEFORE the save, so the file still says the
    // old ICP. A rebuild placed here would have rebuilt from the old text and looked like it worked.
    icp: async () => { duringIcp = db.tables.workspace_context_files.find((f) => f.path === ICP_PATH).body; },
    // What the scorecard rebuild does first: read the ICP file. It must read what was just saved.
    afterIcp: async () => { seen.push(db.tables.workspace_context_files.find((f) => f.path === ICP_PATH).body); },
  };
  await writeFile(db, WS, { path: ICP_PATH, text: ICP('5 to 80 people, North America, not payments.') }, owner, { writers });
  await flush();
  assert.equal(seen.length, 1);
  assert.match(seen[0], /5 to 80 people/, 'the rebuild reads the new ICP');
  assert.doesNotMatch(seen[0], /50 to 500/);
  assert.match(duringIcp, /50 to 500/, 'writers.icp still sees the old file');
});

test('no hook when the ICP\'s words did not change, or for any other file', async () => {
  const db = memDb({ workspace_context_files: [{ id: 'f1', workspace_id: WS, path: ICP_PATH, body: ICP('Same words.'), title: 'Ideal customer profile' }] });
  let calls = 0;
  const writers = { icp: async () => {}, afterIcp: async () => { calls++; } };
  await writeFile(db, WS, { path: ICP_PATH, text: ICP('Same words.').replace('title: Ideal customer profile', 'title: Ideal customer profile\nupdated: 2026-11-23') }, owner, { writers });
  await writeFile(db, WS, { path: 'brain/personas/vp-sales.md', text: '---\ntitle: VP Sales\n---\n\n# VP Sales\n\nOwns the number.\n' }, owner, { writers });
  await flush();
  assert.equal(calls, 0);
});

test('a first ICP file runs the hook too, and a hook that throws never fails the save', async () => {
  const db = memDb({ workspace_context_files: [] });
  const writers = { icp: async () => {}, afterIcp: async () => { throw new Error('model down'); } };
  const row = await writeFile(db, WS, { path: ICP_PATH, text: ICP('Founder-led teams, 5 to 20 people.') }, owner, { writers });
  await flush();
  assert.ok(row, 'the file is saved whatever the rebuild does');
  assert.match(db.tables.workspace_context_files.find((f) => f.path === ICP_PATH).body, /Founder-led/);
});

// GET-1551: the scorecard is built per segment, so a segment's file is the ICP too.
const SEG = (prose) => `---\ntitle: Enterprise\n---\n\n# Enterprise\n\n${prose}\n`;

test('a segment saved, added or archived rebuilds the scorecard; writers.icp stays core.md\'s', async () => {
  const db = memDb({ workspace_context_files: [{ id: 's1', workspace_id: WS, path: 'brain/icp/enterprise.md', body: SEG('1,000+ people.'), title: 'Enterprise' }] });
  let after = 0, icp = 0;
  const writers = { icp: async () => { icp++; }, afterIcp: async () => { after++; } };
  await writeFile(db, WS, { path: 'brain/icp/enterprise.md', text: SEG('2,000+ people, US only.') }, owner, { writers });
  await writeFile(db, WS, { path: 'brain/icp/mid-market.md', text: '---\ntitle: Mid-market\n---\n\n# Mid-market\n\n20 to 80 people.\n' }, owner, { writers });
  await flush();
  assert.equal(after, 2, 'an edited segment and a new one');
  assert.equal(icp, 0, 'only core.md is mirrored into the ICP foundation');
  await archiveFile(db, WS, 'brain/icp/mid-market.md', owner, { writers });
  await flush();
  assert.equal(after, 3, 'an archived segment');
});
