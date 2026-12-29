// Notify the API's internal call-ended workflow dispatcher from the worker (GET-1942).
// Best-effort, bounded timeout, never fails meeting processing.
import { apiInternalBase } from './apiInternal.mjs';

export async function notifyCallEndedWorkflows(workspaceId, call, { env = process.env, fetchImpl = globalThis.fetch } = {}) {
  const base = apiInternalBase(env);
  const secret = env.WORKER_SECRET;
  if (!base || !secret || !workspaceId || !call?.meetingId) return { skipped: true };
  try {
    const res = await fetchImpl(`${base}/internal/routines/call-ended`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-worker-secret': secret,
      },
      body: JSON.stringify({ workspaceId, call }),
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) {
      console.warn(`[call-ended-workflows] API returned ${res.status} for workspace ${workspaceId}`);
      return { ok: false, status: res.status };
    }
    return await res.json().catch(() => ({ ok: true }));
  } catch (err) {
    console.warn(`[call-ended-workflows] dispatch notify failed: ${err?.message ?? err}`);
    return { ok: false, error: err?.message ?? String(err) };
  }
}
