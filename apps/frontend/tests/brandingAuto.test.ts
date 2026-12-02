// Branding a new workspace from its logo (GET-1232): fill only what nobody set, run once, take no
// colour from a neutral or tiny logo, and show the notice until the admin answers it.
//
// Run: node --test apps/frontend/tests/brandingAuto.test.ts

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  accentFromPixels, autoBranding, brandingMeta, fillUnset, keepAuto, showAutoNotice, storedBranding, undoAuto, MIN_COLOR_PX,
} from "../src/lib/branding/auto.ts";

const ICON = "data:image/png;base64,AAAA";
const NOW = "2026-11-09T10:00:00.000Z";

function pixels(rgb: [number, number, number], n = 64 * 64): Uint8ClampedArray {
  const out = new Uint8ClampedArray(n * 4);
  for (let i = 0; i < n; i++) out.set([...rgb, 255], i * 4);
  return out;
}

test("a fresh workspace gets the icon, the accent and the browser tab, and is marked", () => {
  assert.deepEqual(autoBranding({}, { icon: ICON, accent: "#2563eb" }, NOW), {
    icon: ICON, accent: "#2563eb", browser_tab: true, auto: true, auto_at: NOW,
  });
});

test("never overwrites what an admin set; corners, sidebar and font stay as they are", () => {
  const stored = { icon: "https://example.com/mine.png", accent: "#16a34a", sidebar: "dark", corners: "round", font: "inter" };
  const out = autoBranding(stored, { icon: ICON, accent: "#2563eb" }, NOW)!;
  assert.equal(out.icon, "https://example.com/mine.png");
  assert.equal(out.accent, "#16a34a");
  assert.equal(out.sidebar, "dark");
  assert.equal(out.corners, "round");
  assert.equal(out.font, "inter");
  assert.equal(out.browser_tab, true);
  assert.deepEqual(fillUnset({}, { icon: ICON }), { icon: ICON, browser_tab: true });
});

test("runs once: a workspace with auto_at is left alone, even after an Undo or a reset", () => {
  assert.equal(autoBranding({ auto_at: NOW }, { icon: ICON, accent: "#2563eb" }, NOW), null);
  assert.equal(autoBranding(undoAuto({ icon: ICON, auto: true, auto_at: NOW }), { icon: ICON }, NOW), null);
});

test("no logo found: nothing runs", () => {
  assert.equal(autoBranding({}, { icon: null, accent: null }, NOW), null);
});

test("nothing left to fill: marked as run, and no notice", () => {
  const out = autoBranding({ icon: ICON, accent: "#16a34a", browser_tab: true }, { icon: ICON, accent: "#2563eb" }, NOW)!;
  assert.equal(out.auto, undefined);
  assert.equal(out.auto_at, NOW);
  assert.equal(showAutoNotice(out, true), false);
});

test("a black, white or grey logo gives no accent; the icon is still used", () => {
  for (const rgb of [[0, 0, 0], [255, 255, 255], [128, 128, 128], [40, 40, 44]] as [number, number, number][]) {
    assert.equal(accentFromPixels(pixels(rgb), 128, 128), null, `rgb(${rgb})`);
  }
  const out = autoBranding({}, { icon: ICON, accent: accentFromPixels(pixels([20, 20, 20]), 128, 128) }, NOW)!;
  assert.equal(out.icon, ICON);
  assert.equal(out.accent, undefined);
});

test("a tiny or blurry icon gives no colour, a big enough colourful one does", () => {
  assert.equal(accentFromPixels(pixels([37, 99, 235]), 16, 16), null);
  assert.equal(accentFromPixels(pixels([37, 99, 235]), MIN_COLOR_PX - 1, 128), null);
  assert.equal(accentFromPixels(pixels([37, 99, 235]), 128, 128), "#2563eb");
});

test("the notice shows to admins once, until Keep, Change or Undo", () => {
  const ran = autoBranding({}, { icon: ICON, accent: "#2563eb" }, NOW)!;
  assert.equal(showAutoNotice(ran, true), true);
  assert.equal(showAutoNotice(ran, false), false);
  const kept = keepAuto(ran);
  assert.equal(showAutoNotice(kept, true), false);
  assert.equal(kept.accent, "#2563eb");
  const undone = undoAuto(ran);
  assert.deepEqual(undone, { auto_at: NOW, auto_seen: true });
  assert.equal(showAutoNotice(undone, true), false);
});

test("the marks survive a normal save, and junk marks are dropped", () => {
  assert.deepEqual(storedBranding({ accent: "#2563eb" }, { auto: true, auto_at: NOW, auto_seen: true }),
    { accent: "#2563eb", auto: true, auto_at: NOW, auto_seen: true });
  assert.deepEqual(brandingMeta({ auto: "yes", auto_at: 5, auto_seen: 1 }), {});
});
