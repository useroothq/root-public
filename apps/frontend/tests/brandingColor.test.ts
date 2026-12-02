// Workspace branding's colour maths (GET-1231), pinned.
//
// Run: node --test apps/frontend/tests/brandingColor.test.ts

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  BLACK, DARK_SURFACE, WHITE, contrast, darkShade, hexToHsl, hslToHex, inkOnDark, inkOnLight, isHex,
  normalizeHex, textOn, tooLightOnWhite,
} from "../src/lib/branding/color.ts";

test("hex validation: 3 and 6 digits, # optional, nothing else", () => {
  for (const ok of ["#fff", "fff", "#FF5E00", "ff5e00", " #abc "]) assert.equal(isHex(ok), true, ok);
  for (const bad of ["", "#ff", "#ff5e0", "#ff5e000", "#gggggg", "red", "rgb(0,0,0)", null, undefined, 123, "#ff5e00;}body{"])
    assert.equal(isHex(bad), false, String(bad));
  assert.equal(normalizeHex("#AbC"), "#aabbcc");
  assert.equal(normalizeHex("FF5E00"), "#ff5e00");
  assert.equal(normalizeHex("nope"), null);
});

test("hex ↔ hsl round-trips", () => {
  for (const hex of ["#ff5e00", "#2563eb", "#0f766e", "#ffffff", "#000000", "#808080"])
    assert.equal(hslToHex(hexToHsl(hex)), hex, hex);
});

test("contrast ratio matches WCAG's reference points", () => {
  assert.equal(Math.round(contrast(WHITE, BLACK) * 10) / 10, 21);
  assert.equal(contrast("#777777", "#777777"), 1);
  assert.ok(Math.abs(contrast("#767676", WHITE) - 4.54) < 0.02);
});

test("text on the accent turns black or white, whichever reads better", () => {
  assert.equal(textOn("#2563eb"), WHITE, "blue takes white");
  assert.equal(textOn("#0f172a"), WHITE, "navy takes white");
  assert.equal(textOn("#facc15"), BLACK, "yellow takes black");
  assert.equal(textOn("#a3e635"), BLACK, "lime takes black");
  assert.equal(textOn("#ffffff"), BLACK);
  // Whatever it picks reaches at least AA-large (3:1) for any mid accent.
  for (const a of ["#ff5e00", "#16a34a", "#db2777", "#7c3aed", "#06b6d4", "#808080"])
    assert.ok(contrast(a, textOn(a)) >= 3, a);
});

test("an accent too light on white is darkened for text and links, and flagged", () => {
  const yellow = "#facc15";
  assert.equal(tooLightOnWhite(yellow), true);
  const ink = inkOnLight(yellow);
  assert.ok(contrast(ink, WHITE) >= 4.5, ink);
  assert.equal(Math.round(hexToHsl(ink).h), Math.round(hexToHsl(yellow).h), "same hue, only darker");
  // A dark accent already reads and is left alone.
  assert.equal(tooLightOnWhite("#1d4ed8"), false);
  assert.equal(inkOnLight("#1d4ed8"), "#1d4ed8");
});

test("dark mode: the derived shade stands off the dark panel, and its ink reads", () => {
  for (const a of ["#0f172a", "#1e3a8a", "#ff5e00", "#facc15", "#7c3aed", "#000000"]) {
    const shade = darkShade(a);
    assert.ok(contrast(shade, DARK_SURFACE) >= 3, `${a} → ${shade}`);
    assert.ok(contrast(shade, textOn(shade)) >= 3, `text on ${shade}`);
    assert.ok(contrast(inkOnDark(shade), DARK_SURFACE) >= 4.5, `ink ${a}`);
  }
  // A navy accent is lifted so it shows at all on near-black.
  assert.ok(hexToHsl(darkShade("#0f172a")).l > hexToHsl("#0f172a").l);
});
