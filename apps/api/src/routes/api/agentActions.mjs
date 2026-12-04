// /api/agent-actions — what the agent changed, and the button that puts it back.
//
// Read is open to any workspace member: an audit trail only a admin can see is not an audit
// trail, it is a compliance artifact. Everyone whose work the agent touches is entitled to
// see what it did.
//
// UNDO is not. Restoring the stage ladder or the ICP is a workspace-wide change, and letting
// any member reverse a configuration change an admin asked for would be a new way to break
// the workspace rather than a safety feature. So read is broad and write is owner/admin —
// the same line `canEditStages` already draws for setting them in the first place.

import { Router } from 'express';
import { getSupabaseClient } from '@useroothq/core';
import { verifySupabaseAuth } from '../../middleware/supabaseAuth.mjs';
import { isWorkspaceMember, isWorkspaceAdmin } from '../../lib/authz.mjs';
import { listAgentActions, undoAgentAction } from '../../lib/agentActions.mjs';
import { auditFromReq } from '../../lib/audit.mjs';

export const agentActionsRouter = Router();

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// GET /api/agent-actions?workspaceId=&messageId=&limit=
agentActionsRouter.get('/', verifySupabaseAuth, async (req, res) => {
  try {
    const supabase = getSupabaseClient();
    const { workspaceId, messageId, limit } = req.query;
    if (!workspaceId) return res.status(400).json({ error: 'workspaceId_required' });
    if (!(await isWorkspaceMember(supabase, workspaceId, req.internalUserId))) {
      return res.status(403).json({ error: 'forbidden' });
    }
    const actions = await listAgentActions(supabase, workspaceId, {
      limit: Number(limit) || 50,
      messageId: messageId && UUID.test(String(messageId)) ? String(messageId) : null,
    });
    // before_state can hold the whole previous ICP. The list does not need it — the card
    // renders the `from`/`to` summary — and shipping a workspace's full configuration
    // history down a list endpoint is payload nobody asked for.
    return res.json({
      actions: actions.map(a => ({
        ...a,
        before_state: { from: a.before_state?.from ?? null, unknown: !!a.before_state?.unknown },
        after_state:  { to: a.after_state?.to ?? null },
      })),
    });
  } catch (err) {
    console.error('[GET /api/agent-actions]', err);
    return res.status(500).json({ error: 'internal_error' });
  }
});

// POST /api/agent-actions/:id/undo { workspaceId }
agentActionsRouter.post('/:id/undo', verifySupabaseAuth, async (req, res) => {
  try {
    const supabase = getSupabaseClient();
    const { id } = req.params;
    const workspaceId = req.body?.workspaceId;
    if (!UUID.test(id)) return res.status(400).json({ error: 'invalid_id' });
    if (!workspaceId) return res.status(400).json({ error: 'workspaceId_required' });
    if (!(await isWorkspaceAdmin(supabase, workspaceId, req.internalUserId))) {
      return res.status(403).json({ error: 'forbidden', message: 'Only an owner or admin can reverse a workspace change.' });
    }

    const result = await undoAgentAction(supabase, workspaceId, id, req.internalUserId);
    if (result.error) {
      // `restore_failed` is the honest 409: the row is real, the reversal is not available.
      const code = result.error === 'not_found' ? 404 : result.error === 'already_undone' ? 409 : 422;
      return res.status(code).json(result);
    }

    // The undo is itself a consequential act by a person, which is what audit_log is for.
    auditFromReq(req, {
      action: 'agent_action.undo',
      target_type: 'agent_action',
      target_id: id,
      target_workspace_id: workspaceId,
      metadata: { tool: result.tool },
    });
    return res.json(result);
  } catch (err) {
    console.error('[POST /api/agent-actions/:id/undo]', err);
    return res.status(500).json({ error: 'internal_error' });
  }
});
