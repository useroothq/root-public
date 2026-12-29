// Internal sweep endpoint for the member notification emails (daily digest, account signals).
// Mounted at /internal/member-notifications, guarded like /internal/api-notifications: 404 unless
// WORKER_INTERNAL_SECRET is set, 403 unless the caller presents it. The logic and the
// de-duplication live in lib/memberNotifications.mjs; the worker sends what this returns.

import { Router } from 'express';
import { getSupabaseClient } from '@useroothq/core';
import { MEMBER_EMAIL_KEYS, supabaseDb, sweepMemberNotifications } from '../lib/memberNotifications.mjs';

export const memberNotificationsRouter = Router();

memberNotificationsRouter.use((req, res, next) => {
  const secret = process.env.WORKER_INTERNAL_SECRET || process.env.WORKER_SECRET;
  if (!secret) return res.status(404).json({ error: 'not_found' }); // feature off
  if (req.get('X-Internal-Secret') !== secret) return res.status(403).json({ error: 'forbidden' });
  next();
});

// POST /internal/member-notifications/sweep   body { kinds?: ['daily_digest'|'account_signals'] }
// → { queued: [{ kind, to[], ... }] }
memberNotificationsRouter.post('/sweep', async (req, res) => {
  try {
    const asked = Array.isArray(req.body?.kinds) ? req.body.kinds : MEMBER_EMAIL_KEYS;
    const queued = await sweepMemberNotifications(supabaseDb(getSupabaseClient()), { kinds: asked });
    return res.json({ queued });
  } catch (err) {
    console.error('[member-notifications/sweep]', err);
    return res.status(500).json({ error: 'internal_error' });
  }
});
