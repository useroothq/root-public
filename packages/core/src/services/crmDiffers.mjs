// Where the CRM and the evidence disagree (GET-1854).
//
// An agent asked "what is the real status of this deal" finds the right facts and then hedges, or
// never says the line that matters most to a RevOps reader: what the CRM still says, and where the
// truth lives instead. This works that line out once, in code, so the agent reads it instead of
// re-deriving it: one entry per field where the CRM record and what was said or seen differ.
//
//   { field, crm_value, evidence_value, source_ref, said_at, source, detail?, strength?, history? }
//
//   field           stage | close_date | amount | contact | source | lost_reason
//   crm_value       what the CRM record says now, in words
//   evidence_value  what the evidence says instead, as plainly as it supports
//   source_ref      the conversation, message or document the evidence rests on
//   said_at         when it was said or seen
//   source          { type, title, date, label }: "the pricing call on 28 Aug 2026", so the agent names it
//   strength        stage only: 'strong' when two independent signals agree (a stated verdict plus a hard
//                   signal: a cancel event, a pushed date), 'single' otherwise. Strong means say it plainly.
//   history         close_date only: every date the buyer gave, oldest first, each with its source, so
//                   the answer can say who set the first one and which conversation moved it.
//
// Deterministic, no model: every input is a fact, an activity or a CRM field that already exists.
// Pure: the API reads the rows and hands them in (apps/api/src/lib/crmDiffers.mjs).

import { reasonOfClaim, repReasonKey, isQuestionOrHypothetical, LOSS_REASONS } from './lossReason.mjs';

const DAY = 86_400_000;
/** Evidence older than this says nothing about where an open deal stands today. */
export const STAGE_EVIDENCE_DAYS = 180;
export const CRM_DIFFER_FIELDS = Object.freeze(['stage', 'close_date', 'amount', 'contact', 'source', 'lost_reason']);

const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const MONTH_RE = /\b(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\b\.?(?:\s+(?:of\s+)?(\d{4}|'\d{2}\b))?/i;
const QUARTER_RE = /\b(?:q([1-4])|(first|second|third|fourth) quarter)\b(?:\s*(?:of\s+)?(\d{4}|'\d{2}\b))?/i;
const ORDINAL_Q = { first: 1, second: 2, third: 3, fourth: 4 };

// A buyer or a billing system saying the subscription ends: Stripe's cancel_at_period_end, "set to cancel".
const CANCEL_RE = /\bcancel[_ ]at[_ ]period[_ ]end\b|\b(subscription|plan|contract|renewal|seats?|licen[cs]es?)\b[^.]{0,40}\b(cancel(l?ed|l?ing|s)?|set to cancel|scheduled (to|for) cancel\w*|terminat\w+)\b|\bcancel(l?ed|l?ing|s)?\b[^.]{0,40}\b(subscription|plan|contract|renewal|at (the )?(end|period end))\b|\b(not|won'?t|will not|aren'?t|are not)( be)? (going to )?renew(ing|al)?\b|\bnon-?renewal\b|\bchurn(ed|ing)?\b/i;
// Cutting tools is the reason behind a cancel: a second, independent signal.
const CONSOLIDATE_RE = /\bconsolidat\w+\b|\bcut(ting)? (back on )?(tools|vendors|spend|software)\b|\btool (review|audit|rationali[sz]ation)\b|\bfewer (tools|vendors)\b|\bvendor (review|reduction)\b|\bspend (review|freeze)\b/i;
// The deal's price as agreed or sent, not a budget range: an order form, a quote, a discount.
const PRICE_DOC_RE = /\border form\b|\bquote\b|\bcontract\b|\binvoice\b|\bproposal\b|\bsigned\b|\bdiscount(ed)?\b|\bagreed\b|\bfinal (price|number|amount)\b|\bnet (price|of)\b|\battach(ed|ment)\b|\bpo\b|\bpurchase order\b|\b\d{1,2}\s?% off\b/i;
const MONEY_RE = /(?:(\$|€|£|usd|eur|gbp)\s?(\d[\d,]*(?:\.\d+)?)\s?(k|m)?\b)|(?:\b(\d[\d,]*(?:\.\d+)?)\s?(k|m)?\s?(usd|eur|gbp|dollars|euros)\b)/gi;
const LEFT_WORDS_RE = /\bleft (the company|the business|the team|the role|in (january|february|march|april|may|june|july|august|september|october|november|december))\b|\bhas left\b|\bdeparted\b|\bno longer (with|at|works? (at|for|there))\b|\bmoved on\b|\bresigned\b|\bstepped down\b|\bwas let go\b|\bis gone\b/i;
// "left Harborline": left, then a capitalised name (case-sensitive, so "left a voicemail" is not a departure).
const LEFT_NAMED_RE = /\b[Ll]eft [A-Z][\p{L}\p{N}-]+/u;
const LEFT_RE = { test: (s) => LEFT_WORDS_RE.test(s) || LEFT_NAMED_RE.test(s) };

const iso = (v) => { const t = Date.parse(String(v ?? '')); return Number.isFinite(t) ? new Date(t).toISOString() : null; };
const clean = (s, n = 300) => { const x = String(s ?? '').replace(/\s+/g, ' ').trim(); return x ? (x.length > n ? `${x.slice(0, n - 1)}…` : x) : null; };
const lower = (s) => String(s ?? '').toLowerCase();

/** "28 Aug 2026" from an ISO date or timestamp, null when there is none. Pure. */
export function dayLabel(v) {
  const s = String(v ?? '');
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
  if (!m) return null;
  return `${Number(m[3])} ${MON[Number(m[2]) - 1]} ${m[1]}`;
}

// What kind of conversation a title names, so the agent can say "the pricing call", not "a call".
const KINDS = [
  [/\brenewal\b/i, 'renewal'], [/\bpricing\b|\bprice\b|\bcommercials?\b/i, 'pricing'], [/\bnegotiat/i, 'negotiation'],
  [/\border form\b/i, 'order form'], [/\bcontract\b|\bmsa\b/i, 'contract'], [/\bproposal\b/i, 'proposal'], [/\bquote\b/i, 'quote'],
  [/\bqbr\b|\bbusiness review\b/i, 'business review'], [/\bkick-?off\b/i, 'kickoff'], [/\bonboarding\b/i, 'onboarding'],
  [/\bdemo\b/i, 'demo'], [/\bdiscovery\b|\bintro(duction|ductory)?\b/i, 'discovery'], [/\bcheck-?in\b|\bsync\b|\bcatch-?up\b/i, 'check-in'],
  [/\bsecurity review\b|\bsecurity\b/i, 'security review'], [/\bexec(utive)?\b/i, 'executive'], [/\bfollow-?up\b/i, 'follow-up'],
];
const DOC_KINDS = new Set(['order form', 'contract', 'proposal', 'quote']);

/** The medium of a source: call, meeting, email, message, attachment, billing, crm, note. Pure. */
export function sourceType({ activityType = null, sourceRef = null, title = null, docType = null, source = null } = {}) {
  const t = lower(activityType);
  const ref = lower(sourceRef);
  if (docType === 'attachment' || /\battach/i.test(t) || /\.(pdf|docx?|xlsx?)\b/i.test(String(title ?? ''))) return 'attachment';
  if (/stripe|billing|subscription|invoice|payment/.test(`${t} ${lower(source)} ${ref}`)) return 'billing';
  if (/^email|email_|gmail|outlook|mail/.test(t) || /gmail|outlook|imap|\/mail/.test(ref)) return 'email';
  if (/linkedin|message|slack|whatsapp|chat/.test(t) || /linkedin|slack|whatsapp/.test(ref)) return 'message';
  if (/call|meeting|transcript/.test(t) || /fireflies|gong|fathom|fellow|granola|otter|zoom|meet|teams|chorus|avoma|tldv|call|meeting/.test(ref)) return 'call';
  if (/hubspot|pipedrive|crm/.test(`${t} ${lower(source)} ${ref}`)) return 'crm';
  return docType ? 'document' : 'note';
}

/**
 * How to name a source in an answer: { type, title, date, label }. The label is "the pricing call on
 * 28 Aug 2026" when the title says what kind of conversation it was, "the email on 3 Nov 2026" when it
 * does not, and an attachment by its kind ("the order form attached on ..."). Pure.
 */
export function describeSource({ type = 'note', title = null, at = null } = {}) {
  const date = iso(at)?.slice(0, 10) ?? null;
  const when = date ? ` on ${dayLabel(date)}` : '';
  const kind = KINDS.find(([re]) => re.test(String(title ?? '')))?.[1] ?? null;
  let label;
  if (type === 'attachment' || (kind && DOC_KINDS.has(kind) && type !== 'call')) label = `the ${kind && DOC_KINDS.has(kind) ? kind : 'attachment'}${type === 'attachment' || type === 'email' ? ' attached' : ''}${when}`;
  else if (type === 'billing') label = `the billing event${when}`;
  else if (type === 'crm') label = `the CRM record${when}`;
  else if (type === 'call' || type === 'meeting') label = `the ${kind ? `${kind} ` : ''}call${when}`;
  else if (type === 'email' || type === 'message') label = `the ${kind ? `${kind} ` : ''}${type}${when}`;
  else label = `${title ? `"${clean(title, 80)}"` : 'a note'}${when}`;
  return { type, title: clean(title, 120), date, label };
}

/** A month or a quarter named in words or a date: { label, start, end } (ISO days), or null. Pure. */
export function periodOf(text, saidAt = null) {
  const s = String(text ?? '');
  if (!s.trim()) return null;
  const said = Date.parse(String(saidAt ?? '')) || Date.now();
  const saidY = new Date(said).getUTCFullYear();
  const saidM = new Date(said).getUTCMonth();
  const year = (raw, monthIdx) => {
    if (raw) { const n = Number(String(raw).replace("'", '')); return n < 100 ? 2000 + n : n; }
    return monthIdx < saidM ? saidY + 1 : saidY; // a month already past means next year's
  };
  const dayIso = (y, m, d) => new Date(Date.UTC(y, m, d)).toISOString().slice(0, 10);
  const d = /\b(\d{4})-(\d{2})(?:-(\d{2}))?\b/.exec(s);
  if (d) {
    const y = Number(d[1]); const m = Number(d[2]) - 1;
    return { label: `${MON[m]} ${y}`, start: dayIso(y, m, 1), end: dayIso(y, m + 1, 0) };
  }
  const q = QUARTER_RE.exec(s);
  if (q) {
    const n = Number(q[1] ?? ORDINAL_Q[lower(q[2])]);
    const y = q[3] ? year(q[3], 0) : ((n - 1) * 3 + 2 < saidM ? saidY + 1 : saidY);
    return { label: `Q${n} ${y}`, start: dayIso(y, (n - 1) * 3, 1), end: dayIso(y, n * 3, 0) };
  }
  if (/\bnext quarter\b/i.test(s)) {
    const n = Math.floor(saidM / 3) + 1; const y = n > 3 ? saidY + 1 : saidY; const qi = n % 4;
    return { label: `Q${qi + 1} ${y}`, start: dayIso(y, qi * 3, 1), end: dayIso(y, qi * 3 + 3, 0) };
  }
  if (/\bnext year\b/i.test(s)) return { label: String(saidY + 1), start: dayIso(saidY + 1, 0, 1), end: dayIso(saidY + 1, 12, 0) };
  const m = MONTH_RE.exec(s);
  // "may" is a month only when it reads like one: capitalised, or followed by a year.
  if (m && !(lower(m[1]) === 'may' && !/^May\b/.test(m[0]) && !m[2])) {
    const idx = MONTHS.findIndex(x => x.startsWith(lower(m[1]).slice(0, 3)));
    const y = year(m[2], idx);
    return { label: `${MON[idx]} ${y}`, start: dayIso(y, idx, 1), end: dayIso(y, idx + 1, 0) };
  }
  return null;
}

/** Every money figure in a text, as numbers. Pure. */
export function moneyIn(text) {
  const out = [];
  for (const m of String(text ?? '').matchAll(MONEY_RE)) {
    const num = Number(String(m[2] ?? m[4]).replace(/,/g, ''));
    const mult = lower(m[3] ?? m[5]) === 'k' ? 1e3 : lower(m[3] ?? m[5]) === 'm' ? 1e6 : 1;
    if (Number.isFinite(num) && num > 0) out.push(num * mult);
  }
  return out;
}

export function fmtMoney(n, currency = null) {
  if (n == null || !Number.isFinite(Number(n))) return null;
  const sym = { USD: '$', EUR: '€', GBP: '£' }[String(currency ?? 'USD').toUpperCase()] ?? '';
  const s = Number(n).toLocaleString('en-US', { maximumFractionDigits: 2 });
  return sym ? `${sym}${s}` : `${s}${currency ? ` ${currency}` : ''}`;
}

const nameKey = (s) => lower(s).replace(/[^\p{L}\p{N} ]+/gu, ' ').replace(/\s+/g, ' ').trim();
/** Whether a text names this person: the full name, or the first name next to the surname's initial-free mention. Pure. */
function names(text, name) {
  const t = ` ${nameKey(text)} `;
  const full = nameKey(name);
  if (!full) return false;
  if (t.includes(` ${full} `)) return true;
  const first = full.split(' ')[0];
  return first.length >= 3 && t.includes(` ${first} `);
}

/**
 * The CRM-vs-evidence lines for one deal. Pure.
 *
 *   deal        { id, name, stage, status: open|won|lost, amount, currency, close_date, roster: [{ id, name }],
 *                 crm_source?, crm_lost_reason?, stated_loss_reason?: { key, label, competitor?, source_ref?, said_at?, title? } }
 *   facts       claims as the account reads them: { id, category, content, metadata, said_at|created_at,
 *                 entity_id, supporting_observation_ids }. Our side's words are already left out.
 *   activities  { id, activity_type, occurred_at, summary, description, source, raw_data } (billing events count)
 *   departed    [{ person_id, name?, left_at?, source?: { said_at, source_title, source_ref, content } }]
 *   people      [{ id, name }] everyone known at the account, to name who speaks for them now
 *   competitorNames  the competitors on file
 *   now         ISO or ms; defaults to now
 */
export function buildCrmDiffers({ deal, facts = [], activities = [], departed = [], people = [], competitorNames = [], now = Date.now() } = {}) {
  if (!deal) return [];
  const nowMs = typeof now === 'number' ? now : (Date.parse(String(now)) || Date.now());
  const actById = new Map((activities ?? []).map(a => [a.id, a]));
  const titleOfAct = (a) => a?.raw_data?.title ?? a?.raw_data?.subject ?? a?.raw_data?.meeting_title ?? a?.raw_data?.name ?? null;
  const saidOf = (f) => iso(f?.said_at ?? f?.created_at);

  const sourceOfFact = (f) => {
    const m = f?.metadata ?? {};
    const actId = m.source_activity_id ?? (f?.supporting_observation_ids ?? []).find(id => actById.has(id)) ?? null;
    const act = actId ? actById.get(actId) : null;
    const ref = m.source_ref ?? actId ?? (f?.supporting_observation_ids ?? [])[0] ?? f?.id ?? null;
    const title = m.source_title ?? titleOfAct(act) ?? m.title ?? null;
    const type = sourceType({ activityType: act?.activity_type ?? m.signal_type ?? null, sourceRef: ref, title, docType: m.doc_type ?? (m.attachment ? 'attachment' : null), source: act?.source ?? f?.source });
    const at = act?.occurred_at ?? saidOf(f);
    return { ref, ...describeSource({ type, title, at }), at: iso(at) };
  };
  const sourceOfActivity = (a) => {
    const title = titleOfAct(a);
    const type = sourceType({ activityType: a.activity_type, sourceRef: a.raw_data?.source_ref ?? null, title, source: a.source });
    return { ref: a.raw_data?.source_ref ?? a.id, ...describeSource({ type, title, at: a.occurred_at }), at: iso(a.occurred_at) };
  };
  const entry = (field, crm_value, evidence_value, src, extra = {}) => ({
    field, crm_value, evidence_value,
    source_ref: src?.ref ?? null, said_at: src?.at ?? null,
    source: src ? { type: src.type, title: src.title, date: src.date, label: src.label } : null,
    ...extra,
  });
  const words = (f) => `${f?.content ?? ''} ${f?.metadata?.quote ?? ''}`;
  const usable = (f) => f && f.is_active !== false && !isQuestionOrHypothetical({ content: f.content, quote: f.metadata?.quote });
  const live = (facts ?? []).filter(usable).sort((a, b) => String(saidOf(a) ?? '').localeCompare(String(saidOf(b) ?? '')));
  // The competitors on file, plus any the account's own competitor facts name.
  competitorNames = [...new Set([...(competitorNames ?? []), ...live.filter(f => f.category === 'competitor' && f.metadata?.entity).map(f => String(f.metadata.entity))])];
  const out = [];
  const open = (deal.status ?? 'open') === 'open';

  // ── contact: someone the CRM still has on the deal has left ───────────────────────────────────
  const roster = (deal.roster ?? []).filter(p => p && p.id);
  const goneById = new Map((departed ?? []).map(d => [d.person_id, d]));
  const nameOf = new Map([...(people ?? []), ...roster].map(p => [p.id, p.name]));
  for (const p of roster) {
    const name = p.name ?? nameOf.get(p.id) ?? null;
    let src = null; let when = null;
    const gone = goneById.get(p.id);
    if (gone) {
      when = gone.left_at ?? gone.source?.said_at ?? null;
      src = gone.source
        ? { ref: gone.source.source_ref ?? null, at: iso(gone.source.said_at), ...describeSource({ type: sourceType({ sourceRef: gone.source.source_ref, title: gone.source.source_title }), title: gone.source.source_title, at: gone.source.said_at }) }
        : null;
    } else if (name) {
      const f = [...live].reverse().find(x => LEFT_RE.test(words(x)) && (x.entity_id === p.id || names(words(x), name))
        && (x.metadata?.change == null || x.metadata.change === 'left'));
      if (f) { src = sourceOfFact(f); when = saidOf(f); }
    }
    if (!gone && !src) continue;
    // Who speaks for them now: the newest authority fact on someone else at the account.
    const nowWho = [...live].reverse().find(x => x.category === 'authority' && x.entity_id !== p.id && !goneById.has(x.entity_id) && nameOf.get(x.entity_id));
    const successor = nowWho ? nameOf.get(nowWho.entity_id) : null;
    out.push(entry('contact', `${name ?? 'a contact'} is still on the deal`,
      `${name ?? 'This contact'} has left${when ? ` (heard ${dayLabel(iso(when))})` : ''}${successor ? `; ${successor} now speaks for them` : ''}`,
      src, { person_id: p.id, ...(successor ? { now_contact: { entity_id: nowWho.entity_id, name: successor } } : {}) }));
  }

  // ── amount: the price as agreed or sent differs from the CRM amount ───────────────────────────
  if (deal.amount != null && Number(deal.amount) > 0) {
    const crm = Number(deal.amount);
    const priced = live.filter(f => {
      const sig = f.metadata?.signal;
      const hasAmount = moneyIn(words(f)).length || (sig?.type === 'budget' && Number(sig.amount) > 0);
      return hasAmount && PRICE_DOC_RE.test(`${words(f)} ${f.metadata?.source_title ?? ''}`);
    });
    const f = priced[priced.length - 1];
    if (f) {
      const sig = f.metadata?.signal;
      const figures = [...moneyIn(words(f)), ...(sig?.type === 'budget' && Number(sig.amount) > 0 ? [Number(sig.amount)] : [])];
      const differs = figures.filter(n => Math.abs(n - crm) > Math.max(1, crm * 0.01) && n >= crm * 0.2 && n <= crm * 5);
      // When the text gives both the CRM figure and another (list price and the discounted one), the other is the evidence.
      const ev = differs[differs.length - 1];
      if (ev != null) {
        const src = sourceOfFact(f);
        out.push(entry('amount', fmtMoney(crm, deal.currency), `${fmtMoney(ev, deal.currency)}${/discount|% off/i.test(words(f)) ? ' after the discount' : ''}`, src,
          { detail: clean(f.content), only_in: src.type === 'attachment' ? 'attachment' : src.type }));
      }
    }
  }

  // ── close_date: the buyer gave a different date, and the history of who moved it ──────────────
  const dated = [];
  for (const f of live) {
    const sig = f.metadata?.signal;
    const isTimeline = f.category === 'timeline' || sig?.type === 'timeline';
    if (!isTimeline) continue;
    if (sig?.what === 'renewal' && competitorNames.some(n => names(words(f), n))) continue; // a rival's renewal, not ours
    const period = periodOf(sig?.date ?? '', saidOf(f)) ?? periodOf(words(f), saidOf(f));
    if (period) dated.push({ f, period });
  }
  const history = [];
  for (const d of dated) if (!history.length || history[history.length - 1].period.label !== d.period.label) history.push(d);
  if (open && deal.close_date && history.length) {
    const last = history[history.length - 1];
    const crmDay = String(deal.close_date).slice(0, 10);
    if (crmDay < last.period.start || crmDay > last.period.end) {
      const hist = history.map(h => { const s = sourceOfFact(h.f); return { value: h.period.label, said_at: s.at, source_ref: s.ref, source: s.label, said_by: h.f.metadata?.speaker ?? null }; });
      out.push(entry('close_date', dayLabel(crmDay), last.period.label, sourceOfFact(last.f), {
        detail: clean(last.f.content),
        history: hist,
        ...(history.length > 1 ? { set_by: hist[0], moved_by: hist[hist.length - 1] } : {}),
      }));
    }
  }

  // ── stage: the CRM has it open; what was said or seen says it is over ─────────────────────────
  if (open) {
    const since = nowMs - STAGE_EVIDENCE_DAYS * DAY;
    const recent = live.filter(f => (Date.parse(saidOf(f) ?? '') || 0) >= since);
    const signals = [];
    for (const f of recent) {
      const r = reasonOfClaim({ ...f, quote: f.metadata?.quote, entity: f.metadata?.entity, stance: f.metadata?.stance, status: f.metadata?.status, speaker: f.metadata?.speaker }, competitorNames);
      if (r?.key === 'competitor' && r.displace && r.competitor) signals.push({ kind: 'competitor', competitor: r.competitor, f });
      else if (r?.key === 'no_decision' && r.said) signals.push({ kind: 'no_decision', f });
      if (CANCEL_RE.test(words(f))) signals.push({ kind: 'cancel', f });
      if (CONSOLIDATE_RE.test(words(f))) signals.push({ kind: 'consolidation', f });
    }
    for (const a of activities ?? []) {
      if ((Date.parse(a.occurred_at ?? '') || 0) < since) continue;
      const txt = `${a.activity_type ?? ''} ${a.summary ?? ''} ${a.description ?? ''} ${a.raw_data?.cancel_at_period_end === true ? 'cancel_at_period_end' : ''}`;
      if (CANCEL_RE.test(txt)) signals.push({ kind: 'cancel', a });
    }
    const pushed = out.some(e => e.field === 'close_date');
    const kinds = new Set(signals.map(s => s.kind));
    const latest = (k) => [...signals].reverse().find(s => s.kind === k && (s.f || s.a));
    const srcOf = (s) => (s.f ? sourceOfFact(s.f) : sourceOfActivity(s.a));
    let verdict = null;
    if (kinds.has('competitor')) {
      const s = latest('competitor');
      const agree = [pushed, kinds.has('no_decision'), kinds.has('cancel')].filter(Boolean).length;
      verdict = { value: `effectively lost to ${s.competitor}`, verdict: 'lost_to_competitor', competitor: s.competitor, s, strength: agree ? 'strong' : 'single' };
    } else if (kinds.has('cancel')) {
      const s = latest('cancel');
      const agree = [kinds.has('consolidation'), signals.filter(x => x.kind === 'cancel').length > 1 && new Set(signals.filter(x => x.kind === 'cancel').map(x => (x.a ? 'billing' : 'said'))).size > 1, pushed].filter(Boolean).length;
      verdict = { value: 'probably not renewing', verdict: 'not_renewing', s, strength: agree ? 'strong' : 'single' };
    } else if (kinds.has('no_decision')) {
      const s = latest('no_decision');
      verdict = { value: 'stalled: the buyer said no decision is coming', verdict: 'no_decision', s, strength: pushed ? 'strong' : 'single' };
    }
    if (verdict) {
      const src = srcOf(verdict.s);
      const support = signals.filter(x => x !== verdict.s).slice(-3).map(x => ({ kind: x.kind, ...(() => { const s = srcOf(x); return { source_ref: s.ref, said_at: s.at, source: s.label }; })() }));
      out.push(entry('stage', `${deal.stage ?? 'open'}${deal.close_date ? `, closing ${dayLabel(String(deal.close_date).slice(0, 10))}` : ''}`, verdict.value, src, {
        verdict: verdict.verdict, strength: verdict.strength,
        ...(verdict.competitor ? { competitor: verdict.competitor } : {}),
        detail: clean(verdict.s.f ? (verdict.s.f.metadata?.quote ?? verdict.s.f.content) : (verdict.s.a.summary ?? verdict.s.a.description ?? verdict.s.a.activity_type)),
        ...(support.length ? { also: support } : {}),
      }));
    }
  }

  // ── lost_reason: the rep's dropdown against the reason the buyer gave ─────────────────────────
  if (deal.status === 'lost' && deal.crm_lost_reason && deal.stated_loss_reason?.key) {
    const repKey = repReasonKey(deal.crm_lost_reason, competitorNames);
    const said = deal.stated_loss_reason;
    if (repKey !== said.key && !(said.key === 'competitor' && repKey === 'competitor')) {
      const label = LOSS_REASONS.find(r => r.key === said.key)?.label ?? said.label ?? said.key;
      const type = sourceType({ sourceRef: said.source_ref, title: said.title });
      out.push(entry('lost_reason', clean(deal.crm_lost_reason, 120), `${label}${said.competitor ? ` (${said.competitor})` : ''}`,
        { ref: said.source_ref ?? null, at: iso(said.said_at), ...describeSource({ type, title: said.title ?? null, at: said.said_at }) },
        { detail: clean(said.quote ?? said.content ?? null) }));
    }
  }

  // ── source: how the CRM says they came in against how they say they found us ──────────────────
  if (deal.crm_source) {
    const cls = (s) => {
      const t = lower(s);
      if (/referr|introduc|recommend|partner|word of mouth/.test(t)) return 'referral';
      if (/event|conference|webinar|meetup|trade ?show|offline/.test(t)) return 'event';
      if (/paid|ads?\b|ppc|sponsored/.test(t)) return 'paid';
      if (/search|google|seo|organic/.test(t)) return 'search';
      if (/social|linkedin|twitter|youtube|post|podcast|newsletter|content|blog/.test(t)) return 'content';
      if (/outbound|cold|prospect|sdr|bdr|sequence/.test(t)) return 'outbound';
      return null;
    };
    const crmCls = cls(deal.crm_source);
    const f = [...live].reverse().find(x => x.category === 'discovery' && cls(words(x)));
    if (f && crmCls && cls(words(f)) !== crmCls) {
      out.push(entry('source', clean(deal.crm_source, 80), cls(words(f)), sourceOfFact(f), { detail: clean(f.content) }));
    }
  }

  return out;
}

/** The lines an agent reads for a deal's crm_differs. Pure. */
export function crmDiffersLines(list = [], indent = '  ') {
  if (!list?.length) return [];
  const lines = [`${indent}WHERE THE CRM DIFFERS (say what the CRM still says, and where the truth lives):`];
  for (const e of list) {
    lines.push(`${indent}  ${e.field}: CRM says ${e.crm_value ?? '(nothing)'}; the evidence says ${e.evidence_value}${e.strength === 'strong' ? ' [two signals agree: say it plainly]' : ''}${e.source?.label ? ` (${e.source.label})` : ''}`);
    if (e.detail) lines.push(`${indent}    ${e.detail}`);
    if (e.history?.length > 1) lines.push(`${indent}    dates given: ${e.history.map(h => `${h.value} (${h.source}${h.said_by ? `, ${h.said_by}` : ''})`).join(' → ')}`);
    for (const s of e.also ?? []) lines.push(`${indent}    also: ${s.kind.replace(/_/g, ' ')} (${s.source})`);
  }
  return lines;
}
