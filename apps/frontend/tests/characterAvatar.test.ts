// Character avatars (GET-1206): a stable default per person, the stored "character:" value,
// and the fallbacks that keep a garbled value from turning into a broken image.
//
// Run: node --experimental-strip-types --test apps/frontend/tests/characterAvatar.test.ts

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  COLORS, COLOR_NAMES, FACES, FACE_NAMES, allCharacters, avatarFor, characterLabel, colorLabel, faceName,
  formatCharacter, isCharacterValue, isGenericAvatarUrl, isRealPhoto, motionFor, parseCharacter, resolveAvatar,
  shuffleCharacter,
} from "../src/lib/characterAvatar.ts";

test("avatarFor is deterministic and always a known face and color", () => {
  for (const seed of ["u_1", "3f2a9c1e-77aa-4b1e-9c11-0d5f6e7a8b9c", "bennet@example.com", "", "x"]) {
    const a = avatarFor(seed);
    assert.deepEqual(avatarFor(seed), a);
    assert.ok(FACES.includes(a.face));
    assert.ok(COLOR_NAMES.includes(a.color));
  }
});

test("avatarFor ignores case and surrounding space in the seed", () => {
  assert.deepEqual(avatarFor("  Bennet@Example.com "), avatarFor("bennet@example.com"));
});

test("avatarFor handles a missing seed", () => {
  assert.deepEqual(avatarFor(null), avatarFor(""));
  assert.deepEqual(avatarFor(undefined), avatarFor(""));
});

test("avatarFor spreads people across the set", () => {
  const faces = new Set<string>();
  const colors = new Set<string>();
  for (let i = 0; i < 200; i++) {
    const a = avatarFor(`user-${i}`);
    faces.add(a.face);
    colors.add(a.color);
  }
  assert.equal(faces.size, FACES.length);
  assert.equal(colors.size, COLOR_NAMES.length);
});

test("format and parse round-trip every character", () => {
  const all = allCharacters();
  assert.equal(all.length, FACES.length * COLOR_NAMES.length);
  for (const c of all) assert.deepEqual(parseCharacter(formatCharacter(c)), c);
  assert.equal(formatCharacter({ face: "wink", color: "teal" }), "character:wink-teal");
});

test("parseCharacter rejects anything that is not a known character", () => {
  assert.equal(parseCharacter(null), null);
  assert.equal(parseCharacter(""), null);
  assert.equal(parseCharacter("https://cdn.example.com/me.jpg"), null);
  assert.equal(parseCharacter("data:image/jpeg;base64,AAAA"), null);
  assert.equal(parseCharacter("character:"), null);
  assert.equal(parseCharacter("character:wink"), null);
  assert.equal(parseCharacter("character:frown-teal"), null);
  assert.equal(parseCharacter("character:wink-grey"), null);
  assert.deepEqual(parseCharacter(" Character:Wink-Teal "), { face: "wink", color: "teal" });
});

test("resolveAvatar: a photo stays a photo", () => {
  assert.deepEqual(resolveAvatar("https://cdn.example.com/me.jpg", "u1"), { kind: "photo", src: "https://cdn.example.com/me.jpg" });
  assert.equal(resolveAvatar("data:image/jpeg;base64,AAAA", "u1").kind, "photo");
});

test("resolveAvatar: a picked character wins over the default", () => {
  assert.deepEqual(resolveAvatar("character:happy-purple", "u1"), { kind: "character", chosen: true, face: "happy", color: "purple" });
});

test("resolveAvatar: no value or a garbled one falls back to the seed's default, never an image", () => {
  const def = avatarFor("u1");
  for (const v of [null, undefined, "", "   ", "character:nope-nope", "character:"]) {
    assert.deepEqual(resolveAvatar(v, "u1"), { kind: "character", chosen: false, ...def });
  }
  assert.ok(isCharacterValue("character:nope-nope"));
  assert.ok(!isCharacterValue("https://x/y.png"));
});

test("shuffleCharacter always changes something, even with a stuck random source", () => {
  const cur = { face: "dots", color: "tangerine" } as const;
  const stuck = () => 0;
  const next = shuffleCharacter(cur, stuck);
  assert.ok(next.face !== cur.face || next.color !== cur.color);
  const free = shuffleCharacter(null, () => 0.99);
  assert.ok(FACES.includes(free.face) && free.color in COLORS);
});

// GET-1209: names, Clerk's default silhouette, motion.

const CLERK_DEFAULT = "https://img.clerk.com/eyJ0eXBlIjoiZGVmYXVsdCIsImlpZCI6Imluc18yYWJjIiwicmlkIjoidXNlcl8yeHl6IiwiaW5pdGlhbHMiOiJCRyJ9";
const CLERK_PHOTO = "https://img.clerk.com/eyJ0eXBlIjoicHJveHkiLCJzcmMiOiJodHRwczovL2ltYWdlcy5jbGVyay5kZXYvb2F1dGhfZ29vZ2xlL2ltZ18yYWJjIn0";

test("every face has its own short name, and a character reads as name and color", () => {
  const names = FACES.map(faceName);
  assert.equal(new Set(names).size, FACES.length);
  for (const n of names) assert.match(n, /^[A-Z][a-z]{1,5}$/);
  assert.equal(characterLabel({ face: "dots", color: "purple" }), "Pip · Purple");
  assert.equal(colorLabel("tangerine"), "Tangerine");
  assert.equal(FACE_NAMES.happy, "Sunny");
});

test("Clerk's default image is not a photo; a real Clerk photo is", () => {
  assert.ok(isGenericAvatarUrl(CLERK_DEFAULT));
  assert.ok(!isGenericAvatarUrl(CLERK_PHOTO));
  assert.ok(isGenericAvatarUrl("https://www.gravatar.com/avatar/00000000000000000000000000000000?d=mp"));
  for (const v of [null, undefined, "", "not a url", "character:wink-teal", "https://cdn.example.com/me.jpg", "https://img.clerk.com/%%%"]) {
    assert.ok(!isGenericAvatarUrl(v), String(v));
  }
});

test("resolveAvatar: Clerk's default falls back to the person's character", () => {
  assert.deepEqual(resolveAvatar(CLERK_DEFAULT, "u1"), { kind: "character", chosen: false, ...avatarFor("u1") });
  assert.deepEqual(resolveAvatar(CLERK_PHOTO, "u1"), { kind: "photo", src: CLERK_PHOTO });
  assert.ok(!isRealPhoto(CLERK_DEFAULT));
  assert.ok(isRealPhoto(CLERK_PHOTO));
  assert.ok(!isRealPhoto("character:happy-teal"));
  assert.ok(!isRealPhoto(""));
});

test("motion: small ones only blink, bigger ones look and hop; each person on their own beat", () => {
  const small = motionFor("u1", 18);
  assert.equal(small.mode, "blink");
  assert.equal(small.hop, 0);
  const big = motionFor("u1", 60);
  assert.equal(big.mode, "full");
  assert.ok(big.hop < 0 && big.hop >= -3);
  assert.equal(motionFor("u1", 30).hop, -1.5);
  assert.deepEqual(motionFor("u1", 60), big);
  for (const m of [small, big]) {
    assert.ok(m.blinkDur >= 4 && m.blinkDur <= 12);
    assert.ok(m.blinkDelay <= 0 && -m.blinkDelay <= m.blinkDur);
    assert.ok(m.lookDelay <= 0 && -m.lookDelay <= m.lookDur);
    assert.ok(m.hopDelay <= 0 && -m.hopDelay <= m.hopDur);
  }
  // A column of owners does not blink in step.
  const delays = new Set(Array.from({ length: 20 }, (_, i) => motionFor(`user-${i}`, 18).blinkDelay));
  assert.ok(delays.size > 10);
});
