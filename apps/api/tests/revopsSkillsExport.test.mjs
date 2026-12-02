// GET-1700: the RevOps skills export to their own repo. Builds into a temp dir; touches no repo.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { publishedSkills, claudeSkillFile, writeExport, scanExport } from '../../../scripts/export-revops-skills.mjs';
import { HIDDEN_SYSTEM_SKILLS } from '../src/lib/systemSkills.mjs';
import { parseSkillFile } from '../src/lib/skillFile.mjs';

test('every visible system skill is published, no hidden one is', () => {
  const slugs = publishedSkills().map(s => s.slug);
  assert.ok(slugs.length >= 10);
  for (const h of HIDDEN_SYSTEM_SKILLS) assert.ok(!slugs.includes(h), h);
  assert.ok(slugs.includes('forecast'));
});

test('a published SKILL.md is a valid Claude skill: lowercase name, description, body kept', () => {
  for (const s of publishedSkills()) {
    const { meta, body } = parseSkillFile(claudeSkillFile(s));
    assert.match(meta.name, /^[a-z0-9-]{1,64}$/);
    assert.equal(meta.name, s.slug);
    assert.ok(body.length > 100, s.slug);
  }
});

test('the export writes the plugin layout, a README and the license, and scans clean', () => {
  const out = mkdtempSync(join(tmpdir(), 'revops-skills-test-'));
  try {
    const { skills, files } = writeExport(out, { sha: 'abc1234def' });
    assert.ok(existsSync(join(out, '.claude-plugin/marketplace.json')));
    const plugin = JSON.parse(readFileSync(join(out, 'plugins/revops-skills/.claude-plugin/plugin.json'), 'utf8'));
    assert.equal(plugin.name, 'revops-skills');
    assert.match(readFileSync(join(out, 'README.md'), 'utf8'), /abc1234def/);
    assert.ok(existsSync(join(out, `plugins/revops-skills/skills/${skills[0]}/SKILL.md`)));
    assert.ok(files.includes('LICENSE'));
    // GET-1711: the skills run in the user's agent; a Play's playbook is not part of a skill.
    assert.ok(!files.some(f => f.endsWith('/workflow.md')), 'no workflow.md');
    assert.doesNotMatch(readFileSync(join(out, 'README.md'), 'utf8'), /Plays|workflow\.md/);
    assert.deepEqual(scanExport(out, files), []);
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
});
