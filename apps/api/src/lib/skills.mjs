// Skills — loading the procedures the agent knows.
//
// A skill is a procedure written in prose. The agent carries every skill's
// DESCRIPTION on every turn (one line each, a few hundred tokens for the whole
// library) and pulls the BODY only when it decides the skill applies. That's the
// progressive disclosure a SKILL.md gets in Claude Code, and it's why a library
// can grow to fifty skills without the prompt growing with it.
//
// Built-ins are files in this repo (./skills/<name>/SKILL.md), seeded into
// workspace_skills on boot. Git is the source of truth; the table is the runtime.
// A workspace can also write its own skills into the same table — same loader,
// same catalog, same execution path — which is the whole reason skills live in
// the DB rather than only on disk.

import { parseSkillFile } from './skillFile.mjs';
import { readdir, readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const SKILLS_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'skills');

// The file format (parseSkillFile) is public — personal-vault sync reads a member's own
// SKILL.md files with it — so it lives in lib/skillFile.mjs (GET-754).
export { parseSkillFile };

// ─── Seeding the built-ins ──────────────────────────────────────────────────

/**
 * Read every ./skills/<name>/SKILL.md and mirror it into workspace_skills as a
 * built-in (workspace_id NULL). Runs on boot, so shipping a skill is shipping a
 * file. Best-effort: a bad skill file must never stop the API from starting.
 */
export async function seedBuiltinSkills(supabase) {
  let dirs;
  try {
    dirs = (await readdir(SKILLS_DIR, { withFileTypes: true }))
      .filter(d => d.isDirectory()).map(d => d.name);
  } catch {
    return 0;   // no skills directory yet
  }

  let seeded = 0;
  for (const dir of dirs) {
    try {
      const { meta, body } = parseSkillFile(await readFile(join(SKILLS_DIR, dir, 'SKILL.md'), 'utf8'));
      const name = String(meta.name ?? dir).trim();
      if (!name || !meta.description || !body) {
        console.warn(`[SKILLS] ${dir}: needs a name, a description and a body — skipped`);
        continue;
      }
      const row = {
        workspace_id:       null,
        name,
        // Two different jobs, deliberately two fields. `description` is what the
        // MODEL reads to decide whether the skill applies — it needs the "use for
        // X, not Y" detail or it picks wrong. `summary` is what a PERSON reads on
        // the card. Shortening the description to make a card look tidy would
        // quietly make the agent worse at choosing.
        description:        String(meta.description),
        summary:            meta.summary ? String(meta.summary) : null,
        body,
        // The department this skill serves (AEs, GTM, RevOps…) — the chip on the card.
        category:           meta.category ? String(meta.category) : null,
        requires_providers: toList(meta['requires-providers']),
        allowed_tools:      toList(meta['allowed-tools']),
        est_cost_usd:       typeof meta['est-cost-usd'] === 'number' ? meta['est-cost-usd'] : null,
        // Which runtime runs it: a built-in with a scripts/ folder or an explicit
        // `runtime: sandbox` is a sandbox skill; everything else is a tool skill.
        runtime:            meta.runtime === 'sandbox' ? 'sandbox' : 'tool',
        entrypoint:         meta.entrypoint ? String(meta.entrypoint) : null,
        required_secrets:   toList(meta['secrets'] ?? meta['requires-secrets']),
        egress_hosts:       toList(meta['egress'] ?? meta['allow-hosts']).map((h) => String(h).trim().toLowerCase()),
        is_builtin:         true,
      };

      // Upsert by hand: ON CONFLICT can't infer the partial unique index that
      // keeps built-in names unique (the one with `WHERE workspace_id IS NULL`).
      const { data: existing } = await supabase
        .from('workspace_skills')
        .select('id').is('workspace_id', null).eq('name', name).maybeSingle();

      let skillId;
      if (existing) {
        const { error } = await supabase.from('workspace_skills').update(row).eq('id', existing.id);
        if (error) throw error;
        skillId = existing.id;
      } else {
        const { data: ins, error } = await supabase.from('workspace_skills').insert(row).select('id').single();
        if (error) throw error;
        skillId = ins.id;
      }
      // Level-3 progressive disclosure: bundle any <skill>/references/*.md so the
      // body can stay lean and the agent pulls depth only when it needs it.
      await seedSkillReferences(supabase, skillId, join(SKILLS_DIR, dir, 'references'));
      // A sandbox skill also carries its runnable folder — scripts/ and assets/.
      await seedSkillFiles(supabase, skillId, join(SKILLS_DIR, dir));
      seeded++;
    } catch (err) {
      console.warn(`[SKILLS] ${dir}: ${err.message}`);
    }
  }
  // A deleted file has to mean a deleted skill. Without this, retiring a built-in leaves
  // its row behind — still in the catalog, still routable, still claiming requests the
  // library that replaced it should be answering. Scoped to file-backed built-ins
  // (workspace_id NULL, source 'manual'): the plugin's rows and every workspace-written
  // skill are somebody else's to clean up.
  const shipped = dirs.map(d => d.toLowerCase());
  const { data: rows } = await supabase
    .from('workspace_skills')
    .select('id, name').is('workspace_id', null).eq('source', 'manual');
  for (const row of rows ?? []) {
    if (shipped.includes(String(row.name).toLowerCase())) continue;
    await supabase.from('workspace_skills').delete().eq('id', row.id);
    console.log(`[SKILLS] ${row.name}: retired — no longer ships in this repo`);
  }

  if (seeded) console.log(`[SKILLS] ${seeded} built-in skill${seeded === 1 ? '' : 's'} loaded`);
  return seeded;
}

/**
 * Mirror a built-in skill's `references/*.md` into workspace_skill_references,
 * keyed by skill_id. Each file becomes one reference named by its filename (no
 * `.md`). Git is the source of truth: references removed from the folder are
 * dropped from the table so a rename doesn't leave a ghost. Best-effort per file.
 */
async function seedSkillReferences(supabase, skillId, refsDir) {
  let files = [];
  try {
    files = (await readdir(refsDir, { withFileTypes: true }))
      .filter(f => f.isFile() && f.name.endsWith('.md')).map(f => f.name);
  } catch { /* no references/ dir — fine */ }

  const keep = new Set();
  for (const file of files) {
    const name = file.replace(/\.md$/, '').trim();
    if (!name) continue;
    keep.add(name);
    const content = (await readFile(join(refsDir, file), 'utf8')).trim();
    if (!content) continue;
    const { data: ex } = await supabase.from('workspace_skill_references')
      .select('id').eq('skill_id', skillId).eq('name', name).maybeSingle();
    if (ex) await supabase.from('workspace_skill_references').update({ content, updated_at: new Date().toISOString() }).eq('id', ex.id);
    else await supabase.from('workspace_skill_references').insert({ skill_id: skillId, name, content });
  }

  // Drop built-in references no longer in git (this skill_id is the built-in's own,
  // so a member's references on their own skill are never touched).
  const { data: existingRefs } = await supabase.from('workspace_skill_references').select('id, name').eq('skill_id', skillId);
  for (const r of existingRefs || []) if (!keep.has(r.name)) await supabase.from('workspace_skill_references').delete().eq('id', r.id);
}

/** The reference file names bundled with a skill (empty when it has none). */
export async function listSkillReferenceNames(supabase, skillId) {
  const { data } = await supabase.from('workspace_skill_references')
    .select('name').eq('skill_id', skillId).order('name');
  return (data ?? []).map(r => r.name);
}

/** One reference file's content by (skill_id, name), or null if it doesn't exist. */
export async function getSkillReference(supabase, skillId, name) {
  const { data } = await supabase.from('workspace_skill_references')
    .select('content').eq('skill_id', skillId).eq('name', String(name ?? '').trim()).maybeSingle();
  return data?.content ?? null;
}

// ─── Sandbox skill files — the runnable folder (scripts/ + assets/) ──────────
//
// References are the deep prose a tool skill reads. A SANDBOX skill also carries
// the files it actually runs: scripts/ and assets/. The executor materializes
// these back onto disk inside the container, so we store the whole subtree by its
// path within the skill folder ('scripts/render.mjs', 'assets/base.html').

// The folders whose contents belong to the sandbox (everything else — SKILL.md,
// references/ — is handled elsewhere). Read recursively, a couple levels deep.
const SANDBOX_DIRS = ['scripts', 'assets'];
// Root files a sandbox skill may carry: the npm dependency manifest + lockfile.
const SANDBOX_ROOT_FILES = ['package.json', 'package-lock.json', 'npm-shrinkwrap.json'];

async function walkFiles(root, rel = '', depth = 0, acc = []) {
  if (depth > 4) return acc;   // a skill folder isn't a monorepo
  let entries = [];
  try { entries = await readdir(join(root, rel), { withFileTypes: true }); } catch { return acc; }
  for (const e of entries) {
    const childRel = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) await walkFiles(root, childRel, depth + 1, acc);
    else if (e.isFile()) acc.push(childRel);
  }
  return acc;
}

/**
 * Mirror a skill's scripts/ and assets/ into workspace_skill_files, keyed by
 * skill_id and the path within the folder. Git is the source of truth: files
 * removed from the folder are dropped. Text is stored inline; a binary asset is
 * base64 with is_binary=true. Scripts get executable=true so the executor +x's them.
 */
async function seedSkillFiles(supabase, skillId, skillDir) {
  const keep = new Set();
  const upsertFile = async (relPath, buf, executable) => {
    const isBinary = buf.includes(0);
    const content = isBinary ? buf.toString('base64') : buf.toString('utf8');
    keep.add(relPath);
    const { data: ex } = await supabase.from('workspace_skill_files')
      .select('id').eq('skill_id', skillId).eq('path', relPath).maybeSingle();
    if (ex) await supabase.from('workspace_skill_files').update({ content, is_binary: isBinary, executable, updated_at: new Date().toISOString() }).eq('id', ex.id);
    else await supabase.from('workspace_skill_files').insert({ skill_id: skillId, path: relPath, content, is_binary: isBinary, executable });
  };
  for (const sub of SANDBOX_DIRS) {
    const paths = await walkFiles(join(skillDir, sub));
    for (const p of paths) {
      const buf = await readFile(join(skillDir, sub, p)).catch(() => null);
      if (buf != null) await upsertFile(`${sub}/${p}`, buf, sub === 'scripts');
    }
  }
  for (const rf of SANDBOX_ROOT_FILES) {
    const buf = await readFile(join(skillDir, rf)).catch(() => null);
    if (buf != null) await upsertFile(rf, buf, false);
  }
  const { data: existing } = await supabase.from('workspace_skill_files').select('id, path').eq('skill_id', skillId);
  for (const f of existing || []) if (!keep.has(f.path)) await supabase.from('workspace_skill_files').delete().eq('id', f.id);
}

/** Every file (path, content, is_binary, executable) of a sandbox skill's folder. */
export async function listSkillFiles(supabase, skillId) {
  const { data } = await supabase.from('workspace_skill_files')
    .select('path, content, is_binary, executable').eq('skill_id', skillId).order('path');
  return data ?? [];
}

const toList = (v) => (Array.isArray(v) ? v : typeof v === 'string' && v ? [v] : []);

// ─── What this workspace knows how to do ────────────────────────────────────

/**
 * Every skill available to a member: the Root built-ins, the skills their workspace
 * has PUBLISHED, and their OWN private skills. A skill shadows any lower layer it
 * shares a name with — a member's private version beats a published one beats a
 * built-in — which is how someone takes our meeting-brief and makes it theirs
 * without a fork button. Pass userId to include the member's private skills; omit it
 * (e.g. a workspace-level caller) and only built-ins + published skills come back.
 */
export async function listSkills(supabase, workspaceId, userId = null) {
  const { data, error } = await supabase
    .from('workspace_skills')
    .select('id, workspace_id, created_by, visibility, source, name, description, summary, body, category, requires_providers, allowed_tools, est_cost_usd, runtime, entrypoint, required_secrets, egress_hosts, is_builtin')
    .or(`workspace_id.is.null,workspace_id.eq.${workspaceId}`)
    .eq('enabled', true);
  if (error) throw error;

  // rank: my private (3) > published (2) > built-in (1). A row a member can't see —
  // another member's private skill — is dropped before it can shadow anything.
  const rank = (s) => {
    if (s.workspace_id == null) return 1;                       // built-in
    if (s.visibility === 'workspace') return 2;                 // published
    if (s.created_by && s.created_by === userId) return 3;      // my private
    return 0;                                                    // someone else's private — hide
  };
  const byName = new Map();
  for (const s of data ?? []) {
    const r = rank(s);
    if (r === 0) continue;
    const held = byName.get(s.name);
    if (!held || rank(held) < r) byName.set(s.name, s);
  }
  return [...byName.values()].sort((a, b) => a.name.localeCompare(b.name));
}

// ─── Editing skills — the member-authored write path ────────────────────────

const KEBAB = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** Validate + normalize an editor payload. Returns { skill } or { error }. */
export function validateSkill(input = {}) {
  const name = String(input.name ?? '').trim().toLowerCase();
  if (!KEBAB.test(name)) return { error: 'name_must_be_kebab_case' };   // the handle the model calls
  const description = String(input.description ?? '').trim();
  if (description.length < 10) return { error: 'description_too_short' };
  const body = String(input.body ?? '').trim();
  if (body.length < 20) return { error: 'body_too_short' };
  const cost = input.est_cost_usd;
  return {
    skill: {
      name,
      description,
      summary: input.summary ? String(input.summary).trim() : null,
      body,
      category: input.category ? String(input.category).trim() : null,
      requires_providers: toList(input.requires_providers),
      allowed_tools: toList(input.allowed_tools),
      est_cost_usd: (typeof cost === 'number' && cost >= 0) ? cost : null,
      runtime: input.runtime === 'sandbox' ? 'sandbox' : 'tool',
      entrypoint: input.entrypoint ? String(input.entrypoint).trim() : null,
      required_secrets: toList(input.required_secrets ?? input.secrets).map((s) => String(s).trim().toUpperCase()),
      egress_hosts: toList(input.egress_hosts ?? input.egress).map((h) => String(h).trim().toLowerCase()),
    },
  };
}

/**
 * Create a skill owned by this member.
 *
 * `visibility` decides who it is for, and the two are genuinely different things:
 *   'private'    how THIS person works — their follow-up format, the way they prep a call.
 *   'workspace'  how the TEAM works — the handoff doc, the onboarding checklist. It shadows
 *                the built-in of the same name for everyone, so publishing one is a decision
 *                about the whole team's process and belongs to an admin.
 * Private is the default because the smaller claim is the safer one.
 */
export async function createSkill(supabase, workspaceId, userId, input, { visibility = 'private' } = {}) {
  const v = validateSkill(input);
  if (v.error) return v;
  const vis = visibility === 'workspace' ? 'workspace' : 'private';
  const { data, error } = await supabase.from('workspace_skills')
    .insert({ ...v.skill, workspace_id: workspaceId, created_by: userId, visibility: vis, source: 'manual', is_builtin: false, enabled: true })
    .select('id').single();
  // 23505 = the private-name unique index — the member already has a skill by this name.
  if (error) return { error: error.code === '23505' ? 'name_taken' : 'create_failed' };
  return { id: data.id };
}

// Only the author may change or remove a skill, and never a built-in. Returns the
// row (id, visibility, is_builtin, created_by) when the caller is allowed, else null.
async function ownedSkill(supabase, workspaceId, userId, id) {
  const { data } = await supabase.from('workspace_skills')
    .select('id, visibility, is_builtin, created_by, workspace_id')
    .eq('id', id).eq('workspace_id', workspaceId).maybeSingle();
  if (!data || data.is_builtin || data.created_by !== userId) return null;
  return data;
}

export async function updateSkill(supabase, workspaceId, userId, id, input) {
  if (!(await ownedSkill(supabase, workspaceId, userId, id))) return { error: 'not_found' };
  const v = validateSkill(input);
  if (v.error) return v;
  const { error } = await supabase.from('workspace_skills')
    .update({ ...v.skill, source: 'manual', updated_at: new Date().toISOString() })
    .eq('id', id).eq('workspace_id', workspaceId).eq('created_by', userId);
  if (error) return { error: error.code === '23505' ? 'name_taken' : 'update_failed' };
  return { id };
}

export async function deleteSkill(supabase, workspaceId, userId, id) {
  if (!(await ownedSkill(supabase, workspaceId, userId, id))) return { error: 'not_found' };
  await supabase.from('workspace_skills').delete().eq('id', id).eq('workspace_id', workspaceId).eq('created_by', userId);
  return { ok: true };
}

// ── Reference files — the member-authored level-3 depth ─────────────────────

/** Full reference files (name + content) for a skill, for the editor. */
export async function listSkillReferences(supabase, skillId) {
  const { data } = await supabase.from('workspace_skill_references')
    .select('name, content').eq('skill_id', skillId).order('name');
  return data ?? [];
}

// ── Sandbox skill files authored in-app (scripts/ + assets/ + package.json) ──

// The paths a member may author from the editor: under scripts/ or assets/, or a
// root npm manifest — the same shapes the GitHub ingest accepts. No traversal.
const SKILL_FILE_PATH = /^(?:(?:scripts|assets)\/[A-Za-z0-9._/-]+|package\.json|package-lock\.json|npm-shrinkwrap\.json)$/;

/** Create or update a file on a sandbox skill the member OWNS. Text only (the editor
 *  writes scripts and manifests); binary assets come from GitHub. git_sha null so the
 *  sync won't clobber an in-app edit. */
export async function saveSkillFile(supabase, workspaceId, userId, skillId, input = {}) {
  if (!(await ownedSkill(supabase, workspaceId, userId, skillId))) return { error: 'not_found' };
  const path = String(input.path ?? '').trim().replace(/^\/+/, '');
  if (path.includes('..') || !SKILL_FILE_PATH.test(path)) return { error: 'bad_path' };
  const content = String(input.content ?? '');
  if (!content.length) return { error: 'content_empty' };
  const executable = path.startsWith('scripts/');
  const { data: ex } = await supabase.from('workspace_skill_files')
    .select('id').eq('skill_id', skillId).eq('path', path).maybeSingle();
  if (ex) await supabase.from('workspace_skill_files').update({ content, is_binary: false, executable, git_sha: null, updated_at: new Date().toISOString() }).eq('id', ex.id);
  else await supabase.from('workspace_skill_files').insert({ skill_id: skillId, path, content, is_binary: false, executable });
  return { ok: true, path };
}

/** Delete a file from a sandbox skill the member owns. */
export async function deleteSkillFile(supabase, workspaceId, userId, skillId, path) {
  if (!(await ownedSkill(supabase, workspaceId, userId, skillId))) return { error: 'not_found' };
  await supabase.from('workspace_skill_files')
    .delete().eq('skill_id', skillId).eq('path', String(path ?? '').trim().replace(/^\/+/, ''));
  return { ok: true };
}

/** Create or update a reference file on a skill the member OWNS (never a built-in). */
export async function saveSkillReference(supabase, workspaceId, userId, skillId, input = {}) {
  if (!(await ownedSkill(supabase, workspaceId, userId, skillId))) return { error: 'not_found' };
  const name = String(input.name ?? '').trim().toLowerCase();
  if (!KEBAB.test(name)) return { error: 'name_must_be_kebab_case' };   // the handle the procedure calls
  const content = String(input.content ?? '').trim();
  if (content.length < 10) return { error: 'content_too_short' };
  const { data: ex } = await supabase.from('workspace_skill_references')
    .select('id').eq('skill_id', skillId).eq('name', name).maybeSingle();
  // git_sha null = authored in-app, so the GitHub sync won't clobber or drop it.
  if (ex) await supabase.from('workspace_skill_references').update({ content, git_sha: null, updated_at: new Date().toISOString() }).eq('id', ex.id);
  else await supabase.from('workspace_skill_references').insert({ skill_id: skillId, name, content });
  return { ok: true, name };
}

/** Delete a reference file from a skill the member owns. */
export async function deleteSkillReference(supabase, workspaceId, userId, skillId, name) {
  if (!(await ownedSkill(supabase, workspaceId, userId, skillId))) return { error: 'not_found' };
  await supabase.from('workspace_skill_references')
    .delete().eq('skill_id', skillId).eq('name', String(name ?? '').trim().toLowerCase());
  return { ok: true };
}

/** Publish a private skill to the whole workspace, or pull it back to private. */
export async function setSkillVisibility(supabase, workspaceId, userId, id, visibility) {
  if (!['private', 'workspace'].includes(visibility)) return { error: 'bad_visibility' };
  if (!(await ownedSkill(supabase, workspaceId, userId, id))) return { error: 'not_found' };
  const { error } = await supabase.from('workspace_skills')
    .update({ visibility, updated_at: new Date().toISOString() })
    .eq('id', id).eq('workspace_id', workspaceId).eq('created_by', userId);
  // Publishing collides with an existing published name in the workspace.
  if (error) return { error: error.code === '23505' ? 'name_taken' : 'update_failed' };
  return { id, visibility };
}

/**
 * The lines that ride in the system prompt on every turn — name, when to use it,
 * and what it costs. This is the ONLY part of a skill the model sees until it
 * asks for one, so it has to carry enough for the model to choose correctly.
 */
export function skillCatalog(skills) {
  if (!skills?.length) return '';
  const lines = skills.map(s => {
    const cost = s.est_cost_usd > 0 ? ` [costs ~$${Number(s.est_cost_usd).toFixed(2)} per run]` : '';
    return `  • ${s.name} — ${s.description}${cost}`;
  });
  return [
    '',
    '--- SKILLS ---',
    'Procedures you know. Each one is a job we have already worked out how to do properly, written down.',
    '',
    'LOAD THE SKILL FIRST. When a request matches one, call `load_skill` BEFORE you start pulling records — the procedure tells you which records to pull and in what order, so loading it afterwards means you have already improvised the part it was written to get right. Then FOLLOW it. A worked-out procedure you skipped is worse than one we never wrote: the operator is getting your reconstruction of it.',
    '',
    'If nothing matches, answer directly — most turns are a lookup, and a lookup needs no skill.',
    '',
    ...lines,
    '',
    'A skill that costs money never runs on a guess: tell the user what it will cost, and wait for them to say go.',
  ].join('\n');
}

/**
 * Which of the integrations a skill needs are actually connected here. The point
 * is an honest failure: an agent that says "connect Apify in Integrations" is
 * useful, one that dies mid-procedure is not.
 */
export async function missingProviders(supabase, workspaceId, providers) {
  const want = toList(providers);
  if (!want.length) return [];

  const { data: rows } = await supabase
    .from('workflow_providers')
    .select('id, name, display_name')
    .in('name', want);
  if (!rows?.length) return want;

  const { data: conns } = await supabase
    .from('workflow_provider_connections')
    .select('provider_id')
    .eq('workspace_id', workspaceId)
    .eq('is_verified', true)
    .in('provider_id', rows.map(r => r.id));

  const connected = new Set((conns ?? []).map(c => c.provider_id));
  return rows.filter(r => !connected.has(r.id)).map(r => r.display_name || r.name);
}

// ─── Retiring the old plugin library (GET-1668) ─────────────────────────────
//
// The app used to mirror an older revenue plugin's skills (plugin-skills.json) into
// workspace_skills as built-ins, stamped source='plugin'. The RevOps skills in
// apps/api/src/systemSkills replaced them: they are the only skills an agent is given.
// Deployed databases still hold the old rows, so boot removes them.

/** Delete the built-in rows the old plugin library seeded. Returns how many went. */
export async function retirePluginSkills(supabase) {
  const { data: stale, error } = await supabase
    .from('workspace_skills')
    .select('id, name').is('workspace_id', null).eq('source', 'plugin');
  if (error) throw error;
  for (const row of stale ?? []) {
    await supabase.from('workspace_skills').delete().eq('id', row.id);
  }
  if (stale?.length) console.log(`[SKILLS] retired ${stale.length} old plugin skill${stale.length === 1 ? '' : 's'}: ${stale.map((r) => r.name).join(', ')}`);
  return stale?.length ?? 0;
}
