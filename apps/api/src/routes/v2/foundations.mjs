import { writeIcp } from '../../lib/icp.mjs';
import { markWorkspaceActivated } from '../../lib/onboardingState.mjs';
import { learnedIcpModel } from '../../lib/icpScorer.mjs';

// Foundations: the one Root keeps is the ICP (ICP-only since 2026-08-22). The read and the write
// behind GET/PUT /v2/icp (routes/v2/icp.mjs) and the Brain's ICP file (lib/gtmBrain.mjs). The old
// /v2/foundations mount is gone (GET-1765): `root pull` reads and writes /v2/icp.

/** Foundations for a workspace (one kind, or all). Also read by GET /v2/icp. */
export async function readFoundations(supabase, workspaceId, kind = null) {
  let q = supabase.from('foundations')
    .select('kind, title, body_md, source, file_path, version, synced_at, updated_at, content_hash')
    .eq('workspace_id', workspaceId);
  if (kind) q = q.eq('kind', kind);
  const { data, error } = await q.order('kind', { ascending: true });
  if (error) throw error;
  return data || [];
}

/**
 * Write a foundation (today: the ICP) and build the scoring model from it. The one write behind
 * PUT /v2/icp and the Brain's ICP file. Returns { foundation, model } or { error }.
 */
export async function writeFoundation(supabase, workspaceId, kind, body) {
  const { body_md, file_path } = body;
  if (typeof body_md !== 'string' || !body_md.trim()) return { error: 'body_md_required' };

  // Write via writeIcp — NOT a bare foundations upsert. writeIcp also saves the
  // category:'ICP' note that seedScorecardFromMemory reads, plus the icp_text cache.
  // A direct foundations write stores text the SCORER never sees (the note is the
  // only thing it reads), which is why set_icp used to leave score at 0/10.
  // Same finish line as record_closed_deals: a hypothesis ICP written during plugin
  // onboarding still means this workspace has been set up by somebody.
  await markWorkspaceActivated(supabase, workspaceId, 'plugin:set_icp');
  await writeIcp(supabase, workspaceId, {
    body_md,
    source: file_path ? 'claude_code' : 'root',
    file_path: file_path ?? null,
  });

  // Build the scoring model NOW so `score` works the moment the ICP is set. Without
  // this the ICP is just text and the scorecard is empty. force:false builds when no
  // model exists (the fix) and no-ops if one already exists, so a re-sync never wipes
  // signals the learning loop trained. Best-effort — never fail set_icp on a build error.
  // The scoring model is the learned ICP scorer's, Root Cloud's (GET-754 slice 8): without it
  // `model` stays null and the workspace scores its accounts itself (POST /v2/scores).
  let model = null;
  const learned = await learnedIcpModel();
  if (learned) {
    try {
      model = await learned.seedScorecardFromMemory(supabase, workspaceId, { force: false });
    } catch (e) {
      console.error('[PUT /v2/icp] model build failed:', e.message);
      model = { status: 'build_failed', message: e.message };
    }
  }

  const { data } = await supabase.from('foundations')
    .select('*').eq('workspace_id', workspaceId).eq('kind', kind).maybeSingle();
  return { foundation: data, model };
}
