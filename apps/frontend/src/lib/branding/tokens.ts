// Workspace branding → CSS variables (GET-1231). Pure: no DOM, no aliases, pinned by
// apps/frontend/tests/brandingTokens.test.ts.
//
// Branding only ever OVERRIDES tokens index.css already defines (or new ones whose defaults there
// equal what the app drew before), so a workspace with nothing set gets an empty stylesheet and
// looks exactly as it did. Light and dark are both written, under :root and .dark, because the
// mode is each person's own choice (Account › Preferences) and branding never sets it.
//
// What the accent drives: primary buttons, the link button, toggles, checkboxes, radios, progress
// bars (all `--primary`), focus rings (`--ring`), the brand mark (`--brand`), link text
// (`--brand-ink`), row hover (`--hover`), selected table rows (`--selected`) and the active
// sidebar row (`--rail-active`). What it never touches: status colours (destructive, positive,
// warning, risk), charts, and workspace data (select options, record values, object icons).

import { darkShade, hexToHsl, hslToken, inkOnDark, inkOnLight, normalizeHex, textOn, type Hsl } from "./color.ts";

export const SIDEBAR_STYLES = ["light", "tinted", "dark"] as const;
export const CORNER_STYLES = ["sharp", "default", "round"] as const;
export const FONT_CHOICES = ["default", "system", "inter", "manrope", "ibm-plex-sans"] as const;
export type SidebarStyle = (typeof SIDEBAR_STYLES)[number];
export type CornerStyle = (typeof CORNER_STYLES)[number];
export type FontChoice = (typeof FONT_CHOICES)[number];

export interface Branding {
  /** "#rrggbb"; absent = Root's own. */
  accent?: string;
  sidebar?: SidebarStyle;
  corners?: CornerStyle;
  font?: FontChoice;
  /** https URL or an image data URL. */
  logo_light?: string;
  logo_dark?: string;
  /** The square mark: the workspace switcher tile and, with browser_tab, the favicon. */
  icon?: string;
  /** Workspace name in the tab title, app icon as the favicon. */
  browser_tab?: boolean;
}

/** Presets offered as swatches. The first is Root's own orange (index.css --brand). */
export const ACCENT_PRESETS = ["#ff5e00", "#2563eb", "#7c3aed", "#0f766e", "#16a34a", "#db2777", "#dc2626", "#0f172a"] as const;

/** Each Google font is loaded only when chosen. `default` keeps Geist, self-hosted; `system` loads nothing. */
export const FONTS: Record<FontChoice, { label: string; stack: string | null; google: string | null }> = {
  default: { label: "Default", stack: null, google: null },
  system: { label: "System", stack: "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif", google: null },
  inter: { label: "Inter", stack: "'Inter', -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif", google: "Inter:wght@400;500;600;700" },
  manrope: { label: "Manrope", stack: "'Manrope', -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif", google: "Manrope:wght@400;500;600;700" },
  "ibm-plex-sans": { label: "IBM Plex Sans", stack: "'IBM Plex Sans', -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif", google: "IBM+Plex+Sans:wght@400;500;600;700" },
};

export const RADIUS: Record<CornerStyle, string | null> = { sharp: "0.25rem", default: null, round: "0.75rem" };

const IMAGE = /^(https:\/\/\S+|data:image\/(png|jpeg|webp|gif|svg\+xml|x-icon|vnd\.microsoft\.icon);base64,[a-z0-9+/=]+)$/i;
const isImage = (v: unknown): v is string => typeof v === "string" && v.length <= 300_000 && IMAGE.test(v);
const oneOf = <T extends string>(list: readonly T[], v: unknown): T | undefined => (list as readonly string[]).includes(v as string) ? (v as T) : undefined;

/** Whatever the API sent (or an old cache held), as a Branding with only valid, non-default fields. */
export function normalizeBranding(raw: unknown): Branding {
  if (!raw || typeof raw !== "object") return {};
  const r = raw as Record<string, unknown>;
  const out: Branding = {};
  const accent = normalizeHex(r.accent);
  if (accent) out.accent = accent;
  const sidebar = oneOf(SIDEBAR_STYLES, r.sidebar);
  if (sidebar && sidebar !== "light") out.sidebar = sidebar;
  const corners = oneOf(CORNER_STYLES, r.corners);
  if (corners && corners !== "default") out.corners = corners;
  const font = oneOf(FONT_CHOICES, r.font);
  if (font && font !== "default") out.font = font;
  for (const k of ["logo_light", "logo_dark", "icon"] as const) if (isImage(r[k])) out[k] = r[k] as string;
  if (r.browser_tab === true) out.browser_tab = true;
  return out;
}

export const isUnbranded = (b: Branding): boolean => Object.keys(normalizeBranding(b)).length === 0;

export type Vars = Record<string, string>;

const tint = ({ h, s }: Hsl, maxS: number, l: number) => hslToken({ h, s: Math.min(s, maxS), l });

/** The dark rail in light mode: index.css's .dark tokens, scoped to the sidebar so its text reads. */
export const DARK_RAIL_SCOPE: Vars = {
  "--background": "0 0% 4%",
  "--foreground": "0 0% 95%",
  "--card": "0 0% 6.5%",
  "--card-foreground": "0 0% 95%",
  "--popover": "0 0% 8%",
  "--popover-foreground": "0 0% 95%",
  "--muted": "0 0% 11%",
  "--muted-foreground": "0 0% 52%",
  "--secondary": "0 0% 11%",
  "--secondary-foreground": "0 0% 95%",
  "--accent": "0 0% 11%",
  "--accent-foreground": "0 0% 95%",
  "--border": "0 0% 13.5%",
  "--input": "0 0% 16%",
  "--ink-2": "0 0% 72%",
  "--hairline": "0 0% 10.5%",
  "--hover": "0 0% 8.5%",
  "--rail-hover": "rgb(255 255 255 / 0.04)",
  "--rail-active": "rgb(255 255 255 / 0.07)",
};
const DARK_FRAME = "0 0% 4%";

/** index.css's own values for every token branding can override, per mode. The live preview
 *  starts from these, so a draft reset to Root previews as Root even in a branded app. */
export const DEFAULT_TOKENS: { light: Vars; dark: Vars } = {
  light: {
    "--primary": "220 9% 14%", "--primary-foreground": "0 0% 100%", "--brand": "91 51.4% 50.8%",
    "--brand-foreground": "0 0% 100%", "--brand-ink": "220 9% 14%", "--ring": "220 9% 14%",
    "--hover": "220 20% 97.6%", "--selected": "220 14% 96%", "--rail-bg": "220 14% 97.3%",
    "--rail-hover": "hsl(220 12% 93.8%)", "--rail-active": "hsl(220 12% 92.4%)", "--radius": "0.5rem", "--font-app": "initial",
  },
  dark: {
    "--primary": "43 22.6% 93.9%", "--primary-foreground": "30 4.0% 9.8%", "--brand": "91 51.4% 50.8%",
    "--brand-foreground": "0 0% 100%", "--brand-ink": "43 22.6% 93.9%", "--ring": "43 11.5% 76.1%",
    "--hover": "45 6.2% 12.5%", "--selected": "45 4.9% 16.1%", "--rail-bg": "30 4.0% 9.8%",
    "--rail-hover": "rgb(243 241 236 / 0.05)", "--rail-active": "rgb(243 241 236 / 0.08)", "--radius": "0.5rem", "--font-app": "initial",
  },
};

export interface BrandingVars {
  /** :root, light mode. */
  light: Vars;
  /** .dark. */
  dark: Vars;
  /** The sidebar (`.brand-rail`), light mode only: set when the rail is dark on a light app. */
  railLight: Vars;
}

/** The token overrides for both modes. Every map is empty for an unbranded workspace. */
export function brandingVars(input: Branding): BrandingVars {
  const b = normalizeBranding(input);
  const light: Vars = {}, dark: Vars = {}, railLight: Vars = {};

  if (b.accent) {
    const a = hexToHsl(b.accent);
    const shade = darkShade(b.accent);
    const d = hexToHsl(shade);
    const fgLight = hslToken(hexToHsl(textOn(b.accent)));
    const fgDark = hslToken(hexToHsl(textOn(shade)));
    const inkL = hslToken(hexToHsl(inkOnLight(b.accent)));
    const inkD = hslToken(hexToHsl(inkOnDark(shade)));
    Object.assign(light, {
      "--primary": hslToken(a), "--primary-foreground": fgLight,
      "--brand": hslToken(a), "--brand-foreground": fgLight,
      "--brand-ink": inkL, "--ring": inkL,
      "--hover": tint(a, 45, 97), "--selected": tint(a, 60, 94.5),
      "--rail-active": `hsl(${hslToken(a)} / 0.14)`,
    });
    Object.assign(dark, {
      "--primary": hslToken(d), "--primary-foreground": fgDark,
      "--brand": hslToken(d), "--brand-foreground": fgDark,
      "--brand-ink": inkD, "--ring": inkD,
      "--hover": tint(d, 25, 12), "--selected": tint(d, 30, 15),
      "--rail-active": `hsl(${hslToken(d)} / 0.2)`,
    });
  }

  if (b.sidebar === "tinted") {
    // A soft wash of the accent (Root's orange when none is set), light and dark.
    const a = hexToHsl(b.accent ?? "#ff5e00");
    const d = hexToHsl(darkShade(b.accent ?? "#ff5e00"));
    Object.assign(light, {
      "--rail-bg": tint(a, 40, 95),
      "--rail-hover": `hsl(${tint(a, 40, 91)})`,
      ...(b.accent ? {} : { "--rail-active": `hsl(${tint(a, 40, 88.5)})` }),
    });
    Object.assign(dark, {
      "--rail-bg": tint(d, 22, 7.5),
      "--rail-hover": `hsl(${tint(d, 22, 11)})`,
      ...(b.accent ? {} : { "--rail-active": `hsl(${tint(d, 22, 14)})` }),
    });
  }

  if (b.sidebar === "dark") {
    // Light mode: the rail and the frame around the panel go dark, and the rail reads with dark
    // mode's tokens. Dark mode is already dark; the rail drops one step so it still separates.
    light["--rail-bg"] = DARK_FRAME;
    Object.assign(railLight, DARK_RAIL_SCOPE);
    if (b.accent) {
      const d = darkShade(b.accent);
      railLight["--rail-active"] = `hsl(${hslToken(hexToHsl(d))} / 0.2)`;
      railLight["--brand"] = dark["--brand"];
      railLight["--brand-foreground"] = dark["--brand-foreground"];
      railLight["--ring"] = dark["--ring"];
    }
    dark["--rail-bg"] = "0 0% 2.5%";
  }

  const radius = b.corners ? RADIUS[b.corners] : null;
  if (radius) light["--radius"] = radius;

  const font = b.font ? FONTS[b.font].stack : null;
  if (font) light["--font-app"] = font;

  return { light, dark, railLight };
}

const block = (selector: string, vars: Vars) => {
  const body = Object.entries(vars).map(([k, v]) => `${k}: ${v};`).join(" ");
  return body ? `${selector} { ${body} }` : "";
};

/**
 * The stylesheet to inject. Selectors carry an extra attribute so they outrank index.css's
 * `:root` / `.dark` without !important. Empty string when nothing is set.
 */
export function brandingCss(input: Branding): string {
  const { light, dark, railLight } = brandingVars(input);
  const railScope = ":root[data-branded]:not(.dark) .brand-rail";
  return [
    block(":root[data-branded]", light),
    block(":root[data-branded].dark", dark),
    block(railScope, railLight),
    // The workspace switcher still draws a few light-mode greys (text-gray-*, black hovers) with
    // dark: twins that never fire on a light app; on a dark rail they follow the rail's tokens.
    Object.keys(railLight).length ? [
      `${railScope} .text-gray-800, ${railScope} .text-gray-500 { color: hsl(var(--muted-foreground)); }`,
      `${railScope} .text-gray-800 { color: hsl(var(--foreground)); }`,
      `${railScope} .hover\\:bg-gray-100\\/70:hover, ${railScope} .hover\\:bg-black\\/\\[0\\.03\\]:hover { background-color: var(--rail-hover); }`,
    ].join("\n") : "",
  ].filter(Boolean).join("\n");
}

/** The logo to show in a mode: the dark logo in dark mode when there is one, else the light one
 *  (the caller puts a light logo on a subtle plate in dark mode, `plate: true`). */
export function logoFor(b: Branding, mode: "light" | "dark"): { src: string; plate: boolean } | null {
  if (mode === "dark" && b.logo_dark) return { src: b.logo_dark, plate: false };
  if (b.logo_light) return { src: b.logo_light, plate: mode === "dark" };
  if (mode === "light" && b.logo_dark) return { src: b.logo_dark, plate: true };
  return null;
}

/** Google Fonts stylesheet for a choice; null when nothing has to load. */
export function fontHref(font: FontChoice | undefined): string | null {
  const g = font ? FONTS[font].google : null;
  return g ? `https://fonts.googleapis.com/css2?family=${g}&display=swap` : null;
}

/** localStorage key for a workspace's cached branding, so a reload paints it before /me answers. */
export const cacheKey = (workspaceId: string) => `ownable.branding.${workspaceId}`;
