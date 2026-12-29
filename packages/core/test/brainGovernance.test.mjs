// Shared Brain approval policy & mutual review (GET-1963, GET-1966).
//
// Run: pnpm --filter @useroothq/core build && node --test packages/core/test/brainGovernance.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  GOVERNANCE_PATH,
  DEFAULT_APPROVAL_POLICY,
  APPROVAL_MODES,
  DISPUTE_HANDLINGS,
  classifyBrainPath,
  revisionOf,
  normalizeApprovalPolicy,
  renderApprovalPolicy,
  approvalPolicyFromText,
  loadApprovalPolicy,
  proposeApprovalPolicy,
  isProposalOverdue,
  migrateBrain,
  writeFile,
  propose,
  decideProposal,
  getFile,
  listProposals,
  proposalOut,
  brainChangelog,
} from '../dist/brain/index.mjs';
import { memDb } from './helpers/memDb.mjs';

const WS = 'ws-gov';
const ALICE = { userId: 'u-alice', kind: 'person' };
const BOB = { userId: 'u-bob', kind: 'person' };
const AGENT_ALICE = { userId: 'u-alice', kind: 'agent' };
const SYSTEM = { userId: null, kind: 'system' };
const EVIDENCE = {
  quotes: [{ text: 'Buyers ask for mutual signoff before changing shared strategy.', label: 'Dana Whitlow, call, 12 Dec', account: 'Harborline' }],
  counts: { calls: 2, accounts: 2 },
};

const twoFounders = () => ({
  workspaces: [{ id: WS, name: 'Harborline' }],
  workspace_members: [
    { workspace_id: WS, user_id: 'u-alice', role: 'owner' },
    { workspace_id: WS, user_id: 'u-bob', role: 'admin' },
    { workspace_id: WS, user_id: 'u-viewer', role: 'viewer' },
  ],
  users: [
    { id: 'u-alice', name: 'Alice Lind' },
    { id: 'u-bob', name: 'Bob Mercer' },
    { id: 'u-viewer', name: 'Casey Viewer' },
  ],
});

const soloFounder = () => ({
  workspaces: [{ id: WS, name: 'Harborline' }],
  workspace_members: [{ workspace_id: WS, user_id: 'u-alice', role: 'owner' }],
  users: [{ id: 'u-alice', name: 'Alice Lind' }],
});

test('default approval policy matches the 2026-12-22 rules and round-trips through brain/GOVERNANCE.md', () => {
  assert.equal(GOVERNANCE_PATH, 'brain/GOVERNANCE.md');
  assert.equal(DEFAULT_APPROVAL_POLICY.shared_update, 'other_reviewer');
  assert.equal(DEFAULT_APPROVAL_POLICY.new_shared_file, 'other_reviewer');
  assert.equal(DEFAULT_APPROVAL_POLICY.core_governance, 'both_reviewers');
  assert.equal(DEFAULT_APPROVAL_POLICY.agent_shared_change, 'both_reviewers');
  assert.equal(DEFAULT_APPROVAL_POLICY.skill_owner_update, 'owner_within_scope');
  assert.equal(DEFAULT_APPROVAL_POLICY.turnaround_hours, 48);
  assert.equal(DEFAULT_APPROVAL_POLICY.dispute_handling, 'keep_previous');
  assert.equal(DEFAULT_APPROVAL_POLICY.silence_is_approval, false);
  assert.ok(APPROVAL_MODES.includes('other_reviewer') && APPROVAL_MODES.includes('both_reviewers'));
  assert.ok(DISPUTE_HANDLINGS.includes('keep_previous'));

  // Silence can never be flipped to approval; core_governance can never become owner_within_scope.
  const clamped = normalizeApprovalPolicy({
    silence_is_approval: true,
    core_governance: 'owner_within_scope',
    turnaround_hours: 24,
    dispute_handling: 'escalate_meeting',
    dispute_notes: 'Discuss on Monday sync.',
  });
  assert.equal(clamped.silence_is_approval, false);
  assert.equal(clamped.core_governance, 'both_reviewers');
  assert.equal(clamped.turnaround_hours, 24);
  assert.equal(clamped.dispute_handling, 'escalate_meeting');
  assert.equal(clamped.dispute_notes, 'Discuss on Monday sync.');

  const md = renderApprovalPolicy(clamped);
  const parsed = approvalPolicyFromText(md);
  assert.deepEqual(parsed, clamped);
});

test('path classification distinguishes personal, core_governance, skill, and shared files', () => {
  assert.equal(classifyBrainPath('brain/people/alice.md'), 'personal');
  assert.equal(classifyBrainPath('brain/GOVERNANCE.md'), 'core_governance');
  assert.equal(classifyBrainPath('brain/BRAIN.md'), 'core_governance');
  assert.equal(classifyBrainPath('brain/COMPANY.md'), 'core_governance');
  assert.equal(classifyBrainPath('brain/VALUE-PROP.md'), 'core_governance');
  assert.equal(classifyBrainPath('brain/VOICE.md'), 'core_governance');
  assert.equal(classifyBrainPath('brain/HOW-WE-SELL.md'), 'core_governance');
  assert.equal(classifyBrainPath('brain/pillars/speed.md'), 'core_governance');
  assert.equal(classifyBrainPath('brain/brand/tone.md'), 'core_governance');
  assert.equal(classifyBrainPath('brain/positioning/wedge.md'), 'core_governance');
  assert.equal(classifyBrainPath('brain/skills/outbound-triage.md'), 'skill');
  assert.equal(classifyBrainPath('brain/personas/revops-lead.md'), 'shared');
  assert.equal(classifyBrainPath('brain/competitors/fernpoint.md'), 'shared');
});

test('human shared update and new shared file require the other person; approval records full provenance', async () => {
  const db = memDb(twoFounders());
  await migrateBrain(db, WS);

  // New shared file proposed by Alice.
  const created = await propose(
    db, WS,
    { path: 'brain/personas/revops-lead.md', replace: '# RevOps lead\n\nOwns pipeline hygiene.\n', reason: 'Add core persona' },
    ALICE,
    { origin: 'person', requireEvidence: false, match: false },
  );
  const out = proposalOut(created.proposal);
  assert.equal(out.governance.rule, 'new_shared_file');
  assert.equal(out.governance.mode, 'other_reviewer');
  assert.equal(out.governance.author_user_id, 'u-alice');
  assert.equal(out.revision, revisionOf(created.proposal.body));

  // Alice cannot approve her own proposal.
  await assert.rejects(
    () => decideProposal(db, WS, created.proposal.id, 'accept', ALICE),
    (e) => e.code === 'second_reviewer_required' && e.status === 403,
  );
  assert.equal(await getFile(db, WS, 'brain/personas/revops-lead.md', ALICE), null, 'file stays unwritten while unreviewed');

  // Bob approves that exact revision.
  const accepted = await decideProposal(db, WS, created.proposal.id, 'accept', BOB, { expectedRevision: out.revision, reason: 'Looks right' });
  assert.equal(accepted.proposal.status, 'accepted');
  assert.equal(accepted.file.path, 'brain/personas/revops-lead.md');

  const approval = proposalOut(accepted.proposal).approval;
  assert.equal(approval.author.user_id, 'u-alice');
  assert.equal(approval.reviewer_id, 'u-bob');
  assert.ok(approval.approved_at);
  assert.equal(approval.reason, 'Looks right');
  assert.equal(approval.revision, out.revision);
  assert.equal(approval.rule, 'new_shared_file');

  // Version history carries the exact approval record, and brainChangelog exposes resolved reviewer names.
  const version = db.tables.workspace_context_file_versions.find((v) => v.based_on?.proposal_id === created.proposal.id);
  assert.ok(version?.based_on?.approval);
  assert.equal(version.based_on.approval.reviewer_id, 'u-bob');
  assert.equal(version.based_on.approval.revision, out.revision);

  const log = await brainChangelog(db, WS, ALICE);
  const entry = log.find((x) => x.path === 'brain/personas/revops-lead.md');
  assert.ok(entry?.approval);
  assert.equal(entry.approval.reviewer_name, 'Bob Mercer');
  assert.equal(entry.approval.author_name, 'Alice Lind');
  assert.equal(entry.approval.revision, out.revision);

  // Subsequent update to accepted shared file also requires the other person.
  const update = await propose(
    db, WS,
    { path: 'brain/personas/revops-lead.md', replace: '# RevOps lead\n\nOwns pipeline hygiene and forecasting.\n', evidence: EVIDENCE, reason: 'Forecast ownership from calls' },
    BOB,
    { origin: 'person', requireEvidence: false, match: false },
  );
  assert.equal(proposalOut(update.proposal).governance.rule, 'shared_update');
  await assert.rejects(
    () => decideProposal(db, WS, update.proposal.id, 'accept', BOB),
    (e) => e.code === 'second_reviewer_required',
  );
  const done = await decideProposal(db, WS, update.proposal.id, 'accept', ALICE);
  assert.equal(done.proposal.status, 'accepted');
  assert.equal(proposalOut(done.proposal).approval.evidence.counts.calls, 2);
});

test('agent-proposed shared changes need both reviewers, and a revision change invalidates prior approval', async () => {
  const db = memDb(twoFounders());
  await migrateBrain(db, WS);
  await writeFile(db, WS, { path: 'brain/COMPANY.md', text: '# Harborline\n\nRevenue operations foundation.\n' }, ALICE);

  const prop = await propose(
    db, WS,
    { path: 'brain/COMPANY.md', replace: '# Harborline\n\nOpen-source RevOps foundation.\n', evidence: EVIDENCE, reason: 'Sharpen positioning' },
    AGENT_ALICE,
    { origin: 'agent', requireEvidence: true, match: false },
  );
  const rev1 = proposalOut(prop.proposal).revision;
  assert.equal(proposalOut(prop.proposal).governance.mode, 'both_reviewers');
  assert.equal(proposalOut(prop.proposal).governance.required_approvals, 2);

  // Unattributed system actor cannot satisfy human review.
  await assert.rejects(
    () => decideProposal(db, WS, prop.proposal.id, 'accept', SYSTEM),
    (e) => e.code === 'reviewer_required' && e.status === 403,
  );

  // First human (Alice) approves rev1 -> stays proposed (1 of 2), file unchanged.
  const step1 = await decideProposal(db, WS, prop.proposal.id, 'accept', ALICE);
  assert.equal(step1.pending_review, true);
  assert.equal(step1.file, null);
  assert.equal(step1.proposal.status, 'proposed');
  assert.equal(step1.approvals_count, 1);
  assert.equal(step1.approvals_required, 2);
  assert.match((await getFile(db, WS, 'brain/COMPANY.md', ALICE)).body, /Revenue operations foundation/);

  // Alice cannot approve twice to forge the second review.
  await assert.rejects(
    () => decideProposal(db, WS, prop.proposal.id, 'accept', ALICE),
    (e) => e.code === 'already_approved_by_you' && e.status === 409,
  );

  // A stale revision check fails cleanly.
  await assert.rejects(
    () => decideProposal(db, WS, prop.proposal.id, 'accept', BOB, { expectedRevision: 'sha256:stale' }),
    (e) => e.code === 'revision_mismatch' && e.status === 409,
  );

  // If Bob edits the text while reviewing, the revision changes: Alice's old approval is invalidated!
  const edited = await decideProposal(
    db, WS, prop.proposal.id, 'accept', BOB,
    { edits: { text: '# Harborline\n\nOpen-source RevOps foundation for teams.\n' } },
  );
  assert.equal(edited.pending_review, true);
  assert.equal(edited.revision_changed, true);
  assert.equal(edited.file, null);
  const rev2 = proposalOut(edited.proposal).revision;
  assert.notEqual(rev2, rev1);
  assert.equal(edited.approvals_count, 1, 'only Bob approved rev2; Alice approval on rev1 was superseded');

  // Now Alice approves rev2 -> 2 of 2 on rev2 -> file is written!
  const final = await decideProposal(db, WS, prop.proposal.id, 'accept', ALICE, { expectedRevision: rev2 });
  assert.equal(final.proposal.status, 'accepted');
  assert.match(final.file.body, /Open-source RevOps foundation for teams/);
  assert.deepEqual(
    proposalOut(final.proposal).approval.reviewers.map((r) => r.user_id).sort(),
    ['u-alice', 'u-bob'],
  );
  assert.equal(proposalOut(final.proposal).approval.revision, rev2);
});

test('owner exception is strictly scoped to the owner\'s own skill and never positioning or governance', async () => {
  const db = memDb(twoFounders());
  await migrateBrain(db, WS);

  // Skill owned by Alice with declared scope.
  await writeFile(
    db, WS,
    {
      path: 'brain/skills/outbound-triage.md',
      text: '---\ntitle: Outbound triage\nowner: u-alice\nscope: outbound-scoring\n---\n# Outbound triage\n\nCheck ICP fit first.\n',
    },
    ALICE,
  );

  // Alice updates her own skill within scope -> owner exception allows self-approval.
  const inScope = await propose(
    db, WS,
    {
      path: 'brain/skills/outbound-triage.md',
      replace: '---\ntitle: Outbound triage\nowner: u-alice\nscope: outbound-scoring\n---\n# Outbound triage\n\nCheck ICP fit and buying intent first.\n',
      reason: 'Refine triage checklist',
    },
    ALICE,
    { origin: 'person', requireEvidence: false, match: false },
  );
  const ok = await decideProposal(db, WS, inScope.proposal.id, 'accept', ALICE);
  assert.equal(ok.proposal.status, 'accepted');
  assert.equal(proposalOut(ok.proposal).approval.owner_exception, true);

  // Alice tries to change scope on her own skill -> outside agreed scope -> needs Bob!
  const scopeChange = await propose(
    db, WS,
    {
      path: 'brain/skills/outbound-triage.md',
      replace: '---\ntitle: Outbound triage\nowner: u-alice\nscope: company-wide-messaging\n---\n# Outbound triage\n\nChanged scope.\n',
      reason: 'Expand scope',
    },
    ALICE,
    { origin: 'person', requireEvidence: false, match: false },
  );
  await assert.rejects(
    () => decideProposal(db, WS, scopeChange.proposal.id, 'accept', ALICE),
    (e) => e.code === 'second_reviewer_required',
  );
  await decideProposal(db, WS, scopeChange.proposal.id, 'dismiss', ALICE);

  // Bob cannot self-approve Alice's skill.
  const bobEdit = await propose(
    db, WS,
    {
      path: 'brain/skills/outbound-triage.md',
      replace: '---\ntitle: Outbound triage\nowner: u-alice\nscope: outbound-scoring\n---\n# Outbound triage\n\nBob tweak.\n',
      reason: 'Bob edit',
    },
    BOB,
    { origin: 'person', requireEvidence: false, match: false },
  );
  await assert.rejects(
    () => decideProposal(db, WS, bobEdit.proposal.id, 'accept', BOB),
    (e) => e.code === 'second_reviewer_required',
  );
  await decideProposal(db, WS, bobEdit.proposal.id, 'dismiss', BOB);

  // Even if positioning/governance file has `owner: u-alice` in frontmatter, owner exception NEVER applies!
  await writeFile(
    db, WS,
    { path: 'brain/VALUE-PROP.md', text: '---\ntitle: Value prop\nowner: u-alice\n---\n# Value prop\n\nOld pitch.\n' },
    ALICE,
  );
  const posEdit = await propose(
    db, WS,
    { path: 'brain/VALUE-PROP.md', replace: '---\ntitle: Value prop\nowner: u-alice\n---\n# Value prop\n\nNew pitch.\n', reason: 'Reposition' },
    ALICE,
    { origin: 'person', requireEvidence: false, match: false },
  );
  assert.equal(proposalOut(posEdit.proposal).governance.rule, 'core_governance');
  await assert.rejects(
    () => decideProposal(db, WS, posEdit.proposal.id, 'accept', ALICE),
    (e) => e.code === 'second_reviewer_required',
  );
});

test('silence is never approval: overdue proposals stay open until reviewed', async () => {
  const db = memDb(twoFounders());
  await migrateBrain(db, WS);
  const oldDate = new Date(Date.now() - 100 * 3600 * 1000).toISOString();
  const p = (await propose(
    db, WS,
    { path: 'brain/personas/cfo.md', replace: '# CFO\n\nCares about payback.\n', reason: 'Add CFO' },
    ALICE,
    { origin: 'person', requireEvidence: false, match: false },
  )).proposal;
  db.tables.brain_proposals.find((x) => x.id === p.id).created_at = oldDate;
  db.tables.brain_proposals.find((x) => x.id === p.id).updated_at = oldDate;

  const policy = await loadApprovalPolicy(db, WS);
  const open = await listProposals(db, WS, { path: 'brain/personas/cfo.md' });
  assert.equal(open.length, 1);
  assert.equal(open[0].status, 'proposed');
  assert.equal(isProposalOverdue(open[0], policy), true);
  assert.equal(await getFile(db, WS, 'brain/personas/cfo.md', ALICE), null);
});

test('changing the approval policy goes through review, and once approved the new policy is enforced', async () => {
  const db = memDb(twoFounders());
  await migrateBrain(db, WS);

  const proposed = await proposeApprovalPolicy(
    db, WS,
    { shared_update: 'single_reviewer', turnaround_hours: 24, dispute_handling: 'escalate_meeting' },
    ALICE,
    { reason: 'Faster turnaround for routine updates' },
  );
  assert.equal(proposed.proposal.path, GOVERNANCE_PATH);
  assert.equal(proposed.proposal.status, 'proposed');

  // Policy has NOT changed yet while pending review!
  assert.equal((await loadApprovalPolicy(db, WS)).shared_update, 'other_reviewer');

  // Alice cannot self-approve a governance change.
  await assert.rejects(
    () => decideProposal(db, WS, proposed.proposal.id, 'accept', ALICE),
    (e) => e.code === 'second_reviewer_required',
  );

  // Bob approves the policy change -> now enforced immediately!
  await decideProposal(db, WS, proposed.proposal.id, 'accept', BOB);
  const active = await loadApprovalPolicy(db, WS);
  assert.equal(active.shared_update, 'single_reviewer');
  assert.equal(active.turnaround_hours, 24);
  assert.equal(active.dispute_handling, 'escalate_meeting');
  assert.equal(active.silence_is_approval, false);

  // Under the newly approved policy, Alice can now accept her own routine shared_update,
  // while core_governance still requires both!
  await writeFile(db, WS, { path: 'brain/personas/sdr.md', text: '# SDR\n\nBooks meetings.\n' }, ALICE);
  const routine = await propose(
    db, WS,
    { path: 'brain/personas/sdr.md', replace: '# SDR\n\nBooks qualified meetings.\n', reason: 'Minor edit' },
    ALICE,
    { origin: 'person', requireEvidence: false, match: false },
  );
  const ok = await decideProposal(db, WS, routine.proposal.id, 'accept', ALICE);
  assert.equal(ok.proposal.status, 'accepted');
});

test('solo workspace (single eligible reviewer) does not deadlock and still stores full approval provenance', async () => {
  const db = memDb(soloFounder());
  await migrateBrain(db, WS);
  const p = (await propose(
    db, WS,
    { path: 'brain/personas/revops.md', replace: '# RevOps\n\nOwns GTM systems.\n', reason: 'Solo draft' },
    ALICE,
    { origin: 'person', requireEvidence: false, match: false },
  )).proposal;
  const r = await decideProposal(db, WS, p.id, 'accept', ALICE);
  assert.equal(r.proposal.status, 'accepted');
  assert.equal(proposalOut(r.proposal).approval.reviewer_id, 'u-alice');
  assert.equal(proposalOut(r.proposal).approval.revision, revisionOf(p.body));
});
