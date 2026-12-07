// The GTM Brain's update loop (GET-1400, PR 3): customer memory in, SUGGESTED UPDATES out.
//
// What buyers say on calls and in emails turns into proposals for the brain, never into silent
// edits: a new competitor named on calls, an existing one's mentions and what buyers say about it; a
// new or rising objection and the answer our side gave; a buyer whose title matches a persona
// describing their problems; buyers describing what's shifting in their market; and, from closed
// deals, ICP signals the ICP text does not say yet.
//
// ONLY SHARED, BUYER-SIDE EVIDENCE. The brain is company wide, so it is built from what every member
// may read (the team reader, workflowReader.mjs) and only from business conversations
// (memoryVisibility.isBusinessFact) with prospects or customers (objections.buyerVerdict). A private,
// personal, internal or partner conversation never feeds it. Quotes follow the quote rule (about 25
// words, with a source label).
//
// NO SPAM. Each kind has a threshold (a new competitor needs two accounts, or one explicit
// comparison); a proposal is checked against the brain (an item already saying it is no proposal)
// and against what was dismissed in the last 30 days (no new evidence, no new proposal). One open
// proposal per item: a newer one merges into it.
//
// SUGGESTED DIFFS TO FILES (GET-1410). Each proposal names a brain file (a competitor's, an
// objection's, a persona's, MARKET.md, icp/core.md) and what changes in it: a count, a line with its
// source and date, a new file. Links are the relationships: a competitor's file links the objections
// raised on the same calls and the personas of the buyers who named it; an objection's file links the
// personas who raise it; a pillar's file links the products file whose capability answers it (relatedLinks).
//
// The pure builders take what the loader read, so they are tested without a database.

import { brainSegments } from './read.mjs';
import { itemKey, cleanEvidence } from './sections.mjs';
import { propose, decideProposal, listProposals, listFiles, itemsOf, prepareBrain } from './files.mjs';
import { targetOf, capabilitiesOf } from './markdown.mjs';
import { isBusinessFact, shortQuote, quoteLabel } from '../privacy/memoryVisibility.mjs';
import { buyerVerdict, buyerContext, companiesOf, loadObjectionPoints, groupObjections, objectionPeriod } from '../services/objections.mjs';
import { asWorkflowReader, workflowReadRules } from '../services/workflowReader.mjs';
import { isBrandName, nameKey } from '../context/selfPages.mjs';
import { computeIcpModel } from '../services/icpModel.mjs';
import { icpCriteria, icpCallText, ICP_MIN_DEALS } from './icpCriteria.mjs';
import { readDeals, dealProposals } from './learnDeals.mjs';
import { readLeadVerdicts, leadRulePrompt, parseLeadRules, leadProposals, LEAD_RULES, LEAD_SECTION } from './learnLeads.mjs';
import { splitSections, joinSections } from './markdown.mjs';
import { brainIcpText } from '../services/dataSteps.mjs';
import { createMessage, messageText } from '../llm/modelDoor.mjs';
import { matchEntry, candidateEntry, findMatch, judgeFor, phrasingLine, phraseOf } from './match.mjs';
import { sameClaim } from './markdown.mjs';

const DAY = 86_400_000;

/**
 * Written, not suggested (GET-1477): what buyers said about objections and competitors on calls goes
 * into those files on its own, a version by Root in the changelog. Personas, MARKET.md, the ICP
 * and the value prop stay suggestions: they are the team's call.
 */
export const LOGGED_SECTIONS = new Set(['objections', 'competitors']);
export const LOGGED_NOTE = 'From your calls';
/** Is this proposal one the loop writes itself? Pure. */
export const isLogged = (p) => LOGGED_SECTIONS.has(p?.section) && (p?.origin ?? 'memory') === 'memory' && !p?.fields?.merge;
const loggedNote = (reason) => { const r = String(reason ?? '').trim().slice(0, 160); return r ? `${LOGGED_NOTE}: ${r}` : LOGGED_NOTE; };

/** Write the open objection and competitor suggestions from calls. -> number written */
export async function writeLogged(db, ws) {
  const open = await listProposals(db, ws, { status: 'proposed', limit: 500 }).catch(() => []);
  let n = 0;
  for (const p of open.filter(isLogged)) {
    try { await decideProposal(db, ws, p.id, 'accept', { kind: 'system', userId: null }, { note: loggedNote(p.reason) }); n++; }
    catch (e) { console.warn(`[brain-learn] ${ws} could not write ${p.path}: ${e?.message ?? e}`); }
  }
  return n;
}

const WORD = /[a-z0-9][a-z0-9'-]{2,}/g;
const STOP = new Set(['the', 'and', 'for', 'with', 'that', 'this', 'they', 'their', 'our', 'are', 'was', 'have', 'has', 'not', 'but', 'too', 'very', 'about', 'from', 'what', 'when', 'will', 'would', 'want', 'wants', 'need', 'needs']);
const words = (t) => new Set((String(t ?? '').toLowerCase().match(WORD) ?? []).filter(w => !STOP.has(w)));
/** How much of a's words b has (0..1). Pure. */
export function overlap(a, b) {
  const x = words(a), y = words(b);
  if (!x.size) return 0;
  return [...x].filter(w => y.has(w)).length / x.size;
}
const clip = (s, n) => { const t = String(s ?? '').replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };
const plural = (n, one) => `${n} ${one}${n === 1 ? '' : 's'}`;
const criteria = (n) => `${n} ${n === 1 ? 'criterion' : 'criteria'}`;
const EXPLICIT = /\b(vs\.?|versus|compared?|comparing|instead of|alternative|switch(ed|ing)? (from|to)|cheaper than|better than|also looking at|evaluating|replace|replacing)\b/i;
const SHIFT = /\b(market|everyone|industry|trend|shift|shifting|moving (to|away)|budgets?|no longer|these days|this year|next year|consolidat|cutting|freeze|spend)\b/i;

/** A memory fact as the loop reads it: what, who, where, the quote by the quote rule. Pure. */
export function memoryFact(row) {
  const v = row?.value ?? {};
  const m = v.metadata ?? {};
  return {
    id: row.id, entity_id: row.entity_id ?? null, category: String(v.category ?? '').toLowerCase(), label: clip(v.label, 160) || null,
    text: clip(v.content ?? v.label, 400), entity: m.entity ?? null, quote: m.quote ?? null, speaker: m.speaker ?? null,
    source_ref: m.source_ref ?? null, said_at: row.valid_from ?? row.computed_at ?? null, frame_type: m.frame_type ?? null,
    side: m.side ?? (m.kind === 'ours' ? 'ours' : null), voiced_by: m.voiced_by_contact_id ?? null, metadata: m,
  };
}

/**
 * An objection the brain may learn from: raised while selling. On a call with an existing customer
 * (frame customer) the same words are feedback on our product ("the logo looks small on mobile"),
 * not a reason a buyer holds back, so they stay on the account and stay out of objections (GET-1815). Pure.
 */
export const isSalesObjection = (f) => (f?.category === 'objection' || f?.category === 'objections') && f?.frame_type !== 'customer';

/** The evidence quote of a fact: short, labelled, with its account. Pure. */
const quoteOf = (f, account = null) => {
  const text = shortQuote(f.quote);
  return text ? { text, label: quoteLabel({ speaker: f.speaker, metadata: f.metadata, said_at: f.said_at }), account, ref: f.source_ref, at: f.said_at } : null;
};
const best = (facts, n, accountOf) => facts.filter(f => f.quote).sort((a, b) => String(b.said_at).localeCompare(String(a.said_at))).slice(0, n).map(f => quoteOf(f, accountOf(f))).filter(Boolean);

// ── Competitors ─────────────────────────────────────────────────────────────

/**
 * Competitor proposals. `mentions`: [{ name, ref, account, at, quote?, speaker?, metadata?, explicit }],
 * shared buyer-side only. `items`: the Competitors section's items, any status (an archived one, or a
 * page marked no competitor, is never proposed again). `own`: our own names. Pure.
 */
export function competitorProposals({ mentions = [], items = [], own = [], now = Date.now() } = {}) {
  const ownKeys = new Set(own.map(nameKey).filter(Boolean));
  const byKey = new Map();
  for (const m of mentions) {
    const name = String(m.name ?? '').replace(/\s*\(.*?\)\s*/g, ' ').trim();
    const k = nameKey(name);
    if (!k || !isBrandName(name) || ownKeys.has(k)) continue;
    const g = byKey.get(k) ?? { name, key: k, refs: new Set(), accounts: new Set(), explicit: false, last: null, facts: [], aliases: new Set() };
    if (m.alias && nameKey(m.alias) !== k) g.aliases.add(String(m.alias).trim());
    if (m.ref) g.refs.add(m.ref);
    if (m.account) g.accounts.add(m.account);
    if (m.explicit) g.explicit = true;
    if (!g.last || String(m.at ?? '') > g.last) g.last = m.at ?? g.last;
    g.facts.push(m);
    byKey.set(k, g);
  }
  const itemOf = (k) => items.find(i => nameKey(i.title) === k || i.key === itemKey(k));
  const out = [];
  for (const g of byKey.values()) {
    const calls = g.refs.size || g.facts.length;
    const item = itemOf(g.key);
    const quotes = g.facts.filter(f => f.quote).sort((a, b) => String(b.at).localeCompare(String(a.at))).slice(0, 3)
      .map(f => ({ text: shortQuote(f.quote), label: quoteLabel({ speaker: f.speaker, metadata: f.metadata ?? { source_ref: f.ref }, said_at: f.at }), account: f.account ?? null, ref: f.ref ?? null, at: f.at ?? null }));
    const evidence = cleanEvidence({ quotes, accounts: [...g.accounts], counts: { mentions: g.facts.length, calls, accounts: g.accounts.size } });
    const lastSeen = g.last ? String(g.last).slice(0, 10) : null;
    if (item) {
      if (item.status !== 'live') continue;   // removed, or no competitor: stays so
      const had = Number(item.fields?.mentions ?? 0);
      // Another name buyers use for it (GET-1429): "HubSpot CRM" for HubSpot, under "Also called".
      const known = [item.title, ...(item.fields?.aliases ?? [])].map(nameKey);
      const aliases = [...(g.aliases ?? [])].filter(a => !known.includes(nameKey(a)));
      if (g.facts.length < had + 2 && !aliases.length) continue;   // nothing much new since the brain last counted
      out.push({ section: 'competitors', title: item.title, item_id: item.id, path: item.path ?? null,
        fields: { ...(g.facts.length >= had + 2 ? { mentions: g.facts.length } : {}), ...(lastSeen ? { last_seen: lastSeen } : {}), ...(aliases.length ? { aliases } : {}) }, evidence,
        reason: g.facts.length >= had + 2 ? `Named ${plural(g.facts.length - had, 'more time')}, ${plural(g.accounts.size, 'account')} in all${aliases.length ? `, also as ${aliases.join(', ')}` : ''}` : `Also called ${aliases.join(', ')}` });
      continue;
    }
    if (g.accounts.size < 2 && !g.explicit) continue;   // one account in passing is not a competitor yet
    out.push({ section: 'competitors', title: g.name, body: `# ${g.name}\n\nNamed by buyers on ${plural(calls, 'conversation')}${g.accounts.size ? ` at ${plural(g.accounts.size, 'account')}` : ''}.`,
      fields: { mentions: g.facts.length, ...(lastSeen ? { last_seen: lastSeen } : {}) }, evidence,
      reason: `New competitor: named in ${plural(calls, 'conversation')}${g.accounts.size ? ` (${[...g.accounts].slice(0, 3).join(', ')})` : ''}` });
  }
  return out;
}

// ── Objections ──────────────────────────────────────────────────────────────

const TREND_RANK = { rising: 3, new: 2, steady: 1, falling: 0 };
/**
 * The board's groups, the ones that are the same objection combined (GET-1429): every group that
 * resolves to one brain file adds up into one ({ ...group, item, names: every title it was raised
 * as, quotesBy: title -> quotes }); the others stay as they are. Pure.
 */
export function combineGroups(groups = [], itemFor = () => null) {
  const out = [];
  const byPath = new Map();
  for (const g of groups) {
    if (!g?.objection || g.objection === 'Other') continue;
    const item = itemFor(g.objection);
    const q = new Map([[g.objection, g.quotes ?? []]]);
    if (!item) { out.push({ ...g, item: null, names: [g.objection], quotesBy: q }); continue; }
    const k = item.path ?? item.id ?? item.title;
    const have = byPath.get(k);
    if (!have) { const c = { ...g, item, names: [g.objection], quotesBy: q }; byPath.set(k, c); out.push(c); continue; }
    have.said = (have.said ?? 0) + (g.said ?? 0);
    have.accounts = (have.accounts ?? 0) + (g.accounts ?? 0);
    have.quotes = [...(have.quotes ?? []), ...(g.quotes ?? [])].sort((a, b) => String(b.said_at ?? '').localeCompare(String(a.said_at ?? ''))).slice(0, 4);
    if ((TREND_RANK[g.trend] ?? -1) > (TREND_RANK[have.trend] ?? -1)) have.trend = g.trend;
    have.sample ??= g.sample;
    have.names.push(g.objection);
    have.quotesBy.set(g.objection, g.quotes ?? []);
  }
  return out;
}

/**
 * Objection proposals from the board's groups (groupObjections: objection, said, accounts, trend,
 * quotes). `replies`: Map objection -> what our side answered (a fact), `won`: the objections raised at
 * accounts that went on to win. A new one needs two accounts; an existing one is updated when it is
 * raised clearly more, starts rising, or gets its first answer. Pure.
 */
export function objectionProposals({ groups = [], items = [], replies = new Map(), won = new Set(), matchOf = () => null } = {}) {
  const out = [];
  const itemFor = (t) => items.find(i => i.key === itemKey(t) || overlap(t, i.title) >= 0.5 || overlap(i.title, t) >= 0.5) ?? matchOf(t) ?? null;
  for (const g of combineGroups(groups, itemFor)) {
    if (!g.objection || g.objection === 'Other') continue;
    const item = g.item ?? null;
    const reply = g.names.map(n => replies.get(n)).find(Boolean) ?? null;
    const quotes = (g.quotes ?? []).map(q => ({ text: shortQuote(q.text), label: quoteLabel({ speaker: q.who, metadata: { source_ref: q.ref }, said_at: q.said_at }), account: q.account ?? null, ref: q.ref ?? null, at: q.said_at ?? null }));
    const evidence = cleanEvidence({ quotes, counts: { mentions: g.said, accounts: g.accounts }, note: g.sample ?? null });
    const status = reply ? (g.names.some(n => won.has(n)) ? 'proven' : 'hunch') : null;
    if (item) {
      if (item.status !== 'live') continue;
      const had = Number(item.fields?.raised ?? 0);
      const fields = {};
      // The other ways buyers put it (GET-1429): each new one a line under "What they say".
      const have = [item.title, ...(item.fields?.phrasings ?? [])].map(phraseOf);
      const said = g.names.filter(n => n !== item.title && !have.some(h => h.toLowerCase() === n.toLowerCase() || (sameClaim(h, n) && sameClaim(n, h))))
        .map(n => phrasingLine({ title: n, evidence: { quotes: (g.quotesBy?.get(n) ?? []).slice(0, 1) } }))
        .filter(l => !have.some(h => sameClaim(phraseOf(l), h) && sameClaim(h, phraseOf(l))));
      if (said.length) fields.phrasings = said;
      if (g.said >= had + 2) fields.raised = g.said;
      if (g.trend === 'rising' && item.fields?.trend !== 'rising') fields.trend = 'rising';
      if (reply && !item.fields?.response) { fields.response = clip(reply, 400); fields.status = status; }
      if (!Object.keys(fields).length) continue;
      out.push({ section: 'objections', title: item.title, item_id: item.id, path: item.path ?? null, fields: { ...fields, ...(fields.raised || fields.trend ? { raised: g.said, trend: g.trend } : {}) }, evidence,
        reason: fields.response ? `An answer our side gave${status === 'proven' ? ', at accounts that went on to win' : ''}` : fields.phrasings && !fields.raised && !fields.trend ? `Buyers also put it as: ${g.names.filter(n => n !== item.title).join('; ')}` : g.trend === 'rising' ? `Rising: raised ${plural(g.said, 'time')} at ${plural(g.accounts, 'account')}` : `Raised ${plural(g.said, 'time')} at ${plural(g.accounts, 'account')}` });
      continue;
    }
    if (g.accounts < 2) continue;
    out.push({ section: 'objections', title: g.objection, body: g.sample ?? '', fields: { raised: g.said, trend: g.trend, ...(reply ? { response: clip(reply, 400), status } : {}) }, evidence,
      reason: `${g.trend === 'new' ? 'New objection' : g.trend === 'rising' ? 'Rising objection' : 'Objection'}: raised ${plural(g.said, 'time')} at ${plural(g.accounts, 'account')}` });
  }
  return out;
}

// ── Personas ────────────────────────────────────────────────────────────────

/** The persona a job title matches, or null: a title the persona lists, else the persona's own words. Pure. */
export function personaFor(title, personas = []) {
  const t = String(title ?? '').toLowerCase();
  if (!t.trim()) return null;
  for (const p of personas) if ((p.fields?.titles ?? []).some(x => x && t.includes(String(x).toLowerCase()))) return p;
  for (const p of personas) {
    const w = [...words(p.title)].filter(x => x.length > 3 && !['leader', 'manager', 'head', 'lead'].includes(x));
    if (w.length && w.some(x => t.includes(x))) return p;
  }
  return null;
}

/**
 * Persona proposals: a buyer whose title matches a persona describing a problem (pain) or what they are
 * there to do (goal), that the persona does not say yet. Two such facts per persona at least. Pure.
 */
export function personaProposals({ facts = [], personas = [], titleOf = () => null, accountOf = () => null } = {}) {
  const by = new Map();
  for (const f of facts) {
    if (!['pain', 'goal'].includes(f.category)) continue;
    const p = personaFor(titleOf(f.voiced_by ?? f.entity_id), personas);
    if (!p || p.status !== 'live') continue;
    const field = f.category === 'pain' ? 'problems' : 'responsibilities';
    const have = p.fields?.[field] ?? [];
    const text = f.label || f.text;
    if (!text || have.some(h => overlap(text, h) >= 0.5 || overlap(h, text) >= 0.6)) continue;
    const g = by.get(p.id) ?? { p, facts: [] };
    g.facts.push({ ...f, field, add: text });
    by.set(p.id, g);
  }
  const out = [];
  for (const { p, facts: fs } of by.values()) {
    if (fs.length < 2) continue;
    const add = (field) => { const seen = []; for (const f of fs.filter(x => x.field === field)) if (!seen.some(s => overlap(f.add, s) >= 0.5)) seen.push(f.add); return seen.slice(0, 3); };
    const problems = add('problems'), resp = add('responsibilities');
    const fields = {};
    if (problems.length) fields.problems = [...(p.fields?.problems ?? []), ...problems];
    if (resp.length) fields.responsibilities = [...(p.fields?.responsibilities ?? []), ...resp];
    const said = best(fs, 2, accountOf);
    if (said.length) fields.words = [...(p.fields?.words ?? []), ...said.map(q => q.text)].slice(-12);
    const people = new Set(fs.map(f => f.voiced_by ?? f.entity_id));
    out.push({ section: 'personas', title: p.title, item_id: p.id, path: p.path ?? null, fields, evidence: cleanEvidence({ quotes: said, counts: { mentions: fs.length, accounts: new Set(fs.map(accountOf).filter(Boolean)).size } }),
      reason: `${plural(people.size, 'buyer')} with a ${p.title} title described ${[problems.length ? plural(problems.length, 'new problem') : null, resp.length ? 'what they do' : null].filter(Boolean).join(' and ')}` });
  }
  return out;
}

// ── Market ──────────────────────────────────────────────────────────────────

/** "What's shifting" proposals: buyers at two accounts or more describing market shifts or budgets. Pure. */
export function marketProposals({ facts = [], overview = null, accountOf = () => null } = {}) {
  const shift = facts.filter(f => (f.category === 'budget' || SHIFT.test(`${f.label ?? ''} ${f.text ?? ''}`)) && ['budget', 'general', 'status_quo', 'pain', 'goal'].includes(f.category));
  const have = overview?.fields?.shifting ?? [];
  const fresh = [];
  for (const f of shift) {
    const t = f.label || f.text;
    if (!t || have.some(h => overlap(t, h) >= 0.5) || fresh.some(x => overlap(t, x.add) >= 0.5)) continue;
    fresh.push({ ...f, add: t });
  }
  const accounts = new Set(fresh.map(accountOf).filter(Boolean));
  if (accounts.size < 2) return [];
  return [{ section: 'market', title: 'Overview', ...(overview ? { item_id: overview.id, path: overview.path ?? null } : { body: '' }),
    fields: { shifting: [...have, ...fresh.slice(0, 4).map(f => f.add)] },
    evidence: cleanEvidence({ quotes: best(fresh, 3, accountOf), accounts: [...accounts], counts: { mentions: fresh.length, accounts: accounts.size } }),
    reason: `Buyers at ${plural(accounts.size, 'account')} described what's shifting` }];
}

// ── ICP ─────────────────────────────────────────────────────────────────────

/** The section the loop keeps in the ICP; an older loop wrote "From closed deals". */
export const ICP_EVIDENCE_HEADING = 'What closed deals say';
const OLD_EVIDENCE = /\n+## (?:What closed deals say|From closed deals)\n[\s\S]*?(?=\n## |\n<!-- root:icp start -->|$)/g;

/**
 * An ICP proposal from what closed deals say about each criterion (icpCriteria.mjs, GET-1680), one
 * change per criterion: raise or lower its weight, drop it, add it, or make it a hard disqualifier,
 * each line with its evidence (won of decided deals, win rate, share of won revenue). Then the
 * criteria confirmed as they are. One section of the ICP that each proposal replaces. Nothing to
 * change, nothing proposed. Pure.
 * `signals`: computeIcpModel's signals, `outcomes`: { won, lost }, `wonUsd`: all won revenue.
 */
export function icpProposals({ icp = null, signals = [], outcomes = { won: 0, lost: 0 }, wonUsd = null } = {}) {
  if (!icp?.body) return [];
  const decided = (outcomes.won ?? 0) + (outcomes.lost ?? 0);
  if (decided < ICP_MIN_DEALS) return [];
  const rows = icpCriteria(signals, { inText: (label) => overlap(label, icp.body) >= 0.6, totalWonUsd: wonUsd });
  const GROUPS = [
    ['raise_weight', 'Raise the weight'], ['lower_weight', 'Lower the weight'], ['drop', 'Drop'], ['add', 'Add'],
    ['disqualifier', 'Make it a hard disqualifier'],
  ];
  const groupOf = (r) => (r.change === 'add_disqualifier' || r.change === 'make_disqualifier' ? 'disqualifier' : r.change);
  const changes = GROUPS.map(([key, heading]) => [key, heading, rows.filter(r => groupOf(r) === key).slice(0, 5)]).filter(([, , xs]) => xs.length);
  if (!changes.length) return [];
  const confirmed = rows.filter(r => r.verdict === 'confirmed' && r.change === 'keep').slice(0, 5);
  const evidence = (r) => [r.win_rate_pct != null ? `${r.win_rate_pct}% win rate` : null, r.won_revenue_share_pct != null ? `${r.won_revenue_share_pct}% of won revenue` : null].filter(Boolean).join(', ');
  const line = (r) => `- **${r.label}** (${icpCallText(r.call)}): won ${r.won} of ${plural(r.deals, 'decided deal')}${evidence(r) ? ` (${evidence(r)})` : ''}. ${r.why}`;
  const parts = changes.map(([, heading, xs]) => `### ${heading}\n\n${xs.map(line).join('\n')}`);
  if (confirmed.length) parts.push(`### Confirmed\n\n${confirmed.map(line).join('\n')}`);
  const section = `## ${ICP_EVIDENCE_HEADING}\n\nFrom ${plural(decided, 'closed deal')}, judged one criterion at a time. Change the criteria above to match, then remove this section.\n\n${parts.join('\n\n')}`;
  const kept = icp.body.replace(OLD_EVIDENCE, '').trim();
  const marker = kept.indexOf('<!-- root:icp start -->');
  const body = marker >= 0 ? `${kept.slice(0, marker).trim()}\n\n${section}\n\n${kept.slice(marker)}` : `${kept}\n\n${section}`;
  const n = (key) => changes.find(([k]) => k === key)?.[2].length ?? 0;
  const what = [
    n('raise_weight') ? `raise ${plural(n('raise_weight'), 'weight')}` : null,
    n('lower_weight') ? `lower ${plural(n('lower_weight'), 'weight')}` : null,
    n('drop') ? `drop ${criteria(n('drop'))}` : null,
    n('add') ? `add ${criteria(n('add'))}` : null,
    n('disqualifier') ? plural(n('disqualifier'), 'hard disqualifier') : null,
  ].filter(Boolean).join(', ');
  return [{ section: 'market', title: 'Ideal customer profile', item_id: icp.id, path: icp.path ?? null, body,
    evidence: cleanEvidence({ counts: { won: outcomes.won ?? 0, lost: outcomes.lost ?? 0 }, note: 'From the ICP model trained on closed deals, one criterion at a time' }),
    reason: `${what[0].toUpperCase()}${what.slice(1)}, from ${plural(decided, 'closed deal')}` }];
}

/** The brain file a proposal lands in. Pure. */
export const proposalPath = (p) => p.path ?? targetOf({ section: p.section, title: p.title }).path ?? null;

/** Was a suggestion for the same file dismissed lately with as much evidence? Then it is not suggested again. Pure. */
export function dismissedLately(p, dismissed = [], { now = Date.now(), days = 30 } = {}) {
  const path = proposalPath(p);
  const weight = (e) => Math.max(e?.counts?.mentions ?? 0, e?.counts?.calls ?? 0, e?.counts?.accounts ?? 0, e?.counts?.deals ?? 0, (e?.counts?.won ?? 0) + (e?.counts?.lost ?? 0), e?.quotes?.length ?? 0);
  return dismissed.some(d => (d.path ?? d.key) === path
    && now - Date.parse(d.decided_at ?? d.updated_at ?? 0) < days * DAY && weight(cleanEvidence(p.evidence)) <= weight(d.evidence));
}

/**
 * The links between files the evidence shows. `mentions` (competitor -> facts naming it), the
 * objection facts with their theme, `personaOf(fact)` (the persona item of who said it): a competitor
 * links the objections raised on the same calls and the personas who named it; an objection links the
 * personas who raised it. `capabilities` (capabilitiesOf the products files, GET-1592): a pillar links the
 * products file of each capability whose Solves names it (by path, or by title before the pillar has a file).
 * Each proposal gets `links: [{ path, label }]`. Pure.
 */
export function relatedLinks(proposals, { mentions = [], objFacts = [], themeOf = new Map(), personaOf = () => null, capabilities = [] } = {}) {
  const pathOf = (section, title) => proposals.find(p => p.section === section && overlap(title, p.title) >= 0.5)?.path ?? proposalPath({ section, title });
  for (const p of proposals) {
    const links = new Map();
    const add = (path, label) => { if (path && path !== proposalPath(p) && !links.has(path)) links.set(path, { path, label }); };
    if (p.section === 'competitors') {
      const named = mentions.filter(m => overlap(m.name, p.title) >= 0.5 || overlap(p.title, m.name) >= 0.5);
      const refs = new Set(named.map(m => m.ref).filter(Boolean));
      for (const f of objFacts) if (f.source_ref && refs.has(f.source_ref)) { const t = themeOf.get(f.id); if (t && t !== 'Other') add(pathOf('objections', t), t); }
      for (const m of named) { const per = personaOf(m); if (per) add(per.path ?? proposalPath({ section: 'personas', title: per.title }), per.title); }
    }
    if (p.section === 'objections') {
      for (const f of objFacts) {
        if (themeOf.get(f.id) == null || overlap(themeOf.get(f.id), p.title) < 0.5) continue;
        const per = personaOf(f);
        if (per) add(per.path ?? proposalPath({ section: 'personas', title: per.title }), per.title);
      }
    }
    if (p.section === 'pillars') {
      const mine = proposalPath(p);
      const names = (label) => overlap(label, p.title) >= 0.5 && overlap(p.title, label) >= 0.5;
      for (const c of capabilities) if ((c.solves ?? []).some(s => (s.path && s.path === mine) || names(s.label))) add(c.path, c.title);
    }
    if (links.size) p.links = [...links.values()].slice(0, 12);
  }
  return proposals;
}

// ── The loader ──────────────────────────────────────────────────────────────

const CATEGORIES = ['competitor', 'objection', 'objections', 'pain', 'goal', 'budget', 'general', 'status_quo', 'our_reply'];

/**
 * The facts the brain may learn from: shared (team reader), business, said by a buyer, and our side's
 * apart. `categories` and `columns` let a caller read its own set under the same rules; `verdict` replaces buyerVerdict in tests. `oursByConversation`: our side's lines
 * carry no conversation class or frame of their own (ourSide.mjs ourSideMetadata), so they are kept when
 * the same conversation (source_ref) gave a shared buyer fact: the conversation was business, with a buyer.
 */
export async function sharedBuyerFacts(db, ws, { from, limit = 4000, categories = CATEGORIES, columns = '', verdict = buyerVerdict, oursByConversation = false }) {
  const rules = await workflowReadRules(db, ws);
  const rows = [];
  for (let at = 0; at < limit; at += 1000) {
    const { data, error } = await db.from('claims').select(`id, entity_id, value, valid_from, computed_at${columns ? `, ${columns}` : ''}`).eq('workspace_id', ws).like('property', 'note.%')
      .is('invalid_at', null).in('value->>category', categories).gte('computed_at', from).order('computed_at', { ascending: false }).order('id').range(at, at + 999);
    if (error) throw new Error(error.message);
    rows.push(...(data ?? []));
    if ((data ?? []).length < 1000) break;
  }
  const read = rows.filter(r => !(Date.parse(r.computed_at) < Date.parse(from)))
    .map(r => (columns ? { ...memoryFact(r), row: r } : memoryFact(r))).filter(f => !rules || rules.factOk(f.entity_id, f.metadata));
  const isOurs = (f) => f.category === 'our_reply' || f.side === 'ours';
  const facts = read.filter(f => isBusinessFact(f.metadata));
  const pending = oursByConversation ? read.filter(f => isOurs(f) && !isBusinessFact(f.metadata) && f.source_ref && f.metadata?.visibility !== 'personal' && !f.metadata?.between_us) : [];
  const ctx = await buyerContext(db, ws, facts);
  const buyer = [], ours = [];
  for (const f of facts) {
    if (f.category === 'our_reply' || f.side === 'ours') { ours.push(f); continue; }
    const v = verdict(f, { ...ctx, conv: ctx.convOf.get(f.source_ref) ?? null, call: ctx.callOf.get(f.source_ref) ?? null });
    if (v === true || (v === null && /^(sale|customer)/.test(String(f.frame_type ?? '')))) buyer.push(f);
  }
  if (pending.length) { const convs = new Set(buyer.map(f => f.source_ref).filter(Boolean)); ours.push(...pending.filter(f => convs.has(f.source_ref))); }
  return { buyer, ours };
}

/**
 * Read shared buyer evidence and closed deals, and write the proposals. `icpModel(db, ws)` -> { signals }
 * is the learned ICP model: core's (services/icpModel.mjs) unless the caller hands another, so the
 * worker's daily run suggests ICP changes too (GET-1414); `false` turns it off. `deals: false` leaves
 * the closed deals out. -> { proposed, merged, by }
 */
/** The ICP with the lead-feedback section taken out (GET-1519). That section is replaced on every
 *  pass, so it must not count as "already said": a rule it holds would be filtered out, and the
 *  replacement would quietly delete it. Pure. */
export function icpWithoutLeadSection(text) {
  const parts = splitSections(String(text ?? ''));
  parts.sections = parts.sections.filter((x) => x.heading.trim().toLowerCase() !== LEAD_SECTION.toLowerCase());
  return joinSections(parts);
}

/**
 * Thumbs on Play leads in, one suggested change to the ICP out (GET-1519).
 *
 *   since   skip the model when no lead has been judged since then (the daily loop passes a day
 *           ago, so a quiet workspace costs nothing); null always runs (a person just judged a list).
 *   ask     the model, injectable for tests.
 *
 * -> { proposed, merged, skipped, judged, reason? }. Never throws: a Brain that cannot learn today
 * is a Brain that works as before.
 */
export async function learnFromLeads(db, ws, { now = Date.now(), since = null, ask = null, limits = LEAD_RULES } = {}) {
  const out = { proposed: 0, merged: 0, skipped: 0, judged: 0 };
  try {
    const { kept, dropped, newest } = await readLeadVerdicts(db, ws, { now });
    out.judged = kept.length + dropped.length;
    if (out.judged < limits.judged) return { ...out, reason: 'not_enough' };
    if (since && (!newest || Date.parse(newest) < since)) return { ...out, reason: 'nothing_new' };
    const icp = icpWithoutLeadSection(await brainIcpText(db, ws) ?? '');
    const K = kept.slice(0, limits.rows), D = dropped.slice(0, limits.rows);
    const askFn = ask ?? (async (prompt) => messageText(await createMessage({
      meter: { workspaceId: ws }, feature: 'brain-learn-leads', tier: 'pipeline', max_tokens: 2000,
      accept: (t) => t.includes('['), messages: [{ role: 'user', content: prompt }],
    })));
    const rules = parseLeadRules(await askFn(leadRulePrompt(icp, K, D)), K.length, D.length);
    const segments = await brainSegments(db, ws).catch(() => []);
    const proposals = leadProposals({ icp, kept: K, dropped: D, rules, overlap, limits, segments });
    if (!proposals.length) return { ...out, reason: 'no_rule_held' };
    const dismissed = await listProposals(db, ws, { status: 'dismissed', limit: 500 });
    for (const p of proposals) {
      if (dismissedLately(p, dismissed, { now })) { out.skipped++; continue; }
      const r = await propose(db, ws, p, { kind: 'system' }, { origin: 'feedback', reason: p.reason, at: new Date(now), match: false });
      if (r.skipped) out.skipped++; else if (r.merged) out.merged++; else out.proposed++;
    }
    return out;
  } catch (e) {
    console.warn(`[brain-learn] lead feedback ${ws}: ${e?.message ?? e}`);
    return { ...out, reason: 'failed' };
  }
}

export async function learnFromMemory(db, ws, { now = Date.now(), days = 120, icpModel = computeIcpModel, deals = true, leadLearner = learnFromLeads } = {}) {
  return asWorkflowReader({ visibility: 'team' }, ws, () => learnAsTeam(db, ws, { now, days, icpModel, deals, leadLearner }));
}

async function learnAsTeam(db, ws, { now, days, icpModel, deals: withDeals, leadLearner }) {
  const from = new Date(now - days * DAY).toISOString();
  const { buyer, ours } = await sharedBuyerFacts(db, ws, { from });
  const company = await companiesOf(db, ws, buyer.map(f => f.entity_id));
  const ids = [...new Set([...company.values()])];
  const names = new Map();
  for (let i = 0; i < ids.length; i += 200) {
    const { data } = await db.from('companies').select('id, name, domain').eq('workspace_id', ws).in('id', ids.slice(i, i + 200));
    for (const c of data ?? []) names.set(c.id, c.name || c.domain);
  }
  const accountOf = (f) => names.get(company.get(f.entity_id)) ?? null;
  await prepareBrain(db, ws);
  const files = await listFiles(db, ws, {}, { archived: true });
  const items = itemsOf(files);
  const of = (s) => items.filter(i => i.section === s);
  const { data: wsRow } = await db.from('workspaces').select('name, website').eq('id', ws).maybeSingle();
  const out = [];

  // Competitors: facts filed as competitor (metadata.entity), and "vs" talk naming a known competitor.
  const known = of('competitors');
  const mentions = [];
  for (const f of buyer) {
    const account = accountOf(f);
    if (f.category === 'competitor' && f.entity) mentions.push({ name: f.entity, entity_id: f.entity_id, ref: f.source_ref, account, at: f.said_at, quote: f.quote, speaker: f.speaker, metadata: f.metadata, explicit: EXPLICIT.test(`${f.text} ${f.quote ?? ''}`) });
    else for (const k of known) if (k.status === 'live' && new RegExp(`\\b${k.title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(`${f.text} ${f.quote ?? ''}`))
      mentions.push({ name: k.title, entity_id: f.entity_id, ref: f.source_ref, account, at: f.said_at, quote: f.quote, speaker: f.speaker, metadata: f.metadata, explicit: EXPLICIT.test(`${f.text} ${f.quote ?? ''}`) });
  }
  // A name the brain has under another name (GET-1429): "HubSpot CRM" counts on HubSpot's file.
  const judge = judgeFor(db, ws, { kind: 'system' });
  const entriesOf = (s) => files.filter(f => f.folder === s && f.status !== 'archived').map(f => matchEntry({ path: f.path, body: f.body, title: f.title, id: f.id }));
  const competitorEntries = entriesOf('competitors');
  const renamed = new Map();
  for (const name of [...new Set(mentions.map(m => m.name))]) {
    if (known.some(k => nameKey(k.title) === nameKey(name))) continue;
    const m = await findMatch(candidateEntry({ title: name }, `brain/competitors/${nameKey(name) || 'x'}.md`), competitorEntries, { judge }).catch(() => null);
    if (m) renamed.set(name, m.entry.title);
  }
  for (const m of mentions) if (renamed.has(m.name)) { m.alias = m.name; m.name = renamed.get(m.name); }
  out.push(...competitorProposals({ mentions, items: known, own: [wsRow?.name, wsRow?.website].filter(Boolean), now }));

  // Objections: the same grouping the Objections dashboard uses, from these buyer facts only.
  const period = objectionPeriod('quarter', now);
  const points = await loadObjectionPoints(db, ws).catch(() => []);
  const objFacts = buyer.filter(isSalesObjection).map(f => ({ ...f, filed_as_objection: true }));
  const groups = groupObjections({ facts: objFacts, points, companyOf: (id) => company.get(id) ?? null, names, period, now });
  const themeOf = new Map();
  for (const p of points) for (const id of p.source_claim_ids ?? []) if (!themeOf.has(id)) themeOf.set(id, p.topic);
  // Our answer: what our side said on the same conversation as the objection.
  const replies = new Map();
  for (const f of objFacts) {
    const theme = themeOf.get(f.id) ?? 'Other';
    if (replies.has(theme)) continue;
    const r = ours.find(o => o.source_ref && o.source_ref === f.source_ref && (o.category === 'our_reply'));
    if (r) replies.set(theme, r.label || r.text);
  }
  const { data: outcomes = [] } = await db.from('deal_outcomes').select('entity_id, outcome').eq('workspace_id', ws).limit(5000);
  const wonAccounts = new Set((outcomes ?? []).filter(o => o.outcome === 'won').map(o => o.entity_id));
  const won = new Set();
  for (const f of objFacts) if (wonAccounts.has(company.get(f.entity_id))) won.add(themeOf.get(f.id) ?? 'Other');
  // A theme the brain has under another title (GET-1429): matched by meaning before it could become a second file.
  const objItems = of('objections');
  const objEntries = entriesOf('objections');
  const sameAs = new Map();
  for (const g of groups) {
    if (!g.objection || g.objection === 'Other') continue;
    if (objItems.some(i => i.key === itemKey(g.objection) || overlap(g.objection, i.title) >= 0.5 || overlap(i.title, g.objection) >= 0.5)) continue;
    const quotes = (g.quotes ?? []).map(q => ({ text: q.text }));
    const m = await findMatch(candidateEntry({ title: g.objection, body: g.sample ?? '', evidence: { quotes } }, `brain/objections/${itemKey(g.objection) || 'x'}.md`), objEntries, { judge }).catch(() => null);
    if (m) sameAs.set(g.objection, objItems.find(i => i.path === m.entry.path) ?? null);
  }
  out.push(...objectionProposals({ groups, items: objItems, replies, won, matchOf: (t) => sameAs.get(t) ?? null }));

  // Personas: buyers' titles from their records.
  const people = [...new Set(buyer.map(f => f.voiced_by ?? f.entity_id).filter(Boolean))];
  const titles = new Map();
  for (let i = 0; i < people.length; i += 200) {
    const { data } = await db.from('contacts').select('id, job_title').eq('workspace_id', ws).in('id', people.slice(i, i + 200));
    for (const c of data ?? []) if (c.job_title) titles.set(c.id, c.job_title);
  }
  out.push(...personaProposals({ facts: buyer, personas: of('personas'), titleOf: (id) => titles.get(id) ?? null, accountOf }));
  const personaOf = (f) => personaFor(titles.get(f.voiced_by ?? f.entity_id ?? f.metadata?.voiced_by_contact_id) ?? null, of('personas').filter(p => p.status === 'live'));
  const capabilities = files.filter(f => f.folder === 'products' && f.status !== 'archived').flatMap(f => capabilitiesOf(f));
  relatedLinks(out, { mentions: mentions.map(m => ({ ...m, voiced_by: m.metadata?.voiced_by_contact_id ?? null })), objFacts, themeOf, personaOf, capabilities });

  // Market: what's shifting.
  out.push(...marketProposals({ facts: buyer, overview: of('market').find(i => i.key === 'overview' && i.status === 'live') ?? null, accountOf }));

  // Closed deals (GET-1414): win/loss into the ICP, the value prop's proof points, competitors and objections.
  const openNow = await listProposals(db, ws, { status: 'proposed', limit: 500 });
  if (withDeals) {
    try {
      const rules = await workflowReadRules(db, ws);
      const { deals, rows } = await readDeals(db, ws, { now, rules });
      const fileText = new Map(files.map(f => [f.path, f.body]));
      const textOf = (path) => openNow.find(p => p.path === path)?.body ?? fileText.get(path) ?? '';
      out.push(...dealProposals({ deals, rows, items, own: [wsRow?.name, wsRow?.website].filter(Boolean), textOf, objFacts, themeOf,
        companyOf: (id) => company.get(id) ?? null }));
    } catch (e) { console.warn('[brain-learn] closed deals unavailable:', e?.message ?? e); }
  }

  // ICP: what closed deals taught the model.
  if (typeof icpModel === 'function') {
    try {
      const m = await icpModel(db, ws);
      const counts = { won: (outcomes ?? []).filter(o => o.outcome === 'won').length, lost: (outcomes ?? []).filter(o => o.outcome === 'lost').length };
      out.push(...icpProposals({ icp: of('market').find(i => i.key === 'icp' && i.status === 'live') ?? null, signals: m?.signals ?? [], outcomes: counts, wonUsd: m?.calibration?.won_usd ?? null }));
    } catch (e) { console.warn('[brain-learn] icp model unavailable:', e?.message ?? e); }
  }

  const dismissed = await listProposals(db, ws, { status: 'dismissed', limit: 500 });
  const by = { competitors: 0, objections: 0, personas: 0, market: 0, icp: 0, company: 0 };
  // Thumbs on Play leads (GET-1519). Only when someone judged a lead since yesterday's pass, so a
  // workspace nobody is judging leads in never pays for the model.
  const leads = typeof leadLearner === 'function' ? await leadLearner(db, ws, { now, since: now - DAY }) : null;
  let proposed = 0, merged = 0, skipped = 0;
  for (const p of out) {
    if (dismissedLately(p, dismissed, { now })) { skipped++; continue; }
    try {
      const r = await propose(db, ws, p, { kind: 'system' }, { origin: 'memory', reason: p.reason, at: new Date(now), judge });
      if (r.skipped) { skipped++; continue; }
      if (r.merged) merged++; else proposed++;
      by[p.section] = (by[p.section] ?? 0) + 1;
    } catch (e) { skipped++; if (e?.code !== 'evidence_required') console.warn(`[brain-learn] ${ws} ${p.section}/${p.title}: ${e?.message ?? e}`); }
  }
  const logged = await writeLogged(db, ws);
  return { proposed, merged, skipped, by, logged, read: buyer.length, ...(leads ? { leads } : {}) };
}
