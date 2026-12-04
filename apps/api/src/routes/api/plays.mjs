// Ready-made Plays (GET-1469): the list, one Play with the accounts it found, and Approve / Skip.
//   GET  /api/plays?workspaceId=              the Plays with their counts
//   GET  /api/plays/:slug?workspaceId=        one Play: its steps and rows
//   POST /api/plays/:slug/rows/:id/:action    approve | skip | reopen
import { Router } from 'express';
import { getSupabaseClient } from '@useroothq/core';
import { verifySupabaseAuth } from '../../middleware/supabaseAuth.mjs';
import { isWorkspaceMember } from '../../lib/authz.mjs';
import { PLAYS, playOf, syncPlay, actOnPlayRow, enabledPlays, setPlayEnabled } from '../../lib/plays.mjs';

const UUID = /^[0-9a-f-]{36}$/i;

export function playsRouter({ db = getSupabaseClient, auth = verifySupabaseAuth, member = isWorkspaceMember, sync = syncPlay, act = actOnPlayRow } = {}) {
  const router = Router();
  const memberOf = async (req, res) => {
    const workspaceId = String(req.query.workspaceId ?? '');
    if (!UUID.test(workspaceId)) { res.status(400).json({ error: 'workspaceId_required' }); return null; }
    const supabase = db();
    if (!req.internalUserId || !await member(supabase, workspaceId, req.internalUserId)) { res.status(403).json({ error: 'not_a_member' }); return null; }
    return { supabase, workspaceId };
  };
  const fail = (res, label, err) => { console.error(`[${label}]`, err?.message); if (!res.headersSent) res.status(err?.status === 400 ? 400 : 500).json({ error: err?.status === 400 ? err.message : 'internal_error' }); };

  router.get('/', auth, async (req, res) => {
    try {
      const m = await memberOf(req, res); if (!m) return;
      // Every ready-made Play, whether it is on (GET-1475); counts only for the ones that are.
      const on = new Set(await enabledPlays(m.supabase, m.workspaceId));
      const plays = await Promise.all(PLAYS.map(async (p) => {
        const r = on.has(p.slug) ? await sync(m.supabase, m.workspaceId, req, p.slug).catch(() => null) : null;
        return { slug: p.slug, name: p.name, summary: p.summary, trigger: p.trigger, steps: p.steps.length, enabled: on.has(p.slug), counts: r?.counts ?? null };
      }));
      res.json({ plays });
    } catch (err) { fail(res, 'GET /api/plays', err); }
  });

  router.get('/:slug', auth, async (req, res) => {
    try {
      const m = await memberOf(req, res); if (!m) return;
      if (!playOf(req.params.slug)) return res.status(404).json({ error: 'not_found' });
      res.json(await sync(m.supabase, m.workspaceId, req, req.params.slug));
    } catch (err) { fail(res, 'GET /api/plays/:slug', err); }
  });

  // Turn a ready-made Play on or off (GET-1475). The person's agent does this over MCP; the app's Pause too.
  router.post('/:slug/:onoff(enable|disable)', auth, async (req, res) => {
    try {
      const m = await memberOf(req, res); if (!m) return;
      res.json({ enabled: await setPlayEnabled(m.supabase, m.workspaceId, req.params.slug, req.params.onoff === 'enable') });
    } catch (err) { fail(res, 'POST /api/plays/:slug/enable', err); }
  });

  router.post('/:slug/rows/:id/:action', auth, async (req, res) => {
    try {
      const m = await memberOf(req, res); if (!m) return;
      if (!UUID.test(req.params.id)) return res.status(400).json({ error: 'invalid_id' });
      const ok = await act(m.supabase, m.workspaceId, req.params.slug, req.params.id, req.params.action, req);
      res.status(ok ? 200 : 404).json(ok ? { ok: true } : { error: 'not_found' });
    } catch (err) { fail(res, 'POST /api/plays/:slug/rows', err); }
  });
  return router;
}
