// What operators give people and their agents (GET-1122): a skill or a pinned instruction, for one
// person, a GTM role or everyone. A person's agent reads them through the desk. Every change goes in
// workspace_changes with what it replaced, so it can be rolled back. Nothing is deleted.
import { randomUUID } from 'node:crypto';

const fail = (status, message) => { throw Object.assign(new Error(message), { status }); };
/** One line: a title reaches other people's agents, so it can't carry its own headings. Pure. */
export const oneLine = (s) => String(s ?? '').replace(/[\s\u0000-\u001f\u007f\u2028\u2029]+/g, ' ').trim();
async function rows(q) { const { data, error } = await q; if (error) throw error; return data ?? []; }
async function one(q) { const { data, error } = await q; if (error) throw error; return data; }
const now = () => new Date().toISOString();
const COLS = 'id, kind, title, body, target_user_id, target_role, status, created_at, updated_at, created_by';
const FIELDS = ['kind', 'title', 'body', 'target_user_id', 'target_role', 'status'];
const pick = (a) => Object.fromEntries(FIELDS.map(k => [k, a[k] ?? null]));

/** Who an assignment is for, in words. Pure. */
export const audienceOf = (a, names = {}) => a.target_user_id ? (names[a.target_user_id] ?? 'One person') : a.target_role ? `Role: ${a.target_role}` : 'Everyone';

/** Is this assignment for this person? 'ambassador' holds every role. Pure. */
export function assignedTo(a, { userId, roles = [] }) {
  if (a.status !== 'active') return false;
  if (a.target_user_id) return a.target_user_id === userId;
  if (a.target_role) return roles.includes(a.target_role) || roles.includes('ambassador');
  return true;
}

/** A person's GTM roles in this workspace. */
export async function rolesOf(sb, ws, userId) {
  const m = await one(sb.from('workspace_members').select('job_roles, job_role').eq('workspace_id', ws).eq('user_id', userId).maybeSingle());
  return Array.isArray(m?.job_roles) && m.job_roles.length ? m.job_roles : m?.job_role ? [m.job_role] : [];
}

/** A skill someone made for themselves: theirs, on their own desk. Pure. */
export const isOwnSkill = (a) => a.kind === 'skill' && !!a.target_user_id && a.created_by === a.target_user_id;

/** Save a person's own skill. With `id` it must already be theirs, so nobody edits what an operator assigned. */
export async function saveOwnSkill(sb, ws, userId, { id, title, body }) {
  if (id) {
    const mine = await one(sb.from('workspace_assignments').select(COLS).eq('workspace_id', ws).eq('id', id).eq('status', 'active').maybeSingle());
    if (!mine || !isOwnSkill(mine) || mine.created_by !== userId) fail(404, 'Skill not found.');
    return saveAssignment(sb, ws, userId, { id, ...(title !== undefined ? { title } : {}), ...(body !== undefined ? { body } : {}) });
  }
  return saveAssignment(sb, ws, userId, { kind: 'skill', title, body, target_user_id: userId });
}

/** How many active skills reach each person. `people`: [{ userId, roles }]. Pure. */
export const skillCounts = (assignments, people) => Object.fromEntries(people.map(p => [p.userId, assignments.filter(a => a.kind === 'skill' && assignedTo(a, p)).length]));

export async function logChange(sb, ws, actor, entry) {
  return one(sb.from('workspace_changes').insert({ workspace_id: ws, actor_user_id: actor, ...entry }).select('id').single());
}

export async function listAssignments(sb, ws) {
  return rows(sb.from('workspace_assignments').select(COLS).eq('workspace_id', ws).eq('status', 'active').order('updated_at', { ascending: false }).limit(500));
}

export async function assignmentsFor(sb, ws, who) {
  return (await listAssignments(sb, ws)).filter(a => assignedTo(a, who));
}

function validate({ kind, title, body, target_user_id, target_role }) {
  if (!['skill', 'pin'].includes(kind)) fail(400, 'Choose a skill or a pin.');
  if (typeof title !== 'string' || !title.trim() || title.length > 200) fail(400, 'Give it a title of up to 200 characters.');
  if (typeof body !== 'string' || !body.trim() || body.length > 65536) fail(400, 'Write what it says, up to 64 KB.');
  if (target_user_id && target_role) fail(400, 'Choose one person or one role.');
}

/** Add one, or with `id` change one. A field left out of a change stays as it was, so an edit never
 *  widens who it reaches: pass target_user_id and target_role as null to send it to everyone. */
export async function saveAssignment(sb, ws, actor, input) {
  const current = input.id ? await one(sb.from('workspace_assignments').select(COLS).eq('workspace_id', ws).eq('id', input.id).eq('status', 'active').maybeSingle()) : null;
  if (input.id && !current) fail(404, 'Assignment not found.');
  const keep = (k) => (input[k] !== undefined ? input[k] : current?.[k] ?? null);
  const merged = { kind: keep('kind'), title: keep('title'), body: keep('body'), target_user_id: keep('target_user_id'), target_role: keep('target_role') };
  validate(merged);
  const fields = { ...merged, title: oneLine(merged.title) };
  if (fields.target_user_id) {
    const seat = await one(sb.from('workspace_members').select('user_id').eq('workspace_id', ws).eq('user_id', fields.target_user_id).maybeSingle());
    if (!seat) fail(404, 'That person is not in this workspace.');
  }
  // Logged before it applies: a change that reaches people's agents is never unrecorded.
  const id = current?.id ?? randomUUID();
  await logChange(sb, ws, actor, { action: current ? `${fields.kind}_updated` : `${fields.kind}_assigned`, subject: fields.title, audience: audienceOf(fields), assignment_id: id, before: current ? pick(current) : null, after: { ...fields, status: 'active' } });
  return current
    ? one(sb.from('workspace_assignments').update({ ...fields, updated_by: actor, updated_at: now() }).eq('workspace_id', ws).eq('id', id).select(COLS).single())
    : one(sb.from('workspace_assignments').insert({ id, workspace_id: ws, ...fields, status: 'active', created_by: actor, updated_by: actor }).select(COLS).single());
}

export async function removeAssignment(sb, ws, actor, id) {
  const current = await one(sb.from('workspace_assignments').select(COLS).eq('workspace_id', ws).eq('id', id).eq('status', 'active').maybeSingle());
  if (!current) fail(404, 'Assignment not found.');
  await logChange(sb, ws, actor, { action: `${current.kind}_removed`, subject: current.title, audience: audienceOf(current), assignment_id: id, before: pick(current), after: { ...pick(current), status: 'removed' } });
  return one(sb.from('workspace_assignments').update({ status: 'removed', updated_by: actor, updated_at: now() }).eq('workspace_id', ws).eq('id', id).select(COLS).single());
}

export async function listChanges(sb, ws, { limit = 50 } = {}) {
  return rows(sb.from('workspace_changes').select('id, action, subject, audience, assignment_id, actor_user_id, rolled_back_at, created_at').eq('workspace_id', ws).order('created_at', { ascending: false }).limit(Math.min(limit, 200)));
}

/**
 * Put an assignment back as it was before this change. Only the newest change still standing can be
 * undone, so a rollback never overwrites later work or brings back what was removed since. The
 * rollback is a change too, and claiming it first means two at once can't both run.
 */
export async function rollbackChange(sb, ws, actor, changeId) {
  const c = await one(sb.from('workspace_changes').select('id, action, assignment_id, before, subject, audience, rolled_back_at, created_at').eq('workspace_id', ws).eq('id', changeId).maybeSingle());
  if (!c) fail(404, 'Change not found.');
  if (!c.assignment_id) fail(400, 'This change has no rollback. Push the earlier version instead.');
  if (c.action === 'rolled_back') fail(400, 'A rollback can\'t be rolled back. Assign it again instead.');
  if (c.rolled_back_at) fail(409, 'This change was already rolled back.');
  const standing = await rows(sb.from('workspace_changes').select('id, action, rolled_back_at').eq('workspace_id', ws).eq('assignment_id', c.assignment_id).order('created_at', { ascending: false }));
  if (standing.find(x => x.action !== 'rolled_back' && !x.rolled_back_at)?.id !== c.id) fail(409, 'A later change came after this one. Undo that first.');
  const restored = c.before ?? { status: 'removed' };
  const claimed = await rows(sb.from('workspace_changes').update({ rolled_back_at: now() }).eq('workspace_id', ws).eq('id', c.id).is('rolled_back_at', null).select('id'));
  if (!claimed.length) fail(409, 'This change was already rolled back.');
  const saved = await one(sb.from('workspace_assignments').update({ ...restored, updated_by: actor, updated_at: now() }).eq('workspace_id', ws).eq('id', c.assignment_id).select(COLS).single());
  await logChange(sb, ws, actor, { action: 'rolled_back', subject: c.subject, audience: c.audience, assignment_id: c.assignment_id, after: pick(saved) });
  return saved;
}

/** What a person's agent should know now. New means changed since the agent last looked. */
export async function deskFor(sb, ws, { userId, roles, documents, peek = false }) {
  const seen = (await one(sb.from('workspace_desk_seen').select('seen_at').eq('workspace_id', ws).eq('user_id', userId).maybeSingle()))?.seen_at ?? null;
  const fresh = (at) => !seen || Date.parse(at) > Date.parse(seen);
  const assigned = (await assignmentsFor(sb, ws, { userId, roles })).map(a => ({ id: a.id, kind: a.kind, title: oneLine(a.title), new: fresh(a.updated_at), ...(a.kind === 'pin' ? { body: a.body } : {}) }));
  const docs = documents.filter(d => fresh(d.updated_at)).map(d => ({ id: d.id, title: oneLine(d.title), folder: oneLine(d.folder ?? 'Library'), updated_at: d.updated_at }));
  // A client listing its slash commands isn't the agent reading its desk.
  if (!peek) await one(sb.from('workspace_desk_seen').upsert({ workspace_id: ws, user_id: userId, seen_at: now() }, { onConflict: 'workspace_id,user_id' }).select('user_id').single());
  return { seen_at: seen, pins: assigned.filter(a => a.kind === 'pin'), skills: assigned.filter(a => a.kind === 'skill'), new_documents: docs };
}

/** What reaches this person, with its text, for Artifacts > Skills (GET-1250). A person reading the
 *  list is not their agent reading its desk, so nothing is marked seen and no open is counted. */
export async function deskLibrary(sb, ws, { userId, roles }) {
  const mine = await assignmentsFor(sb, ws, { userId, roles });
  const people = await workspacePeople(sb, ws);
  const makers = await creatorsOf(sb, mine);
  return mine.map(a => ({
    id: a.id, kind: a.kind, title: oneLine(a.title), body: a.body, audience: isOwnSkill(a) ? 'Only me' : audienceOf(a), own: isOwnSkill(a), updated_at: a.updated_at,
    created_at: a.created_at ?? null, creator: makers.get(a.created_by) ?? null, created_by: makers.get(a.created_by)?.name ?? null,
    shared: reachOf(a, people),
  }));
}

/** Who made each assignment, as a face for Artifacts > Skills' Created by (GET-1340): id, name, photo. */
async function creatorsOf(sb, list) {
  const ids = [...new Set(list.map(a => a.created_by).filter(Boolean))];
  if (!ids.length) return new Map();
  const users = await rows(sb.from('users').select('id, name, email, profile_picture_url').in('id', ids));
  return new Map(users.map(u => [u.id, { id: u.id, name: u.name || u.email || 'Someone', avatar: u.profile_picture_url ?? null }]));
}

/** The workspace's people with their GTM roles and photo, to show who a skill reaches (GET-1250). */
export async function workspacePeople(sb, ws) {
  const seats = await rows(sb.from('workspace_members').select('user_id, job_roles, job_role').eq('workspace_id', ws));
  const ids = seats.map(x => x.user_id).filter(Boolean);
  if (!ids.length) return [];
  const users = new Map((await rows(sb.from('users').select('id, name, email, profile_picture_url').in('id', ids))).map(u => [u.id, u]));
  return seats.filter(x => x.user_id).map(x => {
    const u = users.get(x.user_id) ?? {};
    return { id: x.user_id, name: u.name || u.email || 'Someone', avatar: u.profile_picture_url ?? null, roles: Array.isArray(x.job_roles) && x.job_roles.length ? x.job_roles : x.job_role ? [x.job_role] : [] };
  });
}

/** The people an active assignment reaches, as faces: id, name, photo. Pure. */
export const reachOf = (a, people) => people.filter(p => assignedTo({ ...a, status: 'active' }, { userId: p.id, roles: p.roles })).map(({ id, name, avatar }) => ({ id, name, avatar }));

const HISTORY_ACTION = { assigned: 'created', updated: 'updated', removed: 'removed' };
/**
 * Every version of one skill or guideline, newest first (GET-1250): what it said, who changed it and
 * when. Only the newest change still standing can be undone, as rollbackChange decides.
 */
export async function skillHistory(sb, ws, assignmentId) {
  const changes = await rows(sb.from('workspace_changes').select('id, action, after, actor_user_id, rolled_back_at, created_at').eq('workspace_id', ws).eq('assignment_id', assignmentId).order('created_at', { ascending: false }).limit(200));
  const ids = [...new Set(changes.map(c => c.actor_user_id).filter(Boolean))];
  const users = ids.length ? await rows(sb.from('users').select('id, name, email').in('id', ids)) : [];
  const names = Object.fromEntries(users.map(u => [u.id, u.name || u.email || 'Someone']));
  const standing = changes.find(c => c.action !== 'rolled_back' && !c.rolled_back_at)?.id ?? null;
  return changes.map(c => ({
    id: c.id, action: c.action === 'rolled_back' ? 'restored' : HISTORY_ACTION[String(c.action).split('_').pop()] ?? c.action,
    at: c.created_at, by: names[c.actor_user_id] ?? null, title: c.after?.title ?? null, body: c.after?.body ?? null,
    undone: !!c.rolled_back_at, can_undo: c.id === standing,
  }));
}

/** An agent opened this skill. Best-effort: a failed log never stops the skill from loading. */
export async function recordSkillOpen(sb, ws, assignmentId, userId) {
  try { await sb.from('workspace_skill_opens').insert({ workspace_id: ws, assignment_id: assignmentId, user_id: userId }); }
  catch (e) { console.warn('[skills] open not logged:', e?.message ?? e); }
}

/** Opens over the last 30 days, one row per skill: who and when. `opens`: [{ assignment_id, user_id, opened_at }]. Pure. */
export function openStats(opens) {
  const out = new Map();
  for (const o of opens) {
    const s = out.get(o.assignment_id) ?? { opens: 0, last_opened_at: null, people: new Set() };
    s.opens++; s.people.add(o.user_id);
    if (!s.last_opened_at || Date.parse(o.opened_at) > Date.parse(s.last_opened_at)) s.last_opened_at = o.opened_at;
    out.set(o.assignment_id, s);
  }
  return out;
}

/** Every skill for the Skills page: who it's for, who made it, when it changed, who opens it.
 *  `withPins` (Artifacts > Skills, GET-1250): the pins too, shown there as Guidelines. */
export async function skillOverview(sb, ws, { now = Date.now(), withPins = false } = {}) {
  const skills = (await listAssignments(sb, ws)).filter(a => a.kind === 'skill' || (withPins && a.kind === 'pin'));
  const since = new Date(now - 30 * 86_400_000).toISOString();
  const opens = await rows(sb.from('workspace_skill_opens').select('assignment_id, user_id, opened_at').eq('workspace_id', ws).gte('opened_at', since).limit(10000));
  const stats = openStats(opens);
  const ids = [...new Set([...skills.flatMap(s => (s.created_by ? [s.created_by] : [])), ...skills.flatMap(s => (s.target_user_id ? [s.target_user_id] : [])), ...opens.map(o => o.user_id)])];
  const users = ids.length ? await rows(sb.from('users').select('id, name, email').in('id', ids)) : [];
  const names = Object.fromEntries(users.map(u => [u.id, u.name || u.email || 'Someone']));
  const people = await workspacePeople(sb, ws);
  const makers = await creatorsOf(sb, skills);
  return skills.map(s => {
    const st = stats.get(s.id);
    return {
      id: s.id, kind: s.kind, title: s.title, body: s.body, target_user_id: s.target_user_id, target_role: s.target_role, audience: audienceOf(s, names), own: isOwnSkill(s), created_by: names[s.created_by] ?? null, updated_at: s.updated_at,
      created_at: s.created_at ?? null, creator: makers.get(s.created_by) ?? null,
      opens_30d: st?.opens ?? 0, last_opened_at: st?.last_opened_at ?? null, used_by: st ? [...st.people].map(id => names[id] ?? 'Someone') : [],
      shared: reachOf(s, people),
    };
  });
}
