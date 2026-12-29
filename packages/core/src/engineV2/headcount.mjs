// A company's headcount, as a call or an email states it (GET-1838). The reader files a company's
// size as a free-text fact ("About 120 people in Lyon and Turin"); this turns it into a value an
// agent can group by: a whole number, or { min, max } when a range was said.
//
// Two ways in, one shape out: the reader's own `headcount` field on an item (normaliseHeadcount),
// and, when the reader left it out or for facts filed before the field existed, the fact's words
// (parseHeadcount). Only explicit words about the whole company count (GET-1841): one team, seats,
// users, FTE, people hired or let go, people doing something, and a bare "N people" are never a headcount.
//
// Pure: no database, no model.

const MIN_HEADCOUNT = 1;
const MAX_HEADCOUNT = 3_000_000;

const ONES = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17,
  eighteen: 18, nineteen: 19,
};
const TENS = { twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90 };
const WORD = `(?:${[...Object.keys(TENS), ...Object.keys(ONES), 'hundred', 'thousand', 'a', 'and'].join('|')})`;

/** "forty-five" → 45, "a hundred and twenty" → 120, "two thousand" → 2000. Null when not a number. */
function wordsToNumber(words) {
  const parts = String(words).toLowerCase().split(/[\s-]+/).filter(Boolean);
  let total = 0, cur = 0, any = false;
  for (const w of parts) {
    if (w === 'and') continue;
    if (w === 'a') { cur = cur || 1; continue; }
    if (ONES[w] != null) { cur += ONES[w]; any = true; continue; }
    if (TENS[w] != null) { cur += TENS[w]; any = true; continue; }
    if (w === 'hundred') { cur = (cur || 1) * 100; any = true; continue; }
    if (w === 'thousand') { total += (cur || 1) * 1000; cur = 0; any = true; continue; }
    return null;
  }
  return any ? total + cur : null;
}

// Number words in a row become digits, so one set of patterns reads both ("forty people", "40 people").
function digitsForWords(text) {
  return text.replace(new RegExp(`\\b${WORD}(?:[\\s-]+${WORD})*\\b`, 'gi'), (m) => {
    const lead = /^(?:a|and)\b/i.test(m) && !/\b(?:hundred|thousand)\b/i.test(m);
    if (lead) return m;   // "a team", "and"
    const n = wordsToNumber(m);
    return n == null ? m : String(n);
  });
}

/** "1,200" → 1200, "1.5k" → 1500, "40" → 40. Null when it is not a number. */
function toNumber(s) {
  const t = String(s ?? '').trim().toLowerCase().replace(/^~/, '');
  const k = /^(\d+(?:\.\d+)?)\s*k$/.exec(t);
  if (k) return Math.round(Number(k[1]) * 1000);
  const plain = t.replace(/,(?=\d{3}\b)/g, '');
  if (!/^\d+(?:\.\d+)?$/.test(plain)) return null;
  return Math.round(Number(plain));
}

const sane = (n) => Number.isInteger(n) && n >= MIN_HEADCOUNT && n <= MAX_HEADCOUNT;

/** One value in the shape filed: a number, or { min, max } (min < max). Null when it does not hold up. */
function shape(min, max = min) {
  if (!sane(min) || !sane(max)) return null;
  if (min === max) return min;
  return min < max ? { min, max } : { min: max, max: min };
}

/**
 * The reader's `headcount` field, checked: a whole number, a numeric string ("120", "1,200",
 * "100-150"), or { min, max }. Anything else is null. Pure.
 */
export function normaliseHeadcount(v) {
  if (v == null || v === '') return null;
  if (typeof v === 'number') return shape(Math.round(v));
  if (typeof v === 'string') {
    const range = /^\s*([\d.,]+k?)\s*(?:-|–|to)\s*([\d.,]+k?)\s*$/i.exec(v);
    if (range) return shape(toNumber(range[1]), toNumber(range[2]));
    return shape(toNumber(v.replace(/\+$/, '')));
  }
  if (typeof v === 'object' && !Array.isArray(v)) {
    const min = toNumber(v.min), max = toNumber(v.max);
    if (min != null && max != null) return shape(min, max);
    if (min != null) return shape(min);
    if (max != null) return shape(max);
  }
  return null;
}

const NUM = String.raw`~?\d+(?:,\d{3})*(?:\.\d+)?(?:\s*k\b)?`;
const APPROX = String.raw`(?:(?:about|around|roughly|approximately|some|nearly|almost|over|just over|just under|under|close to|more than|fewer than|less than|now|currently|still|only|already|just)\s+)*`;
// Words that only ever mean the company's own people. A bare "people" says nothing about who they are
// ("four people, ten emails", "split between two people"), so it counts only with the company as the
// subject (SUBJECT) or after "employ". FTE is left out: it states a team's capacity, not a company's size.
const EMPLOYEES = String.raw`(?:employees|staff|staffers|full[- ]time employees)`;
const PEOPLE = String.raw`(?:people|persons|employees|staff|staffers|full[- ]time employees|heads|folks)`;
// A company, never a team or a group: "a team of 10" is one team, whatever it is called.
const COMPANY = String.raw`(?:company|firm|business|startup|start-up|shop|agency|organi[sz]ation|org|outfit|operation|practice|studio|consultancy)`;
// The company as the subject of "be": we're, they are, the company is.
const SUBJECT = String.raw`(?:we(?:'re|’re| are| were)|they(?:'re|’re| are| were)|(?:the|our|their) (?:company|firm|business|startup|organi[sz]ation|org) (?:is|was))`;
// What turns a number of people into something other than the company's size.
const NOT_BEFORE = /\b(?:hir(?:e|ed|es|ing)|add(?:ed|ing|s)?|onboard(?:ed|ing|s)?|train(?:ed|ing|s)?|invit(?:e|ed|ing)|lay(?:ing)? off|laid off|let go|cut(?:ting)?|los(?:e|t|ing)|fir(?:e|ed|ing)|seats? for|licen[cs]es? for|recruit(?:ed|ing)?|need(?:s|ed)?|want(?:s|ed)?|plan(?:s|ned)? to|split|shared|divided|among|team(?: of)?|plus)\s+(?:between\s+)?(?:about |around |roughly |another |an extra |up to |only |just )?$/i;
const NOT_AFTER = /^\s*(?:(?:in|on|at|from)\s+(?:the |our |their |his |her |my |its )?(?:sales|marketing|engineering|support|success|customer success|cs|ops|operations|finance|it|hr|people ops|product|design|revops|legal|data|call|meeting|room|demo|thread|webinar|pilot|trial|waitlist|team|account|project|deal|rollout)\b|(?:who |that )?(?:use|uses|using|used|log|logs|logged|logging|are (?:using|on|in|involved)|were (?:using|on|in|involved)|involved|work(?:s|ing)? on|handle|handles|own|owns|do|does|doing|attend|attended|joined|joining)\b)/i;
const NOT_UNIT_BEFORE = /\b(?:sales|marketing|engineering|support|success|cs|ops|finance|product|design|revops|legal|data|it|hr|sdr|bdr|ae|team)\s+$/i;
// "a company of 300 customers": the word after the number says it is not people.
const NOT_PEOPLE_AFTER = /^\s*(?:customers|clients|users|seats|licen[cs]es|accounts|locations|offices|stores|sites|countries|brands|products|years|reps|csms|aes|sdrs|bdrs|engineers|agents)\b/i;

function guarded(text, index, length) {
  const before = text.slice(Math.max(0, index - 40), index);
  const after = text.slice(index + length, index + length + 40);
  // The tail of a range the range patterns already turned down ("split between 100 and 150 employees").
  const rangeTail = /\d\s*(?:-|–|to|and|or)\s*$/i.test(before);
  return rangeTail || NOT_BEFORE.test(before) || NOT_AFTER.test(after);
}

/**
 * The company's headcount in a sentence, or null. Only explicit words about the whole company count
 * (GET-1841): "120 employees", "1,200 staff", "100-150 employees", "a 40-person company/firm/startup",
 * "a company of 300", "headcount of 85", "we're about 120 people", "they're a 60-person shop",
 * "employ 200 people". Never a team (any team, "a team of 40" too), seats, users, licences, FTE, people
 * doing something ("split between two people", "five people use it") or a bare "four people". Pure.
 */
export function parseHeadcount(text) {
  if (!text) return null;
  const t = digitsForWords(String(text).replace(/\s+/g, ' '));
  const tries = [
    // we're between 100 and 150 people · they are 100-150 employees
    { re: new RegExp(String.raw`\b${SUBJECT}\s+${APPROX}(?:between\s+)?(${NUM})\s*(?:-|–|to|and)\s*(${NUM})\s*\+?\s*${PEOPLE}\b`, 'gi'), range: true },
    // we're about 120 people · the company is 75 people
    { re: new RegExp(String.raw`\b${SUBJECT}\s+${APPROX}(${NUM})\s*\+?\s*${PEOPLE}\b`, 'gi') },
    // between 100 and 150 employees · 100-150 employees · 100 to 150 staff
    { re: new RegExp(String.raw`(?:between\s+)?(${NUM})\s*(?:-|–|to|and)\s*(${NUM})\s*\+?\s*${EMPLOYEES}\b`, 'gi'), range: true },
    // 120 employees · 1,200 staff · 200+ employees
    { re: new RegExp(String.raw`(${NUM})\s*\+?\s*(?:-\s*)?${EMPLOYEES}\b`, 'gi') },
    // employ 200 people · employs about 200 staff
    { re: new RegExp(String.raw`\bemploy(?:s|ed|ing)?\s+${APPROX}(${NUM})\s*\+?\s*${PEOPLE}\b`, 'gi') },
    // a 40-person company · they're a 60-person shop · an 85-strong firm
    { re: new RegExp(String.raw`(${NUM})\s*-?\s*(?:person|people|employee|strong)\s+${COMPANY}\b`, 'gi'), unit: true },
    // a company of 300 · a firm of about 40 people
    { re: new RegExp(String.raw`\b${COMPANY}\s+of\s+${APPROX}(${NUM})\b`, 'gi'), unit: true, ofCount: true },
    // headcount of 85 · headcount is 85 · headcount: 85 · employee count of 85
    { re: new RegExp(String.raw`\b(?:headcount|head count|employee count|staff count)\s*(?:of|is|was|at|:|=|~)?\s*${APPROX}(${NUM})\b`, 'gi'), unit: true },
  ];
  for (const { re, range, unit, ofCount } of tries) {
    for (const m of t.matchAll(re)) {
      if (guarded(t, m.index, m[0].length)) continue;
      // "sales team headcount of 6", "CS firm of 10": a narrowed unit is one part of the company.
      if (unit && NOT_UNIT_BEFORE.test(t.slice(Math.max(0, m.index - 20), m.index))) continue;
      if (ofCount && NOT_PEOPLE_AFTER.test(t.slice(m.index + m[0].length, m.index + m[0].length + 20))) continue;
      const v = range ? shape(toNumber(m[1]), toNumber(m[2])) : shape(toNumber(m[1]));
      if (v != null) return v;
    }
  }
  return null;
}

/**
 * The headcount one read item states about a company: the reader's own field when it holds up,
 * else what the fact (then the quote) says in words. Only "learned" items about "c:<Company>";
 * anything else is null. Pure.
 */
export function headcountOf(item) {
  if (!item || item.kind !== 'learned' || !String(item.about ?? '').startsWith('c:')) return null;
  return normaliseHeadcount(item.headcount) ?? parseHeadcount(item.fact) ?? parseHeadcount(item.quote);
}

/** Where a headcount came from, as the observation's `source`: a call or an email. */
export const HEADCOUNT_SOURCE = 'conversation';
export const HEADCOUNT_PROPERTY = 'headcount';

/**
 * The state observation one stated headcount becomes on its company: keyed on the conversation and
 * the company, so filing the same conversation again writes nothing new. Pure.
 */
export function headcountObservation({ workspaceId, entityId, value, sourceRef, observedAt, quote = null, fact = null, speaker = null, lines = null, claimId = null }) {
  return {
    workspaceId, entityId, kind: 'state', property: HEADCOUNT_PROPERTY, value,
    source: HEADCOUNT_SOURCE, method: 'extraction', observedAt: observedAt ?? undefined,
    externalId: `headcount:${sourceRef ?? claimId}:${entityId}`,
    sourceRef: sourceRef ?? undefined,
    raw: { quote, fact, speaker, lines, claim_id: claimId },
  };
}

/** A headcount as words: 120 → "120 people", { min: 100, max: 150 } → "100-150 people". Pure. */
export function headcountText(v) {
  if (typeof v === 'number') return `${v.toLocaleString('en-US')} people`;
  if (v && typeof v === 'object' && v.min != null && v.max != null) return `${Number(v.min).toLocaleString('en-US')}-${Number(v.max).toLocaleString('en-US')} people`;
  return null;
}
