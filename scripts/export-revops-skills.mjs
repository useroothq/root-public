#!/usr/bin/env node
// Export the RevOps skills to their own repo (GET-1700).
//
// The skills are written once, here, in apps/api/src/systemSkills/: that is where Root serves them to
// agents (my_desk). This script copies them into the layout of the public `revops-skills` repo, so
// people can read, install and judge the skills on their own. Nobody edits that repo by hand: every
// change comes from here, like the open-source mirror.
//
//   node scripts/export-revops-skills.mjs --out <dir>     write the repo's files into <dir>
//   node scripts/export-revops-skills.mjs --plugin <dir>  write the Root plugin's skills and routing text (GET-1710)
//   node scripts/export-revops-skills.mjs --check         build into a temp dir and scan it; write nothing
//
// What goes out: each skill's SKILL.md (front matter rewritten to the Claude skill format: a
// lowercase name and the description), its tests.md and references/. Hidden skills stay
// in (HIDDEN_SYSTEM_SKILLS). The audit's rubric (thresholds, check code) is not a skill and never goes.
// The output is scanned with the same forbidden_in_tree patterns as the open-source export; a hit
// fails the run and nothing is written.

import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { execFileSync } from 'node:child_process';
import { REPO, forbiddenPatterns, allowedIn } from './lib/public-export.mjs';
import { parseSkillFile } from '../apps/api/src/lib/skillFile.mjs';
import { HIDDEN_SYSTEM_SKILLS } from '../apps/api/src/lib/systemSkills.mjs';

const SRC = join(REPO, 'apps/api/src/systemSkills');
const PLUGIN = 'plugins/revops-skills';
const REPO_URL = 'https://github.com/useroothq/revops-skills';

/** YAML-safe one-line string. */
const yaml = (s) => JSON.stringify(String(s ?? ''));

/** The skills to publish, in the order Root lists them. */
export function publishedSkills(src = SRC, hidden = HIDDEN_SYSTEM_SKILLS) {
  return readdirSync(src)
    .filter((slug) => statSync(join(src, slug)).isDirectory() && !hidden.has(slug) && existsSync(join(src, slug, 'SKILL.md')))
    .map((slug) => {
      const { meta, body } = parseSkillFile(readFileSync(join(src, slug, 'SKILL.md'), 'utf8'));
      return { slug, title: meta.name ?? slug, description: meta.description ?? '', order: Number(meta.order ?? 99), match: meta.match ?? null, body, listed: String(meta.listed ?? '').trim() !== 'false' };
    })
    // An unlisted skill (Why Root, GET-1892) is how Root answers about itself: served, never published.
    .filter((s) => s.listed)
    .sort((a, b) => a.order - b.order || a.slug.localeCompare(b.slug));
}

/** A SKILL.md in the Claude skill format: name is the folder's slug, the rest kept as metadata. */
export function claudeSkillFile(skill) {
  if (!/^[a-z0-9-]{1,64}$/.test(skill.slug)) throw new Error(`${skill.slug}: a skill name must be lowercase letters, digits and hyphens`);
  if (!skill.description || skill.description.length > 1024) throw new Error(`${skill.slug}: the description must be 1 to 1024 characters`);
  const lines = ['---', `name: ${skill.slug}`, `description: ${yaml(skill.description)}`, 'metadata:', `  title: ${yaml(skill.title)}`];
  if (skill.match) lines.push(`  match: ${yaml(Array.isArray(skill.match) ? skill.match.join(', ') : skill.match)}`);
  lines.push('  source: "Root (https://github.com/useroothq/revops-skills)"', '---', '');
  return `${lines.join('\n')}${skill.body.trim()}\n`;
}

const README = (skills, sha) => `# RevOps skills

The skills Root's agents use to run revenue operations: build the ICP from real deals, review the
pipeline from the evidence, forecast from what buyers said, find the real reason deals are won or lost,
keep the CRM clean, coach reps from their calls.

They are the same skills Root serves to your agent. This repo exists so you can read them, install them
and judge them on their own. It is generated from Root's source on every change
(source commit \`${sha}\`); please open issues here, but changes land in Root.

## The skills

| Skill | What it does |
| --- | --- |
${skills.map((s) => `| [${s.title}](${PLUGIN}/skills/${s.slug}/SKILL.md) | ${s.description.replace(/\|/g, '\\|').split(/(?<=\.)\s/)[0]} |`).join('\n')}

Each skill folder holds the skill itself (\`SKILL.md\`: what it needs, how to think about the job, what
you can make with it, how to do each), and for some a \`tests.md\` and \`references/\`.

## Where they run

In your own agent: Claude Code, Claude or ChatGPT. The agent does the work and writes the result where
it works (an artifact, a canvas, a markdown file). To run one every week, schedule it in your agent (for
example a Claude Code scheduled task).

## What they need

Each skill opens with **What this skill needs**: the data it reads (CRM deals and stage history, calls,
emails, calendar, the GTM Brain) and the Root tools it calls. Your agent checks that first, with
\`whoami\`, and tells you what is missing and how to connect it before it runs. The tools come from Root
over MCP: the GTM Brain (your ICP, positioning and how you sell), the Context Graph (accounts, people,
deals and what was said on calls and in emails) and metrics computed in code. When Root has no CRM
synced, a skill reads from your agent's own CRM connector (HubSpot or Salesforce) instead.

Without Root, a skill is still a written method: read it, adapt it, or point it at your own tools.

## Install

**Claude Code**

\`\`\`bash
claude plugin marketplace add useroothq/revops-skills
claude plugin install revops-skills@revops-skills
\`\`\`

Or copy one folder from \`${PLUGIN}/skills/\` into \`~/.claude/skills/\`.

**Claude (claude.ai and desktop)**: zip a skill's folder and upload it under Settings, Capabilities, Skills.

**Other agents**: each \`SKILL.md\` is plain markdown with a short YAML header. Give it to your agent as
instructions, or load it the way your agent loads skills.

## License

AGPL-3.0, the same as Root.
`;

/** Write the repo's files into `out`. Returns the list of files written, relative to `out`. */
export function writeExport(out, { src = SRC, sha = 'unknown' } = {}) {
  const skills = publishedSkills(src);
  const files = [];
  const put = (rel, text) => { const p = join(out, rel); mkdirSync(join(p, '..'), { recursive: true }); writeFileSync(p, text); files.push(rel); };
  for (const s of skills) {
    const dir = `${PLUGIN}/skills/${s.slug}`;
    put(`${dir}/SKILL.md`, claudeSkillFile(s));
    for (const extra of ['tests.md']) {
      if (existsSync(join(src, s.slug, extra))) put(`${dir}/${extra}`, readFileSync(join(src, s.slug, extra), 'utf8'));
    }
    if (existsSync(join(src, s.slug, 'references'))) {
      for (const f of readdirSync(join(src, s.slug, 'references'))) put(`${dir}/references/${f}`, readFileSync(join(src, s.slug, 'references', f), 'utf8'));
    }
  }
  put(`${PLUGIN}/.claude-plugin/plugin.json`, `${JSON.stringify({
    name: 'revops-skills', description: 'The RevOps skills Root\'s agents use: ICP, pipeline review, forecast, win/loss, CRM hygiene, call coaching.',
    version: `0.1.0+${sha.slice(0, 7)}`, author: { name: 'Root' }, homepage: REPO_URL, license: 'AGPL-3.0',
  }, null, 2)}\n`);
  put('.claude-plugin/marketplace.json', `${JSON.stringify({
    name: 'revops-skills', owner: { name: 'Root' },
    plugins: [{ name: 'revops-skills', source: `./${PLUGIN}`, description: 'The RevOps skills Root\'s agents use.' }],
  }, null, 2)}\n`);
  put('README.md', README(skills, sha));
  cpSync(join(REPO, 'LICENSE'), join(out, 'LICENSE'));
  files.push('LICENSE');
  return { skills: skills.map((s) => s.slug), files };
}

// GET-1710: the Root plugin (useroothq/root-plugin) ships the same skills next to the connector, so a
// user who installs Root gets the RevOps skills, not the retired rep skills. The plugin's skills folder
// and its SessionStart routing text are generated here; the rest of the plugin (plugin.json, login,
// hooks.json, the icon) stays hand-written in that repo.
export const ROOT_PLUGIN = 'plugins/root';

/** The SessionStart text: which skill does which job, the tools under them, and the contract. */
export function routingText(skills) {
  const rows = skills.map((s) => `- ${s.title}: \`/root:${s.slug}\`. ${s.description.split(/(?<=\.)\s/)[0]}`);
  return `# Root: the revenue layer for this workspace

Root holds the company's GTM Brain (ICP, positioning, how it sells) and the Context Graph (accounts,
people, deals and what was said on calls and in emails), plus metrics computed in code. Use Root's
record and numbers, not raw CRM rows or general knowledge.

## First move
Call \`whoami\`. It says who you are, what is set up, which tools you have and \`next_steps\`.
- Root tools missing or answering 401: tell the user to run \`/root:login\`.
- Setup not done: offer the first item of \`next_steps\` in one line, then help with what they asked.

## The skills
Each skill opens with what it needs; check that with \`whoami\` before running it. Say the job and
the skill fires; the user never has to say "Root".
- Before the result, two short lines: what you are running it on right now, and what this job gains
  once the missing source (email, a note-taker, the CRM sync) is connected to Root, with the link
  https://app.useroothq.com/settings?section=integrations. Then run it with what you have.
- Hand the result over as a document where you work (an artifact, a canvas, a file), then keep it:
  \`brain { action: "report", kind, title, text }\` saves it in the GTM Brain at
  brain/reports/<kind>/<day>-<title>.md. Tell the user the path.
- Asked why connect data to Root, why not just you, or whether their data is safe: open
  \`skills { topic: "why root" }\` first.
${rows.join('\n')}

## The tools under them
\`whoami\` · \`search\` · \`find\` · \`brief\` · \`conversations\` · \`sql\` · \`brain\` · \`score\` · \`record\` · \`metrics\` · \`skills\`
Call a tool directly only for one quick move: look up an account with \`brief\`, or \`record\` what
happened the moment you learn it. Anything larger goes through a skill.

## The contract
Root counts; you never do. Every number comes from a tool, so narrate it and do no arithmetic on it.
You observe and Root derives: \`record\` against a precise focus (an email, a LinkedIn URL, a domain or
an entity id), never a bare name, and never merge identities yourself. Reports are drawn where you
work and kept in the GTM Brain under brain/reports/; the GTM audit is kept by Root at brain/audits/.
`;
}

/** Write the Root plugin's generated part into \`out\` (a root-plugin checkout). */
export function writePluginSkills(out, { src = SRC } = {}) {
  const skills = publishedSkills(src);
  const files = [];
  const put = (rel, text) => { const p = join(out, rel); mkdirSync(join(p, '..'), { recursive: true }); writeFileSync(p, text); files.push(rel); };
  for (const s of skills) {
    const dir = `${ROOT_PLUGIN}/skills/${s.slug}`;
    put(`${dir}/SKILL.md`, claudeSkillFile(s).replace('source: "Root (https://github.com/useroothq/revops-skills)"', 'source: "Root (https://github.com/useroothq/root-plugin)"'));
    if (existsSync(join(src, s.slug, 'tests.md'))) put(`${dir}/tests.md`, readFileSync(join(src, s.slug, 'tests.md'), 'utf8'));
    if (existsSync(join(src, s.slug, 'references'))) {
      for (const f of readdirSync(join(src, s.slug, 'references'))) put(`${dir}/references/${f}`, readFileSync(join(src, s.slug, 'references', f), 'utf8'));
    }
  }
  put(`${ROOT_PLUGIN}/hooks/routing.concise.txt`, routingText(skills));
  return { skills: skills.map((s) => s.slug), files };
}

/** The forbidden_in_tree scan over the exported files. Returns the hits. */
export function scanExport(out, files) {
  const hits = [];
  for (const rel of files) {
    const text = readFileSync(join(out, rel), 'utf8');
    for (const p of forbiddenPatterns()) {
      if (allowedIn(p, rel)) continue;
      p.re.lastIndex = 0;
      if (p.re.test(text)) hits.push({ file: rel, reason: p.reason });
    }
  }
  return hits;
}

const sourceSha = () => { try { return execFileSync('git', ['rev-parse', 'HEAD'], { cwd: REPO }).toString().trim(); } catch { return 'unknown'; } };

if (import.meta.url === `file://${process.argv[1]}`) {
  const args = process.argv.slice(2);
  const check = args.includes('--check');
  const outArg = args.includes('--out') ? args[args.indexOf('--out') + 1] : null;
  const pluginArg = args.includes('--plugin') ? args[args.indexOf('--plugin') + 1] : null;
  if (!check && !outArg && !pluginArg) { console.error('usage: export-revops-skills.mjs --out <dir> | --plugin <root-plugin dir> | --check'); process.exit(2); }
  const staging = mkdtempSync(join(tmpdir(), 'revops-skills-'));
  try {
    if (pluginArg) {
      const { skills, files } = writePluginSkills(staging);
      const hits = scanExport(staging, files);
      if (hits.length) { for (const h of hits) console.error(`  forbidden: ${h.file} (${h.reason})`); process.exit(1); }
      if (!existsSync(join(pluginArg, ROOT_PLUGIN, '.claude-plugin/plugin.json'))) { console.error(`${pluginArg} is not a root-plugin checkout`); process.exit(2); }
      // The skills folder is generated whole: a retired skill disappears.
      rmSync(join(pluginArg, ROOT_PLUGIN, 'skills'), { recursive: true, force: true });
      for (const rel of files) { mkdirSync(join(pluginArg, rel, '..'), { recursive: true }); cpSync(join(staging, rel), join(pluginArg, rel)); }
      console.log(`root-plugin: ${skills.length} skills, ${files.length} files, scan clean, written to ${pluginArg}`);
      process.exit(0);
    }
    const { skills, files } = writeExport(staging, { sha: sourceSha() });
    const hits = scanExport(staging, files);
    if (hits.length) {
      for (const h of hits) console.error(`  forbidden: ${h.file} (${h.reason})`);
      console.error(`revops-skills export blocked: ${hits.length} hit(s)`);
      process.exit(1);
    }
    if (outArg) {
      // Replace what the generator owns; leave the target's .git alone.
      for (const top of ['plugins', '.claude-plugin', 'README.md', 'LICENSE']) rmSync(join(outArg, top), { recursive: true, force: true });
      for (const rel of files) { mkdirSync(join(outArg, rel, '..'), { recursive: true }); cpSync(join(staging, rel), join(outArg, rel)); }
    }
    console.log(`revops-skills: ${skills.length} skills, ${files.length} files, scan clean${outArg ? `, written to ${relative(process.cwd(), outArg) || '.'}` : ''}`);
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
}
