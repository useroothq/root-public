// Composio backfill — what a just-connected account brings with it.
//
// Gmail: the mailbox scan (services/gmailSync.mjs) over a wider lookback — the same read the
// 30-minute schedule runs, through the same ingestGmail as the live webhook; dedup via externalId.
//
// Google Calendar: a calendar scan over a wider lookback (services/calendarSync.mjs) — the same
// reconcile the schedule runs every 30 minutes, so there is one calendar path, not two.

import { historySyncOnly } from './contactHistoryEnricher.mjs';
import { syncCalendarConnection } from './calendarSync.mjs';
import { syncGmailConnection } from './gmailSync.mjs';
import { hasGoogleTransport } from '../utils/googleClient.mjs';

import { historyStart, importPolicy } from '../services/importPolicy.mjs';

const DEFAULT_DAYS = Number(process.env.COMPOSIO_BACKFILL_DAYS || 184);

/**
 * Backfill one connected account. `conn` must carry: id, workspace_id, owner_user_id,
 * account_email, composio_connection_id, workflow_providers.name.
 */
export async function backfillComposioConnection(supabase, conn, { days = DEFAULT_DAYS } = {}) {
  const provider = conn.workflow_providers?.name;
  // A native Google connection (GET-765) backfills through the same scans, on its own tokens.
  if (!hasGoogleTransport(conn)) return { ok: false, error: 'no composio_connection_id' };

  const policy = await importPolicy(supabase, conn.workspace_id);
  if (policy[provider === 'google_calendar' ? 'calendar' : 'mail'] === false)
    return { ok: true, logged: 0, skipped: 'history_disabled' };
  const sinceMs = Math.max(historyStart(policy), Date.now() - days * 86400000);
  days = Math.max(1, Math.ceil((Date.now() - sinceMs) / 86400000));
  // The server backfills history on every plan (GET-514).
  if (provider === 'google_calendar') {
    return syncCalendarConnection(supabase, conn, { lookbackDays: days, sinceMs });
  }
  if (provider !== 'gmail_oauth') return { ok: false, error: `no backfill spec for ${provider}` };
  // The workspace's sync job reads this mailbox with no model calls (GET-1087). This scan would
  // file the same mail through the live path, reply labels and all.
  if (await historySyncOnly(supabase, conn.workspace_id)) return { ok: true, logged: 0, skipped: 'sync_job' };

  // The same scan the schedule runs, over the lookback: received and sent, paged, deduped.
  return syncGmailConnection(supabase, conn, { days, sinceMs });
}
