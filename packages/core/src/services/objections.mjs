// Objections (GET-1383): what buyers push back on, read from memory. No table of its own. Buyers only
// (GET-1386): a prospect's or a customer's pushback, never our own team's, a partner's or an advisor's.
//
// Memory already holds them two ways:
//   - facts: every call and email read files what a buyer pushed back on as a fact with category
//     `objection` (claims `note.*`), with the buyer's words (metadata.quote) and where it was said
//     (metadata.source_ref, source_title). The conversation card carries `signal:objection`.
//   - Pulse: the points tagged `objection` (memory_beliefs, tags) group those facts by topic
//     ("Security", "Pricing"). A topic is what this file calls an objection: one thing buyers raise,
//     said by many accounts in many words.
//
// Three readers share it: the live Objections dashboard (objectionsBoard), the pre-meeting brief's
// "Likely objections" (likelyObjections), and the Objection playbook page (the workflow's memory
// step reads objectionsPrimer). The playbook page is a page kept current: key `objection-playbook`.

import { readFile as readBrainFile } from '../brain/markdown.mjs';
import { sinceOf } from './workflowOwnPlan.mjs';

export const OBJECTION_PAGE_KEY = 'objection-playbook';
export const OBJECTION_PAGE_TITLE = 'Objection playbook';
const OTHER = 'Other';
const plural = (n, one) => `${n} ${one}${n === 1 ? '' : 's'}`;
const DAY = 86_400_000;
const must = (r) => { if (r?.error) throw new Error(r.error.message ?? String(r.error)); return r?.data; };
const clip = (s, n) => { const t = String(s ?? '').replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };

/** The window a board reads and the one before it, the same length. Pure. */
export function objectionPeriod(since = 'quarter', now = Date.now()) {
  const from = sinceOf(since, now);
  const span = Math.max(DAY, now - Date.parse(from));
  return { from, before: new Date(Date.parse(from) - span).toISOString(), to: new Date(now).toISOString() };
}

/**
 * A fact row (claims) as an objection: what was said, by whom, where. Null when it isn't one. `tagged`:
 * the fact backs a Pulse point tagged objection, so it counts whatever category it was filed under
 * (GET-1386: the tagger groups pushback filed as a risk or a requirement too). Pure.
 */
export function objectionFact(row, { tagged = false } = {}) {
  const v = row?.value ?? {};
  const cat = String(v.category ?? '').toLowerCase();
  const filed = cat === 'objection' || cat === 'objections';
  if (!filed && !tagged) return null;
  const m = v.metadata ?? {};
  return {
    id: row.id, entity_id: row.entity_id ?? null, text: clip(v.content ?? v.label, 300), label: clip(v.label, 120) || null,
    quote: clip(m.quote, 400) || null, speaker: m.speaker ?? null, source_ref: m.source_ref ?? null, source_title: m.source_title ?? null,
    said_at: row.valid_from ?? row.computed_at ?? null,
    // Who said it and on what kind of conversation (GET-1386): only a buyer's pushback is an objection.
    filed_as_objection: filed, frame_type: m.frame_type ?? null, side: m.side ?? (m.kind === 'ours' ? 'ours' : null),
    voiced_by: m.voiced_by_contact_id ?? null,
    // Who may read it (2026-11-17): a workflow's reader checks these, and the quote rule reads them.
    metadata: { visibility: m.visibility ?? null, owner_user_id: m.owner_user_id ?? null, frame_type: m.frame_type ?? null,
      conversation_class: m.conversation_class ?? null, source_ref: m.source_ref ?? null, signal_type: m.signal_type ?? null, engine: m.engine ?? null, speaker: m.speaker ?? null },
  };
}

// ── Buyer objections only (GET-1386) ─────────────────────────────────────────
//
// An objection is what a BUYER pushes back on: a prospect or a customer. A co-founder disagreeing about
// the equity split, a partner's view of a product name, or an advisor who ignores cold emails is not
// one, and counted as one it buries the four real ones under eleven. Whether a fact came from a buyer
// is read from what memory already holds, most specific first:
//   1. who said it: our own side, a teammate (is_internal) or someone in our network (is_personal): never
//   2. the conversation's call type (conversations.call_type, the fact's frame_type): internal,
//      partner_planning, personal, other: never
//   3. the speaker's relationship on that call (call_relationships.people), else the call's
//      (conversations.relationship, call_relationships.group_key): prospect or customer only
//   4. a sale or customer call type: yes
// Nothing known: a fact the reader filed as an objection counts (the reader files objections only on a
// sale); a fact only a Pulse tag calls one does not.

export const BUYER_RELATIONSHIPS = new Set(['prospect', 'customer']);
const BUYER_CALL = /^(sale|customer|prospect)/;

/** Did this fact come from a buyer? true, false, or null when nothing says. Pure. */
export function buyerVerdict(f, { conv = null, call = null, teammates = new Set(), network = new Set() } = {}) {
  if (f.side === 'ours') return false;
  if (teammates.has(f.entity_id) || (f.voiced_by && teammates.has(f.voiced_by)) || network.has(f.entity_id)) return false;
  const types = [conv?.call_type, f.frame_type].filter(Boolean).map(t => String(t).toLowerCase());
  if (types.some(t => !BUYER_CALL.test(t))) return false;
  let speaker = null;
  if (call && f.voiced_by) {
    const i = (call.contact_ids ?? []).map(String).indexOf(String(f.voiced_by));
    if (i >= 0) speaker = call.people?.[i] ?? null;
  }
  const rel = speaker ?? conv?.relationship ?? call?.group_key ?? null;
  if (rel) return BUYER_RELATIONSHIPS.has(String(rel).toLowerCase());
  return types.length ? true : null;
}

/** Is this fact a buyer's objection? Pure. */
export const isBuyerObjection = (f, ctx = {}) => {
  const v = buyerVerdict(f, { ...ctx, conv: ctx.convOf?.get(f.source_ref) ?? null, call: ctx.callOf?.get(f.source_ref) ?? null });
  return v === true || (v === null && f.filed_as_objection === true);
};

/** What buyerVerdict reads for these facts: their conversations, their calls' relationships, teammates and network. */
export async function buyerContext(db, ws, facts) {
  const refs = [...new Set(facts.map(f => f.source_ref).filter(Boolean))];
  const convOf = new Map(), callOf = new Map();
  for (let i = 0; i < refs.length; i += 200) {
    const part = refs.slice(i, i + 200);
    const [convs, calls] = await Promise.all([
      db.from('conversations').select('ref, call_type, relationship').eq('workspace_id', ws).in('ref', part).then(r => r?.data ?? []).catch(() => []),
      db.from('call_relationships').select('source_ref, group_key, people, contact_ids').eq('workspace_id', ws).in('source_ref', part).then(r => r?.data ?? []).catch(() => []),
    ]);
    for (const c of convs) convOf.set(c.ref, c);
    for (const c of calls) callOf.set(c.source_ref, c);
  }
  const teammates = new Set(((await db.from('claims').select('entity_id, value').eq('workspace_id', ws).eq('property', 'is_internal').is('invalid_at', null)
    .limit(5000).then(r => r?.data ?? []).catch(() => [])) ?? []).filter(r => r.value === true).map(r => r.entity_id));
  let network = new Set();
  try { network = await (await import('../db/relationship.js')).getPersonalEntityIds(db, ws); } catch { network = new Set(); }
  return { convOf, callOf, teammates, network };
}

/** Claims by id, current only. */
async function claimsById(db, ws, ids) {
  const out = [];
  for (let i = 0; i < ids.length; i += 200) {
    out.push(...(must(await db.from('claims').select('id, entity_id, value, valid_from, computed_at').eq('workspace_id', ws).is('invalid_at', null).in('id', ids.slice(i, i + 200))) ?? []));
  }
  return out;
}

/**
 * The buyer objections (GET-1386): ONE set that the Objections dashboard, the memory step and the brief's
 * Likely objections all read. A fact counts when it was filed as an objection OR backs a Pulse point
 * tagged objection, and came from a buyer. `points`: loadObjectionPoints' (read once when not given).
 * -> { facts, points } with points cut to those a buyer fact backs.
 */
export async function loadBuyerObjections(db, ws, { from = null, entityIds = null, visible = () => true, limit = 4000, points = null, ctx = null, reader = null } = {}) {
  // A workflow's reader (workflowReader.mjs, 2026-11-17): only facts it may see, quotes by the quote rule.
  if (reader) {
    const outer = visible;
    visible = (id, entityId, f) => outer(id, entityId, f) && (!f || reader.factOk(entityId, f.metadata));
  }
  const pts = points ?? await loadObjectionPoints(db, ws).catch(() => []);
  const filed = await loadObjectionFacts(db, ws, { from, entityIds, visible, limit });
  const have = new Set(filed.map(f => f.id));
  const want = entityIds ? new Set(entityIds.map(String)) : null;
  const extra = [...new Set(pts.flatMap(p => p.source_claim_ids ?? []))].filter(id => !have.has(id));
  const tagged = (await claimsById(db, ws, extra)).map(r => objectionFact(r, { tagged: true }))
    .filter(f => f && visible(f.id, f.entity_id, f) && (!from || (f.said_at && f.said_at >= from)) && (!want || want.has(String(f.entity_id))));
  const all = [...filed, ...tagged].map(f => (reader ? { ...f, quote: reader.quote(f) } : f));
  const c = ctx ?? await buyerContext(db, ws, all);
  const facts = all.filter(f => isBuyerObjection(f, c)).sort((a, b) => String(b.said_at ?? '').localeCompare(String(a.said_at ?? '')));
  const keep = new Set(facts.map(f => f.id));
  return { facts, points: pts.filter(p => (p.source_claim_ids ?? []).some(id => keep.has(id))) };
}

/**
 * The Pulse points tagged objection that a buyer said (GET-1386): their ids. What `pulse { tag: "objection" }`
 * shows by default. A point counts when any fact behind it is a buyer's objection, said any time.
 */
export async function buyerObjectionPointIds(db, ws) {
  const pts = await loadObjectionPoints(db, ws, { withIds: true }).catch(() => []);
  const ids = [...new Set(pts.flatMap(p => p.source_claim_ids ?? []))];
  const facts = (await claimsById(db, ws, ids)).map(r => objectionFact(r, { tagged: true })).filter(Boolean);
  const c = await buyerContext(db, ws, facts);
  const keep = new Set(facts.filter(f => isBuyerObjection(f, c)).map(f => f.id));
  return new Set(pts.filter(p => (p.source_claim_ids ?? []).some(id => keep.has(id))).map(p => p.id));
}

/**
 * The objections, grouped (Pure). `facts`: objectionFact rows. `points`: Pulse points tagged objection,
 * { topic, text, source_claim_ids }. `companyOf(entityId)` → the account id a fact belongs to (a person's
 * company, or the company itself). `names`: Map id → name. `deals`: open deals [{ id, name, account_id,
 * stage, amount, last_activity_at, health }]. `period`: objectionPeriod.
 *
 * -> [{ objection, said, accounts, before, trend: new|rising|steady|falling, quotes: [two best], deals_stuck,
 *       sample }] biggest first, with only what was said in the period counting toward `said`.
 */
export function groupObjections({ facts = [], points = [], companyOf = (id) => id, names = new Map(), deals = [], period, stuckDays = 14, now = Date.now() }) {
  const themeOf = new Map();
  for (const p of points) for (const id of p.source_claim_ids ?? []) if (!themeOf.has(id)) themeOf.set(id, p.topic || OTHER);
  const inNow = (f) => f.said_at && f.said_at >= period.from && f.said_at <= period.to;
  const inBefore = (f) => f.said_at && f.said_at >= period.before && f.said_at < period.from;
  const groups = new Map();
  for (const f of facts) {
    const theme = themeOf.get(f.id) ?? OTHER;
    const g = groups.get(theme) ?? { objection: theme, now: [], before: 0, sample: null };
    if (inNow(f)) g.now.push(f);
    else if (inBefore(f)) g.before++;
    groups.set(theme, g);
  }
  // What a buyer said in their own words beats a summary; a longer quote says more, up to a point.
  const quoteScore = (f) => (f.quote ? 1000 : 0) + Math.min(240, String(f.quote ?? '').length) + (Date.parse(f.said_at ?? 0) / 1e13);
  const openDeals = deals.filter(d => d && d.account_id);
  const isStuck = (d) => /risk|stall|stuck/i.test(String(d.health ?? ''))
    || (d.last_activity_at && now - Date.parse(d.last_activity_at) > stuckDays * DAY);
  const out = [];
  for (const g of groups.values()) {
    if (!g.now.length) continue;
    const accounts = [...new Set(g.now.map(f => companyOf(f.entity_id)).filter(Boolean))];
    // The two best quotes, from two accounts when two accounts said it.
    const ranked = g.now.filter(f => f.quote).sort((a, b) => quoteScore(b) - quoteScore(a));
    const picked = [];
    for (const f of ranked) if (picked.length < 2 && !picked.some(p => companyOf(p.entity_id) === companyOf(f.entity_id))) picked.push(f);
    for (const f of ranked) if (picked.length < 2 && !picked.includes(f)) picked.push(f);
    const quotes = picked.map(f => { const acc = companyOf(f.entity_id);
      return { text: f.quote, who: f.speaker ?? null, account: acc ? names.get(acc) ?? null : null, said_at: f.said_at, source: f.source_title ?? null, ref: f.source_ref ?? null }; });
    const accountSet = new Set(accounts);
    const stuck = openDeals.filter(d => accountSet.has(d.account_id) && isStuck(d))
      .map(d => ({ id: d.id, name: d.name, account: names.get(d.account_id) ?? null, stage: d.stage ?? null, amount: d.amount ?? null }));
    const said = g.now.length;
    const trend = g.before === 0 ? 'new' : said >= g.before * 1.5 && said - g.before >= 2 ? 'rising' : said <= g.before * 0.6 ? 'falling' : 'steady';
    out.push({ objection: g.objection, said, accounts: accounts.length, before: g.before, trend, quotes, deals_stuck: stuck,
      sample: clip(g.now.find(f => f.text)?.text, 200) || null });
  }
  return out.sort((a, b) => b.accounts - a.accounts || b.said - a.said || a.objection.localeCompare(b.objection));
}

/** The board's totals. Pure. */
export function boardTotals(objections) {
  return {
    objections: objections.length,
    said: objections.reduce((n, o) => n + o.said, 0),
    new: objections.filter(o => o.trend === 'new').length,
    rising: objections.filter(o => o.trend === 'rising').length,
    deals_stuck: new Set(objections.flatMap(o => o.deals_stuck.map(d => d.id))).size,
  };
}

// ── Reads ───────────────────────────────────────────────────────────────────

/** Every objection fact said since `from`, newest first. `visible(id)` filters what the reader may see. */
export async function loadObjectionFacts(db, ws, { from, entityIds = null, visible = () => true, limit = 4000 } = {}) {
  const out = [];
  for (let at = 0; at < limit; at += 1000) {
    let q = db.from('claims').select('id, entity_id, value, valid_from, computed_at').eq('workspace_id', ws)
      .like('property', 'note.%').is('invalid_at', null).eq('value->>category', 'objection');
    if (from) q = q.gte('computed_at', from);
    if (entityIds?.length) q = q.in('entity_id', entityIds);
    const rows = must(await q.order('computed_at', { ascending: false }).range(at, at + 999)) ?? [];
    for (const r of rows) { const f = objectionFact(r); if (f && visible(r.id, r.entity_id, f)) out.push(f); }
    if (rows.length < 1000) break;
  }
  return out;
}

/** The Pulse points tagged objection, with their topic's name: { topic, text, source_claim_ids }. */
export async function loadObjectionPoints(db, ws, { withIds = false } = {}) {
  const pts = must(await db.from('memory_beliefs').select('id, topic_id, text, source_claim_ids, last_said_at, tags')
    .eq('workspace_id', ws).eq('status', 'current').is('scope_entity_id', null).contains('tags', ['objection']).limit(2000)) ?? [];
  const ids = [...new Set(pts.map(p => p.topic_id).filter(Boolean))];
  const topics = ids.length ? must(await db.from('memory_topics').select('id, name').eq('workspace_id', ws).in('id', ids)) ?? [] : [];
  const nameOf = new Map(topics.map(t => [t.id, t.name]));
  return pts.map(p => ({ ...(withIds ? { id: p.id } : {}), topic: nameOf.get(p.topic_id) ?? OTHER, text: p.text, source_claim_ids: p.source_claim_ids ?? [], last_said_at: p.last_said_at }));
}

/** Company of each entity: a company is its own, a person their company's. */
export async function companiesOf(db, ws, entityIds) {
  const ids = [...new Set(entityIds.filter(Boolean))];
  const map = new Map();
  for (let i = 0; i < ids.length; i += 200) {
    const part = ids.slice(i, i + 200);
    const [cos, people] = await Promise.all([
      db.from('companies').select('id, name, domain').eq('workspace_id', ws).in('id', part).then(must),
      db.from('contacts').select('id, company_id').eq('workspace_id', ws).in('id', part).then(must),
    ]);
    for (const c of cos ?? []) map.set(c.id, c.id);
    for (const p of people ?? []) if (p.company_id) map.set(p.id, p.company_id);
  }
  return map;
}

/**
 * The board the Objections dashboard reads, for one reader: `visible(factId, entityId)` is their read rule
 * and `deals` the open deals they may see. -> { period, totals, objections }
 */
export async function objectionsBoard(db, ws, { since = 'quarter', visible = () => true, deals = [], names = null, now = Date.now(), reader = null } = {}) {
  const period = objectionPeriod(since, now);
  // Buyer objections only, the same set the brief and the memory step read (GET-1386).
  const { facts, points } = await loadBuyerObjections(db, ws, { from: period.before, visible, reader });
  const company = await companiesOf(db, ws, facts.map(f => f.entity_id));
  let nameMap = names;
  if (!nameMap) {
    const ids = [...new Set([...company.values()])];
    nameMap = new Map();
    for (let i = 0; i < ids.length; i += 200) {
      const rows = must(await db.from('companies').select('id, name, domain').eq('workspace_id', ws).in('id', ids.slice(i, i + 200))) ?? [];
      for (const r of rows) nameMap.set(r.id, r.name || r.domain);
    }
  }
  const objections = groupObjections({ facts, points, companyOf: (id) => company.get(id) ?? null, names: nameMap, deals, period, now });
  return { period: { from: period.from.slice(0, 10), to: period.to.slice(0, 10) }, totals: boardTotals(objections), objections };
}

/** The board as text, for an AI step that rewrites the Objection playbook page. Pure. */
export function boardText(board) {
  if (!board.objections.length) return `Objections from ${board.period.from} to ${board.period.to}: none in memory.`;
  const lines = [`Objections from ${board.period.from} to ${board.period.to}: raised ${plural(board.totals.said, 'time')}, ${plural(board.totals.objections, 'objection')}.`];
  for (const o of board.objections.slice(0, 15)) {
    lines.push(`\n## ${o.objection}: ${plural(o.said, 'time')}, ${plural(o.accounts, 'account')}, ${o.trend}${o.before ? ` (${o.before} the period before)` : ''}`);
    if (o.sample) lines.push(`What it is: ${o.sample}`);
    for (const q of o.quotes) lines.push(`- "${q.text}"${q.who ? ` (${q.who}${q.account ? `, ${q.account}` : ''})` : q.account ? ` (${q.account})` : ''} ${String(q.said_at ?? '').slice(0, 10)}${q.ref ? ` ${q.ref}` : ''}`);
    if (o.deals_stuck.length) lines.push(`Deals stuck: ${o.deals_stuck.map(d => `${d.name}${d.stage ? ` (${d.stage})` : ''}`).join(', ')}`);
  }
  return lines.join('\n');
}

// ── The Objection playbook page ─────────────────────────────────────────────

const WORD = /[a-z0-9][a-z0-9'-]{3,}/g;
const STOP = new Set(['about', 'their', 'there', 'they', 'this', 'that', 'with', 'what', 'when', 'were', 'will', 'would', 'have', 'from', 'your', 'buyer', 'buyers', 'objection', 'answer', 'says', 'said']);
const wordsOf = (t) => new Set((String(t ?? '').toLowerCase().match(WORD) ?? []).filter(w => !STOP.has(w)));

/**
 * The answer the playbook page gives for an objection: the page's section whose heading best matches
 * it, as { section, answer }, where answer is the section's "Answer" line when it has one. Null when
 * no section fits. Pure.
 */
export function answerFromPage(page, objection) {
  const want = wordsOf(objection);
  if (!page || !want.size) return null;
  let best = null;
  for (const s of page.sections ?? []) {
    const head = wordsOf(s.label);
    const hits = [...want].filter(w => head.has(w)).length;
    if (!hits) continue;
    const score = hits / want.size;
    if (!best || score > best.score) best = { s, score };
  }
  if (!best || best.score < 0.34) return null;
  const body = String(best.s.body ?? '');
  const line = body.split('\n').find(l => /^\s*[-*]?\s*\**answer/i.test(l));
  return { section: best.s.label, answer: clip((line ?? body.split('\n').find(l => l.trim()) ?? '').replace(/^\s*[-*]?\s*\**answer[^:]*:\**\s*/i, ''), 300) };
}

// ── Likely objections, for the pre-meeting brief ─────────────────────────────

/**
 * What the brief's "Likely objections" says, from what memory holds (Pure):
 *   own:     what this account raised before, newest first, with date and quote (at most 3)
 *   similar: what other accounts raised most this quarter that this one hasn't (at most 2)
 * each with the playbook page's answer when the page has one. Null when there is nothing: the brief
 * then has no such section.
 */
export function likelyObjectionsFrom({ own = [], others = [], themeOf = new Map(), page = null, companyOf = (id) => id, accountId = null }) {
  const ownList = [...own].filter(f => f.text || f.quote).sort((a, b) => String(b.said_at ?? '').localeCompare(String(a.said_at ?? '')));
  const seen = new Set();
  const mine = [];
  for (const f of ownList) {
    const theme = themeOf.get(f.id) ?? f.label ?? OTHER;
    if (seen.has(theme)) continue;
    seen.add(theme);
    const a = answerFromPage(page, theme === OTHER ? f.text : theme) ?? answerFromPage(page, f.text);
    mine.push({ objection: theme === OTHER ? clip(f.text, 120) : theme, said_at: String(f.said_at ?? '').slice(0, 10) || null, quote: f.quote ?? null,
      who: f.speaker ?? null, source: f.source_title ?? null, ref: f.source_ref ?? null, answer: a?.answer ?? null });
    if (mine.length === 3) break;
  }
  const counts = new Map();
  for (const f of others) {
    const acc = companyOf(f.entity_id);
    if (!acc || acc === accountId) continue;
    const theme = themeOf.get(f.id);
    if (!theme || seen.has(theme)) continue;
    const c = counts.get(theme) ?? { accounts: new Set(), sample: f.quote ?? f.text };
    c.accounts.add(acc);
    counts.set(theme, c);
  }
  const similar = [...counts.entries()].filter(([, c]) => c.accounts.size >= 2).sort((a, b) => b[1].accounts.size - a[1].accounts.size).slice(0, 2)
    .map(([theme, c]) => ({ objection: theme, accounts: c.accounts.size, sample: clip(c.sample, 200), answer: answerFromPage(page, theme)?.answer ?? null }));
  if (!mine.length && !similar.length) return null;
  return { own: mine, similar };
}

/** Likely objections for a brief, read from memory. Null when memory has none. */
export async function likelyObjections(db, ws, { accountId, now = Date.now(), page = undefined, reader = null } = {}) {
  if (!accountId) return null;
  const people = must(await db.from('contacts').select('id').eq('workspace_id', ws).eq('company_id', accountId).limit(200)) ?? [];
  const mineIds = [accountId, ...people.map(p => p.id)];
  const since = new Date(now - 92 * DAY).toISOString();
  // Buyer objections only, the same set the dashboard and the memory step read (GET-1386).
  const allPoints = await loadObjectionPoints(db, ws).catch(() => []);
  const [mine, recent, livingPage] = await Promise.all([
    loadBuyerObjections(db, ws, { entityIds: mineIds, limit: 200, points: allPoints, reader }),
    loadBuyerObjections(db, ws, { from: since, limit: 2000, points: allPoints, reader }),
    // The GTM Brain's Objections section is the source of the answers (GET-1400). The Objection
    // playbook page is no longer written (GET-1409): it is only a read-only fallback for a workspace
    // whose brain has no objections yet (or no brain tables), and nothing is seeded here.
    page !== undefined ? page : objectionAnswers(db, ws).catch(() => null),
  ]);
  const own = mine.facts, others = recent.facts, points = allPoints;
  const themeOf = new Map();
  for (const p of points) for (const id of p.source_claim_ids ?? []) if (!themeOf.has(id)) themeOf.set(id, p.topic);
  const company = await companiesOf(db, ws, others.map(f => f.entity_id));
  return likelyObjectionsFrom({ own, others, themeOf, page: livingPage, companyOf: (id) => company.get(id) ?? null, accountId });
}

/** The brief's material for it, as text the writer copies from. Pure. */
export function likelyObjectionsText(lo) {
  if (!lo) return null;
  const lines = [];
  for (const o of lo.own) lines.push(`- Raised before: ${o.objection}${o.said_at ? ` (${o.said_at})` : ''}${o.quote ? `. "${o.quote}"${o.who ? `, ${o.who}` : ''}` : ''}${o.answer ? `. Answer that worked: ${o.answer}` : ''}`);
  for (const o of lo.similar) lines.push(`- Similar accounts raise: ${o.objection} (${o.accounts} accounts this quarter)${o.answer ? `. Answer that worked: ${o.answer}` : ''}`);
  return lines.join('\n');
}

/** What the brief writer is told about the section. Pure. */
export const LIKELY_OBJECTIONS_RULE = 'End with a short section "Likely objections": one line each from likely_objections, the objection, when it was raised and the quote, then the answer when one is given. Never invent an objection or an answer. When likely_objections is missing, leave the section out entirely.';

/**
 * The GTM Brain's objection files (GET-1400, brain/objections/*.md since GET-1410) as a page
 * answerFromPage reads: one section per objection, its answer as the "Answer:" line. Before a
 * workspace's brain moved into files, its old Objections items. Null when there are none.
 */
export async function objectionPageFromBrain(db, ws) {
  try {
    const r = await db.from('workspace_context_files').select('path, title, body').eq('workspace_id', ws).not('path', 'is', null).limit(2000);
    const files = (r?.error ? [] : r?.data ?? []).filter(f => String(f.path).startsWith('brain/objections/')).map(f => readBrainFile(f.path, f.body)).filter(f => f.status !== 'archived');
    if (files.length) return { title: 'GTM Brain: Objections', sections: files.map(f => ({ label: f.title, body: [f.fields?.response ? `Answer: ${f.fields.response}` : null, f.content.replace(/^#\s+.+\n+/, '').trim()].filter(Boolean).join('\n') })) };
  } catch { /* fall through to the old items */ }
  let rows;
  try {
    const r = await db.from('brain_items').select('title, body, fields').eq('workspace_id', ws).eq('section', 'objections').eq('status', 'live').limit(200);
    if (r?.error) return null;
    rows = r?.data ?? [];
  } catch { return null; }
  if (!rows.length) return null;
  return { title: 'GTM Brain: Objections', sections: rows.map(r => ({ label: r.title, body: [r.fields?.response ? `Answer: ${r.fields.response}` : null, r.body].filter(Boolean).join('\n') })) };
}

/**
 * The old Objection playbook as page sections, read only (GET-1409): the live page, else, for a
 * workspace that never had one, the old Intelligence file's sections. Nothing is written. Null when none.
 */
export async function objectionPlaybookOrLegacy(db, ws) {
  const page = await objectionPlaybookPage(db, ws);
  if (page) return page;
  const { data: ever } = await db.from('documents').select('id').eq('workspace_id', ws).eq('series', `page:${OBJECTION_PAGE_KEY}`).limit(1);
  if ((ever ?? []).length) return null;   // a page someone removed: the old file does not come back
  const sections = legacyPlaybookSections(await legacyPlaybookBody(db, ws).catch(() => null));
  return sections.length ? { id: null, title: OBJECTION_PAGE_TITLE, sections, version: null } : null;
}

/**
 * Where the answers to objections are read (GET-1409), read only: the GTM Brain's Objections, the one
 * source. A workspace whose brain has none yet (or no brain tables) falls back to the old Objection
 * playbook page, then the old Intelligence file. Null when there is none.
 */
export async function objectionAnswers(db, ws) {
  const brain = await objectionPageFromBrain(db, ws).catch(() => null);
  if (brain) return brain;
  return objectionPlaybookOrLegacy(db, ws).catch(() => null);
}

/** The live Objection playbook page (a workspace page kept current; never a personal doc, GET-1941), or null. */
export async function objectionPlaybookPage(db, ws) {
  const { data } = await db.from('documents').select('id, title, sections, version, updated_at, visibility')
    .eq('workspace_id', ws).eq('series', `page:${OBJECTION_PAGE_KEY}`).eq('status', 'live').limit(10);
  return (data ?? []).find((d) => (d.visibility ?? 'workspace') !== 'personal') ?? null;
}

// ── One handbook (GET-1384) ──────────────────────────────────────────────────
//
// Before GET-1383 the objection handbook was an Intelligence file: workspace_living_files key
// `objections`, its text in a workspace_context_files row. The Objection playbook page is the one
// handbook now. A workspace that has the old file but no page gets the page seeded from the file's
// text, once; the old row stays (nothing is deleted) but is switched off and read by nothing.

/** The old Intelligence file's key. */
export const LEGACY_OBJECTIONS_KEY = 'objections';
const missingTable = (e) => ['42P01', '42703', 'PGRST205', 'PGRST204'].includes(e?.code);

/**
 * The old file's text as page sections: the "# Objection playbook" title, the italic about line and
 * the "no objections yet" placeholder dropped. [] when nothing real is left. Pure.
 */
export function legacyPlaybookSections(body) {
  const kept = String(body ?? '').replace(/\r\n/g, '\n').split(/\n{2,}/)
    .filter(p => { const t = p.trim(); return t && !/^_[^\n]*_$/.test(t); })
    .join('\n\n');
  // Split on ## / ### headings, like documents' sectionsFromMarkdown (not imported: this file is also read
  // from source by the preview, where documents is TypeScript).
  const sections = [];
  let label = 'Overview', buf = [];
  const flush = () => { const body = buf.join('\n').trim(); if (body) sections.push({ label, body }); buf = []; };
  for (const line of kept.split('\n')) {
    if (/^#\s+/.test(line)) continue;
    const h = /^#{2,3}\s+(.+?)\s*#*\s*$/.exec(line);
    if (h) { flush(); label = h[1].trim(); continue; }
    buf.push(line);
  }
  flush();
  return sections;
}

/** The old file's text, or null when the workspace never had one. */
async function legacyPlaybookBody(db, ws) {
  const { data: rows, error } = await db.from('workspace_living_files').select('file_id').eq('workspace_id', ws).eq('key', LEGACY_OBJECTIONS_KEY).limit(1);
  if (error) { if (missingTable(error)) return null; throw new Error(error.message ?? String(error)); }
  const fileId = rows?.[0]?.file_id;
  if (!fileId) return null;
  const { data: files } = await db.from('workspace_context_files').select('body').eq('workspace_id', ws).eq('id', fileId).limit(1);
  return files?.[0]?.body ?? null;
}

/**
 * The live Objection playbook page; when there is none and the workspace has the old Intelligence
 * file, the page seeded from it first. Idempotent: a workspace that ever had a page in the series
 * (live or not) is never seeded again, so a page someone removed does not come back. Null when there
 * is neither.
 */
export async function ensureObjectionPlaybookPage(db, ws, { write = null } = {}) {
  const live = await objectionPlaybookPage(db, ws);
  if (live) return live;
  const { data: ever } = await db.from('documents').select('id').eq('workspace_id', ws).eq('series', `page:${OBJECTION_PAGE_KEY}`).limit(1);
  if ((ever ?? []).length) return null;
  const sections = legacyPlaybookSections(await legacyPlaybookBody(db, ws));
  if (!sections.length) return null;
  const writeDoc = write ?? (await import('../db/documents.js')).writeDocument;
  await writeDoc(db, ws, { kind: 'report', title: OBJECTION_PAGE_TITLE, headline: null, subjectEntityId: null, sections, sources: [], writtenBy: 'automation', pageKey: OBJECTION_PAGE_KEY });
  // The old file stops updating; its row and text stay.
  await db.from('workspace_living_files').update({ enabled: false, updated_at: new Date().toISOString() }).eq('workspace_id', ws).eq('key', LEGACY_OBJECTIONS_KEY);
  return objectionPlaybookPage(db, ws);
}

/** The context file ids of retired Intelligence files (the old objection file), never listed again. */
export async function retiredContextFileIds(db, ws) {
  try {
    const { data, error } = await db.from('workspace_living_files').select('file_id').eq('workspace_id', ws).eq('key', LEGACY_OBJECTIONS_KEY);
    if (error) return new Set();
    return new Set((data ?? []).map(r => r.file_id).filter(Boolean));
  } catch { return new Set(); }
}
