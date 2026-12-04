import { Router } from 'express';
import { getSupabaseClient } from '@useroothq/core';
import { verifySupabaseAuth } from '../../middleware/supabaseAuth.mjs';

export const connectRouter = Router();

// GET /api/connect/cli-status?workspace_id=<id>
// Has a Root CLI / MCP client ever called in for this workspace? verifyApiKey stamps
// api_keys.last_used_at on every tool call, so a non-null last_used_at means the agent
// connected. The Install page polls this to flip "Waiting…" → "Agent connected".
connectRouter.get('/cli-status', verifySupabaseAuth, async (req, res) => {
  try {
    const supabase = getSupabaseClient();
    const { workspace_id } = req.query;
    if (!workspace_id) return res.status(400).json({ error: 'workspace_id_required' });

    const { data, error } = await supabase
      .from('api_keys')
      .select('last_used_at')
      .eq('workspace_id', workspace_id)
      .not('last_used_at', 'is', null)
      .order('last_used_at', { ascending: false })
      .limit(1)
      .maybeSingle();
    if (error) throw error;

    const lastUsed = data?.last_used_at ?? null;
    return res.json({ connected: !!lastUsed, last_used_at: lastUsed });
  } catch (err) {
    console.error('[GET /api/connect/cli-status]', err);
    return res.status(500).json({ error: 'internal_error' });
  }
});

/** The newest agent this person signed in with that has made a call, from their OAuth key rows
 *  (newest last_used_at first) and the client names. Pure, for tests (GET-1431). */
export function agentStatusFrom(keys, clients) {
  const used = (keys ?? []).filter((k) => k?.last_used_at && !k.revoked_at && k.oauth_client_id);
  if (!used.length) return { connected: false, client: null, last_used_at: null };
  used.sort((a, b) => String(b.last_used_at).localeCompare(String(a.last_used_at)));
  const top = used[0];
  const name = (clients ?? []).find((c) => c.client_id === top.oauth_client_id)?.client_name ?? null;
  return { connected: true, client: name, last_used_at: top.last_used_at };
}

/** The person's agent status (see agent-status below), read. */
async function loadAgentStatus(supabase, workspaceId, internalUserId) {
  if (!internalUserId) return agentStatusFrom([], []);
  const { data: keys, error } = await supabase
    .from('api_keys')
    .select('oauth_client_id, last_used_at, revoked_at')
    .eq('workspace_id', workspaceId)
    .eq('created_by_user_id', internalUserId)
    .not('oauth_client_id', 'is', null)
    .not('last_used_at', 'is', null)
    .is('revoked_at', null)
    .order('last_used_at', { ascending: false })
    .limit(5);
  if (error) throw error;
  const ids = [...new Set((keys ?? []).map((k) => k.oauth_client_id))];
  const { data: clients } = ids.length
    ? await supabase.from('oauth_clients').select('client_id, client_name').in('client_id', ids)
    : { data: [] };
  return agentStatusFrom(keys, clients);
}

// GET /api/connect/agent-status?workspace_id=<id>
// Has an agent this person signed in with (Claude, ChatGPT, Claude Code, Cursor: the OAuth sign-in
// mints an api_keys row with oauth_client_id) made a call yet? verifyApiKey stamps last_used_at on
// every call. Only the person's own OAuth keys count, so the AI subscription runner's key, a teammate's
// agent or a hand-made key never flip it. /welcome polls this before it shows the onboarding prompt.
connectRouter.get('/agent-status', verifySupabaseAuth, async (req, res) => {
  try {
    const { workspace_id } = req.query;
    if (!workspace_id) return res.status(400).json({ error: 'workspace_id_required' });
    return res.json(await loadAgentStatus(getSupabaseClient(), workspace_id, req.internalUserId));
  } catch (err) {
    console.error('[GET /api/connect/agent-status]', err);
    return res.status(500).json({ error: 'internal_error' });
  }
});

/** Home's step ticks from what was read. `readings` null = could not count (a build without the table). Pure. */
export function homeStatusFrom(agent, readings) {
  return { agent, audit: { done: readings === null ? null : Number(readings) > 0 } };
}

// GET /api/connect/home-status?workspace_id=<id> (GET-1772)
// Home's setup steps: is this person's agent connected (the same signal as agent-status), and has the
// workspace run its first GTM audit (a saved reading, the same count whoami's next_steps use).
connectRouter.get('/home-status', verifySupabaseAuth, async (req, res) => {
  try {
    const supabase = getSupabaseClient();
    const { workspace_id } = req.query;
    if (!workspace_id) return res.status(400).json({ error: 'workspace_id_required' });
    const [agent, readings] = await Promise.all([
      loadAgentStatus(supabase, workspace_id, req.internalUserId),
      supabase.from('gtm_audit_readings').select('workspace_id', { count: 'exact', head: true }).eq('workspace_id', workspace_id)
        .then(({ count, error }) => (error ? null : count ?? 0), () => null),
    ]);
    return res.json(homeStatusFrom(agent, readings));
  } catch (err) {
    console.error('[GET /api/connect/home-status]', err);
    return res.status(500).json({ error: 'internal_error' });
  }
});
