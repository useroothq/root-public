// One main reason per lost deal (GET-1837).
//
// The win/loss taxonomy flags every cause a deal ever touched: an objection raised in week one, a
// competitor named in passing. On a real book that made the flags useless for telling deals apart
// (an unresolved objection on 88% of losses, a competitor on 85%), and nothing said who we lost TO.
//
// This picks ONE reason per deal that did not close, so the counts add up to the lost total:
//
//   0. The reason the buyer gave, as the engine v2 reader filed it from the last conversations before
//      the close (GET-1847, engineV2/lossReason.mjs): when there is one, it is the reason, the latest
//      conversation winning. The rules below are the fallback, unchanged.
//   1. What the buyer STATED near the close wins: said within NEAR_CLOSE_DAYS of it, or in decision
//      words ("we're going with", "the budget was cut", "on hold", "staying with"). Among those, the
//      one with decision words and nearest the close.
//   2. Nothing stated and the conversation stopped (QUIET_DAYS of silence before the close): no
//      decision. A deal that went dark died of silence, whatever was mentioned months earlier.
//   3. Otherwise the strongest background mention, marked `basis: 'background'`.
//   4. Nothing at all: unexplained. Never a guess.
//
// Only the buyer's words count (GET-1844). Our side's words (metadata side 'ours', an our_ category, a
// speaker or voice who is one of our team) are never why a deal was lost, nor is a question the buyer
// asked, a hypothetical about what someone might do, or a general remark about customers at large. And
// a competitor the buyer names near the close with displacement words ("we already pay for it", "it
// covers enough", "looking at their module", "the renewal includes it") outranks a budget or status quo
// keyword hit: that is who we lost to.
//
// Deterministic, no model: every input is a claim that already exists or a touch date. The CRM's
// reason (the rep's dropdown) sits beside it, mapped onto the same keys, as agrees or contradicts.
// It never decides the reason.

import { pct1 } from '../metrics/rates.mjs';

const DAY = 86_400_000;
/** Said this close to the close date, a reason counts as stated rather than background. */
export const NEAR_CLOSE_DAYS = 30;
/** Silence long enough to be no decision. The same bar as the close record and the win/loss report. */
export const QUIET_DAYS = 21;

export const LOSS_REASONS = Object.freeze([
  { key: 'competitor', label: 'They chose a competitor' },
  { key: 'budget', label: 'Budget or price' },
  { key: 'timing', label: 'Timing or another priority' },
  { key: 'status_quo', label: 'They kept what they have' },
  { key: 'champion_left', label: 'Our champion left' },
  { key: 'security', label: 'Security, legal or compliance' },
  { key: 'objection', label: 'An objection never answered' },
  { key: 'no_decision', label: 'No decision: it stalled, or they chose not to decide' },
  { key: 'unexplained', label: 'No reason on record' },
]);
const LABEL = Object.fromEntries(LOSS_REASONS.map(r => [r.key, r.label]));

// How much a reason weighs before recency and decision words: a concern raised and never answered
// is a weaker explanation than a stated decision of any other kind.
const WEIGHT = { competitor: 1, budget: 1, timing: 0.9, status_quo: 0.9, champion_left: 1, security: 1, objection: 0.6 };

const HANDLED = new Set(['resolved', 'addressed', 'closed']);
// Decision words: the buyer saying what they DID. Narrow on purpose (review of GET-1837): "decision maker",
// "decision expected by Q3", "selected three vendors for the shortlist" are background, not a decision.
const DECISION_RE = /\b(going|went|go) with\b|\bchose\b|\bchosen\b|\bsigned (with|up with)\b|\b(made|reached) (a|the|their|our) decision\b|\bdecided (to|not|against|on)\b|\bcancel(l?ed|ling)?\b|\b(was|were|got|been) (cut|frozen|pulled)\b|\bno budget\b|\bput (it |this |the project |everything )?on hold\b|\bshelved\b|\bnot (moving|going) forward\b|\bwon'?t (be )?(moving|going) (forward|ahead)\b|\b(stay(ing|ed)?|stick(ing)?) with\b|\bkeep(ing)? (using|doing)\b|\bleft the company\b|\bfailed (the |our |their )?(security|review|audit|assessment)\b/i;
// Data leaving the building is a security concern, never a budget one (GET-1844: "sending that to an AI
// provider is a conversation for us" was read as budget).
const SECURITY_RE = /\bsecurity\b|\bcompliance\b|\bsoc ?2\b|\biso ?27001\b|\bgdpr\b|\bhipaa\b|\bdpa\b|\blegal\b|\bprivacy\b|\bpen ?test\b|\bsso\b|\bdata residency\b|\b(ai|llm|third[- ]party|external|cloud) (provider|vendor|service|model|processor)s?\b|\bsub-?processors?\b|\b(customer|personal|patient|sensitive|client|employee|user) data\b|\bpii\b|\bdata (protection|privacy|processing|leav\w*|sharing|retention|security|handling)\b|\binfosec\b|\bdpia\b/i;
const PRICE_RE = /\bprice\b|\bpricing\b|\bbudget\b|\bcost\b|\bexpensive\b|\bafford\b|\broi\b|\bcheaper\b/i;
const TIMING_RE = /\bnext (year|quarter)\b|\bnot (now|this (year|quarter))\b|\bon hold\b|\bpaused?\b|\bpriorit(y|ies)\b|\bfreeze\b|\btiming\b/i;
const STATUS_QUO_RE = /\balready (use|using|have|pay(ing)? for)\b|\bcovers? (enough|it|what we need)\b|\bgood enough\b|\bstay(ing)? with\b|\bstick(ing)? with\b|\bkeep(ing)? (using|doing)\b|\bin-?house\b|\bbuild (it )?(ourselves|themselves|internally)\b|\bdo nothing\b|\bnot switch(ing)?\b|\bas (it is|they are)\b|\bspreadsheets?\b/i;
const LEFT_RE = /\bleft the (company|business|team)\b|\bhas left\b|\bdeparted\b|\bno longer (with|at)\b|\bmoved on\b|\bresigned\b|\bchampion (left|is gone|was let go)\b/i;
// Money taken away: layoffs, a hiring or spend freeze, finance cutting tools (GET-1844).
const LAYOFF_RE = /\blay-?offs?\b|\blaid off\b|\bredundanc(y|ies)\b|\bdownsiz\w*\b|\b(finance|cfo|leadership) (cut|froze|pulled|stopped|killed)\b|\bspend(ing)? (freeze|cut)s?\b/i;
// The buyer says no one decided (GET-1844): not this year, nobody will own it, parked or shelved, back later.
const NO_DECISION_SAID_RE = /\b(decided )?not to (make a )?decid(e|ing)\b|\bnot (to )?make a decision\b|\bno decision\b|\b(nobody|no one|no-one) (wants to |will |is going to |really )?own(s|ing)? (it|this)\b|\brevisit (it |this )?(next|later|in)\b|\bshelv(e|ed|ing) (it|this|the (whole )?project)\b|\boff the (list|table|roadmap)\b|\bnot with (you|anyone),? not with (anyone|you)\b|\b(come|get) back to you\b.*\bprobably\b|\bsitting there\b|\bon (my|the) list for a while\b|\bmaybe (at )?(the )?next (one|offsite|quarter|year)\b/i;
const BUDGET_OK_RE = /\b(approved|allocated|secured|signed off|has (the )?budget|budget is (there|approved|available))\b/i;
const CUT_RE = /\bcut\b|\bfrozen\b|\bfreeze\b|\bno budget\b|\bpulled\b|\bslashed\b|\btoo (expensive|high)\b/i;
// A buyer saying a named competitor does the job: they have it, it covers enough, they are looking at or
// examining it, its renewal brings it, they are going with or switching to it (GET-1844).
const DISPLACE_RE = /\balready (pay(ing)?( for)?|paid( for)?|have|has|use|using|own|run|running|licen[cs]e|included)\b|\b(is|are|comes?|come) (already )?included\b|\bcovers? (enough|it|that|what we need|most|everything)\b|\b(good|close) enough\b|\bmight be enough\b|\blook(s|ed|ing)? (at|into)\b|\bexamin(e|es|ed|ing)\b|\bevaluat(e|es|ed|ing)\b|\bpilot(s|ed|ing)?\b|\btrial(l?ing)?\b|\b(going|went|go) with\b|\bswitch(es|ed|ing)? (to|over)\b|\bmov(e|es|ed|ing) (over )?to\b|\brenewal (includes?|comes with|bundles?)\b|\b(includes?|bundles?|bundled|comes with) (a|an|the|their|its) [\w -]{0,40}?(module|feature|add-?on)\b/i;
// A question, not a statement: "Asked whether customers keep it", "asked if", or words ending in "?".
const QUESTION_RE = /\b(asked|asks|asking|wondered|wondering|wanted to know|wants to know)\s+(whether|if|how|what|why|when|who|which)\b|\?\s*["'\u201d\u2019]?\s*$/i;
// A hypothetical about what someone might or would do, or a remark about customers in general.
const HYPOTHETICAL_RE = /\b(one|someone|somebody|some|others?|they|people|half|a few|everyone|nobody)( of (them|us|my team|the team|our team))? (would|might|could)\b(?!n'?t\b| not\b)|\bif (we|they|i|you) (were|had|did|could|went)\b|\bwhat if\b|\bimagine\b|\bhypothetical(ly)?\b|\bin theory\b|\bsometimes (they|customers|people|clients)\b|\b(a lot|most|many|some|half) of (them|our customers|the customers|our clients)\b|\b(usually|typically|generally|in general),? (they|customers|people|clients)\b/i;
// A vendor in the past or turned down (GET-1844): a trial that lapsed, a tool from a previous job, one they
// looked at and found wanting. Background, never who beat us.
const PAST_OR_REJECTED_RE = /\b(last|previous|prior) (year|job|company|role|employer)\b|\b(years?|months?) ago\b|\bused to\b|\bpreviously\b|\btrial (ran out|expired|lapsed|ended)\b|\bnever (set it up|used it|got (it )?going)\b|\btoo (simple|basic|limited|small|light)\b|\bnot (a fit|for us|enough for us)\b|\bruled (it )?out\b|\b(dropped|rejected|abandoned|ruled out) (it|them)\b/i;
const CHOSE_RE =/\b(going|went|go) with\b|\bchose\b|\bselected\b|\bpicked\b|\bsigned (with|up with)\b|\bswitch(ed|ing)? to\b|\bbought\b/i;

const t = (iso) => (iso ? Date.parse(iso) : NaN);
const clean = (s, n = 400) => { const x = String(s ?? '').replace(/\s+/g, ' ').trim(); return x ? (x.length > n ? `${x.slice(0, n - 1)}…` : x) : null; };
const nameKey = (s) => String(s ?? '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** A known competitor named in a text, by its name (case-insensitive, whole word), or null. Pure. */
export function competitorIn(text, names = []) {
  const s = String(text ?? '');
  if (!s) return null;
  for (const n of names) {
    const name = String(n ?? '').trim();
    if (name.length >= 2 && new RegExp(`(^|[^\\p{L}\\p{N}])${escape(name)}([^\\p{L}\\p{N}]|$)`, 'iu').test(s)) return name;
  }
  return null;
}

/** The buyer's own build or way of working, never a vendor: "Own in-app checklist", "in-house tool", "spreadsheet" (GET-1882). */
const OWN_BUILD_RE = /^\s*(own|our own|their own|in[- ]house|internal|home[- ]?grown|built in[- ]house|custom[- ]built|diy)\b|\b(spreadsheets?|excel|google sheets?)\s*$/i;

/** A plausible vendor name: not "Unknown", "Other", "Unnamed tools" (GET-1815's isBrandName, kept local so this file stays import-light). */
const brandName = (s) => {
  const x = String(s ?? '').trim();
  return x.length >= 2 && !/^(unknown|other|others|n\/?a|none|competitor|competitors|vendor|unnamed.*|other tools?|another (tool|vendor))$/i.test(x) ? x : null;
};

/**
 * Whether a claim is our side's words, never the buyer's (GET-1844), by the same signals the facts view
 * uses for `side` (metadata side 'ours', an our_ category) plus who said it: a speaker whose name is one of
 * our team's (the full name, or a first name alone that is one of ours), or a voice or record that is one
 * of our own people. ours: { names: [our team's names], ids: [our people's entity ids] }. Pure.
 */
export function isOurSide(c, { names = [], ids = [] } = {}) {
  if (!c) return false;
  if (c.ours === true || String(c.side ?? '').toLowerCase() === 'ours' || String(c.kind ?? '') === 'ours') return true;
  if (String(c.category ?? '').toLowerCase().startsWith('our_')) return true;
  const idSet = ids instanceof Set ? ids : new Set(ids ?? []);
  if ((c.voiced_by && idSet.has(c.voiced_by)) || (c.entity_id && idSet.has(c.entity_id))) return true;
  const sp = String(c.speaker ?? '').trim();
  if (!sp) return false;
  const k = nameKey(sp);
  if (k.length < 2) return false;
  const oneWord = !/\s/.test(sp);
  for (const n of names ?? []) {
    const name = String(n ?? '').trim();
    if (!name) continue;
    if (nameKey(name) === k) return true;
    if (oneWord && nameKey(name.split(/\s+/)[0]) === k) return true;
  }
  return false;
}

/** A question or a hypothetical, not a statement of what happened (GET-1844). Read on the fact's own words. Pure. */
export function isQuestionOrHypothetical(c) {
  const s = String(c?.content ?? '').trim() || String(c?.quote ?? '').trim();
  return !!s && (QUESTION_RE.test(s) || HYPOTHETICAL_RE.test(s));
}

/**
 * The reason a claim states, if it states one: { key, competitor? }. Null for a claim that is no
 * reason to lose (a resolved objection, a vendor they dropped long ago, a pain, a goal, our own side's
 * words, a question, a hypothetical). Pure.
 */
export function reasonOfClaim(c, competitorNames = [], ours = {}) {
  if (!c || isOurSide(c, ours) || isQuestionOrHypothetical(c)) return null;
  const cat = String(c?.category ?? '').toLowerCase();
  const words = `${c?.content ?? ''} ${c?.quote ?? ''}`;
  const named = () => brandName(c?.entity) ?? competitorIn(words, competitorNames);
  // Their own build is the status quo, whatever words come with it: no vendor beat us (GET-1882).
  if (cat === 'competitor' && OWN_BUILD_RE.test(String(c?.entity ?? ''))) return { key: 'status_quo' };
  // A vendor they dropped or turned down is no reason on a competitor fact, unless they say they chose it.
  if (cat === 'competitor' && PAST_OR_REJECTED_RE.test(words) && !CHOSE_RE.test(words)) return null;
  // A competitor the buyer says does the job (GET-1844). On a competitor fact its own vendor; on any other
  // fact only a competitor the Brain knows, so a tool they keep (a spreadsheet, a task app) stays the status quo.
  if (String(c?.stance ?? '') !== 'past_failure' && (DISPLACE_RE.test(words) || CHOSE_RE.test(words))) {
    const vendor = cat === 'competitor' ? named() : competitorIn(words, competitorNames);
    if (vendor) return { key: 'competitor', competitor: vendor, displace: true };
  }
  if (NO_DECISION_SAID_RE.test(words) && !CHOSE_RE.test(words) && !LEFT_RE.test(words)) return { key: 'no_decision', said: true };
  if (LEFT_RE.test(words) && (cat === 'authority' || cat === 'relationship' || cat === 'risk_signal' || /champion/i.test(words) || String(c?.role ?? '') === 'champion')) return { key: 'champion_left' };
  if (cat === 'competitor') {
    const stance = String(c?.stance ?? '');
    if (stance === 'past_failure') return null;
    // The tool they already have and kept is the status quo, not a competitor that beat us.
    if (stance === 'incumbent' && !CHOSE_RE.test(words)) return { key: 'status_quo', competitor: named() };
    // Named in passing is background, however near the close, unless they say they chose it.
    return { key: 'competitor', competitor: named(), ...(stance !== 'evaluating' && !CHOSE_RE.test(words) ? { mention: true } : {}) };
  }
  if (cat === 'objection' || cat === 'objections') {
    if (HANDLED.has(String(c?.status ?? '').toLowerCase())) return null;
    if (SECURITY_RE.test(words)) return { key: 'security' };
    if (CHOSE_RE.test(words) && named()) return { key: 'competitor', competitor: named() };
    if (PRICE_RE.test(words)) return { key: 'budget' };
    return { key: 'objection' };
  }
  if (cat === 'budget' && SECURITY_RE.test(words)) return { key: 'security' };
  if (cat === 'budget') return BUDGET_OK_RE.test(words) && !CUT_RE.test(words) ? null : { key: 'budget' };
  if (cat === 'timeline') return { key: 'timing' };
  if (cat === 'status_quo') return DECISION_RE.test(words) || STATUS_QUO_RE.test(words) ? { key: 'status_quo' } : null;
  // Any other category only when it says a decision in so many words.
  if (!DECISION_RE.test(words)) return null;
  if (CHOSE_RE.test(words) && named()) return { key: 'competitor', competitor: named() };
  if (SECURITY_RE.test(words)) return { key: 'security' };
  if (PRICE_RE.test(words) || CUT_RE.test(words) || LAYOFF_RE.test(words)) return { key: 'budget' };
  if (TIMING_RE.test(words)) return { key: 'timing' };
  if (STATUS_QUO_RE.test(words)) return { key: 'status_quo' };
  return null;
}

// The rep's reason, mapped onto the same keys. Order matters: "no decision" before "decision".
const REP_KEYS = [
  ['no_decision', /no decision|went (dark|silent|quiet)|ghost|unrespons|no (response|reply)|stalled|lost (touch|contact)|\bdark\b/i],
  ['status_quo', /status quo|in.?house|do nothing|stay(ed|ing)? with|kept (the|their|what)|existing (provider|vendor|solution|tool|system)|current (tool|solution|process|vendor|provider|system)/i],
  ['champion_left', /champion|contact left|left the company|sponsor left/i],
  ['security', /security|compliance|legal|gdpr|soc ?2|privacy|infosec|data (protection|residency|processing)|(ai|third.?party) (provider|vendor)/i],
  ['competitor', /compet|went with|lost to|chose (another|a different)|(other|another|different) vendor/i],
  ['budget', /price|pricing|budget|cost|expens|afford|roi|value|cheap/i],
  ['timing', /timing|time|not now|later|next (year|quarter)|priorit|freeze|on hold|paused/i],
];

/** The rep's reason as one of the loss keys, 'other' when it names none, null when there is none. Pure. */
export function repReasonKey(words, competitorNames = []) {
  const s = String(words ?? '').trim();
  if (!s) return null;
  if (competitorIn(s, competitorNames)) return 'competitor';
  return REP_KEYS.find(([, re]) => re.test(s))?.[0] ?? 'other';
}

/**
 * The one reason a deal did not close.
 *
 * input: { outcome?, openedAt?, closedAt, claims: [{ id, category, content, quote?, at, status?, stance?,
 *   role?, entity?, source_ref? }], touches: [iso] (real touches with the deal's people), repReason?,
 *   competitorNames?: [the names the Brain holds], ourNames?: [our team's names], ourIds?: [our people's entity ids] }
 *   A claim may also carry side, speaker, voiced_by and entity_id: our side's words are never the reason (GET-1844).
 *   stated?: [{ id, kind, competitor?, competitor_entity_id?, quote?, text?, source_ref?, said_at }], the reasons the
 *   buyer gave as the reader filed them (GET-1847, engineV2/lossReason.mjs statedReasonFromClaim). When there is one
 *   said by the close, it IS the reason (basis 'stated', reader true), the latest conversation winning; the rules
 *   below only run when there is none.
 *
 * -> { key, label, competitor, text, quote, source_ref, claim_id, said_at, days_before_close,
 *      decision_language, basis: stated|silence|background|none, quiet_days, reader, crm: { words, key, verdict } | null }
 * Pure.
 */
export function primaryLossReason(input) {
  const close = t(input.closedAt);
  const names = input.competitorNames ?? [];
  const ours = { names: input.ourNames ?? [], ids: new Set(input.ourIds ?? []) };
  const candidates = [];
  for (const c of input.claims ?? []) {
    const at = t(c.at);
    if (!Number.isFinite(at) || at > close + DAY) continue;   // said after the close: not why
    const r = reasonOfClaim(c, names, ours);
    if (!r) continue;
    const days = Math.max(0, (close - at) / DAY);
    const decision = DECISION_RE.test(`${c.content ?? ''} ${c.quote ?? ''}`);
    const recency = 1 / (1 + days / 14);
    const cat = String(c.category ?? '').toLowerCase();
    // Stated: said near the close, or decision words on a claim that can carry a decision. A timeline or an
    // authority claim with decision words ("decision expected by Q3") only counts near the close.
    // A competitor the buyer says does the job, said near the close (GET-1844).
    const displaced = !!r.displace && days <= NEAR_CLOSE_DAYS;
    const stated = displaced || (!r.mention && (days <= NEAR_CLOSE_DAYS || (decision && cat !== 'timeline' && cat !== 'authority')));
    candidates.push({ c, r, days, decision, at, stated, displaced,
      score: (WEIGHT[r.key] ?? 0.5) * recency + (decision ? 1.5 : 0) });
  }
  // A displaced competitor outranks budget, timing, status quo and objection hits (GET-1844); a security
  // failure or a champion who left, in decision words, still competes with it on score.
  const tier = (x) => (x.displaced || (x.r.said && x.days <= NEAR_CLOSE_DAYS) || (x.decision && (x.r.key === 'security' || x.r.key === 'champion_left')) ? 1 : 0);
  const best = (xs) => [...xs].sort((a, b) => tier(b) - tier(a) || b.score - a.score || b.at - a.at || String(a.c.id).localeCompare(String(b.c.id)))[0] ?? null;

  const before = (input.touches ?? []).map(t).filter(x => Number.isFinite(x) && x <= close);
  const lastTouch = before.length ? Math.max(...before) : NaN;
  const quietDays = Number.isFinite(lastTouch) ? Math.round((close - lastTouch) / DAY) : null;
  const quiet = quietDays != null && quietDays >= QUIET_DAYS;

  const stated = best(candidates.filter(x => x.stated));
  const said = latestStated(input.stated, close);
  let pick = null, basis;
  if (said) { pick = said; basis = 'stated'; }
  else if (stated) { pick = stated; basis = 'stated'; }
  else if (quiet || input.outcome === 'no_decision') basis = 'silence';
  else { pick = best(candidates); basis = pick ? 'background' : 'none'; }

  const key = pick ? pick.r.key : basis === 'silence' ? 'no_decision' : 'unexplained';
  const out = {
    key, label: LABEL[key],
    competitor: pick?.r.competitor ?? null,
    // The competitor's entity when the extractor resolved one (metadata.competitor_entity_id).
    competitor_entity_id: pick?.r.key === 'competitor' ? pick.c.competitor_entity_id ?? null : null,
    text: pick ? clean(pick.c.content) : basis === 'silence' && quietDays != null ? `No conversation for ${quietDays} days before the close` : null,
    quote: pick ? clean(pick.c.quote) : null,
    source_ref: pick?.c.source_ref ?? null,
    claim_id: pick?.c.id ?? null,
    said_at: pick?.c.at ?? null,
    days_before_close: pick ? Math.round(pick.days) : null,
    decision_language: !!pick?.decision,
    basis,
    quiet_days: quietDays,
    // The buyer's reason as the reader filed it (GET-1847), not the rules over other facts.
    reader: !!pick?.reader,
    // Judged from all the deal's facts (GET-1848), not one conversation's read.
    judged: !!pick?.judged,
    // The judge's own basis: 'stated' when a fact holds the buyer's verdict, 'inferred' from hints. Null otherwise.
    judge_basis: pick?.judged ? pick.judge_basis ?? 'inferred' : null,
    crm: null,
  };

  const words = clean(input.repReason, 300);
  if (words) {
    const rk = repReasonKey(words, names);
    const comparable = rk !== 'other' && key !== 'unexplained';
    const sameVendor = rk !== 'competitor' || key !== 'competitor' || !out.competitor || !competitorIn(words, names) || nameKey(competitorIn(words, names)) === nameKey(out.competitor);
    out.crm = { words, key: rk, verdict: !comparable ? 'no_comparison' : rk === key && sameVendor ? 'agrees' : 'contradicts' };
  }
  return out;
}

/**
 * The latest stated reason the reader filed (GET-1847) said by the close (a day's grace), as a pick the
 * builder above reads, or null. Ties go to the later id, so the answer never depends on read order. Pure.
 */
function latestStated(list, close) {
  const keys = new Set(LOSS_REASONS.map(r => r.key).filter(k => k !== 'unexplained'));
  const ok = (list ?? []).filter(s => s && keys.has(s.kind) && Number.isFinite(t(s.said_at)) && t(s.said_at) <= close + DAY);
  // A reason judged from all the deal's facts (GET-1848) wins over one conversation's read; then the latest.
  const s = ok.sort((a, b) => (b.judged === true) - (a.judged === true) || t(b.said_at) - t(a.said_at) || String(b.id ?? '').localeCompare(String(a.id ?? '')))[0];
  if (!s) return null;
  return {
    reader: true,
    judged: s.judged === true,
    judge_basis: s.judged === true ? s.judge_basis ?? 'inferred' : null,
    r: { key: s.kind, competitor: s.kind === 'competitor' ? s.competitor ?? null : null },
    c: { id: s.id ?? null, content: s.text ?? LABEL[s.kind], quote: s.quote ?? null, source_ref: s.source_ref ?? null, at: s.said_at, competitor_entity_id: s.competitor_entity_id ?? null },
    days: Math.max(0, (close - t(s.said_at)) / DAY),
    decision: false,
  };
}

// ── The fact on the deal (GET-1837) ──────────────────────────────────────────
//
// The main reason is a FACT ON THE DEAL, not a number one report computes: the daily close-records job
// writes it as the claim `deal.primary_reason` on the deal entity, next to `deal.close_record`, so any
// reader (the win/loss report, an agent's SQL over the claims) groups it without new code. The names
// below are a contract: plain and stable, add a field rather than rename one.

/** The claim property the main loss reason is stored under. One per lost deal; a rebuild replaces it. */
export const PRIMARY_REASON_PROPERTY = 'deal.primary_reason';

/** The Brain's competitor file for a name, by its title or an alias: { title, path } or null. Pure. */
export function competitorFileFor(name, files = []) {
  const k = nameKey(name);
  if (!k) return null;
  for (const f of files ?? []) {
    if (!f || f.status === 'archived') continue;
    const names = [f.title ?? f.name, ...(Array.isArray(f.fields?.aliases) ? f.fields.aliases : [])];
    if (names.some(n => nameKey(n) === k)) return { title: String(f.title ?? f.name), path: f.path ?? null };
  }
  return null;
}

/**
 * A primaryLossReason result as the value of the `deal.primary_reason` claim:
 * { outcome, closed_at, reason_kind, reason_label, basis, competitor: { name, entity_id, brain_file } | null,
 *   text, quote, source_ref, said_at, days_before_close, quiet_days, claim_id, from_reader (GET-1847: the buyer's
 *   reason as the reader filed it), crm_reason, crm_reason_kind,
 *   crm_agrees: true | false | null, built_at }. crm_agrees is null when the CRM gave no reason or one that
 * cannot be compared. Pure.
 */
export function primaryReasonFact(primary, { outcome, closedAt, competitorFiles = [], competitorEntityId = null, now = new Date() } = {}) {
  const file = primary.competitor ? competitorFileFor(primary.competitor, competitorFiles) : null;
  const v = primary.crm?.verdict;
  return {
    outcome: outcome ?? null,
    closed_at: closedAt ?? null,
    reason_kind: primary.key,
    reason_label: primary.label,
    basis: primary.basis,
    competitor: primary.competitor ? { name: file?.title ?? primary.competitor, entity_id: competitorEntityId ?? primary.competitor_entity_id ?? null, brain_file: file?.path ?? null } : null,
    text: primary.text ?? null,
    quote: primary.quote ?? null,
    source_ref: primary.source_ref ?? null,
    said_at: primary.said_at ?? null,
    days_before_close: primary.days_before_close ?? null,
    quiet_days: primary.quiet_days ?? null,
    claim_id: primary.claim_id ?? null,
    from_reader: !!primary.reader,
    from_judge: !!primary.judged,
    judge_basis: primary.judge_basis ?? null,
    crm_reason: primary.crm?.words ?? null,
    crm_reason_kind: primary.crm?.key ?? null,
    crm_agrees: v === 'agrees' ? true : v === 'contradicts' ? false : null,
    built_at: (now instanceof Date ? now : new Date(now)).toISOString(),
  };
}

/**
 * How a main reason is known, in one word: 'stated' (the buyer said it), 'inferred' (judged from the
 * buyer's hints across the deal's facts, GET-1848), 'silence' (no decision: it went quiet), 'background'
 * (only an earlier mention), 'none'. An inferred reason is still the deal's reason, just not said outright.
 * Pure.
 */
export function evidenceOf(fact) {
  if (!fact) return 'none';
  if (fact.judge_basis === 'inferred') return 'inferred';
  const b = fact.basis;
  return b === 'stated' || b === 'silence' || b === 'background' ? b : 'none';
}

/**
 * The main reasons across deals, from their `deal.primary_reason` facts: counts that add up to the total,
 * the CRM's agreement, and losses by competitor name. rows: [{ deal_id, value_usd, reason }] where
 * `reason` is the fact (primaryReasonFact). Pure.
 */
export function summarizePrimaryReasons(rows = []) {
  const total = rows.length;
  const money = (r) => { const v = Number(r.value_usd); return Number.isFinite(v) && v > 0 ? v : 0; };
  const kindOf = (r) => r.reason?.reason_kind ?? 'unexplained';
  const byKey = new Map();
  for (const r of rows) {
    const k = kindOf(r);
    const g = byKey.get(k) ?? { key: k, label: LABEL[k] ?? k, deals: 0, value: 0, quotes: [], evidence: { stated: 0, inferred: 0, silence: 0, background: 0, none: 0 } };
    g.deals += 1; g.value += money(r);
    g.evidence[evidenceOf(r.reason)] += 1;
    const text = r.reason?.quote ?? r.reason?.text;
    if (text && g.quotes.length < 3) g.quotes.push({ text, deal_id: r.deal_id ?? null, source_ref: r.reason?.source_ref ?? null });
    byKey.set(k, g);
  }
  const reasons = [...byKey.values()]
    .map(g => ({ key: g.key, label: g.label, deals: g.deals, share_pct: pct1(g.deals, total), value_usd: g.value || null, evidence: g.evidence, quotes: g.quotes }))
    .sort((a, b) => b.deals - a.deals || a.key.localeCompare(b.key));

  const comp = new Map();
  let unnamed = 0;
  for (const r of rows) {
    if (kindOf(r) !== 'competitor') continue;
    const name = r.reason?.competitor?.name;
    if (!name) { unnamed += 1; continue; }
    const k = nameKey(name);
    const g = comp.get(k) ?? { name, losses: 0, value: 0, deals: [], quotes: [], evidence: { stated: 0, inferred: 0, silence: 0, background: 0, none: 0 } };
    g.losses += 1; g.value += money(r); g.deals.push(r.deal_id ?? null);
    g.evidence[evidenceOf(r.reason)] += 1;
    const text = r.reason.quote ?? r.reason.text;
    if (text && g.quotes.length < 2) g.quotes.push({ text, deal_id: r.deal_id ?? null, source_ref: r.reason.source_ref ?? null });
    comp.set(k, g);
  }
  const by_competitor = [...comp.values()]
    .map(g => ({ name: g.name, losses: g.losses, share_pct: pct1(g.losses, total), value_usd: g.value || null, evidence: g.evidence, deal_ids: g.deals, quotes: g.quotes }))
    .sort((a, b) => b.losses - a.losses || a.name.localeCompare(b.name));

  // The split to answer "who do we lose to" with: every reason with its count, and each competitor by
  // name on its own line, so "no decision 18, Halvara 7" reads straight off it. Adds up to the total.
  const split = [];
  for (const r of reasons) {
    if (r.key !== 'competitor') { split.push({ key: r.key, label: r.label, deals: r.deals, share_pct: r.share_pct, value_usd: r.value_usd, evidence: r.evidence }); continue; }
    for (const c of by_competitor) split.push({ key: 'competitor', competitor: c.name, label: `Lost to ${c.name}`, deals: c.losses, share_pct: c.share_pct, value_usd: c.value_usd, evidence: c.evidence });
    if (unnamed > 0) split.push({ key: 'competitor', competitor: null, label: 'Lost to a competitor not named', deals: unnamed, share_pct: pct1(unnamed, total), value_usd: null, evidence: null });
  }
  split.sort((a, b) => b.deals - a.deals || String(a.label).localeCompare(String(b.label)));

  const crm = { agrees: 0, contradicts: 0, no_comparison: 0, no_crm_reason: 0 };
  for (const r of rows) {
    const a = r.reason?.crm_agrees;
    if (a === true) crm.agrees += 1;
    else if (a === false) crm.contradicts += 1;
    else if (r.reason?.crm_reason) crm.no_comparison += 1;
    else crm.no_crm_reason += 1;
  }
  return { additive: true, total, reasons, split, by_competitor, unnamed_competitor_losses: unnamed, crm };
}
