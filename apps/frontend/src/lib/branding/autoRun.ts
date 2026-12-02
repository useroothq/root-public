// The browser side of auto-branding (GET-1232): fetch the website logo through the API's image
// proxy, read its colour on a canvas, and save through the branding PUT. The rules are in auto.ts.

import { accentFromPixels, MIN_COLOR_PX, type StoredBranding } from "./auto.ts";

const readAsDataUrl = (blob: Blob) => new Promise<string>((resolve, reject) => {
  const r = new FileReader();
  r.onload = () => resolve(String(r.result));
  r.onerror = () => reject(r.error);
  r.readAsDataURL(blob);
});

function loadImage(src: string, crossOrigin = false): Promise<HTMLImageElement> {
  const img = new Image();
  if (crossOrigin) img.crossOrigin = "anonymous";
  img.decoding = "async";
  return new Promise((resolve, reject) => {
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("image_failed"));
    img.src = src;
  });
}

/** An image as a small data URL: SVG kept as is, anything else redrawn to fit `max` px as PNG (never scaled up). */
export async function toDataUrl(file: Blob, max: number): Promise<string> {
  if (file.type === "image/svg+xml") return readAsDataUrl(file);
  const url = URL.createObjectURL(file);
  try {
    const img = await loadImage(url);
    const scale = Math.min(1, max / Math.max(img.naturalWidth || max, img.naturalHeight || max));
    const w = Math.max(1, Math.round((img.naturalWidth || max) * scale));
    const h = Math.max(1, Math.round((img.naturalHeight || max) * scale));
    const canvas = document.createElement("canvas");
    canvas.width = w; canvas.height = h;
    canvas.getContext("2d")!.drawImage(img, 0, 0, w, h);
    return canvas.toDataURL("image/png");
  } finally { URL.revokeObjectURL(url); }
}

/** The site logo (a favicon URL) copied in as a data URL through the API's image proxy. Null when it can't be fetched or is too big. */
export async function websiteLogo(apiUrl: string, logoUrl: string, max = 256, maxChars = 200_000): Promise<string | null> {
  const r = await fetch(`${apiUrl}/api/img?url=${encodeURIComponent(logoUrl)}`);
  if (!r.ok) return null;
  const data = await toDataUrl(await r.blob(), max);
  return data.length > maxChars ? null : data;
}

/** A logo's accent: none from a tiny or blurry image, or from one that is only black, white and grey. */
export async function accentFromLogo(src: string): Promise<string | null> {
  const img = await loadImage(src, true);
  const w = img.naturalWidth || 0, h = img.naturalHeight || 0;
  if (Math.min(w, h) < MIN_COLOR_PX) return null;
  const size = 64;
  const canvas = document.createElement("canvas");
  canvas.width = size; canvas.height = size;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  ctx.drawImage(img, 0, 0, size, size);
  return accentFromPixels(ctx.getImageData(0, 0, size, size).data, w, h);
}

/** PUT the whole branding. The saved value, or null when the server refused it. */
export async function putBranding(apiUrl: string, token: string, workspaceId: string, branding: StoredBranding): Promise<StoredBranding | null> {
  const res = await fetch(`${apiUrl}/api/workspaces/${workspaceId}/branding`, {
    method: "PUT",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: JSON.stringify({ branding }),
  });
  if (!res.ok) return null;
  const body = await res.json().catch(() => ({}));
  return (body?.branding ?? branding) as StoredBranding;
}
