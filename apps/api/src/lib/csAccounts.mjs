// The Customer Success worklist: who is already a customer, and what is true about them.
//
// A customer is an account with a WON deal. Nothing is declared — no pipeline is mapped to a
// department, no owner is assigned a role — because neither of those facts exists in a CRM we
// can read, and asserting one would make Root the system of record (CLAUDE.md, the CRM line).
// "Has a won deal" is a fact HubSpot already holds, so it is the only definition used here.
//
// Two lists come out of the same pass:
//   · accounts — every customer, ranked by how long since anyone spoke to them
//   · deals    — a customer that ALSO has an open deal, which is an expansion by definition
//
// Read-only. No claims, no observations, no writes of any kind.

import { getSupabaseClient, getPipelineStageStats, typicalDaysFor } from '@useroothq/core';
import { hasListRows } from './listRows.mjs';

const PAGE = 1000;          // PostgREST caps every response at 1000 rows, silently
const DAY = 86_400_000;

/**
 * Every row of a query, paged. PostgREST truncates at 1000 without saying so.
 *
 * Pages after the first are fetched CONCURRENTLY. Sequentially, the deal spine alone — 5,821
 * rows, six pages — cost 4.4 seconds of the 21 this endpoint was taking, and every one of those
 * pages was an independent read waiting on the one before it for no reason. The first page still
 * goes alone, because it is also the answer to "is there a second one?", and most workspaces
 * never have one.
 *
 * Concurrency is deliberately lower than the shared pager's 8: this runs against the same pool
 * every other route shares, and a customer-success page that loads fast by making the pipeline
 * load slowly has not helped anyone.
 */
async function pageAll(makeQuery, { concurrency = 5, cap = 200_000 } = {}) {
  const first = await makeQuery(0, PAGE - 1);
  if (first.error) throw new Error(first.error.message);
  const head = first.data ?? [];
  if (head.length < PAGE) return head;

  const rows = [...head];
  let from = PAGE;
  while (from < cap) {
    const batch = [];
    for (let i = 0; i < concurrency && from < cap; i += 1, from += PAGE) {
      batch.push(makeQuery(from, from + PAGE - 1));
    }
    const results = await Promise.all(batch);
    let last = false;
    for (const r of results) {
      if (r.error) throw new Error(r.error.message);
      const d = r.data ?? [];
      rows.push(...d);
      if (d.length < PAGE) last = true;
    }
    if (last) break;
  }
  return rows;
}

/** Run chunked reads a few at a time. Sequentially, the per-person event pass alone took 44s
 *  on an 800-account workspace; the queries are independent and the database is idle between
 *  them, so a small amount of concurrency is most of the wall clock back. Kept low on purpose:
 *  this runs against the same pool every other route shares. */
async function inParallel(items, size, worker, lanes = 6) {
  const chunks = [];
  for (let i = 0; i < items.length; i += size) chunks.push(items.slice(i, i + size));
  for (let i = 0; i < chunks.length; i += lanes) {
    await Promise.all(chunks.slice(i, i + lanes).map(worker));
  }
}

/**
 * Which product a line item is — the provider's id, never the name a rep typed.
 *
 * MIRRORS `lineItemProduct` in packages/core/src/integrations/crm/index.ts. It is duplicated
 * here only because the core build is unavailable; collapse this into the core import the
 * moment `tsc` can run again. The reasoning (why an id and not a name, why an id-less item
 * keeps its own identity) lives with the original — do not re-derive it here.
 */
function productOf(value) {
  if (!value || typeof value !== 'object') return null;
  const text = (x) => (x == null ? '' : String(x).trim());
  const canonical = text(value.product_name);
  const label = canonical || text(value.name) || text(value.hs_sku);
  const id = text(value.product_key) || text(value.hs_product_id);
  if (id) return { key: `id:${id}`, label: label || id, canonical: !!canonical };
  if (!label) return null;
  return { key: `name:${label.toLowerCase().replace(/\s+/g, ' ')}`, label, canonical: false };
}

/** The latest value per entity from an append-only property log (rows must arrive ascending). */
function latestByEntity(rows) {
  const out = new Map();
  for (const r of rows) out.set(r.entity_id, r.value);   // ascending, so the last write wins
  return out;
}

// NOTE (2026-09-21): `loadCsAccounts` and `loadCsDeals` below no longer back the Customer Success
// page. That surface now reads the CRM's own account-health fields (lib/csHealth.mjs) instead of
// deriving a customer from won deals, because the derivation was wrong by 411 accounts on the one
// portal we can measure. Both are kept because they are the only readers that assemble a customer
// from the substrate alone — the path a workspace with no account-health fields would need — and
// because `loadCsDeals`'s per-pipeline stage medians have no other home yet. `loadCsReasons` IS
// still live: it is the conversation half of every reason on that page.

/**
 * The CS worklist for a workspace.
 *
 * `accounts` is every customer with what we know about them. `openDealsByCompany` counts the
 * deals still running on those accounts — the expansion list — so both chips come from one pass.
 */
/**
 * The customer list, from the flattened rows (GET-319).
 *
 * The original path asked the substrate for everything: every deal entity, then their status
 * observations 200 ids at a time, then their belongs_to edges, then the companies, then the
 * works_at edges, then EVERY person's event rows to find when each account was last spoken to.
 * On a 5,791-deal, 36,000-person workspace that is a few hundred round trips at ~130ms each, and
 * the Customer success tab sat on "Loading…" for most of a minute.
 *
 * entity_list_rows already holds every one of those answers — a deal's status and account, an
 * account's name, people count and last activity — kept current by the same sweep the lists use.
 * This reads them in a handful of calls. Returns null when the workspace has no rows yet, so the
 * caller falls back to the original path rather than showing an empty tab.
 */
async function csSpineFromListRows(workspaceId, supabase) {
  if (!await hasListRows(supabase, workspaceId, 'deal').catch(() => false)) return null;

  // Both reads are independent, and each page costs a round trip (~130ms), so they go together.
  const [dealRows, accountRows] = await Promise.all([
    pageAll((from, to) => supabase
      .from('entity_list_rows').select('entity_id, status, company_id')
      .eq('workspace_id', workspaceId).eq('kind', 'deal').range(from, to)),
    pageAll((from, to) => supabase
      .from('entity_list_rows').select('entity_id, name, domain, industry, people_count, last_activity_at')
      .eq('workspace_id', workspaceId).eq('kind', 'account').range(from, to)),
  ]);

  const wonDeals = new Set();
  const openDeals = new Set();
  const companyOf = new Map();
  for (const d of dealRows) {
    if (d.company_id) companyOf.set(d.entity_id, d.company_id);
    const s = String(d.status ?? '').toLowerCase();
    if (s === 'won') wonDeals.add(d.entity_id);
    else if (s === 'open') openDeals.add(d.entity_id);
  }

  const accounts = new Map(accountRows.map(a => [a.entity_id, a]));

  return { wonDeals, openDeals, companyOf, accounts };
}

export async function loadCsAccounts(workspaceId, { supabase = getSupabaseClient() } = {}) {
  const spine = await csSpineFromListRows(workspaceId, supabase).catch(() => null);
  // 1. Deal outcomes. Asked for by DEAL, never by scanning the observation log: this workspace
  //    holds 765k observations and ordering the whole `property = 'status'` set by date exceeds
  //    Postgres's statement timeout. Entity ids are indexed, so the same answer costs nothing.
  const dealRows = spine ? [] : await pageAll((from, to) => supabase
    .from('entities').select('id')
    .eq('workspace_id', workspaceId).eq('type', 'deal').range(from, to));
  const allDealIds = dealRows.map(r => r.id);
  if (!spine && !allDealIds.length) return { accounts: [] };

  const statusRows = [];
  if (!spine)
  for (let i = 0; i < allDealIds.length; i += 200) {
    statusRows.push(...await pageAll((from, to) => supabase
      .from('observations').select('entity_id, value, observed_at')
      .eq('workspace_id', workspaceId).eq('property', 'status')
      .in('entity_id', allDealIds.slice(i, i + 200)).range(from, to)));
  }
  // Sorted here rather than in the query: the rows are already the small per-deal set, and a
  // date sort in memory is free next to asking Postgres to order a filtered scan of the log.
  statusRows.sort((a, b) => String(a.observed_at).localeCompare(String(b.observed_at)));
  const status = latestByEntity(statusRows);
  const wonDeals = spine ? spine.wonDeals : new Set();
  const openDeals = spine ? spine.openDeals : new Set();
  if (!spine) for (const [id, v] of status) {
    const s = String(v ?? '').toLowerCase();
    if (s === 'won') wonDeals.add(id);
    else if (s === 'open') openDeals.add(id);
  }
  if (!wonDeals.size) return { accounts: [], openDealsByCompany: new Map() };

  // 2. Which account each deal belongs to.
  const dealIds = [...new Set([...wonDeals, ...openDeals])];
  const rels = [];
  if (!spine) for (let i = 0; i < dealIds.length; i += 200) {
    rels.push(...await pageAll((from, to) => supabase
      .from('relationships').select('from_entity_id, to_entity_id')
      .eq('workspace_id', workspaceId).eq('type', 'belongs_to')
      .in('from_entity_id', dealIds.slice(i, i + 200)).range(from, to)));
  }
  const companyOf = spine ? spine.companyOf : new Map(rels.map(r => [r.from_entity_id, r.to_entity_id]));

  // 3. Roll the deals up onto their accounts. An account is a customer the moment one won.
  const byCompany = new Map();
  const get = (cid) => {
    if (!byCompany.has(cid)) byCompany.set(cid, { companyId: cid, wonDeals: 0, openDeals: 0, wonDealIds: [], products: new Map(), contractedValue: 0 });
    return byCompany.get(cid);
  };
  for (const d of wonDeals) { const c = companyOf.get(d); if (!c) continue; const a = get(c); a.wonDeals++; a.wonDealIds.push(d); }
  for (const d of openDeals) { const c = companyOf.get(d); if (!c) continue; if (byCompany.has(c)) get(c).openDeals++; }

  // 4. What each account bought. Line items hang off the WON deals only — an open deal is a
  //    proposal, not a purchase, and counting it would tell a rep they already own something
  //    they are still being sold.
  const wonIds = [...wonDeals];
  const items = [];
  await inParallel(wonIds, 200, async (chunk) => {
    items.push(...await pageAll((from, to) => supabase
      .from('observations').select('entity_id, value')
      .eq('workspace_id', workspaceId).like('property', 'line_item.%')
      .in('entity_id', chunk).range(from, to)));
  });
  for (const li of items) {
    const cid = companyOf.get(li.entity_id);
    if (!cid || !byCompany.has(cid)) continue;
    const p = productOf(li.value);
    if (!p) continue;
    const acct = byCompany.get(cid);
    // A product is owned once, however many line items carry it. The label follows the
    // catalog's name when the sync knew it, and a rep's typing only when it did not.
    const seen = acct.products.get(p.key);
    if (!seen || (p.canonical && !seen.canonical)) acct.products.set(p.key, p);
    const amt = Number(li.value?.amount ?? li.value?.price ?? 0);
    if (Number.isFinite(amt)) acct.contractedValue += amt;
  }

  // 5. Who the account is, and when anyone last spoke to it. Both come from the same views the
  //    rest of the app reads, so a number here can never disagree with the Accounts tab.
  const cids = [...byCompany.keys()];
  const companies = [];
  // Location is the one field the flattened row does not carry, and it is only a subtitle, so it
  // is fetched narrow — never `select *`, whose last_activity_at on this view is an aggregate over
  // every activity of every person at the account (8s on one row, measured).
  await inParallel(cids, 200, async (chunk) => {
    companies.push(...await pageAll((from, to) => supabase
      .from('companies').select(spine ? 'id, location' : 'id, name, domain, industry, location')
      .eq('workspace_id', workspaceId).in('id', chunk).range(from, to)));
  });
  const info = new Map(companies.map(c => [c.id, c]));
  if (spine) {
    for (const cid of cids) {
      const row = spine.accounts.get(cid);
      if (!row) continue;
      const loc = info.get(cid)?.location ?? null;
      info.set(cid, { id: cid, name: row.name, domain: row.domain, industry: row.industry, location: loc });
      const acct = byCompany.get(cid);
      acct.peopleCount = row.people_count ?? 0;
      const at = row.last_activity_at ? Date.parse(row.last_activity_at) : NaN;
      if (Number.isFinite(at)) acct.lastActivityAt = at;
    }
  }

  // Who works there, from `relationships` rather than the `contacts` view. The view assembles
  // each row from identifiers, claims and predictions, and on a workspace this size it times
  // out on as few as 20 companies — measured, a 500 after 8s. The edge table answers the same
  // question in under a second because both of its columns are indexed.
  const worksAt = [];
  if (!spine) for (let i = 0; i < cids.length; i += 200) {
    worksAt.push(...await pageAll((from, to) => supabase
      .from('relationships').select('from_entity_id, to_entity_id')
      .eq('workspace_id', workspaceId).eq('type', 'works_at')
      .in('to_entity_id', cids.slice(i, i + 200)).range(from, to)));
  }
  const companyOfPerson = new Map();
  for (const r of worksAt) {
    companyOfPerson.set(r.from_entity_id, r.to_entity_id);
    const acct = byCompany.get(r.to_entity_id);
    if (acct) acct.peopleCount = (acct.peopleCount ?? 0) + 1;
  }

  // When anyone last spoke to the account. Interactions are filed against the PERSON, never
  // the company, so the account's last touch is the newest across its roster. Asked for by
  // entity id: ordering the workspace's whole event log by date times out, the same way the
  // deal statuses above did.
  const personIds = spine ? [] : [...companyOfPerson.keys()];
  await inParallel(personIds, 200, async (chunk) => {
    const events = await pageAll((from, to) => supabase
      .from('observations').select('entity_id, observed_at')
      .eq('workspace_id', workspaceId).eq('kind', 'event')
      .in('entity_id', chunk).range(from, to));
    for (const e of events) {
      const acct = byCompany.get(companyOfPerson.get(e.entity_id));
      if (!acct) continue;
      const at = e.observed_at ? Date.parse(e.observed_at) : NaN;
      if (Number.isFinite(at) && (!acct.lastActivityAt || at > acct.lastActivityAt)) acct.lastActivityAt = at;
    }
  });

  const now = Date.now();
  const accounts = [...byCompany.values()].map(a => {
    const c = info.get(a.companyId) ?? {};
    return {
      companyId: a.companyId,
      name: c.name ?? null,
      domain: c.domain ?? null,
      industry: c.industry ?? null,
      location: c.location ?? null,
      wonDeals: a.wonDeals,
      openDeals: a.openDeals,
      products: [...a.products.values()].map(p => ({ key: p.key, label: p.label })),
      contractedValue: a.contractedValue || null,
      peopleCount: a.peopleCount ?? 0,
      lastActivityAt: a.lastActivityAt ? new Date(a.lastActivityAt).toISOString() : null,
      // Null, not a big number, when nobody ever spoke to them: "never" and "a long time ago"
      // are different facts and the UI has to be able to say which one it is.
      daysQuiet: a.lastActivityAt ? Math.round((now - a.lastActivityAt) / DAY) : null,
    };
  });

  // Most neglected first, and an account nobody has EVER spoken to sorts above all of them.
  accounts.sort((x, y) => (y.daysQuiet ?? Infinity) - (x.daysQuiet ?? Infinity));

  // The raw sets come back too: the reason engine and the deal list both need them, and
  // recomputing them per caller would walk every deal's outcome three times per request.
  return {
    accounts,
    expansionCount: accounts.filter(a => a.openDeals > 0).length,
    openDeals, companyOf,
    customers: new Set(byCompany.keys()),
    names: new Map(accounts.map(a => [a.companyId, a.name])),
  };
}

// How many other customers must own a product before we will say a peer bought it. This is the
// engine's honest-at-small-N bar (MIN_SAMPLE), not the audit's PEER_MIN of 2: two accounts is
// not a pattern, and a recommendation a rep cannot defend costs more than a row left empty.
const PEER_BAR = 8;

/** Categories of extracted fact worth putting in front of a CS rep. */
const SAYS_SOMETHING = new Set(['pain', 'goal', 'objection', 'competitor', 'budget', 'timeline']);

/** The decision category these suggestions are filed under — never the CRM agent's. */
export const CS_DECISION_CATEGORY = 'cs_suggestion';

/**
 * Why each account is worth a call, strongest reason first.
 *
 * Three tiers, deliberately ranked by how defensible the reason is rather than by any score:
 *   1 owed  — we promised something and never did it. A fact the rep reads aloud.
 *   2 said  — they told us a pain, a goal, an objection. Their words, not our inference.
 *   3 gap   — most customers own this product and they do not.
 *
 * Tier 3 is the weakest on purpose and it is labelled that way in the UI. Measured on a live
 * portal, owning one product predicts owning another at a lift of ~1.0 — which is no signal at
 * all. So a gap is a COVERAGE fact ("22 customers do not have this"), never a prediction that
 * they will buy, and the wording must never imply otherwise.
 */
export async function loadCsReasons(workspaceId, { supabase = getSupabaseClient(), accounts = [] } = {}) {
  const companyIds = accounts.map(a => a.companyId);
  const reasons = new Map(companyIds.map(id => [id, []]));
  if (!companyIds.length) return reasons;

  // ── who belongs to each account, so a fact voiced by a person lands on their company ──
  const staff = [];
  for (let i = 0; i < companyIds.length; i += 200) {
    staff.push(...await pageAll((from, to) => supabase
      .from('relationships').select('from_entity_id, to_entity_id')
      .eq('workspace_id', workspaceId).eq('type', 'works_at')
      .in('to_entity_id', companyIds.slice(i, i + 200)).range(from, to)));
  }
  const companyOfPerson = new Map(staff.map(r => [r.from_entity_id, r.to_entity_id]));
  const claimEntities = [...new Set([...companyIds, ...companyOfPerson.keys()])];

  // ── tier 1 + 2: what we owe them, and what they told us ──
  const claims = [];
  for (let i = 0; i < claimEntities.length; i += 200) {
    claims.push(...await pageAll((from, to) => supabase
      .from('claims').select('entity_id, property, value, computed_at')
      .eq('workspace_id', workspaceId).is('invalid_at', null)
      .in('entity_id', claimEntities.slice(i, i + 200))
      .or('property.like.action_item.*,property.like.note.*').range(from, to)));
  }
  for (const c of claims) {
    const cid = companyOfPerson.get(c.entity_id) ?? (reasons.has(c.entity_id) ? c.entity_id : null);
    if (!cid || !reasons.has(cid)) continue;
    const v = c.value ?? {};
    if (String(c.property).startsWith('action_item.')) {
      // Only what WE owe. What the customer owes us is their to-do, not a reason to call them.
      if (v.owner_kind !== 'user' || (v.status ?? 'open') !== 'open' || !v.title) continue;
      reasons.get(cid).push({ tier: 1, kind: 'owed', text: String(v.title), detail: v.due_phrase ?? null, at: c.computed_at ?? null });
    } else if (v.source === 'signal_extraction' && SAYS_SOMETHING.has(String(v.category ?? '').toLowerCase())) {
      const text = String(v.content ?? '').trim();
      if (!text) continue;
      reasons.get(cid).push({ tier: 2, kind: String(v.category).toLowerCase(), text: text.slice(0, 200), detail: null, at: c.computed_at ?? null });
    }
  }

  // ── tier 3: products most customers own and this one does not ──
  const owners = new Map();                 // product key -> Set(companyId)
  const labels = new Map();                 // product key -> best label seen
  for (const a of accounts) {
    for (const p of a.products) {
      if (!owners.has(p.key)) owners.set(p.key, new Set());
      owners.get(p.key).add(a.companyId);
      if (!labels.has(p.key)) labels.set(p.key, p.label);
    }
  }
  // A product nobody has dismissed, owned by enough OTHER customers to be worth mentioning.
  const dismissed = await loadCsDismissals(workspaceId, { supabase });
  const popular = [...owners.entries()]
    .filter(([key, set]) => set.size >= PEER_BAR && !dismissed.products.has(key))
    .sort((x, y) => y[1].size - x[1].size);

  for (const a of accounts) {
    const own = new Set(a.products.map(p => p.key));
    // An account whose deals were never itemised owns nothing as far as the CRM is concerned.
    // Telling it to buy everything would be an artefact of missing data, not a finding.
    if (!a.products.length) continue;
    for (const [key, set] of popular) {
      if (own.has(key)) continue;
      if (dismissed.pairs.has(`${a.companyId}|${key}`)) continue;
      const peers = [...set].filter(c => c !== a.companyId).length;
      if (peers < PEER_BAR) continue;
      reasons.get(a.companyId).push({
        tier: 3, kind: 'gap', productKey: key,
        text: `Doesn't have ${labels.get(key)}`, detail: `${peers} of your customers do`, at: null,
      });
      break;   // one gap per account: a list of everything they lack is a spreadsheet, not a call
    }
  }

  for (const list of reasons.values()) list.sort((x, y) => x.tier - y.tier);
  return reasons;
}

/** What a human has already said no to — per account+product, and per product workspace-wide. */
export async function loadCsDismissals(workspaceId, { supabase = getSupabaseClient() } = {}) {
  const out = { pairs: new Set(), products: new Set() };
  const { data, error } = await supabase
    .from('ri_decisions').select('entity_id, payload, verdict')
    .eq('workspace_id', workspaceId).eq('category', CS_DECISION_CATEGORY).limit(5000);
  // The table is applied by hand in the dashboard like the other decision tables, so a
  // workspace without it must degrade to "nothing dismissed", never to a failed page.
  if (error) return out;
  for (const r of data ?? []) {
    const key = r.payload?.product_key;
    if (!key) continue;
    // The scope lives in the payload; the verdict column keeps the table's own vocabulary.
    if (r.payload?.scope === 'product') out.products.add(key);
    else if (r.payload?.scope === 'account') out.pairs.add(`${r.entity_id}|${key}`);
  }
  return out;
}

/**
 * Expansion deals that have stopped moving.
 *
 * "Expansion" is not declared anywhere: a deal that is still open on an account which has
 * already bought from us IS an expansion, and that is a fact HubSpot already holds. No pipeline
 * is mapped to a department and no owner is given a role, because neither of those facts exists
 * in a CRM we can read.
 *
 * A deal is slow against ITS OWN pipeline's typical time in that stage, never against one flat
 * bar — a 60-day enterprise stage and a 5-day trial stage are both normal, and comparing them
 * to each other is how a slow motion reads as stalled and a genuinely stuck fast one reads as
 * fine. Where a pipeline has too few finished deals to have an honest median, we say nothing
 * rather than invent a threshold.
 */
export async function loadCsDeals(workspaceId, { supabase = getSupabaseClient(), openDeals, companyOf, customers, names = new Map() } = {}) {
  const ids = [...openDeals].filter(d => { const c = companyOf.get(d); return c && customers.has(c); });
  if (!ids.length) return [];

  const obs = [];
  for (let i = 0; i < ids.length; i += 200) {
    obs.push(...await pageAll((from, to) => supabase
      .from('observations').select('entity_id, property, value, observed_at, raw')
      .eq('workspace_id', workspaceId).in('entity_id', ids.slice(i, i + 200))
      .in('property', ['name', 'stage', 'value', 'pipeline_id'])
      .order('observed_at', { ascending: true }).range(from, to)));
  }

  const deal = new Map(ids.map(id => [id, { dealId: id, companyId: companyOf.get(id), name: null, stage: null, stageAt: null, value: null, pipelineRef: null }]));
  for (const o of obs) {
    const d = deal.get(o.entity_id);
    if (!d) continue;
    if (o.property === 'name') d.name = String(o.value ?? '') || d.name;
    else if (o.property === 'value') { const n = Number(o.value); if (Number.isFinite(n)) d.value = n; }
    else if (o.property === 'stage') { d.stage = String(o.value ?? '') || d.stage; d.stageAt = o.observed_at; }
    else if (o.property === 'pipeline_id') {
      // Unwrapped the same way core pipelineStageStats and the api pipelineScope do it, so all
      // three readers key a deal to its pipeline identically.
      const raw = o.value && typeof o.value === 'object' && 'value' in o.value ? o.value.value : o.value;
      const ref = raw == null ? '' : String(raw).trim();
      if (ref) d.pipelineRef = ref;
    }
  }

  let stats = new Map();
  try { stats = await getPipelineStageStats(supabase, workspaceId); } catch { stats = new Map(); }

  const now = Date.now();
  const rows = [];
  for (const d of deal.values()) {
    if (!d.stageAt) continue;
    const days = Math.round((now - Date.parse(d.stageAt)) / DAY);
    if (!Number.isFinite(days)) continue;
    const typical = typeof typicalDaysFor === 'function' ? typicalDaysFor(stats, d.pipelineRef, d.stage) : null;
    rows.push({
      dealId: d.dealId, companyId: d.companyId, companyName: names.get(d.companyId) ?? null,
      name: d.name, stage: d.stage, value: d.value,
      daysInStage: days,
      // Null means "this pipeline has too few finished deals to say" — which the UI prints as
      // such. A missing median is not a licence to fall back on a flat 30-day rule.
      typicalDays: typical ?? null,
      slow: typical != null && days > typical,
    });
  }
  // Slow first, then longest sitting — the ones nobody has touched rise to the top either way.
  rows.sort((a, b) => (Number(b.slow) - Number(a.slow)) || (b.daysInStage - a.daysInStage));
  return rows;
}
