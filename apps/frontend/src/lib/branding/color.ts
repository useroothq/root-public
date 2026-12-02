// Colour maths for workspace branding (GET-1231). Pure on purpose: no DOM, no React, no aliases,
// so `node --test apps/frontend/tests/brandingColor.test.ts` pins it.
//
// Every accent a workspace picks goes through here before it reaches a CSS variable: the text on
// it turns black or white by WCAG contrast, a dark-mode shade is derived from it, and an accent too
// light to read on white is darkened for text, links and focus rings.

export type Rgb = { r: number; g: number; b: number };
export type Hsl = { h: number; s: number; l: number };

const HEX = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i;

/** True for "#abc" / "#aabbcc" (the leading # optional). */
export function isHex(value: unknown): value is string {
  return typeof value === "string" && HEX.test(value.trim());
}

/** "#AbC" → "#aabbcc"; null for anything that is not a hex colour. */
export function normalizeHex(value: unknown): string | null {
  if (!isHex(value)) return null;
  let h = value.trim().replace(/^#/, "").toLowerCase();
  if (h.length === 3) h = h.split("").map((c) => c + c).join("");
  return `#${h}`;
}

export function hexToRgb(hex: string): Rgb {
  const h = normalizeHex(hex);
  if (!h) throw new Error(`not a hex colour: ${hex}`);
  return { r: parseInt(h.slice(1, 3), 16), g: parseInt(h.slice(3, 5), 16), b: parseInt(h.slice(5, 7), 16) };
}

export function rgbToHex({ r, g, b }: Rgb): string {
  const c = (n: number) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, "0");
  return `#${c(r)}${c(g)}${c(b)}`;
}

export function rgbToHsl({ r, g, b }: Rgb): Hsl {
  const rn = r / 255, gn = g / 255, bn = b / 255;
  const max = Math.max(rn, gn, bn), min = Math.min(rn, gn, bn);
  const l = (max + min) / 2;
  if (max === min) return { h: 0, s: 0, l: l * 100 };
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h: number;
  if (max === rn) h = (gn - bn) / d + (gn < bn ? 6 : 0);
  else if (max === gn) h = (bn - rn) / d + 2;
  else h = (rn - gn) / d + 4;
  return { h: h * 60, s: s * 100, l: l * 100 };
}

export function hslToRgb({ h, s, l }: Hsl): Rgb {
  const sn = s / 100, ln = l / 100;
  const k = (n: number) => (n + h / 30) % 12;
  const a = sn * Math.min(ln, 1 - ln);
  const f = (n: number) => ln - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
  return { r: f(0) * 255, g: f(8) * 255, b: f(4) * 255 };
}

export const hexToHsl = (hex: string): Hsl => rgbToHsl(hexToRgb(hex));
export const hslToHex = (hsl: Hsl): string => rgbToHex(hslToRgb(hsl));

/** The "H S% L%" triple the app's tokens hold (index.css), rounded to one decimal. */
export function hslToken({ h, s, l }: Hsl): string {
  const r = (n: number) => Math.round(n * 10) / 10;
  return `${r(h)} ${r(s)}% ${r(l)}%`;
}

/** WCAG 2.x relative luminance. */
export function luminance(hex: string): number {
  const { r, g, b } = hexToRgb(hex);
  const lin = (c: number) => {
    const v = c / 255;
    return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

/** WCAG contrast ratio, 1 to 21. */
export function contrast(a: string, b: string): number {
  const la = luminance(a), lb = luminance(b);
  const [hi, lo] = la > lb ? [la, lb] : [lb, la];
  return (hi + 0.05) / (lo + 0.05);
}

export const WHITE = "#ffffff";
export const BLACK = "#000000";
/** The two canvases the accent has to read on: the white panel, and dark mode's panel (index.css .dark --background). */
export const LIGHT_SURFACE = WHITE;
export const DARK_SURFACE = hslToHex({ h: 60, s: 2.4, l: 8 });

/** Black or white, whichever reads better on `fill`. */
export function textOn(fill: string): typeof WHITE | typeof BLACK {
  return contrast(fill, WHITE) >= contrast(fill, BLACK) ? WHITE : BLACK;
}

/** Move a colour's lightness one step at a time until it reaches `ratio` against `surface`. */
function walkLightness(hex: string, surface: string, ratio: number, dir: -1 | 1): string {
  const hsl = hexToHsl(hex);
  let out = normalizeHex(hex)!;
  for (let l = hsl.l; contrast(out, surface) < ratio; l += dir) {
    if (l < 0 || l > 100) break;
    out = hslToHex({ ...hsl, l: Math.max(0, Math.min(100, l)) });
  }
  return out;
}

/** The accent as text, links and focus rings on white: darkened until it reads (4.5:1). */
export function inkOnLight(accent: string): string {
  return walkLightness(accent, LIGHT_SURFACE, 4.5, -1);
}

/** The accent as text on dark mode's panel: lightened until it reads (4.5:1). */
export function inkOnDark(accent: string): string {
  return walkLightness(accent, DARK_SURFACE, 4.5, 1);
}

/** Below this an accent is too light to use as text on white without darkening; the picker says so quietly. */
export const LOW_CONTRAST = 3;
export function tooLightOnWhite(accent: string): boolean {
  return contrast(accent, LIGHT_SURFACE) < LOW_CONTRAST;
}

/**
 * Dark mode's shade of the accent: the same hue, a little less saturated so it does not glow on a
 * near-black panel, kept between 45% and 68% lightness, then lifted until it stands off the dark
 * panel (3:1, the bar for UI parts like buttons and toggles).
 */
export function darkShade(accent: string): string {
  const { h, s, l } = hexToHsl(accent);
  const base = hslToHex({ h, s: s * 0.9, l: Math.max(45, Math.min(68, l)) });
  return walkLightness(base, DARK_SURFACE, 3, 1);
}
