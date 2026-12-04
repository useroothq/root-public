// The model picker's data. The user chooses a LEVEL per chat (Low / Medium / High — GET-212);
// the agent runs that level's model through the seam (lib/model.mjs + lib/harness.mjs). No
// plan gating — a pricier level just spends more credits, because credits are denominated in
// real model cost (llmUsage). So `costHint` here is the output $/1M rate.

import { Router } from 'express';
import { getSupabaseClient } from '@useroothq/core';
import {
  listLevels, DEFAULT_LEVEL, listProviders, defaultAllowedModels,
} from '../../lib/model.mjs';
import { verifySupabaseAuth } from '../../middleware/supabaseAuth.mjs';
import { modelOutputRate } from '../../lib/llmUsage.mjs';

export const modelsRouter = Router();

// GET /api/models — the chat picker's three LEVELS (GET-212): Low / Medium / High, each with
// the model it runs as secondary display. `key` is the level id the client stores and sends
// back as `model`; the level→model mapping lives only in lib/model.mjs (MODEL_LEVELS).
//
// Levels deliberately ignore the workspace model policy for v1 — the Model providers admin
// page is hidden, and an allowlist from it must not make a level unpickable. The policy
// column, its PATCH route and applyModelPolicy stay intact for when that page returns.
// `?workspaceId=` is still accepted (clients send it) and simply unused.
modelsRouter.get('/', async (_req, res) => {
  try {
    const models = listLevels().map((l) => ({
      key: l.id,                 // 'low' | 'medium' | 'high'
      label: l.label,            // "Low"
      model: l.model,            // registry key, informational only
      modelLabel: l.modelLabel,  // "GLM 5.2" — the picker's muted secondary text
      vendor: l.vendor,
      class: l.class,            // 'frontier' | 'open'
      costHint: modelOutputRate(l.modelId),   // output $/1M
    }));
    return res.json({ models, default: DEFAULT_LEVEL });
  } catch (err) {
    console.error('[GET /api/models]', err);
    return res.status(500).json({ error: 'internal_error' });
  }
});

// GET /api/models/providers?workspaceId=… — the admin surface: every vendor we can run, its
// models, and whether this workspace has it on. `enabled` is derived from the model policy;
// a workspace that has never set one sees the registry defaults (Anthropic on, the rest off).
modelsRouter.get('/providers', verifySupabaseAuth, async (req, res) => {
  try {
    const workspaceId = req.query.workspaceId;
    if (!workspaceId) return res.status(400).json({ error: 'workspaceId_required' });

    const supabase = getSupabaseClient();
    const { data: ws } = await supabase
      .from('workspaces').select('model_policy').eq('id', workspaceId).maybeSingle();
    const policy = ws?.model_policy ?? null;
    const allowed = new Set(policy?.allowlist?.length ? policy.allowlist : defaultAllowedModels());

    return res.json({
      // A workspace on the defaults has no stored policy — say so, so the UI can tell
      // "nobody has chosen" apart from "somebody chose exactly this".
      configured: Boolean(policy?.allowlist?.length),
      default: policy?.default || 'glm-5.2',
      providers: listProviders().map((p) => ({
        vendor: p.vendor,
        models: p.models.map((m) => ({ ...m, enabled: allowed.has(m.key) })),
        enabled: p.models.some((m) => allowed.has(m.key)),
      })),
    });
  } catch (err) {
    console.error('[GET /api/models/providers]', err);
    return res.status(500).json({ error: 'internal_error' });
  }
});
