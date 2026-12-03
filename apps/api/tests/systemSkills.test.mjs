// System skills (GET-1338): the skills every workspace has, shipped as files. They load in order, every
// reference a skill points to exists, a team skill with the same name takes over, and a copy fits in one
// skill.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadSystemSkills, unshadowed, skillText, referenceOf, fullText, systemRow, isSystemId } from '../src/lib/systemSkills.mjs';

const skills = loadSystemSkills();

test('the system skills load in their order: the tools, then the GTM jobs (GET-1383)', () => {
  // The two Artifacts builders are shipped but not served while Artifacts is hidden (GET-1489).
  assert.deepEqual(skills.map(s => s.title), ['Create skill', 'ICP review', 'Classify and score accounts', 'Coach reps from their calls', 'Keep the CRM clean',
    'Objections', 'Pre-meeting brief', 'Win/loss', 'Pipeline review', 'Forecast', 'Deals going quiet', 'GTM audit']);
  for (const s of skills) {
    assert.ok(isSystemId(s.id), s.id);
    assert.ok(s.description.length > 200 && s.description.length <= 1024, `${s.title}: description is ${s.description.length} chars`);
    assert.ok(!/[<>]/.test(s.description), `${s.title}: no angle brackets in the description`);
    assert.ok(!s.body.startsWith('---'), `${s.title}: header parsed off the body`);
  }
});

test('every reference file a skill names exists, and each one is named by its skill', () => {
  for (const s of skills) {
    const named = new Set([...s.body.matchAll(/references\/([a-z0-9-]+\.md)/g)].map(m => m[1]));
    for (const n of named) assert.ok(s.references[n], `${s.title} points to references/${n}, which is missing`);
    for (const r of Object.keys(s.references)) assert.ok(named.has(r), `${s.title} carries references/${r} but never says when to open it`);
  }
});

test('an agent opening a skill sees how to open its references', () => {
  const s = skills.find(x => x.slug === 'build-icp');
  const text = skillText(s);
  assert.match(text, /my_desk \{ skill: "system:build-icp", reference: "<name>" \}/);
  assert.match(text, /references\/icp-layout\.md/);
  assert.ok(referenceOf(s, 'references/page-templates.md'));
  assert.ok(referenceOf(s, 'page-templates.md'));
  assert.equal(referenceOf(s, 'nope.md'), null);
});

test('a team or personal skill with the same name takes over, case and spaces aside', () => {
  const left = unshadowed(skills, [{ kind: 'skill', title: '  icp review ' }, { kind: 'pin', title: 'Create skill' }]);
  assert.ok(!left.some(s => s.title === 'ICP review'));
  assert.ok(left.some(s => s.title === 'Create skill'), 'a guideline with the name does not take over');
});

test("a copy carries when it's used and every reference, and fits in one skill", () => {
  for (const s of skills) {
    const text = fullText(s);
    assert.ok(text.startsWith(`# ${s.title}\n\n**When to use:** ${s.description}\n`), `${s.title}: copy opens with its title and when it's used`);
    for (const r of Object.keys(s.references)) assert.ok(text.includes(`## Appendix: ${r.replace(/\.md$/, '')}`));
    assert.ok(text.length <= 65536, `${s.title}: copy is ${text.length} chars`);
  }
});

test('the Artifacts row is read-only and for everyone', () => {
  const row = systemRow(skills[0]);
  assert.equal(row.system, true);
  assert.equal(row.own, false);
  assert.equal(row.audience, 'Everyone');
  assert.deepEqual(row.references, ['description-patterns.md', 'skill-anatomy.md', 'tool-map.md']);
  assert.deepEqual(row.shared, []);
  const faces = systemRow(skills[0], [{ id: 'u1', name: 'Olive', avatar: 'o.png', roles: ['sdr'] }]).shared;
  assert.deepEqual(faces, [{ id: 'u1', name: 'Olive', avatar: 'o.png' }], 'everyone in the workspace, as faces');
});

test('a missing directory loads nothing instead of failing', () => {
  assert.deepEqual(loadSystemSkills('/nonexistent/system-skills/'), []);
});
