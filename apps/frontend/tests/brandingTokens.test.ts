// Workspace branding → CSS variables (GET-1231), pinned for both personal modes.
//
// Run: node --test apps/frontend/tests/brandingTokens.test.ts

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { BLACK, DARK_SURFACE, WHITE, contrast, hexToHsl, hslToHex } from "../src/lib/branding/color.ts";
import { DEFAULT_TOKENS, brandingCss, brandingVars, cacheKey, fontHref, isUnbranded, logoFor, normalizeBranding } from "../src/lib/branding/tokens.ts";

// "H S% L%" → hex, so a token can be contrast-checked.
const hex = (token: string) => {
  const [h, s, l] = token.replace(/%/g, "").split(/\s+/).map(Number);
  return hslToHex({ h, s, l });
};

test("nothing set: no overrides at all, in either mode", () => {
  for (const b of [{}, null, undefined, { accent: "" }, { sidebar: "light", corners: "default", font: "default" }, { accent: "red", sidebar: "neon" }]) {
    const v = brandingVars(b as any);
    assert.deepEqual(v, { light: {}, dark: {}, railLight: {} }, JSON.stringify(b));
    assert.equal(brandingCss(b as any), "", JSON.stringify(b));
    assert.equal(isUnbranded(b as any), true);
  }
});

test("an accent drives the action tokens in light mode, with readable text on it", () => {
  const { light } = brandingVars({ accent: "#2563eb" });
  for (const k of ["--primary", "--primary-foreground", "--brand", "--brand-foreground", "--brand-ink", "--ring", "--hover", "--selected", "--rail-active"])
    assert.ok(light[k], k);
  assert.equal(hex(light["--primary"]), "#2563eb");
  assert.equal(hex(light["--primary-foreground"]), WHITE);
  assert.ok(contrast(hex(light["--brand-ink"]), WHITE) >= 4.5);
});

test("dark mode gets the derived shade, never the light accent, with contrast-checked text", () => {
  for (const accent of ["#0f172a", "#2563eb", "#facc15", "#ff5e00"]) {
    const { light, dark } = brandingVars({ accent });
    assert.notEqual(dark["--primary"], undefined, accent);
    const fill = hex(dark["--primary"]);
    assert.ok(contrast(fill, DARK_SURFACE) >= 3, `${accent}: fill stands off the dark panel`);
    assert.ok(contrast(fill, hex(dark["--primary-foreground"])) >= 3, `${accent}: text on the fill`);
    assert.ok(contrast(hex(dark["--brand-ink"]), DARK_SURFACE) >= 4.5, `${accent}: links read`);
    assert.ok(contrast(hex(dark["--ring"]), DARK_SURFACE) >= 3, `${accent}: focus ring shows`);
    // The hover wash is dark, not the light-mode one.
    assert.ok(hexToHsl(hex(dark["--hover"])).l < 20, `${accent}: dark hover`);
    assert.ok(hexToHsl(hex(light["--hover"])).l > 90, `${accent}: light hover`);
  }
});

test("a pale accent: black text on the button, darkened links on white", () => {
  const { light } = brandingVars({ accent: "#facc15" });
  assert.equal(hex(light["--primary-foreground"]), BLACK);
  assert.ok(contrast(hex(light["--brand-ink"]), WHITE) >= 4.5);
  assert.ok(contrast(hex(light["--ring"]), WHITE) >= 4.5);
});

test("status colours are never the accent", () => {
  const { light, dark, railLight } = brandingVars({ accent: "#dc2626", sidebar: "dark", corners: "round", font: "inter" });
  for (const vars of [light, dark, railLight])
    for (const k of ["--destructive", "--positive", "--warning", "--warning-dot", "--risk", "--chart-1", "--chart-2", "--chart-3", "--chart-4", "--chart-5"])
      assert.equal(vars[k], undefined, k);
});

test("tinted sidebar: a light wash in light mode and a dark wash in dark mode", () => {
  const { light, dark } = brandingVars({ accent: "#2563eb", sidebar: "tinted" });
  const l = hexToHsl(hex(light["--rail-bg"]));
  const d = hexToHsl(hex(dark["--rail-bg"]));
  assert.ok(l.l >= 90 && l.s > 5, "light wash");
  assert.ok(d.l <= 12 && d.s > 5, "dark wash");
  assert.ok(Math.abs(l.h - 221) < 6 && Math.abs(d.h - 221) < 6, "the accent's hue");
  // Without an accent the wash is Root's own orange.
  assert.ok(Math.abs(hexToHsl(hex(brandingVars({ sidebar: "tinted" }).light["--rail-bg"])).h - 22) < 3);
});

test("dark sidebar in light mode: the rail is dark and reads with dark tokens", () => {
  const { light, railLight, dark } = brandingVars({ sidebar: "dark" });
  assert.ok(hexToHsl(hex(light["--rail-bg"])).l < 10);
  const fg = hex(railLight["--foreground"]);
  assert.ok(contrast(fg, hex(light["--rail-bg"])) >= 7, "rail labels read on the dark rail");
  assert.ok(contrast(hex(railLight["--muted-foreground"]), hex(light["--rail-bg"])) >= 4.5, "quiet text too");
  assert.ok(dark["--rail-bg"], "dark mode keeps the rail a step apart");
  const css = brandingCss({ sidebar: "dark" });
  assert.match(css, /:root\[data-branded\]:not\(\.dark\) \.brand-rail \{[^}]*--foreground: 0 0% 95%/);
});

test("the stylesheet: light under :root, dark under .dark, both outranking index.css", () => {
  const css = brandingCss({ accent: "#2563eb" });
  assert.match(css, /^:root\[data-branded\] \{ [^}]*--primary: /m);
  assert.match(css, /^:root\[data-branded\]\.dark \{ [^}]*--primary: /m);
  // The personal mode is a class on <html> (ThemeContext); switching it only flips which block
  // applies. Branding writes no mode, no class, nothing about `.dark` itself.
  assert.doesNotMatch(css, /color-scheme|prefers-color-scheme/);
});

test("corners and font", () => {
  assert.equal(brandingVars({ corners: "sharp" }).light["--radius"], "0.25rem");
  assert.equal(brandingVars({ corners: "round" }).light["--radius"], "0.75rem");
  assert.equal(brandingVars({ corners: "default" }).light["--radius"], undefined);
  assert.match(brandingVars({ font: "manrope" }).light["--font-app"], /^'Manrope'/);
  assert.match(brandingVars({ font: "system" }).light["--font-app"], /-apple-system/);
  assert.equal(fontHref("manrope"), "https://fonts.googleapis.com/css2?family=Manrope:wght@400;500;600;700&display=swap");
  assert.equal(fontHref("system"), null);
  assert.equal(fontHref("default"), null);
  assert.equal(fontHref(undefined), null);
});

test("normalizeBranding keeps only valid values; images are https or image data URLs", () => {
  const b = normalizeBranding({
    accent: "#ABC", sidebar: "tinted", corners: "round", font: "inter", browser_tab: true, extra: 1,
    logo_light: "https://cdn.example/logo.png", logo_dark: "javascript:alert(1)", icon: "data:image/png;base64,iVBORw0KGgo=",
  });
  assert.deepEqual(b, { accent: "#aabbcc", sidebar: "tinted", corners: "round", font: "inter", browser_tab: true,
    logo_light: "https://cdn.example/logo.png", icon: "data:image/png;base64,iVBORw0KGgo=" });
  assert.deepEqual(normalizeBranding({ logo_light: "http://x.example/a.png", icon: "data:text/html;base64,PHA+" }), {});
});

test("logos: the dark logo in dark mode, else the light one on a plate", () => {
  assert.deepEqual(logoFor({ logo_light: "https://a.example/l.png", logo_dark: "https://a.example/d.png" }, "dark"), { src: "https://a.example/d.png", plate: false });
  assert.deepEqual(logoFor({ logo_light: "https://a.example/l.png", logo_dark: "https://a.example/d.png" }, "light"), { src: "https://a.example/l.png", plate: false });
  assert.deepEqual(logoFor({ logo_light: "https://a.example/l.png" }, "dark"), { src: "https://a.example/l.png", plate: true });
  assert.deepEqual(logoFor({ logo_dark: "https://a.example/d.png" }, "light"), { src: "https://a.example/d.png", plate: true });
  assert.equal(logoFor({}, "light"), null);
});

test("the cache is keyed by workspace, so one workspace's brand never paints another", () => {
  assert.notEqual(cacheKey("ws-a"), cacheKey("ws-b"));
  assert.match(cacheKey("ws-a"), /ws-a$/);
});

test("index.css defines every new token with today's value, so unbranded stays identical", () => {
  const css = readFileSync(new URL("../src/index.css", import.meta.url), "utf8");
  const root = css.slice(css.indexOf(":root {"), css.indexOf(".dark {"));
  const dark = css.slice(css.indexOf(".dark {"), css.indexOf("}", css.indexOf(".dark {")));
  const val = (block: string, k: string) => block.match(new RegExp(`${k}:\\s*([^;]+);`))?.[1].trim();
  // --brand-ink is the old link colour (--primary), --selected the old selected row (--muted),
  // --rail-bg the old frame, and the rail bands the old literal values from shell/rail.ts.
  assert.equal(val(root, "--brand-ink"), val(root, "--primary"));
  assert.equal(val(dark, "--brand-ink"), val(dark, "--primary"));
  assert.equal(val(root, "--selected"), val(root, "--muted"));
  assert.equal(val(dark, "--selected"), val(dark, "--muted"));
  assert.equal(val(root, "--rail-bg"), val(root, "--frame"));
  assert.equal(val(dark, "--rail-bg"), val(dark, "--frame"));
  assert.equal(val(root, "--brand-foreground"), "0 0% 100%");
  assert.equal(val(root, "--rail-hover"), "hsl(220 12% 93.8%)"); // cool grey rail (GET-1364)
  assert.equal(val(root, "--rail-active"), "hsl(220 12% 92.4%)");
  // Root's warm dark theme (GET-1659): the bands are the ink at low alpha, not pure white.
  assert.equal(val(dark, "--rail-hover"), "rgb(243 241 236 / 0.05)");
  assert.equal(val(dark, "--rail-active"), "rgb(243 241 236 / 0.08)");
});

test("every light override has its dark twin, so a light value never leaks into dark mode", () => {
  // :root[data-branded] outranks index.css's .dark, so a key set for light only would win in dark mode
  // too. Only corners and font are meant to hold in both modes.
  const all = { accent: "#2563eb", sidebar: "tinted", corners: "sharp", font: "inter" } as const;
  for (const b of [all, { ...all, sidebar: "dark" as const }, { sidebar: "tinted" as const }, { sidebar: "dark" as const }, { accent: "#facc15" }]) {
    const { light, dark } = brandingVars(b);
    for (const k of Object.keys(light)) if (k !== "--radius" && k !== "--font-app") assert.ok(dark[k], `${JSON.stringify(b)}: ${k} has no dark value`);
  }
});

test("switching the personal mode keeps the brand: both blocks ship in one stylesheet, keyed only on .dark", () => {
  // ThemeContext flips the `dark` class on <html> and nothing else; the brand's stylesheet already
  // holds a block for each, so the brand follows the mode with no re-apply.
  const css = brandingCss({ accent: "#0f766e", sidebar: "tinted" });
  const light = css.match(/^:root\[data-branded\] \{([^}]*)\}/m)?.[1] ?? "";
  const dark = css.match(/^:root\[data-branded\]\.dark \{([^}]*)\}/m)?.[1] ?? "";
  assert.match(light, /--primary: /);
  assert.match(dark, /--primary: /);
  assert.notEqual(light.match(/--primary: ([^;]+)/)?.[1], dark.match(/--primary: ([^;]+)/)?.[1], "dark uses its own shade");
  const theme = readFileSync(new URL("../src/contexts/ThemeContext.tsx", import.meta.url), "utf8");
  assert.doesNotMatch(theme, /branding/i, "the mode never reads branding");
  const apply = readFileSync(new URL("../src/lib/branding/apply.ts", import.meta.url), "utf8");
  assert.doesNotMatch(apply, /classList|root-theme|setMode/, "branding never sets the mode");
});

test("the preview's defaults are index.css's values, mode by mode", () => {
  const css = readFileSync(new URL("../src/index.css", import.meta.url), "utf8");
  const root = css.slice(css.indexOf(":root {"), css.indexOf(".dark {"));
  const dark = css.slice(css.indexOf(".dark {"), css.indexOf("}", css.indexOf(".dark {")));
  const val = (block: string, k: string) => block.match(new RegExp(`\\s${k}:\\s*([^;]+);`))?.[1].trim();
  for (const [k, v] of Object.entries(DEFAULT_TOKENS.light)) if (k !== "--font-app") assert.equal(v, val(root, k), `light ${k}`);
  for (const [k, v] of Object.entries(DEFAULT_TOKENS.dark)) {
    if (k === "--font-app" || k === "--radius" || k === "--brand" || k === "--brand-foreground") continue; // not redefined in .dark
    assert.equal(v, val(dark, k), `dark ${k}`);
  }
});

test("dark rail: the switcher's hard-coded light greys follow the rail; no such rules otherwise", () => {
  const css = brandingCss({ sidebar: "dark" });
  assert.match(css, /\.brand-rail \.text-gray-800 \{ color: hsl\(var\(--foreground\)\); \}/);
  assert.match(css, /\.brand-rail \.hover\\:bg-black\\\/\\\[0\\\.03\\\]:hover/);
  assert.doesNotMatch(brandingCss({ accent: "#2563eb", sidebar: "tinted" }), /text-gray/);
});
