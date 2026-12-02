// "When a webhook arrives" (GET-1212): each workflow with this trigger has its own address.
//
//   POST {API}/hooks/workflows/<workflow id>/<token>   any JSON body
//
// THE TOKEN. Like every inbound URL since GET-1088, no address works without a secret. The token is
// an HMAC of the workspace, the workflow and its webhook_token_version under the server's own key
// (ENCRYPTION_KEY), so nothing secret is stored and the editor can always show the address again.
// "New address" raises the version, and the old address stops working at once. A wrong token, an
// unknown workflow and a workflow that does not take webhooks all answer the same 404.
//
// A DELIVERY. The body is logged (workflow_webhook_deliveries), mapped onto a record (lib/recordWrites
// fromPayload: made, or updated when its key matches), and the sender gets 202 once the record is
// written. The workflow's steps then run on that record, with {{payload.*}} for what was sent. A
// delivery that could not be written is logged as failed with why, and can be retried from the editor.

import { createHmac, timingSafeEqual } from 'node:crypto';
import { getSupabaseClient, runRecordWorkflow, triggerConfigsFor } from '@useroothq/core';
import { publicApiBase } from './publicApiBase.mjs';

export const WEBHOOK_PATH = '/hooks/workflows';
/** The largest body a workflow's webhook takes. */
export const MAX_WEBHOOK_BYTES = 256 * 1024;
export const DELIVERIES_TABLE = 'workflow_webhook_deliveries';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (v) => UUID.test(String(v ?? ''));

export function workflowWebhookToken(workspaceId, routineId, version = 1) {
  const key = process.env.ENCRYPTION_KEY;
  if (!key) throw new Error('ENCRYPTION_KEY is required for workflow webhook tokens');
  return createHmac('sha256', key).update(`workflow|${workspaceId}|${routineId}|${Number(version) || 1}`).digest('hex').slice(0, 40);
}

export function workflowWebhookTokenValid(routine, token) {
  if (typeof token !== 'string' || !routine?.id || !routine?.workspace_id) return false;
  try {
    const want = Buffer.from(workflowWebhookToken(routine.workspace_id, routine.id, routine.webhook_token_version ?? 1));
    const got = Buffer.from(token);
    return want.length === got.length && timingSafeEqual(want, got);
  } catch { return false; }
}

/** The public base for an address served by the API itself (not the worker's /inbound). */
function apiBase() {
  const env = process.env;
  const own = [env.PUBLIC_API_URL, env.API_DOMAIN ? `https://${env.API_DOMAIN}` : null].filter(Boolean).map(u => u.replace(/\/+$/, ''));
  return own[0] ?? publicApiBase();
}

/** The workflow's address, token in it. */
export function workflowWebhookUrl(routine) {
  return `${apiBase()}${WEBHOOK_PATH}/${routine.id}/${workflowWebhookToken(routine.workspace_id, routine.id, routine.webhook_token_version ?? 1)}`;
}

/** The webhook trigger's config: the main trigger's, or an `also` one's. */
export function webhookConfigOf(routine) {
  return triggerConfigsFor(routine, 'webhook_in')[0] ?? null;
}

const notSetUp = (error) => error?.code === '42P01' || error?.code === 'PGRST205';

/** A delivery row as the editor lists it: the body clipped. */
export function deliveryOut(d) {
  const body = d.payload == null ? null : JSON.stringify(d.payload);
  return {
    id: d.id, received_at: d.received_at, status: d.status, error: d.error ?? null, attempts: d.attempts ?? 1,
    record_id: d.record_id ?? null, created: d.created ?? null, run_id: d.run_id ?? null,
    payload: body && body.length > 4000 ? `${body.slice(0, 4000)}…` : d.payload ?? null,
  };
}

const REASON_WORDS = {
  webhook_object_not_set: 'Pick the object this webhook fills in.',
  webhook_object_not_found: "That object isn't there any more.",
  webhook_deals_come_from_the_crm: 'Deals come from your CRM, so a webhook cannot make one.',
  webhook_needs_an_email: 'Map an email: people are matched by email.',
  webhook_needs_a_domain: 'Map a domain: companies are matched by domain.',
  webhook_record_not_visible: "This workflow's owner can't see that record.",
  workflow_off: 'The workflow is off.',
};
export const deliveryReasonWords = (reason) => REASON_WORDS[reason] ?? String(reason ?? 'failed').replace(/_/g, ' ');

/**
 * One delivery, start to end: write the record, then start the steps on it (not awaited: the caller
 * answers the sender first). Updates the delivery row as it goes. -> { ok, status, body }
 */
export async function processDelivery({ db = getSupabaseClient, writer, routine, delivery, payload, runOne = runRecordWorkflow, attempt = 1 }) {
  const ws = routine.workspace_id;
  const mark = async (patch) => {
    if (!delivery?.id) return;
    try { await db().from(DELIVERIES_TABLE).update({ ...patch, updated_at: new Date().toISOString() }).eq('id', delivery.id).eq('workspace_id', ws); }
    catch (e) { console.warn('[workflow webhook] delivery not updated:', e?.message ?? e); }
  };
  if (routine.enabled === false) {
    await mark({ status: 'failed', error: REASON_WORDS.workflow_off, attempts: attempt });
    return { ok: false, status: 409, body: { error: 'workflow_off', message: REASON_WORDS.workflow_off } };
  }
  const cfg = webhookConfigOf(routine) ?? {};
  const scoped = { ...routine, trigger_config: cfg };
  let made;
  try {
    made = await writer.fromPayload({ workspaceId: ws, routine: scoped, payload, deliveryId: delivery?.id ?? null });
  } catch (err) {
    console.error(`[workflow webhook] ${routine.id}: record not written:`, err?.message ?? err);
    made = { ok: false, reason: 'record_write_failed' };
  }
  if (!made.ok) {
    await mark({ status: 'failed', error: deliveryReasonWords(made.reason), attempts: attempt });
    return { ok: false, status: 422, body: { error: made.reason, message: deliveryReasonWords(made.reason) } };
  }
  await mark({ status: 'ok', error: null, record_id: made.recordId, created: made.created, attempts: attempt });
  // The steps, on the record. The run's dedupe key is this delivery and attempt.
  const deliveryKey = `${delivery?.id ?? Date.now()}:${attempt}`;
  Promise.resolve(runOne(db(), ws, scoped, { kind: 'webhook_in', object: made.object, entityId: made.recordId, created: made.created, deliveryId: deliveryKey }, { payload }))
    .then(async () => {
      if (!delivery?.id) return;
      const { data: run } = await db().from('agent_routine_runs').select('id').eq('routine_id', routine.id).eq('dedupe_key', `${routine.id}:webhook:${deliveryKey}`).maybeSingle();
      if (run?.id) await mark({ run_id: run.id });
    })
    .catch(err => console.error(`[workflow webhook] ${routine.id}: run failed:`, err?.message ?? err));
  return { ok: true, status: 202, body: { ok: true, record_id: made.recordId, created: made.created, ...(made.skipped?.length ? { skipped: made.skipped } : {}) } };
}

/** Log a new delivery. A database without the table yet still takes the delivery, unlogged. */
export async function logDelivery({ db = getSupabaseClient, routine, payload }) {
  const { data, error } = await db().from(DELIVERIES_TABLE).insert({
    workspace_id: routine.workspace_id, routine_id: routine.id, payload, status: 'received',
  }).select('*').single();
  if (error) {
    if (!notSetUp(error)) console.warn('[workflow webhook] delivery not logged:', error.message);
    return null;
  }
  return data;
}
