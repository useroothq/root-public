// Closing this month, judged from the evidence (GET-1853).
//
// "Which deals close this month?" was answered by filtering on the CRM close date. A close date is a
// rep's guess, typed once and rarely moved in time: a renewal whose only open step is the CEO's
// countersignature reads "January" in the CRM and gets left out, while a deal whose buyer just said
// "after the new year" still reads "December" and gets counted. So the close date is one input here,
// never the filter. What decides is what the deal is waiting on, in the buyer's words, and whether
// anything says it is stalling.
//
// One open deal at a time, pure: the loader (apps/api/src/lib/thisMonth.mjs) reads the deal, its facts
// and its close-date history and hands them in. Nothing is written anywhere; a person weighs it.
//
//   likely          the last step is paperwork or a signature (legal redlines, a countersignature,
//                   procurement forms, a purchase order), said recently, the deal sits late (a
//                   contract stage, the rep's commit, or a close date by the month's end) and nothing
//                   says it is stalling. A close date up to GRACE_DAYS past the month still counts:
//                   a deal waiting only on a signature does not wait for the CRM's date.
//   possible        late, or due this month by the CRM, with no stall, but the last step is not on
//                   record as paperwork (or the paperwork was said long ago, or the deal went quiet
//                   with no step on record).
//   not_this_month  a stall, a pushed or slipping close date, the buyer naming a later date, the
//                   champion or signer leaving, the deal gone quiet, or nothing pointing at this month.
//
// No imports but the rate maths (no cycle with the metrics registry, which reads the constants).
import { isQuietDeal, metricSettings } from '../metrics/rates.mjs';

const DAY = 86_400_000;
/** A step on paper said within this many days still counts as what the deal is waiting on. */
export const WAITING_FRESH_DAYS = 45;
/** A stall said within this many days, and not older than the latest step on paper, holds the deal. */
export const STALL_DAYS = 45;
/** A champion, signer or decision maker who left within this many days holds the deal. */
export const DEPARTURE_DAYS = 90;
/** A deal waiting only on paper is still likely when the CRM close date is this many days past the month. */
export const GRACE_DAYS = 45;
/** A close date pushed past the month this recently is a slip, unless a newer fact says only paper is left. */
export const PUSH_DAYS = 30;

export const VERDICTS = ['likely', 'possible', 'not_this_month'];

const t = (v) => (v == null || v === '' ? NaN : (typeof v === 'number' ? v : Date.parse(String(v))));
/** YYYY-MM-DD of a date or instant, else null. A CRM may send epoch milliseconds. */
export function dayOf(v) {
  if (v == null || v === '') return null;
  const s = String(v).trim();
  const n = /^\d{10,13}$/.test(s) ? Number(s) * (s.length === 10 ? 1000 : 1) : Date.parse(s);
  return Number.isFinite(n) ? new Date(n).toISOString().slice(0, 10) : null;
}
/** The calendar month `now` falls in (UTC): { month: 'YYYY-MM', starts, ends } with days as YYYY-MM-DD. */
export function monthOf(now = Date.now()) {
  const d = new Date(now);
  const y = d.getUTCFullYear(), m = d.getUTCMonth();
  const iso = (x) => x.toISOString().slice(0, 10);
  return { month: iso(new Date(Date.UTC(y, m, 1))).slice(0, 7), starts: iso(new Date(Date.UTC(y, m, 1))), ends: iso(new Date(Date.UTC(y, m + 1, 0))) };
}
const addDays = (day, n) => new Date(Date.parse(`${day}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);

// ── What a deal is waiting on, from one fact's words ─────────────────────────

// The people who sign, as said on calls. Acronyms upper-cased, the rest as written.
const ROLE = /\b(CEO|CFO|COO|CTO|CRO|CIO|CMO|CISO|GC|general counsel|president|founder|owner|managing director|board)\b/gi;
const roleWord = (s) => (/^[a-z]{2,4}$/i.test(s) && !/^(owner|board)$/i.test(s) ? s.toUpperCase() : s.toLowerCase());
/** The role named closest to `at` (within 40 characters either side), else null. */
function roleNear(text, at, len) {
  let best = null, dist = Infinity;
  for (const m of text.matchAll(ROLE)) {
    const end = m.index + m[0].length;
    const d = end <= at ? at - end : m.index >= at + len ? m.index - (at + len) : 0;
    if (d <= 40 && d < dist) { best = roleWord(m[1]); dist = d; }
  }
  return best;
}

// Each step: its key, the words that name it, the plain phrase, and whether it is the last mile (paper
// that ends in a signature) or a gate that can still take weeks (a security review, a budget approval).
const STEPS = [
  { key: 'countersignature', re: /\bcounter-?sign(?:ature|s|ed|ing)?\b/i, final: true, phrase: (role) => (role ? `${role} countersignature` : 'countersignature') },
  { key: 'signature', re: /\b(?:e-?sign(?:ature)?|docusign|signatures?|sign(?:s|ing)?(?![\s-]up)|sign(?:ed)?[\s-]off|signs? off)\b/i, final: true,
    phrase: (role, m) => (/off/i.test(m) ? (role ? `${role} sign-off` : 'sign-off') : (role ? `${role} signature` : 'signature')) },
  { key: 'legal_redlines', re: /\bredlin(?:e|es|ed|ing)\b/i, final: true, phrase: () => 'legal redlines' },
  { key: 'legal_review', re: /\blegal (?:review|team|approval|sign[\s-]?off)\b|\bcontract review\b|\breview(?:ing)? the (?:contract|msa|agreement)\b/i, final: true, phrase: () => 'legal review' },
  { key: 'procurement', re: /\bprocurement\b/i, final: true, phrase: () => 'procurement paperwork' },
  { key: 'vendor_forms', re: /\b(?:vendor|supplier) (?:forms?|onboarding|setup|registration)\b/i, final: true, phrase: () => 'vendor onboarding forms' },
  { key: 'purchase_order', re: /\bpurchase order\b|\bP\.?O\.?\b(?! box)/, final: true, phrase: () => 'purchase order' },
  { key: 'paperwork', re: /\bpaperwork\b/i, final: true, phrase: () => 'paperwork' },
  { key: 'order_form', re: /\border form\b/i, final: true, phrase: () => 'order form' },
  { key: 'security_review', re: /\bsecurity (?:review|questionnaire|assessment)\b|\binfosec\b|\bvendor risk\b/i, final: false, phrase: () => 'security review' },
  { key: 'budget_approval', re: /\b(?:budget|board|finance|spend) approval\b|\bapprov(?:e|al of) (?:the )?budget\b/i, final: false, phrase: () => 'budget approval' },
];
// Steps another step already says: "procurement paperwork" is one step, an order form being signed is the signature.
const SUBSUMED = { paperwork: ['procurement', 'vendor_forms'], order_form: ['signature', 'countersignature'], legal_review: ['legal_redlines'] };
// Something still to happen. Without one, "signed" is done, not waiting.
const PENDING = /\b(?:wait(?:s|ing)?|await(?:s|ing)?|pending|left|remaining|outstanding|needs?|still|once|then|until|before|will|to be|to sign|next|expect(?:s|ed|ing)?|should|going to|by (?:mon|tues|wednes|thurs|fri)day)\b/i;
// Technical or non-contract uses of "signed" (signed URLs/links, auth sign-in, security sign-off).
const NON_CONTRACT_SIGNED = /\b(?:pre-?signed|code-?signed|signed\s+(?:urls?|links?|tokens?|cookies?|certs?|certificates?|requests?|webhooks?|payloads?|images?|packages?|in|out|up|on|off))\b|\b(?:file\s+links?|urls?|links?|tokens?|cookies?|certs?|certificates?|requests?|webhooks?|payloads?)\s+(?:are|is|get|be)\s+signed\b/gi;
const CLEARED_GATE = /\b(?:signed\s+off|approved|cleared|passed|completed|finished)\b/i;
const DONE = /\b(?:counter-?)?signed\b|\bexecuted\b|\bfully signed\b/i;

/**
 * The steps one fact's words say the deal is waiting on, in the order said: [{ key, phrase, final }].
 * A fact that says it is signed, with nothing left pending, is [{ key: 'signed', ... }]. Pure.
 */
export function waitingStepsIn(text) {
  const s = String(text ?? '');
  if (!s.trim()) return [];
  const cleanedForDone = s.replace(NON_CONTRACT_SIGNED, ' ');
  if (DONE.test(cleanedForDone) && !PENDING.test(s)) return [{ key: 'signed', phrase: 'nothing: they say it is signed', final: true, at: cleanedForDone.search(DONE) }];
  if (CLEARED_GATE.test(s) && !PENDING.test(s)) return [];
  const found = [];
  for (const st of STEPS) {
    const m = st.re.exec(s);
    if (!m) continue;
    found.push({ key: st.key, final: st.final, at: m.index, phrase: st.phrase(roleNear(s, m.index, m[0].length), m[0]) });
  }
  const keys = new Set(found.map((f) => f.key));
  return found.filter((f) => !(SUBSUMED[f.key] ?? []).some((k) => keys.has(k))).sort((a, b) => a.at - b.at);
}

/** The steps in plain words: "legal redlines, then CFO signature". Pure. */
export function waitingPhrase(steps) {
  return (steps ?? []).map((s) => s.phrase).join(', then ');
}

// ── What holds a deal ────────────────────────────────────────────────────────

// Words that hold a deal. Later timing only counts tied to the decision or the money ("revisit next quarter",
// "budget after the new year"), never an onboarding plan after signing ("kickoff next quarter").
const LATER = String.raw`(?:next (?:quarter|year|fiscal(?: year)?)|after the (?:new year|holidays)|in the new year)`;
const STALL = new RegExp(String.raw`\b(?:on hold|paus(?:e|ed|ing)|push(?:ed|ing)? (?:back(?!\s+on\b)|out)|pushed (?:to|into) ${LATER}|delay(?:ed|s|ing)?|postpon\w*|slipp(?:ed|ing)|freez(?:e|ing)|frozen|deprioriti[sz]\w*|not a priority|re-?org\w*|(?:revisit\w*|decid\w*|decision|sign\w*|budget|approv\w*|mov(?:e|ed|ing))\b[^.;]{0,40}\b${LATER}|went (?:dark|quiet)|gone (?:dark|quiet)|no budget|budget (?:cut|was cut|freeze|is gone)|(?:won'?t|will not|not going to) (?:sign|move forward|proceed)|decided (?:against|not to)|stall(?:ed|ing)?|consolidat\w*|(?:everything|all (?:our |the )?(?:tools|vendors|spend|contracts)|the (?:renewal|contract|tool stack)) (?:is |are )?under review|under review|(?:plan(?:ning)? to|will|going to|set to) cancel\w*|cancel\w* (?:at|by) (?:the )?end|not (?:going to )?renew\w*|won'?t (?:be )?renew\w*|(?:look|looking|shopping) (?:at|for) alternatives)\b`, 'i');
const STALL_CATEGORIES = new Set(['risk_signal', 'blocker', 'timeline', 'objection', 'general', 'budget', 'buying_signal', 'action_item']);
const WAITING_CATEGORIES = new Set(['timeline', 'blocker', 'buying_signal', 'general', 'objection', 'authority', 'requirement', 'risk_signal', 'budget', 'action_item']);
const LEFT = /\b(?:left|leaving|departed|resigned|quit|no longer (?:at|with)|moved on|let go|laid off|stepp(?:ed|ing) down)\b/i;
const KEY_PERSON = /\b(?:champion|sponsor|decision[\s-]?maker|signer|signatory|economic buyer|budget holder)\b/i;
const KEY_ROLES = new Set(['champion', 'economic_buyer', 'decision_maker', 'sponsor', 'executive_sponsor', 'signer']);
const LATE_STAGE = /\b(?:contract|order form|negotiat\w*|signature|signing|legal|procurement|commit\w*|verbal|closing|redlines?|paperwork|purchase order)\b/i;
const LATE_CANONICAL = new Set(['negotiation']);

const clip = (s, n = 160) => { const v = String(s ?? '').replace(/\s+/g, ' ').trim(); return v.length > n ? `${v.slice(0, n - 1).trimEnd()}…` : v; };
const cite = (f) => ({ fact: clip(f.text), ...(f.quote ? { quote: clip(f.quote, 200) } : {}), said_at: f.said_at ?? null, source_ref: f.source_ref ?? null, fact_id: f.id ?? null });

/**
 * Judge one open deal.
 *
 * deal: { stage (canonical), stage_label, close_date, forecast_category, next_step, next_step_at,
 *         last_activity_at, opened_at,
 *         slip: { moves, slipping_without_progress, last_push: { from, to, at } | null } | null,
 *         buyer_timing: { starts_on, said_at, source_ref } | null }
 * facts: the deal's live facts, newest first or not: [{ id, category, text, quote, said_at, source_ref,
 *         side ('them' | 'ours'), status, person_id, speaker, speaker_role }]
 * roles: Map person id → role named on a call (champion, economic_buyer, ...), for departures.
 * settings: the workspace's metric settings (quiet_after_days).
 *
 * Returns { verdict, waiting_on, buyer_latest, for, against, crm, crm_disagrees, disagreement }.
 */
export function judgeLikelyThisMonth(deal, facts = [], { now = Date.now(), roles = new Map(), settings = null } = {}) {
  const { month, ends } = monthOf(now);
  const today = dayOf(now);
  const age = (f) => (now - t(f.said_at)) / DAY;
  const live = (facts ?? []).filter((f) => f && String(f.text ?? '').trim() && !/^(resolved|closed|done|dismissed)$/i.test(String(f.status ?? '')))
    .sort((a, b) => (t(b.said_at) || 0) - (t(a.said_at) || 0));

  // What it is waiting on: the newest fact that names a step on paper.
  // In late stage (Contract Sent / negotiation), prefer a recent closing-paperwork step (redlines,
  // procurement, signature) over a same-window security-review mention so active paperwork is not hidden.
  // Merge all steps stated on that same day so a two-part handoff ("legal redlines" + "CFO signs")
  // or a more specific signer ("CEO countersignature") is never dropped when split across two facts.
  const isLate = LATE_CANONICAL.has(String(deal.stage ?? '')) || LATE_STAGE.test(String(deal.stage_label ?? ''));
  const stepsOf = (f) => {
    const raw = waitingStepsIn(f.text).concat(f.quote && !waitingStepsIn(f.text).length ? waitingStepsIn(f.quote) : []);
    return raw.map((st) => {
      if ((st.key === 'signature' || st.key === 'countersignature') && st.phrase === st.key.replace('_', ' ') && (f.speaker_role || f.speaker)) {
        const who = [f.speaker_role, f.speaker].filter(Boolean).join(' ');
        return { ...st, phrase: `${who} ${st.phrase}` };
      }
      return st;
    });
  };
  let waiting = null;
  for (const f of live) {
    if (!WAITING_CATEGORIES.has(String(f.category ?? '').toLowerCase())) continue;
    const steps = stepsOf(f);
    if (!steps.length) continue;
    if (!waiting) {
      waiting = { steps, f };
      if (!isLate || steps.every((s) => s.final)) break;
    } else if (steps.every((s) => s.final) && Number.isFinite(age(f)) && age(f) <= WAITING_FRESH_DAYS) {
      waiting = { steps, f };
      break;
    }
  }
  if (waiting) {
    const wDay = dayOf(waiting.f.said_at);
    const byKey = new Map(waiting.steps.map((s) => [s.key, s]));
    for (const f of live) {
      if (f === waiting.f || !WAITING_CATEGORIES.has(String(f.category ?? '').toLowerCase())) continue;
      if (wDay && dayOf(f.said_at) !== wDay) continue;
      for (const st of stepsOf(f)) {
        if (waiting.steps.every((s) => s.final) && !st.final) continue;
        const prev = byKey.get(st.key);
        if (!prev || st.phrase.length > prev.phrase.length) byKey.set(st.key, st);
      }
    }
    const keys = new Set(byKey.keys());
    waiting.steps = [...byKey.values()]
      .filter((f) => !(SUBSUMED[f.key] ?? []).some((k) => keys.has(k)))
      .sort((a, b) => (a.key === 'signature' || a.key === 'countersignature' ? 1 : 0) - (b.key === 'signature' || b.key === 'countersignature' ? 1 : 0));
  }
  const waitingFresh = waiting && Number.isFinite(age(waiting.f)) && age(waiting.f) <= WAITING_FRESH_DAYS;
  const paperOnly = waiting && waiting.steps.every((s) => s.final);
  const waitingAt = waiting ? t(waiting.f.said_at) : NaN;

  // What holds it.
  const against = [];
  for (const f of live) {
    if (!STALL_CATEGORIES.has(String(f.category ?? '').toLowerCase())) continue;
    if (!(age(f) <= STALL_DAYS)) continue;
    if (!STALL.test(f.text) && !(f.quote && STALL.test(f.quote))) continue;
    // A stall the deal has since moved past (a newer fact names the next step on paper) no longer holds.
    if (Number.isFinite(waitingAt) && t(f.said_at) < waitingAt && f !== waiting?.f) continue;
    against.push({ reason: `stalling: ${clip(f.text, 120)}`, ...cite(f) });
    break;
  }
  for (const f of live) {
    if (String(f.category ?? '').toLowerCase() !== 'staff_change' || !(age(f) <= DEPARTURE_DAYS) || !LEFT.test(f.text)) continue;
    const role = roles.get(f.person_id) ?? null;
    if (!KEY_PERSON.test(f.text) && !(role && KEY_ROLES.has(role))) continue;
    against.push({ reason: `${role ? role.replace(/_/g, ' ') : 'a key person'} left: ${clip(f.text, 120)}`, ...cite(f) });
    break;
  }
  const slip = deal.slip ?? null;
  if (slip?.slipping_without_progress) {
    against.push({ reason: `close date moved ${slip.moves} times while the stage did not`, said_at: slip.last_push?.at ?? null, source_ref: null });
  } else if (slip?.last_push && dayOf(slip.last_push.to) > ends && now - t(slip.last_push.at) <= PUSH_DAYS * DAY) {
    // A push past the month, unless a newer fact says only paper is left: then the rep moved the date and the
    // buyer's words say otherwise, which is the disagreement this read exists to show.
    const outranked = waiting && paperOnly && waitingAt > t(slip.last_push.at);
    if (!outranked) against.push({ reason: `close date pushed from ${dayOf(slip.last_push.from) ?? 'none'} to ${dayOf(slip.last_push.to)}`, said_at: dayOf(slip.last_push.at), source_ref: null });
  }
  const bt = deal.buyer_timing ?? null;
  if (bt && dayOf(bt.starts_on) && dayOf(bt.starts_on) > ends) {
    const outranked = waiting && paperOnly && waitingAt > t(bt.said_at);
    if (!outranked) against.push({ reason: `the buyer gave a later date: ${dayOf(bt.starts_on)}`, said_at: bt.said_at ?? null, source_ref: bt.source_ref ?? null });
  }
  const quiet = isQuietDeal({ last_activity_at: deal.last_activity_at ?? null, opened_at: deal.opened_at ?? null }, metricSettings(settings), now);
  const freshFact = live.some((f) => age(f) <= metricSettings(settings).quiet_after_days);
  if (quiet && !freshFact) against.push({ reason: `quiet: nothing on the deal for more than ${metricSettings(settings).quiet_after_days} days`, said_at: dayOf(deal.last_activity_at), source_ref: null });

  // Where the CRM puts it.
  const close = dayOf(deal.close_date);
  const closeIs = !close ? 'none' : close < today ? 'past_due' : close <= ends ? 'this_month' : 'later';
  const commit = /commit/i.test(String(deal.forecast_category ?? ''));
  const lateStage = LATE_CANONICAL.has(String(deal.stage ?? '')) || LATE_STAGE.test(String(deal.stage_label ?? ''));
  const forReasons = [];
  if (lateStage) forReasons.push(`late stage: ${deal.stage_label || deal.stage}`);
  if (commit) forReasons.push('the rep calls it commit');
  if (closeIs === 'this_month' || closeIs === 'past_due') forReasons.push(`CRM close date ${close}${closeIs === 'past_due' ? ' (past due)' : ''}`);
  if (waiting && waitingFresh) forReasons.push(`waiting only on ${paperOnly ? 'paper' : 'a gate'}: ${waitingPhrase(waiting.steps)}`);

  const signed = waiting?.steps.some((s) => s.key === 'signed');
  const withinGrace = !close || close <= addDays(ends, GRACE_DAYS);
  let verdict;
  if (against.length) verdict = 'not_this_month';
  else if (waitingFresh && paperOnly && (signed || lateStage || commit || closeIs !== 'later') && withinGrace) verdict = 'likely';
  else if (lateStage || commit || closeIs === 'this_month' || closeIs === 'past_due' || (waitingFresh && waiting)) verdict = 'possible';
  else verdict = 'not_this_month';
  if (verdict === 'not_this_month' && !against.length) against.push({ reason: 'nothing on record points at this month: not late, not due, no step on paper', said_at: null, source_ref: null });

  // What it is waiting on, in plain words, always: a step on paper, else the newest open blocker, else
  // the CRM's next step, else nothing on record.
  let waiting_on;
  if (waiting) {
    waiting_on = { text: waitingPhrase(waiting.steps), kind: paperOnly ? 'paper' : 'gate', steps: waiting.steps.map((s) => s.key), fresh: !!waitingFresh, ...cite(waiting.f) };
  } else {
    const block = live.find((f) => ['blocker', 'objection'].includes(String(f.category ?? '').toLowerCase()) && age(f) <= WAITING_FRESH_DAYS);
    if (block) waiting_on = { text: clip(block.text, 120), kind: 'blocker', steps: [], fresh: true, ...cite(block) };
    else if (deal.next_step) waiting_on = { text: clip(deal.next_step, 120), kind: 'crm_next_step', steps: [], fresh: null, fact: clip(deal.next_step), said_at: deal.next_step_at ?? null, source_ref: 'crm:next_step', fact_id: null };
    else waiting_on = { text: 'nothing on record', kind: 'none', steps: [], fresh: null, fact: null, said_at: null, source_ref: null, fact_id: null };
  }

  const theirs = live.find((f) => f.side !== 'ours');
  const buyer_latest = theirs ? { ...cite(theirs), speaker: theirs.speaker ?? null } : null;

  // Where the evidence and the CRM date part ways: the point of this read.
  let disagreement = null;
  if (verdict === 'likely' && closeIs === 'later') {
    disagreement = `The CRM close date ${close} is after ${month}, but all that is left is ${waiting_on.text}.`;
  } else if (verdict === 'likely' && closeIs === 'none') {
    disagreement = `No CRM close date, but all that is left is ${waiting_on.text}.`;
  } else if (verdict === 'not_this_month' && (closeIs === 'this_month' || closeIs === 'past_due')) {
    disagreement = `The CRM close date ${close} is in ${month}, but ${against[0].reason}.`;
  }

  return {
    verdict,
    waiting_on,
    buyer_latest,
    for: forReasons,
    against,
    crm: { close_date: close, close_date_is: closeIs, stage_label: deal.stage_label ?? null, forecast_category: deal.forecast_category ?? null },
    crm_disagrees: !!disagreement,
    disagreement,
  };
}

/** The definition this read carries, for the metrics registry and every payload that shows a verdict. */
export const LIKELY_THIS_MONTH_DEFINITION = () =>
  `Whether an open deal closes this calendar month, judged from the evidence, never filtered on the CRM close date. ` +
  `likely: the last step is on paper (legal redlines, a signature or countersignature, procurement forms, a purchase order or order form), said within ${WAITING_FRESH_DAYS} days, ` +
  `the deal sits late (a contract stage, the rep's commit, or a close date by the month's end) and nothing holds it; a CRM close date up to ${GRACE_DAYS} days past the month still counts. ` +
  `possible: late or due this month with nothing holding it, but no step on paper on record. ` +
  `not_this_month: a stall said within ${STALL_DAYS} days, a close date moved twice without stage progress or pushed past the month within ${PUSH_DAYS} days, the buyer naming a later date, ` +
  `a champion, signer or decision maker leaving within ${DEPARTURE_DAYS} days, the deal gone quiet, or nothing pointing at this month. A newer fact saying only paper is left outranks an older push or date. ` +
  `Each deal says where this disagrees with its CRM close date.`;

export const WAITING_ON_DEFINITION = () =>
  'What an open deal is waiting on, in plain words from its newest fact that names a step (legal redlines, CEO countersignature, procurement paperwork, security review, budget approval), ' +
  'with the fact, its quote and its source_ref; else the newest open blocker; else the CRM next step (source_ref crm:next_step); else "nothing on record".';
