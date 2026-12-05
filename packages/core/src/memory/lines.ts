/**
 * Where in a transcript a quote was said (GET-1152).
 *
 * `groundQuote` (apps/worker/src/noema/grounding.mjs) answers "was this said"; it threw the match
 * position away. Memory keeps it: the line range and the speaker label of the turn, so a Memory row
 * reads "lines 41–44" and opens there. Lines are 1-based lines of the transcript text exactly as it
 * was handed to the summary (`Name: text` per turn), not of the meeting-notes document, which puts
 * a recap above the transcript.
 *
 * The compare shape is grounding.mjs's normalizeForMatch, copied because core cannot import the
 * worker. Keep the two identical.
 */

/** Same as grounding.mjs normalizeForMatch. */
export function matchShape(s: string | null | undefined): string {
  return String(s ?? '')
    .toLowerCase()
    .replace(/[‘’ʼ′]/g, "'")
    .replace(/[“”″]/g, '"')
    .replace(/[‐-―−]/g, '-')
    .replace(/[ ​-‍﻿]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Same bounds as grounding.mjs: shorter matches anything, longer is a paraphrase. */
export const MIN_QUOTE = 12;
export const MAX_QUOTE = 400;
/** A quote may run over a few turns' line breaks, never more. */
const MAX_SPAN_LINES = 4;

const LABEL = /^([A-Za-zÀ-ÿ0-9' .-]{2,60}):\s/;
/** Labels a notetaker writes when it does not know who spoke. */
// "Speaker 2", "Speaker B", "Participant 3", "Unknown speaker", "Them", "Me", a lone letter (GET-1808).
const GENERIC_LABEL = /^((speaker|participant|guest|caller|attendee|user|person|voice|unknown)( speaker)?(\s*[a-z0-9]{1,3})?|unknown speaker|them|us|me|you|host|other|others|someone|everyone|[a-z]|\d+)$/i;

export interface QuoteLocation {
  /** The quote when it is verbatim in the transcript, else null. */
  quote: string | null;
  lineStart: number | null;
  lineEnd: number | null;
  /** The label of the turn it was said in, or null. */
  speaker: string | null;
  /** Found more than once: the first hit is used, and the place is not certain. */
  ambiguous: boolean;
}

const NOT_FOUND: QuoteLocation = { quote: null, lineStart: null, lineEnd: null, speaker: null, ambiguous: false };

/** The speaker label of the turn that line `idx` (0-based) belongs to. */
function speakerAt(lines: string[], idx: number): string | null {
  for (let i = idx; i >= 0; i--) {
    const m = LABEL.exec(lines[i]);
    if (m) return m[1].trim();
  }
  return null;
}

/** Find a quote in a transcript: its line range and speaker. Pure. */
export function locateMentionQuote(quote: string | null | undefined, transcript: string | null | undefined): QuoteLocation {
  const raw = String(quote ?? '').trim().replace(/^["'“”‘’]+|["'“”‘’]+$/g, '').trim();
  if (raw.length < MIN_QUOTE || raw.length > MAX_QUOTE) return NOT_FOUND;
  const q = matchShape(raw);
  const lines = String(transcript ?? '').split('\n');
  const shaped = lines.map(matchShape);
  // One line first.
  const hits: number[] = [];
  for (let i = 0; i < shaped.length; i++) if (shaped[i].includes(q)) hits.push(i);
  if (hits.length) {
    return { quote: raw, lineStart: hits[0] + 1, lineEnd: hits[0] + 1, speaker: speakerAt(lines, hits[0]), ambiguous: hits.length > 1 };
  }
  // Then across a few line breaks: the shortest window that holds it.
  for (let span = 2; span <= MAX_SPAN_LINES; span++) {
    for (let i = 0; i + span <= shaped.length; i++) {
      const win = shaped.slice(i, i + span).join(' ');
      if (win.includes(q)) return { quote: raw, lineStart: i + 1, lineEnd: i + span, speaker: speakerAt(lines, i), ambiguous: false };
    }
  }
  return NOT_FOUND;
}

/** Does the source text contain these words? The verify step's evidence check. */
export function inSource(text: string | null | undefined, source: string | null | undefined): boolean {
  const t = matchShape(text);
  if (t.length < 3) return false;
  return matchShape(source).includes(t);
}

/**
 * Is the transcript's speaker map trustworthy? Not when one label covers nearly every turn of a call
 * with two or more people on it (diarisation collapsed), and not when there are no labels at all.
 * Then every attribution falls back to "said on this call".
 */
export function speakerMapUncertain(transcript: string | null | undefined, peopleOnCall: number): boolean {
  const counts = new Map<string, number>();
  let turns = 0;
  for (const l of String(transcript ?? '').split('\n')) {
    const m = LABEL.exec(l);
    if (!m) continue;
    turns++;
    const k = m[1].trim().toLowerCase();
    counts.set(k, (counts.get(k) ?? 0) + 1);
  }
  if (!turns) return true;
  if (peopleOnCall < 2 || turns < 6) return false;
  const top = Math.max(...counts.values());
  return top / turns > 0.95;
}

/** A label that names nobody ("Speaker 2", "Them"). */
export function isGenericSpeaker(label: string | null | undefined): boolean {
  return !label || GENERIC_LABEL.test(label.trim());
}
