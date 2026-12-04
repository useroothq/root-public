// /api/secrets — a workspace's credentials for sandbox skills.
//
// Secrets are stored encrypted and injected into a run container only for the skill
// that declared them. This endpoint manages the NAMES and sets values; it never
// returns a value back to the client — once set, a secret can be replaced or deleted,
// not read. A skill picks up a secret by listing its name in `required_secrets`.

import { Router } from 'express';
import { getSupabaseClient } from '@useroothq/core';
import { verifySupabaseAuth } from '../../middleware/supabaseAuth.mjs';
import { setWorkspaceSecret, listWorkspaceSecretNames, deleteWorkspaceSecret } from '../../lib/sandboxSecrets.mjs';

export const secretsRouter = Router();

const scope = (req) => ({ workspaceId: req.query.workspaceId || req.body?.workspaceId, userId: req.internalUserId });

const ERR = {
  bad_secret_name:        [400, 'A secret name is UPPER_SNAKE_CASE, e.g. OPENAI_API_KEY.'],
  empty_value:            [400, 'The secret value is empty.'],
  encryption_unavailable: [503, 'Secret storage is not configured on the server (no ENCRYPTION_KEY).'],
};
const fail = (res, code) => { const [status, message] = ERR[code] || [400, code]; return res.status(status).json({ error: code, message }); };

// GET /api/secrets?workspaceId=… — names only, never values.
secretsRouter.get('/', verifySupabaseAuth, async (req, res) => {
  try {
    const { workspaceId } = scope(req);
    if (!workspaceId) return res.status(400).json({ error: 'workspaceId_required' });
    const secrets = await listWorkspaceSecretNames(getSupabaseClient(), workspaceId);
    return res.json({ secrets });
  } catch (err) {
    console.error('[GET /api/secrets]', err);
    return res.status(500).json({ error: 'internal_error' });
  }
});

// POST /api/secrets?workspaceId=…  { name, value } — create or replace a secret.
secretsRouter.post('/', verifySupabaseAuth, async (req, res) => {
  try {
    const { workspaceId, userId } = scope(req);
    if (!workspaceId || !userId) return res.status(401).json({ error: 'unauthorized' });
    const out = await setWorkspaceSecret(getSupabaseClient(), workspaceId, userId, req.body?.name, req.body?.value);
    if (out.error) return fail(res, out.error);
    return res.json(out);
  } catch (err) {
    console.error('[POST /api/secrets]', err);
    return res.status(500).json({ error: 'internal_error' });
  }
});

// DELETE /api/secrets/:name?workspaceId=…
secretsRouter.delete('/:name', verifySupabaseAuth, async (req, res) => {
  try {
    const { workspaceId, userId } = scope(req);
    if (!workspaceId || !userId) return res.status(401).json({ error: 'unauthorized' });
    const out = await deleteWorkspaceSecret(getSupabaseClient(), workspaceId, req.params.name);
    return res.json(out);
  } catch (err) {
    console.error('[DELETE /api/secrets/:name]', err);
    return res.status(500).json({ error: 'internal_error' });
  }
});
