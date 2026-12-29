// THE REVOPS DOMAINS (GET-1921, decided 2026-12-11).
//
// Root works as the company's RevOps lead, and everything it knows or hears is filed under one of
// these ten domains: our knowledge (the nodes and checks for a domain), the company's memory of it
// (where they stand, what they decided, what we're hearing), the skills that do its jobs, the audit
// areas that measure it and the claim categories that feed it.
//
// This file is the list. It has no imports and touches no database, so the api, worker, MCP and app
// read the same ten ids. Adding a domain is one entry here plus its knowledge, nothing else.
//
// Not to be confused with a claim category's `domain` (account / deal / customer / product in
// db/claimCategories.ts): that says which reader may act on a claim. A RevOps domain says which part
// of the revenue system a thing is about.
//
// `fed_by` keeps evidence honest. A buyer saying "our data is a mess" on a sales call is THEIR pain
// (icp), never the user's own CRM. Own-company domains take evidence about the user's own company only:
// internal calls, Slack, chat, their own audit. Buyer domains are fed by what buyers say.

/** @typedef {'own_company' | 'buyers' | 'both'} FedBy */
/** @typedef {{ id: string, name: string, description: string, fed_by: FedBy }} RevopsDomain */

const d = (id, name, description, fed_by) => Object.freeze({ id, name, description, fed_by });

/** @type {readonly RevopsDomain[]} The ten domains, in the order Root shows them. */
export const REVOPS_DOMAINS = Object.freeze([
  d('crm-data', 'Data and CRM foundation', 'Can we trust the numbers: required fields, duplicates, decay, what is captured and what is missing.', 'own_company'),
  d('icp', 'ICP and targeting', 'Who to go after and who to skip: fit, intent, tiers, and how the ideal customer is drifting.', 'buyers'),
  d('pipeline', 'Pipeline and deals', 'Is there enough pipeline and is it real: coverage, stage conversion, slippage, the deals to work.', 'both'),
  d('forecasting', 'Forecasting', 'What will close this period, how sure we are, and how accurate past calls were.', 'own_company'),
  d('win-loss', 'Win/loss and learning', 'Why deals are won, lost or stall, and what to change in how we sell.', 'buyers'),
  d('lifecycle', 'Customer lifecycle', 'Who renews, who grows, who leaves: handoff, adoption, health, expansion and churn.', 'both'),
  d('operating-model', 'RevOps operating model', 'How mature the revenue team is and what comes next: cadence, process, tools, and governance of AI and agents.', 'own_company'),
  d('metrics', 'Definitions, metrics and benchmarks', 'Do we all mean the same thing, and what is normal: shared definitions first, then benchmarks.', 'own_company'),
  d('capacity', 'Territory, quota and capacity', 'Right team, right size, right patch: territories, quotas, ramp, capacity and org design.', 'own_company'),
  d('ownership', 'Ownership, routing and handoffs', 'Who owns this and what happens next: account ownership, lead routing, rules of engagement, handoffs.', 'own_company'),
]);

export const REVOPS_DOMAIN_IDS = Object.freeze(REVOPS_DOMAINS.map(x => x.id));

const BY_ID = new Map(REVOPS_DOMAINS.map(x => [x.id, x]));

/** The domain for an id, or null. */
export const revopsDomain = (id) => BY_ID.get(id) ?? null;

/** Whether `id` is one of the ten. */
export const isRevopsDomain = (id) => BY_ID.has(id);

// Every GTM audit area (apps/api/src/lib/gtmAudit/rules.mjs AREAS) lands in one domain. A rule takes
// its area's domain, so a new rule in a known area needs nothing here; a new area needs a line.
export const AUDIT_AREA_DOMAINS = Object.freeze({
  icp: 'icp',
  outbound: 'icp',
  pipeline: 'pipeline',
  process: 'pipeline',
  data_hygiene: 'crm-data',
  activity: 'crm-data',
  reporting: 'forecasting',
  renewals: 'lifecycle',
  arr: 'lifecycle',
  ai: 'operating-model',
  lead_flow: 'ownership',
});

/** The domain an audit area belongs to, or null for an area this file does not know. */
export const domainForAuditArea = (area) => AUDIT_AREA_DOMAINS[area] ?? null;

// Which domains each claim category (CLAIM_CATEGORIES and OUR_SIDE_CATEGORIES in db/claimCategories.ts) feeds: one or two, never forced into one.
// Buyer claims feed the buyer domains (icp, win-loss) and the deal they are on; our-side claims feed
// the deal and, for a promise, the handoff that has to keep it.
export const CLAIM_CATEGORY_DOMAINS = Object.freeze({
  status_quo: ['icp'],
  goal: ['icp'],
  pain: ['icp', 'win-loss'],
  objection: ['win-loss', 'pipeline'],
  authority: ['pipeline'],
  budget: ['pipeline', 'forecasting'],
  timeline: ['pipeline', 'forecasting'],
  buying_signal: ['pipeline', 'forecasting'],
  preference: ['pipeline'],
  competitor: ['win-loss', 'icp'],
  discovery: ['icp'],
  relationship: ['pipeline'],
  proficiency: ['lifecycle'],
  adoption: ['lifecycle'],
  seasonality: ['icp', 'forecasting'],
  staff_change: ['pipeline', 'lifecycle'],
  firmographic: ['icp'],
  performance: ['lifecycle'],
  expansion_signal: ['lifecycle'],
  risk_signal: ['lifecycle'],
  tech_stack: ['icp'],
  blocker: ['pipeline'],
  requirement: ['pipeline'],
  general: ['pipeline'],
  our_reply: ['win-loss'],
  our_commitment: ['pipeline', 'ownership'],
  pitch_line: ['win-loss'],
  our_decision: ['pipeline'],
  our_plan: ['pipeline'],
  our_view: ['pipeline', 'forecasting'],
});

/** The domains a claim category feeds; empty for a key this file does not know. */
export const domainsForClaimCategory = (key) => CLAIM_CATEGORY_DOMAINS[key] ?? [];
