// The workspace's name and website (GET-1675): set from the app's setup, from POST /v2/workspace/onboarding,
// and from the agent's `brain { action: "setup", website, name }`, which is how onboarding in Claude or
// ChatGPT starts. The GTM Brain research reads the site, so a workspace born in a chat needs this first.
import { saveNote, adoptWebsiteDomain } from '@useroothq/core';

/** A website as the user typed it -> 'https://host/path' or null when it isn't one. Pure. */
export function normalizeWebsite(raw) {
  const s = String(raw ?? '').trim();
  if (!s || /\s/.test(s)) return null;
  const withScheme = /^https?:\/\//i.test(s) ? s : `https://${s}`;
  let u;
  try { u = new URL(withScheme); } catch { return null; }
  if (!/^https?:$/.test(u.protocol) || u.username || u.password || u.port || !u.hostname.includes('.') || u.hostname.endsWith('.')) return null;
  return `${u.protocol}//${u.hostname.toLowerCase()}${u.pathname.replace(/\/+$/, '')}`;
}

/**
 * Write the name and/or website (only what was sent). The website also becomes one of the workspace's
 * own domains and a Company note, as the old onboarding did. -> { name?, website? } as written.
 */
export async function setWorkspaceIdentity(supabase, workspaceId, { name = null, website = null } = {}) {
  const updates = {};
  if (typeof name === 'string' && name.trim()) updates.name = name.trim().slice(0, 120);
  if (website != null) updates.website = website;
  if (!Object.keys(updates).length) return {};
  const { data: before } = updates.website
    ? await supabase.from('workspaces').select('website').eq('id', workspaceId).maybeSingle() : { data: null };
  const { error } = await supabase.from('workspaces').update(updates).eq('id', workspaceId);
  if (error) throw error;
  if (updates.website) {
    await adoptWebsiteDomain(supabase, workspaceId, updates.website, before?.website).catch(() => {});
    if (updates.website !== before?.website) {
      await saveNote(supabase, workspaceId, { category: 'Company', content: `Company website: ${updates.website}`, source: 'onboarding' }).catch(() => {});
    }
  }
  return updates;
}
