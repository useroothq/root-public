// A backfill on our models, paid from usage (GET-1446).
//
// A backfill is never free: it runs on the person's own Claude or Codex subscription (0 usage), or on
// our models, paid from the workspace's usage like any read. This prices the second before it starts:
// count the window at the source (no model call), size it in estimate units (backfillBudget.mjs:
// two units per email thread or call, two per ten minutes of a meeting), and turn that into usage
// dollars at list price. The estimate is shown before the yes; what the run actually spends is
// metered as it reads (llm_usage, tagged `backfill:<job>`), and it pauses if usage runs out.

import { BACKFILL_USAGE_USD_PER_UNIT } from '@useroothq/core';
import { estimateBackfill } from './backfillBudget.mjs';
import { countHistoryToRead } from './historyBackfill.mjs';

export const BACKFILL_MAX_DAYS = 365;
const DEFAULT_DAYS = 90;

/** The window asked for: a whole number of days up to a year, or null when it is not one. */
export function parseBackfillDays(input) {
  if (input === undefined || input === null || input === '') return DEFAULT_DAYS;
  const n = Number(input);
  return Number.isInteger(n) && n >= 1 && n <= BACKFILL_MAX_DAYS ? n : null;
}

/** Estimate units → usage dollars at list price, to the cent. */
export function backfillUsageUsd(units) {
  const n = Number(units) || 0;
  return n > 0 ? Math.round(n * BACKFILL_USAGE_USD_PER_UNIT * 100) / 100 : 0;
}

/**
 * Count `days` of history and size it. No model call.
 * → { conversations, credits (estimate units), usageUsd, basis: 'counted' | 'no_source' }
 */
export async function countBackfill(supabase, workspaceId, days, { count = countHistoryToRead } = {}) {
  const { data: rows } = await supabase.from('contacts').select('email')
    .eq('workspace_id', workspaceId).not('email', 'is', null)
    .order('last_activity_at', { ascending: false, nullsFirst: false }).limit(2000);
  const addresses = (rows ?? []).map((r) => String(r.email).toLowerCase().trim()).filter(Boolean);
  const window = await count(supabase, workspaceId, addresses, { days });
  const counts = window.counts ?? {};
  const rest = estimateBackfill({ ...counts, meeting: 0 }).credits;
  // Meetings at their real length when the source gave one, else the measured median.
  const meetings = window.meetingCredits || estimateBackfill({ meeting: counts.meeting }).credits;
  const credits = rest + meetings;
  const conversations = (counts.email_thread || 0) + (counts.call || 0) + (counts.meeting || 0);
  return { conversations, credits, usageUsd: backfillUsageUsd(credits), basis: Object.keys(window.sources ?? {}).length ? 'counted' : 'no_source' };
}

/**
 * May a backfill of `estimateUsd` start on usage? Pure.
 * → { ok } or { ok: false, status: 402, body } when usage is short (the app sends them to Billing).
 */
export function usageCovers(meters, estimateUsd) {
  if (!meters || meters.unlimited || meters.usage?.unlimited) return { ok: true };
  const left = Number(meters.usage?.remaining) || 0;
  const need = Number(estimateUsd) || 0;
  if (!meters.usage?.paused && left >= need) return { ok: true };
  return {
    ok: false,
    status: 402,
    body: {
      error: 'usage_short',
      meter: 'usage',
      needUsd: need,
      remainingUsd: Math.round(left * 100) / 100,
      message: `This backfill is estimated at $${need.toFixed(2)} of usage and $${left.toFixed(2)} is left. Add usage in Billing, or run it on your own Claude or Codex subscription.`,
    },
  };
}
