// A thread's words, when the sync did not keep them (GET-1087). Gmail through Composio or native
// Google files the written text (raw.text), so this usually finds nothing to do. A message filed
// with no body is fetched for the read, in memory: observations are append-only, and the read's
// claims are what stays. Only threads about to be read get here, so it is never a mailbox scan.
// IMAP and the old token-based Gmail rows hold no id we can fetch by, and stay as they are.

import { splitMessage } from '@useroothq/core';
import { fetchMessageBody } from '../webhooks/handlers/gmailBody.mjs';

const ID_CHUNK = 100;
const CONCURRENCY = 4;
const MAX_CHARS = 20_000;   // what ingest keeps of a message

/** The mailbox that can fetch this message, and its Gmail id, or null. Pure. */
export function bodySourceOf(row, connections) {
  const copies = Array.isArray(row.copies) ? row.copies : [];
  const candidates = [...copies, { message_id: row.message_id, owner_user_id: row.owner_user_id }];
  for (const c of candidates) {
    const conn = connections.find(x => x.owner_user_id === c.owner_user_id);
    if (c.message_id && conn) return { conn, messageId: c.message_id };
  }
  return null;
}

export async function fillMissingBodies(supabase, workspaceId, units, { fetchBody = fetchMessageBody } = {}) {
  const missing = units.flatMap(u => u.messages).filter(m => !String(m.body ?? '').trim());
  if (!missing.length) return 0;
  const { data: conns } = await supabase.from('workflow_provider_connections')
    .select('id, workspace_id, owner_user_id, account_email, managed_by, composio_connection_id, workflow_providers!inner(name)')
    .eq('workspace_id', workspaceId).eq('is_verified', true).eq('workflow_providers.name', 'gmail_oauth');
  if (!conns?.length) return 0;
  const rows = new Map();
  for (let i = 0; i < missing.length; i += ID_CHUNK) {
    const { data, error } = await supabase.from('observations')
      .select('id, source, owner_user_id, message_id:raw->>message_id, copies:raw->gmail_copies')
      .eq('workspace_id', workspaceId).in('id', missing.slice(i, i + ID_CHUNK).map(m => m.id));
    if (error) throw error;
    for (const r of data ?? []) rows.set(r.id, r);
  }
  const queue = [...missing];
  let filled = 0;
  await Promise.all(Array.from({ length: CONCURRENCY }, async () => {
    for (let m = queue.shift(); m; m = queue.shift()) {
      const row = rows.get(m.id);
      const from = row?.source === 'gmail' ? bodySourceOf(row, conns) : null;
      if (!from) continue;
      const body = await fetchBody(supabase, from.conn, from.messageId).catch(() => null);
      const text = body ? (splitMessage(body).written || '').slice(0, MAX_CHARS) : '';
      if (text) { m.body = text; filled++; }
    }
  }));
  if (filled) for (const u of units) u.chars = u.messages.reduce((n, m) => n + String(m.body ?? '').length, 0);
  return filled;
}
