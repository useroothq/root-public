/**
 * Names as they are spoken (GET-1152): one compare shape and one sound-alike key.
 *
 * A transcript writes what it heard. "Thea" comes back as "Tia", "Katrin" as "Catrin", a company's
 * name with or without its "Ltd". Resolution needs two cheap keys per name, computed in code and
 * stored on every alias row so a lookup is an equality test:
 *
 *   normalizeName  case, accents, punctuation and a company's legal suffix gone. "Fernpoint, Inc."
 *                  and "fernpoint" are the same name.
 *   soundKey       a small phonetic key, one code per word, in the spirit of Metaphone. Written
 *                  here rather than pulled in as a package: it is forty lines, it has to agree
 *                  between the writer and the reader forever, and a key that changes under a
 *                  dependency bump silently orphans every stored alias.
 *
 * The key is deliberately coarse: it only ever proposes a candidate. Nothing links on a sound-alike
 * alone; the judge and the tier rules decide (see resolve.ts).
 */

const LEGAL_SUFFIX = /\b(incorporated|inc|llc|l\.l\.c|ltd|limited|gmbh|ag|sa|sas|bv|plc|co|corp|corporation|company|oy|ab|as|srl|pty)\.?$/;

/** Strip accents: "Zoë" → "Zoe". */
function deaccent(s: string): string {
  return s.normalize('NFKD').replace(/[̀-ͯ]/g, '');
}

/** The compare shape of a spoken or written name. */
export function normalizeName(raw: string | null | undefined, kind: 'person' | 'company' = 'person'): string {
  let s = deaccent(String(raw ?? '')).toLowerCase()
    .replace(/[‘’ʼ']/g, '')
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (kind === 'company') {
    // "the Fernpoint team" names Fernpoint; a legal suffix is not part of how anyone says it.
    s = s.replace(/^the /, '').replace(/ (team|people|folks|guys)$/, '');
    for (let i = 0; i < 2; i++) s = s.replace(LEGAL_SUFFIX, '').trim();
  }
  return s;
}

/** One word's sound code. Letters only; '' for nothing usable. */
export function wordSoundKey(word: string): string {
  let w = deaccent(String(word ?? '')).toLowerCase().replace(/[^a-z]/g, '');
  if (!w) return '';
  // Silent or alternate openings.
  w = w.replace(/^(kn|gn|pn|wr)/, (m) => m[1]).replace(/^x/, 's').replace(/^wh/, 'w');
  // Digraphs first, then single letters.
  w = w
    .replace(/ph/g, 'f')
    .replace(/th/g, 't')
    .replace(/sch/g, 'sk')
    .replace(/sh/g, 'x')
    .replace(/ch/g, 'x')
    .replace(/ck/g, 'k')
    .replace(/gh(?=[^aeiou]|$)/g, '')
    .replace(/c(?=[eiy])/g, 's')
    .replace(/c/g, 'k')
    .replace(/q/g, 'k')
    .replace(/z/g, 's')
    .replace(/dg(?=[eiy])/g, 'j')
    .replace(/v/g, 'f')
    .replace(/d/g, 't')
    .replace(/b/g, 'p')
    .replace(/g(?=[eiy])/g, 'j')
    .replace(/g/g, 'k');
  const first = /^[aeiou]/.test(w) ? 'a' : w[0];
  // After the first sound: drop vowels and the half-vowels that rarely change a name, then
  // collapse doubled letters ("Alistair"/"Alastair", "Nell"/"Nel").
  const rest = w.slice(1).replace(/[aeiouyhw]/g, '');
  let out = first;
  for (const ch of rest) if (out[out.length - 1] !== ch) out += ch;
  return out;
}

/** The sound-alike key of a whole name: each word's code, joined by a space. */
export function soundKey(raw: string | null | undefined, kind: 'person' | 'company' = 'person'): string {
  return normalizeName(raw, kind).split(' ').map(wordSoundKey).filter(Boolean).join(' ');
}

/**
 * Damerau-Levenshtein, for "is this our own name, misheard". Same reasoning as entities.ts's
 * near-miss: a swap is one edit.
 */
export function editDistance(a: string, b: string): number {
  const m = a.length, n = b.length;
  if (!m) return n;
  if (!n) return m;
  let prev2: number[] = [];
  let prev: number[] = Array.from({ length: n + 1 }, (_, j) => j);
  let cur: number[] = new Array(n + 1);
  for (let i = 1; i <= m; i++) {
    cur[0] = i;
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) cur[j] = Math.min(cur[j], prev2[j - 2] + 1);
    }
    prev2 = prev; prev = cur; cur = new Array(n + 1);
  }
  return prev[n];
}

/** Letters a spelling variant must share at the start: "Kat" in "Kathryn" and "Katrin". */
export const VARIANT_PREFIX = 3;
/** Edits a spelling variant may be off by: "Aleks" for "Alex". */
export const VARIANT_MAX_EDITS = 2;
/** A spoken company name this long or longer may be the start of a domain label ("Saltmere"). */
export const LABEL_PREFIX_MIN = 4;

/** The search prefix of one spoken word: its first three letters, or all of a two-letter word. */
export function variantPrefix(word: string): string {
  const w = normalizeName(word).replace(/ /g, '');
  return w.length >= 2 ? w.slice(0, VARIANT_PREFIX) : '';
}

/**
 * Two single words that are one name spelled or heard two ways (GET-1152): the same first three
 * letters, and the same sound key or within two edits. "Kathryn"/"Katrin", "Aleks"/"Alex",
 * "Kathryn"/"Katrin". Like the sound key, it only ever proposes a candidate.
 */
export function nameVariant(a: string, b: string): boolean {
  const x = normalizeName(a).replace(/ /g, ''), y = normalizeName(b).replace(/ /g, '');
  if (x.length < VARIANT_PREFIX || y.length < VARIANT_PREFIX) return false;
  if (x.slice(0, VARIANT_PREFIX) !== y.slice(0, VARIANT_PREFIX)) return false;
  if (x === y) return true;
  if (wordSoundKey(x) === wordSoundKey(y)) return true;
  return Math.abs(x.length - y.length) <= VARIANT_MAX_EDITS && editDistance(x, y) <= VARIANT_MAX_EDITS;
}

/**
 * Does a spoken company name match a domain label (GET-1152)? The label itself ("Fernway" for
 * fernway.io) is 'exact'; its start ("Saltmere" for saltmerecap.co.uk) or a spelling variant of it
 * is 'variant', a weak match. Null for neither.
 */
export function labelMatch(spoken: string, label: string | null | undefined): 'exact' | 'variant' | null {
  const n = normalizeName(spoken, 'company').replace(/ /g, '');
  const l = String(label ?? '').toLowerCase();
  if (!n || !l) return null;
  if (n === l) return 'exact';
  if (n.length >= LABEL_PREFIX_MIN && l.startsWith(n)) return 'variant';
  return nameVariant(n, l) ? 'variant' : null;
}

/**
 * Is this spoken name one of our own names, or a mishearing of one? Our product misheard is the
 * commonest false account in real transcripts. Exact; within one edit for a name of five letters
 * or more (two at ten or more); one edit more when it also sounds alike. A short name gets no
 * slack. Mishearings further off than that ("Openings" for "Root") have to be listed: they are
 * the aliases stored on the workspace record (see apps/worker/src/memory/meetingMentions.mjs).
 */
export function isOwnName(spoken: string, ownNames: string[]): boolean {
  const n = normalizeName(spoken, 'company');
  if (!n) return false;
  const k = soundKey(spoken, 'company');
  const compact = n.replace(/ /g, '');
  for (const own of ownNames) {
    const o = normalizeName(own, 'company');
    if (!o) continue;
    if (o === n) return true;
    const oc = o.replace(/ /g, '');
    const budget = oc.length >= 10 ? 2 : oc.length >= 5 ? 1 : 0;
    if (!budget) continue;
    const d = Math.abs(oc.length - compact.length) <= budget + 1 ? editDistance(oc, compact) : Infinity;
    if (d <= budget) return true;
    // A sound-alike gets one more edit: "Loomen" for "Lumen". The key alone is too coarse.
    if (k && k === soundKey(own, 'company') && d <= budget + 1) return true;
  }
  return false;
}

/**
 * Is this spoken person one of our own team? Their full name, or their first name said alone. A
 * teammate is "us", never a mention (an internal call is full of them). The cost is a first-name
 * collision with an outside person, which we accept: a missed mention beats a teammate filed as one.
 */
export function isTeamName(spoken: string, teamNames: string[]): boolean {
  const n = normalizeName(spoken);
  if (!n) return false;
  const single = !n.includes(' ');
  for (const t of teamNames) {
    const tn = normalizeName(t);
    if (!tn) continue;
    if (tn === n) return true;
    if (single && tn.split(' ')[0] === n) return true;
  }
  return false;
}
