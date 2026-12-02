// Win/loss (GET-1375): the built-in jobs behind every win/loss workflow.
//
// The CRM's won/lost reason is a dropdown a rep picked on the way out, so it is read as one more
// claim, not the answer. Two jobs, both "pick" jobs of an AI step (JOB_PROMPTS in automationRun):
//
//   win_loss_reason  one row per closed deal: the real main reason and up to two more, each from a
//                    fixed list and each with a quote and where it was said; how sure (proven or
//                    hunch); and whether the CRM's reason agrees. Saved by save_rows into "Win/loss".
//   win_loss_report  the rows of a period read together: themes with counts and money, win rate
//                    against the period before, why you win, why you lose, competitors, where the
//                    CRM is wrong, proven kept apart from hunch, and three things to change. A page.
//
// The job fixes what a person's prompt cannot break: the reason lists, the quote-and-source rule,
// the output shape and the thin-data rule. What they typed rides along as an extra instruction.
// Everything here is pure; the engine does the reading and the writing.
import { winRate } from '../metrics/index.mjs';

/** Why a deal was lost. `other` is for a reason none of these names. */
export const LOST_REASONS = {
  price_budget: 'Price or budget',
  competitor: 'Lost to a competitor',
  no_decision: 'No decision',
  timing: 'Timing',
  missing_feature: 'Missing feature',
  bad_fit: 'Bad fit',
  contact_left: 'Our contact left',
  legal_procurement: 'Legal or procurement',
  other: 'Other',
};
/** Why a deal was won. */
export const WON_REASONS = {
  urgent_pain: 'Urgent pain',
  product_fit: 'Product fit',
  internal_backer: 'Strong internal backer',
  speed: 'Speed',
  price: 'Price',
  relationship: 'Relationship',
  other: 'Other',
};
/** A deal whose main reason has no quoted source: saved as this, so it isn't guessed or asked again. */
export const NO_EVIDENCE = 'Not enough evidence';
/** Below this many closed deals the report says so and names no pattern. */
export const MIN_DEALS_FOR_PATTERNS = 5;
/** The most deals one reason call takes. */
export const REASON_BATCH = 20;

/** The table every win/loss workflow saves into, as save_rows declares it. */
export const WIN_LOSS_TABLE = {
  table: 'Win/loss',
  fields: [
    { key: 'won_lost', label: 'Won/lost', type: 'select', options: ['Won', 'Lost'] },
    { key: 'amount', label: 'Amount', type: 'number' },
    { key: 'main_reason', label: 'Main reason', type: 'text' },
    { key: 'secondary', label: 'Secondary', type: 'text' },
    { key: 'competitor', label: 'Competitor', type: 'text' },
    { key: 'crm_reason', label: 'CRM reason', type: 'text' },
    { key: 'agrees_with_crm', label: 'Agrees with CRM', type: 'select', options: ['Agrees', 'Differs', 'No CRM reason'] },
    { key: 'confidence', label: 'Confidence', type: 'select', options: ['Proven', 'Hunch'] },
    { key: 'quotes', label: 'Quotes', type: 'text' },
    { key: 'closed_on', label: 'Closed', type: 'date' },
    // A living table (GET-1381): one row per deal, matched on its id, linked to the deal and to the CRM.
    { key: 'evidence', label: 'Evidence', type: 'text' },
    { key: 'deal_id', label: 'Deal', type: 'text' },
    { key: 'hubspot_url', label: 'HubSpot', type: 'url' },
    { key: 'updated', label: 'Updated', type: 'date' },
  ],
  /** The field a row is matched on, across runs. */
  upsert_on: 'deal_id',
};

const listOf = (o) => Object.entries(o).map(([k, v]) => `${k} (${v})`).join(', ');

/** What the model is told it can look up, when the runner gives it Root's read-only tools. */
export const MEMORY_TOOLS_NOTE = `You have read-only Root tools (search, get_account, conversations, deals, pulse). Calls, emails, meetings and note-taker notes are all in Root memory. Use the tools to find what was actually said before you decide, and open a conversation to quote it exactly. The material below is a primer, not everything there is.`;

/** The per-deal job's instructions. */
export const REASON_SYSTEM = `You find the real reason each closed deal was won or lost, from the evidence, not the CRM dropdown.

For every deal in the material, decide:
- main_reason: one key. Lost: ${listOf(LOST_REASONS)}. Won: ${listOf(WON_REASONS)}.
- secondary: up to two more keys from the same list, only when the evidence shows them.
- competitor: the competitor's name when a competitor is a reason, else null.
- missing_feature: what was missing when that is a reason, else null.
- quotes: for EVERY reason you name, at least one quote: { reason, text, source, url, said_by, date, kind }. text is the exact words. source names where it was said ("Call with Dana, 12 Mar", "Email from Leo, 3 Apr"). url is its link when you have one. kind is buyer (the buyer said or wrote it), rep (our side said it) or crm (a CRM field or note).
- confidence: proven when the buyer said it, or two or more independent sources show it; hunch when it rests only on the CRM field or a rep's note.
- crm_reason: the CRM's reason as written (closed_lost_reason, closed_won_reason, lost_reason), or null when there is none.
- agrees_with_crm: agrees, differs, or none when there is no CRM reason.

Rules:
- Never invent a quote, a name, a number or a link. A reason you cannot quote is not a reason: leave it out.
- When nothing supports any reason, say main_reason other and give no quotes; the deal is filed as not enough evidence.
- Only the closed deals given. Never add an open deal, and never guess an outcome.
- Use the deal names exactly as given.

Answer with JSON only, no prose: {"deals":[{"deal":"...","outcome":"won|lost","main_reason":"...","secondary":[],"competitor":null,"missing_feature":null,"crm_reason":null,"agrees_with_crm":"agrees|differs|none","confidence":"proven|hunch","quotes":[{"reason":"...","text":"...","source":"...","url":null,"said_by":null,"date":null,"kind":"buyer"}]}]}`;

/** The report job's instructions. `stats` is computed in code and handed over; the model writes around it. */
export const REPORT_SYSTEM = `You write a win/loss report from rows a system already filed, one per closed deal, and numbers it already counted.

Sections, each a "## " heading, in this order:
## Summary: two or three sentences. Win rate against last period, and the one thing that matters most.
## Why you win: the themes, each with its count, the money, and the two best quotes with their source.
## Why you lose: the same.
## Competitors: who you lost to and won against, with counts.
## Where the CRM is wrong: how often the CRM's reason differs from the evidence, and the clearest cases.
## Proven and hunch: what rests on the buyer's words or two sources, kept apart from what rests only on the CRM or a rep's note.
## Three things to change: exactly three, each tied to a theme above.

Rules:
- Use only the rows and numbers given. Never invent a quote, a name, a number or a link. Counts and money exactly as given.
- Every quote keeps its source as given. Write each quote as a markdown quote, the words on one line and the source in italics on the next:
> "We were live in two weeks."
> *Call with Dana, 12 Mar*
- Say "you", not "we". Short sentences, no em dashes, no preamble, no sign-off.`;

/** What the step asks for, in the editor's words (JOB_PROMPTS). */
export const WIN_LOSS_JOB_PROMPTS = {
  win_loss_reason: 'Find the real reason each closed deal was won or lost, from calls, emails and notes, with a quote and source for every reason.',
  win_loss_report: 'Write the win/loss report: themes with counts and money, win rate against last period, why you win, why you lose, competitors, where the CRM is wrong, and three things to change.',
};
export const WIN_LOSS_JOB_NAMES = { win_loss_reason: 'Find the reasons', win_loss_report: 'Write the report' };
export const WIN_LOSS_JOBS = new Set(Object.keys(WIN_LOSS_JOB_PROMPTS));
/**
 * The model each job asks for unless the step says otherwise (GET-1381). The reasons are many calls,
 * a batch of deals each: Sonnet keeps the owner's plan limits sane. The report is one call a run that
 * reads everything together: Opus, thinking hard.
 */
export const WIN_LOSS_MODELS = {
  win_loss_reason: { model: 'sonnet', effort: 'medium' },
  win_loss_report: { model: 'opus', effort: 'high' },
};
/** The reason job's default, kept for callers that ask for one model. */
export const WIN_LOSS_MODEL = WIN_LOSS_MODELS.win_loss_reason;

/**
 * The model and effort a win/loss step runs on: the step's own when it names one (the agent can
 * override per step), else the job's default. Pure.
 */
export function winLossModel(job, c = {}) {
  const def = WIN_LOSS_MODELS[job] ?? WIN_LOSS_MODEL;
  const own = c.model && c.model !== 'root' ? String(c.model) : null;
  return { model: own ?? def.model, effort: c.effort ?? (own ? null : def.effort) };
}

// ── Parsing the per-deal answer ─────────────────────────────────────────────

const clip = (s, n) => { const t = String(s ?? '').replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };
const slug = (s) => String(s ?? '').toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
const normName = (s) => String(s ?? '').replace(/\s+/g, ' ').trim().toLowerCase();

/** A reason as its key in the outcome's list: the key, its label, or close to either. Else null. Pure. */
export function reasonKey(raw, outcome) {
  const list = outcome === 'won' ? WON_REASONS : LOST_REASONS;
  const s = slug(raw);
  if (!s) return null;
  if (list[s]) return s;
  for (const [k, label] of Object.entries(list)) if (slug(label) === s) return k;
  // Near enough: "price" for price_budget on a loss, "competitor_x" for competitor.
  for (const k of Object.keys(list)) if (k !== 'other' && (s.startsWith(k) || k.startsWith(s) || slug(list[k]).includes(s))) return k;
  return null;
}

/** The JSON in a model's answer: fenced, bare, or the first object or list in prose. Pure. */
function jsonOf(text) {
  const raw = String(text ?? '').trim();
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/i)?.[1]?.trim();
  for (const c of [fenced, raw, raw.match(/\{[\s\S]*\}/)?.[0], raw.match(/\[[\s\S]*\]/)?.[0]]) {
    if (!c) continue;
    try { return JSON.parse(c); } catch { /* the next shape */ }
  }
  return null;
}

/** A quote that counts: it has words and says where they came from. Pure. */
function cleanQuote(q) {
  if (!q || typeof q !== 'object') return null;
  const text = clip(q.text ?? q.quote, 500);
  const url = typeof q.url === 'string' && /^https?:\/\//i.test(q.url.trim()) ? q.url.trim() : null;
  const source = clip(q.source, 160) || (url ? url : '');
  if (!text || !source) return null;
  const kind = ['buyer', 'rep', 'crm'].includes(String(q.kind ?? '').toLowerCase()) ? String(q.kind).toLowerCase() : 'buyer';
  return { reason: q.reason ?? null, text, source, url, said_by: clip(q.said_by, 80) || null, date: clip(q.date, 20) || null, kind };
}

/** Proven: the buyer said it, or two or more independent sources show it (not only the CRM or a rep's note). Pure. */
export function confidenceOf(quotes) {
  const real = (quotes ?? []).filter(q => q.kind !== 'crm');
  if (real.some(q => q.kind === 'buyer')) return 'Proven';
  const sources = new Set(real.map(q => (q.url || q.source).toLowerCase()));
  return sources.size >= 2 ? 'Proven' : 'Hunch';
}

/** The CRM's reason against the evidence: Agrees, Differs or No CRM reason. Pure. */
export function crmMatch(crmReason, said, mainLabel) {
  if (!String(crmReason ?? '').trim()) return 'No CRM reason';
  const s = String(said ?? '').toLowerCase();
  if (s.startsWith('agree')) return 'Agrees';
  if (s.startsWith('differ') || s.startsWith('disagree')) return 'Differs';
  // The model didn't say: the CRM's words against the main reason's label.
  const crm = slug(crmReason);
  const main = slug(mainLabel);
  return crm && main && (crm.includes(main) || main.split('_').some(w => w.length > 3 && crm.includes(w))) ? 'Agrees' : 'Differs';
}

/**
 * Each deal's result for the run table (GET-1381): what the reason job decided, or why a deal read
 * has none. `deals` as parseReasonAnswer takes them. Pure.
 */
export function reasonResults(rows = [], deals = [], problems = []) {
  const byName = new Map(rows.map(r => [normName(r.name), r]));
  return deals.map(d => {
    const r = byName.get(normName(d.name));
    if (!r) {
      const why = problems.find(p => normName(p).startsWith(normName(d.name))) ?? 'No answer for this deal';
      return { key: d.id ?? d.name, name: d.name, status: 'failed', why };
    }
    return { key: d.id ?? d.name, name: d.name, main_reason: r.main_reason, confidence: r.confidence, agrees_with_crm: r.agrees_with_crm,
      competitor: r.competitor || null, status: r.main_reason === NO_EVIDENCE ? 'no_evidence' : 'ok' };
  });
}

/** A quote as one line of the Quotes column. Pure. */
export const quoteLine = (q) => `"${q.text}" (${[q.said_by, q.source].filter(Boolean).join(', ')}${q.url ? `, ${q.url}` : ''})`;

/**
 * The reason job's answer, checked, as Win/loss rows. `deals`: what the memory step read
 * [{ id, name, outcome, amount, crm_reason, closed }] (the facts code knows, which win over the
 * model's). -> { rows, problems }: rows ready for save_rows, problems in words for the run's line.
 * A reason with no quoted source is dropped; a main reason with none files as NO_EVIDENCE. Pure.
 */
export function parseReasonAnswer(text, { deals = [] } = {}) {
  const problems = [];
  const parsed = jsonOf(text);
  const list = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.deals) ? parsed.deals : parsed && typeof parsed === 'object' && (parsed.deal || parsed.main_reason) ? [parsed] : null;
  if (!list) return { rows: [], problems: ['The answer was not the JSON asked for'] };
  const known = new Map(deals.map(d => [normName(d.name), d]));
  const rows = [];
  const seen = new Set();
  for (const raw of list) {
    if (!raw || typeof raw !== 'object') continue;
    const name = clip(raw.deal ?? raw.name, 200);
    const fact = known.get(normName(name)) ?? (deals.length === 1 && list.length === 1 ? deals[0] : null);
    const dealName = fact?.name ?? name;
    if (!dealName) { problems.push('A deal with no name was left out'); continue; }
    if (deals.length && !fact) { problems.push(`${dealName} isn't one of the deals read, so it was left out`); continue; }
    if (seen.has(normName(dealName))) continue;
    seen.add(normName(dealName));
    const outcome = fact?.outcome ?? (String(raw.outcome ?? '').toLowerCase().startsWith('w') ? 'won' : 'lost');
    const list_ = outcome === 'won' ? WON_REASONS : LOST_REASONS;
    const quotes = (Array.isArray(raw.quotes) ? raw.quotes : []).map(cleanQuote).filter(Boolean);
    const quotesFor = (k) => quotes.filter(q => reasonKey(q.reason, outcome) === k || (!q.reason && k === mainKey));
    let mainKey = reasonKey(raw.main_reason, outcome);
    if (!mainKey) { if (raw.main_reason) problems.push(`${dealName}: "${clip(raw.main_reason, 40)}" isn't on the list, filed as Other`); mainKey = 'other'; }
    const mainQuotes = quotesFor(mainKey);
    const secondary = [];
    for (const s of Array.isArray(raw.secondary) ? raw.secondary : raw.secondary ? [raw.secondary] : []) {
      const k = reasonKey(s, outcome);
      if (!k || k === mainKey || secondary.includes(k)) continue;
      if (!quotesFor(k).length) { problems.push(`${dealName}: ${list_[k]} had no quote, left out`); continue; }
      if (secondary.length < 2) secondary.push(k);
    }
    const crm = clip(raw.crm_reason ?? fact?.crm_reason, 300) || '';
    const named = (k, v) => ([mainKey, ...secondary].includes(k) ? clip(v, 80) || null : null);
    const competitor = named('competitor', raw.competitor);
    const feature = named('missing_feature', raw.missing_feature);
    const evidence = !!mainQuotes.length;
    if (!evidence) problems.push(`${dealName}: no quote for the main reason, filed as ${NO_EVIDENCE.toLowerCase()}`);
    const label = (k) => (k === 'competitor' && competitor ? `${list_[k]}: ${competitor}` : k === 'missing_feature' && feature ? `${list_[k]}: ${feature}` : list_[k]);
    const kept = evidence ? [...mainQuotes, ...secondary.flatMap(quotesFor)] : [];
    const amount = fact?.amount ?? (Number.isFinite(Number(raw.amount)) ? Number(raw.amount) : null);
    rows.push({
      name: dealName,
      won_lost: outcome === 'won' ? 'Won' : 'Lost',
      ...(amount != null && amount !== '' ? { amount: Number(amount) } : {}),
      main_reason: evidence ? label(mainKey) : NO_EVIDENCE,
      secondary: evidence ? secondary.map(label).join('; ') : '',
      competitor: competitor ?? '',
      crm_reason: crm,
      agrees_with_crm: evidence ? crmMatch(crm, raw.agrees_with_crm, list_[mainKey]) : (crm ? 'Differs' : 'No CRM reason'),
      confidence: evidence ? confidenceOf(mainQuotes) : 'Hunch',
      quotes: kept.length ? [...new Set(kept)].map(quoteLine).join('\n') : 'None found',
      ...(fact?.closed ? { closed_on: String(fact.closed).slice(0, 10) } : {}),
      // The deal itself (GET-1381): the key the living table matches on, and where to open it.
      ...(fact?.id ? { deal_id: String(fact.id) } : {}),
      ...(fact?.url ? { hubspot_url: fact.url } : {}),
      ...(fact?.evidence ? { evidence: fact.evidence } : {}),
    });
  }
  return { rows, problems };
}

// ── The report ──────────────────────────────────────────────────────────────

const num = (v) => { const n = Number(String(v ?? '').replace(/[^0-9.-]/g, '')); return Number.isFinite(n) ? n : 0; };
const themeOf = (r) => String(r.main_reason ?? '').split(':')[0].trim() || 'Other';

/**
 * The numbers the report stands on, counted in code. `rows`: Win/loss rows of this period;
 * `closed` / `closedBefore`: { won, lost, no_decision? } counts of deals closed this period and the one before;
 * `settings`: the workspace's Metrics settings (brain/METRICS.md). Pure.
 */
export function reportStats(rows = [], { closed = null, closedBefore = null, settings = null } = {}) {
  const won = rows.filter(r => /^won/i.test(r.won_lost));
  const lost = rows.filter(r => /^lost/i.test(r.won_lost));
  const themes = (list) => {
    const m = new Map();
    for (const r of list) {
      const t = themeOf(r);
      const e = m.get(t) ?? { theme: t, count: 0, amount: 0, proven: 0 };
      e.count++; e.amount += num(r.amount); if (r.confidence === 'Proven') e.proven++;
      m.set(t, e);
    }
    return [...m.values()].sort((a, b) => b.count - a.count || b.amount - a.amount);
  };
  const competitors = new Map();
  for (const r of rows) {
    const c = String(r.competitor ?? '').trim();
    if (!c) continue;
    const e = competitors.get(c) ?? { name: c, won: 0, lost: 0 };
    if (/^won/i.test(r.won_lost)) e.won++; else e.lost++;
    competitors.set(c, e);
  }
  // The registry's win rate (GET-1660): a period's counts may carry no_decision, which counts against.
  const rate = (c) => (c ? winRate(c, settings).value_pct : null);
  const thisPeriod = closed ?? { won: won.length, lost: lost.length };
  return {
    deals: rows.length,
    won: won.length, lost: lost.length,
    won_amount: won.reduce((a, r) => a + num(r.amount), 0),
    lost_amount: lost.reduce((a, r) => a + num(r.amount), 0),
    win_rate: rate(thisPeriod),
    win_rate_before: rate(closedBefore),
    why_win: themes(won), why_lose: themes(lost),
    competitors: [...competitors.values()].sort((a, b) => b.won + b.lost - (a.won + a.lost)),
    crm_differs: rows.filter(r => r.agrees_with_crm === 'Differs').length,
    crm_none: rows.filter(r => r.agrees_with_crm === 'No CRM reason').length,
    proven: rows.filter(r => r.confidence === 'Proven').length,
    hunch: rows.filter(r => r.confidence !== 'Proven').length,
    thin: rows.length < MIN_DEALS_FOR_PATTERNS,
    // Deals the CRM shows as closed this period, rows or not (null when not counted): 0 means nothing
    // was marked won or lost, which the report says plainly instead of reading open deals (GET-1379).
    closed_deals: closed ? closed.won + closed.lost : null,
  };
}

/** The numbers as text the report writer reads. Pure. */
export function statsText(stats) {
  const t = (list) => list.map(x => `- ${x.theme}: ${x.count} deal${x.count === 1 ? '' : 's'}, ${x.amount} in amount, ${x.proven} proven`).join('\n') || '- none';
  return [
    `Deals with a reason row: ${stats.deals} (${stats.won} won, ${stats.lost} lost).`,
    `Won amount: ${stats.won_amount}. Lost amount: ${stats.lost_amount}.`,
    `Win rate this period: ${stats.win_rate ?? 'unknown'}%. Last period: ${stats.win_rate_before ?? 'unknown'}%.`,
    `CRM reason differs from the evidence: ${stats.crm_differs}. No CRM reason: ${stats.crm_none}.`,
    `Proven: ${stats.proven}. Hunch: ${stats.hunch}.`,
    'Why won, by theme:', t(stats.why_win),
    'Why lost, by theme:', t(stats.why_lose),
    'Competitors:', stats.competitors.map(c => `- ${c.name}: lost ${c.lost}, won ${c.won}`).join('\n') || '- none',
  ].join('\n');
}

/** A Win/loss row as one line of material for the report. Pure. */
export function rowText(r) {
  return [`${r.name}: ${r.won_lost}${r.amount != null && r.amount !== '' ? `, ${r.amount}` : ''}${r.closed_on ? `, closed ${r.closed_on}` : ''}`,
    `Main reason: ${r.main_reason}${r.secondary ? `. Secondary: ${r.secondary}` : ''}${r.competitor ? `. Competitor: ${r.competitor}` : ''}`,
    `CRM reason: ${r.crm_reason || 'none'} (${r.agrees_with_crm}). Confidence: ${r.confidence}.`,
    `Quotes: ${r.quotes}`].join('\n');
}

/** What to tell the user when no deal is marked won or lost: plain, with the fix. */
export const NO_CLOSED_DEALS = (period = 'this period') =>
  `No deals were closed ${period}: none is marked won or lost in your CRM, so there is nothing to explain yet. `
  + 'This report never reads open deals instead. Mark the deals that ended as won or lost (in HubSpot, set the stage to Closed won or Closed lost), then run it again.';

/**
 * The page for fewer than MIN_DEALS_FOR_PATTERNS deals: the facts, no patterns. No closed deal at all
 * says so plainly and asks the user to mark deals won or lost (GET-1379). Pure.
 */
export function thinReport(stats, period = 'this period') {
  const body = stats.deals
    ? `Only ${stats.deals} closed deal${stats.deals === 1 ? '' : 's'} with a reason ${period} (${stats.won} won, ${stats.lost} lost). That is too few to call anything a pattern, so this report names none. Each deal's reason is in the Win/loss table.`
    : stats.closed_deals
      ? `${stats.closed_deals} deal${stats.closed_deals === 1 ? '' : 's'} closed ${period}, but none has a reason row yet. Run the workflow again to read ${stats.closed_deals === 1 ? 'it' : 'them'}.`
      : NO_CLOSED_DEALS(period);
  return { headline: stats.deals || stats.closed_deals ? null : 'No closed deals yet', sections: [{ label: 'Summary', body }] };
}

/** The report's answer as page sections, from its "## " headings. Prose with none is one Summary. Pure. */
export function parseReportAnswer(text) {
  const raw = String(text ?? '').replace(/—/g, ',').trim();
  if (!raw) return { headline: null, sections: [] };
  const sections = [];
  let cur = null;
  for (const line of raw.split('\n')) {
    const h = line.match(/^#{1,3}\s+(.+?)\s*$/);
    if (h) { cur = { label: h[1].replace(/[:*]+$/g, '').trim(), body: '' }; sections.push(cur); continue; }
    if (!cur) { cur = { label: 'Summary', body: '' }; sections.push(cur); }
    cur.body += `${line}\n`;
  }
  return { headline: null, sections: sections.map(s => ({ label: s.label, body: s.body.trim() })).filter(s => s.body) };
}

const firstSentence = (text) => {
  const t = String(text ?? '').replace(/^[>#*\-\s]+/, '').replace(/\s+/g, ' ').trim();
  const m = /^(.{12,220}?[.!?])(\s|$)/.exec(t);
  return m ? m[1] : (t.length && t.length <= 220 ? t : null);
};

/**
 * The report page in the artifact layout (GET-1382): the summary's first sentence as the headline, and
 * the numbers counted in code as stat tiles above the sections (win rate, won, lost, money). The model's
 * sections stay as written. A report with no deals is returned as it is. Pure.
 */
export function winLossPage(page, stats) {
  if (!page || !stats?.deals) return page;
  const sections = (page.sections ?? []).filter((s) => s.label !== 'The numbers');
  const summary = sections.find((s) => /^summary$/i.test(s.label)) ?? sections[0];
  const headline = page.headline ?? firstSentence(summary?.body);
  const tone = stats.win_rate != null && stats.win_rate_before != null
    ? (stats.win_rate > stats.win_rate_before ? 'good' : stats.win_rate < stats.win_rate_before ? 'bad' : null) : null;
  const items = [
    { label: 'Win rate', ...(stats.win_rate == null ? { text: 'n/a' } : { value: stats.win_rate, unit: 'pct' }),
      note: stats.win_rate_before != null ? `${stats.win_rate_before}% last period` : null, tone },
    { label: 'Won', value: stats.won, note: stats.won_amount ? `${Math.round(stats.won_amount).toLocaleString('en-US')} in amount` : null },
    { label: 'Lost', value: stats.lost, note: stats.lost_amount ? `${Math.round(stats.lost_amount).toLocaleString('en-US')} in amount` : null },
    { label: 'Won amount', value: Math.round(stats.won_amount ?? 0), unit: 'usd', note: stats.lost_amount ? `${Math.round(stats.lost_amount).toLocaleString('en-US')} lost` : null },
  ];
  return { ...page, headline, sections: [{ label: 'The numbers', blocks: [{ type: 'metrics', items }] }, ...sections] };
}

/** "Q3 2026" for a date. Pure. */
export function quarterOf(iso) {
  const d = new Date(iso);
  return `Q${Math.floor(d.getUTCMonth() / 3) + 1} ${d.getUTCFullYear()}`;
}
