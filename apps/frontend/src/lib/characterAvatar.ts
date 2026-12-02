// Character avatars (GET-1206): a teammate with no photo gets a small round character instead of a
// grey silhouette or their initials. Eight faces times eight colors, picked from a hash of the
// user's id (email when there is no id), so a person looks the same on every page and every
// device. Someone can also pick one in Settings → Profile; that choice is stored in the users
// table's `profile_picture_url` as "character:<face>-<color>", so no migration is needed.
//
// Pure and alias-free on purpose: the node test runner imports it directly.

import { t } from "../i18n/i18n.ts";

export const FACES = ["dots", "tilt", "wink", "happy", "sleepy", "peek", "wide", "glance"] as const;
export type Face = (typeof FACES)[number];

/** Mid-tone fills that read on a white page and a near-black one, with the same dark eyes. */
export const COLORS = {
  tangerine: "#F5873B",
  teal: "#26B5A6",
  blue: "#4B8DF0",
  purple: "#9071F0",
  pink: "#F28DB8",
  green: "#6CC25A",
  yellow: "#F2BE2E",
  coral: "#F0644E",
} as const;
export type ColorName = keyof typeof COLORS;
export const COLOR_NAMES = Object.keys(COLORS) as ColorName[];

/** Each face's name, shown in the picker and next to your avatar (GET-1209). Our own names. */
export const FACE_NAMES: Record<Face, string> = {
  dots: "Pip",
  tilt: "Tilly",
  wink: "Wren",
  happy: "Sunny",
  sleepy: "Dozy",
  peek: "Kip",
  wide: "Ollie",
  glance: "Juno",
};

export function faceName(face: Face): string {
  return FACE_NAMES[face];
}
export function colorLabel(color: ColorName): string {
  // The face names are our own names and stay; the colour is a word, so it follows the language.
  return t(`logs.components.colors.${color}`);
}
/** "Pip · Purple". */
export function characterLabel(c: Character): string {
  return `${faceName(c.face)} · ${colorLabel(c.color)}`;
}

/** The eyes, on every color. */
export const EYE_INK = "#17181C";

export interface Character {
  face: Face;
  color: ColorName;
}

export const CHARACTER_PREFIX = "character:";

/** FNV-1a with a final mix, so short and similar ids still spread across the set. */
function hash(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619) >>> 0;
  h ^= h >>> 13;
  h = Math.imul(h, 0x5bd1e995) >>> 0;
  h ^= h >>> 15;
  return h >>> 0;
}

/** A person's default character, from their user id (or email). Same seed, same character. */
export function avatarFor(seed: string | null | undefined): Character {
  const h = hash(String(seed ?? "").trim().toLowerCase());
  return { face: FACES[h % FACES.length], color: COLOR_NAMES[(h >>> 8) % COLOR_NAMES.length] };
}

export function isFace(v: unknown): v is Face {
  return typeof v === "string" && (FACES as readonly string[]).includes(v);
}
export function isColorName(v: unknown): v is ColorName {
  return typeof v === "string" && Object.prototype.hasOwnProperty.call(COLORS, v);
}

/** "character:wink-teal". */
export function formatCharacter(c: Character): string {
  return `${CHARACTER_PREFIX}${c.face}-${c.color}`;
}

/** True for any stored value that means "a character", valid or not, so it is never drawn as an <img>. */
export function isCharacterValue(v: string | null | undefined): boolean {
  return typeof v === "string" && v.trim().toLowerCase().startsWith(CHARACTER_PREFIX);
}

/** The character a stored value names, or null when it names none (a photo, empty, or garbled). */
export function parseCharacter(v: string | null | undefined): Character | null {
  if (!isCharacterValue(v)) return null;
  const body = String(v).trim().slice(CHARACTER_PREFIX.length).toLowerCase();
  const dash = body.indexOf("-");
  if (dash < 0) return null;
  const face = body.slice(0, dash);
  const color = body.slice(dash + 1);
  return isFace(face) && isColorName(color) ? { face, color } : null;
}

/** base64url (or plain base64) to text, or null when it isn't. */
function decodeBase64(s: string): string | null {
  try {
    const b64 = s.replace(/-/g, "+").replace(/_/g, "/");
    const padded = b64 + "=".repeat((4 - (b64.length % 4)) % 4);
    const fn = (globalThis as { atob?: (v: string) => string }).atob;
    return fn ? fn(padded) : null;
  } catch {
    return null;
  }
}

/**
 * A picture that only looks like a photo (GET-1209): Clerk gives everyone without a photo a
 * default image (img.clerk.com/<base64 JSON with "type":"default">, a grey or purple silhouette),
 * and Gravatar's all zero hash is its blank. Those count as no photo, so the character shows.
 */
export function isGenericAvatarUrl(v: string | null | undefined): boolean {
  if (typeof v !== "string" || !v.trim()) return false;
  let url: URL;
  try { url = new URL(v.trim()); } catch { return false; }
  const host = url.hostname.toLowerCase();
  if (host === "img.clerk.com" || host === "images.clerk.dev") {
    const segment = url.pathname.split("/").filter(Boolean).pop() ?? "";
    const text = decodeBase64(segment);
    if (!text) return false;
    try {
      const j = JSON.parse(text) as { type?: unknown };
      return j?.type === "default";
    } catch {
      return /"type"\s*:\s*"default"/.test(text);
    }
  }
  if (host.endsWith("gravatar.com") && /\/avatar\/0{32}\b/.test(url.pathname)) return true;
  return false;
}

/** True for a real photo: not empty, not a character, not a generic placeholder. */
export function isRealPhoto(v: string | null | undefined): boolean {
  return typeof v === "string" && !!v.trim() && !isCharacterValue(v) && !isGenericAvatarUrl(v);
}

export type ResolvedAvatar =
  | { kind: "photo"; src: string }
  | ({ kind: "character"; chosen: boolean } & Character);

/**
 * What to draw for a person: their photo when the stored value is one, the character they picked
 * when it names one, else the default character for `seed`. A garbled "character:" value falls
 * back to the default rather than a broken image.
 */
export function resolveAvatar(stored: string | null | undefined, seed: string | null | undefined): ResolvedAvatar {
  const v = typeof stored === "string" ? stored.trim() : "";
  const picked = parseCharacter(v);
  if (picked) return { kind: "character", chosen: true, ...picked };
  if (v && !isCharacterValue(v) && !isGenericAvatarUrl(v)) return { kind: "photo", src: v };
  return { kind: "character", chosen: false, ...avatarFor(seed) };
}

/** Every face and color pair, for the picker. */
export function allCharacters(): Character[] {
  return FACES.flatMap((face) => COLOR_NAMES.map((color) => ({ face, color })));
}

/** A different character from `current`, for Shuffle; `rand` is injectable for tests. */
export function shuffleCharacter(current: Character | null, rand: () => number = Math.random): Character {
  for (let i = 0; i < 8; i++) {
    const next: Character = {
      face: FACES[Math.floor(rand() * FACES.length) % FACES.length],
      color: COLOR_NAMES[Math.floor(rand() * COLOR_NAMES.length) % COLOR_NAMES.length],
    };
    if (!current || next.face !== current.face || next.color !== current.color) return next;
  }
  // A stuck random source: step to the next face so Shuffle always changes something.
  const at = current ? FACES.indexOf(current.face) : 0;
  return { face: FACES[(at + 1) % FACES.length], color: current?.color ?? COLOR_NAMES[0] };
}

/**
 * How a character moves (GET-1209), from its seed so a list of owners never moves in step.
 * Small ones (24px and under, table rows) only blink now and then. Bigger ones also look around
 * and hop a little. Durations are seconds; delays are negative, so each starts mid cycle.
 */
export interface CharacterMotion {
  mode: "blink" | "full";
  blinkDur: number;
  blinkDelay: number;
  lookDur: number;
  lookDelay: number;
  hopDur: number;
  hopDelay: number;
  /** How far it hops, in CSS px (negative is up). 0 when it doesn't. */
  hop: number;
}

export function motionFor(seed: string | null | undefined, size: number): CharacterMotion {
  const h = hash(`motion:${String(seed ?? "").trim().toLowerCase()}`);
  const frac = (shift: number) => ((h >>> shift) & 0xff) / 255;
  const small = size <= 24;
  const blinkDur = round1(small ? 7 + frac(0) * 5 : 4.5 + frac(0) * 3);
  const lookDur = round1(9 + frac(8) * 6);
  const hopDur = round1(8 + frac(16) * 6);
  return {
    mode: small ? "blink" : "full",
    blinkDur,
    blinkDelay: -round1(frac(4) * blinkDur),
    lookDur,
    lookDelay: -round1(frac(12) * lookDur),
    hopDur,
    hopDelay: -round1(frac(20) * hopDur),
    hop: small ? 0 : size >= 48 ? -2.5 : -1.5,
  };
}

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}
