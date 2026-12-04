// Workspace signals (GET-862): moved from routes/api/signals.mjs, which keeps the webhook ingest.
// Mounted by hosted/index.mjs before the public /api/signals router (mountEarly).
import { Router } from 'express';
import { getSupabaseClient } from '@useroothq/core';
import { workspaceMembership, listCustomSignals, saveCustomSignal, archiveCustomSignal, reprocessCustomSignal, customSignalHits, signalCatalog, withConnectedRecorders, pickable, SIGNAL_GROUPS } from '@useroothq/core/features';
import { verifySupabaseAuth } from '../../middleware/supabaseAuth.mjs';
import { customSignalCreditGate } from '../../lib/customSignalRuntime.mjs';

// ─── Workspace signals (GET-862) ─────────────────────────────────────────────────────────────
// What can start a play, and the workspace's own custom signals. A custom signal belongs to the
// workspace; any member may list them, and only a signal's owner changes it.
//
// These share /api/signals with the webhook-url route above, so this router is mounted FIRST and
// guards each of its own routes (auth): a path it does not own, like
// /webhook-url, falls through to signalsRouter untouched.
//
//   GET  /api/signals/catalog          { builtin: [entry], custom: [entry], groups, recorders, connected }   (signalCatalog in core;
//                                      meeting.done offers only the connected recorders, `connected` = every connected tool slug, GET-892)
//   GET  /api/signals                  { signals: [definition + archived] }
//   POST /api/signals                  { signal }   create
//   PUT  /api/signals/:id              { signal }   edit, review, activate (owner, version-checked)
//   POST /api/signals/:id/archive      { signal }   retire: inactive, key never reused
//   POST /api/signals/:id/reprocess    { signal }   credit-gated

const SIGNAL_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The router with its collaborators injectable, so the tests run it without a database or plan. */
/**
 * The tool slugs a workspace has connected (workflow_provider_connections), shared and personal
 * alike: a meeting signal fires on any member's recorder, so a teammate's Granola counts.
 */
export async function workspaceConnectedSlugs(sb, workspaceId) {
  const { data, error } = await sb.from('workflow_provider_connections').select('workflow_providers(name)').eq('workspace_id', workspaceId);
  if (error) throw error;
  return [...new Set((data ?? []).map(c => String(c.workflow_providers?.name ?? '').toLowerCase().replace(/_oauth$/, '')).filter(Boolean))].sort();
}

export function makeWorkspaceSignalsRouter({ getSb = getSupabaseClient, guards = [verifySupabaseAuth], creditGate = customSignalCreditGate, connectedSlugs = workspaceConnectedSlugs } = {}) {
  const router = Router();
  const route = (fn) => [...guards, async (req, res) => {
    try {
      if (!req.workspaceId || !req.internalUserId) return res.status(400).json({ error: 'Workspace and signed-in member are required.' });
      if (req.params.id && !SIGNAL_ID.test(req.params.id)) return res.status(400).json({ error: 'Invalid identifier.' });
      const sb = getSb();
      await workspaceMembership(sb, req.workspaceId, req.internalUserId);
      await fn(req, res, sb);
    } catch (e) {
      if (e.code === '42P01' || e.code === 'PGRST205' || ((e.code === '42703' || e.code === 'PGRST204') && /archived_at|\bkey\b|sources/.test(e.message ?? ''))) return res.status(409).json({ error: 'The workspace signals migration has not been applied.' });
      if (!e.status) console.error('[signals]', e);
      res.status(e.status ?? 500).json({ error: e.status ? e.message : 'Could not save or load the signal.' });
    }
  }];
  router.get('/catalog', ...route(async (req, res, sb) => {
    const [custom, connected] = await Promise.all([
      listCustomSignals(sb, req.workspaceId, req.internalUserId),
      // A failed lookup offers every recorder rather than none: the picker still works.
      connectedSlugs(sb, req.workspaceId).catch(err => { console.error('[signals] connections', err?.message ?? err); return null; }),
    ]);
    const catalog = signalCatalog({ custom });
    res.json({ ...(connected ? { ...withConnectedRecorders(catalog, connected), connected } : pickable(catalog)), groups: SIGNAL_GROUPS });
  }));
  router.get('/', ...route(async (req, res, sb) => {
    const signals = await listCustomSignals(sb, req.workspaceId, req.internalUserId);
    const hits = await customSignalHits(sb, req.workspaceId, signals.slice(0, 100).map(s => s.id));
    res.json({ signals: signals.map(s => ({ ...s, hits: hits[s.id] ?? null })) });
  }));
  router.post('/', ...route(async (req, res, sb) => res.status(201).json({ signal: await saveCustomSignal(sb, req.workspaceId, req.internalUserId, req.body ?? {}) })));
  router.put('/:id', ...route(async (req, res, sb) => res.json({ signal: await saveCustomSignal(sb, req.workspaceId, req.internalUserId, req.body ?? {}, req.params.id) })));
  router.post('/:id/archive', ...route(async (req, res, sb) => res.json({ signal: await archiveCustomSignal(sb, req.workspaceId, req.internalUserId, req.params.id) })));
  router.post('/:id/reprocess', ...route(async (req, res, sb) => {
    await creditGate(sb, req.workspaceId);
    res.json({ signal: await reprocessCustomSignal(sb, req.workspaceId, req.internalUserId, req.params.id, req.body?.since) });
  }));
  return router;
}
export const workspaceSignalsRouter = makeWorkspaceSignalsRouter();
