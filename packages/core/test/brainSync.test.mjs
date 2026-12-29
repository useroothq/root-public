// The GTM Brain's writes, announced for the connected repo (GET-1415): the commit message names what
// changed and the evidence, and a member's own file is never announced.
//
// Run: pnpm --filter @useroothq/core build && node --test packages/core/test/brainSync.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { brainCommitMessage, evidencePhrase, onBrainWrite, writeFile, personalFile, syncAuthorityForFile, GOVERNANCE_PATH, DEFAULT_APPROVAL_POLICY, normalizeApprovalPolicy, renderApprovalPolicy, approvalPolicyFromText } from '../dist/brain/index.mjs';
import { memDb } from './helpers/memDb.mjs';

const WS = 'ws1';
const ev = { counts: { calls: 3 }, quotes: [
  { text: 'We looked at Attio first', label: 'Dana, call, 4 Nov', account: 'Acme', at: '2026-11-04T10:00:00Z' },
  { text: 'Attio felt like a CRM', label: 'Leo, call, 6 Nov', account: 'Brightwell', at: '2026-11-06T10:00:00Z' }] };

test('the commit message: the file, the lines, the evidence, who', () => {
  const before = '---\nupdated: 2026-11-01\n---\n# Attio\n\nA CRM.\n';
  const after = '---\nupdated: 2026-11-18\n---\n# Attio\n\nA CRM.\n- one\n- two\n';
  assert.equal(brainCommitMessage({ path: 'brain/competitors/attio.md', before, after, evidence: ev, actor: { kind: 'person', name: 'Bennet Example' }, accepted: true }),
    'competitors/attio.md: +2 lines from 3 calls (Acme, 4 Nov; Brightwell, 6 Nov) · accepted by Bennet');
  assert.equal(brainCommitMessage({ path: 'brain/BRAIN.md', before: 'a', after: 'b', actor: { kind: 'system' }, note: 'Map updated' }), 'BRAIN.md: +1 -1 lines (Map updated) · by Root');
  assert.equal(brainCommitMessage({ path: 'brain/icp/mid-market.md', before: '', after: '# Mid-market', actor: { kind: 'agent', name: 'Bennet' } }), 'icp/mid-market.md: new file · by Bennet\'s agent');
  assert.equal(evidencePhrase({ counts: { deals: 4 }, accounts: ['A', 'B', 'C', 'D'] }), 'from 4 deals (A; B; C; +1)');
  assert.equal(evidencePhrase(null), null);
});

test('every brain write is announced, a member\'s own file never', async () => {
  const db = memDb({ workspaces: [{ id: WS, name: 'Root' }], users: [{ id: 'u1', name: 'Bennet' }], workspace_members: [{ workspace_id: WS, user_id: 'u1', role: 'owner' }] });
  const seen = [];
  const stop = onBrainWrite((_db, ws, e) => { seen.push(e.path); });
  await writeFile(db, WS, { path: 'brain/competitors/attio.md', text: '# Attio' }, { kind: 'person', userId: 'u1' });
  await personalFile(db, WS, 'u1');
  stop();
  await writeFile(db, WS, { path: 'brain/competitors/attio.md', text: '# Attio\n\nMore.' }, { kind: 'person', userId: 'u1' });
  assert.ok(seen.includes('brain/competitors/attio.md'));
  assert.ok(!seen.some(p => p.startsWith('brain/people/')));
  assert.equal(seen.filter(p => p === 'brain/competitors/attio.md').length, 1, 'stopped listening');
});

test('GET-1977: approved revisions carry Git provenance trailers and sync authority is explicit per file', () => {
  const msg = brainCommitMessage({
    path: 'brain/VALUE-PROP.md',
    before: '# Value prop\n\nOld.\n',
    after: '# Value prop\n\nNew positioning.\n',
    actor: { kind: 'person', name: 'Alice Lind' },
    accepted: true,
    proposalId: 'prop-1234',
    approval: {
      revision: 'sha256:abcdef123456',
      rule: 'core_governance',
      mode: 'both_reviewers',
      reviewer_names: ['Alice Lind', 'Bob Mercer'],
    },
  });
  const [subject, ...rest] = msg.split('\n');
  assert.match(subject, /^VALUE-PROP\.md: \+1 -1 lines · accepted by Alice$/);
  const body = rest.join('\n');
  assert.match(body, /Revision: sha256:abcdef123456/);
  assert.match(body, /Proposal: prop-1234/);
  assert.match(body, /Approved-by: Alice Lind, Bob Mercer/);
  assert.match(body, /Rule: core_governance \(both_reviewers\)/);

  assert.equal(DEFAULT_APPROVAL_POLICY.sync_authority, 'app_review');
  const rt = approvalPolicyFromText(renderApprovalPolicy(normalizeApprovalPolicy({ sync_authority: 'repo_tracked' })));
  assert.equal(rt.sync_authority, 'repo_tracked');

  assert.equal(syncAuthorityForFile(DEFAULT_APPROVAL_POLICY, { path: GOVERNANCE_PATH, trackedInRepo: true, isMultiReviewer: false }).authoritative, 'brain');
  assert.equal(syncAuthorityForFile(DEFAULT_APPROVAL_POLICY, { path: 'brain/competitors/attio.md', trackedInRepo: false, isMultiReviewer: false }).authoritative, 'brain');
  assert.equal(syncAuthorityForFile(DEFAULT_APPROVAL_POLICY, { path: 'brain/competitors/attio.md', trackedInRepo: true, isMultiReviewer: false }).authoritative, 'repo');
  assert.equal(syncAuthorityForFile(DEFAULT_APPROVAL_POLICY, { path: 'brain/competitors/attio.md', trackedInRepo: true, isMultiReviewer: true }).authoritative, 'brain');
  assert.equal(syncAuthorityForFile({ sync_authority: 'repo_tracked' }, { path: 'brain/competitors/attio.md', trackedInRepo: true, isMultiReviewer: true }).authoritative, 'repo');
  assert.equal(syncAuthorityForFile({ sync_authority: 'app_mirror' }, { path: 'brain/competitors/attio.md', trackedInRepo: true, isMultiReviewer: false }).pull_allowed, false);
});
