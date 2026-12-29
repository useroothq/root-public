// The promise check (GET-1856): for each promise our side made a customer, whether it was logged in the CRM,
// whether the people who must deliver it know, whether it is on the roadmap, and whether it was delivered.
//
// Why. A promise made on a sales call ("you'll have the sync by end of Q1") is the thing that hurts a renewal
// when nobody else heard it. The read files the promise as its own fact (kind "promise", engineV2/file.mjs).
// What happened to it after is a judgment over what is already on file, never a new read of a transcript:
// the account's later facts (both sides), its CRM records, and the Brain's lines about what we build. One
// small ask per promise, a majority of PROMISE_CHECK_VOTES, and code keeps an answer only with the record
// it rests on. A logic change bumps PROMISE_CHECK_VERSION; a check whose inputs changed is made again.
//
//   promiseCheckInputs     what the check reads for one promise, numbered F.., C.., B.. (pure)
//   brainExcerpts          the Brain's lines that bear on one deliverable (pure)
//   buildPromiseCheckPrompt / checkPromiseCheck   the prompt, and what code keeps of the answer (pure)
//   checkPromise           the asks; { verdict, answers }
//   promiseCheckValue      what is kept on the promise fact, metadata.promise_check (pure)

import { createHash } from 'node:crypto';

/** Bump when the prompt or the selection changes: older checks are made again. */
export const PROMISE_CHECK_VERSION = 1;
/** How many asks the first time; the majority answer per question wins. */
export const PROMISE_CHECK_VOTES = 3;
export const PROMISE_MAX_FACTS = 120;
export const PROMISE_MAX_CRM = 40;
/** Our side's earlier words about what we build and plan, read for the roadmap: this far back, at most this many. */
export const PROMISE_EARLIER_DAYS = 180;
export const PROMISE_MAX_EARLIER = 20;
export const PROMISE_BRAIN_CHARS = 8000;
export const PROMISE_QUESTIONS = ['logged', 'known_to_delivery', 'on_roadmap', 'delivered'];
const ANSWERS = new Set(['yes', 'no', 'unknown']);

const t = (iso) => (iso ? Date.parse(iso) : NaN);
const clean = (s, n = 300) => { const x = String(s ?? '').replace(/\s+/g, ' ').trim(); return x ? (x.length > n ? `${x.slice(0, n - 1)}…` : x) : null; };
const day = (iso) => (iso ? String(iso).slice(0, 10) : '?');
const STOP = new Set(['with', 'that', 'this', 'from', 'your', 'they', 'them', 'their', 'have', 'will', 'into', 'back', 'written',
  'by', 'for', 'the', 'and', 'end', 'make', 'made', 'give', 'gets', 'get', 'when', 'what', 'which', 'about', 'more', 'than', 'once', 'also',
  // Words every account's records carry: they would find everything, so they find nothing.
  'account', 'accounts', 'status', 'date', 'dates', 'live', 'data', 'customer', 'customers', 'team', 'teams', 'their', 'plan', 'plans']);
// Words that carry what we build and plan, so a roadmap line is read even when it names something else.
const PLAN_WORDS = /\b(roadmap|planned|planning|building|being worked on|working on|shipping|shipped|released?|launch(?:ed|ing)?|coming|later this|next quarter|this half|backlog|don'?t (?:have|do|offer|support)|not built|not today|isn'?t built)\b/i;

// Brain files about our own product and plans (not competitors, objections or the market).
const OWN_PRODUCT = /(roadmap|product|release|changelog|company|value-?prop|pricing|integration)/i;

/** The words of a deliverable that find it in other records: lower case, 4+ letters, no filler. Pure. */
export function deliverableTerms(text) {
  const words = String(text ?? '').toLowerCase().normalize('NFKD').replace(/[^\p{L}\p{N} ]+/gu, ' ').split(/\s+/);
  return [...new Set(words.filter(w => w.length >= 4 && !STOP.has(w)))].slice(0, 12);
}
const mentions = (text, terms) => { const s = String(text ?? '').toLowerCase(); return terms.some(w => s.includes(w)); };

/**
 * The Brain's lines that bear on a deliverable: a file whose path says roadmap whole, else each line that
 * names one of its words or talks about what we build and plan, under its heading. files: [{ path, body }].
 * At most PROMISE_BRAIN_CHARS. Pure.
 */
export function brainExcerpts(files = [], deliverable = '') {
  const terms = deliverableTerms(deliverable);
  const out = [];
  let used = 0;
  const sorted = [...files].filter(f => f?.path && f?.body).sort((a, b) => (/roadmap/i.test(b.path) ? 1 : 0) - (/roadmap/i.test(a.path) ? 1 : 0) || String(a.path).localeCompare(String(b.path)));
  for (const f of sorted) {
    const body = String(f.body).replace(/^---\n[\s\S]*?\n---\n/, '');
    let text;
    if (/roadmap/i.test(f.path)) text = body.trim().slice(0, 4000);
    else {
      let heading = null;
      const picked = [];
      for (const line of body.split('\n')) {
        if (/^#{1,6}\s/.test(line)) { heading = line.replace(/^#+\s*/, '').trim(); continue; }
        // A line naming the deliverable, from any file; a line about what we build or plan only from a
        // file about our own product, so a competitor's "launched" never moves every promise's check.
        if (!line.trim() || !(mentions(line, terms) || (OWN_PRODUCT.test(f.path) && PLAN_WORDS.test(line)))) continue;
        picked.push(heading && !picked.some(p => p.heading === heading) ? { heading, line: `[${heading}] ${line.trim()}` } : { heading, line: line.trim() });
      }
      text = picked.map(p => p.line).join('\n');
    }
    if (!text) continue;
    if (used + text.length > PROMISE_BRAIN_CHARS) text = text.slice(0, Math.max(0, PROMISE_BRAIN_CHARS - used));
    if (!text) break;
    used += text.length;
    out.push({ path: f.path, text });
  }
  return out;
}

/**
 * What the check reads for one promise, numbered. facts: the account's facts said after the promise
 * ({ id, at, side, speaker, text, quote, source_title }), both sides; the ones naming the deliverable or
 * our plans first, then the latest, at most PROMISE_MAX_FACTS, oldest first. crm: the account's CRM
 * records ({ id, at, kind, text }). brain: brainExcerpts. Returns { facts, crm, brain, hash }. Pure.
 */
export function promiseCheckInputs({ promise, facts = [], crm = [], brain = [] }) {
  const since = t(promise?.said_at);
  const terms = deliverableTerms(`${promise?.deliverable ?? ''} ${promise?.fact ?? ''}`);
  const after = facts.filter(f => f && f.id !== promise?.claim_id && clean(f.text) && !/^[-—–\s]*transcript/i.test(String(f.text))
    && (!Number.isFinite(since) || t(f.at) >= since));
  const hit = (f) => mentions(`${f.text} ${f.quote ?? ''}`, terms) || PLAN_WORDS.test(`${f.text} ${f.quote ?? ''}`);
  // Ties (one call's facts share its date) break on the id, so the same facts always number the same.
  const byLatest = (a, b) => t(b.at) - t(a.at) || String(a.id ?? '').localeCompare(String(b.id ?? ''));
  const byOldest = (a, b) => t(a.at) - t(b.at) || String(a.id ?? a.claim_id ?? '').localeCompare(String(b.id ?? b.claim_id ?? ''));
  // What our side said about what we build and plan BEFORE the promise also says whether it is on the
  // roadmap ("this half we're doing report filters"): the latest few, from PROMISE_EARLIER_DAYS before.
  const earliest = Number.isFinite(since) ? since - PROMISE_EARLIER_DAYS * 86_400_000 : NaN;
  const before = Number.isFinite(since) ? facts.filter(f => f && f.id !== promise?.claim_id && f.side === 'ours' && clean(f.text)
    && t(f.at) < since && t(f.at) >= earliest && PLAN_WORDS.test(`${f.text} ${f.quote ?? ''}`)).sort(byLatest).slice(0, PROMISE_MAX_EARLIER) : [];
  const picked = [...before, ...[...after.filter(hit).sort(byLatest), ...after.filter(f => !hit(f)).sort(byLatest)].slice(0, PROMISE_MAX_FACTS)]
    .sort(byOldest);
  const F = picked.map((f, n) => ({ ref: `F${n + 1}`, claim_id: f.id ?? null, at: f.at ?? null, side: f.side === 'ours' ? 'us' : 'them',
    speaker: f.speaker ?? null, text: clean(f.text, 240), quote: clean(f.quote, 200), source_title: f.source_title ?? null,
    ...(Number.isFinite(since) && t(f.at) < since ? { before: true } : {}) }));
  const C = crm.filter(c => clean(c?.text)).sort(byOldest).slice(-PROMISE_MAX_CRM)
    .map((c, n) => ({ ref: `C${n + 1}`, id: c.id ?? null, at: c.at ?? null, kind: c.kind ?? 'record', text: clean(c.text, 600) }));
  const B = brain.map((b, n) => ({ ref: `B${n + 1}`, path: b.path, text: b.text }));
  const hash = createHash('sha1').update(JSON.stringify([PROMISE_CHECK_VERSION, promise?.deliverable ?? null, promise?.due_at ?? null,
    F.map(f => [f.claim_id, f.text]), C.map(c => [c.id, c.text]), B.map(b => [b.path, b.text])])).digest('hex').slice(0, 16);
  return { facts: F, crm: C, brain: B, hash };
}

/** The prompt for one promise. Pure. */
export function buildPromiseCheckPrompt({ ourCompany = 'our company', whatWeSell = '', account = null, promise, inputs }) {
  const system = `You check one promise ${ourCompany} made to a customer, from what is already on file. ${ourCompany} sells: ${whatWeSell || '(not described)'}.
Answer four questions, each "yes", "no" or "unknown", and name the records each answer rests on.

1. logged: is it in the CRM? "yes" only when a CRM record (C..) names this deliverable. When no CRM record names it, "no".
2. known_to_delivery: do the people who must deliver it know? They are our side other than whoever promised it: product,
   engineering, customer success, onboarding. Only facts after the promise count here and below. "yes" when a later fact (F..) shows one of them aware of it or working on it.
   "no" when a later fact shows one of them did not know it ("I'm not sure I know about that"), or the customer had to ask
   and nobody on our side could say. "unknown" when no later fact touches it.
3. on_roadmap: is it planned? "yes" when a Brain line (B..) or a fact from our side (before or after) says it is planned,
   being built or shipped. "no" when the Brain lists what we do not have or do not promise and this is in it, or a roadmap
   (a Brain file, or our side listing what is planned, before or after the promise) leaves it out. "unknown" when nothing on file says either way.
4. delivered: did they get it? "yes" when a later fact shows it live for them; "no" when a later fact shows it is still
   missing; "unknown" otherwise.
A "yes" always names records. A "no" names the records that show it, except logged, where "no" means none names it.
Never guess; what is not on file is "unknown". Answer with ONLY this JSON:
{"promise_check":{"logged":{"answer":"no","refs":[]},"known_to_delivery":{"answer":"no","refs":["F3"]},"on_roadmap":{"answer":"unknown","refs":[]},"delivered":{"answer":"unknown","refs":[]},"why":"one or two sentences"}}`;
  const p = promise ?? {};
  const lines = [
    `THE PROMISE${account ? ` (to ${account})` : ''}: ${p.deliverable ?? p.fact ?? ''}`,
    `  promised by ${p.promised_by ?? 'someone on our side'}${p.promised_to ? ` to ${p.promised_to}` : ''} on ${day(p.said_at)}${p.source_title ? ` (${p.source_title})` : ''}`,
    `  due: ${p.due_phrase ?? 'not said'}${p.due_at ? ` (${p.due_at})` : ''}`,
    ...(p.quote ? [`  words: "${p.quote}"`] : []),
    '',
    'FACTS ON THE ACCOUNT (us = our side, them = the customer; "before" = said before the promise, only for the roadmap):',
    ...(inputs.facts.length ? inputs.facts.map(f => `${f.ref} ${day(f.at)} ${f.side}${f.before ? ' (before)' : ''}${f.speaker ? ` ${f.speaker}` : ''}: ${f.text}${f.quote ? `  "${f.quote}"` : ''}${f.source_title ? `  [${f.source_title}]` : ''}`) : ['(none)']),
    '',
    'CRM RECORDS ON THE ACCOUNT:',
    ...(inputs.crm.length ? inputs.crm.map(c => `${c.ref} ${day(c.at)} ${c.kind}: ${c.text}`) : ['(none)']),
    '',
    'THE BRAIN (what we build, have and plan):',
    ...(inputs.brain.length ? inputs.brain.map(b => `${b.ref} ${b.path}:\n${b.text}`) : ['(nothing on file)']),
  ];
  return { system, user: lines.join('\n') };
}

/**
 * What code keeps of one answer: { logged, known_to_delivery, on_roadmap, delivered } each { answer, refs },
 * and why; null when there is no promise_check. A cited ref that does not exist is dropped; a "yes" left with
 * no ref, or a "no" with none (logged excepted), becomes "unknown". Pure.
 */
export function checkPromiseCheck(parsed, inputs) {
  const j = parsed && typeof parsed === 'object' ? parsed.promise_check : null;
  if (!j || typeof j !== 'object') return null;
  const known = new Set([...inputs.facts, ...inputs.crm, ...inputs.brain].map(x => x.ref));
  const out = {};
  for (const q of PROMISE_QUESTIONS) {
    const a = j[q] && typeof j[q] === 'object' ? j[q] : { answer: j[q] };
    let answer = String(a.answer ?? '').trim().toLowerCase();
    if (!ANSWERS.has(answer)) answer = 'unknown';
    const refs = [...new Set((Array.isArray(a.refs) ? a.refs : [a.refs]).flatMap(x => String(x ?? '').toUpperCase().match(/[FCB]\d+/g) ?? []))].filter(r => known.has(r));
    if (answer === 'yes' && !refs.length) answer = 'unknown';
    if (answer === 'no' && !refs.length && q !== 'logged') answer = 'unknown';
    out[q] = { answer, refs: answer === 'unknown' ? [] : refs };
  }
  return { ...out, why: clean(j.why, 300) };
}

/** The majority answer per question over several checks (nulls skipped); ties go to "unknown". Pure. */
export function majorityCheck(checks) {
  const ok = (checks ?? []).filter(Boolean);
  if (!ok.length) return null;
  const out = {};
  for (const q of PROMISE_QUESTIONS) {
    const tally = new Map();
    for (const c of ok) tally.set(c[q].answer, (tally.get(c[q].answer) ?? 0) + 1);
    const top = Math.max(...tally.values());
    const winners = [...tally.keys()].filter(k => tally.get(k) === top);
    const answer = winners.length === 1 ? winners[0] : 'unknown';
    const refs = [...new Set(ok.filter(c => c[q].answer === answer).flatMap(c => c[q].refs))];
    out[q] = { answer, refs: answer === 'unknown' ? [] : refs };
  }
  const why = ok.find(c => PROMISE_QUESTIONS.every(q => c[q].answer === out[q].answer))?.why ?? ok[0].why ?? null;
  return { ...out, why, votes: ok.length };
}

/** Check one promise. `ask(pass, model, system, user)` as the read's. Returns { verdict, answers, prompt }. */
export async function checkPromise({ ask, model, ourCompany, whatWeSell, account, promise, inputs, votes = PROMISE_CHECK_VOTES }) {
  const prompt = buildPromiseCheckPrompt({ ourCompany, whatWeSell, account, promise, inputs });
  const n = Math.max(1, Math.floor(votes) || 1);
  const answers = await Promise.all(Array.from({ length: n }, () => ask('promise_check', model, prompt.system, prompt.user)));
  return { verdict: majorityCheck(answers.map(a => checkPromiseCheck(a?.parsed, inputs))), answers, prompt };
}

/**
 * What is kept on the promise fact as metadata.promise_check: each answer, the records it rests on (claim
 * ids for facts, CRM record ids, Brain paths), the version and the inputs' hash. verdict null keeps every
 * answer "unknown", so it is not asked again until something changes. Pure.
 */
export function promiseCheckValue(verdict, inputs, { model = null, now = new Date() } = {}) {
  const byRef = new Map([
    ...inputs.facts.map(f => [f.ref, { fact_id: f.claim_id, at: f.at, text: f.text, source_title: f.source_title }]),
    ...inputs.crm.map(c => [c.ref, { crm_id: c.id, at: c.at, text: c.text }]),
    ...inputs.brain.map(b => [b.ref, { brain_path: b.path }]),
  ]);
  const value = { version: PROMISE_CHECK_VERSION, inputs_hash: inputs.hash, model, votes: verdict?.votes ?? 0,
    checked_at: (now instanceof Date ? now : new Date(now)).toISOString(), why: verdict?.why ?? null };
  for (const q of PROMISE_QUESTIONS) {
    const a = verdict?.[q] ?? { answer: 'unknown', refs: [] };
    value[q] = a.answer;
    value[`${q}_evidence`] = a.refs.map(r => byRef.get(r)).filter(Boolean);
  }
  return value;
}

/** Whether a promise's check on file still stands: this version, over the same inputs. Pure. */
export const promiseCheckCurrent = (value, hash = null) => !!value && typeof value === 'object'
  && Number(value.version) === PROMISE_CHECK_VERSION && (hash == null || value.inputs_hash === hash);
