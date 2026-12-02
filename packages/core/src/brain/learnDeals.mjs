// The GTM Brain learns from closed deals (GET-1414): win/loss in, SUGGESTED UPDATES out.
//
// The daily loop (learn.mjs) reads what buyers say. This half reads how deals ended: the closed
// deals (deal_outcomes, with the account as it stood when the deal opened) and the Win/loss table the
// win_loss_reason job fills (services/winLoss.mjs, one row per deal, saved by save_rows). From them:
//
//   icp/<segment>.md         the traits that separate wins from losses (segment, size, industry, use
//                            case), each with won/lost counts and the deals behind it;
//   VALUE-PROP.md            proof points: why we win, with quotes from won deals and their source;
//   competitors/<name>.md    won and lost against that competitor, the rate, the main reasons, deals;
//   objections/<name>.md     which objections actually cost deals: named as the reason of a lost
//                            deal (proven when the buyer said it) or only raised on calls at deals
//                            that were lost (a hunch).
//
// SAME RULES AS THE LOOP. Suggestions, never silent edits; only what the team may read (the team
// reader's record rule, so a teammate's personal record never feeds the brain); only proven reasons'
// quotes, never a CRM field or a rep's note, each short with its source; thresholds (DEAL_RULES); and
// the loop's dedup (one open suggestion per file, nothing re-suggested for 30 days after a dismissal
// without more deals behind it).
//
// PATHS. Every file is named through brainPaths, which asks the store (targetOf) where a section's
// file lives, so this follows the brain's layout instead of fixing one.
//
// The builders are pure: they take what the loader read, so they are tested without a database.

import { targetOf, splitSections, sameClaim } from './markdown.mjs';
// The layout's own constants when it has them (VALUE_PROP_PATH, ICP_PATH: the top-level layout,
// bennet/brain-layout-overview); else the store's targetOf says where the file lives today.
import * as layout from './markdown.mjs';
import { cleanEvidence } from './sections.mjs';
import { shortQuote } from '../privacy/memoryVisibility.mjs';
import { isBrandName, nameKey } from '../context/selfPages.mjs';
import { companiesOf } from '../services/objections.mjs';
import { tableIndex, saveRowsTable } from '../services/saveRows.mjs';
import { WIN_LOSS_TABLE, NO_EVIDENCE } from '../services/winLoss.mjs';
import { bestSegment } from '../icp/scorecard.js';
import { listSignals } from '../db/scorecard.js';
import { brainSegments } from './read.mjs';

const DAY = 86_400_000;

/** The thresholds. A pattern from fewer deals than this is not suggested. */
export const DEAL_RULES = {
  icpDeals: 10,          // closed deals (won + lost) before any ICP trait is read
  traitDeals: 5,         // deals with a trait before it is called a trait
  traitGap: 0.2,         // how far its win rate must sit from the base rate (20 points)
  competitorDeals: 3,    // deals against a competitor before its rate is suggested
  themeDeals: 2,         // won deals behind a proof point theme
  objectionLost: 2,      // lost deals an objection cost before it is suggested
};

/** Where each file the deals feed lives, asked of the store so the layout is the store's. Pure. */
export const brainPaths = {
  valueProp: () => layout.VALUE_PROP_PATH ?? targetOf({ section: 'company', title: 'value-prop' }).path,
  icp: (segment = null) => (segment && targetOf({ section: 'icp', title: segment }).path) || (layout.ICP_PATH ?? targetOf({ section: 'market', title: 'icp' }).path),
  competitor: (name) => targetOf({ section: 'competitors', title: name }).path ?? null,
  objection: (name) => targetOf({ section: 'objections', title: name }).path ?? null,
};

/** The section headings this half writes. A computed section is replaced; Proof points only grows. */
export const DEAL_SECTIONS = { icp: 'Wins and losses', proof: 'Proof points', competitor: 'Win/loss', objection: 'Deals it cost' };

const clip = (s, n) => { const t = String(s ?? '').replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };
const plural = (n, one) => `${n} ${one}${n === 1 ? '' : 's'}`;
const pct = (w, n) => (n ? Math.round((100 * w) / n) : 0);
const WORD = /[a-z0-9][a-z0-9'-]{2,}/g;
const words = (t) => new Set(String(t ?? '').toLowerCase().match(WORD) ?? []);
const overlap = (a, b) => { const x = words(a), y = words(b); return x.size ? [...x].filter(w => y.has(w)).length / x.size : 0; };
const norm = (s) => String(s ?? '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

// ── Reading the Win/loss rows ───────────────────────────────────────────────

// A quote line as winLoss.quoteLine writes it: "text" (said by, source[, url]).
const QUOTE_LINE = /^\s*"(.+)"\s*\((.*)\)\s*$/;
// Our side's words, not the buyer's: a CRM field or a rep's note is no proof point.
const NOT_BUYER = /\b(crm|hubspot|salesforce|pipedrive|closed[ _-]?(won|lost)[ _-]?reason|lost[ _-]?reason|rep'?s? note|deal note|internal)\b/i;

/** A Quotes cell as quotes: [{ text, label }], the buyer's only (no CRM field, no rep's note). Pure. */
export function quotesOfCell(cell) {
  const out = [];
  for (const line of String(cell ?? '').split('\n')) {
    const m = QUOTE_LINE.exec(line);
    if (!m) continue;
    const parts = m[2].split(',').map(s => s.trim()).filter(s => s && !/^https?:\/\//i.test(s));
    const label = clip(parts.join(', '), 120) || null;
    if (!label || NOT_BUYER.test(label)) continue;
    const text = shortQuote(m[1]);
    if (text && !out.some(q => q.text === text)) out.push({ text, label });
  }
  return out;
}

/** A theme from a reason label: "Lost to a competitor: Attio" -> "Lost to a competitor". Pure. */
const themeOf = (label) => String(label ?? '').split(':')[0].trim();

/**
 * A Win/loss row (tableIndex's { id, name, values }) as this half reads it, or null for a row with
 * no outcome. -> { id, deal, outcome, main, secondary, themes, competitor, proven, quotes, url, closed }. Pure.
 */
export function winLossRow(r) {
  const v = r?.values ?? {};
  const wl = String(v.won_lost ?? '').toLowerCase();
  const outcome = wl.startsWith('won') ? 'won' : wl.startsWith('lost') ? 'lost' : null;
  if (!outcome) return null;
  const main = String(v.main_reason ?? '').trim();
  const secondary = String(v.secondary ?? '').split(';').map(s => s.trim()).filter(Boolean);
  const evidence = main && main !== NO_EVIDENCE;
  const proven = evidence && String(v.confidence ?? '').toLowerCase() === 'proven';
  return {
    id: r.id ?? null, deal: clip(r.name || v.name, 160) || null, outcome, main: evidence ? main : null, secondary,
    themes: evidence ? [themeOf(main), ...secondary.map(themeOf)].filter(Boolean) : [],
    competitor: clip(v.competitor, 80) || null, proven,
    // Only a proven reason's quotes are proof (the buyer said it, or two sources show it).
    quotes: proven ? quotesOfCell(v.quotes) : [],
    url: typeof v.hubspot_url === 'string' && /^https?:\/\//i.test(v.hubspot_url) ? v.hubspot_url : null,
    closed: v.closed_on ? String(v.closed_on).slice(0, 10) : null,
  };
}

/** A deal as a markdown link to the CRM when it has one, else its name. Pure. */
const dealLink = (d) => (d.url ? `[${d.name}](${d.url})` : d.name);
const dealList = (ds, n = 5) => {
  const seen = new Set(), out = [];
  for (const d of ds) { if (!d?.name || seen.has(d.name)) continue; seen.add(d.name); out.push(dealLink(d)); }
  return out.length > n ? `${out.slice(0, n).join(', ')} and ${out.length - n} more` : out.join(', ');
};

// ── ICP: traits that separate wins from losses ──────────────────────────────

/** The traits read, with how a line names each. */
const TRAITS = [
  { key: 'segment', label: 'Segment' },
  { key: 'employee_range', label: 'Size', fmt: (v) => `${v} employees` },
  { key: 'industry', label: 'Industry' },
  { key: 'use_case', label: 'Use case' },
];
const valuesOf = (v) => (Array.isArray(v) ? v : v == null || v === '' ? [] : [v]).map(x => clip(x, 60)).filter(Boolean);

/** The trait lines of a set of deals: those whose win rate sits far from the set's own. Pure. */
function traitLines(deals, { skip = null, rules = DEAL_RULES } = {}) {
  const won = deals.filter(d => d.outcome === 'won').length;
  // metric-ok: the learner's base share a trait is measured against
  const base = won / deals.length;
  const out = [];
  for (const t of TRAITS) {
    if (t.key === skip) continue;
    const groups = new Map();
    for (const d of deals) for (const v of valuesOf(d.features?.[t.key])) {
      const k = norm(v);
      const g = groups.get(k) ?? { value: v, deals: [] };
      g.deals.push(d);
      groups.set(k, g);
    }
    for (const g of groups.values()) {
      const n = g.deals.length;
      if (n < rules.traitDeals || n === deals.length) continue;
      const w = g.deals.filter(d => d.outcome === 'won').length;
      const gap = w / n - base;
      if (Math.abs(gap) < rules.traitGap) continue;
      const name = t.fmt ? t.fmt(g.value) : g.value;
      const examples = g.deals.filter(d => d.outcome === (gap > 0 ? 'won' : 'lost'));
      // metric-ok: a share stated beside its own "won w of n" in Brain prose; whole percent keeps learned files from churning
      out.push({ gap, n, text: `${t.label} ${name}: won ${w} of ${n} (${pct(w, n)}%, against ${pct(won, deals.length)}% for all). ${gap > 0 ? 'Won' : 'Lost'}: ${dealList(examples, 4)}` });
    }
  }
  return out.sort((a, b) => Math.abs(b.gap) - Math.abs(a.gap) || b.n - a.n).slice(0, 8).map(x => x.text);
}

/**
 * ICP suggestions from closed deals: one per segment with enough deals (icp/<segment>.md), else one
 * for the whole ICP. `deals`: [{ name, outcome: won | lost, features, url? }]. Pure.
 */
export function icpDealProposals({ deals = [], rules = DEAL_RULES } = {}) {
  const closed = deals.filter(d => d.outcome === 'won' || d.outcome === 'lost');
  if (closed.length < rules.icpDeals) return [];
  const bySeg = new Map();
  for (const d of closed) for (const s of valuesOf(d.features?.segment).slice(0, 1)) {
    const g = bySeg.get(norm(s)) ?? { name: s, deals: [], path: null };
    g.deals.push(d);
    if (d.segment_path) g.path = d.segment_path;   // the segment's real file (GET-1559), never a guess from its name
    bySeg.set(norm(s), g);
  }
  const won = closed.filter(d => d.outcome === 'won').length;
  const out = [];
  const make = (path, set, lines, scope) => {
    const w = set.filter(d => d.outcome === 'won').length;
    // metric-ok: a share stated beside its own "won w of n" in Brain prose; whole percent keeps learned files from churning
    const head = scope ? `- ${scope}: won ${w} of ${set.length} closed deals (${pct(w, set.length)}%, against ${pct(won, closed.length)}% for all)` : `- Won ${w} of ${set.length} closed deals (${pct(w, set.length)}%)`;
    out.push({ section: 'icp', title: scope ?? 'Ideal customer profile', path, body: `## ${DEAL_SECTIONS.icp}\n\n${[head, ...lines.map(l => `- ${l}`)].join('\n')}`,
      evidence: cleanEvidence({ accounts: set.map(d => d.name).filter(Boolean).slice(0, 30), counts: { deals: set.length, won: w, lost: set.length - w }, note: 'From closed deals and the account as it stood when each deal opened' }),
      reason: `${plural(lines.length, 'trait')} that ${lines.length === 1 ? 'separates' : 'separate'} wins from losses, from ${plural(set.length, 'closed deal')}` });
  };
  const segs = [...bySeg.values()].filter(g => g.deals.length >= rules.icpDeals);
  for (const g of segs) {
    const lines = traitLines(g.deals, { skip: 'segment', rules });
    const w = g.deals.filter(d => d.outcome === 'won').length;
    // A segment says something when its own traits do, or its win rate sits far from the rest's.
    // metric-ok: a trait gap test inside the learner
    if (!lines.length && Math.abs(w / g.deals.length - won / closed.length) < rules.traitGap) continue;
    make(g.path ?? brainPaths.icp(g.name), g.deals, lines, g.name);
  }
  const lines = traitLines(closed, { rules });
  if (lines.length) make(brainPaths.icp(null), closed, lines, null);
  return out;
}

// ── VALUE-PROP.md: proof points from won deals ──────────────────────────────

/** The bullet lines of one `## heading` section of a file's text. Pure. */
export function sectionLines(text, heading) {
  const sec = splitSections(String(text ?? '').replace(/^---\n[\s\S]*?\n---\n?/, '')).sections.find(s => norm(s.heading) === norm(heading));
  return (sec?.text ?? '').split('\n').map(l => /^\s*[-*]\s+(.*)$/.exec(l)?.[1]).filter(Boolean);
}

/**
 * Proof points: why we win, a theme behind THEME_DEALS won deals or more, with the buyers' own words
 * (proven reasons only). Added to the Proof points section the file has (`current`: its text, or the
 * open suggestion's), never taking a line out. Pure.
 */
export function proofPointProposals({ rows = [], current = '', rules = DEAL_RULES } = {}) {
  const won = rows.filter(r => r?.outcome === 'won' && r.main);
  const byTheme = new Map();
  for (const r of won) {
    const t = themeOf(r.main);
    if (!t || /^other$/i.test(t)) continue;
    const g = byTheme.get(t) ?? { theme: t, rows: [] };
    g.rows.push(r);
    byTheme.set(t, g);
  }
  const have = sectionLines(current, DEAL_SECTIONS.proof);
  const add = [], quotes = [], accounts = new Set();
  for (const g of [...byTheme.values()].sort((a, b) => b.rows.length - a.rows.length)) {
    if (g.rows.length < rules.themeDeals) continue;
    let n = 0;
    for (const r of g.rows) {
      for (const q of r.quotes) {
        if (n >= 2) break;
        const line = `${g.theme} (${plural(g.rows.length, 'won deal')}): "${q.text}" (${q.label}; ${r.deal})`;
        if ([...have, ...add].some(h => h.includes(q.text.replace(/…$/, '')) || sameClaim(line, h))) { n++; continue; }
        add.push(line); quotes.push({ text: q.text, label: q.label, account: r.deal, at: r.closed }); accounts.add(r.deal); n++;
      }
    }
  }
  if (!add.length) return [];
  return [{ section: 'company', title: 'Value proposition', path: brainPaths.valueProp(),
    body: `## ${DEAL_SECTIONS.proof}\n\n${[...have, ...add].map(l => `- ${l}`).join('\n')}`,
    // The quotes are in the lines themselves; the evidence carries the counts and the deals.
    evidence: cleanEvidence({ accounts: [...accounts], counts: { deals: won.length, won: won.length }, note: `${plural(quotes.length, 'quote')} from won deals` }),
    reason: `${plural(add.length, 'proof point')} from won deals, in the buyers' words` }];
}

// ── competitors/<name>.md: won and lost against them ────────────────────────

/**
 * Win/loss against each competitor named on 3 deals or more: counts, rate, the main reasons both ways,
 * the deals. `items`: the Competitors files as items (any status: an archived one stays out). Pure.
 */
export function competitorDealProposals({ rows = [], items = [], own = [], rules = DEAL_RULES } = {}) {
  const ownKeys = new Set(own.map(nameKey).filter(Boolean));
  const by = new Map();
  for (const r of rows) {
    if (!r?.competitor) continue;
    const k = nameKey(r.competitor);
    if (!k || ownKeys.has(k)) continue;
    const g = by.get(k) ?? { name: r.competitor, key: k, rows: [] };
    g.rows.push(r);
    by.set(k, g);
  }
  const out = [];
  for (const g of by.values()) {
    const n = g.rows.length;
    if (n < rules.competitorDeals) continue;
    const item = items.find(i => nameKey(i.title) === g.key);
    if (item && item.status !== 'live') continue;
    if (!item && !isBrandName(g.name)) continue;
    const won = g.rows.filter(r => r.outcome === 'won'), lost = g.rows.filter(r => r.outcome === 'lost');
    const why = (list, drop) => {
      const c = new Map();
      for (const r of list) for (const t of r.themes) if (t && !drop.test(t) && !/^other$/i.test(t)) c.set(t, (c.get(t) ?? 0) + 1);
      return [...c.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([t, k]) => `${t} (${k})`).join(', ');
    };
    const winWhy = why(won, /^$/), lossWhy = why(lost, /^lost to a competitor$/i);
    const asDeal = (r) => ({ name: r.deal, url: r.url });
    const lines = [
      // metric-ok: a share stated beside its own "won w of n" in Brain prose; whole percent keeps learned files from churning
      `- Won ${won.length} of ${n} deals against ${item?.title ?? g.name} (${pct(won.length, n)}%), lost ${lost.length}`,
      winWhy ? `- Why we win: ${winWhy}` : null,
      lossWhy ? `- Why we lose: ${lossWhy}` : null,
      won.length ? `- Won: ${dealList(won.map(asDeal))}` : null,
      lost.length ? `- Lost: ${dealList(lost.map(asDeal))}` : null,
    ].filter(Boolean);
    const quotes = [...lost, ...won].flatMap(r => r.quotes.slice(0, 1).map(q => ({ ...q, account: r.deal, at: r.closed }))).slice(0, 3);
    out.push({ section: 'competitors', title: item?.title ?? g.name, ...(item ? { item_id: item.id, path: item.path ?? null } : { path: brainPaths.competitor(g.name) }),
      body: `${item ? '' : `# ${g.name}\n\nNamed as a competitor on ${plural(n, 'closed deal')}.\n\n`}## ${DEAL_SECTIONS.competitor}\n\n${lines.join('\n')}`,
      fields: { deals: n },
      evidence: cleanEvidence({ quotes, accounts: g.rows.map(r => r.deal).filter(Boolean), counts: { deals: n, won: won.length, lost: lost.length } }),
      // metric-ok: a share stated beside its own "won w of n" in Brain prose; whole percent keeps learned files from churning
      reason: `${item ? '' : 'New competitor: '}won ${won.length} of ${plural(n, 'closed deal')} against ${item?.title ?? g.name} (${pct(won.length, n)}%)` });
  }
  return out;
}

// ── objections/<name>.md: which ones cost deals ─────────────────────────────

// A loss reason's theme and the words an objection about it uses.
const THEME_WORDS = [
  [/^price or budget$/i, /\b(pric\w*|budget\w*|expensive|cost\w*|seat\w*|afford\w*|roi)\b/i],
  [/^legal or procurement$/i, /\b(secur\w*|legal|procure\w*|complian\w*|soc ?2|gdpr|contract\w*|dpa|vendor)\b/i],
  [/^timing$/i, /\b(timing|later|not now|next (quarter|year)|priorit\w*|bandwidth)\b/i],
  [/^no decision$/i, /\b(status quo|no decision|consensus|buy-?in|champion)\b/i],
  [/^bad fit$/i, /\b(fit|too small|too big|not for us)\b/i],
];

/** Does this lost deal's reason name the objection? Its words, or its theme's. Pure. */
export function lossNames(objection, row) {
  const t = String(objection ?? '');
  const reasons = [row.main, ...row.secondary].filter(Boolean);
  for (const reason of reasons) {
    const theme = themeOf(reason), detail = reason.slice(theme.length + 1).trim();
    if (detail && (overlap(detail, t) >= 0.5 || overlap(t, detail) >= 0.5)) return true;
    for (const [th, w] of THEME_WORDS) if (th.test(theme) && w.test(t)) return true;
  }
  return row.quotes.some(q => overlap(t, q.text) >= 0.6);
}

/**
 * Objections that cost deals: named as a reason of a lost deal (proven when that reason is), or only
 * raised on calls at deals that were then lost (`raisedAtLost`: Map objection title -> [deal names],
 * a hunch). An objection needs OBJECTION_LOST lost deals in all. `items`: the Objections files. Pure.
 */
export function objectionCostProposals({ rows = [], items = [], raisedAtLost = new Map(), rules = DEAL_RULES } = {}) {
  const lost = rows.filter(r => r?.outcome === 'lost' && r.main);
  const out = [];
  for (const item of items) {
    if (item.status !== 'live') continue;
    const named = lost.filter(r => lossNames(item.title, r));
    const namedDeals = new Set(named.map(r => r.deal));
    const raised = [...new Set(raisedAtLost.get(item.title) ?? [])].filter(d => !namedDeals.has(d));
    if (named.length + raised.length < rules.objectionLost) continue;
    const proven = named.filter(r => r.proven);
    const lines = [
      named.length ? `- Named as a reason in ${plural(named.length, 'lost deal')}${proven.length ? `, ${proven.length} proven by the buyer's words` : ', from the CRM or a rep only (a hunch)'}: ${dealList(named.map(r => ({ name: r.deal, url: r.url })))}` : null,
      raised.length ? `- Raised on calls at ${plural(raised.length, 'more deal')} that ${raised.length === 1 ? 'was' : 'were'} lost, not named as the reason (a hunch): ${dealList(raised.map(name => ({ name })))}` : null,
    ].filter(Boolean);
    const total = named.length + raised.length;
    out.push({ section: 'objections', title: item.title, item_id: item.id, path: item.path ?? null,
      body: `## ${DEAL_SECTIONS.objection}\n\n${lines.join('\n')}`,
      evidence: cleanEvidence({ quotes: proven.flatMap(r => r.quotes.slice(0, 1).map(q => ({ ...q, account: r.deal, at: r.closed }))).slice(0, 3),
        accounts: [...namedDeals, ...raised].filter(Boolean), counts: { deals: total, lost: total } }),
      reason: proven.length ? `Cost ${plural(total, 'lost deal')}, ${proven.length} proven` : `Raised or named at ${plural(total, 'lost deal')} (a hunch)` });
  }
  return out;
}

// ── The loader ──────────────────────────────────────────────────────────────

/**
 * What the deals say, read for the loop (inside its team reader): the closed deals of the last year
 * with their account's features and names, and the Win/loss rows. `rules`: the team reader's rules
 * (a teammate's personal record is left out). -> { deals, rows, companyOfDeal }
 */
/**
 * The ICP segment a closed deal's account was in, scored on the account as it stood when the deal
 * opened (GET-1559): the segment the per-segment scorecard picks, but only when that segment's own
 * rules fired for it and nothing knocked it out. Every segment scoring an unknown account 50 is not a
 * verdict, and a deal is never filed under a segment on a tie of nothing. -> { label, slug } | null. Pure.
 */
export function segmentOfDeal(features, signals = []) {
  const active = signals.filter((s) => s.active !== false);
  if (!features || !active.some((s) => s.rule?.segment)) return null;
  const best = bestSegment(features, active);
  if (!best.segment || best.result.excluded.length) return null;
  const own = best.result.fired.some((f) => f.weight > 0 && active.find((s) => s.key === f.key)?.rule?.segment === best.segment);
  return own ? { label: best.label, slug: best.segment } : null;
}

export async function readDeals(db, ws, { now = Date.now(), days = 365, rules = null } = {}) {
  const from = new Date(now - days * DAY).toISOString();
  const { data: outcomes, error } = await db.from('deal_outcomes').select('entity_id, outcome, closed_at, value_usd, features_at')
    .eq('workspace_id', ws).in('outcome', ['won', 'lost']).gte('closed_at', from).limit(5000);
  const closed = (error ? [] : outcomes ?? []).filter(o => !rules || rules.recordOk(o.entity_id));
  const company = await companiesOf(db, ws, closed.map(o => o.entity_id)).catch(() => new Map());
  const ids = [...new Set([...company.values()])];
  const names = new Map();
  for (let i = 0; i < ids.length; i += 200) {
    const { data } = await db.from('companies').select('id, name, domain').eq('workspace_id', ws).in('id', ids.slice(i, i + 200));
    for (const c of data ?? []) names.set(c.id, c.name || c.domain);
  }
  let rows = [];
  try {
    const key = saveRowsTable({ table: WIN_LOSS_TABLE.table }).table.key;
    const idx = await tableIndex(db, ws, key, WIN_LOSS_TABLE.upsert_on);
    const list = idx?.rows ? [...idx.rows.values()] : [...(idx?.byKey?.values() ?? []), ...(idx?.byName?.values() ?? [])];
    const seen = new Set();
    for (const r of list) {
      if (!r?.id || seen.has(r.id) || (rules && !rules.recordOk(r.id))) continue;
      seen.add(r.id);
      const row = winLossRow(r);
      if (row?.deal) rows.push(row);
    }
  } catch { rows = []; }
  const urlOf = (name) => rows.find(r => r.url && name && norm(r.deal).includes(norm(name)))?.url ?? null;
  const deals = closed.map(o => {
    const name = names.get(company.get(o.entity_id)) ?? null;
    return { entity_id: o.entity_id, company_id: company.get(o.entity_id) ?? null, name, outcome: o.outcome, closed_at: o.closed_at, features: o.features_at ?? {}, url: urlOf(name) };
  }).filter(d => d.name);
  // Each deal in the segment its account was in (GET-1559), so wins and losses are learned per segment
  // and the suggestion lands in that segment's own file. A deal whose features already name one keeps it.
  const signals = await listSignals(db, ws, { activeOnly: true }).catch(() => []);
  const segs = await brainSegments(db, ws).catch(() => []);
  for (const d of deals) {
    if (d.features?.segment) continue;
    const seg = segmentOfDeal(d.features, signals);
    if (!seg) continue;
    d.features = { ...d.features, segment: seg.label };
    const path = segs.find((x) => x.slug === seg.slug)?.path;
    if (path) d.segment_path = path;
  }
  return { deals, rows };
}

/**
 * The proposals from closed deals. `items`: the brain's items (learn.mjs itemsOf); `textOf(path)`: the
 * text a suggestion to that file builds on (its open suggestion's, else the file's); `objFacts` with
 * `themeOf` and `companyOf`: the buyer objection facts the loop read, to tell which objections were
 * raised at deals that were lost. Pure.
 */
export function dealProposals({ deals = [], rows = [], items = [], own = [], textOf = () => '', objFacts = [], themeOf = new Map(), companyOf = () => null, rules = DEAL_RULES } = {}) {
  const of = (s) => items.filter(i => i.section === s);
  const lostAccounts = new Map();
  for (const d of deals) if (d.outcome === 'lost' && d.company_id) lostAccounts.set(d.company_id, d.name);
  const raisedAtLost = new Map();
  for (const f of objFacts) {
    const t = themeOf.get(f.id);
    const deal = lostAccounts.get(companyOf(f.entity_id));
    if (!t || t === 'Other' || !deal) continue;
    for (const item of of('objections')) if (overlap(t, item.title) >= 0.5 || overlap(item.title, t) >= 0.5) raisedAtLost.set(item.title, [...(raisedAtLost.get(item.title) ?? []), deal]);
  }
  return [
    ...icpDealProposals({ deals, rules }),
    ...proofPointProposals({ rows, current: textOf(brainPaths.valueProp()), rules }),
    ...competitorDealProposals({ rows, items: of('competitors'), own, rules }),
    ...objectionCostProposals({ rows, items: of('objections'), raisedAtLost, rules }),
  ];
}
