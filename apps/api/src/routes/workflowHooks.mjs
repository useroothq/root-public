// POST /hooks/workflows/:id/:token — a workflow's own webhook address (GET-1212). Public: the
// token in the path is the only proof (lib/workflowWebhook.mjs says how it is made). Mounted
// before any session or API-key auth, behind its own rate limit.
//
// Answers: 202 { ok, record_id, created } once the record is written (the steps run after);
// 404 for anything that is not a live address (no hint which part was wrong); 409 when the workflow
// is off; 413 for a body over 256 KB; 422 when the body could not become a record, with why.
// Never logs the token or the body.

import { Router } from 'express';
import { getSupabaseClient, dropStoppedRoutines, routineListensTo, runRecordWorkflow } from '@useroothq/core';
import { recordWriter } from '../lib/recordWrites.mjs';
import { isUuid, workflowWebhookTokenValid, logDelivery, processDelivery, MAX_WEBHOOK_BYTES } from '../lib/workflowWebhook.mjs';

export function workflowHooksRouter({ db = getSupabaseClient, writer = null, runOne = runRecordWorkflow, stopped = dropStoppedRoutines } = {}) {
  const router = Router();
  const w = writer ?? recordWriter({ db });
  const notFound = (res) => res.status(404).json({ error: 'not_found' });

  router.post('/:id/:token', async (req, res) => {
    try {
      const { id, token } = req.params;
      if (!isUuid(id) || typeof token !== 'string' || token.length > 100) return notFound(res);
      const { data: routine, error } = await db().from('agent_routines').select('*').eq('id', id).maybeSingle();
      if (error || !routine || !routineListensTo(routine, 'webhook_in') || !workflowWebhookTokenValid(routine, token)) return notFound(res);
      const payload = req.body;
      if (payload === undefined || payload === null || typeof payload !== 'object' || !Object.keys(payload).length) {
        return res.status(400).json({ error: 'json_body_required', message: 'Send a JSON object.' });
      }
      if (JSON.stringify(payload).length > MAX_WEBHOOK_BYTES) return res.status(413).json({ error: 'too_large', max_bytes: MAX_WEBHOOK_BYTES });
      // A lapsed trial runs nothing (GET-1087): answered 200 so the sender does not retry for ever.
      const live = await stopped(db(), [routine]);
      if (!live.length) return res.status(200).json({ ok: true, dropped: 'trial_ended' });
      const delivery = await logDelivery({ db, routine, payload });
      const out = await processDelivery({ db, writer: w, routine, delivery, payload, runOne });
      return res.status(out.status).json(out.body);
    } catch (err) {
      console.error('[POST /hooks/workflows]', err?.message ?? err);
      return res.status(500).json({ error: 'internal_error' });
    }
  });

  return router;
}
