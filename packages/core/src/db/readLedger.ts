// The read ledger's helpers that are not a meter (GET-1446).
//
// Billing no longer counts conversations: "1 credit = 1 conversation read" (db/conversationCredits.ts)
// is gone, and work spends usage in dollars (our models) and data credits (providers), counted by
// apps/api/src/lib/meters.mjs. The `noema.read` records stay: the Activity ledger reads them, and a
// reader checks them before reading a source version twice.
//
// CONVERSATION UNITS size a BACKFILL ESTIMATE (apps/api/src/lib/backfillBudget.mjs, historyCount.mjs):
// how big a window is, before anything is read. They bill nothing. CREDIT_SCALE keeps its name so the
// estimate code reads as it did; a unit is half a conversation.

import type { SupabaseClient } from '@supabase/supabase-js';

export const MEETING_MINUTES_PER_CREDIT = 10;
/** Estimate units per conversation (backfill sizing only, never billed). */
export const CREDIT_SCALE = 2;
/** A meeting whose provider gave no length is sized at the measured median. */
export const MEETING_DEFAULT_MINUTES = 30;

/** A meeting's size in estimate units: one conversation per ten minutes. */
export function meetingCredits(observedAt: string | null, endTime: string | null): number {
  let mins: number | null = null;
  if (observedAt && endTime) {
    const m = (Date.parse(endTime) - Date.parse(observedAt)) / 60000;
    if (Number.isFinite(m) && m > 0 && m < 600) mins = m;
  }
  return CREDIT_SCALE * Math.max(1, Math.ceil((mins ?? MEETING_DEFAULT_MINUTES) / MEETING_MINUTES_PER_CREDIT));
}

/** Reader receipts for exact source versions, scoped to one workspace and connector. */
export async function conversationReadMarkers(
  supabase: SupabaseClient, workspaceId: string, source: string, sourceRefs: string[],
): Promise<{ observed_at: string; value: Record<string, any> }[]> {
  const refs = [...new Set(sourceRefs.filter(Boolean))];
  const out: { observed_at: string; value: Record<string, any> }[] = [];
  for (let i = 0; i < refs.length; i += 100) {
    const { data, error } = await supabase.from('observations').select('observed_at,value')
      .eq('workspace_id', workspaceId).eq('source', source).eq('property', 'noema.read')
      .in('value->>source_ref', refs.slice(i, i + 100));
    if (error) throw error;
    out.push(...(data ?? []) as { observed_at: string; value: Record<string, any> }[]);
  }
  return out;
}
