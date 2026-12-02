// Putting a workspace's branding on the page (GET-1231). The pure mapping is tokens.ts; this file
// is the DOM side: one <style> of token overrides, the chosen Google font, the favicon and title.
//
// No flash: main.tsx calls applyCachedBranding() before React renders, from the copy cached under
// the selected workspace's id, so a reload paints the brand before /me answers. Switching workspace
// is a full reload (SidebarWorkspaceSelector), and the cache is keyed by workspace, so one
// workspace's brand never shows in another; BrandingSync then applies what /me actually returned.
//
// Light/dark stays the person's own (ThemeContext toggles `.dark` on <html>); the stylesheet holds
// both modes, so switching mode keeps the brand and needs nothing from here.

import { brandingCss, cacheKey, fontHref, normalizeBranding, type Branding } from "./tokens.ts";

const STYLE_ID = "ownable-branding";
const FONT_ID = "ownable-branding-font";
const SELECTED_WS = "selectedWorkspaceId";

let defaultTitle: string | null = null;
let defaultIcons: { el: HTMLLinkElement; href: string; type: string | null }[] | null = null;

function iconLinks(): HTMLLinkElement[] {
  return Array.from(document.querySelectorAll<HTMLLinkElement>('link[rel~="icon"], link[rel="apple-touch-icon"]'));
}

/** Workspace branding is off (GET-1366): every workspace shows Root's own look, whatever is
 *  saved. Saved branding stays in the database untouched, so turning this back on restores it. */
export let BRANDING_ENABLED = false;
/** For tests: branding's own behaviour is still pinned, with it switched on. */
export function setBrandingEnabled(on: boolean): void { BRANDING_ENABLED = on; }

/** Apply (or clear, with `{}`) a workspace's branding to the document. */
export function applyBranding(input: Branding | null | undefined, opts: { workspaceName?: string | null } = {}): void {
  if (typeof document === "undefined") return;
  const b = normalizeBranding(BRANDING_ENABLED ? input : {});
  const root = document.documentElement;
  const head = document.head;

  const css = brandingCss(b);
  let style = document.getElementById(STYLE_ID) as HTMLStyleElement | null;
  if (css) {
    if (!style) { style = document.createElement("style"); style.id = STYLE_ID; head.appendChild(style); }
    if (style.textContent !== css) style.textContent = css;
    root.setAttribute("data-branded", "");
  } else {
    style?.remove();
    root.removeAttribute("data-branded");
  }

  const href = fontHref(b.font);
  let font = document.getElementById(FONT_ID) as HTMLLinkElement | null;
  if (href) {
    if (!font) { font = document.createElement("link"); font.id = FONT_ID; font.rel = "stylesheet"; head.appendChild(font); }
    if (font.href !== href) font.href = href;
  } else font?.remove();

  // Browser tab: the workspace's icon and name. Untouched unless it is on, and put back to what it
  // was (Root's icon, the page's own title) when it is turned off.
  const tabIcon = b.browser_tab ? b.icon ?? null : null;
  if (tabIcon || defaultIcons) {
    if (defaultIcons === null) defaultIcons = iconLinks().map((el) => ({ el, href: el.getAttribute("href") ?? "", type: el.getAttribute("type") }));
    for (const { el, href: original, type } of defaultIcons) {
      const want = tabIcon ?? original;
      if (el.getAttribute("href") !== want) el.setAttribute("href", want);
      // The icon's own type is unknown (png, svg, ico); a stale type would make the browser skip it.
      if (tabIcon || type === null) el.removeAttribute("type"); else el.setAttribute("type", type);
    }
    if (!tabIcon) defaultIcons = null;
  }
  const name = (opts.workspaceName ?? "").trim();
  if (b.browser_tab && name) {
    if (defaultTitle === null) defaultTitle = document.title;
    document.title = name;
  } else if (defaultTitle !== null) {
    document.title = defaultTitle;
    defaultTitle = null;
  }
}

type Cached = { branding: Branding; name?: string | null };

/** Remember a workspace's branding for the next load. Nothing set = nothing kept. */
export function cacheBranding(workspaceId: string, branding: Branding | null | undefined, name?: string | null): void {
  try {
    const b = normalizeBranding(branding);
    if (Object.keys(b).length) localStorage.setItem(cacheKey(workspaceId), JSON.stringify({ branding: b, name: name ?? null } satisfies Cached));
    else localStorage.removeItem(cacheKey(workspaceId));
  } catch { /* storage full or blocked: the brand still applies once /me answers */ }
}

export function readCachedBranding(workspaceId: string): Cached | null {
  try {
    const raw = localStorage.getItem(cacheKey(workspaceId));
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return { branding: normalizeBranding(parsed?.branding), name: typeof parsed?.name === "string" ? parsed.name : null };
  } catch { return null; }
}

/** Before the first render: paint the selected workspace's cached brand, if any. */
export function applyCachedBranding(): void {
  try {
    const ws = localStorage.getItem(SELECTED_WS);
    const cached = ws ? readCachedBranding(ws) : null;
    if (cached) applyBranding(cached.branding, { workspaceName: cached.name });
  } catch { /* never block the app from booting */ }
}
