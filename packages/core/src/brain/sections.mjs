// The GTM Brain (GET-1400): what the company knows about its market, its buyers and its message.
// Company level, never per account: what one customer said and where they stand stays on the
// account (customer memory). The brain is built once by research and then kept improving from what
// it is fed (calls and emails, win/loss, later campaign results), always as PROPOSALS a person or
// their agent accepts.
//
// This file is pure: the item sections (since GET-1410 the vocabulary a proposal may still use, mapped
// to files by markdown.mjs targetOf), the fields each carries, and how evidence is kept and summed up.
// The files themselves: markdown.mjs (pure) and files.mjs (the store).

import { shortQuote } from '../privacy/memoryVisibility.mjs';

/**
 * The sections, in the order the app and the agent read them. `fields`: what an item of the section
 * carries besides its title and body (text, list, number, date, or one of `options`).
 */
export const SECTIONS = [
  { key: 'market', label: 'Market profile', one: 'Item', fields: [
    { key: 'shifting', label: "What's shifting", type: 'list' },
  ] },
  { key: 'personas', label: 'Personas', one: 'Persona', fields: [
    { key: 'role', label: 'Role', type: 'text' },
    { key: 'titles', label: 'Titles', type: 'list' },
    { key: 'responsibilities', label: 'Responsibilities', type: 'list' },
    { key: 'problems', label: 'Problems', type: 'list' },
    { key: 'how_they_buy', label: 'How they buy', type: 'text' },
    { key: 'words', label: 'In their words', type: 'list' },
  ] },
  { key: 'pillars', label: 'Message pillars', one: 'Pillar', fields: [
    { key: 'pain', label: 'Pain', type: 'text' },
    { key: 'value', label: 'Value proposition', type: 'text' },
    { key: 'for', label: 'For', type: 'list' },
    { key: 'proof', label: 'Proof', type: 'list' },
  ] },
  { key: 'objections', label: 'Objections', one: 'Objection', fields: [
    { key: 'response', label: 'Response', type: 'text' },
    { key: 'status', label: 'Status', type: 'enum', options: ['proven', 'hunch'] },
    { key: 'raised', label: 'Raised', type: 'number' },
    { key: 'trend', label: 'Trend', type: 'enum', options: ['new', 'rising', 'steady', 'falling'] },
    { key: 'phrasings', label: 'What they say', type: 'list' },
  ] },
  { key: 'competitors', label: 'Competitors', one: 'Competitor', fields: [
    { key: 'mentions', label: 'Mentions', type: 'number' },
    { key: 'deals', label: 'Deals', type: 'number' },
    { key: 'last_seen', label: 'Last seen', type: 'date' },
    { key: 'how_we_win', label: 'How we win', type: 'text' },
    { key: 'aliases', label: 'Also called', type: 'list' },
  ] },
  { key: 'signals', label: 'Signals', one: 'Signal', fields: [
    { key: 'type', label: 'Type', type: 'enum', options: ['hiring', 'funding', 'leadership', 'tech_stack', 'other'] },
    { key: 'look_for', label: 'Look for', type: 'list' },
    { key: 'why', label: 'Why it matters', type: 'text' },
  ] },
  { key: 'keywords', label: 'Keywords', one: 'Keyword', fields: [
    { key: 'intent', label: 'Intent', type: 'enum', options: ['problem', 'solution', 'competitor', 'category'] },
    { key: 'where', label: 'Where', type: 'list' },
  ] },
  { key: 'voice', label: 'Voice', one: 'Rule', fields: [
    { key: 'do', label: 'Do', type: 'list' },
    { key: 'dont', label: "Don't", type: 'list' },
    { key: 'phrases', label: 'Phrases', type: 'list' },
  ] },
  { key: 'pain-points', label: 'Pain points', one: 'Pain point', fields: [
    { key: 'accounts', label: 'Accounts', type: 'number' },
    { key: 'mentions', label: 'Mentions', type: 'number' },
    { key: 'last_seen', label: 'Last seen', type: 'date' },
    { key: 'phrasings', label: 'How they describe it', type: 'list' },
  ] },
  { key: 'product-feedback', label: 'Product feedback', one: 'Feedback', fields: [
    { key: 'accounts', label: 'Accounts', type: 'number' },
    { key: 'mentions', label: 'Mentions', type: 'number' },
    { key: 'last_seen', label: 'Last seen', type: 'date' },
    { key: 'requests', label: 'What they asked for', type: 'list' },
  ] },
  { key: 'customer-language', label: 'Customer language', one: 'Language', fields: [
    { key: 'phrases', label: 'Verbatim buyer phrases', type: 'list' },
    { key: 'last_seen', label: 'Last seen', type: 'date' },
  ] },
  { key: 'reports', label: 'Reports', one: 'Report', fields: [
    { key: 'kind', label: 'Kind', type: 'enum', options: ['intelligence', 'win-loss', 'leadership', 'other'] },
    { key: 'period_start', label: 'Period start', type: 'date' },
    { key: 'period_end', label: 'Period end', type: 'date' },
  ] },
];

export const SECTION_KEYS = SECTIONS.map(s => s.key);
const BY_KEY = new Map(SECTIONS.map(s => [s.key, s]));
/** The section by key, or null. Pure. */
export const sectionOf = (key) => BY_KEY.get(String(key ?? '').trim().toLowerCase()) ?? null;

/** The items the Market profile always names, by key: the ICP and the Company mirror their sources. */
export const MARKET_ITEMS = { overview: 'Overview', icp: 'Ideal customer profile', company: 'Company' };

/** The Market profile item a title names: overview, icp or company, else null. Pure. */
export function marketKeyOf(title) {
  const t = String(title ?? '').trim().toLowerCase();
  if (/^(ideal customer( profile)?|icp)$/.test(t)) return 'icp';
  if (/^(overview|market overview|what'?s shifting)$/.test(t)) return 'overview';
  if (/^(company|about us|our company)$/.test(t)) return 'company';
  return null;
}

/** An item's key from its title: "RevOps leader" -> "revops-leader". Pure. */
export function itemKey(title) {
  return String(title ?? '').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80) || null;
}

const clip = (s, n) => { const t = String(s ?? '').replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };
const num = (v) => (Number.isFinite(Number(v)) && Number(v) >= 0 ? Math.round(Number(v)) : null);

/**
 * An item's fields as its section defines them: unknown keys dropped, lists as arrays of short
 * strings, numbers as numbers, options checked. Pure.
 */
export function cleanFields(section, fields) {
  const spec = sectionOf(section)?.fields ?? [];
  const f = fields && typeof fields === 'object' ? fields : {};
  const out = {};
  for (const s of spec) {
    if (!Object.hasOwn(f, s.key)) continue;
    const v = f[s.key];
    if (v == null || v === '') continue;
    if (s.type === 'list') {
      const list = (Array.isArray(v) ? v : String(v).split('\n')).map(x => clip(x, 400)).filter(Boolean).slice(0, 30);
      if (list.length) out[s.key] = list;
    } else if (s.type === 'number') {
      const n = num(v); if (n != null) out[s.key] = n;
    } else if (s.type === 'enum') {
      const o = String(v).trim().toLowerCase().replace(/\s+/g, '_');
      if (s.options.includes(o)) out[s.key] = o;
    } else if (s.type === 'date') {
      const d = Date.parse(String(v)); if (Number.isFinite(d)) out[s.key] = new Date(d).toISOString().slice(0, 10);
    } else {
      const t = clip(v, 2000); if (t) out[s.key] = t;
    }
  }
  return out;
}

const QUOTES = 8, ACCOUNTS = 20, SOURCES = 12;
const COUNT_KEYS = ['calls', 'emails', 'accounts', 'deals', 'mentions', 'won', 'lost'];

/**
 * Evidence, kept the same way everywhere: quotes (each one short, about 25 words, with its source
 * label: "Dana Whitlock, call, 4 Nov"), the accounts it came from, sources (URLs or pages), counts,
 * and a one-line note. Pure.
 */
export function cleanEvidence(e) {
  const v = e && typeof e === 'object' ? e : {};
  const quotes = [];
  for (const q of Array.isArray(v.quotes) ? v.quotes : []) {
    const text = shortQuote(typeof q === 'string' ? q : q?.text);
    if (!text || quotes.some(x => x.text === text)) continue;
    quotes.push({ text, label: clip(q?.label, 120) || null, account: clip(q?.account, 120) || null, ref: clip(q?.ref, 400) || null, at: q?.at ? String(q.at).slice(0, 25) : null });
    if (quotes.length >= QUOTES) break;
  }
  const accounts = [];
  for (const a of Array.isArray(v.accounts) ? v.accounts : []) {
    const name = clip(typeof a === 'string' ? a : a?.name, 120);
    if (!name || accounts.some(x => x.name.toLowerCase() === name.toLowerCase())) continue;
    accounts.push({ id: typeof a === 'object' && a?.id ? String(a.id) : null, name });
    if (accounts.length >= ACCOUNTS) break;
  }
  const sources = [];
  for (const s of Array.isArray(v.sources) ? v.sources : []) {
    const url = typeof s === 'string' ? s : s?.url;
    const title = clip(typeof s === 'string' ? null : s?.title, 160) || null;
    const u = /^https?:\/\//i.test(String(url ?? '')) ? String(url).slice(0, 500) : null;
    if (!u && !title) continue;
    if (sources.some(x => (u && x.url === u) || (!u && x.title === title))) continue;
    sources.push({ title, url: u });
    if (sources.length >= SOURCES) break;
  }
  const counts = {};
  for (const k of COUNT_KEYS) { const n = num(v.counts?.[k]); if (n != null) counts[k] = n; }
  const out = {};
  if (quotes.length) out.quotes = quotes;
  if (accounts.length) out.accounts = accounts;
  if (sources.length) out.sources = sources;
  if (Object.keys(counts).length) out.counts = counts;
  const note = clip(v.note, 300);
  if (note) out.note = note;
  if (v.since) out.since = String(v.since).slice(0, 25);
  return out;
}

/** Two evidence records as one: the newer quotes first, counts from the newer when it has them. Pure. */
export function mergeEvidence(older, newer) {
  const a = cleanEvidence(older), b = cleanEvidence(newer);
  return cleanEvidence({
    quotes: [...(b.quotes ?? []), ...(a.quotes ?? [])],
    accounts: [...(b.accounts ?? []), ...(a.accounts ?? [])],
    sources: [...(b.sources ?? []), ...(a.sources ?? [])],
    counts: { ...(a.counts ?? {}), ...(b.counts ?? {}) },
    note: b.note ?? a.note ?? null,
    since: b.since ?? a.since ?? null,
  });
}

/** Has this evidence anything to show (a quote, a source, an account or a count)? Pure. */
export const hasEvidence = (e) => {
  const v = cleanEvidence(e);
  return !!(v.quotes?.length || v.sources?.length || v.accounts?.length || Object.values(v.counts ?? {}).some(n => n > 0));
};

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const dayOf = (iso) => { const d = new Date(iso ?? ''); return Number.isNaN(d.getTime()) ? null : `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}`; };
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** "Updated 18 Nov from 3 calls", "Updated 18 Nov", or null. Pure. */
export function updatedLine({ updated_at = null, evidence = null } = {}) {
  const d = dayOf(updated_at);
  if (!d) return null;
  const c = cleanEvidence(evidence).counts ?? {};
  const from = [c.calls ? plural(c.calls, 'call') : null, c.emails ? plural(c.emails, 'email') : null].filter(Boolean);
  if (from.length) return `Updated ${d} from ${from.join(' and ')}`;
  const src = cleanEvidence(evidence).sources?.length;
  return src ? `Updated ${d} from ${plural(src, 'source')}` : `Updated ${d}`;
}

/** One line on what backs a proposal: "Named in 4 calls at 3 accounts". Pure. */
export function evidenceLine(evidence) {
  const v = cleanEvidence(evidence);
  const c = v.counts ?? {};
  const parts = [];
  if (c.mentions) parts.push(plural(c.mentions, 'mention'));
  if (c.calls) parts.push(plural(c.calls, 'call'));
  if (c.emails) parts.push(plural(c.emails, 'email'));
  const accounts = c.accounts ?? v.accounts?.length ?? 0;
  if (accounts) parts.push(plural(accounts, 'account'));
  if (c.deals) parts.push(plural(c.deals, 'deal'));
  if (c.won || c.lost) parts.push(`${c.won ?? 0} won, ${c.lost ?? 0} lost`);
  if (!parts.length && v.sources?.length) parts.push(plural(v.sources.length, 'source'));
  return parts.join(' · ') || null;
}

/**
 * A proposal or an item, checked: a known section, a title, its fields and evidence cleaned.
 * -> { ok: true, value } | { ok: false, error }. Pure.
 */
export function cleanInput(input = {}) {
  const section = sectionOf(input.section);
  if (!section) return { ok: false, error: 'unknown_section' };
  const title = clip(input.title, 160);
  if (!title) return { ok: false, error: 'title_required' };
  // The Market profile's own items keep their keys, whatever they are called ("ICP" is the ICP).
  const marketKey = section.key === 'market' ? marketKeyOf(title) : null;
  const key = input.key ? itemKey(input.key) : marketKey ?? itemKey(title);
  if (!key) return { ok: false, error: 'title_required' };
  const body = input.body == null ? null : String(input.body).replace(/\r\n/g, '\n').trim().slice(0, 20_000);
  return { ok: true, value: { section: section.key, key, title, body, fields: cleanFields(section.key, input.fields), evidence: cleanEvidence(input.evidence) } };
}
