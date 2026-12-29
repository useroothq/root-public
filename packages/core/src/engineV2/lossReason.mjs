// The reason they gave (GET-1847): one small pass that reads the last conversations before a deal was
// lost and files the reason the BUYER gave for not buying, in their words.
//
// Why a pass of its own. The main loss reason (services/lossReason.mjs) picked from facts filed for
// other purposes with word rules, and on a benchmark it matched the answer key on 10 of 36 lost deals:
// a no-decision deal got "security" from an old question, a competitor loss got "budget" from a rep's
// remark. A reader that sees the whole last conversation and is asked one question does better.
//
// It only runs when the conversation is on a deal that did not close (lossDealsFor), so a normal read
// costs nothing extra. Its answer is optional: a model that does not give one (an older extraction
// model) leaves the deal on the rules, and every other fact of the read is filed as before.
//
//   lossDealsFor      which of an account's deals this conversation can explain (pure)
//   lossReadLines     a transcript as the numbered lines and roster the pass reads (pure)
//   buildLossReasonPrompt / checkLossReason   the prompt, and what code keeps of the answer (pure)
//   readLossReason    one ask; null when the conversation gives no reason
//   lossReasonFact / fileLossReasons   the fact on the deal: deal.loss_reason_stated.<conversation>
//   statedReasonFromClaim   a filed fact as primaryLossReason reads it (pure)

import { createHash } from 'node:crypto';
import { transcriptOf, rosterFor, pairUnknownSpeaker, toLines, renderLines, renderRoster } from './lines.mjs';
import { findQuote } from './check.mjs';
import { LOSS_REASONS } from '../services/lossReason.mjs';
import { assertClaims } from '../db/claims.js';
import { resolveMarketEntity } from '../db/marketEntities.js';

const DAY = 86_400_000;
/** A conversation this many days before a lost deal's close (or up to a day after) can explain it. */
export const LOSS_READ_DAYS = 45;
/** The deals a loss read is for: closed and not won. */
export const LOST_OUTCOMES = new Set(['lost', 'no_decision']);
/** Every stated reason is one claim on the deal, one per conversation: this prefix, then the conversation's key. */
export const LOSS_REASON_STATED_PREFIX = 'deal.loss_reason_stated.';
/** The kinds a stated reason can have: the loss keys, less "unexplained" (a stated reason is never that). */
export const STATED_KINDS = LOSS_REASONS.map(r => r.key).filter(k => k !== 'unexplained');
const LABEL = Object.fromEntries(LOSS_REASONS.map(r => [r.key, r.label]));

const clean = (s, n = 400) => { const x = String(s ?? '').replace(/\s+/g, ' ').trim(); return x ? (x.length > n ? `${x.slice(0, n - 1)}…` : x) : null; };

/** The claim property for one conversation's stated reason on a deal. Pure. */
export const lossReasonProperty = (sourceRef) => `${LOSS_REASON_STATED_PREFIX}${createHash('sha1').update(String(sourceRef ?? '')).digest('hex').slice(0, 16)}`;

/**
 * The deals a conversation on `date` can explain: closed and not won, said within LOSS_READ_DAYS before
 * the close or up to a day after it. deals: [{ deal_id, outcome, closed_at, name? }]. Pure.
 */
export function lossDealsFor(deals, date) {
  const at = Date.parse(String(date ?? ''));
  if (!Number.isFinite(at)) return [];
  return (deals ?? []).filter(d => {
    const close = Date.parse(String(d?.closed_at ?? ''));
    return d?.deal_id && LOST_OUTCOMES.has(d.outcome) && Number.isFinite(close) && at <= close + DAY && at >= close - LOSS_READ_DAYS * DAY;
  });
}

/**
 * A transcript as the pass reads it: { lines, roster }, with speakers matched to the people as the full
 * read matches them (peopleFor's people). Null when there is no transcript. Pure.
 */
export function lossReadLines({ content, people = [] }) {
  const turns = transcriptOf(content);
  if (!turns) return null;
  const { roster, refOf } = rosterFor(turns, people);
  pairUnknownSpeaker(roster, refOf);
  return { lines: toLines(turns, refOf), roster };
}

/** The prompt. deals: [{ name?, outcome, closed_at }]; competitorNames: the competitors on file. Pure. */
export function buildLossReasonPrompt({ ourCompany, whatWeSell = '', date = '', sourceType = 'call', deals = [], competitorNames = [], roster, lines }) {
  const dealLines = deals.map(d => `- ${d.name ? `"${d.name}"` : 'a deal'}: ${d.outcome === 'no_decision' ? 'closed with no decision' : 'closed lost'} on ${String(d.closed_at ?? '').slice(0, 10)}`).join('\n') || '- a deal that was lost';
  const system = `You read one conversation for ${ourCompany}. ${ourCompany} sells: ${whatWeSell || '(not described)'}.
The deal below did not close, and this is one of the last conversations before it closed. Your one job:
file the reason THE BUYER gave for not buying, in their own words, if they gave one here.

THE DEAL
${dealLines}

KNOWN COMPETITORS (on file; a competitor may also be one not listed)
${competitorNames.length ? competitorNames.slice(0, 60).join(', ') : '(none on file)'}

PEOPLE (refs; "our workspace" is our side, everyone else is the buyer's side unless the conversation shows otherwise)
${renderRoster(roster)}

THE RULES
1. Only the buyer's words count. A line our side spoke is never the reason, even when one of our people
   guesses at it ("sounds like budget is tight?") or sums it up. Quote the buyer.
2. A question or a hypothetical is not a reason: "what if our budget gets cut?", "if budget were cut
   we'd pause", "would you support SSO?", "some teams might push back on price".
3. A vendor they tried long ago, used at a previous job, or tried and dropped or turned down is not who
   beat us. Only a vendor they are choosing, switching to, or say does the job now is.
4. A competitor they say already does the job ("their module covers it", "we already pay for it and it
   is enough", "the renewal includes it") is that competitor, with its name: not budget, not status quo.
5. "Nobody decided", "nobody wants to own it", "revisit next year", "parked", "shelved", "maybe at the
   next offsite", with no competitor chosen and no money taken away, is no_decision.
6. When the buyer gives several, file the one they give as the reason at the end of the conversation.
7. Nothing in this conversation in the buyer's words that says why they did not buy: kind "none".

THE KINDS
  competitor     they chose or keep a vendor that does what we do (name it in "competitor")
  budget         money: the price, a budget cut or freeze, layoffs, finance stopping new tools
  timing         a named other priority comes first (a migration, a reorg, a launch), they say so
  status_quo     they keep doing it their own way: spreadsheets, an in-house build, their own process,
                 a tool for another job; no vendor that does what we do
  champion_left  the person driving it left or moved on
  security       security, legal, compliance, privacy, data leaving the building, a failed review
  no_decision    nobody decided or owns it; parked, shelved, revisit later (rule 5)
  objection      a concern about our product they say is why, that is none of the above
  none           no reason given here in the buyer's words

Answer with ONE JSON object and nothing else:
{"loss_reason": {"kind": "<one kind>", "competitor": "<vendor name, only for competitor, else null>",
 "quote": "<the buyer's exact words, copied from one line>", "lines": ["L12"], "speaker": "<ref>",
 "why": "<one short line: the reason, plainly>"}}
or, when there is none: {"loss_reason": {"kind": "none"}}`;
  const user = `CONVERSATION (${sourceType}${date ? ` · ${String(date).slice(0, 10)}` : ''})\n${renderLines(lines)}`;
  return { system, user };
}

/**
 * What code keeps of the answer: { kind, competitor, quote, lines, speaker, speaker_ref, why } or null.
 * Null when the answer has no loss_reason (an older model), says "none", names a kind we do not know,
 * or quotes words that are not in the conversation or that our side said. Pure.
 */
export function checkLossReason(parsed, { lines = [], roster = [] } = {}) {
  const r = parsed && typeof parsed === 'object' ? parsed.loss_reason : null;
  if (!r || typeof r !== 'object') return null;
  const kind = String(r.kind ?? '').trim().toLowerCase();
  if (!STATED_KINDS.includes(kind)) return null;
  const quote = clean(r.quote, 600);
  if (!quote) return null;
  const cited = new Set((Array.isArray(r.lines) ? r.lines : [r.lines]).map(x => String(x ?? '').trim()).filter(Boolean));
  const scope = cited.size ? lines.filter(l => cited.has(l.id)) : [];
  const at = (scope.length ? findQuote(scope, quote) : null) ?? findQuote(lines, quote);
  if (!at) return null;
  // Only the buyer's words count: the line the quote is on must not be ours.
  const by = roster.find(p => p.ref === at.ref) ?? null;
  if (!by || by.side === 'us') return null;
  const competitor = kind === 'competitor' ? clean(r.competitor, 120) : null;
  return {
    kind, competitor: competitor && !/^(null|none|unknown|n\/a)$/i.test(competitor) ? competitor : null,
    quote, lines: [at.id], speaker: by.name ?? null, speaker_ref: by.ref, why: clean(r.why, 300),
  };
}

/**
 * Ask once. Returns { reason, answer } (reason null when there is none). `ask(pass, model, system, user)`
 * is the read's own ask (makeEngineV2Ask, or the CLI's).
 */
export async function readLossReason({ ask, model, lines, roster, deals = [], competitorNames = [], ourCompany, whatWeSell, date, sourceType }) {
  if (!lines?.length) return { reason: null, answer: null };
  const p = buildLossReasonPrompt({ ourCompany, whatWeSell, date, sourceType, deals, competitorNames, roster, lines });
  const answer = await ask('loss_reason', model, p.system, p.user);
  return { reason: checkLossReason(answer?.parsed, { lines, roster }), answer };
}

/**
 * The value of a deal's stated-reason claim. Pure.
 * reason: checkLossReason's, or null for a conversation read that gave none (kind "none": a marker, so a
 * re-run knows it was read; never a reason); deal: { deal_id, outcome, closed_at }; marketEntityId: the competitor's.
 */
export function lossReasonFact(reason, { deal, sourceRef, title = null, occurredAt = null, marketEntityId = null, canonicalName = null, now = new Date() }) {
  if (!reason) {
    return { kind: 'none', label: 'No reason given in this conversation', source_ref: sourceRef, source_title: title, said_at: occurredAt,
      deal_id: deal.deal_id, outcome: deal.outcome ?? null, closed_at: deal.closed_at ?? null, read_by: 'engine_v2_loss_reason',
      filed_at: (now instanceof Date ? now : new Date(now)).toISOString() };
  }
  return {
    kind: reason.kind,
    label: LABEL[reason.kind] ?? reason.kind,
    competitor: reason.competitor ? { name: canonicalName ?? reason.competitor, said_as: reason.competitor, market_entity_id: marketEntityId ?? null } : null,
    why: reason.why ?? null,
    quote: reason.quote,
    lines: reason.lines ?? [],
    speaker: reason.speaker ?? null,
    source_ref: sourceRef,
    source_title: title,
    said_at: occurredAt,
    deal_id: deal.deal_id,
    outcome: deal.outcome ?? null,
    closed_at: deal.closed_at ?? null,
    read_by: 'engine_v2_loss_reason',
    filed_at: (now instanceof Date ? now : new Date(now)).toISOString(),
  };
}

/**
 * File one conversation's stated reason on each deal it explains, one claim per deal per conversation
 * (lossReasonProperty), replaced on a re-read. A read that found no reason files the "none" marker in
 * its place, so an earlier reason from the same conversation does not stand and a re-run skips it. The
 * competitor is resolved to its market entity where it can be. Never throws on the competitor; throws
 * on a write that failed. Returns the number of deals given a reason.
 */
export async function fileLossReasons(sb, ws, { reason, deals = [], sourceRef, title = null, occurredAt = null, dry = false, resolve = resolveMarketEntity }) {
  if (!deals.length || !sourceRef) return 0;
  const property = lossReasonProperty(sourceRef);
  let market = null;
  if (reason?.competitor && !dry) {
    market = await Promise.resolve().then(() => resolve(sb, ws, 'competitor', reason.competitor, { seenAt: occurredAt ?? undefined })).catch(() => null);
  }
  let n = 0;
  for (const deal of deals) {
    const value = lossReasonFact(reason, { deal, sourceRef, title, occurredAt, marketEntityId: market?.entityId ?? null, canonicalName: market?.canonicalName ?? null });
    if (!dry) await assertClaims(sb, ws, deal.deal_id, { values: { [property]: value } });
    if (reason) n++;
  }
  return n;
}

/**
 * A filed stated-reason claim row ({ id, value, computed_at }) as primaryLossReason reads it:
 * { id, kind, competitor, competitor_entity_id, quote, text, source_ref, said_at }. Null for anything
 * that is not one. Pure.
 */
export function statedReasonFromClaim(row) {
  const v = row?.value;
  if (!v || typeof v !== 'object' || !STATED_KINDS.includes(v.kind)) return null;
  return {
    id: row.id ?? null,
    kind: v.kind,
    competitor: v.competitor?.name ?? null,
    competitor_entity_id: v.competitor?.market_entity_id ?? null,
    quote: v.quote ?? null,
    text: v.why ?? null,
    source_ref: v.source_ref ?? null,
    said_at: v.said_at ?? null,
    // Judged from the deal's facts (GET-1848, lossJudge.mjs): it saw every conversation, so it wins.
    ...(v.judged === true ? { judged: true, judge_basis: v.basis === 'stated' ? 'stated' : 'inferred' } : {}),
  };
}
