import { resolveFocusFor, refuseTeamQueueToMember, requestViewer } from '../../lib/visibility.mjs';
import { Router } from 'express';
import { getSupabaseClient } from '@useroothq/core';
import { RESOLVABLE, resolveUnresolvedRow } from '../../lib/unresolvedResolve.mjs';

// /v2/unresolved — the agent-facing queue of inbound events that were received but couldn't be
// tied to a contact: a meeting whose room matched nobody we know. The agent lists them, decides
// who each belongs to, and resolves it — which re-fires the normal ingest pipeline against the
// chosen contact so notes + claim/insight extraction + evidence run exactly as usual.
//
// Every note-taker that can queue a row can now be resolved (GET-229). It used to be Fireflies
// only, so a queued Granola or Fellow call was a dead end: visible, unresolvable, forever.
export const unresolvedV2Router = Router();

// GET /v2/unresolved?status=pending — list the queue for this workspace.
unresolvedV2Router.get('/', async (req, res) => {
  try {
    const supabase = getSupabaseClient();
    const workspaceId = req.workspaceId;
    if (await refuseTeamQueueToMember(supabase, workspaceId, req, res)) return;
    const status = String(req.query.status || 'pending');
    const limit = Math.min(Number(req.query.limit) || 50, 200);
    const { data, error } = await supabase
      .from('unresolved_ingest')
      .select('id, source, kind, external_id, title, occurred_at, detected_names, detected_emails, summary, status, last_seen_at, created_at, raw')
      .eq('workspace_id', workspaceId)
      .eq('status', status)
      .order('last_seen_at', { ascending: false })
      .limit(limit);
    if (error) throw error;
    // A queued call is the seat's whose notetaker sent it (GET-1143): only they see it. A row from
    // before owners were stamped has none, and stays with whoever triages the queue.
    const viewer = requestViewer(req);
    const rows = (data || [])
      .filter(r => { const owner = r.raw?.owner_user_id ?? null; return !owner || owner === viewer; })
      .map(({ raw: _raw, ...r }) => r);
    res.json({ unresolved: rows, count: rows.length });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// POST /v2/unresolved/:id/resolve  { focus }
// Attach the meeting to the contact named by `focus` and re-run the full pipeline.
unresolvedV2Router.post('/:id/resolve', async (req, res) => {
  try {
    const supabase = getSupabaseClient();
    const workspaceId = req.workspaceId;
    if (await refuseTeamQueueToMember(supabase, workspaceId, req, res)) return;
    const { focus } = req.body || {};
    if (!focus) return res.status(400).json({ error: 'focus_required' });

    const { data: row } = await supabase.from('unresolved_ingest')
      .select('*').eq('workspace_id', workspaceId).eq('id', req.params.id).maybeSingle();
    if (!row) return res.status(404).json({ error: 'not_found' });
    if (row.raw?.owner_user_id && row.raw.owner_user_id !== requestViewer(req)) return res.status(404).json({ error: 'not_found' });
    if (row.status === 'resolved') return res.json({ ok: true, already: true });
    if (!RESOLVABLE.has(row.source)) return res.status(400).json({ error: `unsupported_source_${row.source}` });

    // Resolve the target contact. Return ambiguity/not-found as 200 bodies (not
    // HTTP errors) so the MCP client renders candidates instead of throwing.
    const r = await resolveFocusFor(req, supabase, workspaceId, String(focus));
    if (r?.status === 'ambiguous') {
      return res.json({ ok: false, ambiguous: true, focus, candidates: r.candidates || [] });
    }
    if (r?.status !== 'resolved' || !r.entity_id) {
      return res.json({ ok: false, error: 'contact_not_found', focus });
    }
    const entityId = r.entity_id;

    const out = await resolveUnresolvedRow(supabase, workspaceId, row, entityId);
    if (out.error === 'worker_unreachable') {
      return res.status(503).json({ error: 'worker_unreachable', message: 'Could not reach the ingest worker to re-run this meeting.' });
    }
    if (out.error) return res.status(400).json({ error: out.error });
    res.json(out);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// POST /v2/unresolved/:id/dismiss — junk / not worth resolving.
unresolvedV2Router.post('/:id/dismiss', async (req, res) => {
  try {
    const supabase = getSupabaseClient();
    const workspaceId = req.workspaceId;
    const { data } = await supabase.from('unresolved_ingest')
      .update({ status: 'dismissed' })
      .eq('workspace_id', workspaceId).eq('id', req.params.id).select('id').maybeSingle();
    if (!data) return res.status(404).json({ error: 'not_found' });
    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});
