// GET-1700: the RevOps skills export to their own repo. Builds into a temp dir; touches no repo.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { HIDDEN_SYSTEM_SKILLS } from '../src/lib/systemSkills.mjs';
import { parseSkillFile } from '../src/lib/skillFile.mjs';

const HAS_PUBLIC_EXPORT = existsSync(new URL('../../../scripts/lib/public-export.mjs', import.meta.url));
if (!HAS_PUBLIC_EXPORT) {
  test('revopsSkillsExport skipped in public mirror (scripts/lib/public-export.mjs is private)', { skip: true }, () => {});
  process.exit(0);
}
const { publishedSkills, claudeSkillFile, writeExport, scanExport, writePluginSkills, routingText } = await import('../../../scripts/export-revops-skills.mjs');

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

// GET-1710: the Root plugin ships the same skills; the retired rep skills and their tools are gone.
test('the Root plugin gets every published skill and a routing text that names only them', () => {
  const out = mkdtempSync(join(tmpdir(), 'root-plugin-test-'));
  try {
    const { skills, files } = writePluginSkills(out);
    assert.deepEqual(skills, publishedSkills().map(s => s.slug));
    for (const s of skills) assert.ok(existsSync(join(out, `plugins/root/skills/${s}/SKILL.md`)), s);
    const routing = readFileSync(join(out, 'plugins/root/hooks/routing.concise.txt'), 'utf8');
    const named = [...routing.matchAll(/\/root:([a-z0-9-]+)/g)].map(m => m[1]).filter(n => n !== 'login');
    assert.deepEqual([...new Set(named)].sort(), [...skills].sort());
    for (const gone of ['record_insight', 'add_note', 'save_note', 'record_closed_deals', 'set_icp', 'get_account', 'save_page', '/root:focus', '/root:brief']) {
      assert.ok(!routing.includes(gone), gone);
    }
    assert.ok(!/—/.test(routing), 'no em dashes');
    assert.match(readFileSync(join(out, `plugins/root/skills/${skills[0]}/SKILL.md`), 'utf8'), /useroothq\/root-plugin/);
    assert.deepEqual(scanExport(out, files), []);
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
});

test('the routing text lists only tools the MCP server lists by default', (t) => {
  const server = fileURLToPath(new URL('../../mcp/src/server.js', import.meta.url));
  if (!existsSync(server)) return t.skip('no MCP server in this checkout');
  // In a child process: the server keeps handles open, and this test run must end.
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', `const { CORE_TOOLS } = await import(${JSON.stringify(server)}); process.stdout.write(JSON.stringify([...CORE_TOOLS])); process.exit(0);`],
    { env: { ...process.env, ROOT_API_KEY: process.env.ROOT_API_KEY ?? 'k' }, encoding: 'utf8', timeout: 60000 });
  if (r.status !== 0) return t.skip(`MCP server did not load: ${r.stderr.slice(0, 300)}`);
  const core = JSON.parse(r.stdout);
  const routing = routingText(publishedSkills());
  const tools = routing.slice(routing.indexOf('## The tools under them')).match(/`([a-z_]+)`/g).map(x => x.slice(1, -1));
  for (const tool of tools) assert.ok(core.includes(tool), tool);
});

test('the plugin routing text keeps reports in the Brain and points at Why Root (GET-1897)', () => {
  const routing = routingText(publishedSkills());
  assert.match(routing, /brain \{ action: "report", kind, title, text \}/);
  assert.match(routing, /settings\?section=integrations/);
  assert.match(routing, /skills \{ topic: "why root" \}/);
  assert.doesNotMatch(routing, /not saved into Root/);
  assert.ok(!publishedSkills().some((s) => s.slug === 'why-root'));
});
