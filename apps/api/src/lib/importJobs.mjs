// A CSV import is its own job (GET-1197). Its history scan rides on contact_enrichment_jobs, the
// same table as the Gmail history sync and the workspace backfill, so the import marks its row
// and the import modal only ever reads rows with that mark. A sync or backfill never shows up
// as "your import".
export const CSV_IMPORT = 'csv';

/** The `state` a CSV import's job starts with. */
export const importJobState = () => ({ import: CSV_IMPORT });

/** The workspace's CSV import still running, or null. Never a sync or a backfill. */
export async function activeImportJob(supabase, workspaceId) {
  if (!workspaceId) return null;
  const { data } = await supabase
    .from('contact_enrichment_jobs')
    .select('job_id, state')
    .eq('workspace_id', workspaceId)
    .eq('state->>import', CSV_IMPORT)
    .in('status', ['pending', 'running'])
    .order('created_at', { ascending: false }).limit(1).maybeSingle();
  return data ?? null;
}
