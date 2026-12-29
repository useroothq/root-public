// A deal's plan, and whose activity a deal owns (GET-1852).
//
// A quiet deal is not the same as a deal with no plan. A buyer who says "budget is frozen until the
// new fiscal year, call booked for 3 April" has gone silent on purpose, with a date: that deal has a
// plan and should not be chased. A plan is any agreed next step dated in the future:
//
//   meeting     a meeting on the calendar that has not happened yet
//   step        a next step agreed in a conversation (an `action_item.*` claim) whose due date is ahead
//   note        a dated next step written in a rep's note on the deal ("call booked for 3 April")
//
// The CRM's own next-step field is not read here: a rep types it, often long before the deal went
// quiet, and the quiet-deals skill quotes it on the row instead.
//
// At an account with several open deals, each deal keeps its own activity: a person's activity counts
// for a deal when they are on it (stakeholder_of), or when they are on no other open deal at that
// account. Activity filed on the deal itself (observation_deals) always counts.
//
// Pure, so the rules are pinned with fixtures (packages/core/test/dealPlan.test.mjs). The reads live
// in packages/core/src/db/dealPlans.mjs.

const DAY = 86_400_000;
const ms = (v) => { if (v == null || v === '') return NaN; const n = typeof v === 'number' ? v : Date.parse(String(v)); return Number.isFinite(n) ? n : NaN; };
const isoDay = (t) => new Date(t).toISOString().slice(0, 10);
const str = (v) => (typeof v === 'string' && v.trim() ? v.trim() : null);

const MONTHS = {
  jan: 0, january: 0, feb: 1, february: 1, mar: 2, march: 2, apr: 3, april: 3, may: 4, jun: 5, june: 5,
  jul: 6, july: 6, aug: 7, august: 7, sep: 8, sept: 8, september: 8, oct: 9, october: 9, nov: 10, november: 10,
  dec: 11, december: 11,
};
const MONTH_RE = '(january|february|march|april|may|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sept|sep|oct|nov|dec)';

// Words that make a dated sentence a step someone agreed to take, not a date mentioned in passing.
const PLAN_WORDS = /\b(book(ed|s)?|schedul(e|ed|es)|set (up|for)|reconnect|re-?engage|follow(-|\s)?up|circle back|revisit|regroup|resume|pick (it|this|things) (back )?up|talk|speak|call|meeting|meet|demo|check[- ]in|touch base|kick[- ]?off|workshop|review|decision|decide|sign(ing)?|start|restart|come back|get back|back in touch|agreed)\b/i;
// A sentence that says the step is off is not a plan.
const NEGATED = /\b(cancel(l)?ed|no longer|not (booked|scheduled|happening)|called off|postponed indefinitely)\b/i;

/** "May" is a month only when written as one: "they may sign" is not a date. */
const monthIndex = (word) => {
  const w = String(word);
  if (w.toLowerCase() === 'may' && w !== 'May' && w !== 'MAY') return null;
  return MONTHS[w.toLowerCase()] ?? null;
};

// A year-less date this many days before the note was written is the past ("met on 3 September",
// written 23 September), not next year's.
const RECENT_PAST_DAYS = 90;

/** month/day (in `year` when given): this year's, or next year's when this year's is well past. */
function resolveDate(month, day, year, from) {
  const f = new Date(from);
  const y0 = year ?? f.getUTCFullYear();
  const t = Date.UTC(y0, month, day);
  if (new Date(t).getUTCMonth() !== month) return NaN;   // 31 April
  if (year) return t;
  const written = Date.UTC(f.getUTCFullYear(), f.getUTCMonth(), f.getUTCDate());
  return written - t > RECENT_PAST_DAYS * DAY ? Date.UTC(y0 + 1, month, day) : t;
}

/** Every date in one sentence, each `{ at, exact }`: exact = a day, not just a month. */
function datesIn(sentence, writtenAt) {
  const out = [];
  const push = (t, exact) => { if (Number.isFinite(t)) out.push({ at: t, exact }); };
  for (const m of sentence.matchAll(/\b(\d{4})-(\d{2})-(\d{2})\b/g)) push(Date.UTC(+m[1], +m[2] - 1, +m[3]), true);
  for (const m of sentence.matchAll(new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+(?:of\\s+)?${MONTH_RE}\\b\\.?(?:,?\\s+(\\d{4}))?`, 'gi'))) {
    const mo = monthIndex(m[2]);
    if (mo != null) push(resolveDate(mo, +m[1], m[3] ? +m[3] : null, writtenAt), true);
  }
  for (const m of sentence.matchAll(new RegExp(`\\b${MONTH_RE}\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?\\b(?!\\d)(?:,?\\s+(\\d{4}))?`, 'gi'))) {
    const mo = monthIndex(m[1]);
    if (mo != null) push(resolveDate(mo, +m[2], m[3] ? +m[3] : null, writtenAt), true);
  }
  // Month only: "reconnect in April", "after March 2027". The first of the month.
  for (const m of sentence.matchAll(new RegExp(`\\b(?:in|from|after|until|by|early|mid|late|end of|start of|beginning of)\\s+${MONTH_RE}\\b(?!\\s+\\d{1,2}(?:st|nd|rd|th)?\\b(?!\\d))(?:\\s+(\\d{4}))?`, 'gi'))) {
    const mo = monthIndex(m[1]);
    if (mo != null) push(resolveDate(mo, 1, m[2] ? +m[2] : null, writtenAt), false);
  }
  return out;
}

/**
 * The dated next step a piece of text agrees to, or null: `{ text, date }`, date as YYYY-MM-DD.
 * Only a sentence with a plan word ("booked", "reconnect", "call", ...) and a date after the day it
 * was written counts. A day beats a month ("reconnect in April; call booked for 3 April" is 3 April);
 * among days, the soonest.
 */
export function datedStepFromText(text, writtenAt) {
  const body = str(text);
  const from = ms(writtenAt);
  if (!body || !Number.isFinite(from)) return null;
  const writtenDay = Date.UTC(new Date(from).getUTCFullYear(), new Date(from).getUTCMonth(), new Date(from).getUTCDate());
  let best = null;
  for (const raw of body.split(/(?<=[.!?])\s+|\n+/)) {
    const sentence = raw.trim();
    if (!sentence || !PLAN_WORDS.test(sentence) || NEGATED.test(sentence)) continue;
    for (const d of datesIn(sentence, from)) {
      if (d.at <= writtenDay) continue;
      const better = !best || (d.exact && !best.exact) || (d.exact === best.exact && d.at < best.at);
      if (better) best = { ...d, text: sentence };
    }
  }
  return best ? { text: best.text.slice(0, 300), date: isoDay(best.at) } : null;
}

/**
 * The plan candidates for one deal, from what Root holds about it:
 *   meetings  [{ at, title?, source_ref? }]                  booked meetings (any date; past ones are dropped)
 *   steps     [{ title, due_at, status, source_ref?, quote?, agreed_at? }]   agreed next steps
 *   notes     [{ text, at, source_ref? }]                     rep notes on the deal
 */
export function planCandidates({ meetings = [], steps = [], notes = [] } = {}) {
  const out = [];
  for (const m of meetings) {
    const at = ms(m?.at);
    if (Number.isFinite(at)) out.push({ date: new Date(at).toISOString(), text: str(m.title) ?? 'Meeting booked', source: 'meeting', source_ref: m.source_ref ?? null, agreed_at: m.booked_at ?? null });
  }
  for (const s of steps) {
    if ((s?.status ?? 'open') !== 'open') continue;
    const due = ms(s.due_at);
    if (!Number.isFinite(due)) continue;
    out.push({ date: new Date(due).toISOString(), text: str(s.title) ?? str(s.quote) ?? 'Next step agreed', source: 'step', source_ref: s.source_ref ?? null, agreed_at: s.agreed_at ?? null });
  }
  for (const n of notes) {
    const step = datedStepFromText(n?.text, n?.at);
    if (step) out.push({ date: step.date, text: step.text, source: 'note', source_ref: n.source_ref ?? null, agreed_at: n.at ?? null });
  }
  return out;
}

/**
 * A deal's plan: the soonest candidate dated today or later, as
 * `{ text, date, source, source_ref, agreed_at }` (date YYYY-MM-DD), or null when it has none.
 */
export function dealPlan(candidates = [], now = Date.now()) {
  const today = Date.UTC(new Date(now).getUTCFullYear(), new Date(now).getUTCMonth(), new Date(now).getUTCDate());
  let best = null;
  for (const c of candidates) {
    const at = ms(c?.date);
    if (!Number.isFinite(at) || at < today) continue;
    if (!best || at < best.at) best = { at, c };
  }
  if (!best) return null;
  const { c } = best;
  return { text: c.text ?? null, date: isoDay(best.at), source: c.source ?? null, source_ref: c.source_ref ?? null, agreed_at: c.agreed_at ?? null };
}

/**
 * A deal's last activity when its account may hold several open deals.
 *
 *   own              the deal's own last activity (activity filed on it, observation_deals)
 *   stakeholders     [{ id, at }] the people on the deal and their last activity
 *   accountAt        the account's last activity (everyone at it)
 *   accountPeople    [{ id, at }] the people at the account and their last activity
 *   otherDealPeople  ids of the people on the account's OTHER open deals
 *
 * Returns `{ at, basis }`: basis 'deal' when the deal's own activity or its people's is the newest,
 * 'account' when it comes from the account, null when nothing is known. With no other open deal at
 * the account, all of the account's activity is this deal's. With others, a person's activity counts
 * only when they are on this deal or on none of the others.
 */
export function dealActivity({ own = null, stakeholders = [], accountAt = null, accountPeople = [], otherDealPeople = [], accountOwnAt = null } = {}) {
  const mine = new Set(stakeholders.map((s) => s.id));
  let dealAt = ms(own);
  for (const s of stakeholders) { const t = ms(s.at); if (Number.isFinite(t) && !(t <= dealAt)) dealAt = t; }
  let accAt = NaN;
  const others = new Set(otherDealPeople);
  if (!others.size) accAt = ms(accountAt);
  else {
    for (const p of accountPeople) {
      if (mine.has(p.id) || others.has(p.id)) continue;
      const t = ms(p.at);
      if (Number.isFinite(t) && !(t <= accAt)) accAt = t;
    }
  }
  // Activity filed on the account itself, with nobody on it (a rep's note on the company, GET-1852),
  // is no one deal's: it counts for every open deal there.
  { const t = ms(accountOwnAt); if (Number.isFinite(t) && !(t <= accAt)) accAt = t; }
  if (Number.isFinite(dealAt) && !(accAt > dealAt)) return { at: new Date(dealAt).toISOString(), basis: 'deal' };
  if (Number.isFinite(accAt)) return { at: new Date(accAt).toISOString(), basis: 'account' };
  return { at: null, basis: null };
}

export const PLAN_DEFINITION = () =>
  'A deal has a plan when an agreed next step is dated today or later: a meeting on the calendar, a next step agreed in a conversation with a due date, or a dated step in a rep\'s note on the deal ("call booked for 3 April"). The CRM\'s next-step field alone is not a plan.';

