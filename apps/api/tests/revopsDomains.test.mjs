// GET-1921: every audit area, every audit rule and every system skill belongs to one of the ten RevOps
// domains. A new area or skill without one fails here, before it ships.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isRevopsDomain, domainForAuditArea } from '@useroothq/core';
import { RULES, AREAS } from '../src/lib/gtmAudit/rules.mjs';
import { loadSystemSkills } from '../src/lib/systemSkills.mjs';
import { parseSkillFile } from '../src/lib/skillFile.mjs';

const SKILLS = fileURLToPath(new URL('../src/systemSkills/', import.meta.url));
// Skills about Root itself rather than a part of the revenue system. Each says `domain: none`.
const META_SKILLS = new Set(['create-skill', 'why-root']);

test('every audit area has a domain', () => {
  for (const { area } of AREAS) assert.ok(domainForAuditArea(area), `audit area ${area} has no RevOps domain`);
});

test('every audit rule has a domain, through its area', () => {
  for (const r of RULES) assert.ok(domainForAuditArea(r.area), `${r.id} (area ${r.area}) has no RevOps domain`);
});

test('every system skill names its domain in its front matter, hidden ones too', () => {
  const slugs = readdirSync(SKILLS, { withFileTypes: true }).filter(d => d.isDirectory()).map(d => d.name);
  assert.ok(slugs.length > 5);
  for (const slug of slugs) {
    const { meta } = parseSkillFile(readFileSync(join(SKILLS, slug, 'SKILL.md'), 'utf8'));
    const d = String(meta.domain ?? '').trim();
    if (META_SKILLS.has(slug)) assert.equal(d, 'none', `${slug} is about Root itself: domain: none`);
    else assert.ok(isRevopsDomain(d), `${slug}/SKILL.md needs domain: <one of the ten>, has "${d}"`);
  }
});

test('the loaded skill carries its domain, null for a meta skill', () => {
  const skills = loadSystemSkills();
  assert.equal(skills.find(s => s.slug === 'pipeline-review').domain, 'pipeline');
  assert.equal(skills.find(s => s.slug === 'keep-the-crm-clean').domain, 'crm-data');
  assert.equal(skills.find(s => s.slug === 'create-skill').domain, null);
});
