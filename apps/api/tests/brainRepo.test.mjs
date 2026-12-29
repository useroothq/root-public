// The GTM Brain in the connected repo (GET-1415): brain/ syncs both ways as files. A write is one
// commit named for what changed and its evidence, by its author, committed by Root; an edit in the
// repo is a new version; both changed keeps both (the repo's text as a suggestion); a member's own file
// never leaves the app; with no repo connected nothing happens.
import { test } from 'node:test';
import assert from 'node:assert/strict';

process.env.ENCRYPTION_KEY ??= 'a'.repeat(64);
const { encryptValue } = await import('../src/providers/crypto.mjs');
const { gtmBrain } = await import('@useroothq/core');
const { registerBrainRepoSync, brainSyncIdle, brainSyncable, brainRepoPath, brainFolderState, pushPendingBrainRepos, pushBrainFile, listBrainSyncConflicts } = await import('../src/lib/brainRepo.mjs');
const { pullContextRepo } = await import('../src/lib/contextRepo.mjs');
const { memDb } = await import('../../../packages/core/test/helpers/memDb.mjs');

registerBrainRepoSync();

// A fake GitHub: a branch with files, the last commit per path, and every PUT it received.
function github(files = {}, commits = {}) {
  const calls = [], puts = [], deletes = [];
  globalThis.fetch = async (url, init = {}) => {
    const u = new URL(url);
    calls.push(u.pathname);
    const json = (b, status = 200) => new Response(JSON.stringify(b), { status });
    if (/\/branches$/.test(u.pathname)) return json(globalThis.__emptyRepo ? [] : [{ name: 'main' }]);
    if (/\/branches\//.test(u.pathname)) return globalThis.__emptyRepo ? json({ message: 'Branch not found' }, 404) : json({ commit: { commit: { tree: { sha: 'tree1' } } } });
    if (/\/git\/trees\//.test(u.pathname)) return json({ tree: Object.entries(files).map(([path, f]) => ({ type: 'blob', path, sha: f.sha })), truncated: !!globalThis.__treeTruncated });
    if (/\/git\/blobs\//.test(u.pathname)) { const sha = u.pathname.split('/').pop(); const f = Object.values(files).find(x => x.sha === sha); return json({ content: Buffer.from(f.text).toString('base64') }); }
    if (/\/commits$/.test(u.pathname)) { const c = commits[u.searchParams.get('path')]; return json(c ? [c] : []); }
    if (/\/contents\//.test(u.pathname)) {
      const path = decodeURIComponent(u.pathname.split('/contents/')[1]);
      if (init.method === 'DELETE') {
        const body = JSON.parse(init.body);
        if (!files[path]) return json({}, 404);
        deletes.push({ path, ...body });
        delete files[path];
        return json({ commit: { sha: `del-${deletes.length}` } });
      }
      if (init.method === 'PUT') {
        const body = JSON.parse(init.body);
        if (files[path] && body.sha !== files[path].sha) return json({ message: 'sha mismatch' }, 409);
        puts.push({ path, ...body, text: Buffer.from(body.content, 'base64').toString('utf8') });
        const sha = `sha-${puts.length}`;
        files[path] = { sha, text: Buffer.from(body.content, 'base64').toString('utf8') };
        return json({ content: { sha } }, 201);
      }
      const f = files[path];
      return f ? json({ sha: f.sha, content: Buffer.from(f.text).toString('base64') }) : json({}, 404);
    }
    return json({}, 404);
  };
  return { calls, puts, deletes, files };
}

const commit = (sha, message, name, at) => ({ sha, commit: { message, author: { name, email: `${name.toLowerCase()}@example.test`, date: at } } });
function workspace(ws, { repo = true } = {}) {
  return memDb({
    workspaces: [{ id: ws, name: 'Root' }],
    users: [{ id: 'u1', name: 'Bennet Example', email: 'bennet@example.test' }],
    workspace_members: [{ workspace_id: ws, user_id: 'u1', role: 'owner' }],
    workspace_context_repos: repo ? [{ workspace_id: ws, github_repo: 'acme/gtm', github_branch: 'main', base_path: 'context', github_token_enc: encryptValue('github_pat_test'), auto_sync: true, connected_by: 'u1' }] : [],
  });
}
const bennet = { kind: 'person', userId: 'u1' };

test('what syncs: shared brain files under brain/, never a member\'s own, never the flat sync\'s', () => {
  assert.equal(brainSyncable({ path: 'brain/competitors/attio.md', visibility: 'workspace', folder: 'Competitors' }), true);
  assert.equal(brainSyncable({ path: 'brain/people/bennet.md', visibility: 'workspace', folder: 'GTM Brain' }), false);
  assert.equal(brainSyncable({ path: 'brain/company/COMPANY.md', visibility: 'workspace', folder: null }), false, 'the About us file stays where the flat sync keeps it');
  assert.equal(brainRepoPath('brain/objections/too-expensive.md'), true);
  assert.equal(brainRepoPath('brain/people/someone.md'), false);
  assert.equal(brainRepoPath('brain/../secrets.md'), false);
  assert.equal(brainRepoPath('context/icp.md'), false);
});

test('an accepted suggestion is one commit: what changed, the evidence, accepted by whom; Root commits', async () => {
  const ws = 'ws-accept';
  const db = workspace(ws);
  const gh = github();
  await gtmBrain.writeFile(db, ws, { path: 'brain/competitors/attio.md', text: '# Attio\n\nA CRM.\n' }, bennet);
  await brainSyncIdle(ws);
  assert.equal(gh.puts.at(-1).path, 'brain/competitors/attio.md');
  assert.equal(gh.puts.at(-1).message, 'competitors/attio.md: new file · by Bennet');
  const { proposal } = await gtmBrain.propose(db, ws, { section: 'competitors', title: 'Attio', fields: { mentions: 3 },
    body: '## Evidence\n\n- "We looked at Attio first" (Dana, call, 4 Nov)\n- "Attio felt like a CRM" (Leo, call, 6 Nov)',
    evidence: { counts: { calls: 3 }, quotes: [{ text: 'We looked at Attio first', label: 'Dana, call, 4 Nov', account: 'Acme', at: '2026-11-04T10:00:00Z' }, { text: 'Attio felt like a CRM', label: 'Leo, call, 6 Nov', account: 'Brightwell', at: '2026-11-06T10:00:00Z' }] } },
    { kind: 'system' }, { origin: 'memory' });
  const before = gh.puts.length;
  await gtmBrain.decideProposal(db, ws, proposal.id, 'accept', bennet, { writers: {} });
  await brainSyncIdle(ws);
  const c = gh.puts.slice(before).find(p => p.path === 'brain/competitors/attio.md');
  const [subject, ...trailerLines] = c.message.split('\n');
  assert.match(subject, /^competitors\/attio\.md: \+\d+ lines? from 3 calls \(Acme, 4 Nov; Brightwell, 6 Nov\) · accepted by Bennet$/);
  const trailers = trailerLines.join('\n');
  assert.match(trailers, /Revision: sha256:/);
  assert.match(trailers, new RegExp(`Proposal: ${proposal.id}`));
  assert.match(trailers, /Approved-by: Bennet Example/);
  assert.deepEqual(c.author, { name: 'Bennet Example', email: 'bennet@example.test' });
  assert.deepEqual(c.committer, { name: 'Root', email: 'agent@useroothq.com' });
  assert.ok(gh.puts.every(p => !p.path.startsWith('brain/people/')));
});

test('a member\'s own file never leaves the app, and with no repo nothing is sent', async () => {
  const ws = 'ws-private';
  const db = workspace(ws);
  const gh = github();
  await gtmBrain.personalFile(db, ws, 'u1');
  await gtmBrain.writeFile(db, ws, { path: 'brain/people/bennet-example.md', text: '# Mine\n\nShort answers.' }, bennet);
  await brainSyncIdle(ws);
  assert.equal(gh.puts.length, 0);

  const ws2 = 'ws-norepo';
  const db2 = workspace(ws2, { repo: false });
  const gh2 = github();
  await gtmBrain.writeFile(db2, ws2, { path: 'brain/competitors/attio.md', text: '# Attio' }, bennet);
  await brainSyncIdle(ws2);
  assert.equal(gh2.calls.length, 0, 'no repo connected: GitHub is never called');
});

test('an edit in the repo is a new version by its author; a new file there is a new brain file; brain/people is never read', async () => {
  const ws = 'ws-pull';
  const db = workspace(ws);
  github();
  const row = await gtmBrain.writeFile(db, ws, { path: 'brain/competitors/attio.md', text: '# Attio\n\nA CRM.\n' }, bennet);
  await brainSyncIdle(ws);
  const synced = db.tables.workspace_context_files.find(f => f.id === row.id);
  synced.updated_at = '2026-11-01T00:00:00Z'; synced.repo_synced_at = '2026-11-02T00:00:00Z';
  const gh = github({
    'brain/competitors/attio.md': { sha: 'r2', text: '# Attio\n\nA CRM for startups.\n' },
    'brain/objections/too-expensive.md': { sha: 'r3', text: '# Too expensive\n\nPer seat pricing.\n' },
    'brain/people/someone.md': { sha: 'r4', text: 'mine' },
  }, {
    'brain/competitors/attio.md': commit('c2', 'attio: who it is for', 'Ines', '2026-11-03T10:00:00Z'),
    'brain/objections/too-expensive.md': commit('c3', 'add pricing objection', 'Ines', '2026-11-03T11:00:00Z'),
  });
  const cfg = db.tables.workspace_context_repos[0];
  const r = await pullContextRepo(db, cfg, { via: 'manual' });
  assert.equal(r.brain.pulled, 1);
  assert.equal(r.brain.created, 1);
  const attio = db.tables.workspace_context_files.find(f => f.path === 'brain/competitors/attio.md');
  assert.match(attio.body, /A CRM for startups/);
  assert.equal(attio.git_sha, 'r2');
  const v = db.tables.workspace_context_file_versions.filter(x => x.file_id === attio.id).at(-1);
  assert.equal(v.author_kind, 'repo');
  assert.equal(v.author_name, 'Ines');
  assert.equal(v.changelog, 'attio: who it is for');
  assert.equal(v.based_on?.repo_commit?.sha, 'c2');
  assert.equal(v.based_on?.repo_commit?.author, 'Ines');
  assert.equal(v.based_on?.repo_commit?.authoritative, 'repo');
  assert.ok(db.tables.workspace_context_files.some(f => f.path === 'brain/objections/too-expensive.md'));
  assert.ok(!db.tables.workspace_context_files.some(f => f.path === 'brain/people/someone.md'));
  assert.ok(!gh.puts.some(p => p.path === 'brain/competitors/attio.md'), 'what came from the repo is not sent back');
});

test('both changed: conflict is surfaced with both versions and authoritative side; neither side is silently overwritten (GET-1977)', async () => {
  const ws = 'ws-both';
  const db = workspace(ws);
  github();
  const row = await gtmBrain.writeFile(db, ws, { path: 'brain/competitors/attio.md', text: '# Attio\n\nA CRM.\n' }, bennet);
  await brainSyncIdle(ws);
  const f = db.tables.workspace_context_files.find(x => x.id === row.id);
  f.body = '# Attio\n\nA CRM, edited in the app.\n'; f.repo_synced_at = '2026-11-02T00:00:00Z'; f.updated_at = '2026-11-05T00:00:00Z';
  const gh = github({ 'brain/competitors/attio.md': { sha: 'r9', text: '# Attio\n\nA CRM, edited in the repo.\n' } },
    { 'brain/competitors/attio.md': commit('c9', 'tweak attio', 'Ines', '2026-11-04T10:00:00Z') });
  const r = await pullContextRepo(db, db.tables.workspace_context_repos[0], { via: 'manual' });
  assert.equal(r.brain.kept_both, 1);
  assert.equal(r.brain.conflicts.length, 1);
  assert.equal(r.brain.conflicts[0].path, 'brain/competitors/attio.md');
  assert.equal(r.brain.conflicts[0].commit_author, 'Ines');
  assert.equal(r.brain.conflicts[0].authoritative, 'repo');
  const open = await gtmBrain.listProposals(db, ws, { path: 'brain/competitors/attio.md' });
  assert.equal(open.length, 1);
  assert.match(open[0].body, /edited in the repo/);
  assert.equal(open[0].origin, 'repo');
  assert.equal(open[0].fields?.sync_conflict?.commit_sha, 'c9');
  assert.match(db.tables.workspace_context_files.find(x => x.id === row.id).body, /edited in the app/, 'the brain keeps its text until someone picks');
  assert.equal(gh.puts.find(p => p.path === 'brain/competitors/attio.md'), undefined, 'GitHub is NOT silently overwritten on conflict');
  assert.equal(db.tables.workspace_context_repos[0].sync_status, 'conflict');
  assert.match(db.tables.workspace_context_repos[0].last_error ?? '', /competitors\/attio\.md/);
});

test('GET-1977: push 409 stale surfaces conflict instead of overwriting GitHub; failed sync and retry are visible; team repos route pulls to proposals', async () => {
  const ws = 'ws-stale-conflict';
  const db = workspace(ws);
  github();
  const row = await gtmBrain.writeFile(db, ws, { path: 'brain/competitors/attio.md', text: '# Attio\n\nLocal edit.\n' }, bennet);
  await brainSyncIdle(ws);
  const f = db.tables.workspace_context_files.find(x => x.id === row.id);
  f.git_sha = 'stale-sha';
  // GitHub has a different commit at the same path -> PUT returns 409 stale.
  const gh = github({ 'brain/competitors/attio.md': { sha: 'remote-sha-2', text: '# Attio\n\nRemote edit by Ines.\n' } },
    { 'brain/competitors/attio.md': commit('c-rem', 'remote edit', 'Ines', '2026-11-06T10:00:00Z') });
  const pushRes = await pushBrainFile(db, ws, f.id, { message: 'competitors/attio.md: local edit · by Bennet' });
  assert.equal(pushRes.status, 'conflict');
  assert.equal(gh.puts.length, 0, 'remote file must NOT be overwritten');
  assert.equal(db.tables.workspace_context_repos[0].sync_status, 'conflict');
  const conflicts = await listBrainSyncConflicts(db, ws);
  assert.equal(conflicts.length, 1);
  assert.equal(conflicts[0].commit_author, 'Ines');

  // Failed sync surfaces error, and a clean retry restores sync_status to ok.
  const wsErr = 'ws-sync-error';
  const dbErr = workspace(wsErr);
  github();
  const rowErr = await gtmBrain.writeFile(dbErr, wsErr, { path: 'brain/competitors/attio.md', text: '# Attio\n' }, bennet);
  await brainSyncIdle(wsErr);
  globalThis.fetch = async () => new Response(JSON.stringify({ message: 'GitHub outage' }), { status: 500 });
  const failRes = await pushBrainFile(dbErr, wsErr, rowErr.id, { message: 'retry test' });
  assert.equal(failRes.status, 'failed');
  assert.equal(dbErr.tables.workspace_context_repos[0].sync_status, 'error');
  assert.ok(dbErr.tables.workspace_context_repos[0].last_error);
  github({ 'brain/competitors/attio.md': { sha: dbErr.tables.workspace_context_files[0].git_sha, text: '# Attio\n' } });
  const retryRes = await pushBrainFile(dbErr, wsErr, rowErr.id, { message: 'retry test' });
  assert.equal(retryRes.status, 'pushed');
  assert.equal(dbErr.tables.workspace_context_repos[0].sync_status, 'ok');
  assert.equal(dbErr.tables.workspace_context_repos[0].last_error, null);

  // Multi-reviewer workspace under default app_review: GitHub edits to shared files open proposals instead of overwriting silently.
  const wsTeam = 'ws-team-sync';
  const dbTeam = workspace(wsTeam);
  dbTeam.tables.workspace_members.push({ workspace_id: wsTeam, user_id: 'u2', role: 'admin' });
  dbTeam.tables.users.push({ id: 'u2', name: 'Ines Peer', email: 'ines@example.test' });
  github();
  const teamRow = await gtmBrain.writeFile(dbTeam, wsTeam, { path: 'brain/VALUE-PROP.md', text: '# Value prop\n\nApproved.\n' }, bennet);
  await brainSyncIdle(wsTeam);
  const tf = dbTeam.tables.workspace_context_files.find(x => x.id === teamRow.id);
  tf.updated_at = '2026-11-01T00:00:00Z'; tf.repo_synced_at = '2026-11-02T00:00:00Z';
  github({
    'brain/VALUE-PROP.md': { sha: 'vp-repo-2', text: '# Value prop\n\nDirect GitHub rewrite.\n' },
    'brain/GOVERNANCE.md': { sha: 'gov-repo-1', text: '---\nshared_update: single_reviewer\n---\n# Governance\n' },
  }, {
    'brain/VALUE-PROP.md': commit('c-vp', 'rewrite value prop', 'Ines', '2026-11-08T10:00:00Z'),
    'brain/GOVERNANCE.md': commit('c-gov', 'loosen rules', 'Ines', '2026-11-08T10:05:00Z'),
  });
  const pullTeam = await pullContextRepo(dbTeam, dbTeam.tables.workspace_context_repos[0], { via: 'manual' });
  assert.equal(pullTeam.brain.pulled, 0);
  assert.equal(pullTeam.brain.proposed_from_repo, 2);
  assert.match(dbTeam.tables.workspace_context_files.find(x => x.id === teamRow.id).body, /Approved\./, 'accepted shared file untouched until reviewed');
  const teamProposals = await gtmBrain.listProposals(dbTeam, wsTeam);
  assert.ok(teamProposals.some(p => p.path === 'brain/VALUE-PROP.md' && p.origin === 'repo'));
  assert.ok(teamProposals.some(p => p.path === 'brain/GOVERNANCE.md' && p.origin === 'repo'));
});

test('the layout move (GET-1416) pushes as moves: a renamed file is written at its new path and taken off the old; a merged file leaves the branch; the old paths are never read back', async () => {
  const ws = 'ws-layout';
  const db = workspace(ws);
  const gh = github();
  await gtmBrain.migrateBrain(db, ws);
  // The layout before GET-1416, already in the repo.
  await gtmBrain.writeFile(db, ws, { path: 'brain/personas/revops-leader.md', text: '# RevOps leader\n' }, bennet);
  const old = [['brain/company/VALUE-PROP.md', '# Value prop\n\nMemory every agent reads.\n'], ['brain/messaging/PILLARS.md', '# Pillars\n\n## Speed to value\n\n- **For:** RevOps\n']];
  for (const [path, text] of old) {
    const row = { id: `old-${path}`, workspace_id: ws, path, title: path, body: text, kind: 'reference', folder: 'GTM Brain', visibility: 'workspace', created_by: 'u1', created_at: '2026-11-01T00:00:00Z', updated_at: '2026-11-01T00:00:00Z' };
    db.tables.workspace_context_files.push(row);
    gh.files[path] = { sha: `s-${path}`, text };
    row.repo_path = path; row.git_sha = `s-${path}`; row.repo_synced_at = '2026-11-02T00:00:00Z';
  }
  await brainSyncIdle(ws);
  gh.puts.length = 0;
  await gtmBrain.migrateLayout(db, ws);
  await brainSyncIdle(ws);
  assert.ok(gh.puts.some(p => p.path === 'brain/VALUE-PROP.md'), 'the moved file is written at its new path');
  assert.ok(gh.deletes.some(d => d.path === 'brain/company/VALUE-PROP.md'), 'and taken off the old one');
  assert.ok(gh.deletes.some(d => d.path === 'brain/messaging/PILLARS.md'), 'a merged file leaves the branch');
  assert.ok(!gh.files['brain/company/VALUE-PROP.md'] && !gh.files['brain/messaging/PILLARS.md']);
  assert.match(gh.files['brain/VALUE-PROP.md'].text, /### Speed to value/);
  const moved = db.tables.workspace_context_files.find(r => r.id === 'old-brain/company/VALUE-PROP.md');
  assert.equal(moved.repo_path, 'brain/VALUE-PROP.md');
  // An old path still in a repo is never read back in.
  gh.files['brain/company/VALUE-PROP.md'] = { sha: 'stale', text: '# Old text' };
  const n = db.tables.workspace_context_files.length;
  await pullContextRepo(db, { ...db.tables.workspace_context_repos[0] });
  assert.equal(db.tables.workspace_context_files.length, n);
  assert.doesNotMatch(moved.body, /# Old text/);
});

// GET-1543: connecting a repo that already has files never files them straight into the Brain. On the
// first sync a file only the repo has is a suggestion to review; the Brain's own files go out as usual.
test('the Brain folder in a repo reads as empty, already a Brain (it has BRAIN.md), or other files', () => {
  assert.equal(brainFolderState([]), 'empty');
  assert.equal(brainFolderState([{ type: 'blob', path: 'README.md' }, { type: 'blob', path: 'docs/a.md' }]), 'empty', 'files outside brain/ are never ours to touch');
  assert.equal(brainFolderState([{ type: 'blob', path: 'brain/BRAIN.md' }, { type: 'blob', path: 'brain/icp/core.md' }]), 'brain');
  assert.equal(brainFolderState([{ type: 'blob', path: 'brain/notes/old.md' }]), 'other');
});

test('first connect: a file only the repo has is a suggestion, not a Brain file; once someone decides, later syncs leave it alone', async () => {
  const ws = 'ws-first';
  const db = workspace(ws);
  github();
  await gtmBrain.writeFile(db, ws, { path: 'brain/competitors/attio.md', text: '# Attio\n\nA CRM.\n' }, bennet);
  await brainSyncIdle(ws);
  for (const f of db.tables.workspace_context_files) { f.repo_path = null; f.git_sha = null; f.repo_synced_at = null; }
  const gh = github({
    'brain/notes/old-pitch.md': { sha: 'o1', text: '# Old pitch\n\nWe sell to everyone.\n' },
    'README.md': { sha: 'o2', text: '# Our repo' },
  }, { 'brain/notes/old-pitch.md': commit('c1', 'old pitch', 'Ines', '2026-10-01T10:00:00Z') });
  const cfg = db.tables.workspace_context_repos[0];
  const r = await pullContextRepo(db, cfg, { via: 'connect' });
  assert.equal(r.brain.folder, 'other');
  assert.equal(r.brain.suggested, 1);
  assert.equal(r.brain.created, 0);
  assert.ok(!db.tables.workspace_context_files.some(f => f.path === 'brain/notes/old-pitch.md'), 'not filed');
  const open = await gtmBrain.listProposals(db, ws, { path: 'brain/notes/old-pitch.md' });
  assert.equal(open.length, 1);
  assert.equal(open[0].origin, 'repo');
  assert.ok(gh.puts.some(p => p.path === 'brain/competitors/attio.md'), 'the Brain still goes out');
  assert.ok(!gh.puts.some(p => p.path === 'README.md') && !gh.deletes.length, 'nothing of theirs is written or removed');

  // A later sync while it is still open: nothing new, and still not filed.
  const again = await pullContextRepo(db, cfg, { via: 'manual' });
  assert.equal(again.brain.created, 0);
  assert.equal((await gtmBrain.listProposals(db, ws, { path: 'brain/notes/old-pitch.md' })).length, 1);
  // Dismissed: later syncs never bring it back in.
  db.tables.brain_proposals.find(p => p.path === 'brain/notes/old-pitch.md').status = 'dismissed';
  const later = await pullContextRepo(db, cfg, { via: 'manual' });
  assert.equal(later.brain.created, 0);
  assert.ok(!db.tables.workspace_context_files.some(f => f.path === 'brain/notes/old-pitch.md'));
});

// Review fixes (GET-1543).
test('an open suggestion from the repo follows later repo edits, and costs no GitHub reads while the repo has not moved', async () => {
  const ws = 'ws-follow';
  const db = workspace(ws);
  github({ 'brain/notes/pitch.md': { sha: 'v1', text: '# Pitch\n\nv1\n' } }, { 'brain/notes/pitch.md': commit('c1', 'pitch', 'Ines', '2026-10-01T10:00:00Z') });
  const cfg = db.tables.workspace_context_repos[0];
  await pullContextRepo(db, cfg, { via: 'connect' });
  const quiet = github({ 'brain/notes/pitch.md': { sha: 'v1', text: '# Pitch\n\nv1\n' } }, { 'brain/notes/pitch.md': commit('c1', 'pitch', 'Ines', '2026-10-01T10:00:00Z') });
  await pullContextRepo(db, cfg, { via: 'manual' });
  assert.ok(!quiet.calls.some(c => c.includes('/git/blobs/v1')), 'nothing read again while the repo has not moved');
  github({ 'brain/notes/pitch.md': { sha: 'v2', text: '# Pitch\n\nv2\n' } }, { 'brain/notes/pitch.md': commit('c2', 'pitch v2', 'Ines', '2026-10-02T10:00:00Z') });
  await pullContextRepo(db, cfg, { via: 'manual' });
  const open = await gtmBrain.listProposals(db, ws, { path: 'brain/notes/pitch.md' });
  assert.equal(open.length, 1);
  assert.match(open[0].body, /v2/, 'accepting it now files what the repo has, never the old text');
  assert.ok(!db.tables.workspace_context_files.some(f => f.path === 'brain/notes/pitch.md'));
});

test('only suggestions made at connect hold a path: an old kept-both suggestion never blocks a new repo file there', async () => {
  const ws = 'ws-hold';
  const db = workspace(ws);
  db.tables.workspace_context_repos[0].created_at = '2026-09-01T00:00:00Z';
  db.tables.brain_proposals = [{ id: 'p-old', workspace_id: ws, path: 'brain/notes/a.md', key: 'brain/notes/a.md', origin: 'repo', status: 'dismissed', reason: 'Edited in the repo while the brain changed too: both are kept, pick one', evidence: {} }];
  github({ 'brain/notes/a.md': { sha: 'n1', text: '# A\n\nnew\n' } }, { 'brain/notes/a.md': commit('c1', 'add a', 'Ines', '2026-11-10T10:00:00Z') });
  const r = await pullContextRepo(db, db.tables.workspace_context_repos[0], { via: 'manual' });
  assert.equal(r.brain.created, 1);
  assert.ok(db.tables.workspace_context_files.some(f => f.path === 'brain/notes/a.md'));
});

test('a file that was in the repo before it was connected is suggested on any later sync too, never filed behind a person\'s back', async () => {
  const ws = 'ws-late';
  const db = workspace(ws);
  db.tables.workspace_context_repos[0].created_at = '2026-11-01T00:00:00Z';
  github({ 'brain/notes/old.md': { sha: 'o1', text: '# Old\n\nold\n' }, 'brain/notes/new.md': { sha: 'o2', text: '# New\n\nnew\n' } }, {
    'brain/notes/old.md': commit('c1', 'old', 'Ines', '2026-10-01T10:00:00Z'),
    'brain/notes/new.md': commit('c2', 'new', 'Ines', '2026-11-05T10:00:00Z'),
  });
  const r = await pullContextRepo(db, db.tables.workspace_context_repos[0], { via: 'manual' });
  assert.equal(r.brain.suggested, 1);
  assert.equal(r.brain.created, 1);
  assert.ok(!db.tables.workspace_context_files.some(f => f.path === 'brain/notes/old.md'));
  assert.ok(db.tables.workspace_context_files.some(f => f.path === 'brain/notes/new.md'), 'written in the repo after connecting: an edit like any other');
});


// GET-1661: every brain change reaches the repo, and a repo delete reaches the brain.
async function syncedFile(ws, path, text) {
  const db = workspace(ws);
  const gh = github();
  const row = await gtmBrain.writeFile(db, ws, { path, text }, bennet);
  await brainSyncIdle(ws);
  const f = db.tables.workspace_context_files.find(x => x.id === row.id);
  f.updated_at = '2026-11-01T00:00:00Z'; f.repo_synced_at = '2026-11-02T00:00:00Z';
  return { db, gh, f, cfg: db.tables.workspace_context_repos[0] };
}

test('a write no listener saw (the worker\'s) reaches the repo on the pending pass, after it settles', async () => {
  const ws = 'ws-pending';
  const { db, gh, f } = await syncedFile(ws, 'brain/competitors/attio.md', '# Attio\n\nA CRM.\n');
  const before = gh.puts.length;
  // The worker writes straight to the row: no event in this process.
  f.body = '# Attio\n\nA CRM for startups.\n'; f.updated_at = '2026-11-05T12:00:00.000Z';
  const early = await pushPendingBrainRepos(db, { at: Date.parse('2026-11-05T12:00:30Z') });
  assert.equal(early.pushed, 0, 'written 30s ago: left to the writer\'s own queue');
  const r = await pushPendingBrainRepos(db, { at: Date.parse('2026-11-05T12:05:00Z') });
  assert.equal(r.pushed, 1);
  const put = gh.puts.slice(before).find(p => p.path === 'brain/competitors/attio.md');
  assert.match(put.text, /A CRM for startups/);
  const again = await pushPendingBrainRepos(db, { at: Date.parse('2026-11-05T12:10:00Z') });
  assert.equal(again.pushed, 0, 'pushed once, then in sync');
});

test('a file deleted in the repo is archived in the brain, and is not pushed back', async () => {
  const ws = 'ws-deleted';
  const { db, f, cfg } = await syncedFile(ws, 'brain/competitors/attio.md', '# Attio\n\nA CRM.\n');
  const gh = github({}, {});
  const r = await pullContextRepo(db, cfg, { via: 'manual' });
  assert.equal(r.brain.removed, 1);
  const row = db.tables.workspace_context_files.find(x => x.id === f.id);
  assert.equal(gtmBrain.parseFile(row.body).meta.status, 'archived', 'kept with its versions, marked archived');
  assert.equal(row.repo_path, null);
  assert.equal(gh.puts.filter(p => p.path === 'brain/competitors/attio.md').length, 0, 'never recreated in the repo');
});

// GET-1744: archive never deletes. In the repo the file moves to brain/_archive/, and a restore moves it back.
test('an archived file moves to brain/_archive/ in the repo, and a restore moves it back', async () => {
  const ws = 'ws-archive';
  const { db, gh, f } = await syncedFile(ws, 'brain/competitors/attio.md', '# Attio\n\nA CRM.\n');
  await gtmBrain.archiveFile(db, ws, 'brain/competitors/attio.md', bennet, { note: 'Archived: not a competitor' });
  await brainSyncIdle(ws);
  assert.ok(gh.files['brain/_archive/competitors/attio.md'], 'moved into the archive folder');
  assert.equal(gh.files['brain/competitors/attio.md'], undefined, 'gone from its old place');
  assert.equal(f.repo_path, 'brain/_archive/competitors/attio.md');
  await gtmBrain.restoreFile(db, ws, 'brain/competitors/attio.md', bennet);
  await brainSyncIdle(ws);
  assert.ok(gh.files['brain/competitors/attio.md'], 'back in its place');
  assert.equal(gh.files['brain/_archive/competitors/attio.md'], undefined);
  assert.equal(f.repo_path, 'brain/competitors/attio.md');
});

test('a file moved to brain/_archive/ in the repo is archived in the brain; the archive folder is never read in as files', async () => {
  const ws = 'ws-archive-repo';
  const { db, f, cfg } = await syncedFile(ws, 'brain/competitors/attio.md', '# Attio\n\nA CRM.\n');
  const gh = github({ 'brain/_archive/competitors/attio.md': { sha: 'arch1', text: '# Attio\n\nA CRM.\n' }, 'brain/_archive/personas/old.md': { sha: 'arch2', text: '# Old' } }, {});
  const r = await pullContextRepo(db, cfg, { via: 'manual' });
  assert.equal(r.brain.removed, 1);
  assert.equal(gtmBrain.parseFile(f.body).meta.status, 'archived');
  assert.equal(f.repo_path, 'brain/_archive/competitors/attio.md');
  assert.ok(!db.tables.workspace_context_files.some(x => String(x.path).includes('_archive') || x.path === 'brain/personas/old.md'), 'nothing under _archive becomes a brain file');
  assert.equal(brainRepoPath('brain/_archive/personas/old.md'), false);
  assert.equal(gh.puts.length, 0, 'nothing pushed back');
});

test('deleted in the repo but changed in the brain since: the brain wins and goes back', async () => {
  const ws = 'ws-deleted-changed';
  const { db, f, cfg } = await syncedFile(ws, 'brain/competitors/attio.md', '# Attio\n\nA CRM.\n');
  f.body = '# Attio\n\nA CRM, now with agents.\n'; f.updated_at = '2026-11-04T00:00:00Z';
  const gh = github({}, {});
  const r = await pullContextRepo(db, cfg, { via: 'manual' });
  assert.equal(r.brain.restored, 1);
  assert.equal(r.brain.removed, 0);
  const put = gh.puts.find(p => p.path === 'brain/competitors/attio.md');
  assert.ok(put, 'written back to the repo');
  assert.match(put.text, /now with agents/);
  assert.notEqual(gtmBrain.parseFile(db.tables.workspace_context_files.find(x => x.id === f.id).body).meta.status, 'archived');
});

test('a tree GitHub cut short archives nothing: the missing files go back to the repo', async () => {
  const ws = 'ws-truncated';
  const { db, cfg } = await syncedFile(ws, 'brain/competitors/attio.md', '# Attio\n\nA CRM.\n');
  const gh = github({}, {});
  globalThis.__treeTruncated = true;
  try {
    const r = await pullContextRepo(db, cfg, { via: 'manual' });
    assert.equal(r.brain.removed, 0);
    assert.equal(r.brain.restored, 1);
    assert.ok(gh.puts.some(p => p.path === 'brain/competitors/attio.md'));
  } finally { globalThis.__treeTruncated = false; }
});

test('a brand-new empty repo connects: no branch yet is an empty tree, and the brain is pushed into it', async () => {
  const ws = 'ws-empty-repo';
  const db = workspace(ws);
  github();
  await gtmBrain.writeFile(db, ws, { path: 'brain/competitors/attio.md', text: '# Attio\n\nA CRM.\n' }, bennet);
  await brainSyncIdle(ws);
  const f = db.tables.workspace_context_files.find(x => x.path === 'brain/competitors/attio.md');
  f.repo_synced_at = null; f.git_sha = null; f.repo_path = null;   // written before the repo was connected
  const gh = github({}, {});
  globalThis.__emptyRepo = true;
  try {
    const r = await pullContextRepo(db, db.tables.workspace_context_repos[0], { via: 'connect' });
    assert.equal(r.brain.folder, 'empty');
    assert.ok(r.brain.pushed >= 1);
    assert.ok(gh.puts.some(p => p.path === 'brain/competitors/attio.md'));
  } finally { globalThis.__emptyRepo = false; }
});
