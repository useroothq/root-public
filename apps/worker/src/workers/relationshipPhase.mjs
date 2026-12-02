// A backfill's phase 1 (GET-1159): who each person is, before anything is extracted.
//
//   1. Judge every person in the window once (signals/personRelationships proposeForWindow): code
//      evidence first, one model call per person only where the evidence isn't decisive.
//   2. The gate, by the job's state.confirm:
//        'proceed' (default)  extract now. Proposals are used like settings and stay Proposed in
//                             Routing; fixing one later re-reads that person's calls (the re-read queue).
//        'yes'                accept every proposal this phase made (`root backfill --yes`), then extract.
//        'wait'               extract only once the people worth asking are confirmed in Routing, or
//                             `read_now` is set, or the wait times out (`root backfill --confirm`).
//   3. Phase 2 is the existing read: each call's relationship read finds the people already on file
//      and asks nothing about them.
//
// Done once per job (state.relationships.done), so a resumed job does not judge again.

import { proposeForWindow, defaultAsk } from '../signals/personRelationships.mjs';
import { worthAsking } from '@useroothq/core';

/** Where the owner confirms: the app, the Logs drawer on Routing. */
export const routingUrl = () => `${(process.env.APP_URL || 'https://app.useroothq.com').replace(/\/+$/, '')}/routing`;

export const WAIT_TIMEOUT_MS = 6 * 3_600_000;
const POLL_MS = 10_000;

/** Who still needs a look, among the people this phase judged. Database read only. */
export async function stillToConfirm(supabase, workspaceId, ids) {
  if (!ids?.length) return 0;
  let n = 0;
  for (let i = 0; i < ids.length; i += 200) {
    const { data } = await supabase.from('contact_relationships').select('contact_id, status, confidence, volume')
      .eq('workspace_id', workspaceId).in('contact_id', ids.slice(i, i + 200)).eq('status', 'proposed');
    n += (data ?? []).filter(r => worthAsking({ confidence: r.confidence ?? 0, volume: r.volume ?? 0 })).length;
  }
  return n;
}

/** Accept this phase's proposals as the owner's (`--yes`). */
export async function acceptProposals(supabase, workspaceId, ids, userId) {
  const at = new Date().toISOString();
  for (let i = 0; i < ids.length; i += 200) {
    await supabase.from('contact_relationships').update({ status: 'set', set_by: userId ?? null, set_at: at })
      .eq('workspace_id', workspaceId).in('contact_id', ids.slice(i, i + 200)).eq('status', 'proposed');
  }
}

/**
 * Run phase 1 and the gate for a job. `block`: wait here (an own-plan run, its own process) or
 * return 'waiting' (the hosted queue, re-checked on its next tick). Returns 'go' or 'waiting'.
 */
export async function relationshipPhase(supabase, job, { patch, ask = null, block = true, deps = {}, now = Date.now, sleep = (ms) => new Promise(r => setTimeout(r, ms)), pollMs = POLL_MS, timeoutMs = WAIT_TIMEOUT_MS } = {}) {
  const owner = job.state?.own_model?.owner_user_id ?? job.state?.owner_user_id ?? null;
  const mode = job.state?.confirm ?? 'proceed';
  let rel = job.state?.relationships ?? null;
  if (!rel?.done) {
    await patch({ reading: { kind: 'relationships', at: new Date(now()).toISOString() } });
    const summary = await (deps.propose ?? proposeForWindow)(supabase, job.workspace_id, {
      days: job.window_days ?? 180, ownerUserId: owner, ask: ask ?? defaultAsk(supabase, job.workspace_id),
    });
    if (mode === 'yes') await (deps.accept ?? acceptProposals)(supabase, job.workspace_id, summary.ids ?? [], owner);
    rel = { ...summary, ids: undefined, judged_ids: summary.ids ?? [], mode, url: routingUrl(), done: true, proposed_at: new Date(now()).toISOString() };
    await patch({ relationships: rel });
  }
  if (mode !== 'wait' || rel.confirmed_at) return 'go';
  const started = Date.parse(rel.proposed_at ?? new Date(now()).toISOString());
  for (;;) {
    const fresh = (await supabase.from('contact_enrichment_jobs').select('state').eq('job_id', job.job_id).maybeSingle().then(r => r.data, () => null))?.state ?? job.state;
    const left = await (deps.stillToConfirm ?? stillToConfirm)(supabase, job.workspace_id, rel.judged_ids ?? []);
    const timedOut = now() - started >= timeoutMs;
    if (!left || fresh?.read_now || timedOut) {
      await patch({ relationships: { ...rel, to_confirm: left, confirmed_at: new Date(now()).toISOString(), released_by: !left ? 'confirmed' : fresh?.read_now ? 'read_now' : 'timeout' } });
      return 'go';
    }
    await patch({ relationships: { ...rel, to_confirm: left, waiting: true } });
    if (!block) return 'waiting';
    await sleep(pollMs);
  }
}
