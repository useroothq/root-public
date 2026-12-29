// Complaints by customer (GET-1837): what customers find slow, manual, confusing or broken, grouped
// by theme, with how many DISTINCT accounts raised each in a window (default this calendar quarter).
//
// `search { tag: "friction" }` lists every friction point, newest first, grouped by topic: good for
// reading, no use for "slow setup: 7 customers this quarter". This counts. The themes are the same
// Pulse topics (memory_topics) and the points the same tagged beliefs (memory_beliefs, tags friction
// or bug); a point's facts (source_claim_ids) say who said it and when, and an account is a company,
// so two people at one customer count once (a person with no company counts as themself).
//
// Only facts said in the window count. The window before it (the previous calendar quarter, or the
// same length before a custom window) is counted beside it, so a theme reads as new or growing.
//
// Themes (GET-1840): when the workspace's facts are filed in friction or bug themes (fact_themes,
// claim_themes: facts that say the same thing, grouped by meaning), a fact groups under its theme and
// the complaint carries the theme's id, so search { theme } opens it. A fact in no theme yet keeps its
// Pulse topic, so a workspace never themed reads exactly as before.
//
// Facts, not only points (GET-1846): the board also counts the themed facts underneath directly. A
// complaint is what an existing customer finds slow, broken, missing or annoying: a fact tagged
// friction or bug, or a pain, risk signal, objection or blocker from an account that is a customer,
// or a customer's requirement whose words say something broke. Our own side's words never count.

import { pct1 } from '../metrics/rates.mjs';
import { companiesOf } from './objections.mjs';
import { isSharedPoint } from '../memory/topics.mjs';
import { isOurSideClaim } from '../db/claimCategories.js';

const DAY = 86_400_000;
export const COMPLAINT_TAGS = Object.freeze(['friction', 'bug']);
/** Fact categories that are a complaint when an existing customer says them (GET-1846). */
export const CUSTOMER_COMPLAINT_CATEGORIES = Object.freeze(['pain', 'risk_signal', 'objection', 'blocker']);
/** Every kind a complaint can be: the tags, the customer categories, and a requirement that says something broke. */
export const COMPLAINT_KINDS = Object.freeze([...COMPLAINT_TAGS, ...CUSTOMER_COMPLAINT_CATEGORIES, 'requirement']);
// The words that make a requirement a complaint: something of ours stopped, broke, dropped or went wrong.
// A bare "stop", "drop" or "fail" is left out: "one-stop", "drag and drop" and "must never fail" are wishes.
const BROKE = /\b(stop(s|ped|ping)|breaks|breaking|broke|broken|drop(s|ped|ping)|silently|wrong|fail(s|ed|ing|ure|ures)|crash(es|ed|ing)?|not working|(does|did|do|is|was) ?n[o']?t work(ing)?|won'?t work)\b/i;
// Words that say it gets in their way, though nothing broke (GET-1890): muted, too chatty, gave up on it.
const IN_THE_WAY = /\b(mut(e|es|ed|ing)|too (chatty|noisy|loud|many|much|slow|hard|complicated|fiddly)|chatty|noisy|spamm?(y|ing|ed)?|annoy(s|ed|ing)|overwhelm(s|ed|ing)?|gave up|give up|giving up|nobody (reads|uses|looks|opens)|no one (reads|uses|looks|opens)|ignor(e|es|ed|ing) (it|them|the)|confus(es|ed|ing))\b/i;
// Pure praise with no complaint words should never count as friction/complaint even if mistagged.
const PRAISE = /\b(?:found it (?:quick|easy|simple|fast|smooth|great)|worked (?:great|well|smoothly)|really (?:like|liked|love|loved)|no (?:issues|problems|complaints)|went (?:smoothly|well))\b/i;
const COMPLAINT_SIGNAL = /\b(?:but|however|although|slow|delay|took (?:too )?long|weeks?|broke|broken|breaks|fail|issue|problem|bug|missing|mute|noisy|chatty|hard|confus|frustrat|annoy|stuck|manual|by hand)\b/i;
// An engine v2 item our side said (a line we spoke, our answer to them).
const OUR_KINDS = new Set(['ours', 'response']);
const CUSTOMER_STAGES = new Set(['client', 'customer']);
const must = (r) => { if (r?.error) throw new Error(r.error.message ?? String(r.error)); return r?.data; };
const clip = (s, n) => { const x = String(s ?? '').replace(/\s+/g, ' ').trim(); return x.length > n ? `${x.slice(0, n - 1)}…` : x; };

/**
 * The window: 'quarter' (default, this calendar quarter so far), 'month', 'year', 'Nd' (the last N
 * days) or an ISO date. `before` starts the window before it: the previous calendar quarter, month
 * or year, else the same length. Pure.
 */
export function complaintPeriod(since = 'quarter', now = Date.now()) {
  const s = String(since ?? 'quarter').trim().toLowerCase() || 'quarter';
  const d = new Date(now);
  const y = d.getUTCFullYear(), m = d.getUTCMonth();
  const utc = (yy, mm) => new Date(Date.UTC(yy, mm, 1)).toISOString();
  let from, before, label = s;
  if (s === 'quarter') { const q = m - (m % 3); from = utc(y, q); before = utc(y, q - 3); }
  else if (s === 'month') { from = utc(y, m); before = utc(y, m - 1); }
  else if (s === 'year') { from = utc(y, 0); before = utc(y - 1, 0); }
  else {
    const days = /^(\d{1,4})\s*d(ays?)?$/.exec(s);
    const at = days ? now - Math.min(730, Number(days[1])) * DAY : Date.parse(String(since));
    if (!Number.isFinite(at) || at > now) return complaintPeriod('quarter', now);
    from = new Date(at).toISOString();
    before = new Date(at - (now - at)).toISOString();
    label = days ? `${Number(days[1])}d` : from.slice(0, 10);
  }
  return { from, to: new Date(now).toISOString(), before, label };
}

/**
 * Each point's facts, split by the complaint theme they are filed in (GET-1840). `themeOf` maps claim
 * id → { id, name }. A fact in no theme stays on the point under its topic. Pure.
 */
export function pointsByTheme(points, themeOf = new Map()) {
  if (!themeOf?.size) return points;
  const out = [];
  for (const p of points) {
    const parts = new Map();
    for (const id of p.source_claim_ids ?? []) {
      const t = themeOf.get(id) ?? null;
      const key = t ? t.id : '';
      const part = parts.get(key) ?? { t, ids: [] };
      part.ids.push(id);
      parts.set(key, part);
    }
    if (!parts.size) { out.push(p); continue; }
    for (const [key, { t, ids }] of parts) {
      out.push({ ...p, id: key ? `${p.id}:${key}` : p.id, topic: t?.name ?? p.topic, theme_id: t?.id ?? null, source_claim_ids: ids });
    }
  }
  return out;
}

/**
 * Group complaint points by theme (its theme_id when it has one, else its topic). points: [{ id, topic, text, tags, source_claim_ids }]; facts: Map
 * claim id → { id, entity_id, said_at, quote?, source_ref? }; companyOf(entityId) → account id;
 * names: account id → name; period: complaintPeriod.
 *
 * -> [{ theme, kinds, accounts, mentions, accounts_before, trend, account_names, points, quotes }]
 *    most accounts first; themes with nothing said in the window are left out. Pure.
 */
export function groupComplaints({ points = [], facts = new Map(), companyOf = (id) => id, names = new Map(), period }) {
  // By time, never as strings: a fact's date may be '2026-10-01', '…+00:00' or another offset.
  const from = Date.parse(period.from), to = Date.parse(period.to), before = Date.parse(period.before);
  const ms = (f) => Date.parse(f.said_at ?? '');
  const inNow = (f) => { const x = ms(f); return Number.isFinite(x) && x >= from && x <= to; };
  const inBefore = (f) => { const x = ms(f); return Number.isFinite(x) && x >= before && x < from; };
  const groups = new Map();
  for (const p of points) {
    const theme = p.topic || 'Other';
    const key = p.theme_id ? `theme:${p.theme_id}` : `topic:${theme}`;
    const g = groups.get(key) ?? { theme, theme_id: p.theme_id ?? null, kinds: new Set(), now: new Map(), before: new Set(), points: [], seen: new Set() };
    for (const k of p.tags ?? []) if (COMPLAINT_KINDS.includes(k)) g.kinds.add(k);
    let said = false;
    for (const id of p.source_claim_ids ?? []) {
      const f = facts.get(id);
      if (!f || g.seen.has(f.id)) continue;
      const account = companyOf(f.entity_id) ?? f.entity_id;
      if (!account) continue;
      if (inNow(f)) { g.seen.add(f.id); g.now.set(f.id, { ...f, account }); said = true; }
      else if (inBefore(f)) g.before.add(account);
    }
    if (said && g.points.length < 3) g.points.push(clip(p.text, 240));
    groups.set(key, g);
  }
  const out = [];
  for (const g of groups.values()) {
    const now = [...g.now.values()];
    if (!now.length) continue;
    const accounts = [...new Set(now.map(f => f.account))];
    // The two best lines, from two accounts when two said it: a quote beats a summary, newer beats older.
    const ranked = now.filter(f => f.quote).sort((a, b) => ms(b) - ms(a));
    const quotes = [];
    for (const f of ranked) if (quotes.length < 2 && !quotes.some(q => q.account === f.account)) quotes.push(f);
    for (const f of ranked) if (quotes.length < 2 && !quotes.includes(f)) quotes.push(f);
    const before = g.before.size;
    const n = accounts.length;
    out.push({
      theme: g.theme, ...(g.theme_id ? { theme_id: g.theme_id } : {}), kinds: [...g.kinds], accounts: n, mentions: now.length, accounts_before: before,
      trend: before === 0 ? 'new' : n >= before * 1.5 && n - before >= 2 ? 'rising' : n <= before * 0.6 ? 'falling' : 'steady',
      account_names: accounts.map(a => names.get(a)).filter(Boolean).slice(0, 10),
      points: g.points,
      quotes: quotes.map(f => ({ text: clip(f.quote, 300), account: names.get(f.account) ?? null, said_at: f.said_at, ref: f.source_ref ?? null })),
    });
  }
  return out.sort((a, b) => b.accounts - a.accounts || b.mentions - a.mentions || a.theme.localeCompare(b.theme));
}

/**
 * Is this fact a complaint (GET-1846)? What an existing customer finds slow, broken, missing or
 * annoying:
 *   - a fact tagged friction or bug (its Pulse point, or its friction or bug theme);
 *   - a pain, risk signal, objection or blocker from an account that is a customer;
 *   - a customer's requirement only when its words say something broke or fails, or that it gets in
 *     their way (muted, too chatty, gave up on it).
 * Our own side's words never count. Pure.
 */
export function isComplaintFact({ value, tagged = false, customer = false } = {}) {
  if (!value || typeof value !== 'object' || isOurSideClaim(value)) return false;
  if (OUR_KINDS.has(String(value.metadata?.kind ?? ''))) return false;
  const words = `${value.content ?? ''} ${value.metadata?.quote ?? ''}`;
  if (PRAISE.test(words) && !COMPLAINT_SIGNAL.test(words)) return false;
  if (tagged) return true;
  if (!customer) return false;
  const cat = String(value.category ?? '').toLowerCase();
  if (CUSTOMER_COMPLAINT_CATEGORIES.includes(cat)) return true;
  if (cat === 'requirement') return saysItBroke(words) || getsInTheWay(words);
  return false;
}

/** Do these words say it gets in their way ("people have started muting the channel", "too chatty")? Pure. */
export function getsInTheWay(text) {
  return IN_THE_WAY.test(String(text ?? ''));
}

/** Do these words say something broke or fails ("stopped", "breaks", "dropped", "silently", "wrong")? Pure. */
export function saysItBroke(text) {
  return BROKE.test(String(text ?? ''));
}

/**
 * The accounts among these that are customers: a won deal, a client or customer stage, a CS status of
 * client (entity_list_rows, the same tests the monitors and the customer success report use), or a
 * lifecycle of customer (claims). -> Set of account ids. Never throws: a read that fails counts no one.
 */
export async function customerAccounts(db, ws, accountIds) {
  const ids = [...new Set((accountIds ?? []).filter(Boolean))];
  const out = new Set();
  const low = (v) => String(v ?? '').trim().toLowerCase();
  for (let i = 0; i < ids.length; i += 200) {
    const part = ids.slice(i, i + 200);
    try {
      for (const r of must(await db.from('entity_list_rows').select('entity_id, won_deals, stage, cs')
        .eq('workspace_id', ws).eq('kind', 'account').in('entity_id', part)) ?? []) {
        if (Number(r.won_deals) > 0 || CUSTOMER_STAGES.has(low(r.stage)) || low(r.cs?.status) === 'client') out.add(r.entity_id);
      }
    } catch (e) { console.warn('[COMPLAINTS] customer rows not read:', e?.message ?? e); }
    try {
      for (const r of must(await db.from('claims').select('entity_id, property, value')
        .eq('workspace_id', ws).in('property', ['lifecycle', 'pipeline_stage']).is('invalid_at', null).in('entity_id', part)) ?? []) {
        const v = low(r.value && typeof r.value === 'object' ? r.value.value : r.value);
        if (CUSTOMER_STAGES.has(v)) out.add(r.entity_id);
      }
    } catch (e) { console.warn('[COMPLAINTS] customer stages not read:', e?.message ?? e); }
  }
  return out;
}

/**
 * The complaints board for one workspace. `filterFacts(rows)` is the reader's rule over claim rows (the
 * report passes filterDerivedForViewer): it may shorten or blank a quote, never add a row.
 *
 * Two sources, one count (GET-1846). A complaint fact filed under a live theme (claim_themes,
 * fact_themes) groups by that theme. A complaint fact in no theme keeps its Pulse point's topic, so a
 * workspace never themed reads exactly as before.
 * -> { period, totals: { themes, accounts, mentions }, complaints }
 */
export async function complaintsBoard(db, ws, { since = 'quarter', now = Date.now(), filterFacts = async (rows) => rows, limit = 25 } = {}) {
  const period = complaintPeriod(since, now);
  const seen = new Map();
  for (const tag of COMPLAINT_TAGS) {
    const rows = must(await db.from('memory_beliefs').select('id, topic_id, text, source_claim_ids, tags, audience')
      .eq('workspace_id', ws).eq('status', 'current').is('scope_entity_id', null).contains('tags', [tag]).limit(4000)) ?? [];
    // The shared layer only: a point written from one member's private conversations is theirs alone.
    for (const r of rows) if (isSharedPoint(r)) seen.set(r.id, r);
  }
  const beliefs = [...seen.values()];
  const topicIds = [...new Set(beliefs.map(b => b.topic_id).filter(Boolean))];
  const nameOfTopic = new Map();
  for (let i = 0; i < topicIds.length; i += 200) {
    for (const t of must(await db.from('memory_topics').select('id, name').eq('workspace_id', ws).in('id', topicIds.slice(i, i + 200))) ?? []) nameOfTopic.set(t.id, t.name);
  }
  const points = beliefs.map(b => ({ id: b.id, topic: nameOfTopic.get(b.topic_id) ?? 'Other', text: b.text, tags: b.tags ?? [], source_claim_ids: b.source_claim_ids ?? [] }));

  // The facts: the Pulse points' own, every fact filed in a friction or bug theme, and the facts read
  // since the window before that can be a customer's complaint (pain, risk, objection, blocker, requirement).
  const tagged = new Set(points.flatMap(p => p.source_claim_ids));
  const byId = new Map();
  const loadByIds = async (ids) => {
    const want = [...new Set(ids)].filter(id => id && !byId.has(id));
    for (let i = 0; i < want.length; i += 200) {
      for (const r of must(await db.from('claims').select(CLAIM_COLUMNS)
        .eq('workspace_id', ws).is('invalid_at', null).in('id', want.slice(i, i + 200))) ?? []) byId.set(r.id, r);
    }
  };
  await loadByIds([...tagged]);
  const tagLinks = await pageAll((a, b) => db.from('claim_themes').select('claim_id')
    .eq('workspace_id', ws).in('category', [...COMPLAINT_TAGS]).order('claim_id').range(a, b), 'tagged themes');
  for (const l of tagLinks) tagged.add(l.claim_id);
  await loadByIds(tagLinks.map(l => l.claim_id));
  // A fact is never computed before it was said, so this reads every fact said since `before` (plus
  // older ones read late, which the window drops).
  const recent = await pageAll((a, b) => db.from('claims').select(CLAIM_COLUMNS)
    .eq('workspace_id', ws).like('property', 'note.%').is('invalid_at', null)
    .in('value->>category', [...CUSTOMER_COMPLAINT_CATEGORIES, 'requirement'])
    .gte('computed_at', period.before).order('id').range(a, b), 'recent facts');
  for (const r of recent) if (!byId.has(r.id)) byId.set(r.id, r);

  const saidOf = (r) => r.value?.metadata?.occurred_at ?? r.valid_from ?? r.computed_at ?? null;
  const hi = Date.parse(period.to);
  const inRange = (r) => { const x = Date.parse(saidOf(r) ?? ''); return Number.isFinite(x) && x >= Date.parse(period.before) && x <= hi; };
  const raw = [...byId.values()].filter(r => tagged.has(r.id) || inRange(r));
  const company = await companiesOf(db, ws, raw.map(r => r.entity_id));
  const accountOf = (id) => company.get(id) ?? id;
  const customers = await customerAccounts(db, ws, raw.filter(r => !tagged.has(r.id)).map(r => accountOf(r.entity_id)));
  // Decided on the stored words, before the reader's rule may shorten them, so every reader counts the same.
  const complaintRows = raw.filter(r => isComplaintFact({ value: r.value, tagged: tagged.has(r.id), customer: customers.has(accountOf(r.entity_id)) }));
  const isComplaint = new Set(complaintRows.map(r => r.id));

  const readable = await filterFacts(complaintRows);
  const facts = new Map();
  for (const r of readable ?? []) {
    const m = r.value?.metadata ?? {};
    facts.set(r.id, { id: r.id, entity_id: r.entity_id, said_at: saidOf(r), quote: m.quote ?? null, source_ref: m.source_ref ?? null });
  }
  const accountIds = [...new Set([...facts.values()].map(f => accountOf(f.entity_id)))];
  const names = new Map();
  for (let i = 0; i < accountIds.length; i += 200) {
    for (const c of must(await db.from('companies').select('id, name, domain').eq('workspace_id', ws).in('id', accountIds.slice(i, i + 200))) ?? []) names.set(c.id, c.name || c.domain);
  }

  // A themed fact is one point under its theme, newest first; the rest stay on their Pulse point's topic.
  const themeOf = await complaintThemes(db, ws, complaintRows.map(r => ({ id: r.id, category: r.value?.category, tagged: tagged.has(r.id) })));
  const time = (r) => Date.parse(saidOf(r) ?? '') || 0;
  const themePoints = complaintRows.filter(r => themeOf.has(r.id)).sort((a, b) => time(b) - time(a)).map(r => {
    const t = themeOf.get(r.id);
    return { id: `fact:${r.id}`, topic: t.name, theme_id: t.id, text: r.value?.content ?? '', tags: [t.kind], source_claim_ids: [r.id] };
  });
  const topicPoints = points
    .map(p => ({ ...p, source_claim_ids: p.source_claim_ids.filter(id => isComplaint.has(id) && !themeOf.has(id)) }))
    .filter(p => p.source_claim_ids.length);
  // What customers said about our product (GET-1859): a bug, friction or slow setup kept as a claim
  // about us, counted under its theme beside the facts in the same theme.
  const aboutPoints = await aboutUsComplaints(db, ws, { period, themeOf, customersOf: (ids) => customerAccounts(db, ws, ids), facts });
  const used = new Set([...themePoints, ...topicPoints, ...aboutPoints].flatMap(p => p.source_claim_ids));

  const missing = [...new Set(aboutPoints.map(p => p.account))].filter(id => id && !names.has(id));
  for (let i = 0; i < missing.length; i += 200) {
    for (const c of must(await db.from('companies').select('id, name, domain').eq('workspace_id', ws).in('id', missing.slice(i, i + 200))) ?? []) names.set(c.id, c.name || c.domain);
  }
  const all = groupComplaints({ points: [...themePoints, ...topicPoints, ...aboutPoints], facts, companyOf: accountOf, names, period });
  const distinct = new Set();
  const lo = Date.parse(period.from);
  for (const f of facts.values()) {
    const x = Date.parse(f.said_at ?? '');
    if (Number.isFinite(x) && x >= lo && x <= hi && used.has(f.id)) distinct.add(accountOf(f.entity_id));
  }
  const complaints = all.slice(0, limit).map(c => ({ ...c, share_of_complaining_accounts_pct: pct1(c.accounts, distinct.size) }));
  return {
    period: { from: period.from.slice(0, 10), to: period.to.slice(0, 10), before: period.before.slice(0, 10), label: period.label },
    totals: { themes: all.length, accounts: distinct.size, mentions: all.reduce((n, c) => n + c.mentions, 0) },
    complaints,
  };
}

/** The kinds of a claim about us that are a complaint (GET-1859): something broke, was hard, or setup dragged. */
export const ABOUT_US_COMPLAINT_KINDS = Object.freeze(['bug', 'friction', 'setup']);

/**
 * A customer's complaints about our product kept as claims about us (about_us_claims), as points under
 * their theme (GET-1859). Only rows with a live theme, from an account that is a customer, said since
 * the window before. Adds each row to `facts` (keyed `about:<id>`; a private quote is left out) and
 * returns the points, each with its account. A theme named like one the facts use is that theme. Never throws.
 */
async function aboutUsComplaints(db, ws, { period, themeOf, customersOf, facts }) {
  try {
    const rows = must(await db.from('about_us_claims').select('id, kind, content, quote, quote_private, company_id, contact_id, source_ref, occurred_at, theme_id')
      .eq('workspace_id', ws).eq('home', 'our_product').in('kind', [...ABOUT_US_COMPLAINT_KINDS]).is('retired_at', null)
      .not('theme_id', 'is', null).gte('occurred_at', period.before).limit(4000)) ?? [];
    if (!rows.length) return [];
    const customers = await customersOf(rows.map(r => r.company_id).filter(Boolean));
    const mine = rows.filter(r => r.company_id && customers.has(r.company_id));
    if (!mine.length) return [];
    // The theme, past any merge, and the id the facts' theme of the same name goes by.
    const themes = new Map();
    const read = async (ids) => {
      const need = [...new Set(ids)].filter(id => id && !themes.has(id));
      for (let i = 0; i < need.length; i += 200) {
        for (const t of must(await db.from('fact_themes').select('id, name, merged_into').eq('workspace_id', ws).in('id', need.slice(i, i + 200))) ?? []) themes.set(t.id, t);
      }
    };
    await read(mine.map(r => r.theme_id));
    await read([...themes.values()].map(t => t.merged_into).filter(Boolean));
    const live = (id) => { const t = themes.get(id); if (!t?.merged_into) return t ?? null; const s = themes.get(t.merged_into); return s && !s.merged_into ? s : null; };
    const key = (name) => String(name ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
    const lead = new Map();
    for (const t of themeOf.values()) if (!lead.has(key(t.name))) lead.set(key(t.name), t.id);
    const out = [];
    for (const r of mine) {
      const t = live(r.theme_id);
      if (!t) continue;
      const id = `about:${r.id}`;
      facts.set(id, { id, entity_id: r.company_id, said_at: r.occurred_at, quote: r.quote_private ? null : (r.quote ?? null), source_ref: r.source_ref ?? null });
      out.push({ id, account: r.company_id, topic: t.name, theme_id: lead.get(key(t.name)) ?? t.id, text: r.content ?? '', tags: [r.kind === 'bug' ? 'bug' : 'friction'], source_claim_ids: [id] });
    }
    return out;
  } catch (e) {
    if (!missingTable(e) && !/theme_id/.test(String(e?.message ?? ''))) console.warn('[COMPLAINTS] claims about us not read:', e?.message ?? e);
    return [];
  }
}

const CLAIM_COLUMNS = 'id, entity_id, property, value, valid_from, computed_at, supporting_observation_ids';
const PAGE = 1000;
const MAX_ROWS = 20000;
const missingTable = (e) => /claim_themes|fact_themes|does not exist|schema cache/i.test(String(e?.message ?? e ?? ''));

/** Every row of a paged read, up to MAX_ROWS. Empty when the table is not there yet. */
async function pageAll(page, what) {
  const out = [];
  try {
    for (let a = 0; a < MAX_ROWS; a += PAGE) {
      const rows = must(await page(a, a + PAGE - 1)) ?? [];
      out.push(...rows);
      if (rows.length < PAGE) break;
    }
  } catch (e) {
    if (!missingTable(e)) console.warn(`[COMPLAINTS] ${what} not read:`, e?.message ?? e);
  }
  return out;
}

/**
 * The theme each complaint fact is filed in (GET-1840, GET-1846): claim id → { id, name, kind }.
 * facts: [{ id, category, tagged }]. A tagged fact may sit in its friction or bug theme; any complaint
 * may sit in its own category's theme. The theme the reader named comes first, then friction, bug,
 * the category. A merged theme reads as the theme it merged into, and themes in different categories
 * with the same name are one. Empty when the workspace has none, or the tables are not there yet:
 * the board then groups by topic.
 */
async function complaintThemes(db, ws, facts) {
  const out = new Map();
  try {
    const want = new Map(facts.map(f => [f.id, f]));
    const ids = [...want.keys()];
    const links = [];
    for (let i = 0; i < ids.length; i += 200) {
      links.push(...(must(await db.from('claim_themes').select('claim_id, category, theme_id, via').eq('workspace_id', ws).in('claim_id', ids.slice(i, i + 200))) ?? []));
    }
    const allowed = (l) => {
      const f = want.get(l.claim_id);
      if (!f) return false;
      const cat = String(l.category ?? '').toLowerCase();
      if (COMPLAINT_TAGS.includes(cat)) return f.tagged;
      return COMPLAINT_KINDS.includes(cat) && cat === String(f.category ?? '').toLowerCase();
    };
    const rank = (l) => (l.via === 'reader' ? 0 : 10) + (COMPLAINT_TAGS.includes(l.category) ? COMPLAINT_TAGS.indexOf(l.category) : COMPLAINT_TAGS.length);
    const mine = links.filter(allowed).sort((a, b) => rank(a) - rank(b));
    const themes = new Map();
    const read = async (list) => {
      const need = [...new Set(list)].filter(id => id && !themes.has(id));
      for (let i = 0; i < need.length; i += 200) {
        for (const t of must(await db.from('fact_themes').select('id, name, merged_into').eq('workspace_id', ws).in('id', need.slice(i, i + 200))) ?? []) themes.set(t.id, t);
      }
    };
    await read(mine.map(l => l.theme_id));
    await read([...themes.values()].map(t => t.merged_into).filter(Boolean));
    const live = (id) => {
      const t = themes.get(id);
      if (!t?.merged_into) return t ?? null;
      const s = themes.get(t.merged_into);
      return s && !s.merged_into ? s : null;
    };
    const picked = new Map();
    for (const l of mine) {
      if (picked.has(l.claim_id)) continue;
      const t = live(l.theme_id);
      if (t) picked.set(l.claim_id, { t, kind: String(l.category).toLowerCase() });
    }
    // One theme per name: the id with the most facts here speaks for it.
    const key = (name) => String(name ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
    const votes = new Map();
    for (const { t } of picked.values()) {
      const byId = votes.get(key(t.name)) ?? new Map();
      byId.set(t.id, (byId.get(t.id) ?? 0) + 1);
      votes.set(key(t.name), byId);
    }
    const lead = new Map();
    for (const [k, byId] of votes) lead.set(k, [...byId].sort((a, b) => b[1] - a[1] || String(a[0]).localeCompare(String(b[0])))[0][0]);
    for (const [claimId, { t, kind }] of picked) out.set(claimId, { id: lead.get(key(t.name)), name: t.name, kind });
  } catch (e) {
    if (!missingTable(e)) console.warn('[COMPLAINTS] themes not read:', e?.message ?? e);
    return new Map();
  }
  return out;
}
