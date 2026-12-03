// One-time: an unread card for every conversation already filed (GET-1746).
//
// The worker cards what was filed in the last few hours (runFiledCards). History a sync filed before
// that never got a card, so `conversations` and `search` came back empty for it. This cards all of it:
// each email thread and each notetaker call, and indexes a new call's transcript for search. A card a
// read already wrote is left as it is.
//
// SAFETY
//   Dry run by default: prints what it would card per workspace and touches nothing.
//   Pass --write to apply. Pass --workspace=<uuid> to scope to one workspace. --no-index skips
//   indexing transcripts (no embedding calls).
//
//   node apps/worker/scripts/fileConversationCards.mjs [--workspace=<uuid>] [--write] [--no-index]

import { getSupabaseClient, filedSince, fileRecentConversationCards } from '@useroothq/core';

const WRITE = process.argv.includes('--write');
const INDEX = !process.argv.includes('--no-index');
const WS_ARG = process.argv.find(a => a.startsWith('--workspace='));
const workspaceId = WS_ARG ? WS_ARG.split('=')[1] : null;

const supabase = getSupabaseClient();
// One workspace at a time: a scan of every workspace's history at once is one query too many.
const ids = workspaceId ? [workspaceId]
  : ((await supabase.from('workspaces').select('id').order('id')).data ?? []).map((w) => w.id);
const totals = { workspaces: 0, emails: 0, calls: 0, indexed: 0 };
for (const ws of ids) {
  const { threads = [], calls = [] } = (await filedSince(supabase, { since: null, workspaceId: ws })).get(ws) ?? {};
  if (!threads.length && !calls.length) continue;
  console.log(`${ws}: ${threads.length} email threads, ${calls.length} calls`);
  if (!WRITE) continue;
  const n = await fileRecentConversationCards(supabase, { since: null, workspaceId: ws, index: INDEX });
  for (const k of Object.keys(totals)) totals[k] += n[k];
}
console.log(WRITE ? `Carded: ${JSON.stringify(totals)}` : 'Dry run. Pass --write to card them.');
