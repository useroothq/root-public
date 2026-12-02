// "From logo" (GET-1231): the dominant non-neutral colour of a logo, on fixture pixel data.
//
// Run: node --test apps/frontend/tests/brandingFromLogo.test.ts

import { test } from "node:test";
import assert from "node:assert/strict";
import { dominantColor } from "../src/lib/branding/fromLogo.ts";
import { hexToHsl } from "../src/lib/branding/color.ts";

// A 64×64 fixture: `parts` of [r, g, b, a, count] laid out as RGBA bytes.
function image(parts: [number, number, number, number, number][]): Uint8ClampedArray {
  const total = parts.reduce((n, p) => n + p[4], 0);
  const out = new Uint8ClampedArray(total * 4);
  let i = 0;
  for (const [r, g, b, a, n] of parts) for (let k = 0; k < n; k++) { out.set([r, g, b, a], i); i += 4; }
  return out;
}

test("a logo on white with black type: the brand colour wins, not the background or the text", () => {
  const px = image([
    [255, 255, 255, 255, 2600], // white background
    [17, 17, 17, 255, 900],     // black wordmark
    [37, 99, 235, 255, 500],    // the blue mark
    [128, 128, 128, 255, 96],   // grey anti-aliasing
  ]);
  assert.equal(dominantColor(px), "#2563eb");
});

test("transparent pixels count for nothing", () => {
  const px = image([[255, 0, 0, 0, 3000], [22, 163, 74, 255, 400]]);
  assert.equal(dominantColor(px), "#16a34a");
});

test("two colours: the bigger one, averaged within its hue", () => {
  const px = image([[255, 94, 0, 255, 700], [250, 100, 10, 255, 300], [124, 58, 237, 255, 200]]);
  const got = dominantColor(px)!;
  assert.ok(Math.abs(hexToHsl(got).h - 23) < 3, got);
});

test("a grey-only logo has no accent to offer", () => {
  assert.equal(dominantColor(image([[255, 255, 255, 255, 3000], [20, 20, 20, 255, 1000], [140, 140, 140, 255, 96]])), null);
  assert.equal(dominantColor(new Uint8ClampedArray(0)), null);
});
