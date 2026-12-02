// Workspace branding (GET-1231): the accent, sidebar, corners, font, logos, app icon and browser
// tab a company sets so the app looks like its own OS. Stored on `workspaces.branding` (jsonb,
// migration 2026_11_09_workspace_branding.sql) and served to every member on /me's workspace row.
//
// Only an owner or admin of the workspace may change it; members see the result. Everything is
// validated here, whatever the app sent: the frontend mirror (apps/frontend/src/lib/branding/tokens.ts)
// is for display, not trust. Defaults are dropped, so an unbranded workspace stores {}.
import { getSupabaseClient } from '@useroothq/core';

export const SIDEBAR_STYLES = ['light', 'tinted', 'dark'];
export const CORNER_STYLES = ['sharp', 'default', 'round'];
export const FONT_CHOICES = ['default', 'system', 'inter', 'manrope', 'ibm-plex-sans'];
const DEFAULTS = { sidebar: 'light', corners: 'default', font: 'default' };

/** A data URL's length cap: about 150 KB of image. The app resizes uploads well under it. */
export const MAX_IMAGE_CHARS = 200_000;
export const MAX_URL_CHARS = 2048;
const HEX = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i;
const DATA_IMAGE = /^data:image\/(png|jpeg|webp|gif|svg\+xml|x-icon|vnd\.microsoft\.icon);base64,[a-z0-9+/=]+$/i;
const IMAGE_FIELDS = ['logo_light', 'logo_dark', 'icon'];
// GET-1232: the marks auto-branding leaves. `auto_at` (when it ran) makes it run once per workspace,
// `auto` says it changed something, `auto_seen` that an admin answered the notice.
const AUTO_FLAGS = ['auto', 'auto_seen'];
const ISO_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/;
const KNOWN = new Set(['accent', 'sidebar', 'corners', 'font', 'browser_tab', 'auto_at', ...AUTO_FLAGS, ...IMAGE_FIELDS]);

function validImage(v) {
  if (typeof v !== 'string') return false;
  if (v.startsWith('data:')) return v.length <= MAX_IMAGE_CHARS && DATA_IMAGE.test(v);
  if (v.length > MAX_URL_CHARS || /\s/.test(v)) return false;
  try { return new URL(v).protocol === 'https:'; } catch { return false; }
}

/** { value } with only valid, non-default fields, or { error, field } for the first bad one. */
export function validateBranding(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return { error: 'invalid_branding', field: null };
  const out = {};
  for (const [k, v] of Object.entries(input)) {
    if (!KNOWN.has(k)) return { error: 'invalid_branding', field: k };
    if (v === null || v === undefined || v === '') continue;   // cleared
    if (k === 'accent') {
      if (typeof v !== 'string' || !HEX.test(v.trim())) return { error: 'invalid_branding', field: k };
      let h = v.trim().replace(/^#/, '').toLowerCase();
      if (h.length === 3) h = h.split('').map((c) => c + c).join('');
      out.accent = `#${h}`;
    } else if (k === 'sidebar' || k === 'corners' || k === 'font') {
      const list = k === 'sidebar' ? SIDEBAR_STYLES : k === 'corners' ? CORNER_STYLES : FONT_CHOICES;
      if (!list.includes(v)) return { error: 'invalid_branding', field: k };
      if (v !== DEFAULTS[k]) out[k] = v;
    } else if (k === 'browser_tab' || AUTO_FLAGS.includes(k)) {
      if (typeof v !== 'boolean') return { error: 'invalid_branding', field: k };
      if (v) out[k] = true;
    } else if (k === 'auto_at') {
      if (typeof v !== 'string' || !ISO_TIME.test(v) || Number.isNaN(Date.parse(v))) return { error: 'invalid_branding', field: k };
      out.auto_at = v;
    } else {
      if (!validImage(v)) return { error: 'invalid_branding', field: k };
      out[k] = v;
    }
  }
  return { value: out };
}

/** PostgREST's answer when `workspaces.branding` does not exist yet (the migration is not applied). */
export function brandingUnavailable(error) {
  return !!error && (error.code === 'PGRST204' || error.code === '42703');
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * PUT /api/workspaces/:workspaceId/branding  { branding: {...} | null }
 * Replaces the whole branding (null or {} resets to Root). Owner/admin only.
 * `resolveUserId(req)` is the caller's internal user id (ensureUserAndTeam in the route).
 */
export function brandingHandler({ resolveUserId }) {
  return async (req, res) => {
    try {
      const { workspaceId } = req.params;
      if (!UUID.test(workspaceId)) return res.status(400).json({ error: 'invalid workspaceId format' });
      if (!req.body || typeof req.body !== 'object' || !('branding' in req.body)) return res.status(400).json({ error: 'invalid_branding', field: null });
      const userId = await resolveUserId(req);
      const supabase = getSupabaseClient();
      const { data: membership } = await supabase
        .from('workspace_members').select('role').eq('workspace_id', workspaceId).eq('user_id', userId).maybeSingle();
      if (!membership) return res.status(403).json({ error: 'workspace_not_found_or_unauthorized' });
      // Founder counts as admin, the way the app's Settings gate reads it (pages/Settings.tsx).
      if (!['owner', 'admin', 'founder'].includes(String(membership.role ?? '').toLowerCase())) return res.status(403).json({ error: 'insufficient_permissions' });

      const checked = req.body.branding === null ? { value: {} } : validateBranding(req.body.branding);
      if (checked.error) return res.status(400).json({ error: checked.error, field: checked.field });

      const { error } = await supabase.from('workspaces').update({ branding: checked.value }).eq('id', workspaceId);
      if (brandingUnavailable(error)) return res.status(503).json({ error: 'branding_unavailable', message: 'Branding is not set up on this server yet.' });
      if (error) throw error;
      return res.json({ branding: checked.value });
    } catch (err) {
      return res.status(500).json({ error: 'internal_error', ...(process.env.NODE_ENV !== 'production' && { detail: String(err?.message) }) });
    }
  };
}
