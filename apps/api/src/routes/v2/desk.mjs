// The Company OS's working surface (GET-1122). /v2/desk is what one person's agent reads; /v2/assignments
// and /v2/changes are for operators. All of them need a person: a key with no one behind it has no
// desk and assigns nothing. Mounted behind verifyAuthEither, so the app and agents share them.
import { Router } from 'express';
import {
  getSupabaseClient, NO_CONTENT_VIEWER, rolesOf, assignmentsFor, listAssignments, saveAssignment, removeAssignment,
  listChanges, rollbackChange, deskFor, workspacePeople, readableContextFiles, audienceOf, saveOwnSkill, isOwnSkill, recordSkillOpen, skillOverview, deskLibrary, skillHistory,
} from '@useroothq/core';
import { isSystemId, systemSkills, unshadowed, skillText, referenceOf, fullText, systemRow, skillIndex, findSkills, teamSkillsOnly } from '../../lib/systemSkills.mjs';

const personOf = (req) => (req.memberUserId && !req.noContent && req.memberUserId !== NO_CONTENT_VIEWER ? req.memberUserId : null);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const wrap = (fn) => async (req, res) => {
  if (req.params.id && !UUID.test(req.params.id) && !isSystemId(req.params.id)) return res.status(404).json({ error: 'not_found' });
  try { return await fn(req, res, getSupabaseClient()); }
  catch (err) {
    if (err?.status) return res.status(err.status).json({ error: err.message });
    console.error(`[${req.method} ${req.originalUrl}]`, err);
    return res.status(500).json({ error: 'internal_error' });
  }
};
const operator = (req, res, next) => {
  if (!personOf(req) || req.viewerScope !== 'admin') return res.status(403).json({ error: 'operators_only', detail: 'Only a workspace owner or admin can do this, with their own key.' });
  return next();
};
const person = (req, res, next) => (personOf(req) ? next() : res.status(403).json({ error: 'person_required', detail: 'A desk belongs to a person. Sign in as yourself.' }));
const out = (a) => ({ ...a, audience: audienceOf(a), own: isOwnSkill(a) });

export const deskV2Router = Router();
// GET /v2/desk -> pins, skills (titles), new documents. Reading it marks them seen.
deskV2Router.get('/', person, wrap(async (req, res, sb) => {
  const userId = personOf(req);
  const roles = await rolesOf(sb, req.workspaceId, userId);
  const documents = (await readableContextFiles(sb, req.workspaceId, { userId, admin: req.viewerScope === 'admin', roles })).filter(d => d.folder);
  const desk = await deskFor(sb, req.workspaceId, { userId, roles, documents, peek: req.query.peek === '1' });
  // System skills (GET-1338) follow the team's; one of theirs with the same name takes over.
  const system = unshadowed(systemSkills(), desk.skills).map(s => ({ id: s.id, kind: 'skill', title: s.title, new: false, system: true }));
  // GTM jobs (GET-1383): the skills an agent opens before advising on or building for a GTM job.
  const left = new Set(system.map(s => s.id));
  const jobs = skillIndex().filter(j => left.has(j.id));
  return res.json({ ...desk, skills: [...desk.skills, ...system], jobs });
}));
// GET /v2/desk/find?topic= -> the GTM job skills that fit what the person is working on, best first,
// with the best one's text (GET-1383). A team skill of the same name takes over, as on the desk.
deskV2Router.get('/find', person, wrap(async (req, res, sb) => {
  const userId = personOf(req);
  const topic = String(req.query.topic ?? '').slice(0, 500);
  if (!topic.trim()) return res.status(400).json({ error: 'topic_required', jobs: skillIndex() });
  const mine = await assignmentsFor(sb, req.workspaceId, { userId, roles: await rolesOf(sb, req.workspaceId, userId) });
  const team = new Map(mine.filter(a => a.kind === 'skill').map(a => [String(a.title).trim().toLowerCase(), a]));
  const hits = findSkills(topic).slice(0, 3).map(({ skill, score }) => {
    const own = team.get(skill.title.trim().toLowerCase());
    return { id: own?.id ?? skill.id, title: skill.title, score, system: !own };
  });
  if (!hits.length) return res.json({ topic, skills: [], jobs: skillIndex() });
  const best = hits[0];
  const s = systemSkills().find(x => x.id === best.id);
  const body = s ? skillText(s) : team.get(best.title.trim().toLowerCase())?.body ?? '';
  return res.json({ topic, skills: hits, best: { ...best, body } });
}));
// GET /v2/desk/skills/:id -> one skill assigned to this person, with its text.
deskV2Router.get('/skills/:id', person, wrap(async (req, res, sb) => {
  const userId = personOf(req);
  // A system skill (GET-1338): its text with the index of its reference files, one reference file,
  // or (?full=1) the whole thing as one text, which is what a copy into the workspace starts from.
  if (isSystemId(req.params.id)) {
    const s = systemSkills().find(x => x.id === req.params.id);
    if (!s) return res.status(404).json({ error: 'not_found' });
    if (req.query.reference) {
      const text = referenceOf(s, req.query.reference);
      return text == null ? res.status(404).json({ error: 'reference_not_found', detail: `This skill has: ${Object.keys(s.references).join(', ') || 'no reference files'}.` })
        : res.json({ id: s.id, kind: 'skill', title: `${s.title}: ${String(req.query.reference).replace(/^references\//, '')}`, body: text, system: true });
    }
    return res.json({ id: s.id, kind: 'skill', title: s.title, body: req.query.full === '1' ? fullText(s) : skillText(s), description: s.description, system: true, updated_at: s.updated_at });
  }
  const mine = await assignmentsFor(sb, req.workspaceId, { userId, roles: await rolesOf(sb, req.workspaceId, userId) });
  const skill = mine.find(a => a.id === req.params.id);
  if (!skill) return res.status(404).json({ error: 'not_found' });
  await recordSkillOpen(sb, req.workspaceId, skill.id, userId);
  return res.json(skill);
}));

// GET /v2/desk/library -> Artifacts > Skills for a member (GET-1250): skills and guidelines that reach
// this person, with their text. Reading it marks nothing seen.
deskV2Router.get('/library', person, wrap(async (req, res, sb) => {
  const userId = personOf(req);
  const items = await deskLibrary(sb, req.workspaceId, { userId, roles: await rolesOf(sb, req.workspaceId, userId) });
  // The team's skills and the general System skills; the GTM job skills are for agents only (2026-11-17).
  const people = await workspacePeople(sb, req.workspaceId);
  return res.json({ items: teamSkillsOnly([...items, ...unshadowed(systemSkills(), items).map(x => systemRow(x, people))]) });
}));

// GET /v2/desk/skills/:id/history -> the versions of a skill this person wrote for themselves (GET-1250).
deskV2Router.get('/skills/:id/history', person, wrap(async (req, res, sb) => {
  const userId = personOf(req);
  const mine = (await assignmentsFor(sb, req.workspaceId, { userId, roles: [] })).find(a => a.id === req.params.id && isOwnSkill(a) && a.created_by === userId);
  if (!mine) return res.status(404).json({ error: 'not_found' });
  return res.json({ history: await skillHistory(sb, req.workspaceId, mine.id) });
}));

// POST /v2/desk/skills { id?, title, body } -> a skill this person keeps for themselves.
deskV2Router.post('/skills', person, wrap(async (req, res, sb) => {
  const { title, body } = req.body ?? {};
  // A system skill can't change; saving one makes the person's own copy, which takes over on their desk.
  const id = isSystemId(req.body?.id) ? undefined : req.body?.id;
  return res.status(id ? 200 : 201).json(out(await saveOwnSkill(sb, req.workspaceId, personOf(req), { id, title, body })));
}));

export const assignmentsV2Router = Router();
assignmentsV2Router.use(operator);
// GET /v2/assignments?user= -> everything, or what one person gets.
assignmentsV2Router.get('/', wrap(async (req, res, sb) => {
  const user = req.query.user ? String(req.query.user) : null;
  const list = user ? await assignmentsFor(sb, req.workspaceId, { userId: user, roles: await rolesOf(sb, req.workspaceId, user) }) : await listAssignments(sb, req.workspaceId);
  return res.json({ assignments: list.map(out) });
}));
// GET /v2/assignments/skills -> the Skills page; ?pins=1 adds the guidelines (Artifacts > Skills, GET-1250).
// The team's skills, then the general System skills (a workspace skill with the same name takes over). The
// GTM job skills are for agents only and never listed (2026-11-17); an unchanged copy of one is left out too.
assignmentsV2Router.get('/skills', wrap(async (req, res, sb) => {
  const skills = await skillOverview(sb, req.workspaceId, { withPins: req.query.pins === '1' });
  const people = await workspacePeople(sb, req.workspaceId);
  return res.json({ skills: teamSkillsOnly([...skills, ...unshadowed(systemSkills(), skills.filter(s => !s.own)).map(x => systemRow(x, people))]) });
}));
// POST /v2/assignments { id?, kind, title, body, target_user_id?, target_role? }
assignmentsV2Router.post('/', wrap(async (req, res, sb) => {
  const { id, kind, title, body, target_user_id, target_role } = req.body ?? {};
  return res.status(id ? 200 : 201).json(out(await saveAssignment(sb, req.workspaceId, personOf(req), { id, kind, title, body, target_user_id, target_role })));
}));
// GET /v2/assignments/:id/history -> every version of one skill or guideline (GET-1250).
assignmentsV2Router.get('/:id/history', wrap(async (req, res, sb) => res.json({ history: await skillHistory(sb, req.workspaceId, req.params.id) })));
assignmentsV2Router.post('/:id/remove', wrap(async (req, res, sb) => res.json(out(await removeAssignment(sb, req.workspaceId, personOf(req), req.params.id)))));

export const changesV2Router = Router();
changesV2Router.use(operator);
changesV2Router.get('/', wrap(async (req, res, sb) => res.json({ changes: await listChanges(sb, req.workspaceId) })));
changesV2Router.post('/:id/rollback', wrap(async (req, res, sb) => res.json(out(await rollbackChange(sb, req.workspaceId, personOf(req), req.params.id)))));
