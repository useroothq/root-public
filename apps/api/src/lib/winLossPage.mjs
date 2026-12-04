// The win/loss page (GET-1075): the win/loss living file shown as a page, with the numbers beside it.
//
// The file stays the source of truth for WHY (its sections, written by Root and edited by people,
// synced to the repo as Playbooks/win-loss.md). The page adds what the file cannot hold as prose:
// counts, values and win rate for a period, win rate by month, competitors by win rate, the sales
// cycle, and every close the period holds, each opened to its drivers, the CRM's reason beside the
// record's, its timeline and a quote.
//
// Drivers are the points under "Why we win" and "Why we lose". Each point names its deals two ways:
// the deals its evidence line cites (GET-1055, deal_outcomes ids) and the accounts its text names.
// Code never invents a driver; a file with no points shows none.
//
// The split: loadWinLossPage reads; buildWinLossPage and the parsers are pure.
import { CLOSE_RECORD_PROPERTY, winRate, winRateOf, daysToClose, loadMetricSettings } from '@useroothq/core';
import { pageAll } from './pageAll.mjs';
import { ensureLedger } from './revenueReport.mjs';
import { parseDoc } from './livingDoc.mjs';
import { repCause } from './winLoss.mjs';
import { readDealWhy } from './dealWhy.mjs';

const DAY = 86_400_000;
const CHUNK = 200;
export const PERIODS = [30, 90, 365];
const MONTHS = 6;

// ── Parsing the file ────────────────────────────────────────────────────────

const EVIDENCE = /^> ×(\d+), (\w+), last (\S+)(?: · "(.*)")?\s*$/;
const BULLET = /^\s*(?:[-*+]|\d+[.)])\s+/;
const TRENDS = { new: 'New', strengthening: 'Rising', steady: 'Stable', weakening: 'Declining', stale: 'Stale' };

/** A point's short label and the rest: "**Price at scale** (controllable). Lost two..." Pure. */
export function splitPoint(text) {
  let t = String(text ?? '').replace(BULLET, '').trim();
  let controllable = false;
  const bold = /^\*\*(.+?)\*\*\s*/.exec(t);
  let label, detail;
  if (bold) {
    label = bold[1].replace(/[.:]\s*$/, '').trim();
    detail = t.slice(bold[0].length);
  } else {
    // No bold label: the first clause, at most six words.
    const cut = /[.:;]\s|\s[–—-]\s|\s\(/.exec(t);
    const head = cut ? t.slice(0, cut.index) : t;
    const words = head.split(/\s+/);
    label = words.slice(0, 6).join(' ') + (words.length > 6 ? '…' : '');
    detail = cut ? t.slice(cut.index).replace(/^[.:;]\s*|^\s[–—-]\s*/, '') : '';
  }
  if (/\(controllable\)/i.test(label)) { controllable = true; label = label.replace(/\s*\(controllable\)/i, ''); }
  if (/^\s*\(controllable\)/i.test(detail)) { controllable = true; detail = detail.replace(/^\s*\(controllable\)\s*/i, ''); }
  detail = detail.replace(/^[.:;,]\s*/, '').replace(/\*\*/g, '').trim();
  return { label: label.replace(/\*\*/g, '').trim(), detail, controllable };
}

/**
 * The points under a heading, one per bullet (a list block is split) or per paragraph, each with
 * its evidence line parsed and the block's cites. Pure.
 * -> [{ id, label, detail, controllable, count, trend, last, quote, cites, text }]
 */
export function pointsUnder(doc, heading) {
  const s = (doc?.sections ?? []).find(x => heading.test(x.heading));
  if (!s) return [];
  const out = [];
  for (const b of s.blocks) {
    const lines = String(b.text ?? '').split('\n');
    const ev = lines.map(l => EVIDENCE.exec(l)).find(Boolean);
    const body = lines.filter(l => !EVIDENCE.test(l));
    // A list is one block in the doc; each bullet is its own point on the page.
    const items = [];
    for (const l of body) {
      if (BULLET.test(l) || !items.length) items.push(l);
      else items[items.length - 1] += ` ${l.trim()}`;
    }
    const real = items.map(x => x.trim()).filter(x => x && !/^_.*_$/.test(x));   // "_No closed deals read yet._"
    real.forEach((text, i) => {
      const p = splitPoint(text);
      if (!p.label) return;
      out.push({
        id: `${b.id}${real.length > 1 ? `-${i}` : ''}`,
        ...p,
        // The evidence line speaks for the whole block; on a split list it is kept for the first bullet only.
        count: ev && i === 0 ? Number(ev[1]) : null,
        trend: ev && i === 0 ? (TRENDS[ev[2]] ?? null) : null,
        last: ev && i === 0 ? ev[3] : null,
        quote: ev && i === 0 ? (ev[4] ?? null) : null,
        cites: real.length > 1 ? [] : (b.cites ?? []).map(String),
        text,
      });
    });
  }
  return out;
}

/** "Recent closes": "2026-10-21 · Acme · lost · price vs Gong" -> Map(lowercased account -> reason). Pure. */
export function recentCloses(doc) {
  const s = (doc?.sections ?? []).find(x => /recent closes/i.test(x.heading));
  const out = new Map();
  for (const b of s?.blocks ?? []) {
    for (const l of String(b.text ?? '').split('\n')) {
      const parts = l.replace(BULLET, '').split(/\s+·\s+/).map(x => x.trim());
      if (parts.length < 4) continue;
      const [, account, outcome, ...rest] = parts;
      if (!/^(won|lost)$/i.test(outcome)) continue;
      out.set(account.toLowerCase(), rest.join(' · '));
    }
  }
  return out;
}

// ── The numbers ─────────────────────────────────────────────────────────────

const sum = (xs) => xs.reduce((a, d) => a + (Number(d.value_usd) || 0), 0);
const ts = (x) => Date.parse(x ?? '');

export function metricsOf(deals, settings) {
  const won = deals.filter(d => d.outcome === 'won'), lost = deals.filter(d => d.outcome === 'lost');
  return { closed: deals.length, won: won.length, lost: lost.length, won_value: sum(won), lost_value: sum(lost), win_rate: winRateOf(deals, settings).value_pct };
}

/** Win rate per calendar month, the last MONTHS months, oldest first. Pure. */
export function monthlyWinRate(deals, now = new Date(), settings) {
  const out = [];
  for (let i = MONTHS - 1; i >= 0; i--) {
    const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - i, 1));
    const end = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - i + 1, 1));
    const inMonth = deals.filter(d => { const t = ts(d.closed_at); return t >= start.getTime() && t < end.getTime(); });
    out.push({ month: start.toISOString().slice(0, 7), closed: inMonth.length, win_rate: winRateOf(inMonth, settings).value_pct });
  }
  return out;
}

const BANDS = [['Under $10K', 0, 10_000], ['$10K–$50K', 10_000, 50_000], ['Over $50K', 50_000, Infinity]];
/** Median days from open to close, won against lost, overall and by deal size. Pure. */
export function salesCycle(deals) {
  const row = (label, ds) => ({ label, won_days: daysToClose(ds.filter(d => d.outcome === 'won')).value_days, lost_days: daysToClose(ds.filter(d => d.outcome === 'lost')).value_days });
  const rows = [row('All deals', deals)];
  if (deals.some(d => Number(d.value_usd) > 0)) {
    for (const [label, lo, hi] of BANDS) {
      const ds = deals.filter(d => { const v = Number(d.value_usd) || 0; return v >= lo && v < hi && v > 0; });
      if (ds.length) rows.push(row(label, ds));
    }
  }
  return rows.filter(r => r.won_days != null || r.lost_days != null);
}

// What a close record's event kinds are called on the page, and which rep reasons they answer.
export const KIND_LABEL = {
  no_decision_maker: 'No decision maker', close_date_slipped: 'Close date slipped', objection_open: 'Open objection',
  competitor_named: 'Competitor', budget_constraint: 'Budget', timing_constraint: 'Timing', risk_signal: 'Risk signal',
  went_quiet: 'Went dark', champion: 'Champion', objection_resolved: 'Objection resolved', buying_signal: 'Buying signal', expansion_asked: 'Expansion ask',
};
const REP_EVIDENCE = { budget: 'budget_constraint', competitor: 'competitor_named', timing: 'timing_constraint', no_decision_maker: 'no_decision_maker' };
const REP_LABEL = { budget: 'Price', competitor: 'Competitor', timing: 'Timing', no_decision_maker: 'No decision maker' };
const LOSS_ROAD = new Set(['no_decision_maker', 'close_date_slipped', 'objection_open', 'competitor_named', 'budget_constraint', 'timing_constraint', 'risk_signal', 'went_quiet']);
const WIN_ROAD = new Set(['champion', 'objection_resolved', 'buying_signal', 'expansion_asked']);

/** The CRM reason against the record: 'confirmed' | 'not_supported' | null (nothing to compare). Pure. */
export function repVerdict(repReason, record) {
  const key = repCause(repReason);
  const kind = REP_EVIDENCE[key];
  if (!kind || !record?.events?.length) return null;
  return record.events.some(e => e.kind === kind) ? 'confirmed' : 'not_supported';
}

/** The callout: the most common CRM loss reason, how many the record confirms, and what it shows instead. Pure. */
export function repCheck(lostDeals, records) {
  const tally = new Map();
  for (const d of lostDeals) {
    const rec = records.get(d.deal_id);
    const words = rec?.rep_reason ?? d.rep_reason ?? null;
    const key = repCause(words);
    if (!REP_EVIDENCE[key]) continue;
    const v = repVerdict(words, rec);
    if (!v) continue;
    const t = tally.get(key) ?? { key, total: 0, confirmed: 0, instead: new Map() };
    t.total++;
    if (v === 'confirmed') t.confirmed++;
    else for (const k of new Set(rec.events.map(e => e.kind).filter(k => LOSS_ROAD.has(k)))) t.instead.set(k, (t.instead.get(k) ?? 0) + 1);
    tally.set(key, t);
  }
  const top = [...tally.values()].sort((a, b) => b.total - a.total)[0];
  if (!top || top.total < 3 || top.confirmed === top.total) return null;
  const instead = [...top.instead.entries()].sort((a, b) => b[1] - a[1])[0];
  return { reason: REP_LABEL[top.key], total: top.total, confirmed: top.confirmed, instead: instead ? KIND_LABEL[instead[0]] : null };
}

/** Competitors named on the period's closes, with how those deals ended. Pure. */
export function competitorsOf(deals, records, settings) {
  const by = new Map();
  for (const d of deals) {
    const names = new Set((records.get(d.deal_id)?.events ?? []).filter(e => e.kind === 'competitor_named' && e.detail?.entity).map(e => String(e.detail.entity).trim()));
    for (const n of names) {
      const k = n.toLowerCase();
      const c = by.get(k) ?? { name: n, deals: 0, won: 0, lost: 0, no_decision: 0 };
      c.deals++; c[d.outcome === 'won' ? 'won' : d.outcome === 'no_decision' ? 'no_decision' : 'lost']++;
      by.set(k, c);
    }
  }
  return [...by.values()].map(({ no_decision, ...c }) => ({ ...c, lost: c.lost + no_decision, win_rate: winRate({ ...c, no_decision }, settings).value_pct })).sort((a, b) => b.deals - a.deals || a.name.localeCompare(b.name)).slice(0, 10);
}

/**
 * The page from what was read. Pure.
 * `deals`: ledger rows (won/lost) covering the trend and both periods, each with account fields joined.
 */
export function buildWinLossPage({ deals, doc, records = new Map(), days = 90, now = new Date(), file = null, latest = null, settings = null }) {
  const end = now.getTime();
  const inWindow = (d, from, to) => { const t = ts(d.closed_at); return t > from && t <= to; };
  const period = deals.filter(d => inWindow(d, end - days * DAY, end));
  const previous = deals.filter(d => inWindow(d, end - 2 * days * DAY, end - days * DAY));
  const m = metricsOf(period, settings), p = metricsOf(previous, settings);

  // Which deals each driver stands on: its cites, and the accounts its text names.
  const byOutcomeId = new Map(deals.flatMap(d => (d.ids ?? [d.id]).map(id => [String(id), d])));
  // A whole word, as written: an account called "Ramp" is named by "Ramp", not by "ramp up".
  const esc = (x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const named = (text) => deals.filter(d => d.account && d.account.length >= 3 && new RegExp(`(^|[^\\p{L}\\p{N}])${esc(d.account)}($|[^\\p{L}\\p{N}])`, 'u').test(text));
  const inPeriod = new Set(period.map(d => String(d.id)));
  const drivers = (heading, side) => pointsUnder(doc, heading).map(pt => {
    const ids = new Set([...pt.cites.map(id => byOutcomeId.get(id)).filter(Boolean), ...named(pt.text)].filter(d => d.outcome === side).map(d => String(d.id)));
    // The count is the deals in this period it stands on, so it matches the rows a click shows.
    const here = [...ids].filter(id => inPeriod.has(id));
    return { id: pt.id, side, label: pt.label, detail: pt.detail, controllable: side === 'lost' && pt.controllable, count: here.length || null, trend: pt.trend, quote: pt.quote, deal_ids: here };
  });
  const win = drivers(/why we win/i, 'won'), lose = drivers(/why we lose/i, 'lost');
  const recent = recentCloses(doc);

  const rows = [...period].sort((a, b) => ts(b.closed_at) - ts(a.closed_at)).map(d => {
    const rec = records.get(d.deal_id) ?? null;
    const mine = (d.outcome === 'won' ? win : lose).filter(x => x.deal_ids.includes(String(d.id)));
    const repReason = rec?.rep_reason ?? d.rep_reason ?? null;
    const road = d.outcome === 'won' ? WIN_ROAD : LOSS_ROAD;
    const events = (rec?.events ?? []).slice(-8);
    const quoted = [...(rec?.events ?? [])].reverse().find(e => e.quote);
    return {
      id: String(d.id), entity_id: d.entity_id, account: d.account ?? null, domain: d.domain ?? null, segment: d.segment ?? null,
      contacts: d.contacts ?? [], contacts_total: d.contacts_total ?? 0,
      outcome: d.outcome, value_usd: Number(d.value_usd) || null, closed_at: d.closed_at,
      drivers: mine.map(x => x.id),
      // The deal's own read (GET-1077), where it has one; the file's points are the fallback.
      why: Array.isArray(d.why) && d.why.length ? d.why : null,
      summary: (Array.isArray(d.why) && d.why[0]?.text) || (d.account && recent.get(d.account.toLowerCase())) || mine[0]?.detail || null,
      rep: repReason ? { reason: repReason, verdict: repVerdict(repReason, rec) } : null,
      timeline: events.map(e => ({ at: e.at, text: e.text, key: road.has(e.kind), label: KIND_LABEL[e.kind] ?? null })),
      quote: quoted ? { text: quoted.quote, at: quoted.at } : null,
    };
  });

  return {
    days,
    file,
    latest,
    metrics: { ...m, win_rate_change: m.win_rate != null && p.win_rate != null ? m.win_rate - p.win_rate : null },
    trend: monthlyWinRate(deals, now, settings),
    win_drivers: win,
    loss_drivers: lose,
    rep_check: repCheck(period.filter(d => d.outcome === 'lost'), records),
    competitors: competitorsOf(period, records, settings),
    sales_cycle: salesCycle(period),
    deals: rows,
  };
}

const lastLedgerTry = new Map();
function refreshLedger(sb, ws, now) {
  const t = now.getTime();
  if (t - (lastLedgerTry.get(ws) ?? 0) < 60 * 60 * 1000) return;
  lastLedgerTry.set(ws, t);
  Promise.resolve(ensureLedger(sb, ws)).catch(() => {});
}

/**
 * One deal per company (GET-1078). The ledger keeps the outcome on whichever entity carried the
 * stage, and in a workspace without CRM deals that is each PERSON: four people at one customer are
 * four "won" rows. Here every person row with a company joins its company's: won when any of them
 * won, the latest close, the earliest open, the largest value (summing would count one deal four
 * times). A person with no company stays their own row. `companyOf`: Map(person id -> company id). Pure.
 */
export function oneDealPerCompany(deals, companyOf) {
  const by = new Map();
  for (const d of deals) {
    const key = companyOf.get(d.entity_id) ?? d.entity_id;
    const cur = by.get(key);
    if (!cur) { by.set(key, { ...d, entity_id: key, ids: [String(d.id)] }); continue; }
    cur.ids.push(String(d.id));
    if (d.outcome === 'won') cur.outcome = 'won';
    if (ts(d.closed_at) > ts(cur.closed_at)) cur.closed_at = d.closed_at;
    if (ts(d.opened_at) < ts(cur.opened_at) || !cur.opened_at) cur.opened_at = d.opened_at ?? cur.opened_at;
    if ((Number(d.value_usd) || 0) > (Number(cur.value_usd) || 0)) cur.value_usd = d.value_usd;
    cur.deal_id = cur.deal_id ?? d.deal_id ?? null;
  }
  return [...by.values()];
}

// ── Reading ─────────────────────────────────────────────────────────────────

async function byIds(sb, table, cols, ws, col, ids, extra = (q) => q) {
  const out = [];
  for (let i = 0; i < ids.length; i += CHUNK) {
    const { data, error } = await extra(sb.from(table).select(cols).eq('workspace_id', ws).in(col, ids.slice(i, i + CHUNK)));
    if (error) throw error;
    out.push(...(data ?? []));
  }
  return out;
}

/**
 * Read everything the page needs and build it. `visible` is viewerVisibleAccountSet's answer: a
 * restricted member sees only the closes on accounts they may see, and the numbers count only those.
 */
export async function loadWinLossPage(sb, ws, { days = 90, visible = { unrestricted: true }, now = new Date() } = {}) {
  if (!PERIODS.includes(days)) days = 90;
  // The ledger is rebuilt when it is missing or a day old, in the background and at most once an hour
  // per workspace from here: two rebuilds overlapping can wipe it (each deletes rows older than its own
  // stamp), and a rebuild is too slow to hold the page for. The hourly win/loss pass then reads it.
  refreshLedger(sb, ws, now);
  const since = new Date(Math.min(now.getTime() - 2 * days * DAY, Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - MONTHS + 1, 1))).toISOString();
  let deals = await pageAll(() => sb.from('deal_outcomes').select('id, entity_id, deal_id, outcome, opened_at, closed_at, value_usd')
    .eq('workspace_id', ws).in('outcome', ['won', 'lost']).gt('closed_at', since)
    .order('closed_at', { ascending: true }).order('id', { ascending: true }));
  deals = deals ?? [];
  if (!visible.unrestricted) deals = deals.filter(d => visible.ids.has(d.entity_id));

  // People roll up into their company: one deal per company, not one per contact (GET-1078).
  const kinds = await byIds(sb, 'entity_list_rows', 'entity_id, kind, company_id', ws, 'entity_id', [...new Set(deals.map(d => d.entity_id))]);
  const companyOf = new Map(kinds.filter(r => r.kind === 'person' && r.company_id).map(r => [r.entity_id, r.company_id]));
  deals = oneDealPerCompany(deals, companyOf);
  const accountIds = [...new Set(deals.map(d => d.entity_id))];
  const accounts = new Map((await byIds(sb, 'entity_list_rows', 'entity_id, name, domain, industry', ws, 'entity_id', accountIds)).map(a => [a.entity_id, a]));
  const people = await byIds(sb, 'entity_list_rows', 'entity_id, name, company_id', ws, 'company_id', accountIds, q => q.eq('kind', 'person'));
  const peopleOf = new Map();
  for (const p of people) { if (!peopleOf.has(p.company_id)) peopleOf.set(p.company_id, []); peopleOf.get(p.company_id).push(p.name ?? ''); }

  const dealIds = [...new Set(deals.map(d => d.deal_id).filter(Boolean))];
  const records = new Map();
  for (const r of await byIds(sb, 'claims', 'entity_id, value', ws, 'entity_id', dealIds, q => q.eq('property', CLOSE_RECORD_PROPERTY).is('invalid_at', null))) {
    if (r.value && Array.isArray(r.value.events)) records.set(r.entity_id, r.value);
  }
  // The CRM's reason where no close record carries it yet.
  const stated = new Map();
  for (const c of await byIds(sb, 'claims', 'entity_id, property, value', ws, 'entity_id', dealIds, q => q.in('property', ['lost_reason_stated', 'won_reason_stated']).is('invalid_at', null))) {
    const v = c.value && typeof c.value === 'object' && 'value' in c.value ? c.value.value : c.value;
    if (v != null && v !== '') stated.set(`${c.entity_id}|${c.property}`, String(v).slice(0, 200));
  }

  const whys = await readDealWhy(sb, ws, dealIds);
  const joined = deals.map(d => {
    const a = accounts.get(d.entity_id);
    const names = (peopleOf.get(d.entity_id) ?? []).filter(Boolean);
    return { ...d, account: a?.name ?? null, domain: a?.domain ?? null, segment: a?.industry ?? null, contacts: names.slice(0, 3), contacts_total: names.length,
      why: whys.get(d.deal_id)?.why ?? null,
      rep_reason: stated.get(`${d.deal_id}|${d.outcome === 'won' ? 'won_reason_stated' : 'lost_reason_stated'}`) ?? null };
  });

  // The file: its doc (ids and cites) when Root has written it, else its body parsed.
  const { data: row } = await sb.from('workspace_living_files').select('file_id, enabled, doc, last_run_at, last_error').eq('workspace_id', ws).eq('key', 'win_loss').maybeSingle();
  let doc = null, file = null, latest = null;
  if (row?.file_id) {
    const { data: f } = await sb.from('workspace_context_files').select('id, body, updated_at').eq('workspace_id', ws).eq('id', row.file_id).maybeSingle();
    if (f) {
      doc = row.doc?.sections ? row.doc : parseDoc(f.body ?? '');
      file = { id: f.id, enabled: !!row.enabled, updated_at: f.updated_at ?? null, last_run_at: row.last_run_at ?? null, last_error: row.last_error ?? null };
      const { data: v } = await sb.from('workspace_context_file_versions').select('changelog, created_at').eq('workspace_id', ws).eq('file_id', f.id).eq('author_kind', 'root')
        .order('created_at', { ascending: false }).limit(1);
      if (v?.[0]?.changelog && v[0].changelog !== 'Turned on') latest = { text: v[0].changelog, at: v[0].created_at };
    }
  }
  if (!file) file = { id: null, enabled: !!row?.enabled, updated_at: null, last_run_at: null, last_error: null };

  const settings = await loadMetricSettings(sb, ws);
  return buildWinLossPage({ deals: joined, doc, records, days, now, file, latest, settings });
}
