// Branding a new workspace from its logo (GET-1232). Pure: no DOM, no React, no aliases, pinned by
// apps/frontend/tests/brandingAuto.test.ts.
//
// When the first run ends, Welcome leaves a flag for the workspace (AUTO_FLAG). On the admin's next
// load, AutoBranding reads the website logo onboarding already found, takes its colour, and saves
// the merge below through the normal branding PUT. Only fields nobody has set are filled, and it
// runs once per workspace: `auto_at` in the branding jsonb says it ran. `auto` says it changed
// something, `auto_seen` that the admin answered the notice (Keep, Change or Undo).

import { dominantColor } from "./fromLogo.ts";
import { normalizeBranding, type Branding } from "./tokens.ts";

export interface AutoMeta {
  auto?: boolean;
  auto_at?: string;
  auto_seen?: boolean;
}

/** What the workspace has stored: the look plus the auto-branding marks. */
export type StoredBranding = Branding & AutoMeta;

/** localStorage key Welcome sets when the first run ends, so only a new workspace is branded. */
export const AUTO_FLAG = (workspaceId: string) => `ownable.autobrand.${workspaceId}`;

/** The auto-branding marks in whatever the API sent. */
export function brandingMeta(raw: unknown): AutoMeta {
  if (!raw || typeof raw !== "object") return {};
  const r = raw as Record<string, unknown>;
  const out: AutoMeta = {};
  if (r.auto === true) out.auto = true;
  if (typeof r.auto_at === "string" && r.auto_at) out.auto_at = r.auto_at;
  if (r.auto_seen === true) out.auto_seen = true;
  return out;
}

/** The whole stored value, cleaned: the look and the marks. What every branding PUT should send. */
export const storedBranding = (look: unknown, meta: unknown): StoredBranding => ({ ...normalizeBranding(look), ...brandingMeta(meta) });

/** Below this many pixels on the short side a logo is still used as the icon, but too small or blurry to take a colour from. */
export const MIN_COLOR_PX = 32;

/** The accent a logo gives, or null: too small, or only black, white and grey. */
export function accentFromPixels(rgba: ArrayLike<number>, width: number, height: number): string | null {
  if (Math.min(width, height) < MIN_COLOR_PX) return null;
  return dominantColor(rgba);
}

/** Fill only the look fields nobody has set: the icon, the accent and the browser tab. Corners, sidebar and font stay. */
export function fillUnset(look: Branding, found: { icon?: string | null; accent?: string | null }): Branding {
  const b = normalizeBranding(look);
  const out: Branding = { ...b };
  if (!b.icon && found.icon) out.icon = found.icon;
  if (!b.accent && found.accent) out.accent = found.accent;
  if (!b.browser_tab) out.browser_tab = true;
  return normalizeBranding(out);
}

/**
 * The branding to save when a new workspace brands itself, or null when it must not run: it already
 * ran (`auto_at`), or no logo was found. Never overwrites a field someone set.
 */
export function autoBranding(stored: unknown, found: { icon?: string | null; accent?: string | null }, now: string): StoredBranding | null {
  const meta = brandingMeta(stored);
  if (meta.auto_at) return null;
  if (!found.icon) return null;
  const before = normalizeBranding(stored);
  const after = fillUnset(before, found);
  const changed = JSON.stringify(after) !== JSON.stringify(before);
  return { ...after, ...(changed ? { auto: true } : {}), auto_at: now, ...(changed ? {} : { auto_seen: true }) };
}

/** The "We branded your workspace" notice: to admins, once, until they answer it. */
export function showAutoNotice(stored: unknown, isAdmin: boolean): boolean {
  const m = brandingMeta(stored);
  return isAdmin && !!m.auto && !m.auto_seen;
}

/** Keep (or Change): the brand stays, the notice goes. */
export const keepAuto = (stored: unknown): StoredBranding => ({ ...storedBranding(stored, stored), auto_seen: true });

/** Undo: back to Root's look. The marks stay, so it never runs again. */
export function undoAuto(stored: unknown): StoredBranding {
  const m = brandingMeta(stored);
  return { ...(m.auto_at ? { auto_at: m.auto_at } : {}), auto_seen: true };
}
