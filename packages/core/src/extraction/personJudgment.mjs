// Who is this person to us (GET-1159)? Decided once per PERSON across every conversation with them,
// not per call, and before anything is extracted from those conversations.
//
//   1. Evidence, in code (no model): their address against ours and the freemail providers, a
//      fund's or an agency's domain, the owner's last name, bulk senders, how many calls and emails
//      and in which directions, a recurring series, first and last seen, who else is on the calls
//      and what those people are set as, colleagues at the same domain, who sends the invoices and
//      the proposals, tone and sign-offs, the phrases that give a relationship away, a CRM stage,
//      a Slack account.
//   2. A prior from that evidence alone. When it is decisive (our own domain, a domain rule, a
//      bulk sender), nothing is asked.
//   3. Otherwise ONE model call on the condensed evidence, with the owner's context pack and the
//      workspace's confirmed people as examples: a group, an optional second role, a confidence and
//      a one-line reason.
//   4. Ask the owner only where it matters: low confidence times real volume. One-offs and bulk
//      senders are never asked.
//   5. Learn: confirmed people are the next judgments' examples; two or more confirmed the same at
//      one company domain propose a rule for the domain.
//
// Pure, apart from what the caller injects (`ask`).

import { DEFAULT_EXTRACTION_GROUPS } from './relationshipGroups.mjs';

export const FREEMAIL = new Set([
  'gmail.com', 'googlemail.com', 'outlook.com', 'hotmail.com', 'live.com', 'msn.com', 'yahoo.com', 'ymail.com', 'icloud.com', 'me.com',
  'mac.com', 'proton.me', 'protonmail.com', 'pm.me', 'gmx.de', 'gmx.net', 'gmx.com', 'web.de', 'aol.com', 'mail.com', 'yandex.com',
  'fastmail.com', 'hey.com', 'zoho.com', 't-online.de', 'posteo.de', 'mailbox.org', 'qq.com', '163.com',
]);
const INVESTOR_DOMAIN = /(capital|ventures?|vc|fund|invest|angels?|partners)(?=[.-]|$)/;
const AGENCY_DOMAIN = /(agency|studio|creative|marketing|digital|consult(ing)?|media)(?=[.-]|$)/;
const BULK_LOCAL = /^(no-?reply|noreply|do-?not-?reply|donotreply|notifications?|notify|newsletters?|news|mailer(-daemon)?|bounces?|digest|alerts?|updates|marketing|automated|system)$/;
const ROLE_LOCAL = /^(info|hello|hi|team|support|billing|accounts|sales|contact|admin|office|help|invoices?)$/;

/** What kind of address this is to us. Pure. */
export function domainClass(email, { ownDomains = [], investorDomains = [], agencyDomains = [] } = {}) {
  const domain = String(email ?? '').toLowerCase().split('@')[1] ?? '';
  if (!domain) return 'none';
  const own = ownDomains.map(d => String(d).toLowerCase());
  if (own.some(d => domain === d || domain.endsWith(`.${d}`))) return 'ours';
  if (FREEMAIL.has(domain)) return 'freemail';
  if (investorDomains.includes(domain)) return 'investor';
  if (agencyDomains.includes(domain)) return 'agency';
  const name = domain.split('.').slice(0, -1).join('.');
  if (INVESTOR_DOMAIN.test(name)) return 'investor';
  if (AGENCY_DOMAIN.test(name)) return 'agency';
  return 'company';
}

/** The phrases that give a relationship away, by group. */
export const PHRASES = {
  teammate: [/\bour (company|team|roadmap|product|customers|pipeline|investors|runway|board)\b/i, /\bwe should\b/i, /\blet'?s (ship|build|hire)\b/i, /\bstandup\b/i, /\bsprint\b/i],
  prospect: [/\bpric(e|es|ing)\b/i, /\bdemo\b/i, /\btrial\b/i, /\bpilot\b/i, /\bproposal\b/i, /\bquote\b/i, /\bcontract\b/i, /\bprocurement\b/i, /\bbudget\b/i],
  customer: [/\bonboarding\b/i, /\brenewal\b/i, /\bsupport ticket\b/i, /\bour account with you\b/i, /\bseats?\b/i, /\bQBR\b/],
  investor: [/\bterm sheet\b/i, /\b(seed|pre-?seed|series [a-d]|funding|bridge) round\b/i, /\binvestor update\b/i, /\bvaluation\b/i, /\bcap table\b/i, /\bLP\b/, /\b(cheque|check size)\b/i, /\bdue diligence\b/i],
  network: [/\bintro(duce|duction|s)?\b/i, /\bcoffee\b/i, /\bcatch(ing)? up\b/i, /\badvice\b/i, /\bmentor(ing)?\b/i],
  vendor: [/\binvoice\b/i, /\bsubscription\b/i, /\byour (plan|account|seats?|usage)\b/i, /\bour (platform|tool|software) (can|helps|lets)\b/i, /\bpayment (due|reminder)\b/i],
  partner: [/\bpartner(ship)?\b/i, /\breferr(al|ed)\b/i, /\bco-?market(ing)?\b/i, /\bintegration\b/i, /\breseller\b/i, /\bour clients\b/i],
  friend: [/\bbirthday\b/i, /\bdinner\b/i, /\bweekend\b/i, /\bholiday\b/i, /\bmiss you\b/i, /\bkids\b/i, /\bwedding\b/i, /\bdrinks\b/i],
  candidate: [/\binterview\b/i, /\b(resume|cv)\b/i, /\bthe role\b/i, /\boffer letter\b/i, /\bnotice period\b/i, /\bsalary\b/i],
  family: [/\b(mum|mom|dad|mother|father|sister|brother|grandma|aunt|uncle|cousin)\b/i, /\bfamily dinner\b/i, /\bchristmas at\b/i],
};
const INFORMAL = /\b(cheers|xx+|love|mate|hugs|lol|haha|ttyl|dude)\b/i;
const FORMAL = /\b(best regards|kind regards|sincerely|yours faithfully|warm regards)\b/i;

const norm = (s) => String(s ?? '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const lastName = (name) => { const w = norm(name).split(' ').filter(Boolean); return w.length >= 2 ? w[w.length - 1] : null; };
const day = (iso) => (iso ? String(iso).slice(0, 10) : null);

/**
 * Everything code can say about one person (pure).
 * @param {object} a
 * @param {{ contactId, name, email, title?, company? }} a.person
 * @param {{ name?, ownDomains?, investorDomains?, agencyDomains?, rules?: {domain, group}[] }} a.owner
 * @param {{ kind: 'call'|'email', at, title?, text?, direction?: 'in'|'out', series?: boolean, others?: {contactId?, name?, group?}[] }[]} a.conversations
 * @param {{ group, count }[]} a.colleagues   set relationships of other people at the same domain
 * @param {string?} a.crmStage   @param {boolean} a.slack   @param {boolean} a.ownSide  one of our members (GET-1159 ownSideMatch)
 */
export function buildPersonEvidence({ person = {}, owner = {}, conversations = [], colleagues = [], crmStage = null, slack = false, ownSide = false } = {}) {
  const email = String(person.email ?? '').toLowerCase();
  const local = email.split('@')[0] ?? '';
  const domain = email.split('@')[1] ?? null;
  const cls = domainClass(email, owner);
  const calls = conversations.filter(c => c.kind === 'call');
  const emails = conversations.filter(c => c.kind === 'email');
  const inbound = emails.filter(c => c.direction === 'in').length;
  const outbound = emails.filter(c => c.direction === 'out').length;
  const ats = conversations.map(c => c.at).filter(Boolean).sort();
  // A title that repeats is a series: a weekly sync is a close working relationship.
  const titleCounts = new Map();
  for (const c of calls) { const t = norm(c.title); if (t) titleCounts.set(t, (titleCounts.get(t) ?? 0) + 1); }
  const series = calls.some(c => c.series) || [...titleCounts.values()].some(n => n >= 3);
  const text = conversations.map(c => `${c.title ?? ''}\n${c.text ?? ''}`).join('\n');
  const phrases = {};
  for (const [g, list] of Object.entries(PHRASES)) {
    let n = 0;
    for (const re of list) n += (text.match(new RegExp(re.source, re.flags.includes('g') ? re.flags : `${re.flags}g`)) ?? []).length;
    if (n) phrases[g] = n;
  }
  // Thread mechanics: who sends the paperwork.
  const paper = (re, dir) => conversations.some(c => c.kind === 'email' && c.direction === dir && re.test(`${c.title ?? ''} ${c.text ?? ''}`));
  const mechanics = [];
  if (paper(/\binvoice|receipt|payment due\b/i, 'in')) mechanics.push('they send invoices');
  if (paper(/\bproposal|quote|order form|contract\b/i, 'out')) mechanics.push('we send proposals or contracts');
  if (paper(/\bproposal|quote|order form\b/i, 'in')) mechanics.push('they send proposals');
  const others = new Map();
  for (const c of conversations) for (const o of c.others ?? []) {
    const k = o.contactId ?? o.name; if (!k) continue;
    const e = others.get(k) ?? { name: o.name ?? null, group: o.group ?? null, n: 0 };
    e.n++; if (o.group) e.group = o.group; others.set(k, e);
  }
  const rule = domain && ['company', 'agency', 'investor'].includes(cls) ? (owner.rules ?? []).find(r => r.domain === domain) ?? null : null;
  return {
    contactId: person.contactId ?? null, name: person.name ?? null, email: email || null, domain, title: person.title ?? null, company: person.company ?? null,
    domainClass: cls,
    bulk: BULK_LOCAL.test(local), role: ROLE_LOCAL.test(local),
    family: !!(lastName(owner.name) && lastName(owner.name) === lastName(person.name)),
    calls: calls.length, emails: emails.length, inbound, outbound, both: inbound > 0 && outbound > 0, series,
    first: day(ats[0]), last: day(ats[ats.length - 1]),
    titles: [...new Set(conversations.map(c => c.title).filter(Boolean))].slice(0, 5),
    others: [...others.values()].sort((a, b) => b.n - a.n).slice(0, 5),
    colleagues: colleagues.filter(c => c?.group),
    phrases, mechanics,
    tone: INFORMAL.test(text) ? 'informal' : FORMAL.test(text) ? 'formal' : null,
    crmStage, slack: !!slack, ownSide: !!ownSide, rule,
    volume: calls.length * 3 + emails.length,
  };
}

const CRM_GROUP = { client: 'customer', customer: 'customer', churned: 'customer', interested: 'prospect', evaluating: 'prospect', connected: 'prospect', aware: 'prospect' };

/**
 * What the evidence alone says (pure): { group, confidence, reason } or { ignore: true, reason }, or
 * null when it says nothing. Decisive at 0.9 and above: nothing is asked.
 */
export function priorFromEvidence(e) {
  if (!e) return null;
  if (e.ownSide) return { group: 'teammate', confidence: 0.99, reason: 'One of your own addresses' };
  if (e.bulk && !e.outbound) return { ignore: true, reason: 'Bulk sender, not a person' };
  if (e.domainClass === 'ours') return { group: 'teammate', confidence: 0.97, reason: `Our own domain (${e.domain})` };
  if (e.rule) return { group: e.rule.group, confidence: 0.92, reason: `Everyone at ${e.domain} is set as ${e.rule.group}` };
  const col = e.colleagues.reduce((m, c) => (c.count > (m?.count ?? 0) ? c : m), null);
  if (col && ['company', 'agency', 'investor'].includes(e.domainClass)) return { group: col.group, confidence: col.count >= 2 ? 0.85 : 0.7, reason: `${col.count} colleague${col.count > 1 ? 's' : ''} at ${e.domain} set as ${col.group}` };
  if (e.crmStage && CRM_GROUP[e.crmStage]) return { group: CRM_GROUP[e.crmStage], confidence: 0.75, reason: `CRM stage ${e.crmStage}` };
  if (e.domainClass === 'investor') return { group: 'investor', confidence: 0.6, reason: `Fund's domain (${e.domain})` };
  return null;
}

/** The evidence as short lines for the judgment (pure). Capped. */
export function condenseEvidence(e, { max = 1100 } = {}) {
  const L = [];
  const where = { ours: 'our own domain', freemail: 'personal address', investor: "a fund's domain", agency: "an agency's domain", company: 'company domain', none: 'no address' }[e.domainClass];
  L.push(`Who: ${e.name ?? 'Unknown'}${e.title ? `, ${e.title}` : ''}${e.company ? ` at ${e.company}` : ''}${e.email ? ` <${e.email}>` : ''} (${where})`);
  if (e.family) L.push('Same last name as you.');
  if (e.bulk) L.push('Address looks automated (no-reply or newsletter).'); else if (e.role) L.push('Role address (info@, billing@ ...).');
  L.push(`Calls: ${e.calls}${e.series ? ', recurring series' : ''}. Emails: ${e.emails}${e.emails ? ` (${e.inbound} from them, ${e.outbound} from us)` : ''}.${e.first ? ` Seen ${e.first} to ${e.last}.` : ''}`);
  if (e.titles.length) L.push(`Titles: ${e.titles.map(t => `"${String(t).slice(0, 60)}"`).join('; ')}`);
  if (e.others.length) L.push(`Also on them: ${e.others.map(o => `${o.name ?? 'someone'}${o.group ? ` (${o.group})` : ''}`).join(', ')}`);
  if (e.colleagues.length) L.push(`Colleagues at ${e.domain}: ${e.colleagues.map(c => `${c.count} set as ${c.group}`).join(', ')}`);
  const ph = Object.entries(e.phrases).sort((a, b) => b[1] - a[1]).map(([g, n]) => `${g} ×${n}`);
  if (ph.length) L.push(`Phrases: ${ph.join(', ')}`);
  if (e.mechanics.length) L.push(`Paperwork: ${e.mechanics.join('; ')}`);
  if (e.tone) L.push(`Tone: ${e.tone}`);
  if (e.crmStage) L.push(`CRM stage: ${e.crmStage}`);
  if (e.slack) L.push('Has a Slack account we have seen.');
  let out = '';
  for (const l of L) { if ((out + l).length + 1 > max) break; out += `${out ? '\n' : ''}${l}`; }
  return out;
}

const clean = (s, n) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, n);

/** The one question for one person (pure). `examples`: confirmed people, as condensed one-liners with their group. */
export function buildPersonJudgmentPrompt({ evidence, groups = DEFAULT_EXTRACTION_GROUPS, context = '', examples = [] }) {
  const list = groups.map(g => `${g.key}: ${g.label}. ${g.description}`).join('\n');
  return `Who is this person to us? Judge from everything below, across all our conversations with them, not one call.

GROUPS:
${list}
${context ? `\nWHAT WE KNOW ABOUT US:\n${context}\n` : ''}${examples.length ? `\nPEOPLE WE CONFIRMED BEFORE (for calibration):\n${examples.map(x => `- ${x}`).join('\n')}\n` : ''}
EVIDENCE:
${condenseEvidence(evidence)}

A warm tone is not friendship: a friendly call about buying from us is a prospect. Someone can have two roles (a friend who invested): give the main one as "group" and the other as "secondary". Family is "friend". Be honest about confidence: little evidence is low confidence.

Answer with ONLY this JSON: {"group":"<key>","secondary":null or "<key>","confidence":<0 to 1>,"reason":"<one short line, the evidence that decided it>"}`;
}

/** The answer, held to known groups (pure). Null when unusable. */
export function parsePersonJudgment(text, groups = DEFAULT_EXTRACTION_GROUPS) {
  const keys = new Set(groups.map(g => g.key));
  let r = null;
  try { r = JSON.parse(String(text ?? '').match(/\{[\s\S]*\}/)?.[0] ?? 'null'); } catch { r = null; }
  const group = typeof r?.group === 'string' && keys.has(r.group.trim()) ? r.group.trim() : null;
  if (!group) return null;
  const secondary = typeof r?.secondary === 'string' && keys.has(r.secondary.trim()) && r.secondary.trim() !== group ? r.secondary.trim() : null;
  const confidence = Number.isFinite(Number(r?.confidence)) ? Math.max(0, Math.min(1, Number(r.confidence))) : 0.5;
  return { group, secondary, confidence, reason: clean(r?.reason, 160) || null };
}

/**
 * One person's judgment: the prior when it is decisive, else one model call. Never throws: a
 * failed call keeps the prior, or nothing.
 * @returns {Promise<{ group, secondary, confidence, reason, ignore?, asked: boolean, failed?: boolean }>}
 */
export async function judgePerson(evidence, { ask, groups = DEFAULT_EXTRACTION_GROUPS, context = '', examples = [] } = {}) {
  const prior = priorFromEvidence(evidence);
  if (prior?.ignore) return { group: null, secondary: null, confidence: 1, reason: prior.reason, ignore: true, asked: false };
  if (prior && prior.confidence >= 0.9) return { ...prior, secondary: null, asked: false };
  let read = null;
  try { read = parsePersonJudgment(await ask(buildPersonJudgmentPrompt({ evidence, groups, context, examples })), groups); } catch { read = null; }
  if (!read) return prior ? { ...prior, secondary: null, asked: true, failed: true } : { group: null, secondary: null, confidence: 0, reason: null, asked: true, failed: true };
  // The model and the evidence agree: surer. They don't: the surer of the two, a little less sure,
  // the other kept as the second role (a colleague of a partner the model can't place stays a partner).
  if (!prior || prior.group === read.group) return { ...read, confidence: prior ? Math.max(read.confidence, prior.confidence) : read.confidence, asked: true };
  if (prior.confidence > read.confidence) return { group: prior.group, secondary: read.group, confidence: Math.min(prior.confidence, 0.75), reason: prior.reason, asked: true };
  return { ...read, secondary: read.secondary ?? prior.group, confidence: Math.min(read.confidence, 0.8), asked: true };
}

/** How much a person's answer matters (pure): low confidence times real volume. One-offs and bulk: 0, never asked. */
export function askPriority({ confidence = 0, volume = 0, ignore = false } = {}) {
  if (ignore || volume <= 1) return 0;
  return Math.round((1 - confidence) * Math.log2(1 + volume) * 100) / 100;
}

/** Who is worth asking at all (pure): priority above zero and confidence under the bar. */
export const worthAsking = (p, bar = 0.85) => askPriority(p) > 0 && Number(p.confidence ?? 0) < bar;

/**
 * Rules for a domain (pure, the learning half): two or more confirmed people at one company domain,
 * all in the same group, propose "everyone at <domain> is <group>". A domain with a disagreement
 * proposes nothing. `confirmed`: [{ email, group }].
 */
export function domainRulesFrom(confirmed = [], { ownDomains = [] } = {}) {
  const by = new Map();
  for (const c of confirmed) {
    if (!c?.email || !c?.group) continue;
    if (!['company', 'agency', 'investor'].includes(domainClass(c.email, { ownDomains }))) continue;
    const d = String(c.email).toLowerCase().split('@')[1];
    by.set(d, [...(by.get(d) ?? []), c.group]);
  }
  return [...by.entries()].filter(([, gs]) => gs.length >= 2 && gs.every(g => g === gs[0]))
    .map(([domain, gs]) => ({ domain, group: gs[0], people: gs.length }));
}

/** Confirmed people as calibration examples (pure, newest first, capped). Rows: { evidence, group_key }. */
export function examplesFrom(rows = [], max = 8) {
  return rows.filter(r => r?.evidence && r?.group_key).slice(0, max).map(r => `${clean(r.evidence, 140)} → ${r.group_key}`);
}
