// /v2/inbox — the Inbox over the API (GET-1399): who to go back to, and why, on accounts already
// in the graph. The same rows the app's Inbox shows (lib/signalInbox.mjs), so a rep's own agent
// and the MCP `inbox` tool work the same list, and Done / Not relevant made here stick there.
//
//   GET  /v2/inbox?kind=reply|followup|signal|stalled&limit=   the open rows, the strongest first
//   GET  /v2/inbox/:id                             one row, any status
//   POST /v2/inbox/:id/done|dismiss|reopen
import { Router } from 'express';
import { getSupabaseClient } from '@useroothq/core';
import { KINDS, syncInbox, getInboxItem, actOnInbox } from '../../lib/signalInbox.mjs';
import { requireAction } from '../../lib/v2Query.mjs';

export const inboxV2Router = Router();
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

inboxV2Router.get('/', async (req, res) => {
  try {
    const kind = KINDS.includes(req.query.kind) ? req.query.kind : null;
    const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 50, 1), 200);
    const items = await syncInbox(getSupabaseClient(), req.workspaceId, req, { kind, limit });
    return res.json({ items, count: items.length });
  } catch (err) {
    console.error('[GET /v2/inbox]', err);
    return res.status(500).json({ error: 'internal_error' });
  }
});

inboxV2Router.get('/:id', async (req, res) => {
  try {
    if (!UUID.test(req.params.id)) return res.status(400).json({ error: 'invalid_id' });
    const item = await getInboxItem(getSupabaseClient(), req.workspaceId, req.params.id, req);
    return item ? res.json({ item }) : res.status(404).json({ error: 'not_found' });
  } catch (err) {
    console.error('[GET /v2/inbox/:id]', err);
    return res.status(500).json({ error: 'internal_error' });
  }
});

inboxV2Router.post('/:id/:action', requireAction('inbox.write'), async (req, res) => {
  try {
    if (!UUID.test(req.params.id)) return res.status(400).json({ error: 'invalid_id' });
    const ok = await actOnInbox(getSupabaseClient(), req.workspaceId, req.params.id, req.params.action, req);
    return ok ? res.json({ ok: true }) : res.status(404).json({ error: 'not_found' });
  } catch (err) {
    if (err.status === 400) return res.status(400).json({ error: err.message });
    console.error('[POST /v2/inbox/:id/:action]', err);
    return res.status(500).json({ error: 'internal_error' });
  }
});
