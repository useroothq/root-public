// Approval policy Settings API & mutual review over HTTP (GET-1963, GET-1966).
//
// Run: cd apps/api && node --test tests/brainGovernanceApi.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import express from 'express';
import { memDb } from './memDb.mjs';
import { brainRouter } from '../src/routes/api/brain.mjs';
import { gtmBrain } from '@useroothq/core';

const WS = '00000000-0000-4000-8000-0000000000bb';
const seed = () => ({
  workspaces: [{ id: WS, name: 'Harborline' }],
  workspace_members: [
    { workspace_id: WS, user_id: 'u-alice', role: 'owner' },
    { workspace_id: WS, user_id: 'u-bob', role: 'member' },
    { workspace_id: WS, user_id: 'u-viewer', role: 'viewer' },
  ],
  users: [
    { id: 'u-alice', name: 'Alice Lind' },
    { id: 'u-bob', name: 'Bob Mercer' },
    { id: 'u-viewer', name: 'Casey Viewer' },
  ],
});

async function withApp(db, fn) {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { req.internalUserId = req.headers['x-user'] ?? null; next(); });
  app.use('/api/brain', brainRouter({ db: () => db, auth: (_q, _s, next) => next() }));
  const server = http.createServer(app);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}/api/brain`;
  const call = async (user, method, path, body) => {
    const sep = path.includes('?') ? '&' : '?';
    const r = await fetch(`${base}${path}${sep}workspaceId=${WS}`, {
      method,
      headers: { 'content-type': 'application/json', 'x-user': user },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: r.status, body: await r.json() };
  };
  try { return await fn(call); } finally { await new Promise((r) => server.close(r)); }
}

test('GET /api/brain/policy exposes the active policy; POST /api/brain/policy/propose goes through mutual review', async () => {
  const db = memDb(seed());
  await withApp(db, async (call) => {
    // Everyone in the workspace (including viewer) can read the policy.
    const viewerRead = await call('u-viewer', 'GET', '/policy');
    assert.equal(viewerRead.status, 200);
    assert.equal(viewerRead.body.policy.shared_update, 'other_reviewer');
    assert.equal(viewerRead.body.policy.core_governance, 'both_reviewers');
    assert.equal(viewerRead.body.policy.turnaround_hours, 48);
    assert.equal(viewerRead.body.policy.dispute_handling, 'keep_previous');
    assert.equal(viewerRead.body.policy.silence_is_approval, false);
    assert.equal(viewerRead.body.can_propose, false);
    assert.equal(viewerRead.body.reviewer_count, 2);

    // Viewer cannot propose a policy change.
    const viewerWrite = await call('u-viewer', 'POST', '/policy/propose', {
      policy: { turnaround_hours: 24 },
      reason: 'Viewer attempt',
    });
    assert.equal(viewerWrite.status, 403);

    // Authorized member proposes a policy change -> 202 pending proposal; active policy unchanged.
    const proposed = await call('u-bob', 'POST', '/policy/propose', {
      policy: { turnaround_hours: 24, dispute_handling: 'escalate_meeting', dispute_notes: 'Bring to weekly sync.' },
      reason: 'Tighten review SLA',
    });
    assert.equal(proposed.status, 202);
    assert.equal(proposed.body.proposal.path, 'brain/GOVERNANCE.md');
    assert.equal(proposed.body.policy.turnaround_hours, 48, 'active policy unchanged until reviewed');

    // Bob cannot self-approve his own policy proposal.
    const selfAccept = await call('u-bob', 'POST', `/proposals/${proposed.body.proposal.id}/accept`);
    assert.equal(selfAccept.status, 403);
    assert.equal(selfAccept.body.error, 'second_reviewer_required');

    // Direct PUT on brain/GOVERNANCE.md by an admin MUST route to a proposal, never bypass review.
    const directPut = await call('u-alice', 'PUT', '/file', {
      path: 'brain/GOVERNANCE.md',
      text: '---\nshared_update: single_reviewer\n---\n# Governance\n',
    });
    assert.equal(directPut.status, 202);
    assert.ok(directPut.body.proposal);
    assert.equal((await call('u-alice', 'GET', '/policy')).body.policy.shared_update, 'other_reviewer');

    // Dismiss the merged governance proposal, re-propose cleanly, and have Alice approve Bob's proposal.
    await call('u-alice', 'POST', `/proposals/${directPut.body.proposal.id}/dismiss`);
    const clean = await call('u-bob', 'POST', '/policy/propose', {
      policy: { turnaround_hours: 24, dispute_handling: 'escalate_meeting', dispute_notes: 'Bring to weekly sync.' },
      reason: 'Tighten review SLA',
    });
    assert.equal(clean.status, 202);

    const approved = await call('u-alice', 'POST', `/proposals/${clean.body.proposal.id}/accept`);
    assert.equal(approved.status, 200);
    assert.equal(approved.body.proposal.status, 'accepted');

    // Active policy now reflects the approved change immediately.
    const after = await call('u-bob', 'GET', '/policy');
    assert.equal(after.body.policy.turnaround_hours, 24);
    assert.equal(after.body.policy.dispute_handling, 'escalate_meeting');
    assert.equal(after.body.policy.dispute_notes, 'Bring to weekly sync.');
    assert.equal(after.body.pending_proposal, null);
  });
});

test('POST /api/brain/proposals/:id/accept requires two distinct humans for agent-proposed shared changes', async () => {
  const db = memDb(seed());
  await gtmBrain.migrateBrain(db, WS);
  const evidence = { sources: [{ url: 'https://harborline.example', title: 'Site' }] };
  const agentProp = (await gtmBrain.propose(
    db, WS,
    { path: 'brain/VALUE-PROP.md', replace: '# Value prop\n\nAgent drafted pitch.\n', evidence, reason: 'Agent pitch update' },
    { userId: 'u-alice', kind: 'agent' },
    { origin: 'agent', requireEvidence: true, match: false },
  )).proposal;

  await withApp(db, async (call) => {
    const first = await call('u-alice', 'POST', `/proposals/${agentProp.id}/accept`);
    assert.equal(first.status, 200);
    assert.equal(first.body.pending_review, true);
    assert.equal(first.body.file, null);
    assert.equal(first.body.approvals_count, 1);
    assert.equal(first.body.approvals_required, 2);

    const dup = await call('u-alice', 'POST', `/proposals/${agentProp.id}/accept`);
    assert.equal(dup.status, 409);
    assert.equal(dup.body.error, 'already_approved_by_you');

    const second = await call('u-bob', 'POST', `/proposals/${agentProp.id}/accept`);
    assert.equal(second.status, 200);
    assert.equal(second.body.proposal.status, 'accepted');
    assert.ok(second.body.file);
  });
});

test('GET /api/brain/skills, POST /api/brain/skills, and POST /api/brain/brand-check enforce visibility and read-only checks', async () => {
  const db = memDb(seed());
  await gtmBrain.migrateBrain(db, WS);
  await gtmBrain.writeFile(db, WS, {
    path: gtmBrain.BRAND_PATH,
    text: gtmBrain.renderBrandTemplate({ company: 'Harborline', avoidWords: ['synergy', 'revolutionary'] }),
  }, { userId: 'u-alice', kind: 'person' });

  await withApp(db, async (call) => {
    // Proposing a shared workspace skill creates a proposal (202); viewer is refused (403).
    assert.equal((await call('u-viewer', 'POST', '/skills', { title: 'Viewer skill' })).status, 403);
    const created = await call('u-bob', 'POST', '/skills', {
      title: 'AEO blog creation',
      owner: 'u-bob',
      scope: 'aeo-blog',
      version: '1.0',
      inputs: ['keyword brief'],
      outputs: ['evidence-backed article'],
      acceptance_criteria: ['Passes brand verification'],
    });
    assert.equal(created.status, 202);
    assert.equal(created.body.proposal.path, 'brain/skills/aeo-blog-creation.md');

    // Alice approves Bob's shared skill -> now visible to all workspace members including viewer.
    const approved = await call('u-alice', 'POST', `/proposals/${created.body.proposal.id}/accept`);
    assert.equal(approved.status, 200);

    // Bob creates a personal skill -> visible to Bob, hidden from Alice and viewer across ALL endpoints.
    const personal = await call('u-bob', 'POST', '/skills', { title: 'Bob scratch', visibility: 'personal' });
    assert.equal(personal.status, 201);
    assert.equal((await call('u-alice', 'GET', '/file?path=brain/skills/bob-scratch.md')).status, 404, 'personal skill hidden from GET /file');
    assert.equal((await call('u-alice', 'GET', '/search?q=Bob%20scratch')).body.results.length, 0, 'personal skill hidden from GET /search');

    // A member cannot overwrite an existing shared skill by posting visibility: personal.
    const hijack = await call('u-bob', 'POST', '/skills', { title: 'AEO blog creation', slug: 'aeo-blog-creation', visibility: 'personal', body: 'Hijacked' });
    assert.equal(hijack.status, 409);
    assert.equal(hijack.body.error, 'path_taken');

    // DELETE /api/brain/file on a shared file in a multi-reviewer workspace routes to an archive proposal (202).
    const del = await call('u-alice', 'DELETE', '/file?path=brain/skills/aeo-blog-creation.md');
    assert.equal(del.status, 202);
    assert.equal(del.body.routed_to_proposal, true);
    assert.ok(del.body.proposal?.id);

    const bobList = await call('u-bob', 'GET', '/skills');
    const aliceList = await call('u-alice', 'GET', '/skills');
    assert.equal(bobList.body.skills.length, 2);
    assert.equal(aliceList.body.skills.length, 1);
    assert.equal(aliceList.body.skills[0].owner_name, 'Bob Mercer');

    // Brand check fails on avoided vocabulary and returns can_publish: false.
    const check = await call('u-viewer', 'POST', '/brand-check', { draft: 'Revolutionary synergy for teams!' });
    assert.equal(check.status, 200);
    assert.equal(check.body.verdict, 'fail');
    assert.equal(check.body.can_publish, false);
    assert.equal(check.body.can_modify_brand, false);
  });
});

test('GET-1964: admin PUT /api/brain/file routes protected shared files to proposals, while personal files and scoped skill owners still write cleanly', async () => {
  const db = memDb(seed());
  await gtmBrain.migrateBrain(db, WS);
  await gtmBrain.writeFile(db, WS, {
    path: 'brain/VALUE-PROP.md',
    text: '# Value prop\n\nAccepted positioning.\n',
  }, { userId: 'u-alice', kind: 'person' });
  await gtmBrain.writeFile(db, WS, {
    path: 'brain/skills/aeo-blog.md',
    text: gtmBrain.renderSkillFile({
      title: 'AEO blog',
      owner: 'u-bob',
      scope: 'aeo-blog',
      version: '1.0',
      visibility: 'workspace',
      body: 'Original body.',
    }),
  }, { userId: 'u-alice', kind: 'person' });

  await withApp(db, async (call) => {
    // Admin PUT on accepted shared file MUST route to 202 proposal, never overwrite directly.
    const blocked = await call('u-alice', 'PUT', '/file', {
      path: 'brain/VALUE-PROP.md',
      text: '# Value prop\n\nSilent admin edit.\n',
    });
    assert.equal(blocked.status, 202);
    assert.equal(blocked.body.routed_to_proposal, true);
    assert.ok(blocked.body.proposal?.id);
    const unchanged = await call('u-bob', 'GET', '/file?path=brain/VALUE-PROP.md');
    assert.match(unchanged.body.file.body, /Accepted positioning/);
    assert.doesNotMatch(unchanged.body.file.body, /Silent admin edit/);

    // Bob (declared skill owner) updating his own skill within scope writes directly with owner_exception provenance.
    const ownerUpdate = await call('u-bob', 'PUT', '/file', {
      path: 'brain/skills/aeo-blog.md',
      text: gtmBrain.renderSkillFile({
        title: 'AEO blog',
        owner: 'u-bob',
        scope: 'aeo-blog',
        version: '1.1',
        visibility: 'workspace',
        body: 'Updated within scope.',
      }),
    });
    assert.equal(ownerUpdate.status, 200);
    assert.match(ownerUpdate.body.file.body, /Updated within scope/);

    // Bob changing the skill's scope MUST route to a proposal instead of writing directly.
    const scopeEscape = await call('u-bob', 'PUT', '/file', {
      path: 'brain/skills/aeo-blog.md',
      text: gtmBrain.renderSkillFile({
        title: 'AEO blog',
        owner: 'u-bob',
        scope: 'company-wide-positioning',
        version: '1.2',
        visibility: 'workspace',
        body: 'Expanded scope.',
      }),
    });
    assert.equal(scopeEscape.status, 202);
    assert.equal(scopeEscape.body.routed_to_proposal, true);
  });
});
