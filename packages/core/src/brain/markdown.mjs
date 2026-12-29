// The GTM Brain as markdown files (GET-1410): the pure half. How a brain file is laid out, read and
// changed, with no database.
//
// A brain file is plain markdown under `brain/` (Swan's model, Pancake's sections as folders):
//
//   ---
//   section: competitors
//   title: Attio
//   status: hypothesis            hypothesis | proven
//   updated: 2026-11-18
//   mentions: 7                   the kind's numbers and options (see KINDS)
//   evidence:
//     calls: 4
//     accounts: 3
//   sources:
//     - Attio pricing page <https://attio.example/pricing>
//   ---
//   # Attio
//
//   ## How we win
//   We win on ... (research: comparison pages, Nov 18 2026)
//
//   ## Related
//   - [Too expensive per seat](../objections/too-expensive-per-seat.md)
//
//   ## Evidence
//   - "We looked at Attio first, it felt like a CRM" (Dana Whitlow, call, 4 Nov 2026)
//
// Every claim line a change adds ends with its source and date, "(calls, Nov 18 2026)". A guess with
// nothing behind it says so: "This is a hypothesis; the sources do not show it."
//
// LINKS ARE THE RELATIONSHIPS. Standard relative links ([Attio](../competitors/attio.md)) and wiki
// links ([[competitors/attio]]) between files are parsed into edges (linksOf), resolved to brain
// paths, and rewritten when a file moves (rewriteLinks). Nothing else invents a relationship.
//
// THE LAYOUT (GET-1416, Swan's model): folders only where there can be many, everything that is one
// document a file at the top.
//
//   brain/BRAIN.md        the root: rules and the map ("Where the rest lives"), kept current by code
//   brain/COMPANY.md      who we are, what we offer (the About us file)
//   brain/VALUE-PROP.md   what we sell: pillars, proof points, use cases
//   brain/HOW-WE-SELL.md  motions, process, pricing approach
//   brain/VOICE.md        how we sound
//   brain/MARKET.md       what's shifting, keywords, signals
//   brain/icp/            one file per segment (icp/core.md mirrors the ICP the scorer reads)
//   brain/personas/       one file per persona
//   brain/competitors/    one file per competitor
//   brain/objections/     one file per objection
//   brain/people/<u>.md   each member's own instructions, private
//
// Some files hold one thing (a persona, an objection, a competitor); a few hold a list of blocks:
// VOICE.md one `## Title` per entry, and a section of a top file one `### Title` per entry (the
// Pillars of VALUE-PROP.md, the Keywords and Signals of MARKET.md). A change names its target
// (targetOf) and applyChange turns it into the file's next text, so a suggested update is a diff.
// The layout before GET-1416 (company/, market/, messaging/, icp/ICP.md) still resolves: its paths
// map onto the new files (LEGACY_PATHS), and migrateLayout (files.mjs) moves a workspace once.

import { shortQuote } from '../privacy/memoryVisibility.mjs';

export const ROOT = 'brain';
// The brain's root, like a CLAUDE.md (Swan's SWAN.md): how the brain is organised, the rules every
// agent follows for the team, and the map of every file ("Where the rest lives"), kept current by code.
export const BRAIN_PATH = 'brain/BRAIN.md';
// Each member's own instructions (Swan's USER-PREFS.md): brain/people/<name>.md, private to that person.
export const PEOPLE_DIR = 'brain/people';
export const MAP_START = '<!-- brain:map start -->';
export const MAP_END = '<!-- brain:map end -->';
export const BRAIN_FOLDER = 'GTM Brain';   // the context files' folder for brain files (kept out of the Wiki)

export const COMPANY_PATH = 'brain/COMPANY.md';
export const VALUE_PROP_PATH = 'brain/VALUE-PROP.md';
export const HOW_WE_SELL_PATH = 'brain/HOW-WE-SELL.md';
export const VOICE_PATH = 'brain/VOICE.md';
// Brand direction, visual rules, approved claims and examples (GET-1970): protected under core governance.
export const BRAND_PATH = 'brain/BRAND.md';
export const MARKET_PATH = 'brain/MARKET.md';
// How the team counts its numbers (GET-1660): the semantic layer's settings, read by every report.
export const METRICS_PATH = 'brain/METRICS.md';
// What the team is aiming for per period (GET-1930): pipeline coverage and the gap are measured against it.
export const TARGETS_PATH = 'brain/TARGETS.md';
// Who carries quota, when they start and how long they take to ramp (GET-1930): sales capacity reads it.
export const CAPACITY_PATH = 'brain/CAPACITY.md';
// Who reviews changes to the shared Brain, target turnaround, and dispute rules (GET-1963, GET-1966).
export const GOVERNANCE_PATH = 'brain/GOVERNANCE.md';
/** The ICP foundation's mirror (what ICP scoring reads): the first segment in icp/. */
export const ICP_PATH = 'brain/icp/core.md';

/** The files at the top of the brain, in reading order. */
export const TOP_FILES = [
  { key: 'company', path: COMPANY_PATH, name: 'COMPANY.md', title: 'Company', about: 'Who we are and what we offer' },
  { key: 'value-prop', path: VALUE_PROP_PATH, name: 'VALUE-PROP.md', title: 'Value prop', about: 'What we sell, proof points and use cases' },
  { key: 'how-we-sell', path: HOW_WE_SELL_PATH, name: 'HOW-WE-SELL.md', title: 'How we sell', about: 'Motions, process and pricing approach' },
  { key: 'voice', path: VOICE_PATH, name: 'VOICE.md', title: 'Voice', about: 'How we sound' },
  { key: 'brand', path: BRAND_PATH, name: 'BRAND.md', title: 'Brand', about: 'Positioning guardrails, vocabulary, visual rules and reference examples' },
  { key: 'market', path: MARKET_PATH, name: 'MARKET.md', title: 'Market', about: "What's shifting, keywords and signals" },
  { key: 'metrics', path: METRICS_PATH, name: 'METRICS.md', title: 'Metrics', about: 'How we count our numbers: what win rate and pipeline mean here' },
  { key: 'targets', path: TARGETS_PATH, name: 'TARGETS.md', title: 'Targets', about: 'What we aim to close each period' },
  { key: 'capacity', path: CAPACITY_PATH, name: 'CAPACITY.md', title: 'Capacity', about: 'Who sells, their quota, when they start and how long they take to ramp' },
  { key: 'governance', path: GOVERNANCE_PATH, name: 'GOVERNANCE.md', title: 'Governance', about: 'Who reviews changes to the shared Brain, target turnaround, and how disputes are handled' },
];
export const topFileOf = (path) => TOP_FILES.find(f => f.path === path) ?? null;

/** The folders, in reading order: only where there can be many. */
export const FOLDERS = [
  { key: 'icp', label: 'ICP', about: 'Who we sell to, one file per segment' },
  { key: 'personas', label: 'Personas', about: 'Who we talk to' },
  // GET-1592: what we sell, so a pillar reads pain -> capability -> outcome. Who, then what, then how we say it.
  { key: 'products', label: 'Products', about: 'What we sell: each offering, its capabilities, and the outcome each one delivers' },
  // GET-1472: a pillar and a signal are files of their own (Pancake's Message pillars and Signals).
  { key: 'pillars', label: 'Message pillars', about: 'The pains to lead with, the answer to each, and its proof' },
  { key: 'competitors', label: 'Competitors', about: 'Who we lose to and how we win' },
  { key: 'objections', label: 'Objections', about: 'What buyers push back on, and the answer that works' },
  { key: 'pain-points', label: 'Pain points', about: 'Recurring problems buyers and prospects describe, ranked by independent companies' },
  { key: 'product-feedback', label: 'Product feedback', about: 'Capabilities, gaps, and feature requests surfaced across conversations' },
  { key: 'customer-language', label: 'Customer language', about: 'Exact words and phrases buyers use to describe their problems and goals' },
  { key: 'signals', label: 'Signals', about: 'What makes an account ready now: hiring, tech stack, funding, leadership' },
  { key: 'reports', label: 'Reports', about: 'Intelligence reports, win/loss analyses, and leadership briefings over time' },
  { key: 'domains', label: 'Domains', about: 'Company memory per RevOps domain: where we stand, what we decided and what we are hearing' },
  { key: 'motions', label: 'Motions', about: 'GTM and growth motions: owner, stages, handoffs, assets, tracking and review rhythm' },
  { key: 'skills', label: 'Skills', about: 'Reusable team skills: owner, scope, inputs, outputs, acceptance criteria and version' },
];
export const FOLDER_KEYS = FOLDERS.map(f => f.key);
/** A folder the team or its agent started (brain/campaigns/…), not one of ours: its label from its name. Pure. */
export const customFolderLabel = (key) => { const t = String(key ?? '').replace(/[-_]+/g, ' ').trim(); return t ? t[0].toUpperCase() + t.slice(1) : t; };
export const folderOf = (k) => FOLDERS.find(f => f.key === String(k ?? '').trim().toLowerCase()) ?? null;

/**
 * What a file (or a block in one) holds, and the fields it carries. list and text fields are
 * markdown sections (`## Label`); number, enum and date fields sit in the front matter. In a block
 * file every field is a `- **Label:** value` line under the block's heading.
 */
export const KINDS = {
  doc: { fields: [] },
  overview: { fields: [{ key: 'shifting', label: "What's shifting", type: 'list' }] },
  persona: { fields: [
    { key: 'role', label: 'Role', type: 'text' },
    { key: 'titles', label: 'Titles', type: 'list' },
    { key: 'responsibilities', label: 'Responsibilities', type: 'list' },
    { key: 'problems', label: 'Problems', type: 'list' },
    { key: 'how_they_buy', label: 'How they buy', type: 'text' },
    { key: 'words', label: 'In their words', type: 'list' },
  ] },
  objection: { fields: [
    { key: 'response', label: 'The answer that works', type: 'text' },
    { key: 'status', label: 'Status', type: 'enum', options: ['proven', 'hunch'] },
    { key: 'raised', label: 'Raised', type: 'number' },
    { key: 'trend', label: 'Trend', type: 'enum', options: ['new', 'rising', 'steady', 'falling'] },
    // GET-1429: the ways buyers put it. An objection is named by its theme; each phrasing is a line here.
    { key: 'phrasings', label: 'What they say', type: 'list' },
  ] },
  competitor: { fields: [
    { key: 'mentions', label: 'Mentions', type: 'number' },
    { key: 'deals', label: 'Deals', type: 'number' },
    { key: 'last_seen', label: 'Last seen', type: 'date' },
    { key: 'how_we_win', label: 'How we win', type: 'text' },
    // GET-1429: other names buyers use for it ("HubSpot CRM" for HubSpot).
    { key: 'aliases', label: 'Also called', type: 'list' },
  ] },
  pillar: { fields: [
    // GET-1471: a pillar is a pain to lead with, the answer to it, and its proof (Pancake's form).
    { key: 'pain', label: 'Pain', type: 'text' },
    { key: 'value', label: 'Value proposition', type: 'text' },
    { key: 'for', label: 'For', type: 'list' },
    { key: 'proof', label: 'Proof', type: 'list' },
    // GET-1592: the capability that answers the pain (a link into a products file) and what the buyer gets.
    { key: 'capability', label: 'Capability', type: 'text', link: true },
    { key: 'outcome', label: 'Outcome', type: 'text' },
    // GET-1595: how it lands, per slice, from the learning loops (proven with / not landing with).
    { key: 'lands', label: 'How it lands', type: 'list' },
  ] },
  // An offering (GET-1592): brain/products/<offering>.md, its use cases as a field and one `### ` block per
  // capability under `## Capabilities` (the capability kind below).
  product: { fields: [
    { key: 'use_cases', label: 'Use cases', type: 'list' },
  ] },
  // A capability of an offering: a `### ` block under `## Capabilities` of any file in products/.
  capability: { block: { folder: 'products', section: 'Capabilities' }, fields: [
    { key: 'solves', label: 'Solves', type: 'list', link: true },
    { key: 'outcome', label: 'Outcome', type: 'text' },
    { key: 'proof', label: 'Proof', type: 'list' },
    { key: 'feature', label: 'Feature', type: 'text' },
  ] },
  // A segment of the ICP (GET-1551): every file in icp/ but core.md. One group of companies we sell to, as
  // fields the scorecard and Plays read exactly, plus its prose for everything else. A field is a
  // `## ` section like any other, so a segment stays a readable file a person edits by hand.
  segment: { fields: [
    { key: 'industries', label: 'Industries', type: 'list' },
    { key: 'headcount', label: 'Headcount', type: 'text' },
    { key: 'countries', label: 'Countries', type: 'list' },
    { key: 'disqualifiers', label: 'Not a fit', type: 'list' },
    { key: 'buyers', label: 'Buyers', type: 'list' },
    { key: 'signals', label: 'Signals', type: 'list' },
  ] },
  signal: { fields: [
    { key: 'type', label: 'Type', type: 'enum', options: ['hiring', 'funding', 'leadership', 'tech_stack', 'other'] },
    { key: 'look_for', label: 'Look for', type: 'list' },
    { key: 'why', label: 'Why it matters', type: 'text' },
  ] },
  keyword: { block: { path: MARKET_PATH, section: 'Keywords' }, fields: [
    { key: 'intent', label: 'Intent', type: 'enum', options: ['problem', 'solution', 'competitor', 'category'] },
    { key: 'where', label: 'Where', type: 'list' },
  ] },
  voice: { block: { path: VOICE_PATH, section: null }, fields: [
    { key: 'do', label: 'Do', type: 'list' },
    { key: 'dont', label: "Don't", type: 'list' },
    { key: 'phrases', label: 'Phrases', type: 'list' },
  ] },
  pain_point: { fields: [
    { key: 'accounts', label: 'Accounts', type: 'number' },
    { key: 'mentions', label: 'Mentions', type: 'number' },
    { key: 'last_seen', label: 'Last seen', type: 'date' },
    { key: 'phrasings', label: 'How they describe it', type: 'list' },
  ] },
  product_feedback: { fields: [
    { key: 'accounts', label: 'Accounts', type: 'number' },
    { key: 'mentions', label: 'Mentions', type: 'number' },
    { key: 'last_seen', label: 'Last seen', type: 'date' },
    { key: 'requests', label: 'What they asked for', type: 'list' },
  ] },
  customer_language: { fields: [
    { key: 'phrases', label: 'Verbatim buyer phrases', type: 'list' },
    { key: 'last_seen', label: 'Last seen', type: 'date' },
  ] },
  report: { fields: [
    { key: 'kind', label: 'Kind', type: 'enum', options: ['intelligence', 'win-loss', 'leadership', 'other'] },
    { key: 'period_start', label: 'Period start', type: 'date' },
    { key: 'period_end', label: 'Period end', type: 'date' },
  ] },
};
const BLOCK_KINDS = Object.entries(KINDS).filter(([, k]) => k.block);
/** The kind whose entries are the `## ` blocks of this whole file (VOICE.md), or null. Pure. */
export const blockKindOf = (path) => BLOCK_KINDS.find(([, k]) => k.block.path === normPath(path) && !k.block.section)?.[0] ?? null;
/** The kinds kept as `### ` blocks in a section of this file (or of any file in a folder): [{ kind, section }]. Pure. */
export const blockSectionsOf = (path) => {
  const p = normPath(path);
  return BLOCK_KINDS.filter(([, k]) => k.block.section && (k.block.path ? k.block.path === p : !!p && k.block.folder === folderKeyOf(p))).map(([kind, k]) => ({ kind, section: k.block.section }));
};
/** The block kind every file of a folder holds under one section (a products file's capabilities), or null. Pure. */
const folderBlockOf = (path) => { const p = normPath(path); const hit = p && BLOCK_KINDS.find(([, k]) => !k.block.path && k.block.folder === folderKeyOf(p)); return hit ? { kind: hit[0], section: hit[1].block.section } : null; };

/**
 * The paths before GET-1416, and where each lives now: a file moved whole ({ path }), or merged into
 * a section of a top file ({ path, section }, with `kind` when its entries are blocks).
 */
export const LEGACY_PATHS = {
  'brain/company/COMPANY.md': { path: COMPANY_PATH },
  'brain/company/VALUE-PROP.md': { path: VALUE_PROP_PATH },
  'brain/company/HOW-WE-SELL.md': { path: HOW_WE_SELL_PATH },
  'brain/company/VOICE.md': { path: VOICE_PATH },
  'brain/market/MARKET.md': { path: MARKET_PATH },
  'brain/market/KEYWORDS.md': { path: MARKET_PATH, section: 'Keywords', kind: 'keyword' },
  'brain/market/SIGNALS.md': { path: MARKET_PATH, section: 'Signals' },
  'brain/messaging/PILLARS.md': { path: VALUE_PROP_PATH, section: 'Pillars' },
  'brain/messaging/PROOF-POINTS.md': { path: VALUE_PROP_PATH, section: 'Proof points' },
  'brain/messaging/USE-CASES.md': { path: VALUE_PROP_PATH, section: 'Use cases' },
  'brain/icp/ICP.md': { path: ICP_PATH },
};
/** The old folders that are gone, and the top file any other file in them merges into. */
export const LEGACY_FOLDERS = { company: COMPANY_PATH, market: MARKET_PATH, messaging: VALUE_PROP_PATH };

/** Where an old path lives now: { path, section?, kind? }, or null when it is not an old path. Pure. */
export function legacyTarget(p, title = null) {
  const path = normPath(p);
  if (!path) return null;
  if (LEGACY_PATHS[path]) return LEGACY_PATHS[path];
  const parts = path.split('/');
  if (parts.length === 3 && LEGACY_FOLDERS[parts[1]]) return { path: LEGACY_FOLDERS[parts[1]], section: clip(title, 120) || titleOf(path, {}, '') };
  return null;
}

const clip = (s, n) => { const t = String(s ?? '').replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** A file name from a title: "RevOps leader" -> "revops-leader". Pure. */
export function slug(title) {
  return String(title ?? '').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80) || null;
}

/** "Nov 18 2026". Pure. */
export function dayLabel(at = new Date()) {
  const d = new Date(at);
  if (Number.isNaN(d.getTime())) return null;
  return `${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()} ${d.getUTCFullYear()}`;
}

// ── Paths ───────────────────────────────────────────────────────────────────

/** A path in the brain, normalised: forward slashes, no ./ or .., under brain/, ending .md. Null when it leaves the brain. Pure. */
export function normPath(p) {
  let s = String(p ?? '').trim().replace(/\\/g, '/').replace(/[?#].*$/, '');
  if (!s) return null;
  if (!s.startsWith(`${ROOT}/`) && s !== ROOT) s = `${ROOT}/${s.replace(/^\/+/, '')}`;
  const out = [];
  for (const part of s.split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') { if (out.length <= 1) return null; out.pop(); continue; }
    out.push(part);
  }
  if (out[0] !== ROOT || out.length < 2) return null;
  let last = out[out.length - 1];
  if (!/\.md$/i.test(last)) last = `${last}.md`;
  out[out.length - 1] = last;
  const path = out.join('/');
  return /^[A-Za-z0-9._/ -]+$/.test(path) && path.length <= 300 ? path : null;
}

/** The folder key of a path ("brain/competitors/attio.md" -> "competitors"), or null at the root. Pure. */
export function folderKeyOf(path) {
  const parts = String(path ?? '').split('/');
  if (parts.length < 3 || parts[0] !== 'brain') return null;
  if (FOLDER_KEYS.includes(parts[1])) return parts[1];
  // A folder the team's agent started (GET-1472): any other plain name, not people/ or an old layout folder.
  return /^[a-z0-9][a-z0-9-]{0,40}$/.test(parts[1]) && parts[1] !== 'people' && !LEGACY_FOLDERS[parts[1]] ? parts[1] : null;
}
/** Is this one of our folders, not one the team started? Pure. */
export const isBuiltInFolder = (key) => FOLDER_KEYS.includes(key);
/** Is this a member's own instructions file (brain/people/<name>.md)? Pure. */
export const isPersonalPath = (path) => String(path ?? '').startsWith(`${PEOPLE_DIR}/`);
/** Is this a file at the top of the brain (brain/VOICE.md), not the root? Pure. */
export const isTopPath = (path) => { const parts = String(path ?? '').split('/'); return parts.length === 2 && parts[0] === ROOT && path !== BRAIN_PATH && /\.md$/i.test(parts[1]); };
/** May a file live here: a top file, a file in one of the folders, the root, or someone's own file? Pure. */
export const isBrainPath = (path) => !!path && (isTopPath(path) || !!folderKeyOf(path) || path === BRAIN_PATH || isPersonalPath(path));
const dirOf = (path) => String(path).split('/').slice(0, -1).join('/');

/** A relative link from one brain file to another: ("brain/personas/a.md", "brain/objections/b.md") -> "../objections/b.md". Pure. */
export function relativeLink(from, to) {
  const a = dirOf(from).split('/'), b = String(to).split('/');
  let i = 0;
  while (i < a.length && i < b.length - 1 && a[i] === b[i]) i++;
  return [...a.slice(i).map(() => '..'), ...b.slice(i)].join('/') || b[b.length - 1];
}

/** Where a link written in `from` points, as a brain path, or null (a web link, an anchor, outside the brain). Pure. */
export function resolveLink(from, target) {
  const t = String(target ?? '').trim().replace(/^<|>$/g, '');
  if (!t || /^[a-z][a-z0-9+.-]*:/i.test(t) || t.startsWith('#') || t.startsWith('//')) return null;
  const bare = t.replace(/[?#].*$/, '');
  if (!bare) return null;
  if (bare.startsWith('/')) return normPath(bare.slice(1));
  if (bare.startsWith(`${ROOT}/`)) return normPath(bare);
  return normPath(`${dirOf(from)}/${bare}`);
}

const MD_LINK = /(!?)\[([^\]\n]*)\]\(([^)\s]+)(\s+"[^"]*")?\)/g;
const WIKI_LINK = /\[\[([^\]|\n]+)(?:\|([^\]\n]+))?\]\]/g;

/**
 * The links in a file's markdown to other brain files: [{ path, label, raw }], once per target, in
 * order. Relative links, /brain/... links and [[folder/name]] wiki links (resolved from the brain's
 * root). Images and web links are not relationships. Pure.
 */
export function linksOf(from, markdown) {
  const text = stripFrontMatter(markdown);
  const out = [];
  const add = (path, label, raw) => { if (path && path !== from && !out.some(l => l.path === path)) out.push({ path, label: clip(label, 160) || null, raw }); };
  for (const m of text.matchAll(MD_LINK)) { if (m[1]) continue; add(resolveLink(from, m[3]), m[2], m[0]); }
  for (const m of text.matchAll(WIKI_LINK)) {
    const target = m[1].trim();
    add(normPath(target.startsWith(`${ROOT}/`) ? target : `${ROOT}/${target}`) ?? resolveLink(from, target), m[2] ?? target.split('/').pop(), m[0]);
  }
  return out;
}

/**
 * The markdown with every link to `oldPath` pointing at `newPath` instead, written relative to
 * `from` (a wiki link stays a wiki link). `from` itself may be the moved file: then pass its old
 * location as `fromBefore` so its own relative links still resolve. Pure.
 */
export function rewriteLinks(markdown, { from, fromBefore = from, oldPath, newPath }) {
  const fix = (target) => {
    const was = resolveLink(fromBefore, target);
    if (!was) return null;
    const dest = was === oldPath ? newPath : was;
    if (dest === was && from === fromBefore) return null;
    const anchor = /#[^)\s]*$/.exec(target)?.[0] ?? '';
    return `${relativeLink(from, dest)}${anchor}`;
  };
  let out = String(markdown ?? '').replace(MD_LINK, (all, bang, label, target, title = '') => {
    if (bang) return all;
    const next = fix(target);
    return next ? `[${label}](${next}${title})` : all;
  });
  out = out.replace(WIKI_LINK, (all, target, label) => {
    const p = normPath(target.trim().startsWith(`${ROOT}/`) ? target.trim() : `${ROOT}/${target.trim()}`);
    if (p !== oldPath) return all;
    const short = newPath.replace(/^brain\//, '').replace(/\.md$/, '');
    return `[[${short}${label ? `|${label}` : ''}]]`;
  });
  return out;
}

// ── Front matter (a small YAML subset: scalars, lists, one level of maps) ───────

const FM = /^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/;

/** The markdown without its front matter. Pure. */
export const stripFrontMatter = (text) => String(text ?? '').replace(/^﻿/, '').replace(FM, '').replace(/^\s*\n/, '');

const scalar = (raw) => {
  const v = String(raw ?? '').trim();
  if (!v) return null;
  if (/^"(.*)"$/.test(v)) { try { return JSON.parse(v); } catch { return v.slice(1, -1); } }
  if (/^'(.*)'$/.test(v)) return v.slice(1, -1).replace(/''/g, "'");
  if (v === 'null' || v === '~') return null;
  if (v === 'true' || v === 'false') return v === 'true';
  if (/^-?\d+(\.\d+)?$/.test(v)) return Number(v);
  if (/^\[(.*)\]$/.test(v)) return v.slice(1, -1).split(',').map(x => scalar(x)).filter(x => x != null);
  return v;
};

/** { meta, body }: the front matter as an object and the markdown after it. Never throws. Pure. */
export function parseFile(text) {
  const t = String(text ?? '').replace(/^﻿/, '');
  const m = FM.exec(t);
  if (!m) return { meta: {}, body: t };
  const meta = {};
  let key = null;
  for (const line of m[1].split(/\r?\n/)) {
    if (!line.trim() || /^\s*#/.test(line)) continue;
    const top = /^([A-Za-z0-9_-]+):\s*(.*)$/.exec(line);
    if (top) { key = top[1]; meta[key] = top[2].trim() ? scalar(top[2]) : null; continue; }
    if (!key) continue;
    const item = /^\s+-\s+(.*)$/.exec(line);
    if (item) { if (!Array.isArray(meta[key])) meta[key] = []; meta[key].push(scalar(item[1])); continue; }
    const sub = /^\s+([A-Za-z0-9_-]+):\s*(.*)$/.exec(line);
    if (sub) { if (!meta[key] || typeof meta[key] !== 'object' || Array.isArray(meta[key])) meta[key] = {}; meta[key][sub[1]] = scalar(sub[2]); }
  }
  return { meta, body: t.slice(m[0].length).replace(/^\s*\n/, '') };
}

const yamlScalar = (v) => {
  if (v == null) return 'null';
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  const s = String(v).replace(/\s+/g, ' ').trim();
  return /^[A-Za-z0-9][A-Za-z0-9 ._/@()+-]*$/.test(s) && !/^(true|false|null|-?\d+(\.\d+)?)$/.test(s) && !s.includes(': ') ? s : JSON.stringify(s);
};
const META_ORDER = ['section', 'title', 'status', 'updated'];

/** The front matter and markdown as one file's text. Empty values are left out. Pure. */
export function renderFile(meta, body) {
  const keys = [...META_ORDER.filter(k => k in meta), ...Object.keys(meta).filter(k => !META_ORDER.includes(k))];
  const lines = [];
  for (const k of keys) {
    const v = meta[k];
    if (v == null || v === '' || (Array.isArray(v) && !v.length) || (typeof v === 'object' && !Array.isArray(v) && !Object.keys(v).length)) continue;
    if (Array.isArray(v)) { lines.push(`${k}:`); for (const x of v) lines.push(`  - ${yamlScalar(x)}`); continue; }
    if (typeof v === 'object') { lines.push(`${k}:`); for (const [a, b] of Object.entries(v)) if (b != null) lines.push(`  ${a}: ${yamlScalar(b)}`); continue; }
    lines.push(`${k}: ${yamlScalar(v)}`);
  }
  const md = String(body ?? '').replace(/\r\n/g, '\n').replace(/^\s*\n/, '').replace(/\s+$/, '');
  return lines.length ? `---\n${lines.join('\n')}\n---\n\n${md}\n` : `${md}\n`;
}

// ── Sections of a markdown body ─────────────────────────────────────────────

/** The body split at `## ` headings (`level` 3: at `### `): { head, sections: [{ heading, text }] }. Pure. */
export function splitSections(body, level = 2) {
  const lines = String(body ?? '').replace(/\r\n/g, '\n').split('\n');
  const head = [], sections = [];
  const re = new RegExp(`^#{${level}}\\s+(.+?)\\s*#*\\s*$`);
  let cur = null, fence = false;
  for (const line of lines) {
    if (/^\s*```/.test(line)) fence = !fence;
    const h = !fence && re.exec(line);
    if (h) { cur = { heading: h[1].trim(), lines: [] }; sections.push(cur); continue; }
    (cur ? cur.lines : head).push(line);
  }
  return { head: head.join('\n').replace(/\s+$/, ''), sections: sections.map(s => ({ heading: s.heading, text: s.lines.join('\n').replace(/^\s*\n/, '').replace(/\s+$/, '') })) };
}
export const joinSections = ({ head, sections }, level = 2) => [head, ...sections.map(s => `${'#'.repeat(level)} ${s.heading}\n\n${s.text}`.replace(/\s+$/, ''))].filter(x => String(x).trim()).join('\n\n');
/** Every heading one level deeper (## -> ###), outside code fences. Pure. */
export function demoteHeadings(text) {
  let fence = false;
  return String(text ?? '').split('\n').map(l => {
    if (/^\s*```/.test(l)) fence = !fence;
    return !fence && /^#{1,5}\s/.test(l) ? `#${l}` : l;
  }).join('\n');
}
const sameHeading = (a, b) => slug(a) === slug(b);

const SOURCE_TAIL = /\s*\((?:[^()]*\b(?:19|20)\d\d)\)\s*$/;
/** A claim line without its "(source, date)" tail. Pure. */
export const withoutSource = (line) => String(line ?? '').replace(SOURCE_TAIL, '').trim();
const bullets = (text) => String(text ?? '').split('\n').map(l => /^\s*[-*]\s+(.*)$/.exec(l)?.[1]).filter(Boolean);
const words = (t) => new Set((String(t ?? '').toLowerCase().match(/[a-z0-9][a-z0-9'-]{2,}/g) ?? []));
/** Do two claim lines say the same (most of the words of a in b)? Pure. */
export function sameClaim(a, b) {
  const x = words(withoutSource(a)), y = words(withoutSource(b));
  if (!x.size) return withoutSource(a).toLowerCase() === withoutSource(b).toLowerCase();
  return [...x].filter(w => y.has(w)).length / x.size >= 0.6;
}

// ── Fields and evidence as markdown ─────────────────────────────────────────

const specsOf = (kind) => KINDS[kind]?.fields ?? [];
const FRONT = (s) => s.type === 'number' || s.type === 'enum' || s.type === 'date';

/** A field value checked against its spec, or undefined. Pure. */
function cleanValue(s, v) {
  if (v == null || v === '') return undefined;
  if (s.type === 'list') { const l = (Array.isArray(v) ? v : String(v).split('\n')).map(x => clip(x, 400)).filter(Boolean).slice(0, 40); return l.length ? l : undefined; }
  if (s.type === 'number') { const n = Number(v); return Number.isFinite(n) && n >= 0 ? Math.round(n) : undefined; }
  if (s.type === 'enum') { const o = String(v).trim().toLowerCase().replace(/\s+/g, '_'); return s.options.includes(o) ? o : undefined; }
  if (s.type === 'date') { const d = Date.parse(String(v)); return Number.isFinite(d) ? new Date(d).toISOString().slice(0, 10) : undefined; }
  const t = String(v).replace(/\r\n/g, '\n').trim().slice(0, 2000); return t || undefined;
}
/** A kind's fields, cleaned: unknown keys dropped. Pure. */
export function cleanKindFields(kind, fields) {
  const out = {};
  for (const s of specsOf(kind)) { const v = cleanValue(s, fields?.[s.key]); if (v !== undefined) out[s.key] = v; }
  return out;
}

/** The fields a single-item file says: front matter numbers and options, `## Label` sections for the rest. Pure. */
export function fieldsOfFile(kind, meta, body) {
  const out = {};
  const { sections } = splitSections(body);
  for (const s of specsOf(kind)) {
    if (FRONT(s)) { const v = cleanValue(s, meta?.[s.key]); if (v !== undefined) out[s.key] = v; continue; }
    const sec = sections.find(x => sameHeading(x.heading, s.label));
    if (!sec) continue;
    if (s.type === 'list') { const l = bullets(sec.text).map(withoutSource).filter(Boolean); if (l.length) out[s.key] = l; }
    else { const t = withoutSource(sec.text.trim()); if (t) out[s.key] = t; }
  }
  return out;
}

const blockLine = /^\s*-\s+\*\*([^*]+?):\*\*\s*(.*)$/;
/** The entries of a block file, or of a file's `## section` (one `### ` per entry): [{ title, fields, text }]. Pure. */
export function blocksOf(kind, body, section = null) {
  const scope = section ? splitSections(body).sections.find(x => sameHeading(x.heading, section))?.text ?? '' : body;
  return splitSections(scope, section ? 3 : 2).sections.map(sec => {
    const fields = {};
    const rest = [];
    for (const line of sec.text.split('\n')) {
      const m = blockLine.exec(line);
      const spec = m && specsOf(kind).find(s => sameHeading(s.label, m[1]));
      if (!spec) { rest.push(line); continue; }
      const raw = withoutSource(m[2]);
      const v = cleanValue(spec, spec.type === 'list' ? raw.split(/\s*;\s*/) : raw);
      if (v !== undefined) fields[spec.key] = v;
    }
    return { title: sec.heading, fields, text: rest.join('\n').trim() };
  });
}

const EVIDENCE = 'Evidence';
const RELATED = 'Related';
const COUNT_KEYS = ['calls', 'emails', 'accounts', 'deals', 'mentions', 'won', 'lost'];

/** The evidence a file shows: counts and sources from the front matter, quotes and accounts from its Evidence section. Pure. */
export function evidenceOfFile(meta, body) {
  const counts = {};
  for (const k of COUNT_KEYS) { const n = Number(meta?.evidence?.[k]); if (Number.isFinite(n) && n > 0) counts[k] = n; }
  const sources = (Array.isArray(meta?.sources) ? meta.sources : []).map(s => {
    const m = /^(.*?)\s*<(https?:\/\/[^>]+)>\s*$/.exec(String(s));
    if (m) return { title: m[1].trim() || null, url: m[2] };
    return /^https?:\/\//.test(String(s)) ? { title: null, url: String(s) } : { title: String(s), url: null };
  });
  const sec = splitSections(body).sections.find(s => sameHeading(s.heading, EVIDENCE));
  const quotes = [], accounts = [];
  for (const b of bullets(sec?.text)) {
    const q = /^[“"](.+?)[”"]\s*(?:\((.+)\))?\s*$/.exec(b);
    if (q) { quotes.push({ text: q[1], label: q[2] ?? null, account: null }); continue; }
    const a = /^Accounts?:\s*(.+)$/i.exec(b);
    if (a) accounts.push(...a[1].split(/\s*,\s*/).filter(Boolean).map(name => ({ id: null, name })));
  }
  const out = {};
  if (quotes.length) out.quotes = quotes;
  if (accounts.length) out.accounts = accounts;
  if (sources.length) out.sources = sources;
  if (Object.keys(counts).length) out.counts = counts;
  return out;
}

/** "5 calls · 2 accounts". Pure. */
export function evidenceSummary(e) {
  const c = e?.counts ?? {};
  const p = (n, one) => `${n} ${one}${n === 1 ? '' : 's'}`;
  const parts = [];
  if (c.mentions) parts.push(p(c.mentions, 'mention'));
  if (c.calls) parts.push(p(c.calls, 'call'));
  if (c.emails) parts.push(p(c.emails, 'email'));
  const accounts = c.accounts ?? e?.accounts?.length ?? 0;
  if (accounts) parts.push(p(accounts, 'account'));
  if (c.deals) parts.push(p(c.deals, 'deal'));
  if (c.won || c.lost) parts.push(`${c.won ?? 0} won, ${c.lost ?? 0} lost`);
  if (!parts.length && e?.sources?.length) parts.push(p(e.sources.length, 'source'));
  return parts.join(' · ') || null;
}

// ── Reading a file ──────────────────────────────────────────────────────────

/** The kind of a single-item file at this path. Pure. */
export function kindOfPath(path) {
  const p = normPath(path);
  if (!p) return 'doc';
  if (blockKindOf(p)) return 'blocks';
  const folder = folderKeyOf(p);
  if (p === MARKET_PATH) return 'overview';
  if (folder === 'personas') return 'persona';
  if (folder === 'objections') return 'objection';
  if (folder === 'pain-points') return 'pain_point';
  if (folder === 'product-feedback') return 'product_feedback';
  if (folder === 'customer-language') return 'customer_language';
  if (folder === 'reports') return 'report';
  if (folder === 'competitors') return 'competitor';
  if (folder === 'pillars') return 'pillar';
  if (folder === 'products') return 'product';
  if (folder === 'signals') return 'signal';
  if (folder === 'icp' && p !== ICP_PATH) return 'segment';
  return 'doc';
}

/** The title of a file: its front matter's, else its first `# ` heading, else its name. Pure. */
export function titleOf(path, meta, body) {
  if (meta?.title) return clip(meta.title, 200);
  const h = /^#\s+(.+?)\s*#*\s*$/m.exec(String(body ?? ''));
  if (h) return clip(h[1], 200);
  const name = String(path ?? '').split('/').pop()?.replace(/\.md$/i, '') ?? '';
  return name === name.toUpperCase() ? name.charAt(0) + name.slice(1).toLowerCase().replace(/-/g, ' ') : name.replace(/-/g, ' ');
}

/**
 * Everything the brain reads from one file's text, pure: { path, folder, kind, title, status,
 * updated, meta, content (the markdown without front matter), fields, evidence, blocks?, links }.
 */
export function readFile(path, text) {
  const { meta, body } = parseFile(text);
  const kind = kindOfPath(path);
  const out = {
    path, folder: folderKeyOf(path), kind, title: titleOf(path, meta, body),
    status: ['hypothesis', 'proven', 'archived'].includes(meta.status) ? meta.status : null,
    updated: meta.updated ? String(meta.updated).slice(0, 10) : null,
    meta, content: body, links: linksOf(path, text), evidence: evidenceOfFile(meta, body),
    fields: kind === 'blocks' ? {} : fieldsOfFile(kind, meta, body),
  };
  if (kind === 'blocks') out.blocks = blocksOf(blockKindOf(path), body);
  // A file with fields of its own and blocks in one section (a products file's capabilities, GET-1592).
  const inner = kind !== 'blocks' && folderBlockOf(path);
  if (inner) out.blocks = blocksOf(inner.kind, body, inner.section);
  return out;
}

/**
 * The capabilities of a products file as read by readFile: [{ path, product, title, outcome, solves:
 * [{ path, label }], proof, feature }]. A Solves line written as a link resolves to the pillar's path; plain
 * text keeps its label with no path (a pillar named before its file exists). Pure.
 */
export function capabilitiesOf(file) {
  if (file?.kind !== 'product' || !Array.isArray(file.blocks)) return [];
  return file.blocks.filter(b => String(b.title ?? '').trim()).map(b => ({
    path: file.path, product: file.title ?? null, title: b.title, outcome: b.fields?.outcome ?? null,
    solves: (b.fields?.solves ?? []).flatMap(s => {
      const l = linksOf(file.path, s);
      return l.length ? l.map(({ path, label }) => ({ path, label })) : [{ path: null, label: withoutSource(s) }];
    }),
    proof: b.fields?.proof ?? [], feature: b.fields?.feature ?? null,
  }));
}

// ── Where a change goes ─────────────────────────────────────────────────────

// The section names before GET-1410 (items), so proposals from older agents, the setup steps and the
// update loop keep landing: market (Overview / ICP / Company), personas, pillars, objections,
// competitors, signals, keywords, voice; and the folders before GET-1416 (company, market, messaging).
const LEGACY = { pillars: 'pillar', signals: 'signal', keywords: 'keyword', voice: 'voice', personas: 'persona', objections: 'objection', competitors: 'competitor', 'pain-points': 'pain_point', 'product-feedback': 'product_feedback', 'customer-language': 'customer_language', reports: 'report' };
// A section name and a title's key -> a whole file, or a section of one.
const FIXED = {
  company: { company: { path: COMPANY_PATH }, 'about-us': { path: COMPANY_PATH }, 'our-company': { path: COMPANY_PATH }, 'value-prop': { path: VALUE_PROP_PATH },
    'value-proposition': { path: VALUE_PROP_PATH }, 'how-we-sell': { path: HOW_WE_SELL_PATH }, voice: { path: VOICE_PATH } },
  market: { overview: { path: MARKET_PATH }, market: { path: MARKET_PATH }, 'market-overview': { path: MARKET_PATH }, 'whats-shifting': { path: MARKET_PATH },
    'what-s-shifting': { path: MARKET_PATH }, keywords: { path: MARKET_PATH, section: 'Keywords' }, signals: { path: MARKET_PATH, section: 'Signals' } },
  messaging: { pillars: { path: VALUE_PROP_PATH, section: 'Pillars' }, 'message-pillars': { path: VALUE_PROP_PATH, section: 'Pillars' },
    'proof-points': { path: VALUE_PROP_PATH, section: 'Proof points' }, proof: { path: VALUE_PROP_PATH, section: 'Proof points' }, 'use-cases': { path: VALUE_PROP_PATH, section: 'Use cases' } },
};
const ICP_KEYS = /^(icp|ideal-customer|ideal-customer-profile|core)$/;
const COMPANY_KEYS = /^(company|about-us|our-company)$/;

/** A target in a top file: the whole file, or one of its `## ` sections. Pure. */
const fileTarget = (path, section = null) => ({ path, folder: folderKeyOf(path), kind: section ? 'doc' : kindOfPath(path), block: null, blockFile: false, section: section || null });
/** A target that is one block: a `## ` entry of VOICE.md, or a `### ` entry under a section of a top file. Pure. */
const blockTarget = (kind, title, path = KINDS[kind].block.path) => ({ path, folder: KINDS[kind].block.path ? null : folderKeyOf(path), kind, block: title ? clip(title, 160) : null, blockFile: true, blockSection: KINDS[kind].block.section ?? null });

/**
 * Where a change lands: { path, folder, kind, block, blockFile, blockSection?, section? } (block: the
 * entry's title; section: a `## ` section of a top file the change's text goes into), or { error }.
 * From an explicit `path` (an old one maps onto the new layout), else a section (a folder, a top
 * file's key, or an old section name) and a title. `kind`: which blocks a path with several holds
 * (MARKET.md: keyword or signal). `block`: a block's title in a file of a folder whose files hold blocks
 * (a capability in a products file, GET-1592); without it the change is to the file itself. Pure.
 */
export function targetOf({ path = null, section = null, title = null, key = null, kind = null, block = null } = {}) {
  if (path) {
    const raw = normPath(path);
    if (!raw) return { error: 'invalid_path' };
    const old = isBrainPath(raw) && !LEGACY_PATHS[raw] ? null : legacyTarget(raw, title);
    const p = old?.path ?? raw;
    if (!isBrainPath(p)) return { error: 'invalid_path' };
    const inner = folderBlockOf(p);
    if (inner && (block || kind === inner.kind)) return blockTarget(inner.kind, block ?? title, p);
    const bk = old?.kind ?? (kind && blockSectionsOf(p).some(b => b.kind === kind) ? kind : null) ?? blockKindOf(p);
    if (bk) return blockTarget(bk, title);
    if (old?.section) return fileTarget(p, old.section);
    return fileTarget(p);
  }
  const s = String(section ?? '').trim().toLowerCase();
  const t = clip(title, 160);
  const k = slug(key ?? t);
  if (!k) return { error: 'title_required' };
  const legacy = LEGACY[s];
  if (legacy && KINDS[legacy].block) return blockTarget(legacy, t);
  if (legacy) return { path: `brain/${s}/${k}.md`, folder: s, kind: legacy, block: null, blockFile: false };
  if ((s === 'market' || s === 'icp') && ICP_KEYS.test(k)) return fileTarget(ICP_PATH);
  if (s === 'market' && COMPANY_KEYS.test(k)) return fileTarget(COMPANY_PATH);
  if (s === 'instructions' || s === 'brain') return /^(team|team-instructions|brain|rules)$/.test(k) || s === 'brain'
    ? fileTarget(BRAIN_PATH)
    : fileTarget(`${PEOPLE_DIR}/${k}.md`);
  const fixed = FIXED[s]?.[k];
  if (fixed) return fileTarget(fixed.path, fixed.section ?? null);
  // A top file by its key (value-prop, how-we-sell): the whole file when the title names it, else a section of it.
  const top = TOP_FILES.find(f => f.key === s) ?? (s === 'messaging' ? topFileOf(VALUE_PROP_PATH) : null);
  if (top) return slug(top.title) === k || slug(top.key) === k ? fileTarget(top.path) : fileTarget(top.path, t);
  if (!folderOf(s)) return { error: 'unknown_section' };
  const p = `brain/${s}/${k}.md`;
  return { path: p, folder: s, kind: kindOfPath(p), block: null, blockFile: false };
}

/** A target written before GET-1416 (an open suggestion's), on the new layout. Pure. */
export function retarget(t) {
  if (!t?.path || !legacyTarget(t.path)) return t;
  const n = targetOf({ path: t.path, title: t.block ?? null, kind: t.blockFile ? t.kind : null });
  return n.error ? t : n;
}

// ── Changing a file ─────────────────────────────────────────────────────────

const SOURCE_WORD = { memory: 'calls', setup: 'research', workflow: 'workflow', person: 'edit', agent: 'agent', campaigns: 'campaigns', page: 'playbook', migrated: 'brain', linked: 'source', memory_loop: 'calls' };
/** The tail a claim line ends with: "(research: Attio pricing page, Nov 18 2026)". Pure. */
export function sourceTail({ origin = 'agent', evidence = null, detail = null, at = new Date() } = {}) {
  const word = SOURCE_WORD[origin] ?? 'agent';
  const src = detail ?? evidence?.sources?.[0]?.title ?? (evidence?.quotes?.[0]?.label ? null : null);
  return `(${word}${src ? `: ${clip(src, 80)}` : ''}, ${dayLabel(at)})`;
}

export const HYPOTHESIS = 'This is a hypothesis; the sources do not show it.';

/** A new file's text for a target: front matter, the title, the change's text. Pure. */
function newFileText(target, change, { at, origin }) {
  // A file of blocks, or a top file a change fills one section of, is named for what it holds
  // (Voice, Value prop), never after its first entry.
  const named = target.blockFile || !!target.section;
  const title = named || topFileOf(target.path) ? topFileOf(target.path)?.title ?? titleOf(target.path, {}, '') : clip(change.title, 160) || titleOf(target.path, {}, '');
  const meta = { section: target.folder ?? undefined, title, status: change.status ?? (change.fields?.status === 'proven' ? 'proven' : 'hypothesis'), updated: new Date(at).toISOString().slice(0, 10) };
  const intro = named ? '' : String(change.body ?? '').replace(/^#\s+.+\n+/, '').trim();
  const hasProof = !!(change.evidence?.quotes?.length || change.evidence?.sources?.length || change.evidence?.counts && Object.values(change.evidence.counts).some(n => n > 0));
  const head = [`# ${title}`, intro || null, !hasProof && origin !== 'person' && !intro ? HYPOTHESIS : null].filter(Boolean).join('\n\n');
  return applyChange(target, renderFile(meta, head), { ...change, body: named ? change.body : null }, { at, origin });
}

const listLine = (x, tail) => `- ${withoutSource(x)}${tail ? ` ${tail}` : ''}`;

const LINK_PATH = /^\/?(?:brain\/)?[a-z0-9][a-z0-9-]*\/[A-Za-z0-9._-]+?(?:\.md)?(?:#[A-Za-z0-9_-]+)?$/;
/**
 * A link field's value (GET-1592: a pillar's Capability, a capability's Solves) given as a brain path
 * ("products/lumen-pulse.md#live-pipeline-review") written as a relative link from `from`; anything else
 * (a link already, plain text) as it is. The anchor names the label when there is one. Pure.
 */
export function asLink(from, v) {
  const s = String(v ?? '').trim();
  if (!from || !LINK_PATH.test(s)) return v;
  const [bare, anchor = ''] = s.split('#');
  const path = normPath(bare.replace(/^\//, ''));
  // A word pair like "and/or" is not a path: the folder is one of ours, or the value names the .md file.
  if (!path || path === from || !folderKeyOf(path) || (!isBuiltInFolder(folderKeyOf(path)) && !/\.md$/i.test(bare))) return v;
  const words = (anchor || path.split('/').pop().replace(/\.md$/i, '')).replace(/[-_]+/g, ' ').trim();
  return `[${words.charAt(0).toUpperCase()}${words.slice(1)}](${relativeLink(from, path)}${anchor ? `#${anchor}` : ''})`;
}
const linked = (s, from, v) => (!s.link || !from || v == null ? v : Array.isArray(v) ? v.map(x => asLink(from, x)) : s.type === 'list' ? String(v).split('\n').map(x => asLink(from, x)) : asLink(from, v));

/** Fields into a single-item file's body and front matter. Lists add only what is new; text replaces. Pure. */
function withFields(kind, meta, body, fields, tail, from = null) {
  const parts = splitSections(body);
  const m = { ...meta };
  for (const s of specsOf(kind)) {
    if (!Object.hasOwn(fields ?? {}, s.key)) continue;
    const v = cleanValue(s, linked(s, from, fields[s.key]));
    if (v === undefined) continue;
    if (FRONT(s)) { m[s.key] = v; continue; }
    let sec = parts.sections.find(x => sameHeading(x.heading, s.label));
    if (!sec) {
      sec = { heading: s.label, text: '' };
      const before = parts.sections.findIndex(x => sameHeading(x.heading, RELATED) || sameHeading(x.heading, EVIDENCE));
      before < 0 ? parts.sections.push(sec) : parts.sections.splice(before, 0, sec);
    }
    if (s.type === 'list') {
      const have = bullets(sec.text);
      const add = v.filter(x => !have.some(h => sameClaim(x, h)));
      if (!add.length) continue;
      sec.text = [sec.text.trim(), ...add.map(x => listLine(x, tail))].filter(Boolean).join('\n');
    } else if (withoutSource(sec.text) !== withoutSource(v)) {
      sec.text = `${withoutSource(v)}${tail ? ` ${tail}` : ''}`;
    }
  }
  return { meta: m, body: joinSections(parts) };
}

/** The `## ` section of a body by heading, created before Related and Evidence when missing. Mutates `parts`. */
function sectionIn(parts, heading) {
  let sec = parts.sections.find(x => sameHeading(x.heading, heading));
  if (sec) return sec;
  sec = { heading: clip(heading, 160), text: '' };
  const before = parts.sections.findIndex(x => sameHeading(x.heading, RELATED) || sameHeading(x.heading, EVIDENCE));
  before < 0 ? parts.sections.push(sec) : parts.sections.splice(before, 0, sec);
  return sec;
}

/**
 * Fields into one block (added at the end when new): a `## ` block of a block file, or with
 * `section` a `### ` block under that `## ` section of the file. Pure.
 */
function withBlock(kind, body, title, fields, text, tail, section = null, from = null) {
  if (section) {
    const parts = splitSections(body);
    const sec = sectionIn(parts, section);
    sec.text = blockText(kind, sec.text, title, fields, text, tail, 3, from);
    return joinSections(parts);
  }
  return blockText(kind, body, title, fields, text, tail, 2, from);
}
function blockText(kind, body, title, fields, text, tail, level, from = null) {
  const parts = splitSections(body, level);
  let sec = parts.sections.find(x => sameHeading(x.heading, title));
  if (!sec) { sec = { heading: clip(title, 160), text: '' }; parts.sections.push(sec); }
  const lines = sec.text ? sec.text.split('\n') : [];
  if (text && !lines.some(l => withoutSource(l) === withoutSource(text))) lines.unshift(`${withoutSource(text)}${tail ? ` ${tail}` : ''}`, '');
  for (const s of specsOf(kind)) {
    if (!Object.hasOwn(fields ?? {}, s.key)) continue;
    const v = cleanValue(s, linked(s, from, fields[s.key]));
    if (v === undefined) continue;
    const at = lines.findIndex(l => { const m = blockLine.exec(l); return m && sameHeading(m[1], s.label); });
    if (s.type === 'list') {
      const have = at >= 0 ? withoutSource(blockLine.exec(lines[at])[2]).split(/\s*;\s*/).filter(Boolean) : [];
      const add = v.filter(x => !have.some(h => sameClaim(x, h)));
      if (!add.length) continue;
      const line = `- **${s.label}:** ${[...have, ...add.map(withoutSource)].join('; ')}${tail ? ` ${tail}` : ''}`;
      at >= 0 ? (lines[at] = line) : lines.push(line);
    } else {
      const line = `- **${s.label}:** ${withoutSource(v)}${tail && s.type === 'text' ? ` ${tail}` : ''}`;
      if (at >= 0 && withoutSource(blockLine.exec(lines[at])[2]) === withoutSource(v)) continue;
      at >= 0 ? (lines[at] = line) : lines.push(line);
    }
  }
  sec.text = lines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
  return joinSections(parts, level);
}

/** A change's text into one `## ` section of a top file (its own title dropped, its headings one level down). Pure. */
function withSectionText(body, heading, text) {
  const parts = splitSections(body);
  const sec = sectionIn(parts, heading);
  const next = demoteHeadings(String(text ?? '').replace(/\r\n/g, '\n').replace(/^#\s+.+\n*/, '').trim());
  if (next) sec.text = next;
  return joinSections(parts);
}

/** Links into the file's Related section, each once. `links`: [{ path, label }]. Pure. */
function withLinks(path, body, links, tail) {
  const fresh = (links ?? []).map(l => ({ path: normPath(l.path), label: clip(l.label, 120) })).filter(l => l.path && l.path !== path);
  if (!fresh.length) return body;
  const have = new Set(linksOf(path, body).map(l => l.path));
  const add = fresh.filter(l => !have.has(l.path));
  if (!add.length) return body;
  const parts = splitSections(body);
  let sec = parts.sections.find(x => sameHeading(x.heading, RELATED));
  if (!sec) {
    sec = { heading: RELATED, text: '' };
    const ev = parts.sections.findIndex(x => sameHeading(x.heading, EVIDENCE));
    ev < 0 ? parts.sections.push(sec) : parts.sections.splice(ev, 0, sec);
  }
  sec.text = [sec.text.trim(), ...add.map(l => `- [${l.label || titleOf(l.path, {}, '')}](${relativeLink(path, l.path)})${tail ? ` ${tail}` : ''}`)].filter(Boolean).join('\n');
  return joinSections(parts);
}

/** Evidence into the front matter (counts: the newer wins; sources added) and the Evidence section (quotes, accounts). Pure. */
function withEvidence(meta, body, evidence) {
  const e = evidence ?? {};
  const m = { ...meta };
  const counts = { ...(m.evidence && typeof m.evidence === 'object' ? m.evidence : {}) };
  // Counts only grow: a smaller window counting again does not take back what was counted.
  for (const k of COUNT_KEYS) { const n = Number(e.counts?.[k]); if (Number.isFinite(n) && n > 0) counts[k] = Math.max(Math.round(n), Number(counts[k]) || 0); }
  if (Object.keys(counts).length) m.evidence = counts;
  const srcs = Array.isArray(m.sources) ? [...m.sources] : [];
  for (const s of e.sources ?? []) {
    const line = typeof s === 'string' ? s : [s.title, s.url ? `<${s.url}>` : null].filter(Boolean).join(' ');
    if (line && !srcs.includes(line) && srcs.length < 20) srcs.push(line);
  }
  if (srcs.length) m.sources = srcs;
  const quotes = (e.quotes ?? []).map(q => ({ text: shortQuote(typeof q === 'string' ? q : q?.text), label: typeof q === 'string' ? null : clip(q?.label, 120) || null })).filter(q => q.text);
  const accounts = (e.accounts ?? []).map(a => clip(typeof a === 'string' ? a : a?.name, 120)).filter(Boolean);
  if (!quotes.length && !accounts.length) return { meta: m, body };
  const parts = splitSections(body);
  let sec = parts.sections.find(x => sameHeading(x.heading, EVIDENCE));
  if (!sec) { sec = { heading: EVIDENCE, text: '' }; parts.sections.push(sec); }
  const lines = sec.text ? sec.text.split('\n') : [];
  for (const q of quotes) if (!lines.some(l => l.includes(q.text.replace(/…$/, '')))) lines.push(`- "${q.text}"${q.label ? ` (${q.label})` : ''}`);
  if (accounts.length) {
    const at = lines.findIndex(l => /^\s*-\s+Accounts?:/i.test(l));
    const have = at >= 0 ? lines[at].replace(/^\s*-\s+Accounts?:\s*/i, '').split(/\s*,\s*/).filter(Boolean) : [];
    const all = [...have, ...accounts.filter(a => !have.some(h => h.toLowerCase() === a.toLowerCase()))].slice(0, 30);
    const line = `- Accounts: ${all.join(', ')}`;
    at >= 0 ? (lines[at] = line) : lines.push(line);
  }
  sec.text = lines.slice(-40).join('\n').trim();
  return { meta: m, body: joinSections(parts) };
}

/**
 * A file's next text after a change. `text`: the file as it stands ('' or null for a new file).
 * `change`: { title?, body?, replace?, fields?, evidence?, links?, status? }:
 *   replace  the whole new text (a person's edit): taken as it is;
 *   body     a single-item file's prose (its `# ` title and the paragraphs before the first `##`);
 *            a block's lead line in a block file;
 *   fields   the kind's fields (lists add the new lines, each ending with its source and date);
 *   evidence counts and sources into the front matter, quotes and accounts into ## Evidence;
 *   links    [{ path, label }] into ## Related, the relationships to other files.
 * The front matter's `updated` moves to `at`. Pure.
 */
export function applyChange(target, text, change = {}, { at = new Date(), origin = 'agent' } = {}) {
  if (change.replace != null) return String(change.replace).replace(/\r\n/g, '\n');
  const rawBase = String(text ?? '').trim() ? text : (change.template ? String(change.template) : '');
  if (!rawBase.trim()) return newFileText(target, change, { at, origin });
  const { meta, body } = parseFile(rawBase);
  const tail = sourceTail({ origin, evidence: change.evidence, detail: change.source ?? null, at });
  let m = { ...meta }, b = body;
  if (target.blockFile && target.block) {
    b = withBlock(target.kind, b, target.block, change.fields, change.body ? clip(change.body, 600) : null, tail, target.blockSection ?? null, target.path);
  } else if (target.section) {
    if (change.body != null && String(change.body).trim()) b = withSectionText(b, target.section, change.body);
  } else {
    if (change.body != null && String(change.body).trim()) {
      const parts = splitSections(b);
      const next = String(change.body).replace(/\r\n/g, '\n').trim();
      const nextParts = splitSections(next);
      // A whole new text with its own sections (the ICP rewritten) replaces the prose sections it names.
      // The file's own "# Title" stays when the new text has none (GET-1425: re-applying a change dropped it).
      const h1 = /^# [^\n]*/.exec(String(parts.head ?? '').trimStart())?.[0];
      parts.head = nextParts.head ? (h1 && !/^# /.test(nextParts.head.trimStart()) ? `${h1}\n\n${nextParts.head}` : nextParts.head) : parts.head;
      for (const s of nextParts.sections) {
        const have = parts.sections.find(x => sameHeading(x.heading, s.heading));
        if (have) have.text = s.text; else parts.sections.push(s);
      }
      b = joinSections(parts);
    }
    if (change.section_append?.heading && Array.isArray(change.section_append.lines) && change.section_append.lines.length) {
      const parts = splitSections(b);
      let sec = parts.sections.find(x => sameHeading(x.heading, change.section_append.heading));
      if (!sec) {
        sec = { heading: change.section_append.heading, text: '' };
        parts.sections.push(sec);
      }
      const existingLines = new Set(sec.text.split(/\r?\n/).map(l => l.trim()).filter(Boolean));
      const toAdd = change.section_append.lines.map(l => String(l).trim()).filter(l => l && !existingLines.has(l));
      if (toAdd.length) {
        sec.text = sec.text.trim() ? `${sec.text.trimEnd()}\n${toAdd.join('\n')}` : toAdd.join('\n');
      }
      b = joinSections(parts);
    }
    if (target.kind !== 'doc' && target.kind !== 'blocks') ({ meta: m, body: b } = withFields(target.kind, m, b, change.fields, tail, target.path));
    if (change.title && !m.title) m.title = clip(change.title, 160);
  }
  ({ meta: m, body: b } = withEvidence(m, b, change.evidence));
  b = withLinks(target.path, b, change.links, null);
  if (change.status && ['hypothesis', 'proven'].includes(change.status)) m.status = change.status;
  else if (change.fields?.status === 'proven') m.status = 'proven';
  if (m.status === 'proven' || hasRealEvidence(change.evidence)) b = b.replace(`\n\n${HYPOTHESIS}`, '').replace(`${HYPOTHESIS}\n\n`, '');
  m.updated = new Date(at).toISOString().slice(0, 10);
  if (!m.section && target.folder) m.section = target.folder;
  return renderFile(m, b);
}
const hasRealEvidence = (e) => !!(e?.quotes?.length || e?.sources?.length);

// ── Diffs ───────────────────────────────────────────────────────────────────

/**
 * A line diff between two texts: [{ op: '=' | '+' | '-', text }]. Long unchanged runs fold to a
 * `{ op: '…', count }` line, keeping `context` lines around each change. Pure.
 */
export function lineDiff(a, b, { context = 2 } = {}) {
  const x = String(a ?? '').replace(/\r\n/g, '\n').split('\n'), y = String(b ?? '').replace(/\r\n/g, '\n').split('\n');
  if (!String(a ?? '').length) return y.map(text => ({ op: '+', text }));
  const n = x.length, m = y.length;
  if (n * m > 4_000_000) return [...x.map(text => ({ op: '-', text })), ...y.map(text => ({ op: '+', text }))];
  const dp = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) dp[i][j] = x[i] === y[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
  const ops = [];
  let i = 0, j = 0;
  while (i < n && j < m) {
    if (x[i] === y[j]) { ops.push({ op: '=', text: x[i] }); i++; j++; }
    else if (dp[i + 1][j] >= dp[i][j + 1]) ops.push({ op: '-', text: x[i++] });
    else ops.push({ op: '+', text: y[j++] });
  }
  while (i < n) ops.push({ op: '-', text: x[i++] });
  while (j < m) ops.push({ op: '+', text: y[j++] });
  if (context == null) return ops;
  const keep = ops.map(() => false);
  ops.forEach((o, k) => { if (o.op !== '=') for (let d = -context; d <= context; d++) if (ops[k + d]) keep[k + d] = true; });
  const out = [];
  let skipped = 0;
  ops.forEach((o, k) => {
    if (keep[k]) { if (skipped) { out.push({ op: '…', count: skipped }); skipped = 0; } out.push(o); }
    else skipped++;
  });
  if (skipped) out.push({ op: '…', count: skipped });
  return out;
}

/** "+3 −1". Pure. */
export function diffStat(diff) {
  const add = diff.filter(d => d.op === '+').length, del = diff.filter(d => d.op === '-').length;
  return { added: add, removed: del };
}

// ── The starting files ──────────────────────────────────────────────────────

const RULES = `## Rules for every agent

- Read this file first, then load only the specific area or skill needed for the task instead of dumping the whole brain.
- Every claim ends with its source and date, like (research: comparison pages, Nov 18 2026). A guess says: ${'${HYPOTHESIS}'}
- Never change accepted shared knowledge silently: drafts and proposals stay outside accepted guidance until reviewed under [GOVERNANCE.md](GOVERNANCE.md).
- Every shared skill lives in \`skills/\` with an explicit owner, scope, inputs, outputs, acceptance criteria and version; brand checks run through \`skills/brand-verification.md\` before human release.
- What one customer said stays on their account, not here. Quotes are short, with who said it and when.
- Files link to each other: a persona links the objections it raises and the competitors it compares; a competitor links the objections it causes; an objection links the proof points in VALUE-PROP.md; an ICP segment links its personas; a message pillar links the capability in products/ that answers it, and a capability's Solves line links the pillars it answers.
- One file per underlying thing. Before a new objection, competitor or persona, search the brain: the same thing said in other words is added to its file (a new line under What they say), not a new file. Objections are named by their theme (Price, Data privacy, No proof yet), the buyers' own words go inside.
- One document is one file at the top (COMPANY.md, VALUE-PROP.md, HOW-WE-SELL.md, VOICE.md, BRAND.md, MARKET.md, GOVERNANCE.md); a folder is only for what there are many of (icp/, personas/, products/, pillars/, competitors/, objections/, signals/, motions/, skills/).`;

/** brain/BRAIN.md as it starts: how the brain is organised, the rules, and an empty map. Pure. */
export function brainRootText({ company = null, at = new Date() } = {}) {
  const day = new Date(at).toISOString().slice(0, 10);
  return renderFile({ title: 'BRAIN', updated: day }, `# ${company ? `${company}'s` : 'Our'} GTM Brain

What the company knows about its market, its buyers and its message, as plain markdown files. Every
agent reads this file first: the rules below are for everyone on the team.

${RULES.replace('${HYPOTHESIS}', HYPOTHESIS)}

## Where the rest lives

${MAP_START}
${MAP_END}
`);
}

/**
 * The "Where the rest lives" map from the files there are: a line per top file, then a line per
 * folder with links to its files. `files`: [{ path, title }]. Personal files are never on it. Pure.
 */
export function brainMap(files = []) {
  const live = files.filter(f => f?.path && f.path !== BRAIN_PATH && !isPersonalPath(f.path));
  const link = (f, label = null) => `[${label || f.title || titleOf(f.path, {}, '')}](${relativeLink(BRAIN_PATH, f.path)})`;
  const byTitle = (a, b) => String(a.title ?? a.path).localeCompare(String(b.title ?? b.path));
  const lines = [];
  const used = new Set();
  for (const top of TOP_FILES) {
    const f = live.find(x => x.path === top.path);
    if (!f) continue;
    used.add(f.path);
    lines.push(`- ${top.about} → ${link(f, top.name)}`);
  }
  for (const folder of FOLDERS) {
    const fs = live.filter(f => folderKeyOf(f.path) === folder.key).sort(byTitle);
    if (!fs.length) continue;
    fs.forEach(f => used.add(f.path));
    lines.push(`- ${folder.about} (${folder.key}/) → ${fs.slice(0, 30).map(f => link(f)).join(', ')}${fs.length > 30 ? `, and ${fs.length - 30} more in ${folder.key}/` : ''}`);
  }
  // Folders the team's agent started (GET-1472), by name.
  const custom = [...new Set(live.filter(f => !used.has(f.path)).map(f => folderKeyOf(f.path)).filter(k => k && !FOLDER_KEYS.includes(k)))].sort();
  for (const key of custom) {
    const fs = live.filter(f => folderKeyOf(f.path) === key).sort(byTitle);
    fs.forEach(f => used.add(f.path));
    lines.push(`- ${customFolderLabel(key)} (${key}/) → ${fs.slice(0, 30).map(f => link(f)).join(', ')}${fs.length > 30 ? `, and ${fs.length - 30} more in ${key}/` : ''}`);
  }
  const rest = live.filter(f => !used.has(f.path)).sort(byTitle);
  if (rest.length) lines.push(`- Also → ${rest.slice(0, 20).map(f => link(f, isTopPath(f.path) ? f.path.split('/').pop() : null)).join(', ')}`);
  return lines.join('\n');
}

/**
 * A file merged into a section of a top file (GET-1416): the source's text, its own `# ` title
 * dropped and its headings one level down, under `## <section>` of the target (blocks become `### `
 * entries); its links rewritten to resolve from the target; its Related links into the target's
 * Related, its evidence into the target's. Merging the same text twice adds nothing. Pure.
 */
export function mergeFileText({ targetPath, targetText, sourcePath, sourceText, section, at = new Date() }) {
  const src = parseFile(rewriteLinks(sourceText, { from: targetPath, fromBefore: sourcePath, oldPath: sourcePath, newPath: targetPath }));
  const parts = splitSections(src.body);
  const related = parts.sections.find(x => sameHeading(x.heading, RELATED));
  const links = related ? linksOf(targetPath, related.text).map(l => ({ path: l.path, label: l.label })) : [];
  const evidence = evidenceOfFile(src.meta, src.body);
  const kept = { head: parts.head.replace(/^#\s+.+\n*/, '').trim(), sections: parts.sections.filter(x => !sameHeading(x.heading, RELATED) && !sameHeading(x.heading, EVIDENCE)) };
  const text = demoteHeadings(joinSections(kept)).trim();
  const base = String(targetText ?? '').trim() ? targetText : renderFile({ title: topFileOf(targetPath)?.title ?? titleOf(targetPath, {}, ''), status: src.meta.status ?? 'hypothesis' }, `# ${topFileOf(targetPath)?.title ?? titleOf(targetPath, {}, '')}`);
  let { meta, body } = parseFile(base);
  const tparts = splitSections(body);
  const sec = sectionIn(tparts, section);
  if (text && !sec.text.includes(text)) sec.text = [sec.text.trim(), text].filter(Boolean).join('\n\n');
  body = joinSections(tparts);
  ({ meta, body } = withEvidence(meta, body, { ...evidence, quotes: evidence.quotes?.map(q => ({ text: q.text, label: q.label })), accounts: evidence.accounts?.map(a => a.name) }));
  body = withLinks(targetPath, body, links, null);
  if (src.meta.status === 'proven' && meta.status !== 'proven') meta.status = meta.status ?? 'proven';
  const next = renderFile({ ...meta, updated: new Date(at).toISOString().slice(0, 10) }, body);
  return parseFile(next).body === parseFile(base).body && String(targetText ?? '').trim() ? targetText : next;
}

/** BRAIN.md with its map replaced (the markers added when missing). Pure. */
export function withBrainMap(text, files) {
  const map = brainMap(files);
  const t = String(text ?? '');
  const block = `${MAP_START}\n${map}\n${MAP_END}`;
  if (t.includes(MAP_START) && t.includes(MAP_END)) return t.replace(new RegExp(`${MAP_START}[\\s\\S]*?${MAP_END}`), () => block);
  return `${t.replace(/\s+$/, '')}\n\n## Where the rest lives\n\n${block}\n`;
}

/** A member's own instructions file as it starts: brain/people/<name>.md, private to them. Pure. */
export function personalText({ name = null, at = new Date() } = {}) {
  return renderFile({ title: name ? `${name}'s instructions` : 'Your instructions', updated: new Date(at).toISOString().slice(0, 10) }, `# ${name ? `${name}'s instructions` : 'Your instructions'}

Only you and your agent read this file. Your agent reads it after [the brain](../BRAIN.md).

## Goal

## Priorities

## Time zone

## How I want things done
`);
}
