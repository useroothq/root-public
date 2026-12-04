// /api/skills — what the agent knows how to do, and the member's editor for it.
//
// GET is the window onto exactly what the agent carries: the same rows listSkills()
// hands the model (built-ins + the workspace's published skills + this member's own
// private ones), plus the one thing the model doesn't need but a person does —
// whether the integrations a skill depends on are actually connected here.
//
// POST/PATCH/DELETE are the editor. A member writes a PRIVATE skill (only they see
// it), edits or deletes their own, and PUBLISHES it to the whole workspace when it's
// ready — the same private-then-publish model as the personal vault. Built-ins and
// other members' private skills are read-only here; the table's own indexes + the
// created_by checks in lib/skills.mjs enforce it.

import { Router } from 'express';
import { getSupabaseClient, getWorkspaceEntityId, listNotes } from '@useroothq/core';
import { viewerReadContext } from '../../lib/messagePrivacy.mjs';
import { verifySupabaseAuth } from '../../middleware/supabaseAuth.mjs';
import {
  listSkills, missingProviders,
  createSkill, updateSkill, deleteSkill, setSkillVisibility,
  listSkillReferenceNames, listSkillReferences, saveSkillReference, deleteSkillReference,
  listSkillFiles, saveSkillFile, deleteSkillFile,
} from '../../lib/skills.mjs';
import { generateTestCases, evaluateTriggering, optimizeDescription, adaptSkillToRoot } from '../../lib/skillEval.mjs';
import { lintSkill } from '../../lib/skillLint.mjs';
import { runSandboxSkill } from '../../lib/sandboxExecutor.mjs';

export const skillsRouter = Router();

const scope = (req) => ({ workspaceId: req.query.workspaceId || req.body?.workspaceId, userId: req.internalUserId });

// GET /api/skills?workspaceId=…
skillsRouter.get('/', verifySupabaseAuth, async (req, res) => {
  try {
    const { workspaceId, userId } = scope(req);
    if (!workspaceId) return res.status(400).json({ error: 'workspaceId_required' });

    const supabase = getSupabaseClient();
    const skills = await listSkills(supabase, workspaceId, userId);
    const builtinNames = skills.filter((s) => s.workspace_id == null).map((s) => s.name);

    // One readiness check per skill. The list is small (a library, not a feed), so
    // this stays a handful of queries — resolved together rather than in sequence.
    const withReadiness = await Promise.all(skills.map(async (s) => {
      const [missing, references] = await Promise.all([
        missingProviders(supabase, workspaceId, s.requires_providers),
        listSkillReferenceNames(supabase, s.id),
      ]);
      // Compatibility warnings — built-ins are clean, so this only lights up on a
      // member's own or imported skill that won't run right in the tool runtime.
      const warnings = s.is_builtin ? [] : lintSkill({
        name: s.name, body: s.body, allowedTools: s.allowed_tools ?? [],
        referenceNames: references, builtinNames, runtime: s.runtime ?? 'tool',
      });
      return {
        id:                 s.id,
        name:               s.name,
        summary:            s.summary || s.description,
        description:        s.description,
        body:               s.body,
        category:           s.category,
        requires_providers: s.requires_providers ?? [],
        missing_providers:  missing,
        references,         // the reference files this skill bundles (level-3 depth)
        warnings,           // compatibility issues (empty for built-ins and clean skills)
        runtime:            s.runtime ?? 'tool',   // 'tool' or 'sandbox'
        entrypoint:         s.entrypoint ?? null,  // sandbox: the command to run
        required_secrets:   s.required_secrets ?? [],  // sandbox: env-var secret names it needs
        egress_hosts:       s.egress_hosts ?? [],      // sandbox: hosts an agent skill may call
        est_cost_usd:       s.est_cost_usd,
        is_builtin:         s.is_builtin,
        // What the editor needs: is it mine to edit, and who can see it.
        visibility:         s.workspace_id == null ? 'builtin' : s.visibility,
        source:             s.source ?? 'manual',
        mine:               !s.is_builtin && s.created_by === userId,
        ready:              missing.length === 0,
      };
    }));

    return res.json({ skills: withReadiness, count: withReadiness.length });
  } catch (err) {
    console.error('[GET /api/skills]', err);
    return res.status(500).json({ error: 'internal_error' });
  }
});

// Map a lib/skills.mjs error code to an HTTP status + a message a person can act on.
const ERR = {
  name_must_be_kebab_case: [400, 'The name must be lowercase words joined by hyphens, e.g. "pipeline-review".'],
  description_too_short:   [400, 'Give the trigger line a sentence — it is what the agent reads to decide when to use the skill.'],
  body_too_short:          [400, 'Write the procedure — at least a couple of real steps.'],
  name_taken:              [409, 'You already have a skill with that name.'],
  not_found:               [404, 'Not found, or not yours to change.'],
  bad_path:                [400, 'A file path must be under scripts/ or assets/, or be package.json — no "..".'],
  content_empty:           [400, 'The file is empty.'],
  content_too_short:       [400, 'Add a little more content.'],
};
const fail = (res, code) => { const [status, message] = ERR[code] || [400, code]; return res.status(status).json({ error: code, message }); };

// POST /api/skills?workspaceId=…  { name, description, summary?, body, category?, requires_providers?, est_cost_usd? }
skillsRouter.post('/', verifySupabaseAuth, async (req, res) => {
  try {
    const { workspaceId, userId } = scope(req);
    if (!workspaceId || !userId) return res.status(401).json({ error: 'unauthorized' });
    const out = await createSkill(getSupabaseClient(), workspaceId, userId, req.body ?? {});
    if (out.error) return fail(res, out.error);
    return res.status(201).json(out);
  } catch (err) {
    console.error('[POST /api/skills]', err);
    return res.status(500).json({ error: 'internal_error' });
  }
});

// PATCH /api/skills/:id
skillsRouter.patch('/:id', verifySupabaseAuth, async (req, res) => {
  try {
    const { workspaceId, userId } = scope(req);
    if (!workspaceId || !userId) return res.status(401).json({ error: 'unauthorized' });
    const out = await updateSkill(getSupabaseClient(), workspaceId, userId, req.params.id, req.body ?? {});
    if (out.error) return fail(res, out.error);
    return res.json(out);
  } catch (err) {
    console.error('[PATCH /api/skills/:id]', err);
    return res.status(500).json({ error: 'internal_error' });
  }
});

// DELETE /api/skills/:id?workspaceId=…
skillsRouter.delete('/:id', verifySupabaseAuth, async (req, res) => {
  try {
    const { workspaceId, userId } = scope(req);
    if (!workspaceId || !userId) return res.status(401).json({ error: 'unauthorized' });
    const out = await deleteSkill(getSupabaseClient(), workspaceId, userId, req.params.id);
    if (out.error) return fail(res, out.error);
    return res.json(out);
  } catch (err) {
    console.error('[DELETE /api/skills/:id]', err);
    return res.status(500).json({ error: 'internal_error' });
  }
});

// POST /api/skills/:id/visibility  { visibility: 'private' | 'workspace' }
// Publish a private skill to the workspace, or pull it back to private.
skillsRouter.post('/:id/visibility', verifySupabaseAuth, async (req, res) => {
  try {
    const { workspaceId, userId } = scope(req);
    if (!workspaceId || !userId) return res.status(401).json({ error: 'unauthorized' });
    const out = await setSkillVisibility(getSupabaseClient(), workspaceId, userId, req.params.id, req.body?.visibility);
    if (out.error) return fail(res, out.error);
    return res.json(out);
  } catch (err) {
    console.error('[POST /api/skills/:id/visibility]', err);
    return res.status(500).json({ error: 'internal_error' });
  }
});

// ── Reference files (level-3 depth authored in-app) ─────────────────────────

// GET /api/skills/:id/references — the reference files of a skill the caller can see.
skillsRouter.get('/:id/references', verifySupabaseAuth, async (req, res) => {
  try {
    const { workspaceId, userId } = scope(req);
    if (!workspaceId) return res.status(400).json({ error: 'workspaceId_required' });
    const supabase = getSupabaseClient();
    const visible = await listSkills(supabase, workspaceId, userId);
    if (!visible.some((s) => s.id === req.params.id)) return res.status(404).json({ error: 'not_found' });
    const references = await listSkillReferences(supabase, req.params.id);
    return res.json({ references });
  } catch (err) {
    console.error('[GET /api/skills/:id/references]', err);
    return res.status(500).json({ error: 'internal_error' });
  }
});

// POST /api/skills/:id/references  { name, content } — create/update a reference on a skill the member owns.
skillsRouter.post('/:id/references', verifySupabaseAuth, async (req, res) => {
  try {
    const { workspaceId, userId } = scope(req);
    if (!workspaceId || !userId) return res.status(401).json({ error: 'unauthorized' });
    const out = await saveSkillReference(getSupabaseClient(), workspaceId, userId, req.params.id, req.body ?? {});
    if (out.error) return fail(res, out.error);
    return res.json(out);
  } catch (err) {
    console.error('[POST /api/skills/:id/references]', err);
    return res.status(500).json({ error: 'internal_error' });
  }
});

// DELETE /api/skills/:id/references/:name
skillsRouter.delete('/:id/references/:name', verifySupabaseAuth, async (req, res) => {
  try {
    const { workspaceId, userId } = scope(req);
    if (!workspaceId || !userId) return res.status(401).json({ error: 'unauthorized' });
    const out = await deleteSkillReference(getSupabaseClient(), workspaceId, userId, req.params.id, req.params.name);
    if (out.error) return fail(res, out.error);
    return res.json(out);
  } catch (err) {
    console.error('[DELETE /api/skills/:id/references/:name]', err);
    return res.status(500).json({ error: 'internal_error' });
  }
});

// ── Sandbox skill files (scripts/ + assets/ + package.json) authored in-app ──

// GET /api/skills/:id/files — the runnable files of a skill the caller can see.
skillsRouter.get('/:id/files', verifySupabaseAuth, async (req, res) => {
  try {
    const { workspaceId, userId } = scope(req);
    if (!workspaceId) return res.status(400).json({ error: 'workspaceId_required' });
    const supabase = getSupabaseClient();
    const visible = await listSkills(supabase, workspaceId, userId);
    if (!visible.some((s) => s.id === req.params.id)) return res.status(404).json({ error: 'not_found' });
    const files = await listSkillFiles(supabase, req.params.id);
    // Don't ship binary blobs to the editor; it edits text (scripts/manifests) only.
    return res.json({ files: files.map((f) => ({ path: f.path, executable: f.executable, is_binary: f.is_binary, content: f.is_binary ? null : f.content })) });
  } catch (err) {
    console.error('[GET /api/skills/:id/files]', err);
    return res.status(500).json({ error: 'internal_error' });
  }
});

// POST /api/skills/:id/files  { path, content } — create/update a file on an owned sandbox skill.
skillsRouter.post('/:id/files', verifySupabaseAuth, async (req, res) => {
  try {
    const { workspaceId, userId } = scope(req);
    if (!workspaceId || !userId) return res.status(401).json({ error: 'unauthorized' });
    const out = await saveSkillFile(getSupabaseClient(), workspaceId, userId, req.params.id, req.body ?? {});
    if (out.error) return fail(res, out.error);
    return res.json(out);
  } catch (err) {
    console.error('[POST /api/skills/:id/files]', err);
    return res.status(500).json({ error: 'internal_error' });
  }
});

// DELETE /api/skills/:id/files?path=scripts/run.mjs
skillsRouter.delete('/:id/files', verifySupabaseAuth, async (req, res) => {
  try {
    const { workspaceId, userId } = scope(req);
    if (!workspaceId || !userId) return res.status(401).json({ error: 'unauthorized' });
    const out = await deleteSkillFile(getSupabaseClient(), workspaceId, userId, req.params.id, req.query.path);
    if (out.error) return fail(res, out.error);
    return res.json(out);
  } catch (err) {
    console.error('[DELETE /api/skills/:id/files]', err);
    return res.status(500).json({ error: 'internal_error' });
  }
});

// POST /api/skills/:id/run  { input? } — run an owned sandbox skill from the editor.
// Injects the workspace foundation as context (the account bridge lives in the agent
// path, which has the full per-viewer visibility machinery); returns logs + outputs.
skillsRouter.post('/:id/run', verifySupabaseAuth, async (req, res) => {
  try {
    const { workspaceId, userId } = scope(req);
    if (!workspaceId || !userId) return res.status(401).json({ error: 'unauthorized' });
    const supabase = getSupabaseClient();
    const skills = await listSkills(supabase, workspaceId, userId);
    const skill = skills.find((s) => s.id === req.params.id);
    if (!skill) return res.status(404).json({ error: 'not_found' });
    if (skill.is_builtin || skill.created_by !== userId) return res.status(403).json({ error: 'not_yours' });
    if (skill.runtime !== 'sandbox') return res.status(400).json({ error: 'not_a_sandbox_skill' });

    const context = {};
    try {
      const wsEntity = await getWorkspaceEntityId(supabase, workspaceId);
      if (wsEntity) {
        const notes = await listNotes(supabase, workspaceId, { entityId: wsEntity, limit: 50 }, viewerReadContext(req, workspaceId));
        context['foundation.json'] = JSON.stringify({ facts: notes.map((n) => ({ category: n.category, content: n.content, source: n.source })) }, null, 2);
      }
    } catch { /* best-effort */ }

    const result = await runSandboxSkill(supabase, skill, { input: req.body?.input ?? {}, context });
    return res.json(result);
  } catch (err) {
    console.error('[POST /api/skills/:id/run]', err);
    return res.status(500).json({ error: 'run_failed' });
  }
});

// ── Triggering tests + description optimization (Phase 5) ────────────────────

// POST /api/skills/:id/test — does this skill's description fire at the right times?
// Generates a should/should-not test set (or accepts `testCases`) and routes each
// phrase against the full catalog. Returns accuracy + which phrases mis-fire.
skillsRouter.post('/:id/test', verifySupabaseAuth, async (req, res) => {
  try {
    const { workspaceId, userId } = scope(req);
    if (!workspaceId) return res.status(400).json({ error: 'workspaceId_required' });
    const supabase = getSupabaseClient();
    const skills = await listSkills(supabase, workspaceId, userId);
    const target = skills.find((s) => s.id === req.params.id);
    if (!target) return res.status(404).json({ error: 'not_found' });
    const testCases = Array.isArray(req.body?.testCases) && req.body.testCases.length
      ? req.body.testCases : await generateTestCases(target);
    const evald = await evaluateTriggering(skills, target.name, testCases);
    return res.json({ accuracy: evald.accuracy, results: evald.results, testCases });
  } catch (err) {
    console.error('[POST /api/skills/:id/test]', err);
    return res.status(500).json({ error: 'eval_failed' });
  }
});

// POST /api/skills/:id/optimize — suggest a better description. Runs the test set,
// and while it mis-triggers, revises the description (no over-fit) and re-tests.
// Returns { original, optimized, before, after } — the caller applies it via PATCH.
skillsRouter.post('/:id/optimize', verifySupabaseAuth, async (req, res) => {
  try {
    const { workspaceId, userId } = scope(req);
    if (!workspaceId) return res.status(400).json({ error: 'workspaceId_required' });
    const supabase = getSupabaseClient();
    const skills = await listSkills(supabase, workspaceId, userId);
    const target = skills.find((s) => s.id === req.params.id);
    if (!target) return res.status(404).json({ error: 'not_found' });
    const out = await optimizeDescription(skills, target, req.body?.testCases ?? null);
    return res.json(out);
  } catch (err) {
    console.error('[POST /api/skills/:id/optimize]', err);
    return res.status(500).json({ error: 'optimize_failed' });
  }
});

// POST /api/skills/:id/adapt — the import pipeline's TRANSFORM step. Rewrite a
// Claude-Code-shaped skill (shell + on-disk files) into one that runs in the Root tool
// runtime: file reads become read_skill_reference / get_foundation, shell is dropped,
// tools inferred. Returns { body, allowed_tools, references } for the caller to review,
// apply (PATCH) and then attach the listed references. Owned skills only.
skillsRouter.post('/:id/adapt', verifySupabaseAuth, async (req, res) => {
  try {
    const { workspaceId, userId } = scope(req);
    if (!workspaceId || !userId) return res.status(401).json({ error: 'unauthorized' });
    const supabase = getSupabaseClient();
    const skills = await listSkills(supabase, workspaceId, userId);
    const target = skills.find((s) => s.id === req.params.id);
    if (!target) return res.status(404).json({ error: 'not_found' });
    if (target.is_builtin || target.created_by !== userId) return res.status(403).json({ error: 'not_yours' });
    const out = await adaptSkillToRoot(target);
    if (out.error) return res.status(502).json(out);
    return res.json(out);
  } catch (err) {
    console.error('[POST /api/skills/:id/adapt]', err);
    return res.status(500).json({ error: 'adapt_failed' });
  }
});
