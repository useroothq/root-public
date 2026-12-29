// Upgraded Templated Brain: single entry point, owned skills, brand verification, and motions
// (GET-1967, GET-1968, GET-1969, GET-1970, GET-1975).
//
// Run: pnpm --filter @useroothq/core build && node --test packages/core/test/brainStep3.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  BRAND_PATH,
  BRAIN_PATH,
  GOVERNANCE_PATH,
  BRAND_VERIFICATION_SKILL_PATH,
  brainRootText,
  brainMap,
  renderSkillFile,
  parseSkillFile,
  listBrainSkills,
  brandVerificationSkillTemplate,
  renderBrandTemplate,
  verifyDraftAgainstBrand,
  runBrandVerification,
  renderMotionFile,
  parseMotionFile,
  listBrainMotions,
  migrateBrain,
  writeFile,
  propose,
  decideProposal,
  getFile,
} from '../dist/brain/index.mjs';
import { memDb } from './helpers/memDb.mjs';

const WS1 = 'ws-one';
const WS2 = 'ws-two';
const ALICE = { userId: 'u-alice', kind: 'person' };
const BOB = { userId: 'u-bob', kind: 'person' };

const twoWorkspaceDb = () => memDb({
  workspaces: [{ id: WS1, name: 'Harborline' }, { id: WS2, name: 'Fernpoint' }],
  workspace_members: [
    { workspace_id: WS1, user_id: 'u-alice', role: 'owner' },
    { workspace_id: WS1, user_id: 'u-bob', role: 'admin' },
    { workspace_id: WS2, user_id: 'u-carol', role: 'owner' },
  ],
  users: [
    { id: 'u-alice', name: 'Alice Lind' },
    { id: 'u-bob', name: 'Bob Mercer' },
    { id: 'u-carol', name: 'Carol Vance' },
  ],
});

test('GET-1967: BRAIN.md entry point states progressive loading, approval rules, and routes to brand, governance, skills and motions', () => {
  const root = brainRootText({ company: 'Harborline', at: '2026-12-22' });
  assert.match(root, /GOVERNANCE\.md/);
  assert.match(root, /load only/i);
  assert.match(root, /drafts|proposals/i);

  const map = brainMap([
    { path: BRAND_PATH, title: 'Brand' },
    { path: GOVERNANCE_PATH, title: 'Governance' },
    { path: 'brain/skills/youtube-script.md', title: 'YouTube script creation' },
    { path: 'brain/motions/organic-youtube.md', title: 'Organic YouTube' },
  ]);
  assert.match(map, /BRAND\.md/);
  assert.match(map, /GOVERNANCE\.md/);
  assert.match(map, /skills\/youtube-script\.md/);
  assert.match(map, /motions\/organic-youtube\.md/);
});

test('GET-1968 & GET-1969: skills carry owner, scope, inputs, outputs, acceptance criteria, version; workspace-isolated and unowned stays unowned', async () => {
  const db = twoWorkspaceDb();
  await migrateBrain(db, WS1);
  await migrateBrain(db, WS2);

  // Owned shared skill in WS1.
  await writeFile(db, WS1, {
    path: 'brain/skills/youtube-script.md',
    text: renderSkillFile({
      title: 'YouTube script creation',
      owner: 'u-alice',
      scope: 'youtube-scripts',
      version: '1.2',
      visibility: 'workspace',
      inputs: ['topic brief', 'viewer promise'],
      outputs: ['format-specific script', 'asset CTA'],
      acceptance_criteria: ['Opens with viewer promise', 'Passes brand verification'],
      examples: ['Build vs Buy v4'],
      body: 'Follow the format guide and keep claims grounded.',
    }),
  }, ALICE);

  // Unowned shared skill in WS1.
  await writeFile(db, WS1, {
    path: 'brain/skills/feedback-synthesis.md',
    text: renderSkillFile({
      title: 'Feedback synthesis',
      owner: null,
      scope: 'feedback-patterns',
      version: '1.0',
      visibility: 'workspace',
      inputs: ['call transcripts'],
      outputs: ['sourced patterns', 'proposed actions'],
      acceptance_criteria: ['Every pattern cites at least 2 accounts'],
    }),
  }, ALICE);

  // Personal skill owned by Alice in WS1 (not visible to Bob!).
  await writeFile(db, WS1, {
    path: 'brain/skills/alice-scratch-draft.md',
    text: renderSkillFile({
      title: 'Alice scratch helper',
      owner: 'u-alice',
      scope: 'personal-notes',
      version: '0.1',
      visibility: 'personal',
      inputs: ['rough notes'],
      outputs: ['outline'],
    }),
  }, ALICE);

  // Skill in WS2 (never visible in WS1!).
  await writeFile(db, WS2, {
    path: 'brain/skills/other-ws.md',
    text: renderSkillFile({
      title: 'Other workspace skill',
      owner: 'u-carol',
      scope: 'other',
      version: '1.0',
      visibility: 'workspace',
    }),
  }, { userId: 'u-carol', kind: 'person' });

  const aliceSkills = await listBrainSkills(db, WS1, ALICE);
  const bobSkills = await listBrainSkills(db, WS1, BOB);

  assert.deepEqual(aliceSkills.map((s) => s.path).sort(), [
    'brain/skills/alice-scratch-draft.md',
    'brain/skills/feedback-synthesis.md',
    'brain/skills/youtube-script.md',
  ]);
  // Bob sees shared WS1 skills only — not Alice's personal skill and not WS2's skill.
  assert.deepEqual(bobSkills.map((s) => s.path).sort(), [
    'brain/skills/feedback-synthesis.md',
    'brain/skills/youtube-script.md',
  ]);

  const yt = bobSkills.find((s) => s.path === 'brain/skills/youtube-script.md');
  assert.equal(yt.owner, 'u-alice');
  assert.equal(yt.owner_name, 'Alice Lind');
  assert.equal(yt.scope, 'youtube-scripts');
  assert.equal(yt.version, '1.2');
  assert.deepEqual(yt.inputs, ['topic brief', 'viewer promise']);
  assert.deepEqual(yt.outputs, ['format-specific script', 'asset CTA']);
  assert.deepEqual(yt.acceptance_criteria, ['Opens with viewer promise', 'Passes brand verification']);

  const fb = bobSkills.find((s) => s.path === 'brain/skills/feedback-synthesis.md');
  assert.equal(fb.owner, null);
  assert.equal(fb.owner_name, 'Unowned');
});

test('GET-1970: brand verification checks drafts, fails violations, passes clean drafts, and never mutates brand files or publishes', async () => {
  const db = twoWorkspaceDb();
  await migrateBrain(db, WS1);

  await writeFile(db, WS1, {
    path: BRAND_PATH,
    text: renderBrandTemplate({
      company: 'Harborline',
      audience: 'RevOps leaders and revenue engineers',
      positioning: 'Open-source foundation for RevOps',
      avoidWords: ['synergy', 'revolutionary', 'game-changing'],
      visualRules: ['Use monochrome grid diagrams with green accents only'],
    }),
  }, ALICE);
  await writeFile(db, WS1, {
    path: 'brain/VOICE.md',
    text: '---\ntitle: Voice\n---\n# Voice\n\n## Rules\n\n- No dashes, no hype, no exclamation marks.\n\n## Words you avoid\n\n- synergy, revolutionary\n',
  }, ALICE);
  await writeFile(db, WS1, {
    path: BRAND_VERIFICATION_SKILL_PATH,
    text: brandVerificationSkillTemplate(),
  }, ALICE);

  // Joint-governance brand verification skill can NEVER use the owner exception even if someone puts owner in frontmatter.
  const bvProp = await propose(db, WS1, {
    path: BRAND_VERIFICATION_SKILL_PATH,
    replace: brandVerificationSkillTemplate() + '\n- Extra note\n',
    reason: 'Tweak brand check',
  }, ALICE, { origin: 'person', requireEvidence: false, match: false });
  await assert.rejects(
    () => decideProposal(db, WS1, bvProp.proposal.id, 'accept', ALICE),
    (e) => e.code === 'second_reviewer_required',
  );

  // Bad draft fails with specific findings (avoided word, em dash, exclamation, unsourced numeric claim).
  const bad = await runBrandVerification(db, WS1, {
    draft: 'Our revolutionary tool — boosts pipeline by 300% overnight! Best-in-class synergy.',
    assetType: 'blog',
    audience: 'RevOps leaders',
  });
  assert.equal(bad.verdict, 'fail');
  assert.equal(bad.can_publish, false);
  assert.equal(bad.can_modify_brand, false);
  assert.ok(bad.findings.some((f) => f.category === 'vocabulary' && /revolutionary|synergy/i.test(f.message)));
  assert.ok(bad.findings.some((f) => f.category === 'voice'));
  assert.ok(bad.findings.some((f) => f.category === 'supported_claims'));

  // Clean, grounded draft passes.
  const good = await runBrandVerification(db, WS1, {
    draft: 'Harborline gives RevOps leaders an open-source foundation for customer context. Teams cut weekly CRM cleanup (source: Harborline pilot, Nov 2026).',
    assetType: 'blog',
    audience: 'RevOps leaders',
  });
  assert.equal(good.verdict, 'pass');
  assert.equal(good.can_publish, false);
  assert.equal(good.can_modify_brand, false);

  // Brand file was never modified by running verification.
  const brandAfter = await getFile(db, WS1, BRAND_PATH, ALICE);
  assert.equal(brandAfter.version, 1);

  // Pure helper also works standalone.
  const direct = verifyDraftAgainstBrand({
    draft: 'A revolutionary pitch!',
    brandText: '## Words you avoid\n- revolutionary\n',
    voiceText: '- No exclamation marks.\n',
  });
  assert.equal(direct.verdict, 'fail');
});

test('GET-1975: motions carry owner, audience, outcome, stages, handoffs, assets, CTAs, tracking, success measures, review rhythm and related skills', async () => {
  const db = twoWorkspaceDb();
  await migrateBrain(db, WS1);

  const md = renderMotionFile({
    title: 'Organic YouTube',
    owner: 'u-alice',
    audience: 'RevOps leads and GTM engineers',
    outcome: 'Inbound trial signups and GitHub stars',
    review_rhythm: 'Weekly',
    stages: ['Discovery video', 'Companion guide', 'GitHub repo', 'Team trial'],
    assets: ['Weekly GTM Breakdown video', 'Companion markdown guide'],
    calls_to_action: ['Star on GitHub', 'Clone open-source foundation'],
    handoffs: ['High-intent viewers -> Inbound sales motion (Owner: Bob Mercer)'],
    tracking: ['UTM links', 'GitHub referral traffic'],
    success_measures: ['Watch time > 45%', 'Weekly repo installs'],
    related_skills: ['brain/skills/youtube-script.md', 'brain/skills/brand-verification.md'],
  });

  await writeFile(db, WS1, { path: 'brain/motions/organic-youtube.md', text: md }, ALICE);
  const parsed = parseMotionFile({ path: 'brain/motions/organic-youtube.md', body: md });
  assert.equal(parsed.owner, 'u-alice');
  assert.equal(parsed.review_rhythm, 'Weekly');
  assert.deepEqual(parsed.stages, ['Discovery video', 'Companion guide', 'GitHub repo', 'Team trial']);
  assert.deepEqual(parsed.handoffs, ['High-intent viewers -> Inbound sales motion (Owner: Bob Mercer)']);

  const motions = await listBrainMotions(db, WS1);
  assert.equal(motions.length, 1);
  assert.equal(motions[0].owner_name, 'Alice Lind');
  assert.equal(motions[0].related_skills.length, 2);
});
