// The loss reason, judged from the facts already filed (GET-1848).
//
// Why. The reason a buyer gives for not buying is usually said on a call, and the regular read already
// files it as a fact ("Evaluation stopped, not choosing anything for now", "Last day is in two weeks").
// The loss pass of GET-1847 re-read the last one or two conversations before the close, which on a real
// book are often a follow-up email, an auto-reply or paperwork, and the word rules then picked an old
// objection over the buyer's verdict. On a benchmark 14 of 21 misses had the right reason as a filed fact.
//
// So the reason is a judgment over the deal's facts, never a read: one small ask per lost deal, over the
// buyer's facts in the months before the close (each with its date, kind and words). No transcript is
// read again. The answer names the fact it rests on, and code keeps it only when that fact exists.
// A logic change bumps LOSS_JUDGE_VERSION, and a deal judged by an older version is judged again.
//
//   judgeFacts          the facts the judge sees for one deal (pure)
//   buildLossJudgePrompt / checkLossJudge   the prompt, and what code keeps of the answer (pure)
//   judgeLoss           one ask; { verdict, answer }
//   lossJudgeFact       the claim value, filed as deal.loss_reason_stated.judge (pure)
//
// It files under the stated-reason prefix, so the close records pick it up with no new wiring, and
// primaryLossReason prefers it over a single conversation's read (it saw those too).

import { createHash } from 'node:crypto';
import { LOSS_REASONS } from '../services/lossReason.mjs';
import { LOSS_REASON_STATED_PREFIX, STATED_KINDS } from './lossReason.mjs';

const DAY = 86_400_000;
/** The version of the judge. Bump it when the prompt or the selection changes: older verdicts are judged again. */
export const LOSS_JUDGE_VERSION = 4;
/** The one claim on the deal that holds the judged reason. */
export const LOSS_JUDGE_PROPERTY = `${LOSS_REASON_STATED_PREFIX}judge`;
/** How far back before the close the judge looks. */
export const JUDGE_LOOKBACK_DAYS = 180;
/** At most this many facts go to the judge, the latest first. */
export const JUDGE_MAX_FACTS = 160;
/** How many times a deal is judged the first time; the majority kind wins (GET-1855: the same facts, the same answer). */
export const JUDGE_VOTES = 3;
const LABEL = Object.fromEntries(LOSS_REASONS.map(r => [r.key, r.label]));

// What a fact can carry about why a deal ended. Pains, goals, requirements and product questions are
// how they evaluated, not why they stopped; they are left out so the verdict is not buried.
const KEEP = new Set(['objection', 'objections', 'risk_signal', 'blocker', 'competitor', 'status_quo', 'budget', 'timeline',
  'general', 'relationship', 'authority', 'buying_signal', 'decision']);

const t = (iso) => (iso ? Date.parse(iso) : NaN);
const clean = (s, n = 300) => { const x = String(s ?? '').replace(/\s+/g, ' ').trim(); return x ? (x.length > n ? `${x.slice(0, n - 1)}…` : x) : null; };
const toolOf = (ref) => /^source:\/\/([a-z0-9_-]+)\//i.exec(String(ref ?? ''))?.[1]?.toLowerCase() ?? null;
const EMAIL = new Set(['gmail', 'outlook', 'email']);

/**
 * The facts the judge reads for one deal: the buyer's facts (never our side's, never a transcript dump)
 * said from JUDGE_LOOKBACK_DAYS before the close to a day after it, the latest JUDGE_MAX_FACTS, oldest
 * first, numbered F1.. . claims: evidenceFromClaim's shape { id, category, content, quote, at, speaker,
 * side, source_ref }. stated: the per-conversation reasons the GET-1847 read filed, added as facts.
 * isOurs(claim) -> true drops a claim. Pure.
 */
export function judgeFacts({ claims = [], stated = [], closedAt, isOurs = () => false }) {
  const close = t(closedAt);
  if (!Number.isFinite(close)) return [];
  const from = close - JUDGE_LOOKBACK_DAYS * DAY, until = close + DAY;
  const seen = new Set();
  const out = [];
  for (const c of claims) {
    const at = t(c?.at);
    const cat = String(c?.category ?? '').toLowerCase();
    if (!Number.isFinite(at) || at < from || at > until || !KEEP.has(cat)) continue;
    if (String(c?.side ?? '').toLowerCase() === 'ours' || cat.startsWith('our_') || isOurs(c)) continue;
    const text = clean(c.content, 240);
    // A transcript stored as a fact is a document, not a fact.
    if (!text || /^[-—–\s]*transcript/i.test(text)) continue;
    const key = `${String(c.at).slice(0, 10)}|${text.toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ claim_id: c.id ?? null, at: c.at, category: cat, text, quote: clean(c.quote, 240), speaker: c.speaker ?? null,
      source_ref: c.source_ref ?? null, via: EMAIL.has(toolOf(c.source_ref)) ? 'email' : toolOf(c.source_ref) ? 'call' : 'note' });
  }
  for (const s of stated ?? []) {
    if (!s || s.judged || !STATED_KINDS.includes(s.kind)) continue;
    const at = t(s.said_at);
    if (!Number.isFinite(at) || at < from || at > until) continue;
    out.push({ claim_id: s.id ?? null, at: s.said_at, category: 'reason_read', text: clean(`Read as ${s.kind}${s.competitor ? ` (${s.competitor})` : ''}: ${s.text ?? ''}`, 240),
      quote: clean(s.quote, 240), speaker: null, source_ref: s.source_ref ?? null, via: EMAIL.has(toolOf(s.source_ref)) ? 'email' : 'call' });
  }
  const latest = out.sort((a, b) => t(b.at) - t(a.at) || String(a.claim_id).localeCompare(String(b.claim_id))).slice(0, JUDGE_MAX_FACTS);
  return latest.reverse().map((f, i) => ({ ...f, ref: `F${i + 1}` }));
}

/**
 * A fingerprint of what the judge saw: the facts' dates, kinds and words, in order. The same facts give the
 * same hash, so a deal is judged again only when its facts or the judge's version change (GET-1855). Pure.
 */
export function judgeFactsHash(facts = []) {
  const h = createHash('sha1');
  for (const f of facts) h.update(`${String(f.at ?? '').slice(0, 10)}|${f.category}|${f.text}|${f.quote ?? ''}\n`);
  return h.digest('hex').slice(0, 16);
}

/**
 * The majority of several verdicts: the kind (and for a competitor, the vendor) most answers gave. Ties go to
 * the kind with more "stated" answers, then the kind's name, so the pick never depends on answer order.
 * Returns the first verdict of the winning kind with { votes: { kind: n } }, or null when no answer gave a
 * reason, or when "none" won outright. Pure.
 */
export function majorityVerdict(verdicts = [], asked = verdicts.length) {
  const keyOf = (v) => (v.kind === 'competitor' && v.competitor ? `competitor:${String(v.competitor).toLowerCase()}` : v.kind);
  const groups = new Map();
  for (const v of verdicts) {
    if (!v) continue;
    const k = keyOf(v);
    const g = groups.get(k) ?? { key: k, n: 0, stated: 0, first: v };
    g.n++; if (v.basis === 'stated') g.stated++;
    groups.set(k, g);
  }
  const votes = {};
  for (const g of groups.values()) votes[g.key] = g.n;
  const none = asked - [...groups.values()].reduce((a, g) => a + g.n, 0);
  if (none) votes.none = none;
  const best = [...groups.values()].sort((a, b) => b.n - a.n || b.stated - a.stated || a.key.localeCompare(b.key))[0];
  if (!best || none > best.n) return null;
  return { ...best.first, votes };
}

/** The prompt. deal: { name?, outcome, closed_at }. facts: judgeFacts'. Pure. */
export function buildLossJudgePrompt({ ourCompany, whatWeSell = '', deal = {}, competitorNames = [], facts = [] }) {
  const close = String(deal.closed_at ?? '').slice(0, 10);
  const system = `You judge why one deal that ${ourCompany} lost did not close. ${ourCompany} sells: ${whatWeSell || '(not described)'}.
You do not read conversations. You read the facts already filed from the buyer's calls and emails, each with its
date, how it was said (call or email), its kind and its words. Your one job: name the reason the deal ended.

THE DEAL
${deal.name ? `"${deal.name}"` : 'A deal'}: ${deal.outcome === 'no_decision' ? 'closed with no decision' : 'closed lost'} on ${close}

KNOWN COMPETITORS (on file; a competitor may also be one not listed)
${competitorNames.length ? competitorNames.slice(0, 60).join(', ') : '(none on file)'}

HOW TO JUDGE
1. Look for the buyer's VERDICT: what they said about the decision itself, usually on the last call or two.
   "We stopped the evaluation", "not choosing anything for now", "decided not to decide this year", "we chose X",
   "X covers enough", "keeping our spreadsheet", "finance cut every new tool", "can't take on another rollout this
   half", "my last day is in two weeks". The latest verdict before the close wins.
2. A concern raised while they evaluated (security questions, adoption worries, "how is this different from a
   template", vendor size, a competitor mentioned in passing, a cheaper deck they skimmed) is NOT the reason,
   unless a fact says that concern is why they stopped.
3. Reading a verdict:
   no_decision    the evaluation stalled, stopped or was parked with no decision made: nobody owns it, "not a no,
                  just not now", "we'll discuss internally", unsure they are ready to change, other projects
                  (a migration, a launch) taking the same people while it drifts. No competitor chosen and no
                  money taken away. Other priorities mentioned as background are still no_decision
   status_quo     they said they keep their current way (spreadsheets, templates, an in-house build, a tool for
                  another job) and buy nothing; no vendor that does what we do
   timing         the buyer's verdict itself is a decision to wait for a named time: "we can't take on another
                  rollout this half, revisit next year", "after the migration we'll buy". A decision with a when,
                  not a drift
   budget         money: price, a budget cut or freeze, layoffs, finance stopping new tools, "money is tight"
   competitor     they chose, switched to, or say an existing vendor's module does what we do (name it)
   champion_left  the person driving it leaves or left, and the deal ended with them
   security       security, legal, compliance or privacy is the stated reason it ended
   objection      a concern about our product that a fact says is why, none of the above
   none           no fact gives a reason
4. A vendor the buyer already pays for that now covers what we do (it added the feature, ran a session on its
   module, the team is trying it, it "might be enough") outweighs hesitation about readiness, bandwidth,
   priorities or general spend: they had an alternative in hand, so it is competitor, named. This also holds
   when the buyer ends by saying they will review, test, or give a real trial to that existing vendor's module
   first (even alongside "talk to colleagues", "cannot commit", or readiness doubts): choosing to evaluate an
   included module instead of buying us is competitor, named. Spend pressure that points at that vendor
   ("we already pay a lot for CS tooling, mostly X") is the same, not budget.
5. Facts marked "reason_read" are a single conversation's earlier reading. Weigh them like any fact; they can be
   wrong when that conversation was a follow-up email.
6. The deal WAS lost, so name a reason whenever any fact points to one. With no stated verdict, take the
   strongest hint and mark it "inferred". The strongest hints, in order: a vendor they already pay for that now
   includes or covers what we do (they are trying it, looking at it, it "might be enough", its renewal brings it)
   is competitor, named; money pressure (spend flagged, cuts) is budget; the champion leaving is champion_left;
   then a stall is no_decision. Use "none" only when no fact points anywhere.
7. Resolving unnamed or bundled vendors: if the verdict refers to an existing tool generically ("our CS platform",
   "their bundled onboarding module", "a tool we already pay for"), check earlier facts on this account and
   KNOWN COMPETITORS for the specific vendor name and put that exact name in "competitor". Never write a
   placeholder like "unnamed CS platform", "existing vendor", or "bundled module" when an account fact names
   the vendor.

Answer with ONE JSON object and nothing else:
{"loss_judgment": {"kind": "<one kind>", "competitor": "<vendor name, only for competitor, else null>",
 "basis": "stated" or "inferred", "facts": ["F12"], "why": "<one short line: the reason, plainly>"}}`;
  const rows = facts.map(f => `${f.ref} · ${String(f.at).slice(0, 10)} · ${f.via} · ${f.category}${f.speaker ? ` · ${f.speaker}` : ''}: ${f.text}${f.quote && f.quote !== f.text ? ` | said: "${f.quote}"` : ''}`);
  const user = `FACTS (oldest first)\n${rows.join('\n') || '(none)'}`;
  return { system, user };
}

const PLACEHOLDER_COMPETITOR_RE = /^(?:null|none|unknown|n\/a)$|^(?:unnamed|unspecified|unknown)\b|^(?:existing|bundled|their|our|current)\s+(?:cs\s+)?(?:vendor|tool|platform|module|solution)\b/i;
const escapeRe = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * When the judge says `kind: "competitor"` with a missing or generic placeholder name ("unnamed CS
 * platform"), resolve it to the unique known competitor named in this account's facts (preferring
 * competitor-categorized facts, then all account facts). Pure.
 */
function resolveAccountCompetitor(facts, competitorNames = []) {
  const candidates = [...new Set((competitorNames ?? []).map(n => String(n ?? '').trim()).filter(n => n.length >= 3))];
  if (!candidates.length || !facts?.length) return null;
  const matchIn = (subset) => {
    const corpus = subset.map(f => `${f.text ?? ''} ${f.quote ?? ''}`).join('\n');
    const hits = candidates.filter(name => new RegExp(`(?<![\\p{L}\\p{N}])${escapeRe(name)}(?![\\p{L}\\p{N}])`, 'iu').test(corpus));
    return hits.length === 1 ? hits[0] : null;
  };
  const compFacts = facts.filter(f => f.category === 'competitor');
  return (compFacts.length ? matchIn(compFacts) : null) ?? matchIn(facts);
}

/**
 * What code keeps of the answer: { kind, competitor, facts: [the cited facts], why } or null. Null when there
 * is no loss_judgment, the kind is "none" or unknown, or it cites no fact that exists. Pure.
 */
export function checkLossJudge(parsed, facts = [], { competitorNames = [] } = {}) {
  const j = parsed && typeof parsed === 'object' ? parsed.loss_judgment : null;
  if (!j || typeof j !== 'object') return null;
  const kind = String(j.kind ?? '').trim().toLowerCase();
  if (!STATED_KINDS.includes(kind)) return null;
  const refs = (Array.isArray(j.facts) ? j.facts : [j.facts]).flatMap(x => String(x ?? '').toUpperCase().match(/F\d+/g) ?? []);
  const cited = facts.filter(f => refs.includes(f.ref));
  if (!cited.length) return null;
  const raw = kind === 'competitor' ? clean(j.competitor, 120) : null;
  const explicit = raw && !PLACEHOLDER_COMPETITOR_RE.test(raw) ? raw : null;
  const competitor = kind === 'competitor' ? (explicit ?? resolveAccountCompetitor(facts, competitorNames)) : null;
  // Stated when a fact holds the buyer's verdict, inferred when the judge read it from hints (GET-1848).
  const basis = String(j.basis ?? '').trim().toLowerCase() === 'stated' ? 'stated' : 'inferred';
  return { kind, competitor, basis, facts: cited, why: clean(j.why, 300) };
}

/**
 * Judge one deal. `ask(pass, model, system, user)` is the read's ask (makeEngineV2Ask, or the CLI's).
 * Returns { verdict, answer, facts }; verdict null when the facts give no reason, and no ask is made
 * when there are no facts.
 */
export async function judgeLoss({ ask, model, deal, facts, competitorNames = [], ourCompany = 'our company', whatWeSell = '', votes = JUDGE_VOTES }) {
  if (!facts?.length) return { verdict: null, answer: null, answers: [], facts: [] };
  const p = buildLossJudgePrompt({ ourCompany, whatWeSell, deal, competitorNames, facts });
  // Several asks, the majority kind wins (GET-1855): one answer can flip on a close call, three rarely do.
  const n = Math.max(1, Math.floor(votes) || 1);
  const answers = await Promise.all(Array.from({ length: n }, () => ask('loss_judge', model, p.system, p.user)));
  const verdict = majorityVerdict(answers.map(a => checkLossJudge(a?.parsed, facts, { competitorNames })), n);
  return { verdict, answer: answers[0] ?? null, answers, facts };
}

/**
 * The value of the deal's judged-reason claim (LOSS_JUDGE_PROPERTY). verdict null files kind "none" with
 * the version, so the deal is not judged again until the version changes. The quote, source and date are
 * the latest cited fact's. Pure.
 */
export function lossJudgeFact(verdict, { deal, factCount = 0, factsHash = null, model = null, marketEntityId = null, canonicalName = null, now = new Date() }) {
  const base = { judged: true, judge_version: LOSS_JUDGE_VERSION, read_by: 'engine_v2_loss_judge', model, fact_count: factCount, facts_hash: factsHash,
    votes: verdict?.votes ?? null,
    deal_id: deal.deal_id, outcome: deal.outcome ?? null, closed_at: deal.closed_at ?? null,
    filed_at: (now instanceof Date ? now : new Date(now)).toISOString() };
  if (!verdict) return { ...base, kind: 'none', label: 'No reason in the filed facts' };
  const last = [...verdict.facts].sort((a, b) => t(b.at) - t(a.at))[0];
  return {
    ...base,
    kind: verdict.kind,
    label: LABEL[verdict.kind] ?? verdict.kind,
    competitor: verdict.competitor ? { name: canonicalName ?? verdict.competitor, said_as: verdict.competitor, market_entity_id: marketEntityId ?? null } : null,
    basis: verdict.basis ?? 'inferred',
    why: verdict.why ?? last.text,
    quote: last.quote ?? last.text,
    source_ref: last.source_ref ?? null,
    said_at: last.at ?? null,
    fact_ids: verdict.facts.map(f => f.claim_id).filter(Boolean),
  };
}

/**
 * Whether a deal's judged claim value is current: the same version and, when given, the same facts (their
 * hash). A missing one is not. Then the answer stands and the judge is not asked again. Pure.
 */
export const lossJudgeCurrent = (value, factsHash = null) => !!value && typeof value === 'object' && value.judged === true
  && Number(value.judge_version) === LOSS_JUDGE_VERSION && (factsHash == null || value.facts_hash === factsHash);
