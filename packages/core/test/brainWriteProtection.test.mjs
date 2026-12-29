// Write-path protection & setup auto-accept boundary (GET-1964, GET-1978).
//
// Run: pnpm --filter @useroothq/core build && node --test packages/core/test/brainWriteProtection.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  GOVERNANCE_PATH,
  BRAND_PATH,
  DEFAULT_APPROVAL_POLICY,
  DOCUMENTED_BRAIN_MIGRATIONS,
  normalizeApprovalPolicy,
  renderApprovalPolicy,
  approvalPolicyFromText,
  isProtectedSharedFile,
  requiresProposalForWrite,
  migrateBrain,
  migrateLayout,
  moveBlocksToFolders,
  writeFile,
  applyDirect,
  applySetup,
  acceptSetupProposals,
  propose,
  decideProposal,
  getFile,
  listProposals,
  brainChangelog,
  writeWorkflowToBrain,
  personalFile,
} from '../dist/brain/index.mjs';
import { memDb } from './helpers/memDb.mjs';

const WS = 'ws-prot';
const ALICE = { userId: 'u-alice', kind: 'person' };
const BOB = { userId: 'u-bob', kind: 'person' };
const AGENT = { userId: 'u-alice', kind: 'agent' };
const SRC = { sources: [{ url: 'https://harborline.example/about', title: 'About' }] };

const team = () => ({
  workspaces: [{ id: WS, name: 'Harborline' }],
  workspace_members: [
    { workspace_id: WS, user_id: 'u-alice', role: 'owner' },
    { workspace_id: WS, user_id: 'u-bob', role: 'admin' },
  ],
  users: [
    { id: 'u-alice', name: 'Alice Lind' },
    { id: 'u-bob', name: 'Bob Mercer' },
  ],
});

const solo = () => ({
  workspaces: [{ id: WS, name: 'Harborline' }],
  workspace_members: [{ workspace_id: WS, user_id: 'u-alice', role: 'owner' }],
  users: [{ id: 'u-alice', name: 'Alice Lind' }],
});

test('GET-1978: default policy disables auto_accept_setup and round-trips through GOVERNANCE.md', () => {
  assert.equal(DEFAULT_APPROVAL_POLICY.auto_accept_setup, false);
  const on = normalizeApprovalPolicy({ auto_accept_setup: true });
  assert.equal(on.auto_accept_setup, true);
  assert.equal(approvalPolicyFromText(renderApprovalPolicy(on)).auto_accept_setup, true);
  const off = normalizeApprovalPolicy({});
  assert.equal(off.auto_accept_setup, false);
  assert.equal(approvalPolicyFromText(renderApprovalPolicy(off)).auto_accept_setup, false);
});

test('GET-1964: applyDirect routes protected shared Brain writes to proposals in a multi-reviewer workspace', async () => {
  const db = memDb(team());
  await migrateBrain(db, WS);
  await writeFile(db, WS, { path: 'brain/VALUE-PROP.md', text: '# Value prop\n\nAccepted positioning.\n' }, ALICE);
  const before = (await getFile(db, WS, 'brain/VALUE-PROP.md')).body;

  assert.equal(isProtectedSharedFile('brain/VALUE-PROP.md', { body: before }), true);
  assert.equal(isProtectedSharedFile('brain/people/alice-lind.md', null), false);
  assert.equal(isProtectedSharedFile('brain/reports/weekly/2026-12-22.md', null), false);

  // Admin calling applyDirect on an accepted shared file MUST route to a proposal, not overwrite it.
  const direct = await applyDirect(
    db, WS,
    { path: 'brain/VALUE-PROP.md', replace: '# Value prop\n\nSilent admin rewrite.\n' },
    ALICE,
    { note: 'Admin direct edit' },
  );
  assert.equal(direct.routed_to_proposal, true);
  assert.equal(direct.changed, false);
  assert.ok(direct.proposal?.id);
  assert.equal((await getFile(db, WS, 'brain/VALUE-PROP.md')).body, before, 'accepted file untouched');

  // Bob approves Alice's routed proposal -> accepted file updates with full provenance.
  const accepted = await decideProposal(db, WS, direct.proposal.id, 'accept', BOB);
  assert.equal(accepted.proposal.status, 'accepted');
  assert.match((await getFile(db, WS, 'brain/VALUE-PROP.md')).body, /Silent admin rewrite/);

  // Personal file and dated reports still allow direct writes.
  const mine = await personalFile(db, WS, 'u-alice');
  const personalCheck = await requiresProposalForWrite(db, WS, { path: mine.path, actor: ALICE });
  assert.equal(personalCheck.required, false);
  const reportCheck = await requiresProposalForWrite(db, WS, { path: 'brain/reports/deal-review/2026-12-22-harborline.md', actor: AGENT });
  assert.equal(reportCheck.required, false);
});

test('GET-1964: an agent cannot directly overwrite core governance files even in a solo workspace', async () => {
  const db = memDb(solo());
  await migrateBrain(db, WS);
  await writeFile(db, WS, { path: BRAND_PATH, text: '# Brand\n\nOriginal brand.\n' }, ALICE);

  const r = await applyDirect(
    db, WS,
    { path: BRAND_PATH, replace: '# Brand\n\nAgent rewrite.\n' },
    AGENT,
    { origin: 'agent', note: 'Agent rewrite' },
  );
  assert.equal(r.routed_to_proposal, true);
  assert.equal(r.changed, false);
  assert.ok(r.proposal?.id);
  assert.match((await getFile(db, WS, BRAND_PATH)).body, /Original brand/);
});

test('GET-1964: writeWorkflowToBrain proposes instead of writing directly in a multi-reviewer workspace even for an owner workflow', async () => {
  const db = memDb(team());
  await migrateBrain(db, WS);
  await writeFile(db, WS, { path: 'brain/objections/security-review.md', text: '# Security review\n\n## The answer that works\n\nAccepted answer.\n' }, ALICE);

  const answer = JSON.stringify({
    objections: [{
      title: 'Security review',
      response: 'Workflow suggested answer.',
      status: 'proven',
      raised: 5,
      trend: 'rising',
      quotes: [{ text: 'Legal needs EU residency.', label: 'Dana, call, 18 Dec', account: 'Harborline' }],
      accounts: ['Harborline'],
    }],
  });

  const r = await writeWorkflowToBrain(db, WS, { text: answer, owner: 'u-alice', workflow: { name: 'Objection playbook' } });
  assert.equal(r.mode, 'proposals');
  assert.equal(r.saved, 0);
  assert.equal(r.proposed, 1);
  const current = await getFile(db, WS, 'brain/objections/security-review.md');
  assert.match(current.body, /Accepted answer/);
  assert.doesNotMatch(current.body, /Workflow suggested answer/);
  const open = await listProposals(db, WS, { path: 'brain/objections/security-review.md' });
  assert.equal(open.length, 1);
  assert.equal(open[0].origin, 'workflow');
});

test('GET-1964: one-time layout migrations are documented and leave migration audit metadata on versions', async () => {
  assert.ok(DOCUMENTED_BRAIN_MIGRATIONS['layout-v2-2026-03']?.date);
  assert.ok(DOCUMENTED_BRAIN_MIGRATIONS['blocks-to-folders-2026-03']?.date);

  const db = memDb(solo());
  await migrateBrain(db, WS);
  await writeFile(db, WS, {
    path: 'brain/MARKET.md',
    text: '# Market\n\n## Signals\n\n### Hiring RevOps\n\nFirst RevOps hire.\n',
  }, ALICE);

  const moved = await moveBlocksToFolders(db, WS);
  assert.ok(moved >= 1);
  const sig = await getFile(db, WS, 'brain/signals/hiring-revops.md');
  assert.ok(sig);
  const ver = db.tables.workspace_context_file_versions.find((v) => v.file_id === sig.id);
  assert.equal(ver?.based_on?.migration?.id, 'blocks-to-folders-2026-03');
  assert.ok(ver?.based_on?.migration?.date);

  const at = '2026-02-01T00:00:00Z';
  db.tables.workspace_context_files.push({
    id: 'legacy-pillars',
    workspace_id: WS,
    path: 'brain/messaging/PILLARS.md',
    title: 'Pillars',
    body: '# Pillars\n\nFast setup.\n',
    kind: 'reference',
    folder: 'GTM Brain',
    visibility: 'workspace',
    created_by: 'u-alice',
    created_at: at,
    updated_at: at,
  });
  const layoutMoved = await migrateLayout(db, WS);
  assert.ok(layoutMoved >= 1);
  const vp = await getFile(db, WS, 'brain/VALUE-PROP.md');
  const vpVer = db.tables.workspace_context_file_versions.filter((v) => v.file_id === vp.id).at(-1);
  assert.equal(vpVer?.based_on?.migration?.id, 'layout-v2-2026-03');
});

test('GET-1978: setup proposals stay pending by default and opt-in auto-accept marks unreviewed system provenance', async () => {
  const db = memDb(team());
  await migrateBrain(db, WS);

  // In a team workspace with default policy (auto_accept_setup: false), applySetup proposes instead of writing directly.
  const setupRes = await applySetup(
    db, WS,
    { section: 'competitors', title: 'Tallyline', body: 'Call recorder.', evidence: SRC },
    AGENT,
    { reason: 'Found on website' },
  );
  assert.ok(setupRes.proposal?.id, 'applySetup proposes when auto_accept_setup is false');
  assert.equal(setupRes.applied, undefined);
  assert.equal(await getFile(db, WS, 'brain/competitors/tallyline.md'), null);

  // acceptSetupProposals does NOT auto-accept by default.
  const skippedAuto = await acceptSetupProposals(db, WS);
  assert.deepEqual(skippedAuto, []);
  assert.equal((await listProposals(db, WS)).length, 1);

  // Also queue a setup proposal targeting GOVERNANCE.md to prove GOVERNANCE.md is NEVER auto-accepted even when opted in.
  await propose(
    db, WS,
    { path: GOVERNANCE_PATH, replace: renderApprovalPolicy({ shared_update: 'single_reviewer' }), evidence: SRC },
    AGENT,
    { origin: 'setup', requireEvidence: false, match: false },
  );

  // Enable opt-in auto_accept_setup: true via GOVERNANCE.md.
  await writeFile(db, WS, { path: GOVERNANCE_PATH, text: renderApprovalPolicy({ auto_accept_setup: true }) }, ALICE);

  const accepted = await acceptSetupProposals(db, WS);
  assert.deepEqual(accepted.map((x) => x.path), ['brain/competitors/tallyline.md']);

  // GOVERNANCE.md setup proposal stayed open.
  const remaining = await listProposals(db, WS);
  assert.deepEqual(remaining.map((p) => p.path), [GOVERNANCE_PATH]);

  // Accepted setup file carries explicit unreviewed system provenance on version and changelog.
  const tally = await getFile(db, WS, 'brain/competitors/tallyline.md');
  assert.ok(tally);
  const ver = db.tables.workspace_context_file_versions.filter((v) => v.file_id === tally.id).at(-1);
  assert.equal(ver?.based_on?.approval?.actor_kind, 'system');
  assert.equal(ver?.based_on?.approval?.auto_accepted, true);
  assert.equal(ver?.based_on?.approval?.unreviewed, true);

  const log = await brainChangelog(db, WS, { userId: 'u-alice' }, { limit: 20 });
  const entry = log.find((e) => e.path === 'brain/competitors/tallyline.md');
  assert.equal(entry?.approval?.unreviewed, true);
  assert.equal(entry?.approval?.auto_accepted, true);
});
