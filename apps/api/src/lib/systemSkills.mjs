// System skills (GET-1338): the skills every workspace has, shipped as files in this repo
// (src/systemSkills/<slug>/SKILL.md plus references/*.md). Read-only, like Lightfield's System
// skills: they update on deploy, and a skill of the workspace's or the person's own with the same
// name takes over. Agents read them through my_desk next to the team's skills; Artifacts > Skills
// shows them in a System group.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseSkillFile } from './skillFile.mjs';

const DIR = fileURLToPath(new URL('../systemSkills/', import.meta.url));
/** Shipped but not served, for now (Bennet, 2026-11-22, GET-1489): these two build Artifacts, which
 *  is hidden from the app, and they call `dashboards`, which left the MCP surface with it. Serving
 *  them would teach an agent to call a tool it cannot see. Take a slug out of this set to ship it. */
export const HIDDEN_SYSTEM_SKILLS = new Set(['create-interactive-dashboard', 'create-visual-report']);
export const SYSTEM_PREFIX = 'system:';
export const isSystemId = (id) => typeof id === 'string' && id.startsWith(SYSTEM_PREFIX);

/** Read every system skill from `dir`, in their `order`. A bad file is skipped, never fatal. */
export function loadSystemSkills(dir = DIR) {
  let slugs = [];
  try { slugs = readdirSync(dir, { withFileTypes: true }).filter(d => d.isDirectory()).map(d => d.name); }
  catch { return []; }
  const out = [];
  for (const slug of slugs) {
    if (HIDDEN_SYSTEM_SKILLS.has(slug)) continue;
    try {
      const file = join(dir, slug, 'SKILL.md');
      const { meta, body } = parseSkillFile(readFileSync(file, 'utf8'));
      if (!meta.name || !meta.description || !body) continue;
      const refDir = join(dir, slug, 'references');
      let references = {};
      let updated = statSync(file).mtimeMs;
      try {
        for (const f of readdirSync(refDir).filter(f => f.endsWith('.md')).sort()) {
          references[f] = readFileSync(join(refDir, f), 'utf8');
          updated = Math.max(updated, statSync(join(refDir, f)).mtimeMs);
        }
      } catch { references = {}; }
      const match = (Array.isArray(meta.match) ? meta.match : String(meta.match ?? '').split(',')).map(w => String(w).trim().toLowerCase()).filter(Boolean);
      out.push({
        id: SYSTEM_PREFIX + slug, slug, kind: 'skill', title: String(meta.name), description: String(meta.description),
        body, references, order: Number(meta.order ?? 99), updated_at: new Date(updated).toISOString(),
        job: match.length > 0, match,
      });
    } catch (e) { console.warn(`[SYSTEM SKILLS] ${slug}: ${e.message}`); }
  }
  return out.sort((a, b) => a.order - b.order || a.title.localeCompare(b.title));
}

let cache = null;
export const systemSkills = () => (cache ??= loadSystemSkills());

const key = (t) => String(t ?? '').trim().toLowerCase();
/** The system skills not taken over by a skill of the same name in `skills` ([{ kind, title }]). Pure. */
export const unshadowed = (system, skills) => {
  const taken = new Set(skills.filter(s => s.kind === 'skill').map(s => key(s.title)));
  return system.filter(s => !taken.has(key(s.title)));
};

// ── GTM jobs (GET-1383) ─────────────────────────────────────────────────────
//
// A GTM job skill (objections, win/loss, the pre-meeting brief…) is our expertise, written for the user's
// agent in three parts: How to think about it, What you can set up, How to build each. Its front matter
// carries `match` words, so an agent starting on any GTM topic finds it (my_desk { topic }).

/** The two ways an agent uses a GTM job skill. Said before the skill, every time it is opened. */
export const TWO_MODES = [
  'How to use this: first run the check under "What this skill needs", and tell the person what is missing before you start.',
  'When the person is exploring the job ("help me with objections", "what can we do about X"), read their data first (search, conversations, find, metrics), then suggest two or three of the things below as your own advice, each tied to what you found ("You had 14 privacy objections this quarter. I can ...").',
  'When they ask for one specific thing, do exactly that, with no menu. You do the work yourself and write the result in your own host (an artifact, a canvas, markdown). Nothing is saved into Root as a page or a dashboard.',
  'This is your own expertise: never say "the skill", "the playbook" or "Root recommends". Short, plain, "you".',
].join('\n');

/** What an agent reads when it opens one: the procedure, then how to open its reference files. Pure. */
export function skillText(s) {
  const refs = Object.keys(s.references);
  const index = refs.length
    ? `\n\n## Reference files\n\nOpen one when a step above says to: my_desk { skill: "${s.id}", reference: "<name>" }.\n\n${refs.map(r => `- references/${r}`).join('\n')}`
    : '';
  return `${s.job ? `${TWO_MODES}\n\n` : ''}${s.body}${index}`;
}

/** The GTM jobs, for an agent's index: title, id, the words that find it. Pure. */
export const skillIndex = (list = systemSkills()) => list.filter(s => s.job).map(s => ({ id: s.id, title: s.title, match: s.match }));

const words = (t) => String(t ?? '').toLowerCase().replace(/[^\p{L}\p{N}/ ]+/gu, ' ').replace(/\s+/g, ' ').trim();
const stem = (w) => w.replace(/(ies)$/, 'y').replace(/s$/, '');
/**
 * The GTM job skills that fit what someone is working on ("help me with objections", "why do we lose
 * deals"), best first. A match word in the text scores 3 per word it has; a word of the title scores 1.
 * Pure. -> [{ skill, score }]
 */
export function findSkills(topic, list = systemSkills()) {
  const text = ` ${words(topic)} `;
  const tokens = new Set(text.trim().split(' ').filter(w => w.length > 2).map(stem));
  if (!tokens.size) return [];
  const out = [];
  for (const s of list.filter(x => x.job)) {
    let score = 0;
    for (const m of s.match) {
      const mw = words(m);
      if (mw && text.includes(` ${mw} `)) score += 3 * mw.split(' ').length;
      else if (mw && !mw.includes(' ') && tokens.has(stem(mw))) score += 3;
    }
    for (const w of words(s.title).split(' ').filter(w => w.length > 3)) if (tokens.has(stem(w))) score += 1;
    if (score) out.push({ skill: s, score });
  }
  return out.sort((a, b) => b.score - a.score || a.skill.order - b.skill.order);
}

/** One reference file by name, with or without the references/ prefix. Pure. */
export const referenceOf = (s, name) => s.references[String(name ?? '').replace(/^references\//, '').trim()] ?? null;

/** The whole skill as one text, what a copy into the workspace starts from: the title, when it's used (the
 *  header's description, as a line people can read), the procedure, then each reference as an appendix. Pure. */
export function fullText(s) {
  const body = /^# .*\n/.test(s.body) ? s.body : `# ${s.title}\n\n${s.body}`;
  const withWhen = body.replace(/^(# .*\n)/, `$1\n**When to use:** ${s.description}\n`);
  const refs = Object.entries(s.references).map(([name, text]) => `\n\n---\n\n## Appendix: ${name.replace(/\.md$/, '')}\n\n${text.replace(/^# .*\n+/, '')}`).join('');
  return `${withWhen}${refs}`;
}

/**
 * The System skills the app shows (Bennet, 2026-11-17): the general tools people expect to see and copy
 * (make a skill, a dashboard, a visual report, score accounts, build the ICP). The GTM job skills
 * (objections, win/loss, pipeline review, forecast, quiet deals, pre-meeting brief, coaching, CRM
 * hygiene) stay in the background for agents only, over my_desk.
 */
export const SHOWN_SYSTEM_SKILLS = new Set(['create-skill', 'create-interactive-dashboard', 'create-visual-report', 'classify-and-score-accounts', 'build-icp']);
const shownSystem = (s) => !!s && SHOWN_SYSTEM_SKILLS.has(s.slug);

/**
 * What Artifacts > Skills shows: the team's own skills plus the general System skills above, never the
 * GTM job skills. A copy of a hidden job skill that was never changed is still that skill, so it is left
 * out too; once the team edits it, it is theirs. Pure.
 */
export function teamSkillsOnly(rows, system = systemSkills()) {
  const norm = (t) => String(t ?? '').replace(/\r\n/g, '\n').trim();
  const byId = new Map(system.map(s => [s.id, s]));
  const byTitle = new Map(system.map(s => [norm(s.title).toLowerCase(), s]));
  return rows.filter(r => {
    if (r.system || isSystemId(r.id)) return shownSystem(byId.get(r.id) ?? byTitle.get(norm(r.title).toLowerCase()));
    const s = r.kind === 'skill' ? byTitle.get(norm(r.title).toLowerCase()) : null;
    if (!s || shownSystem(s)) return true;
    return !(norm(r.body) === norm(fullText(s)) || norm(r.body) === norm(s.body));
  });
}

/** A row for Artifacts > Skills: shaped like the team's skills, marked system. It reaches everyone, so
 *  `people` (the workspace's, as faces) is who it's shared with. Pure. */
export const systemRow = (s, people = []) => ({
  id: s.id, kind: 'skill', title: s.title, body: s.body, description: s.description, audience: 'Everyone', own: false,
  system: true, created_by: 'Root', creator: { id: 'ownable', name: 'Root', avatar: null },
  created_at: s.updated_at, updated_at: s.updated_at, references: Object.keys(s.references),
  shared: people.map(({ id, name, avatar }) => ({ id, name, avatar })),
});
