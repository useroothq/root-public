// A teammate's face (GET-1206): their photo when they have one, else a small round character, picked
// by them in Settings → Profile or derived from their user id. Contacts and companies keep initials
// (PersonAvatar); this is only for people with an account.
//
// The characters move a little (GET-1209): they blink, and the bigger ones look around and hop.
// The keyframes are the `ch-*` rules at the end of index.css; the timing comes from motionFor, seeded
// per person, so a column of owners never blinks in step.
import * as React from "react";
import { cn } from "@/lib/utils";
import {
  COLORS, EYE_INK, avatarFor, formatCharacter, motionFor, parseCharacter, resolveAvatar,
  type Character, type Face,
} from "@/lib/characterAvatar";

const HIGHLIGHT = "rgba(255,255,255,0.55)";
const BLUSH = "rgba(255,255,255,0.38)";
const STROKE = { stroke: EYE_INK, strokeWidth: 2.6, strokeLinecap: "round" as const, fill: "none" };

/** The eyes of each face, on a 40×40 round face. Flat, no outlines. These blink and look around. */
function Eyes({ face }: { face: Face }) {
  switch (face) {
    case "dots":
      return <>
        <rect x={12.4} y={14} width={3.6} height={7.4} rx={1.8} fill={EYE_INK} />
        <rect x={24} y={14} width={3.6} height={7.4} rx={1.8} fill={EYE_INK} />
      </>;
    case "tilt":
      return <g transform="rotate(-16 21 19)">
        <rect x={15} y={13.5} width={3.6} height={7.4} rx={1.8} fill={EYE_INK} />
        <rect x={25.4} y={13.5} width={3.6} height={7.4} rx={1.8} fill={EYE_INK} />
      </g>;
    case "wink":
      return <>
        <rect x={12.4} y={14} width={3.6} height={7.4} rx={1.8} fill={EYE_INK} />
        <path d="M23.2 18.6 q3.2 -3.4 6.4 0" {...STROKE} />
      </>;
    case "happy":
      return <>
        <path d="M10.8 19.6 q3.2 -3.8 6.4 0" {...STROKE} />
        <path d="M22.8 19.6 q3.2 -3.8 6.4 0" {...STROKE} />
      </>;
    case "sleepy":
      return <>
        <path d="M11.2 20.4 h6" {...STROKE} />
        <path d="M22.8 20.4 h6" {...STROKE} />
      </>;
    case "peek":
      return <>
        <circle cx={13} cy={15.6} r={2.5} fill={EYE_INK} />
        <circle cx={22.4} cy={15.6} r={2.5} fill={EYE_INK} />
      </>;
    case "wide":
      return <>
        <circle cx={14} cy={19} r={3.8} fill={EYE_INK} />
        <circle cx={26} cy={19} r={3.8} fill={EYE_INK} />
        <circle cx={15.3} cy={17.6} r={1.2} fill="#fff" />
        <circle cx={27.3} cy={17.6} r={1.2} fill="#fff" />
      </>;
    case "glance":
      return <>
        <circle cx={17.4} cy={22} r={3.3} fill={EYE_INK} />
        <circle cx={27.4} cy={22.6} r={2.1} fill={EYE_INK} />
      </>;
  }
}

/** What stays put while the eyes move: cheeks and the odd accent dot. */
function Extras({ face }: { face: Face }) {
  if (face === "happy") return <>
    <ellipse cx={11} cy={25.4} rx={2.8} ry={1.7} fill={BLUSH} />
    <ellipse cx={29} cy={25.4} rx={2.8} ry={1.7} fill={BLUSH} />
  </>;
  if (face === "sleepy") return <circle cx={30.5} cy={9.5} r={1.7} fill={HIGHLIGHT} />;
  return null;
}

/**
 * Just the character: the round face in its color with its eyes. `seed` sets its motion's timing
 * (the person's id, so each one moves on its own beat); `still` turns the motion off.
 */
export function CharacterFace({ character, size = 18, className, title, seed, still = false }: {
  character: Character; size?: number; className?: string; title?: string; seed?: string | null; still?: boolean;
}) {
  const m = motionFor(seed ?? formatCharacter(character), size);
  const full = !still && m.mode === "full";
  const vars = still ? undefined : ({
    "--ch-blink-dur": `${m.blinkDur}s`, "--ch-blink-delay": `${m.blinkDelay}s`,
    "--ch-look-dur": `${m.lookDur}s`, "--ch-look-delay": `${m.lookDelay}s`,
    "--ch-hop-dur": `${m.hopDur}s`, "--ch-hop-delay": `${m.hopDelay}s`, "--ch-hop": `${m.hop}px`,
  } as React.CSSProperties);
  return (
    <svg
      viewBox="0 0 40 40"
      width={size}
      height={size}
      role={title ? "img" : undefined}
      aria-hidden={title ? undefined : true}
      aria-label={title}
      style={vars}
      className={cn("shrink-0 rounded-full", full && "ch-hop", className)}
    >
      <circle cx={20} cy={20} r={20} fill={COLORS[character.color]} />
      <Extras face={character.face} />
      <g className={full ? "ch-look" : undefined}>
        <g className={still ? undefined : "ch-blink"}>
          <Eyes face={character.face} />
        </g>
      </g>
    </svg>
  );
}

/** A character from a stored value ("character:wink-teal") or, failing that, from a seed. */
export function CharacterAvatar({ seed, value, size = 18, ring = false, className, title, still }: {
  seed?: string | null; value?: string | null; size?: number; ring?: boolean; className?: string; title?: string; still?: boolean;
}) {
  const character = parseCharacter(value) ?? avatarFor(seed);
  return (
    <CharacterFace
      character={character}
      size={size}
      title={title}
      seed={seed}
      still={still}
      className={cn(ring && "shadow-[0_0_0_2px_hsl(var(--card))]", className)}
    />
  );
}

/**
 * One of our people: their photo, the character they picked, or their default character. `src` is
 * whatever the users table holds in `profile_picture_url`; `id` (or `email`) seeds the default. A
 * generic placeholder (Clerk's default silhouette) counts as no photo, and a photo that fails to
 * load shows the character instead of a broken image.
 */
export function UserAvatar({ id, email, name, src, size = 18, ring = false, className, still }: {
  id?: string | null; email?: string | null; name?: string | null; src?: string | null;
  size?: number; ring?: boolean; className?: string; still?: boolean;
}) {
  const seed = id || email || name || "";
  const resolved = resolveAvatar(src, seed);
  const [broken, setBroken] = React.useState<string | null>(null);
  if (resolved.kind === "photo" && broken !== resolved.src) {
    return (
      <img
        src={resolved.src}
        alt=""
        aria-hidden
        onError={() => setBroken(resolved.src)}
        style={{ width: size, height: size }}
        className={cn("shrink-0 rounded-full object-cover", ring && "shadow-[0_0_0_2px_hsl(var(--card))]", className)}
      />
    );
  }
  const character = resolved.kind === "character" ? resolved : avatarFor(seed);
  return (
    <CharacterFace
      character={{ face: character.face, color: character.color }}
      size={size}
      seed={seed}
      still={still}
      className={cn(ring && "shadow-[0_0_0_2px_hsl(var(--card))]", className)}
    />
  );
}
