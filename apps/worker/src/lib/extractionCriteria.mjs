// What a workspace adds to fact extraction (GET-862, GET-910). A workspace's own signals ask the
// extractor to keep the facts their rules are about, so the signal runtime can read them. Read on
// each extraction, so a one-off script extracts exactly as the worker does. A workspace with no
// signal rules (or before the signals migration) adds nothing and the prompts are as they were.
import { customSignalRulesForWorkspace, customSignalSelectionBlock } from '@useroothq/core/features';

/** The text appended to an extraction prompt for this workspace: '' when it adds nothing. */
export async function extractionCriteria(supabase, workspaceId) {
  const rules = await customSignalRulesForWorkspace(supabase, workspaceId).catch(error => {
    if (error.code === '42P01' || error.code === 'PGRST205') return [];
    throw error;
  });
  return customSignalSelectionBlock(rules);
}
