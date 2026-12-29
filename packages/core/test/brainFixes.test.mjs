// GTM Brain fixes (GET-1425): accepting never writes a file id into brain_proposals.item_id (it still
// references the old brain_items), an accept that wrote the file but could not close the suggestion
// accepts cleanly the second time, setup research is written (not suggested) and its old open
// suggestions are accepted once, and a file that is only a suggestion opens.
//
// Run: pnpm --filter @useroothq/core build && node --test packages/core/test/brainFixes.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { propose, decideProposal, listProposals, migrateBrain, prepareBrain, getFile, writeFile, applySetup, acceptSetupProposals, suggestedFile, listTree, SETUP_NOTE, GOVERNANCE_PATH, renderApprovalPolicy } from '../dist/brain/index.mjs';
import { memDb } from './helpers/memDb.mjs';

const WS = 'ws1';
const ME = { userId: 'u1', kind: 'person' };
const AGENT = { userId: 'u1', kind: 'agent' };
const SRC = { sources: [{ url: 'https://harborline.example/pricing', title: 'Pricing' }] };
const seats = () => ({ workspaces: [{ id: WS, name: 'Harborline' }], workspace_members: [{ workspace_id: WS, user_id: 'u1', role: 'owner' }], users: [{ id: 'u1', name: 'Dana Whitlow' }] });
const icpWriter = (into) => ({ icp: async (b) => { into.push(b); } });

test('accept and dismiss never put a file id in item_id (it references brain_items)', async () => {
  const db = memDb(seats());
  await migrateBrain(db, WS);
  const a = (await propose(db, WS, { section: 'personas', title: 'Fleet manager', evidence: SRC }, AGENT)).proposal;
  assert.equal(a.item_id, null);
  const r = await decideProposal(db, WS, a.id, 'accept', ME);
  assert.equal(r.proposal.status, 'accepted');
  assert.ok(r.file.id);
  // An update to a file that exists: still no file id in item_id, on the suggestion or after accepting.
  const b = (await propose(db, WS, { path: 'brain/personas/fleet-manager.md', fields: { problems: ['Empty miles'] }, evidence: SRC }, AGENT)).proposal;
  assert.equal(b.kind, 'update');
  assert.equal(b.item_id, null);
  await decideProposal(db, WS, b.id, 'accept', ME);
  const c = (await propose(db, WS, { path: 'brain/personas/fleet-manager.md', fields: { problems: ['Late loads'] }, evidence: SRC }, AGENT)).proposal;
  await decideProposal(db, WS, c.id, 'dismiss', ME);
  assert.ok(db.tables.brain_proposals.every(p => p.item_id == null), 'no proposal row holds a file id');
});

test('an accept that wrote the file but did not close the suggestion accepts cleanly the second time', async () => {
  const db = memDb(seats());
  await migrateBrain(db, WS);
  const p = (await propose(db, WS, { section: 'personas', title: 'Fleet manager', body: 'Runs the depot.', evidence: SRC }, AGENT)).proposal;
  // The first try wrote the file (a version based on the suggestion) and then failed.
  await writeFile(db, WS, { path: p.path, text: p.body }, ME, { proposalId: p.id, note: 'Accepted' });
  const versions = (await getFile(db, WS, p.path)).version;
  const r = await decideProposal(db, WS, p.id, 'accept', ME);
  assert.equal(r.proposal.status, 'accepted');
  assert.equal((await getFile(db, WS, p.path)).body, p.body);
  assert.equal((await getFile(db, WS, p.path)).version, versions, 'the same text is no new version');

  // A second failed try had applied the changes again on top (the heading lost): the suggestion's text wins.
  const q = (await propose(db, WS, { section: 'personas', title: 'Depot lead', body: 'Owns the yard.', evidence: SRC }, AGENT)).proposal;
  await writeFile(db, WS, { path: q.path, text: q.body }, ME, { proposalId: q.id });
  await writeFile(db, WS, { path: q.path, text: q.body.replace(/^# .*\n/m, '') }, ME, { proposalId: q.id });
  await decideProposal(db, WS, q.id, 'accept', ME);
  assert.equal((await getFile(db, WS, q.path)).body, q.body);

  // Someone edited the file after that: their edit stays, the changes are applied on top of it.
  const s = (await propose(db, WS, { section: 'personas', title: 'Dispatcher', body: 'Plans the routes.', evidence: SRC }, AGENT)).proposal;
  await writeFile(db, WS, { path: s.path, text: s.body }, ME, { proposalId: s.id });
  await writeFile(db, WS, { path: s.path, text: `${s.body}\n## Notes\n\nEdited by hand.\n` }, ME);
  await decideProposal(db, WS, s.id, 'accept', ME);
  const after = (await getFile(db, WS, s.path)).body;
  assert.match(after, /Edited by hand/);
  assert.match(after, /^# Dispatcher$/m, 'applying the change again keeps the heading');
});

test('setup research is written into the file, a version noted "From setup research"; it still needs a source', async () => {
  const db = memDb(seats());
  await migrateBrain(db, WS);
  await assert.rejects(() => applySetup(db, WS, { section: 'personas', title: 'Fleet manager' }, AGENT), (e) => e.code === 'evidence_required');
  const r = await applySetup(db, WS, { section: 'personas', title: 'Fleet manager', body: 'Runs the depot.', evidence: SRC }, AGENT, { reason: 'Named on the site' });
  assert.deepEqual([r.applied, r.created, r.path], [true, true, 'brain/personas/fleet-manager.md']);
  const f = await getFile(db, WS, r.path);
  assert.equal(f.versions[0].changelog, `${SETUP_NOTE}: Named on the site`);
  assert.deepEqual(await listProposals(db, WS), []);
  assert.deepEqual(await applySetup(db, WS, { section: 'personas', title: 'Fleet manager', body: 'Runs the depot.', evidence: SRC }, AGENT), { skipped: 'no_change' });
  // The ICP needs its writer: with it, written through it; without it (the worker), a setup suggestion.
  const icp = [];
  const w = await applySetup(db, WS, { path: 'brain/icp/core.md', title: 'Ideal customer profile', body: 'Fleets of 50 to 500 trucks.', evidence: SRC }, AGENT, { writers: icpWriter(icp) });
  assert.equal(w.applied, true);
  assert.equal(icp.length, 1);
  const db2 = memDb(seats());
  await migrateBrain(db2, WS);
  const s = await applySetup(db2, WS, { path: 'brain/icp/core.md', title: 'Ideal customer profile', body: 'Fleets.', evidence: SRC }, AGENT);
  assert.equal(s.proposal.origin, 'setup');
});

test('open setup suggestions stay pending by default (GET-1978), and opt-in auto_accept_setup accepts once while learning-loop ones stay suggestions', async () => {
  const db = memDb(seats());
  await migrateBrain(db, WS);
  const setup = (x) => propose(db, WS, { ...x, evidence: SRC }, AGENT, { origin: 'setup', reason: 'From the site' });
  await setup({ path: 'brain/VALUE-PROP.md', title: 'Value prop', body: 'Fewer empty miles.' });
  await setup({ section: 'competitors', title: 'Tallyline' });
  await setup({ path: 'brain/icp/core.md', title: 'Ideal customer profile', body: 'Fleets.' });
  await propose(db, WS, { section: 'objections', title: 'Price', evidence: { counts: { calls: 3 } } }, AGENT, { origin: 'memory' });
  // Default policy (auto_accept_setup: false): nothing is auto-accepted without a person.
  assert.deepEqual(await acceptSetupProposals(db, WS), [], 'default policy keeps setup suggestions pending');
  // Opt into auto_accept_setup: true in brain/GOVERNANCE.md.
  await writeFile(db, WS, { path: GOVERNANCE_PATH, text: renderApprovalPolicy({ auto_accept_setup: true }) }, ME);
  // Without the ICP's writer (the worker) the ICP waits; the rest is accepted.
  const first = await acceptSetupProposals(db, WS);
  assert.deepEqual(first.map(x => x.path).sort(), ['brain/VALUE-PROP.md', 'brain/competitors/tallyline.md']);
  const icp = [];
  assert.equal(await prepareBrain(db, WS, { writers: icpWriter(icp) }), true);
  assert.equal(icp.length, 1, 'the ICP went through its writer on the read that had it');
  assert.deepEqual(await acceptSetupProposals(db, WS, { writers: icpWriter(icp) }), [], 'twice is once');
  const open = await listProposals(db, WS);
  assert.deepEqual(open.map(p => [p.path, p.origin]), [['brain/objections/price.md', 'memory']]);
  const vp = await getFile(db, WS, 'brain/VALUE-PROP.md');
  assert.equal(vp.versions[0].changelog, `${SETUP_NOTE}: From the site`);
  assert.ok(db.tables.brain_proposals.every(p => p.item_id == null));
});

test('a file that is only a suggestion opens: pending, no text, its suggestion; listed in its folder', async () => {
  const db = memDb(seats());
  await migrateBrain(db, WS);
  await propose(db, WS, { section: 'competitors', title: 'Tallyline', evidence: SRC }, AGENT, { origin: 'memory' });
  await propose(db, WS, { path: 'brain/VOICE.md', title: 'Voice', body: 'Plain words.', evidence: SRC }, AGENT, { origin: 'memory' });
  assert.equal(await getFile(db, WS, 'brain/competitors/tallyline.md'), null);
  const f = await suggestedFile(db, WS, 'brain/competitors/tallyline.md', { userId: 'u1' });
  assert.deepEqual([f.id, f.pending, f.path, f.title, f.body], [null, true, 'brain/competitors/tallyline.md', 'Tallyline', '']);
  assert.equal(await suggestedFile(db, WS, 'brain/competitors/nobody.md'), null);
  assert.equal(await suggestedFile(db, WS, 'not-a-path'), null);
  const tree = await listTree(db, WS, { userId: 'u1' });
  const comp = tree.folders.find(x => x.key === 'competitors');
  assert.equal(comp.count, 0, 'count is the files that exist');
  assert.deepEqual(comp.files.map(x => [x.path, x.id, x.pending, x.proposed]), [['brain/competitors/tallyline.md', null, true, 1]]);
  assert.equal(tree.files.find(x => x.path === 'brain/VOICE.md').pending, true);
});

// GET-1675: how they sell, from what the user said in the chat, lands as sections of HOW-WE-SELL.md.
test('how you sell lands as sections of HOW-WE-SELL.md, with the user\'s words as the source', async () => {
  const db = memDb(seats());
  await migrateBrain(db, WS);
  const said = { quotes: [{ text: 'Mostly inbound from the site, then a demo, about six weeks to sign.', label: 'Dana Whitlow, in chat, 9 Dec' }] };
  const m = await applySetup(db, WS, { section: 'how-we-sell', title: 'Motion', body: '- Inbound first: demo requests from the site\n- Outbound to fleets the team already knows', evidence: said }, AGENT, { reason: 'The user, in chat' });
  assert.deepEqual([m.applied, m.path], [true, 'brain/HOW-WE-SELL.md']);
  const s = await applySetup(db, WS, { section: 'how-we-sell', title: 'Deal stages', body: '1. Demo booked\n2. Trial\n3. Signed\n\nAbout six weeks from first call to signed.', evidence: said }, AGENT);
  assert.equal(s.path, 'brain/HOW-WE-SELL.md');
  const f = await getFile(db, WS, 'brain/HOW-WE-SELL.md');
  assert.match(f.body, /## Motion[\s\S]*Inbound first/);
  assert.match(f.body, /## Deal stages[\s\S]*1\. Demo booked/);
});
