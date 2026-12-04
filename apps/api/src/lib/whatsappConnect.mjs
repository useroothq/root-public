// Connecting a teammate's own WhatsApp (GET-1354). Unipile's hosted window links the phone (a QR
// code) and then tells us, server to server, which account was made: its notify_url receives
// { status, account_id, name }, where `name` is what we passed in. So `name` carries a signed
// state, and the account is bound to the member who started the connect only when the signature
// holds. Nothing else in that request is believed.
import { createHmac, timingSafeEqual } from 'node:crypto';

export const STATE_TTL_MS = 60 * 60 * 1000;   // as long as the hosted link lives
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function sign(workspaceId, userId, expires, env) {
  const key = env.ENCRYPTION_KEY;
  if (!key) throw new Error('ENCRYPTION_KEY is required to connect WhatsApp');
  return createHmac('sha256', key).update(`whatsapp-connect|${workspaceId}|${userId}|${expires}`).digest('hex');
}

/** "<workspace>.<member>.<expires>.<signature>": who started this connect, and until when. */
export function connectState(workspaceId, userId, { now = Date.now(), env = process.env } = {}) {
  const expires = String(now + STATE_TTL_MS);
  return `${workspaceId}.${userId}.${expires}.${sign(workspaceId, userId, expires, env)}`;
}

/** { workspaceId, userId } when we issued this state and it is still live; null otherwise. */
export function readConnectState(state, { now = Date.now(), env = process.env } = {}) {
  const parts = String(state ?? '').split('.');
  if (parts.length !== 4) return null;
  const [workspaceId, userId, expires, sig] = parts;
  if (!UUID.test(workspaceId) || !UUID.test(userId) || !/^\d+$/.test(expires) || !(Number(expires) > now)) return null;
  try {
    const want = Buffer.from(sign(workspaceId, userId, expires, env));
    const got = Buffer.from(sig);
    return want.length === got.length && timingSafeEqual(want, got) ? { workspaceId, userId } : null;
  } catch { return null; }
}

/** The account's number as E.164, from Unipile's account details; null when it has none. */
export function accountPhone(details) {
  const raw = details?.connection_params?.im?.phone_number ?? details?.connection_params?.im?.phoneNumber ?? null;
  const digits = String(raw ?? '').replace(/\D/g, '');
  return digits.length >= 7 && digits.length <= 15 ? `+${digits}` : null;
}

/**
 * Save a member's WhatsApp: one row per member and Unipile account, owned by them, under the
 * `whatsapp` provider. A reconnect of the same account updates the row and keeps when they first
 * connected. An account another member or workspace already holds is refused: a valid state proves
 * who started the connect, not whose phone this is.
 */
export async function saveWhatsAppConnection(db, { workspaceId, userId, accountId, details = null, now = new Date() }) {
  if (!accountId) throw new Error('whatsapp_account_missing');
  const { data: provider } = await db.from('workflow_providers').select('id').eq('name', 'whatsapp').maybeSingle();
  if (!provider) throw new Error('whatsapp_provider_missing');
  const { data: held, error: heldErr } = await db.from('workflow_provider_connections')
    .select('id, workspace_id, owner_user_id, encrypted_credentials')
    .eq('provider_id', provider.id).eq('encrypted_credentials->>unipile_account_id', accountId);
  if (heldErr) throw heldErr;
  if ((held ?? []).some((h) => h.workspace_id !== workspaceId || h.owner_user_id !== userId)) throw new Error('whatsapp_account_in_use');
  const existing = (held ?? [])[0] ?? null;
  const phone = accountPhone(details);
  const credentials = {
    unipile_account_id: accountId,
    phone,
    display_name: details?.name ?? null,
    connected_at: existing?.encrypted_credentials?.connected_at ?? now.toISOString(),
    webhook_id: existing?.encrypted_credentials?.webhook_id ?? null,
  };
  const fields = { encrypted_credentials: credentials, is_verified: true, last_test_at: now.toISOString() };
  if (existing) {
    const { error } = await db.from('workflow_provider_connections').update(fields).eq('id', existing.id);
    if (error) throw error;
    return { connectionId: existing.id, reconnected: true, phone };
  }
  // The card's line: the number, which is what a person recognises. Unique per workspace and
  // provider, so a number without one gets the account id.
  const name = phone ?? `WhatsApp · ${accountId}`;
  const { data: created, error } = await db.from('workflow_provider_connections').insert({
    workspace_id: workspaceId, provider_id: provider.id, owner_user_id: userId, created_by: userId, name, ...fields,
  }).select('id').single();
  if (error) throw error;
  return { connectionId: created.id, reconnected: false, phone };
}
