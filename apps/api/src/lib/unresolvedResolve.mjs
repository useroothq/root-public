// Resolving a parked call (unresolved_ingest) to a contact: the one path behind the agent's
// POST /v2/unresolved/:id/resolve and Routing's "Who's this with?" (GET-1166). It teaches the
// identity (the call's detected addresses join the contact), re-runs the call through its
// note-taker's ingest with the contact forced on it, and marks the row resolved once it logged.
import crypto from 'crypto';
import { upsertIdentifier, inboundToken } from '@useroothq/core';
import { workerBaseUrl } from '../providers/webhooks.mjs';

/** The sources whose handler can re-run one meeting by id and force a contact onto it. */
export const RESOLVABLE = new Set(['fireflies', 'granola', 'wispr', 'fellow', 'ringcentral']);

/**
 * Ask the worker to re-run this meeting. Over the compose network (/internal/reingest), because
 * the public /inbound door is signature-checked and an internal re-fire carries no provider
 * signature. The old signed-/inbound path stays as the fallback for Fireflies on a self-host with
 * no WORKER_SECRET, so nobody loses a feature they had.
 */
export async function reingest(source, workspaceId, externalId, entityId) {
  const workerUrl = process.env.ROOT_WORKER_URL;
  if (workerUrl && process.env.WORKER_SECRET) {
    try {
      const r = await fetch(`${workerUrl.replace(/\/+$/, '')}/internal/reingest`, {
        method: 'POST',
        headers: { 'x-worker-secret': process.env.WORKER_SECRET, 'content-type': 'application/json' },
        body: JSON.stringify({ source, workspaceId, externalId, resolveToEntityId: entityId }),
      });
      return await r.json().catch(() => ({}));
    } catch (e) {
      console.warn('[unresolved/resolve] worker internal call failed:', e?.message || e);
      if (source !== 'fireflies') return { error: 'worker_unreachable' };
    }
  } else if (source !== 'fireflies') {
    return { error: 'worker_unreachable' };
  }

  const body = { meetingId: externalId, eventType: 'agent_resolve', resolveToEntityId: entityId };
  const headers = { 'Content-Type': 'application/json' };
  const secret = process.env.FIREFLIES_WEBHOOK_SECRET;
  if (secret) headers['x-root-signature'] = `sha256=${crypto.createHmac('sha256', secret).update(JSON.stringify(body)).digest('hex')}`;
  const wres = await fetch(`${workerBaseUrl()}/inbound/fireflies/${workspaceId}?token=${inboundToken('fireflies', workspaceId)}`, { method: 'POST', headers, body: JSON.stringify(body) });
  return await wres.json().catch(() => ({}));
}

/**
 * Attach a parked row to an entity and re-run its call. Returns
 * { ok, entity_id, resolved, worker } or { error: 'worker_unreachable' | 'unsupported_source_<s>' }.
 */
export async function resolveUnresolvedRow(supabase, workspaceId, row, entityId, { run = reingest } = {}) {
  if (!RESOLVABLE.has(row.source)) return { error: `unsupported_source_${row.source}` };
  // Teach the identity: the call's detected addresses join this contact, so the next one resolves.
  for (const email of row.detected_emails || []) {
    const { data: claimed } = await supabase.from('entity_identifiers')
      .select('entity_id').eq('workspace_id', workspaceId).eq('kind', 'email').eq('value', email).maybeSingle();
    if (!claimed) await upsertIdentifier(supabase, workspaceId, entityId, 'email', email).catch(() => {});
  }
  const worker = await run(row.source, workspaceId, row.external_id, entityId);
  if (worker?.error === 'worker_unreachable') return { error: 'worker_unreachable' };
  const logged = Number(worker?.logged || 0);
  // A call the timeline already has under this contact logs nothing new: still theirs.
  const linked = logged > 0 || (worker?.ok && !worker?.reason);
  if (linked) {
    await supabase.from('unresolved_ingest').update({
      status: 'resolved', resolved_entity_id: entityId, resolved_at: new Date().toISOString(),
    }).eq('id', row.id).neq('status', 'resolved');
  }
  return { ok: true, entity_id: entityId, resolved: !!linked, worker };
}
