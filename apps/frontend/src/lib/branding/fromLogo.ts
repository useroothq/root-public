// "From logo" (GET-1231): the dominant non-neutral colour in a logo, picked in the browser.
// `dominantColor` is pure (RGBA bytes in, hex out) and pinned by brandingFromLogo.test.ts;
// `colorFromImage` is the thin browser wrapper that draws the image to a canvas.

import { rgbToHex, rgbToHsl } from "./color.ts";

/**
 * The most common colourful hue in RGBA pixel data, as the average of the pixels in that hue.
 * Transparent pixels, greys, near-whites and near-blacks are ignored, since a logo's background
 * and its type are rarely its brand colour. Null when nothing colourful is there.
 */
export function dominantColor(rgba: ArrayLike<number>): string | null {
  const BINS = 36;
  const bins = Array.from({ length: BINS }, () => ({ w: 0, r: 0, g: 0, b: 0 }));
  let seen = 0, kept = 0;
  for (let i = 0; i + 3 < rgba.length; i += 4) {
    const r = rgba[i], g = rgba[i + 1], b = rgba[i + 2], a = rgba[i + 3];
    if (a < 128) continue;
    seen++;
    const { h, s, l } = rgbToHsl({ r, g, b });
    if (s < 25 || l < 12 || l > 92) continue;
    kept++;
    const w = s / 100;
    const bin = bins[Math.floor(h / (360 / BINS)) % BINS];
    bin.w += w; bin.r += r * w; bin.g += g * w; bin.b += b * w;
  }
  if (!seen || kept / seen < 0.02) return null;
  const top = bins.reduce((best, x) => (x.w > best.w ? x : best));
  if (!top.w) return null;
  return rgbToHex({ r: top.r / top.w, g: top.g / top.w, b: top.b / top.w });
}

/** Load an image (same origin, a data URL, or a CORS-enabled URL) and read its dominant colour. */
export async function colorFromImage(src: string): Promise<string | null> {
  const img = new Image();
  img.crossOrigin = "anonymous";
  img.decoding = "async";
  await new Promise<void>((resolve, reject) => {
    img.onload = () => resolve();
    img.onerror = () => reject(new Error("image_failed"));
    img.src = src;
  });
  const size = 64;
  const canvas = document.createElement("canvas");
  canvas.width = size; canvas.height = size;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  ctx.drawImage(img, 0, 0, size, size);
  return dominantColor(ctx.getImageData(0, 0, size, size).data);
}
