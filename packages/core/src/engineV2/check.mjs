// Conversation engine v2 (GET-1171): what code checks after each pass, and how changes apply.
// Nothing a model says is kept unless it holds up against the transcript and the roster.
//
// Pure: no database, no model.

import { normaliseHeadcount } from './headcount.mjs';
import { normaliseSource } from './dealSource.mjs';
import { normaliseCsTeam } from './csTeam.mjs';

const KINDS = new Set(['learned', 'question', 'response', 'ours', 'mention', 'relayed', 'todo', 'promise']);
const CERTAINTY = new Set(['committed', 'likely', 'exploring', 'hypothetical']);
const CHANGE = new Set(['updates', 'resolves', 'contradicts']);
// A promise on file (GET-1900) is changed (a new promise updates it) or taken back (withdraws), nothing else.
const PROMISE_CHANGE = new Set(['updates', 'withdraws']);
const READ_TYPES = new Set(['risk', 'opportunity', 'dynamic', 'gap', 'our_mistake']);

const squash = (s) => String(s ?? '').toLowerCase().normalize('NFKD').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

/** The JSON in a model's answer, after any <scan>…</scan>. Null when there is none. */
export function parseAnswer(text) {
  const t = String(text ?? '').replace(/<scan>[\s\S]*?<\/scan>/gi, '');
  const starts = [t.indexOf('{'), t.indexOf('[')].filter(i => i >= 0);
  if (!starts.length) return null;
  const start = Math.min(...starts);
  const end = Math.max(t.lastIndexOf('}'), t.lastIndexOf(']'));
  const body = t.slice(start, end + 1);
  try { return JSON.parse(body); } catch { /* repaired below */ }
  try { return JSON.parse(repairJson(body)); } catch { return null; }
}

/**
 * The one way a complete answer still fails to parse (GET-1633): a model quotes a phrase inside a
 * prose field with plain quote marks ("called it "the cheap option" and…"), or breaks a line inside
 * a string. Inside a string, a quote mark is the closing one only when the next non-space character
 * is , } ] or : — any other quote mark is escaped; raw line breaks become \n. Only ever runs on an
 * answer that did not parse. Pure.
 */
export function repairJson(json) {
  let out = '';
  let inString = false;
  for (let i = 0; i < json.length; i++) {
    const ch = json[i];
    if (!inString) {
      if (ch === '"') inString = true;
      out += ch;
      continue;
    }
    if (ch === '\\') { out += ch + (json[i + 1] ?? ''); i++; continue; }
    if (ch === '\n') { out += '\\n'; continue; }
    if (ch === '\r') continue;
    if (ch === '\t') { out += '\\t'; continue; }
    if (ch === '"') {
      let j = i + 1;
      while (j < json.length && /\s/.test(json[j])) j++;
      if (j >= json.length || ',}]:'.includes(json[j])) { inString = false; out += ch; }
      else out += '\\"';
      continue;
    }
    out += ch;
  }
  return out;
}

const lineNo = (id) => Number(String(id ?? '').replace(/^L/i, ''));

/** The lines an item cites, widened by `pad` on each side for a quote that runs over. */
function citedText(lines, ids, pad = 2) {
  const nums = (Array.isArray(ids) ? ids : []).map(lineNo).filter(n => Number.isInteger(n) && n > 0);
  if (!nums.length) return null;
  const from = Math.max(1, Math.min(...nums) - pad);
  const to = Math.min(lines.length, Math.max(...nums) + pad);
  return lines.slice(from - 1, to);
}

// Spoken filler a model leaves out when it copies a quote ("uh", "um", "like", "you know").
const FILLER = new Set(['uh', 'um', 'erm', 'ah', 'like', 'kind', 'of', 'you', 'know', 'i', 'mean', 'sort', 'so', 'yeah', 'just', 'actually', 'basically', 'right', 'okay', 'ok']);
const words = (s) => squash(s).split(' ').filter(Boolean);

/**
 * Where a quote is said: the line it starts on. Exact inside one line, or its content words in
 * order across that line and the next three, allowing the filler a model drops and a word or two
 * it tidied (85% of the quote's content words). Null when the words are not there: a paraphrase
 * is no quote.
 */
export function findQuote(scope, quote) {
  // A quote that skips words ("Our ACV is $900 now... then we have this cheap ID product") is
  // several parts (GET-1627). Models quote a long turn this way, and read as one quote it was
  // dropped: a quarter of the facts on real calls. Each part must hold, in order.
  const parts = String(quote ?? '').split(SKIP).filter(p => squash(p));
  if (parts.length > 1) return findSkippingQuote(scope, parts);
  return findOneQuote(scope, parts[0] ?? quote);
}

// "...", "....", or the one-character ellipsis, with the spaces around it.
const SKIP = /\s*(?:\.{3,}|…)\s*/;

/**
 * Where a part's content words run in `hay` (filler left out) at or after `from`: each word within
 * 12 of the last, 85% of them present, starting at the part's first word. The end, or -1. Pure.
 */
function partEnd(hay, content, from, maxStart = Infinity) {
  if (!content.length) return from;
  const need = Math.max(1, Math.ceil(content.length * 0.85));
  for (let s = hay.indexOf(content[0], from); s >= 0 && s < maxStart; s = hay.indexOf(content[0], s + 1)) {
    let cur = s + 1;
    let hit = 1;
    for (const w of content.slice(1)) {
      const at = hay.indexOf(w, cur);
      if (at >= 0 && at - cur <= 12) { hit++; cur = at + 1; }
    }
    if (hit >= need) return cur;
  }
  return -1;
}

// How far a quote may run past the line it starts on. Real speech is interrupted by one-word replies
// ("Mm.", "Yeah."), so a sentence often spans several lines (GET-1634).
const QUOTE_SPAN = 7;

/** A quote in parts: the first starts in a line, the rest follow it in order within that line and the next six. */
function findSkippingQuote(scope, parts) {
  const contents = parts.map(p => words(p).filter(w => !FILLER.has(w)));
  for (let i = 0; i < scope.length; i++) {
    const own = words(scope[i].text).filter(w => !FILLER.has(w)).length;
    const hay = words(scope.slice(i, i + QUOTE_SPAN).map(l => l.text).join(' ')).filter(w => !FILLER.has(w));
    const firstAt = contents[0].length ? hay.indexOf(contents[0][0]) : 0;
    if (firstAt < 0 || firstAt >= own) continue;
    let cur = 0;
    for (const c of contents) {
      cur = partEnd(hay, c, cur);
      if (cur < 0) break;
    }
    if (cur >= 0) return scope[i];
  }
  return null;
}

function findOneQuote(scope, quote) {
  const exact = squash(quote);
  if (!exact) return null;
  const content = words(quote).filter(w => !FILLER.has(w));
  const whole = scope.find(l => squash(l.text).includes(exact));
  if (whole) return whole;
  // Loose: the content words in order, starting in line i at ANY occurrence of the first word (in a
  // long turn the first word, "we" or "the deal", usually appears earlier too), each within 12 of the
  // last, 85% present. Anchoring on the first occurrence, with the first word itself bound to the
  // start of the line, rejected every quote that began more than about 12 words into a turn (GET-1634).
  if (!content.length) return null;
  for (let i = 0; i < scope.length; i++) {
    const own = words(scope[i].text).filter(w => !FILLER.has(w)).length;
    if (!own) continue;
    const hay = words(scope.slice(i, i + QUOTE_SPAN).map(l => l.text).join(' ')).filter(w => !FILLER.has(w));
    if (partEnd(hay, content, 0, own) >= 0) return scope[i];
  }
  return null;
}

/**
 * Read (and Interpret's missed) items, checked. Returns { kept, dropped: [{ item, reason }] }.
 *  - kind, about and speaker are real; ids are unique
 *  - the quote is in the cited lines (or, with no lines, anywhere), and said by the speaker
 *  - a learned item whose quote our side spoke becomes "ours"
 *  - change.of points to an open item, answers to an item of this conversation
 *  - because names at most 2 EARLIER kept items of this conversation (GET-1802); anything else is dropped
 *  - promises on file (GET-1900, [{ id, deliverable }]): a new promise may update one, our side may
 *    withdraw one; a promise said again (the same deliverable, no change) is dropped as a repeat
 *  - known records (GET-1900, pickKnown's [{ ref, id, name, kind, match }]): an "about" that is a known
 *    ref becomes that record's name ("c:" for a company, "x:" for a person or a mention) with about_id,
 *    about_kind and about_match, so filing lands on that record. Any other ref still has to be on the roster.
 */
/** The roster's refs in a text ("p1", "u2", "s1") written as the people's names. Pure. */
export function namesForRefs(text, refs) {
  return String(text).replace(/\b([pusk]\d{1,2})\b/g, (m, ref) => {
    const p = refs.get(ref);
    return p?.name && !/^speaker \d+$/i.test(p.name) ? p.name : m;
  });
}

export function checkItems(raw, { lines, roster, openIds = [], priorIds = [], frame = null, promises = [], known = [] }) {
  const same = new Set(frame?.same_side ?? []);
  const refs = new Map(roster.map(p => [p.ref, p]));
  const open = new Set(openIds);
  const onFile = new Map((promises ?? []).filter(p => p?.id).map(p => [p.id, p]));
  const knownBy = new Map((known ?? []).filter(k => k?.ref && k?.id).map(k => [k.ref, k]));
  const named = new Map([...knownBy, ...refs]);   // a known ref in a fact reads as their name, as a roster ref does
  const kept = [];
  const dropped = [];
  const seen = new Set(priorIds);
  const drop = (item, reason) => dropped.push({ item, reason });
  for (const it of Array.isArray(raw) ? raw : []) {
    if (!it || typeof it !== 'object') continue;
    const item = { ...it };
    if (!item.fact || !String(item.fact).trim()) continue;   // an empty item is nothing, not a drop
    // A ref is the reader's label, never words for a person: "Meet p1 next Wednesday" reads with their name.
    for (const f of ['fact', 'context']) if (item[f]) item[f] = namesForRefs(item[f], named);
    if (!item.kind) item.kind = 'learned';
    if (!KINDS.has(item.kind)) { drop(item, `unknown kind ${item.kind}`); continue; }
    if (!item.id || seen.has(item.id)) { drop(item, 'missing or repeated id'); continue; }
    if (!item.about && item.speaker && refs.has(item.speaker)) item.about = item.speaker;   // about the one who said it
    if (!item.about && item.quote) {
      const at = findQuote(citedText(lines, item.lines) ?? lines, item.quote) ?? findQuote(lines, item.quote);
      if (at?.ref) { item.about = at.ref; item.speaker ??= at.ref; }
    }
    // A known record by its ref (GET-1900): code resolves it to that record; never a name match.
    const k = knownBy.get(String(item.about ?? ''));
    if (k) {
      item.about = `${k.kind === 'company' && item.kind !== 'mention' ? 'c' : 'x'}:${k.name}`;
      item.about_id = k.id; item.about_kind = k.kind; item.about_match = k.match ?? null;
    } else { delete item.about_id; delete item.about_kind; delete item.about_match; }
    const about = String(item.about ?? '');
    if (!about.startsWith('c:') && !about.startsWith('x:') && !refs.has(about)) { drop(item, `about ${about || '(none)'} is not on the roster`); continue; }
    // Someone talked about but not in the room: what is said about them is a mention.
    if (about.startsWith('x:') && (item.kind === 'learned' || item.kind === 'question')) item.kind = 'mention';
    const quote = String(item.quote ?? '').trim();
    if (quote) {
      // In the cited lines first, then anywhere: a wrong line number is not a wrong quote.
      const at = findQuote(citedText(lines, item.lines) ?? lines, quote) ?? findQuote(lines, quote);
      if (!at) { drop(item, 'quote not in the conversation'); continue; }
      if (!citedText(lines, item.lines)?.includes(at)) item.lines = [at.id, at.id];
      const spokenBy = at.ref;
      if (item.speaker && spokenBy && item.speaker !== spokenBy) item.speaker = spokenBy;   // the line says who spoke
      if (!item.speaker) item.speaker = spokenBy;
      if (item.kind === 'learned' && refs.get(spokenBy)?.side === 'us' && !about.startsWith('x:')) item.kind = 'ours';
      // A question inside one team is the team planning, not a buyer asking.
      if (item.kind === 'question' && same.has(spokenBy)) item.kind = refs.get(spokenBy)?.side === 'us' ? 'ours' : 'learned';
    } else if (item.speaker && !refs.has(item.speaker)) {
      item.speaker = null;
    }
    // A question is about who asked it; a response is about who answered it — never the listener (#642).
    if (item.kind === 'question' && item.speaker && refs.has(item.speaker) && (refs.get(about)?.side === 'us' || same.has(about))) {
      item.about = item.speaker;
    }
    if (item.kind === 'response' && item.speaker && refs.has(item.speaker) && refs.get(about)?.side === 'them' && !same.has(about)) {
      item.about = item.speaker;
    }
    // A promise (GET-1856) is ours to keep: one their side made is a to-do of theirs, never a promise of ours.
    // The reader's own words say it: a to-do of ours written as "Promised …" is a promise (GET-1856).
    if (item.kind === 'todo' && /^promised\b/i.test(String(item.fact).trim()) && item.speaker && (refs.get(item.speaker)?.side === 'us' || same.has(item.speaker))) {
      item.kind = 'promise';
      if (item.about === item.speaker) delete item.about;
    }
    // One with no speaker we can place is a statement of ours, not a promise anyone can be held to.
    if (item.kind === 'promise' && item.speaker && refs.get(item.speaker)?.side === 'them' && !same.has(item.speaker)) {
      item.kind = 'todo';
      item.about = item.speaker;   // a to-do is on who must do it, not who it was promised to
    } else if (item.kind === 'promise' && !(item.speaker && (refs.get(item.speaker)?.side === 'us' || same.has(item.speaker)))) {
      item.kind = 'ours';
    }
    if (item.kind === 'promise') {
      item.deliverable = String(item.deliverable ?? '').replace(/\s+/g, ' ').trim().slice(0, 140) || String(item.fact).trim().slice(0, 140);
      item.by = String(item.by ?? '').replace(/\s+/g, ' ').trim().slice(0, 60) || null;
    } else { delete item.deliverable; delete item.by; }
    if (item.certainty && !CERTAINTY.has(item.certainty)) delete item.certainty;
    if (item.kind !== 'learned') delete item.certainty;
    if (item.change) {
      const c = item.change;
      const ok = onFile.has(c?.of)
        ? PROMISE_CHANGE.has(c.type) && (c.type === 'updates' ? item.kind === 'promise' : ['ours', 'response', 'promise'].includes(item.kind))
        : CHANGE.has(c?.type) && open.has(c?.of);
      if (!ok) delete item.change;
    }
    // A promise already on file, said again: nothing new to file (GET-1900).
    if (item.kind === 'promise' && !item.change) {
      const same_ = [...onFile.values()].find(p => squash(p.deliverable) && squash(p.deliverable) === squash(item.deliverable));
      if (same_) { drop(item, `repeats promise ${same_.id}`); continue; }
    }
    if (item.when && !/^\d{4}-\d{2}-\d{2}$/.test(String(item.when))) delete item.when;
    // Relayed (GET-1174): who first said it and the answer worked out stay as short text; on any
    // other kind they mean nothing.
    if (item.kind === 'relayed') {
      item.from = String(item.from ?? '').trim().slice(0, 80) || null;
      item.answer = String(item.answer ?? '').trim().slice(0, 240) || null;
    } else { delete item.from; delete item.answer; }
    // Headcount (GET-1838): the company's size, on a learned fact about a company only, as a number
    // or { min, max }. Anything else the reader put there is dropped, never guessed at.
    if (item.headcount != null) {
      const hc = item.kind === 'learned' && String(item.about ?? '').startsWith('c:') ? normaliseHeadcount(item.headcount) : null;
      if (hc == null) delete item.headcount; else item.headcount = hc;
    }
    // The company's CS team size (GET-1858): on a learned fact about a company only, as a number or
    // { min, max }, like the headcount.
    if (item.cs_team != null) {
      const cs = item.kind === 'learned' && String(item.about ?? '').startsWith('c:') ? normaliseCsTeam(item.cs_team) : null;
      if (cs == null) delete item.cs_team; else item.cs_team = cs;
    }
    // Where the company came from (GET-1857): on a fact about a company ("c:" or "x:"), as
    // { channel, via } with a known channel. Anything else is dropped, never guessed at.
    if (item.source != null) {
      const src = /^[cx]:/.test(String(item.about ?? '')) ? normaliseSource(item.source) : null;
      if (src == null) delete item.source; else item.source = src;
    }
    seen.add(item.id);
    kept.push(item);
  }
  const ids = new Set(kept.map(i => i.id));
  for (const i of kept) if (i.answers && !ids.has(i.answers) && !open.has(i.answers)) delete i.answers;
  // Cause and effect (GET-1802): only items kept before this one, never itself, at most 2.
  const pos = new Map(kept.map((i, n) => [i.id, n]));
  for (const i of kept) {
    if (i.because == null) continue;
    const list = (Array.isArray(i.because) ? i.because : [i.because]).map(String)
      .filter((id, n, all) => all.indexOf(id) === n && pos.has(id) && pos.get(id) < pos.get(i.id)).slice(0, 2);
    if (list.length) i.because = list; else delete i.because;
  }
  return { kept, dropped };
}

/** Interpret's reads, checked: a known type, and evidence that exists. */
export function checkReads(raw, { itemIds, lineCount }) {
  const ids = new Set(itemIds);
  const kept = [];
  const dropped = [];
  for (const r of Array.isArray(raw) ? raw : []) {
    const ev = (Array.isArray(r?.evidence) ? r.evidence : []).filter(e => ids.has(e) || (/^L\d+$/i.test(e) && lineNo(e) <= lineCount));
    if (!r?.read || !READ_TYPES.has(r.type)) { dropped.push({ item: r, reason: 'unknown read type' }); continue; }
    if (!ev.length) { dropped.push({ item: r, reason: 'no evidence that exists' }); continue; }
    kept.push({ ...r, evidence: ev });
  }
  return { kept, dropped };
}

/** Sort's answer joined onto the items: each gets section, signal, tag. Unknown ids are ignored. */
export function applySort(items, raw) {
  const by = new Map((Array.isArray(raw) ? raw : []).map(s => [s?.id, s]));
  return items.map(i => {
    const s = by.get(i.id);
    if (!s) return { ...i, section: 'notes', signal: null, tag: null };
    // The theme (GET-1845) is optional: a model trained without it leaves it out and the fact files fine.
    const theme = s.theme != null && String(s.theme).trim() ? s.theme : null;
    return { ...i, section: s.section ?? 'notes', signal: s.signal ?? null, tag: s.tag ?? null, ...(theme ? { theme_raw: theme } : {}) };
  });
}

/**
 * Changes, applied to the open items on file. `open` is [{ id, fact, … }]; returns the new open
 * list and the events ("o1 resolved by i3"). updates: the old item is replaced and kept as history;
 * resolves: closed; contradicts: both stand, flagged; withdraws (a promise, GET-1900): taken back.
 */
export function applyChanges(open, items, { date }) {
  const byId = new Map(open.map(o => [o.id, { ...o }]));
  const events = [];
  for (const i of items) {
    const c = i.change;
    if (!c || !byId.has(c.of)) continue;
    const old = byId.get(c.of);
    if (c.type === 'resolves') { old.status = 'resolved'; old.resolved_by = i.id; old.resolved_on = date; }
    if (c.type === 'updates') { old.status = 'replaced'; old.replaced_by = i.id; old.replaced_on = date; }
    if (c.type === 'contradicts') { old.flag = 'contradicted'; old.contradicted_by = i.id; }
    if (c.type === 'withdraws') { old.status = 'withdrawn'; old.withdrawn_by = i.id; old.withdrawn_on = date; }
    // The claim it is on file as, when the caller knows it (GET-1900): filing retires that one.
    events.push({ type: c.type, of: c.of, by: i.id, on: date, was: old.fact, now: i.fact, ...(old.claim ? { claim: old.claim } : {}) });
  }
  return { open: [...byId.values()], events };
}

/** The Read pass's frame, checked: sides hold only refs on the roster; nothing is invented. */
export function checkFrame(raw, roster) {
  const refs = new Set(roster.map(p => p.ref));
  const f = raw && typeof raw === 'object' ? raw : {};
  const TYPES = ['sale', 'customer', 'partner_planning', 'internal', 'investor', 'personal', 'vendor', 'other'];
  return {
    type: TYPES.includes(f.type) ? f.type : 'other',
    same_side: (Array.isArray(f.same_side) ? f.same_side : []).filter(r => refs.has(r)),
    other_side: (Array.isArray(f.other_side) ? f.other_side : []).filter(r => refs.has(r)),
    discussed: (Array.isArray(f.discussed) ? f.discussed : []).filter(d => d?.name).map(d => ({ name: String(d.name), what: d.what ?? null, note: d.note ?? null })),
    about: f.about ? String(f.about) : null,
    // Which of our ventures it is about (GET-1174), as WHO WE ARE names it; null when unclear.
    venture: typeof f.venture === 'string' && f.venture.trim() && !/^(null|none|unclear|unknown)$/i.test(f.venture.trim()) ? f.venture.trim().slice(0, 80) : null,
  };
}

/**
 * Signals that only the other side can give, kept only when the other side gave them: a buying
 * signal, a stall, an "asked_*" from someone on our own team is planning, not a buyer. Signals on
 * a mention (a lead discussed) stand: they are about that lead.
 */
const OFF_SALE_KEEPS = new Set(['pain', 'competitor', 'feature_request']);
const OURS_KEEPS = new Set(['competitor', 'timeline']);
export function gateSignals(items, frame) {
  const other = new Set(frame?.other_side ?? []);
  // No sale (a peer, an investor, a friend, a partner planning with us): no deal signal on anyone in
  // the room (GET-1174). An investor asking our price is no buyer asking it. A lead they discussed
  // keeps its signals: that is about the lead.
  const sale = !frame?.type || ['sale', 'customer'].includes(frame.type);
  const same = new Set(frame?.same_side ?? []);
  return items.map(i => {
    const t = i.signal?.type;
    // What our own side said is never the buyer's pain, objection, budget or wish (GET-1626): our
    // audit of their pipeline presented on the call, our roadmap, our answers, our promises. A
    // competitor or a timeline we name stands.
    const ours = i.kind === 'ours' || i.kind === 'response' || i.kind === 'promise' || (i.kind === 'todo' && same.has(i.speaker));
    if (t && ours && !OURS_KEEPS.has(t)) return { ...i, signal: null, signal_gated: t };
    if (t && !sale && i.kind !== 'mention' && !OFF_SALE_KEEPS.has(t)) return { ...i, signal: null, signal_gated: t };
    // Heard second hand from someone else's buyer: market evidence, never a signal on this account.
    if (t && i.kind === 'relayed') return { ...i, signal: null, signal_gated: t };
    if (!t || i.kind === 'mention' || !['buying_signal', 'stall'].includes(t)) return i;
    return other.has(i.speaker) ? i : { ...i, signal: null, signal_gated: t };
  });
}
