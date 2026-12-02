// Where a fact was said (GET-1147): the lines of the call or thread its quote came from, found in
// code, never by the model. The record keeps pointers; the words around the quote are read from
// the source only when someone opens it. A quote that spans a line break is found across up to four
// lines; one that appears twice takes the first. Pure.

const norm = (s) => String(s ?? '').toLowerCase().replace(/[“”"'’`]/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
// "Dana Whitfield: …", "[00:12:03] Dana: …", "**Dana**: …"
const SPEAKER = /^\s*(?:\[[^\]]{1,20}\]\s*)?(?:\*\*)?([^:\n*\[\]]{1,60}?)(?:\*\*)?\s*:\s+\S/;

/** The speaker label a transcript line opens with, or null. */
export function speakerOf(line) {
  const m = SPEAKER.exec(String(line ?? ''));
  return m ? m[1].trim() : null;
}

/**
 * The lines `quote` sits on in `text`: { line_from, line_to } (1-based), the speaker (the label on
 * its first line, else the nearest one above), and `around` lines either side, each { n, text, hit }.
 * Null when the quote isn't there.
 */
export function locateQuote(text, quote, { around = 2, span = 4 } = {}) {
  const want = norm(quote);
  if (!want || want.length < 4) return null;
  const lines = String(text ?? '').split('\n');
  const flat = lines.map(norm);
  // The tightest stretch first (one line, then two…), then the earliest: a wider window starting
  // above the quote would also contain it.
  for (let k = 0; k < span; k++) {
    for (let i = 0; i + k < lines.length; i++) {
      if (!flat.slice(i, i + k + 1).join(' ').includes(want)) continue;
      let speaker = null;
      for (let j = i; j >= 0 && j >= i - 40; j--) { speaker = speakerOf(lines[j]); if (speaker) break; }
      const from = Math.max(0, i - around), to = Math.min(lines.length - 1, i + k + around);
      return {
        line_from: i + 1, line_to: i + k + 1, speaker,
        around: lines.slice(from, to + 1).map((t, x) => ({ n: from + x + 1, text: t, hit: from + x >= i && from + x <= i + k })),
      };
    }
  }
  return null;
}
