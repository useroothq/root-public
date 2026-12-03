// Archiving Brain files (GET-1744): an agent suggests it with a reason, the person accepts or dismisses
// it, an accepted archive takes every file out of the map, search and the brain's readers but keeps it
// with its versions, and a restore brings it back with the status it had.
//
// Run: pnpm --filter @useroothq/core build && node --test packages/core/test/brainArchive.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { migrateBrain, writeFile, propose, proposeArchive, decideProposal, restoreFile, archiveFile, listProposals, proposalOut, listFiles, searchFiles,
  getFile, brainChangelog, BRAIN_PATH } from '../dist/brain/index.mjs';
import { brainSection } from '../dist/brain/read.mjs';
import { memDb } from './helpers/memDb.mjs';

const WS = 'ws1';
const ME = { userId: 'u1', kind: 'person' };
const AGENT = { userId: 'u1', kind: 'agent' };
const seats = () => ({ workspaces: [{ id: WS, name: 'Harborline' }], workspace_members: [{ workspace_id: WS, user_id: 'u1', role: 'owner' }], users: [{ id: 'u1', name: 'Dana Whitlow' }] });

async function brainWith() {
  const db = memDb(seats());
  await migrateBrain(db, WS);
  await writeFile(db, WS, { path: 'brain/personas/fleet-manager.md', text: '---\nstatus: proven\n---\n# Fleet manager\nRuns the trucks. Not our buyer.\n' }, ME);
  await writeFile(db, WS, { path: 'brain/competitors/tallyline.md', text: '# Tallyline\nA spreadsheet add-on. See [Fleet manager](../personas/fleet-manager.md).\n' }, ME);
  await writeFile(db, WS, { path: 'brain/competitors/fernpoint.md', text: '# Fernpoint\nThe one we meet in deals.\n' }, ME);
  return db;
}

test('an agent suggests archiving files with a reason; nothing changes until someone accepts', async () => {
  const db = await brainWith();
  await assert.rejects(() => proposeArchive(db, WS, { paths: ['brain/personas/fleet-manager.md'] }, AGENT), (e) => e.code === 'reason_required');
  const r = await proposeArchive(db, WS, { paths: ['personas/fleet-manager.md', 'brain/competitors/tallyline.md', BRAIN_PATH, 'brain/icp/core.md', 'brain/nope/missing.md'], reason: 'From the research on a mistyped website' }, AGENT);
  assert.deepEqual(r.proposal.fields.archive.paths, ['brain/personas/fleet-manager.md', 'brain/competitors/tallyline.md']);
  assert.deepEqual(r.left_out.map(x => x.why).sort(), ['fixed_file', 'fixed_file', 'not_found']);
  const out = proposalOut(r.proposal);
  assert.deepEqual(out.archive.paths, ['brain/personas/fleet-manager.md', 'brain/competitors/tallyline.md']);
  assert.ok(out.diff_stat.removed > 0, 'the diff is the text going away');
  assert.equal(out.diff_stat.added, 0);
  // Still in the brain; the same files again are already suggested.
  assert.ok((await listFiles(db, WS, ME)).some(f => f.path === 'brain/personas/fleet-manager.md'));
  const again = await proposeArchive(db, WS, { paths: ['brain/personas/fleet-manager.md'], reason: 'again' }, AGENT);
  assert.equal(again.skipped, 'nothing_to_archive');
  assert.equal(again.left_out[0].why, 'already_suggested');
  // A learning loop's change to a file waiting to be archived is held back.
  const held = await propose(db, WS, { path: 'brain/personas/fleet-manager.md', fields: { titles: ['Head of Fleet'] }, evidence: { counts: { calls: 2 } } }, AGENT, { match: false });
  assert.equal(held.skipped, 'archive_pending');
});

test('accepting archives every file: off the map, search and readers; versions kept; links gone from backlinks', async () => {
  const db = await brainWith();
  const { proposal } = await proposeArchive(db, WS, { paths: ['brain/personas/fleet-manager.md', 'brain/competitors/tallyline.md'], reason: 'Not about this company' }, AGENT);
  const r = await decideProposal(db, WS, proposal.id, 'accept', ME);
  assert.equal(r.proposal.status, 'accepted');
  assert.deepEqual(r.archived, ['brain/personas/fleet-manager.md', 'brain/competitors/tallyline.md']);
  const live = (await listFiles(db, WS, ME)).map(f => f.path);
  assert.ok(!live.includes('brain/personas/fleet-manager.md') && !live.includes('brain/competitors/tallyline.md'));
  assert.ok(live.includes('brain/competitors/fernpoint.md'));
  assert.equal((await searchFiles(db, WS, 'spreadsheet', ME)).length, 0);
  assert.deepEqual((await brainSection(db, WS, 'competitors')).map(x => x.path), ['brain/competitors/fernpoint.md']);
  const map = (await getFile(db, WS, BRAIN_PATH, ME)).body;
  assert.ok(!map.includes('fleet-manager.md') && !map.includes('tallyline.md'), 'the map leaves them out');
  assert.ok(map.includes('fernpoint.md'));
  const kept = await getFile(db, WS, 'brain/personas/fleet-manager.md', ME);
  assert.equal(kept.status, 'archived');
  assert.equal(kept.versions[0].changelog, 'Archived: Not about this company');
  assert.ok(kept.versions.length >= 2, 'its versions stay');
  assert.equal(kept.backlinks.length, 0, 'the archived competitor no longer links to it');
  const log = await brainChangelog(db, WS, ME);
  const row = log.find(x => x.path === 'brain/personas/fleet-manager.md');
  assert.equal(row.archived, true);
  assert.equal(row.file_archived, true);
});

test('restore brings a file back with the status it had, on the map again', async () => {
  const db = await brainWith();
  const { proposal } = await proposeArchive(db, WS, { paths: ['brain/personas/fleet-manager.md'], reason: 'Wrong company' }, AGENT);
  await decideProposal(db, WS, proposal.id, 'accept', ME);
  await restoreFile(db, WS, 'brain/personas/fleet-manager.md', ME);
  const f = await getFile(db, WS, 'brain/personas/fleet-manager.md', ME);
  assert.equal(f.status, 'proven');
  assert.equal(f.versions[0].changelog, 'Restored');
  assert.ok((await getFile(db, WS, BRAIN_PATH, ME)).body.includes('fleet-manager.md'));
  assert.equal((await brainChangelog(db, WS, ME)).find(x => x.path === 'brain/personas/fleet-manager.md').file_archived, false);
  await assert.rejects(() => restoreFile(db, WS, 'brain/personas/fleet-manager.md', ME), (e) => e.code === 'not_archived');
});

test('dismissing leaves the files; an archive closes the file\'s other open suggestions', async () => {
  const db = await brainWith();
  const { proposal } = await proposeArchive(db, WS, { paths: ['brain/competitors/tallyline.md'], reason: 'Not a competitor' }, AGENT);
  await decideProposal(db, WS, proposal.id, 'dismiss', ME);
  assert.ok((await listFiles(db, WS, ME)).some(f => f.path === 'brain/competitors/tallyline.md'));
  // An open change on a file, then an admin archives it directly: the change is closed with it.
  const open = await propose(db, WS, { path: 'brain/competitors/fernpoint.md', fields: { aliases: ['Fern'] }, evidence: { counts: { calls: 2 } } }, AGENT, { match: false });
  assert.ok(open.proposal);
  // Only open suggestions on that file: the archive suggestion goes on the next file free of one.
  const both = await proposeArchive(db, WS, { paths: ['brain/competitors/fernpoint.md', 'brain/competitors/tallyline.md'], reason: 'Old research' }, AGENT);
  assert.equal(both.proposal.path, 'brain/competitors/tallyline.md');
  assert.deepEqual(both.proposal.fields.archive.paths, ['brain/competitors/tallyline.md', 'brain/competitors/fernpoint.md']);
  await decideProposal(db, WS, both.proposal.id, 'accept', ME);
  assert.equal((await listProposals(db, WS, { path: 'brain/competitors/fernpoint.md' })).length, 0, 'the change on an archived file is closed');
  await assert.rejects(() => archiveFile(db, WS, 'brain/people/dana.md', ME), (e) => e.code === 'fixed_file');
});
