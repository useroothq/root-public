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
import { listWorkspaceBrains, classifyBrainForProposal } from './brains.mjs';
import { targetOf, capabilitiesOf } from './markdown.mjs';
import { isBusinessFact, shortQuote, quoteLabel } from '../privacy/memoryVisibility.mjs';
import { buyerVerdict, buyerContext, companiesOf, loadObjectionPoints, groupObjections, objectionPeriod } from '../services/objections.mjs';
import { asWorkflowReader, workflowReadRules } from '../services/workflowReader.mjs';
import { isBrandName, nameKey } from '../context/selfPages.mjs';
import { computeIcpModel } from '../services/icpModel.mjs';
import { icpCriteria, icpCallText, ICP_MIN_DEALS } from './icpCriteria.mjs';
import { readDeals, dealProposals } from './learnDeals.mjs';
import { readLeadVerdicts, leadRulePrompt, parseLeadRules, leadProposals, LEAD_RULES, LEAD_SECTION } from './learnLeads.mjs';
import { splitSections, joinSections, parseFile } from './markdown.mjs';
import { brainIcpText } from './read.mjs';
import { createMessage, messageText } from '../llm/modelDoor.mjs';
import { matchEntry, candidateEntry, findMatch, judgeFor, phrasingLine, phraseOf } from './match.mjs';
import { sameClaim } from './markdown.mjs';
import { revopsDomain, domainsForClaimCategory } from '../revopsDomains.mjs';
import { domainMemoryPath, domainMemoryTemplate } from './domains.mjs';

const DAY = 86_400_000;

/**
 * Written, not suggested (GET-1477): what buyers said about objections and competitors on calls goes
 * into those files on its own, a version by Root in the changelog. Personas, MARKET.md, the ICP
 * and the value prop stay suggestions: they are the team's call.
 */
export const LOGGED_SECTIONS = new Set(['objections', 'competitors', 'pain-points', 'product-feedback', 'customer-language']);
export const LOGGED_NOTE = 'From your calls';
/** Is this proposal one the loop writes itself? Pure. */
export const isLogged = (p) => LOGGED_SECTIONS.has(p?.section) && (p?.origin ?? 'memory') === 'memory' && !p?.fields?.merge;
const loggedNote = (reason) => { const r = String(reason ?? '').trim().slice(0, 160); return r ? `${LOGGED_NOTE}: ${r}` : LOGGED_NOTE; };

/** Write the open objection and competitor suggestions from calls. -> number written */
export async function writeLogged(db, ws) {
  const open = await listProposals(db, ws, { status: 'proposed', limit: 500 }).catch(() => []);
  let n = 0;
  for (const p of open.filter(isLogged)) {
    try { await decideProposal(db, ws, p.id, 'accept', { kind: 'system', userId: null }, { note: loggedNote(p.reason), systemAutoAccept: true }); n++; }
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

// ── Pain points, Product feedback & Customer language ───────────────────────

const PAIN_CATS = new Set(['pain', 'pains', 'need', 'needs', 'risk', 'risk_signal', 'challenge', 'problem']);
const FEEDBACK_CATS = new Set(['product_feedback', 'feature_request', 'feedback', 'request', 'gap', 'requirement', 'preference']);
const FEEDBACK_TEXT = /\b(wish|would love|feature request|missing|should support|need(s)? (an? )?(integration|export|api|dashboard|sync|webhook|alert)|would be (great|nice|helpful) if|can it|does it support)\b/i;

function groupFactsByTopic(facts = [], accountOf = () => null) {
  const groups = [];
  for (const f of facts) {
    const label = clip(f.label || f.text, 100);
    if (!label || label.length < 6) continue;
    const acct = accountOf(f) || f.entity_id || 'unknown';
    const ref = f.source_ref || f.id;
    let g = groups.find(x => itemKey(x.title) === itemKey(label) || overlap(x.title, label) >= 0.55 || overlap(label, x.title) >= 0.55);
    if (!g) {
      g = { title: label, facts: [], accounts: new Set(), refs: new Set(), phrasings: new Set() };
      groups.push(g);
    }
    g.facts.push(f);
    if (acct) g.accounts.add(acct);
    if (ref) g.refs.add(ref);
    if (f.text && f.text !== g.title) g.phrasings.add(clip(f.text, 160));
  }
  return groups.sort((a, b) => (b.accounts.size - a.accounts.size) || (b.facts.length - a.facts.length));
}

function mergeGroupInto(target, src) {
  target.facts.push(...src.facts);
  for (const a of src.accounts) target.accounts.add(a);
  for (const r of src.refs) target.refs.add(r);
  if (src.title && src.title !== target.title) target.phrasings.add(clip(src.title, 160));
  for (const p of src.phrasings) target.phrasings.add(p);
  return target;
}

function groupToCandidate(g, folder) {
  const quotes = g.facts.filter(f => f.quote).slice(0, 3).map(f => ({ text: shortQuote(f.quote) })).filter(q => q.text);
  const body = [...g.phrasings].slice(0, 3).join(' ');
  return candidateEntry({ title: g.title, body, evidence: { quotes } }, `brain/${folder}/${itemKey(g.title) || 'x'}.md`);
}

/**
 * Semantically cluster topic groups using the Brain's LLM matcher (`findMatch`):
 *  1) Match each group against existing Brain files in `folder` so differently worded pains/feedback
 *     update the canonical file instead of creating duplicates.
 *  2) Cluster remaining new groups against each other so e.g. "CRM data is messy" and "HubSpot fields
 *     go stale" merge into one canonical group with combined independent-account counts.
 */
export async function mergeSemanticGroups(groups = [], {
  folder = 'pain-points',
  existingItems = [],
  existingEntries = [],
  judge = null,
  matcher = findMatch,
  maxChecks = 20,
} = {}) {
  if (!groups.length || typeof judge !== 'function') {
    return { groups, matchMap: new Map() };
  }
  const matchMap = new Map();
  const byExisting = new Map();
  const unmatched = [];
  let checks = 0;

  // Pass 1: match against existing Brain files
  for (const g of groups) {
    const direct = existingItems.find(i => i.key === itemKey(g.title) || overlap(g.title, i.title) >= 0.55 || overlap(i.title, g.title) >= 0.55) ?? null;
    let item = direct;
    if (!item && existingEntries.length && checks < maxChecks) {
      checks++;
      const m = await matcher(groupToCandidate(g, folder), existingEntries, { judge }).catch(() => null);
      if (m) item = existingItems.find(i => i.path === m.entry.path) ?? null;
    }
    if (item) {
      const key = item.path ?? item.id ?? item.title;
      if (byExisting.has(key)) {
        mergeGroupInto(byExisting.get(key), g);
      } else {
        const clone = { title: g.title, facts: [...g.facts], accounts: new Set(g.accounts), refs: new Set(g.refs), phrasings: new Set(g.phrasings) };
        byExisting.set(key, clone);
        matchMap.set(clone.title, item);
      }
    } else {
      unmatched.push({ title: g.title, facts: [...g.facts], accounts: new Set(g.accounts), refs: new Set(g.refs), phrasings: new Set(g.phrasings) });
    }
  }

  // Pass 2: semantically cluster new groups against each other
  const canonical = [];
  const canonicalEntries = [];
  for (const g of unmatched) {
    let merged = false;
    if (canonicalEntries.length && checks < maxChecks) {
      checks++;
      const m = await matcher(groupToCandidate(g, folder), canonicalEntries, { judge }).catch(() => null);
      if (m) {
        const target = canonical.find(c => `brain/${folder}/${itemKey(c.title) || 'x'}.md` === m.entry.path);
        if (target) {
          mergeGroupInto(target, g);
          merged = true;
        }
      }
    }
    if (!merged) {
      canonical.push(g);
      canonicalEntries.push(groupToCandidate(g, folder));
    }
  }

  const combined = [...byExisting.values(), ...canonical]
    .sort((a, b) => (b.accounts.size - a.accounts.size) || (b.facts.length - a.facts.length));
  return { groups: combined, matchMap };
}

export function painFactsOf(facts = []) {
  return facts.filter(f => PAIN_CATS.has(f.category));
}

export function feedbackFactsOf(facts = []) {
  return facts.filter(f =>
    FEEDBACK_CATS.has(f.category)
    || ((f.category === 'objection' || f.category === 'objections') && f.frame_type === 'customer')
    || FEEDBACK_TEXT.test(`${f.text ?? ''} ${f.quote ?? ''}`),
  );
}

/** Grouped recurring pain points from calls/emails -> brain/pain-points/<theme>.md. Pure. */
export function painPointProposals({ facts = [], groups = null, items = [], accountOf = () => null, matchOf = () => null, minAccounts = 2 } = {}) {
  const list = groups ?? groupFactsByTopic(painFactsOf(facts), accountOf);
  if (!list.length) return [];
  const out = [];
  for (const g of list.slice(0, 12)) {
    const item = items.find(i => i.key === itemKey(g.title) || overlap(g.title, i.title) >= 0.55 || overlap(i.title, g.title) >= 0.55) ?? matchOf(g.title) ?? null;
    if (item && item.status !== 'live') continue;
    if (!item && g.accounts.size < minAccounts && g.refs.size < 2) continue;
    const lastSeen = g.facts.map(f => f.said_at).filter(Boolean).sort().at(-1)?.slice(0, 10) ?? null;
    const quotes = best(g.facts, 4, accountOf);
    const evidence = cleanEvidence({ quotes, counts: { mentions: g.facts.length, accounts: g.accounts.size } });
    const phrasings = [...g.phrasings].slice(0, 6);
    if (item) {
      const had = Number(item.fields?.mentions ?? 0);
      if (g.facts.length < had + 2 && !phrasings.length) continue;
      out.push({
        section: 'pain-points', title: item.title, item_id: item.id, path: item.path ?? null,
        fields: { accounts: g.accounts.size, mentions: Math.max(g.facts.length, had + 1), ...(lastSeen ? { last_seen: lastSeen } : {}), ...(phrasings.length ? { phrasings } : {}) },
        evidence,
        reason: `Pain point raised ${plural(g.facts.length, 'time')} across ${plural(g.accounts.size, 'account')}`,
      });
    } else {
      out.push({
        section: 'pain-points', title: g.title,
        body: `Recurring problem surfaced across ${plural(g.accounts.size, 'independent account')} (${plural(g.refs.size, 'conversation')}).`,
        fields: { accounts: g.accounts.size, mentions: g.facts.length, ...(lastSeen ? { last_seen: lastSeen } : {}), ...(phrasings.length ? { phrasings } : {}) },
        evidence,
        reason: `New pain point: ${plural(g.facts.length, 'mention')} across ${plural(g.accounts.size, 'account')}`,
      });
    }
  }
  return out;
}

/** Grouped product feedback & feature requests -> brain/product-feedback/<theme>.md. Pure. */
export function productFeedbackProposals({ facts = [], groups = null, items = [], accountOf = () => null, matchOf = () => null } = {}) {
  const list = groups ?? groupFactsByTopic(feedbackFactsOf(facts), accountOf);
  if (!list.length) return [];
  const out = [];
  for (const g of list.slice(0, 10)) {
    const item = items.find(i => i.key === itemKey(g.title) || overlap(g.title, i.title) >= 0.55 || overlap(i.title, g.title) >= 0.55) ?? matchOf(g.title) ?? null;
    if (item && item.status !== 'live') continue;
    const lastSeen = g.facts.map(f => f.said_at).filter(Boolean).sort().at(-1)?.slice(0, 10) ?? null;
    const quotes = best(g.facts, 4, accountOf);
    const evidence = cleanEvidence({ quotes, counts: { mentions: g.facts.length, accounts: g.accounts.size } });
    const requests = [...g.phrasings].slice(0, 6);
    if (item) {
      const had = Number(item.fields?.mentions ?? 0);
      if (g.facts.length < had + 2 && !requests.length) continue;
      out.push({
        section: 'product-feedback', title: item.title, item_id: item.id, path: item.path ?? null,
        fields: { accounts: g.accounts.size, mentions: Math.max(g.facts.length, had + 1), ...(lastSeen ? { last_seen: lastSeen } : {}), ...(requests.length ? { requests } : {}) },
        evidence,
        reason: `Product feedback raised ${plural(g.facts.length, 'time')} across ${plural(g.accounts.size, 'account')}`,
      });
    } else {
      out.push({
        section: 'product-feedback', title: g.title,
        body: `Capability or product feedback raised across ${plural(g.accounts.size, 'account')} (${plural(g.refs.size, 'conversation')}).`,
        fields: { accounts: g.accounts.size, mentions: g.facts.length, ...(lastSeen ? { last_seen: lastSeen } : {}), ...(requests.length ? { requests } : {}) },
        evidence,
        reason: `Product feedback: ${plural(g.facts.length, 'mention')} across ${plural(g.accounts.size, 'account')}`,
      });
    }
  }
  return out;
}

/** Verbatim buyer language -> brain/customer-language/buyer-phrases.md. Pure. */
export function customerLanguageProposals({ facts = [], items = [], accountOf = () => null } = {}) {
  const quoted = facts
    .filter(f => f.quote && String(f.quote).trim().length >= 24 && (PAIN_CATS.has(f.category) || f.category === 'objection' || f.category === 'objections' || f.category === 'goal' || FEEDBACK_CATS.has(f.category)))
    .sort((a, b) => String(b.said_at ?? '').localeCompare(String(a.said_at ?? '')));
  if (quoted.length < 2) return [];
  const item = items.find(i => i.key === 'buyer-phrases' || i.status === 'live') ?? null;
  if (item && item.status !== 'live') return [];
  const have = new Set((item?.fields?.phrases ?? []).map(p => String(p).toLowerCase().slice(0, 40)));
  const fresh = [];
  for (const f of quoted) {
    const q = shortQuote(f.quote);
    if (!q || have.has(q.toLowerCase().slice(0, 40))) continue;
    have.add(q.toLowerCase().slice(0, 40));
    const acct = accountOf(f);
    const who = f.speaker || acct || 'Buyer';
    const dt = f.said_at ? String(f.said_at).slice(0, 10) : '';
    fresh.push(`"${q}" — ${who}${acct && who !== acct ? ` (${acct})` : ''}${dt ? `, ${dt}` : ''}`);
    if (fresh.length >= 12) break;
  }
  if (!fresh.length) return [];
  const lastSeen = quoted[0]?.said_at?.slice(0, 10) ?? null;
  const evidence = cleanEvidence({ quotes: best(quoted, 4, accountOf), counts: { mentions: quoted.length } });
  return [{
    section: 'customer-language',
    title: item?.title ?? 'Buyer phrases',
    ...(item ? { item_id: item.id, path: item.path ?? null } : {}),
    body: item ? undefined : 'Exact language buyers and prospects use on calls and in emails — useful for positioning, website copy, and AEO.',
    fields: { phrases: fresh, ...(lastSeen ? { last_seen: lastSeen } : {}) },
    evidence,
    reason: `${plural(fresh.length, 'verbatim buyer phrase')} captured from conversations`,
  }];
}

/** Whether a RevOps domain accepts evidence from 'buyers' or 'own_company' according to fed_by. Pure. */
export function domainAcceptsSource(domainId, sourceKind) {
  const d = revopsDomain(domainId);
  if (!d) return false;
  return d.fed_by === 'both' || d.fed_by === sourceKind;
}

// Competitor mentions already have their own auto-logged brain/competitors/<name>.md files;
// 'general' is a catch-all bucket from unrecognized note categories. Skip both here to avoid spam.
const DOMAIN_HEARING_SKIP_CATS = new Set(['competitor', 'general']);

/**
 * Route recurring conversation claims into brain/domains/<id>/hearing.md via CLAIM_CATEGORY_DOMAINS,
 * strictly enforcing each domain's `fed_by` rule (buyer claims never enter own_company domains;
 * internal claims never enter buyers-only domains). Uses additive `section_append` so concurrent
 * edits to `hearing.md` are preserved when accepted. Pure.
 */
export function domainHearingProposals({ buyer = [], ours = [], existingTextByPath = new Map(), accountOf = () => null, minAccounts = 2 } = {}) {
  const byDomain = new Map();
  const push = (fact, sourceKind) => {
    if (DOMAIN_HEARING_SKIP_CATS.has(fact?.category)) return;
    for (const domainId of domainsForClaimCategory(fact?.category)) {
      if (!domainAcceptsSource(domainId, sourceKind)) continue;
      if (!byDomain.has(domainId)) byDomain.set(domainId, []);
      byDomain.get(domainId).push({ ...fact, _source: sourceKind });
    }
  };
  for (const f of buyer) push(f, 'buyers');
  for (const f of ours) push(f, 'own_company');

  const out = [];
  for (const [domainId, facts] of byDomain.entries()) {
    const domain = revopsDomain(domainId);
    const path = domainMemoryPath(domainId, 'hearing');
    if (!domain || !path) continue;
    const existing = String(existingTextByPath instanceof Map ? (existingTextByPath.get(path) ?? '') : (existingTextByPath?.[path] ?? ''));
    const parsed = existing.trim() ? parseFile(existing) : { meta: {}, body: '' };
    if (parsed.meta?.status === 'archived') continue;

    // Deduplicate only against existing bullets inside ## Themes, comparing against the bullet's
    // bolded theme title when present so short unrelated bullets never suppress new themes.
    const themesSec = splitSections(parsed.body).sections.find(s => s.heading.trim().toLowerCase() === 'themes');
    const existingThemes = (themesSec?.text ?? '')
      .split(/\r?\n/)
      .map(l => l.trim())
      .filter(l => l.startsWith('- '))
      .map(l => (/^- \*\*([^*]+)\*\*/.exec(l)?.[1] ?? l.slice(2)).trim());

    const alreadyCovered = (title) => existingThemes.some((prev) => {
      if (overlap(title, prev) >= 0.55) return true;
      return words(prev).size >= 3 && overlap(prev, title) >= 0.55;
    });

    const groups = groupFactsByTopic(facts, accountOf)
      .filter(g => g.accounts.size >= minAccounts || g.refs.size >= 2)
      .filter(g => !alreadyCovered(g.title))
      .slice(0, 6);
    if (!groups.length) continue;

    const lines = groups.map((g) => {
      const topQuote = best(g.facts, 1, accountOf)[0] ?? null;
      const lastSeen = g.facts.map(f => f.said_at).filter(Boolean).sort().at(-1)?.slice(0, 10) ?? null;
      const srcTag = [...new Set(g.facts.map(f => (f._source === 'own_company' ? 'internal' : 'buyer')))].join('/');
      const namedAccounts = new Set(g.facts.map(accountOf).filter(Boolean));
      const meta = [
        plural(g.facts.length, 'mention'),
        namedAccounts.size ? plural(namedAccounts.size, 'account') : null,
        lastSeen ? `latest ${lastSeen}` : null,
        `source: ${srcTag}`,
      ].filter(Boolean).join(', ');
      const quoteSuffix = topQuote ? `: "${topQuote.text}" (${topQuote.label})` : '';
      return `- **${g.title}** (${meta})${quoteSuffix}`;
    });

    const allFacts = groups.flatMap(g => g.facts);
    // Only resolved company names go into evidence.accounts, never raw entity_id UUIDs.
    const allNamedAccounts = new Set(allFacts.map(accountOf).filter(Boolean));
    const evidence = cleanEvidence({
      quotes: best(allFacts, 4, accountOf),
      accounts: [...allNamedAccounts],
      counts: { mentions: allFacts.length, ...(allNamedAccounts.size ? { accounts: allNamedAccounts.size } : {}) },
      note: `Routed from ${plural(groups.length, 'recurring theme')} via CLAIM_CATEGORY_DOMAINS`,
    });

    out.push({
      section: 'domains',
      path,
      title: `${domain.name}: What we're hearing`,
      template: domainMemoryTemplate(domainId, 'hearing'),
      section_append: { heading: 'Themes', lines },
      evidence,
      reason: `Recurring ${domain.name.toLowerCase()} themes: ${groups.map(g => g.title).slice(0, 3).join('; ')}`,
    });
  }
  return out;
}

const DECISIONS_PATH = 'brain/DECISIONS.md';

const TEAM_DECISION_CATS = new Set(['our_decision', 'our_plan']);

/**
 * Co-founder & internal strategy proposals from clear team decisions (`our_decision`, `our_plan`)
 * filed on internal or `partner_planning` calls. Clear decisions go straight into pending
 * `brain/DECISIONS.md` proposals (while internal observations `our_view` remain in Voice / Internal
 * Insights until validated). Pure.
 */
export function teamStrategyProposals({ ours = [], files = [], openProposals = [], archivedClaimIds = new Set(), accountOf = () => null } = {}) {
  const candidates = (ours ?? []).filter((f) =>
    TEAM_DECISION_CATS.has(f?.category)
    && (f?.metadata?.team_position === true || ['internal', 'partner_planning'].includes(f?.frame_type))
    && !archivedClaimIds.has(f?.id)
    && f?.text
    && f?.quote,
  );
  if (!candidates.length) return [];

  let existing = '';
  for (const f of files ?? []) if (f?.path === DECISIONS_PATH) existing += `${f.body ?? ''}\n`;
  for (const p of openProposals ?? []) if (p?.path === DECISIONS_PATH && p?.body) existing += `${p.body}\n`;
  const existingLines = existing.split(/\r?\n/).map((l) => l.trim()).filter((l) => l.length > 15);

  const picked = [];
  for (const f of candidates.sort((a, b) => String(b.said_at ?? '').localeCompare(String(a.said_at ?? '')))) {
    const covered = existingLines.some((l) => overlap(f.text, l) >= 0.55 || (words(l).size >= 4 && overlap(l, f.text) >= 0.55));
    if (covered) continue;
    if (picked.some((prev) => overlap(f.text, prev.text) >= 0.6)) continue;
    picked.push(f);
    if (picked.length >= 6) break;
  }
  if (!picked.length) return [];

  const lines = picked.map((f) => {
    const day = f.said_at ? String(f.said_at).slice(0, 10) : null;
    const who = f.speaker ? `${f.speaker}` : 'Team';
    const src = [who, day].filter(Boolean).join(', ');
    return `- ${clip(f.text, 220)} (${src})`;
  });
  const evidence = cleanEvidence({
    quotes: best(picked, 4, accountOf),
    counts: { decisions: picked.length, calls: new Set(picked.map((f) => f.source_ref).filter(Boolean)).size },
    note: 'Unarchived team decisions from internal / partner planning calls (captured in Insights first)',
  });
  return [{
    section: 'company',
    path: DECISIONS_PATH,
    title: 'Decisions',
    template: '# Decisions\n\nApproved product, service, and GTM decisions logged from team calls.\n\n## Decisions from recent calls\n',
    section_append: { heading: 'Decisions from recent calls', lines },
    evidence,
    reason: `${plural(picked.length, 'new team decision')} from recent planning calls`,
  }];
}

// ── The loader ──────────────────────────────────────────────────────────────

const CATEGORIES = [
  'competitor', 'objection', 'objections', 'pain', 'pains', 'need', 'needs', 'risk', 'risk_signal',
  'goal', 'budget', 'timeline', 'authority', 'blocker', 'adoption', 'proficiency', 'general',
  'status_quo', 'discovery', 'relationship', 'seasonality', 'staff_change', 'firmographic',
  'performance', 'tech_stack', 'pitch_line', 'our_reply', 'our_commitment', 'our_decision',
  'our_plan', 'our_view', 'product_feedback', 'feature_request', 'feedback', 'requirement',
  'preference', 'buying_signal', 'expansion_signal', 'opportunity',
];

const TEAM_POSITION_CATS = new Set(['our_decision', 'our_plan', 'our_view', 'our_commitment']);

/**
 * The facts the brain may learn from: shared (team reader), business, said by a buyer, and our side's
 * apart. `categories` and `columns` let a caller read its own set under the same rules; `verdict` replaces buyerVerdict in tests. `oursByConversation`: our side's lines
 * carry no conversation class or frame of their own (ourSide.mjs ourSideMetadata), so they are kept when
 * the same conversation (source_ref) gave a shared buyer fact: the conversation was business, with a buyer.
 */
export async function sharedBuyerFacts(db, ws, { from, limit = 4000, categories = CATEGORIES, columns = '', verdict = buyerVerdict, oursByConversation = false, includeTeamPositions = false }) {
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
  const isOurs = (f) => String(f.category ?? '').startsWith('our_') || f.side === 'ours';
  let facts = read.filter(f => isBusinessFact(f.metadata));
  // Solo / pre-CRM founder workspaces often have partner_planning / discovery / network calls tagged
  // `visibility: 'personal'` simply because no CRM deal exists yet. When no shared business facts
  // exist, fall back to non-personal commercial frames (excluding frame_type='personal' and between_us).
  const COMMERCIAL_FRAMES = /^(sale|customer|partner|discovery|network|founder|advisory|feedback)/;
  const COMMERCIAL_CATS = new Set(['competitor', 'objection', 'objections', 'pain', 'pains', 'need', 'needs', 'risk', 'risk_signal', 'goal', 'product_feedback', 'feature_request', 'feedback', 'requirement', 'preference', 'buying_signal', 'expansion_signal', 'opportunity']);
  let founderFallback = false;
  if (!facts.length && read.length) {
    facts = read.filter(f =>
      f.frame_type !== 'personal'
      && !f.metadata?.between_us
      && (COMMERCIAL_FRAMES.test(String(f.frame_type ?? '')) || (!f.frame_type && COMMERCIAL_CATS.has(f.category))),
    );
    founderFallback = facts.length > 0;
  }
  const pending = oursByConversation ? read.filter(f => isOurs(f) && !isBusinessFact(f.metadata) && f.source_ref && f.metadata?.visibility !== 'personal' && !f.metadata?.between_us) : [];
  const teamPositions = includeTeamPositions
    ? read.filter(f => isOurs(f) && TEAM_POSITION_CATS.has(f.category) && !isBusinessFact(f.metadata) && f.metadata?.visibility !== 'personal')
    : [];
  const ctx = await buyerContext(db, ws, facts);
  const buyer = [], ours = [];
  const seenOurs = new Set();
  for (const f of facts) {
    if (isOurs(f)) { ours.push(f); seenOurs.add(f.id); continue; }
    const v = verdict(f, { ...ctx, conv: ctx.convOf.get(f.source_ref) ?? null, call: ctx.callOf.get(f.source_ref) ?? null });
    const commercialNetwork = (founderFallback || v !== false) && COMMERCIAL_FRAMES.test(String(f.frame_type ?? '')) && COMMERCIAL_CATS.has(f.category);
    if (v === true || (v === null && /^(sale|customer)/.test(String(f.frame_type ?? ''))) || commercialNetwork || (founderFallback && COMMERCIAL_CATS.has(f.category))) buyer.push(f);
  }
  if (pending.length) {
    const convs = new Set(buyer.map(f => f.source_ref).filter(Boolean));
    for (const f of pending) if (convs.has(f.source_ref) && !seenOurs.has(f.id)) { ours.push(f); seenOurs.add(f.id); }
  }
  for (const f of teamPositions) if (!seenOurs.has(f.id)) { ours.push(f); seenOurs.add(f.id); }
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
  const { buyer, ours } = await sharedBuyerFacts(db, ws, { from, oursByConversation: true, includeTeamPositions: true });
  const company = await companiesOf(db, ws, [...buyer, ...ours].map(f => f.entity_id));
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

  // Pain points & Product feedback: semantically clustered via findMatch (gpt-6-luna) against both
  // existing Brain files and sibling groups in this batch, then Customer language.
  const painItems = of('pain-points');
  const painRaw = groupFactsByTopic(painFactsOf(buyer), accountOf);
  const { groups: painGroups, matchMap: painMatch } = await mergeSemanticGroups(painRaw, {
    folder: 'pain-points', existingItems: painItems, existingEntries: entriesOf('pain-points'), judge,
  });
  out.push(...painPointProposals({ groups: painGroups, items: painItems, accountOf, matchOf: (t) => painMatch.get(t) ?? null }));

  const fbItems = of('product-feedback');
  const fbRaw = groupFactsByTopic(feedbackFactsOf(buyer), accountOf);
  const { groups: fbGroups, matchMap: fbMatch } = await mergeSemanticGroups(fbRaw, {
    folder: 'product-feedback', existingItems: fbItems, existingEntries: entriesOf('product-feedback'), judge,
  });
  out.push(...productFeedbackProposals({ groups: fbGroups, items: fbItems, accountOf, matchOf: (t) => fbMatch.get(t) ?? null }));

  out.push(...customerLanguageProposals({ facts: buyer, items: of('customer-language'), accountOf }));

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

  // RevOps domain memory (GET-1921 / GET-1923): route recurring claims into brain/domains/<id>/hearing.md
  // via CLAIM_CATEGORY_DOMAINS, strictly enforcing each domain's fed_by rule.
  const openNow = await listProposals(db, ws, { status: 'proposed', limit: 500 });
  const existingDomainText = new Map(files.filter(f => String(f.path ?? '').startsWith('brain/domains/')).map(f => [f.path, f.body]));
  for (const p of openNow) if (String(p.path ?? '').startsWith('brain/domains/')) existingDomainText.set(p.path, p.body);
  out.push(...domainHearingProposals({ buyer, ours, existingTextByPath: existingDomainText, accountOf }));

  // Exclude facts attached to Archived themes so hiding an insight silences Brain proposals while
  // preserving 100% of underlying facts in Customer Memory.
  const archivedClaimIds = new Set();
  try {
    const { data: archivedThemes } = await db.from('fact_themes').select('id').eq('workspace_id', ws).eq('status', 'Archived').limit(500);
    const archivedIds = (archivedThemes ?? []).map((t) => t.id).filter(Boolean);
    if (archivedIds.length) {
      const { data: links } = await db.from('claim_themes').select('claim_id').eq('workspace_id', ws).in('theme_id', archivedIds).limit(5000);
      for (const l of links ?? []) if (l.claim_id) archivedClaimIds.add(l.claim_id);
    }
  } catch { /* best-effort on older schemas */ }

  // Co-founder / internal strategy decisions → human-reviewed updates to brain/DECISIONS.md (Insights first).
  out.push(...teamStrategyProposals({ ours, files, openProposals: openNow, archivedClaimIds, accountOf }));

  // Closed deals (GET-1414): win/loss into the ICP, the value prop's proof points, competitors and objections.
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
  const workspaceBrains = await listWorkspaceBrains(db, ws).catch(() => []);
  const multiBrain = workspaceBrains.length > 1;
  const classifyBrainFn = multiBrain
    ? async (prompt) => {
        try {
          const msg = await createMessage({
            supabase: db,
            workspaceId: ws,
            feature: 'brain-learn-routing',
            meter: { workspaceId: ws, feature: 'brain-learn-routing' },
            tier: 'fast',
            maxTokens: 80,
            messages: [{ role: 'user', content: prompt }],
          });
          return messageText(msg);
        } catch {
          return null;
        }
      }
    : null;
  const by = { competitors: 0, objections: 0, 'pain-points': 0, 'product-feedback': 0, 'customer-language': 0, personas: 0, market: 0, icp: 0, company: 0, domains: 0 };
  const byBrain = {};
  // Thumbs on Play leads (GET-1519). Only when someone judged a lead since yesterday's pass, so a
  // workspace nobody is judging leads in never pays for the model.
  const leads = typeof leadLearner === 'function' ? await leadLearner(db, ws, { now, since: now - DAY }) : null;
  let proposed = 0, merged = 0, skipped = 0;
  for (const p of out) {
    if (dismissedLately(p, dismissed, { now })) { skipped++; continue; }
    try {
      const targetBrain = multiBrain
        ? await classifyBrainForProposal(p, workspaceBrains, { classifyFn: classifyBrainFn })
        : (workspaceBrains[0] ?? null);
      const bOpts = targetBrain ? { brainId: targetBrain.id, isDefaultBrain: targetBrain.is_default } : {};
      const r = await propose(db, ws, p, { kind: 'system' }, { origin: 'memory', reason: p.reason, at: new Date(now), judge, ...bOpts });
      if (r.skipped) { skipped++; continue; }
      if (r.merged) merged++; else proposed++;
      by[p.section] = (by[p.section] ?? 0) + 1;
      if (targetBrain?.slug) byBrain[targetBrain.slug] = (byBrain[targetBrain.slug] ?? 0) + 1;
    } catch (e) { skipped++; if (e?.code !== 'evidence_required') console.warn(`[brain-learn] ${ws} ${p.section}/${p.title}: ${e?.message ?? e}`); }
  }
  const logged = await writeLogged(db, ws);
  return { proposed, merged, skipped, by, ...(Object.keys(byBrain).length ? { by_brain: byBrain } : {}), logged, read: buyer.length, ...(leads ? { leads } : {}) };
}
