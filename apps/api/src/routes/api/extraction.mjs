// /api/extraction — Settings > Extraction (GET-1147). What is read from a call depends on who it is
// with: the default groups (@useroothq/core relationshipGroups), the items a workspace adds to them, and
// groups of its own. Members read; admins change.
//
//   GET    /                      the workspace's groups, each with how many calls it holds and the latest
//                                  ones (from call_relationships), and the categories a group can file
//   PUT    /groups/:key/items     { items }   the items added to a default or own group
//   POST   /groups                { label, description, categories, items, insights }   a group of its own
//   PUT    /groups/:key           { categories, insights, about_us } on a default; on one of its own,
//                                  label and description too. A teammate's group has nothing to switch.
//   DELETE /groups/:key/changes   a default back to how it ships
//   DELETE /groups/:key           archive one of its own (a default can't be removed)

import { Router } from 'express';
import {
  getSupabaseClient, CLAIM_CATEGORIES, DEFAULT_EXTRACTION_GROUPS, mergeGroups, normalizeCustomGroup, normalizeItems,
  normalizeCategories,
} from '@useroothq/core';
import { verifySupabaseAuth } from '../../middleware/supabaseAuth.mjs';
import { isWorkspaceAdmin, isWorkspaceMember } from '../../lib/authz.mjs';

const isDefault = (key) => DEFAULT_EXTRACTION_GROUPS.some(g => g.key === key);
const isTeam = (key) => DEFAULT_EXTRACTION_GROUPS.some(g => g.key === key && g.team);
const RECENT = 5;
const CALL_WINDOW = 1000;

/** Each group's calls: how many, and the latest few with the read's reason. Pure. */
export function callsByGroup(rows = []) {
  const out = new Map();
  for (const r of rows) {
    const g = out.get(r.group_key) ?? out.set(r.group_key, { calls: 0, recent: [] }).get(r.group_key);
    g.calls++;
    if (g.recent.length < RECENT) g.recent.push({ title: r.title || 'Meeting', at: r.occurred_at ?? r.updated_at ?? null, why: r.why ?? null, unsure: !!r.unsure });
  }
  return out;
}
const COLUMNS = 'key, label, description, categories, items, insights, about_us, ours, archived_at';

/** A key for a new group from its label, never one already taken. Pure. */
export function keyFor(label, taken = new Set()) {
  const base = (String(label ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').replace(/^[^a-z]+/, '') || 'group').slice(0, 32);
  const stem = base.length < 2 ? `${base}_group` : base;
  let key = stem;
  for (let n = 2; taken.has(key) || isDefault(key); n++) key = `${stem}_${n}`;
  return key;
}

export function extractionRouter({
  db = getSupabaseClient, auth = verifySupabaseAuth,
  roles = { member: isWorkspaceMember, admin: isWorkspaceAdmin },
} = {}) {
  const router = Router();

  // Express 4 doesn't catch a rejected async handler: every step here answers its own errors.
  const guarded = (route, handler) => async (req, res, next) => {
    try { await handler(req, res, next); } catch (err) {
      console.error(`[${route}]`, err.message);
      if (!res.headersSent) res.status(err.notSetUp ? 503 : 500).json({ error: err.notSetUp ? 'not_set_up' : 'internal_error' });
    }
  };
  const member = guarded('extraction member', async (req, res, next) => {
    const workspaceId = req.query.workspaceId ?? req.body?.workspaceId;
    if (typeof workspaceId !== 'string') return res.status(400).json({ error: 'workspaceId_required' });
    if (!req.internalUserId || !await roles.member(db(), workspaceId, req.internalUserId)) return res.status(403).json({ error: 'not_a_member' });
    req.workspaceId = workspaceId;
    next();
  });
  const admin = guarded('extraction admin', async (req, res, next) => {
    if (!await roles.admin(db(), req.workspaceId, req.internalUserId)) return res.status(403).json({ error: 'admin_required' });
    next();
  });
  // A database without the table yet (the migration not applied) reads as no additions, and a write
  // says so instead of failing as an error.
  const notSetUp = (error) => error?.code === '42P01' || error?.code === 'PGRST205';
  const rowsOf = async (workspaceId) => {
    const { data, error } = await db().from('extraction_groups').select(COLUMNS).eq('workspace_id', workspaceId);
    if (notSetUp(error)) return [];
    if (error) throw error;
    return data ?? [];
  };
  const save = async (row) => {
    const { error } = await db().from('extraction_groups').upsert({ ...row, updated_at: new Date().toISOString() }, { onConflict: 'workspace_id,key' });
    if (notSetUp(error)) throw Object.assign(new Error('extraction_groups missing'), { notSetUp: true });
    if (error) throw error;
  };

  // The latest verdicts, newest call first. None yet, or no table, is an empty list.
  const verdictsOf = async (workspaceId) => {
    const { data, error } = await db().from('call_relationships').select('group_key, title, occurred_at, why, unsure, updated_at')
      .eq('workspace_id', workspaceId).order('occurred_at', { ascending: false, nullsFirst: false }).limit(CALL_WINDOW);
    if (notSetUp(error) || error?.code === '42703') return [];
    if (error) throw error;
    return data ?? [];
  };

  router.get('/', auth, member, guarded('GET /api/extraction', async (req, res) => {
    const [rows, isAdmin, verdicts] = await Promise.all([
      rowsOf(req.workspaceId), roles.admin(db(), req.workspaceId, req.internalUserId), verdictsOf(req.workspaceId),
    ]);
    const calls = callsByGroup(verdicts);
    res.json({
      groups: mergeGroups(rows).map(g => ({ ...g, calls: calls.get(g.key)?.calls ?? 0, recent: calls.get(g.key)?.recent ?? [] })),
      is_admin: !!isAdmin,
      categories: CLAIM_CATEGORIES.map(c => ({ key: c.key, label: c.label ?? c.key })),
    });
  }));

  router.put('/groups/:key/items', auth, member, admin, guarded('PUT /api/extraction/groups/items', async (req, res) => {
    const { key } = req.params;
    const own = !isDefault(key) && (await rowsOf(req.workspaceId)).find(r => r.key === key && !r.archived_at);
    if (!isDefault(key) && !own) return res.status(404).json({ error: 'not_found' });
    const items = normalizeItems(req.body?.items);
    await save({ workspace_id: req.workspaceId, key, items, updated_by: req.internalUserId });
    res.json({ key, items });
  }));

  router.post('/groups', auth, member, admin, guarded('POST /api/extraction/groups', async (req, res) => {
    const rows = await rowsOf(req.workspaceId);
    const key = keyFor(req.body?.label, new Set(rows.map(r => r.key)));
    const group = normalizeCustomGroup({ ...req.body, key });
    if (!group) return res.status(400).json({ error: 'label_and_description_required' });
    if (rows.filter(r => !isDefault(r.key) && !r.archived_at).length >= 20) return res.status(400).json({ error: 'too_many_groups' });
    const { builtin: _builtin, ...row } = group;
    await save({ workspace_id: req.workspaceId, ...row, archived_at: null, updated_by: req.internalUserId });
    res.status(201).json(group);
  }));

  router.put('/groups/:key', auth, member, admin, guarded('PUT /api/extraction/groups', async (req, res) => {
    const { key } = req.params;
    if (isTeam(key)) return res.status(400).json({ error: 'team_group' });
    if (isDefault(key)) {
      // A default's switches only: what it keeps, insights, and what they said about us.
      const body = req.body ?? {};
      const set = {
        ...(Array.isArray(body.categories) ? { categories: normalizeCategories(body.categories) } : {}),
        ...(typeof body.insights === 'boolean' ? { insights: body.insights } : {}),
        ...(typeof body.about_us === 'boolean' ? { about_us: body.about_us } : {}),
      };
      if (!Object.keys(set).length) return res.status(400).json({ error: 'nothing_to_change' });
      await save({ workspace_id: req.workspaceId, key, ...set, updated_by: req.internalUserId });
      return res.json(mergeGroups(await rowsOf(req.workspaceId)).find(g => g.key === key));
    }
    const current = (await rowsOf(req.workspaceId)).find(r => r.key === key && !r.archived_at);
    if (!current) return res.status(404).json({ error: 'not_found' });
    const group = normalizeCustomGroup({ ...current, ...req.body, key, items: current.items });
    if (!group) return res.status(400).json({ error: 'label_and_description_required' });
    const { builtin: _builtin, ...row } = group;
    await save({ workspace_id: req.workspaceId, ...row, updated_by: req.internalUserId });
    res.json(group);
  }));

  router.delete('/groups/:key/changes', auth, member, admin, guarded('DELETE /api/extraction/groups/changes', async (req, res) => {
    const { key } = req.params;
    if (!isDefault(key)) return res.status(400).json({ error: 'not_a_default' });
    await save({ workspace_id: req.workspaceId, key, categories: null, insights: null, about_us: null, updated_by: req.internalUserId });
    res.json(mergeGroups(await rowsOf(req.workspaceId)).find(g => g.key === key));
  }));

  router.delete('/groups/:key', auth, member, admin, guarded('DELETE /api/extraction/groups', async (req, res) => {
    const { key } = req.params;
    if (isDefault(key)) return res.status(400).json({ error: 'default_group' });
    const { error } = await db().from('extraction_groups').update({ archived_at: new Date().toISOString(), updated_by: req.internalUserId })
      .eq('workspace_id', req.workspaceId).eq('key', key);
    if (error) throw error;
    res.json({ key, archived: true });
  }));

  return router;
}
