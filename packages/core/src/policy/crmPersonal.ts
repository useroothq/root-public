// CRM friends share only their CRM fields (visibility audit G13, crm-sync design 4.3, 2026-11-17).
//
// A free-mail person who sits in the CRM is a shared record: the team sees their name, company, stage
// and owner. That CRM link opens nothing else. What a member heard from them on a call that was not a
// sale (a friend, a partner planning, an internal call that named them) stays that member's, even when
// the fact was marked shared before the conversation rule (G1) existed.
//
// Who counts: crm_personal_contact_ids (migration 2026_11_19_hubspot_verdict_sync.sql, PR #220). Until
// that function exists the list is empty and nothing changes.
import type { SupabaseClient } from '@supabase/supabase-js';
import { NO_CONTENT_VIEWER, type ReadContext } from './readContext.js';

/** The frames that are a sale (engineV2/file.mjs SALE_FRAMES). */
const BUSINESS_FRAMES = new Set(['sale', 'customer']);
const TTL_MS = 60_000;
const cache = new Map<string, { at: number; ids: Set<string> }>();

/** People whose record is shared only because a CRM holds them. Empty when the function is missing
 *  or the read fails (logged): the CRM link then opens what it opened before, nothing more. */
export async function crmPersonalContacts(supabase: SupabaseClient, workspaceId: string): Promise<Set<string>> {
  const hit = cache.get(workspaceId);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.ids;
  const ids = new Set<string>();
  try {
    if (typeof (supabase as any)?.rpc !== 'function') return ids;
    for (let from = 0; from < 100_000; from += 1000) {
      const call: any = supabase.rpc('crm_personal_contact_ids', { p_workspace: workspaceId });
      const paged = typeof call?.range === 'function';
      const { data, error } = await (paged ? call.range(from, from + 999) : call);
      if (error) {
        if (error.code !== '42883' && error.code !== 'PGRST202') console.warn('[crmPersonal] read failed:', error.message);
        return ids;
      }
      const rows = Array.isArray(data) ? data : [];
      for (const r of rows) if (r?.entity_id) ids.add(String(r.entity_id));
      if (!paged || rows.length < 1000) break;
    }
  } catch (e) {
    console.warn('[crmPersonal] read failed:', (e as Error)?.message);
    return ids;
  }
  cache.set(workspaceId, { at: Date.now(), ids });
  return ids;
}

/**
 * May this reader see a fact filed on a CRM friend? Yes for the system, for the fact's owner, for a
 * fact from a sale or customer conversation, and for an older fact with no frame on it (it predates
 * the conversation read). Anything else heard from or about them stays its owner's. Pure.
 */
export function crmFriendFactVisible(
  entityId: string | null | undefined,
  metadata: { frame_type?: unknown; owner_user_id?: unknown } | null | undefined,
  ctx: ReadContext | undefined,
  crmPersonal: Set<string>,
): boolean {
  if (!entityId || !crmPersonal.has(entityId)) return true;
  if (!ctx || (!ctx.viewerUserId && !ctx.teamOnly && ctx.viewerScope === 'admin')) return true;
  const frame = typeof metadata?.frame_type === 'string' ? metadata.frame_type : null;
  if (!frame || BUSINESS_FRAMES.has(frame)) return true;
  const owner = typeof metadata?.owner_user_id === 'string' ? metadata.owner_user_id : null;
  return !!owner && !ctx.teamOnly && ctx.viewerUserId !== NO_CONTENT_VIEWER && owner === ctx.viewerUserId;
}
