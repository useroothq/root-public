// The GTM brain's half of an internal meeting (GET-839): Internal Insights as
// "what we believe now" (GET-466), and the meeting's page in the brain that its tasks link to.
// Registered into the public meeting-summary flow through lib/meetingHooks.mjs.
import { collectInsightPoints, topicsOfSummary, buildSynthesisPrompt, parseSynthesis, renderSynthesis, saveSynthesis, saveClientMap, ensureGtmBrain, listInternalMeetings, gtmBrain } from '@useroothq/core';
import { read } from '../noema/read.mjs';

/** The meeting's page in the GTM brain, as an in-app link a task can open. */
export async function meetingPageUrl(supabase, workspaceId, sourceRef) {
  const m = (await listInternalMeetings(supabase, workspaceId)).find(x => x.refs.includes(sourceRef));
  return m ? `/brain/gtm/${m.path.split('/').map(encodeURIComponent).join('/')}` : null;
}

/**
 * Internal Insights as "what we believe now" (GET-466): for each scope/topic (or only the ones
 * given), the current position citing its meetings, stored as that topic's next version.
 */
export async function synthesizeInternalInsights(supabase, workspaceId, { only = null } = {}) {
  const defaultBrain = await ensureGtmBrain(supabase, workspaceId);
  const workspaceBrains = await gtmBrain.listWorkspaceBrains(supabase, workspaceId).catch(() => []);
  const multiBrain = workspaceBrains.length > 1;
  const topics = await collectInsightPoints(supabase, workspaceId);
  const wanted = only ? new Set(only.map(k => `${k.scope}\u0000${k.group}`)) : null;
  let done = 0;
  for (const [k, { key, points }] of topics) {
    if (wanted && !wanted.has(k)) continue;
    if (!points.length) continue;
    const r = await read({
      supabase, workspaceId,
      feature: 'internal-insight-synthesis',
      tier: 'writing',
      maxTokens: 2500,
      accept: (t) => parseSynthesis(t) !== null,
      parse: parseSynthesis,
      prompt: buildSynthesisPrompt(key, points),
    });
    if (!r.ok) { console.warn(`[insight-synthesis] ${key.scope} / ${key.group}: ${r.reason}`); continue; }
    let targetBrain = defaultBrain;
    if (multiBrain) {
      const sampleText = points.slice(0, 12).map((pt) => pt?.text ?? pt?.point ?? '').filter(Boolean).join('\n');
      const matched = await gtmBrain.classifyBrainForProposal(
        { title: `${key.scope} / ${key.group}`, text: sampleText },
        workspaceBrains,
        {
          classifyFn: async (prompt) => {
            const c = await read({
              supabase, workspaceId,
              feature: 'internal-insight-brain-routing',
              tier: 'fast',
              maxTokens: 80,
              accept: (t) => /\{[\s\S]*\}/.test(String(t ?? '')),
              parse: (t) => String(t ?? ''),
              prompt,
            }).catch(() => null);
            return c?.ok ? c.value : null;
          },
        },
      );
      if (matched) targetBrain = matched;
    }
    await saveSynthesis(supabase, workspaceId, targetBrain, key, renderSynthesis(r.value, points));
    done++;
  }
  // The client-name map the brain reads instead of resolving names on every page view.
  await saveClientMap(supabase, workspaceId, defaultBrain).catch(err => console.warn('[insight-synthesis] client map', err?.message ?? err));
  if (done) console.log(`[insight-synthesis] ${done} topic(s) rebuilt`);
  return done;
}

/** The hooks the public meeting-summary flow calls (lib/meetingHooks.mjs). */
export const brainMeetingHooks = {
  afterSummary: async (supabase, workspaceId, doc) =>
    synthesizeInternalInsights(supabase, workspaceId, { only: await topicsOfSummary(supabase, workspaceId, doc.sections) }),
  meetingUrl: meetingPageUrl,
};
