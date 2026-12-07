// What the CRM did not know, over a window (GET-416).
//
// The section of the revenue report that opens a customer's eyes is not the funnel — they have
// a funnel — it is the gap between what their CRM says and what their conversations say. The
// worker's onboarding email computed a version of this (revenueReport.mjs, per contact id,
// LLM-narrated, sent once, never read again). The agent has never had it as a tool, so the
// report could only gesture at it. This is that gap, computed in code, over a window, as named
// accounts with the buyer's own words, for `present_document` blocks.
//
// Every finding here is one shape: RECORD versus REALITY.
//
//   activity_by_source     what happened, and how much of it the CRM holds vs. what came from
//                          the inbox and the notetaker only — the headline share
//   commitments_unfiled    promises made on calls and in email, open, by who owes them — the
//                          tasks that exist in the graph and in nobody's CRM
//   questions_unanswered   a buyer asked something on a call and nothing went back to them
//   risks_in_conversation  an objection, a competitor, a customer saying they may leave —
//                          said on a call, invisible to any CRM field
//   going_dark             accounts with an open deal and no inbound for more than quiet_after_days
//   close_dates_slipped    deals whose close date the CRM moved twice or more in the window (close_date_moves)
//   expansion_unpitched    customers who asked for a product and have no open deal for it
//
// Rules the revenue report already holds to, held here too: NULL never zero when a source is
// not connected; every list carries its n; `supports` says which sections the data can carry;
// nothing is summed into a headline the data does not support. Reads are indexed (half-open
// ranges on `property`, never `LIKE`; by entity id in batches, never a workspace scan).

import { pageAll } from './pageAll.mjs';
import { filterDerivedForViewer, TEAM_VIEWER, closeDateMoves, CLOSE_DATE_SLIPPED_MIN_MOVES, METRICS, loadMetricSettings, metricSettings } from '@useroothq/core';
import { isTouch } from './activityKinds.mjs';

const DAY = 86_400_000;
// Going dark uses the workspace's quiet_after_days (brain/METRICS.md, GET-1826): the same number as quiet
// deals everywhere else. Here it is read on the buyer's side, the last inbound touch, since an account
// going dark is about whether they answer.
export const GOING_DARK_DAYS = metricSettings(null).quiet_after_days;
// By prefix with LIKE, served by claims_ws_property_pattern under any collation (GET-1798). The old
// half-open range [prefix., prefix/) only held under C collation and matched nothing on en_US.utf8.
const range = (q, prefix) => q.like('property', `${prefix}.%`);
const val = (v) => (v && typeof v === 'object' && 'value' in v ? v.value : v);
const pct = (n, d) => (d > 0 ? Math.round((n / d) * 1000) / 10 : null);

/** The CRM-sourced observation sources. Anything else reached the graph without the CRM. */
const CRM_SOURCES = new Set(['hubspot', 'pipedrive', 'salesforce', 'attio', 'gohighlevel', 'crm', 'import']);

const PROVIDER_LABEL = { hubspot: 'HubSpot', pipedrive: 'Pipedrive', salesforce: 'Salesforce', attio: 'Attio', gohighlevel: 'GoHighLevel' };

export async function buildCrmCoverage(supabase, workspaceId, { sinceDays = 30, viewer = TEAM_VIEWER, now = Date.now(), settings = null } = {}) {
  const darkDays = (settings ? metricSettings(settings) : await loadMetricSettings(supabase, workspaceId)).quiet_after_days;
  const since = new Date(now - sinceDays * DAY).toISOString();
  const caveats = [];

  // WHICH CRM THIS IS. A report that says "the CRM" where it could say "HubSpot" reads as a
  // template, and where it says both it reads as two systems — the first run printed a source
  // column carrying "HubSpot" on one row and "CRM" on the next for the same records.
  const { data: crmRow } = await supabase.from('crm_sync_configs')
    .select('provider').eq('workspace_id', workspaceId).limit(1).maybeSingle();
  const providerKey = String(crmRow?.provider ?? '').toLowerCase() || null;
  const crm = providerKey ? (PROVIDER_LABEL[providerKey] ?? providerKey) : null;

  // ── Accounts: the spine, one paged read the CS page already makes ──
  const rows = await pageAll(() => supabase.from('entity_list_rows')
    .select('entity_id, name, domain, open_deals, won_deals, last_activity_at, last_inbound_at, owner_name, cs')
    .eq('workspace_id', workspaceId).eq('kind', 'account').order('entity_id', { ascending: true }));
  const account = new Map((rows ?? []).map(r => [r.entity_id, r]));
  const nameOf = (id) => account.get(id)?.name ?? null;

  // ── People → account, so a claim on a person lands on its account ──
  const edges = await pageAll(() => supabase.from('relationships')
    .select('from_entity_id, to_entity_id').eq('workspace_id', workspaceId).eq('type', 'works_at')
    .is('valid_to', null).order('id', { ascending: true }));
  const companyOf = new Map();
  for (const e of edges ?? []) if (account.has(e.to_entity_id)) companyOf.set(e.from_entity_id, e.to_entity_id);
  const accountOf = (id) => (account.has(id) ? id : companyOf.get(id) ?? null);

  // ── 1. Activity in the window, by source ──
  // What the CRM holds is what arrived FROM the CRM; the rest came from Gmail, the notetaker,
  // LinkedIn. The share is the headline of the coverage section.
  const obs = await pageAll(() => supabase.from('observations')
    .select('id, entity_id, property, source, observed_at')
    .eq('workspace_id', workspaceId).eq('kind', 'event').gte('observed_at', since)
    .order('observed_at', { ascending: false }).order('id', { ascending: false }));
  const touches = (obs ?? []).filter(isTouch);
  const bySource = new Map();
  for (const t of touches) bySource.set(t.source ?? 'unknown', (bySource.get(t.source ?? 'unknown') ?? 0) + 1);
  const inCrm = touches.filter(t => CRM_SOURCES.has(String(t.source ?? '').toLowerCase())).length;
  const activity_by_source = {
    total: touches.length,
    in_crm: inCrm,
    not_in_crm: touches.length - inCrm,
    not_in_crm_pct: pct(touches.length - inCrm, touches.length),
    rows: [...bySource.entries()].map(([source, count]) => ({ source, count, in_crm: CRM_SOURCES.has(source.toLowerCase()) })).sort((a, b) => b.count - a.count),
  };
  if (!touches.length) caveats.push(`No conversations recorded in the last ${sinceDays} days, so the coverage share cannot be computed.`);
  // WHEN ALMOST EVERYTHING CAME FROM THE CRM, COVERAGE IS NOT THE FINDING.
  //
  // On a workspace whose calls and email are logged in the CRM, `not_in_crm_pct` is near zero
  // and reads as "nothing is missing" — which is false in the way that matters. The CRM holds
  // those conversations as TEXT it cannot query: the risks, commitments and asks inside them
  // exist in no field, no filter and no report. The honest headline there is the structured
  // signal, not the file location, and the skill is told which one this workspace is.
  const crmShare = pct(inCrm, touches.length);
  if (crmShare != null && crmShare >= 80) {
    caveats.push(`${crmShare}% of the conversations in this window were logged in the CRM, so "not in the CRM" is not the finding here. `
      + 'The finding is that the CRM stores them as text it cannot query: lead with the structured signal inside them '
      + '(risks, commitments, questions, expansion asks) and say plainly that no CRM field holds any of it.');
  }
  // Last real touch per account, for going-dark and unanswered questions.
  const lastTouchOf = new Map();
  for (const t of touches) {
    const a = accountOf(t.entity_id); if (!a) continue;
    const at = Date.parse(t.observed_at);
    if (!lastTouchOf.has(a) || at > lastTouchOf.get(a)) lastTouchOf.set(a, at);
  }

  // ── 2. Commitments made in the window and still open — the tasks nobody filed ──
  const actionRows = await pageAll(() => range(supabase.from('claims')
    .select('entity_id, property, value, computed_at, supporting_observation_ids')
    .eq('workspace_id', workspaceId).is('invalid_at', null), 'action_item')
    .gte('computed_at', since).order('computed_at', { ascending: false }).order('id', { ascending: false }));
  const commitments = [];
  for (const r of actionRows ?? []) {
    const v = r.value ?? {};
    if ((v.status ?? 'open') !== 'open' || !v.title) continue;
    const said = v.occurred_at ?? v.recorded_at ?? r.computed_at;
    if (Date.parse(said) < Date.parse(since)) continue;
    commitments.push({
      account_id: accountOf(r.entity_id), account: nameOf(accountOf(r.entity_id)),
      title: String(v.title).slice(0, 160), owner: v.owner_kind === 'user' ? 'us' : 'them',
      said_at: said, source: v.source_kind ?? v.source ?? null, source_title: v.source_title ?? null,
      due: v.due_phrase ?? null, deal_id: v.deal_id ?? null,
    });
  }
  const ours = commitments.filter(c => c.owner === 'us');
  const commitments_unfiled = {
    n: ours.length, theirs_n: commitments.length - ours.length,
    by_source: countBy(ours, c => c.source ?? 'unknown'),
    rows: ours.slice(0, 40),
    // Honest about what this is: promises the graph extracted from calls and email. Whether a
    // matching task exists in the CRM is not checked — the CRM's tasks are not synced.
    note: 'Commitments extracted from calls and email that are still open. Whether the CRM holds a matching task is not checked; CRM tasks are not synced.',
  };

  // ── 3. Questions a buyer asked and nobody answered ──
  const qRows = (obs ?? []).filter(o => o.property === 'question.asked');
  const questions = [];
  if (qRows.length) {
    const qIds = new Set(qRows.slice(0, 500).map(q => q.id));
    const { data: full } = await supabase.from('observations').select('id, entity_id, value, observed_at')
      .eq('workspace_id', workspaceId).in('id', [...qIds]);
    for (const q of (full ?? []).filter(r => qIds.has(r.id))) {
      const a = accountOf(q.entity_id);
      const askedAt = Date.parse(q.observed_at);
      const answered = (lastTouchOf.get(a) ?? 0) > askedAt + DAY;   // any real touch after the ask counts as answered
      if (answered) continue;
      questions.push({ account_id: a, account: nameOf(a), text: String(val(q.value)?.text ?? val(q.value) ?? '').slice(0, 200), asked_at: q.observed_at, days_open: Math.round((now - askedAt) / DAY) });
    }
  }
  const questions_unanswered = { n: questions.length, rows: questions.sort((a, b) => b.days_open - a.days_open).slice(0, 30) };

  // ── 4. Risks said in conversation — no CRM field holds these ──
  const noteRows = await pageAll(() => range(supabase.from('claims')
    .select('id, entity_id, property, value, valid_from, computed_at')
    .eq('workspace_id', workspaceId).is('invalid_at', null), 'note')
    .gte('valid_from', since).order('valid_from', { ascending: false }).order('id', { ascending: false }));
  const readable = await filterDerivedForViewer(supabase, workspaceId, noteRows ?? [], viewer);
  const RISK = new Set(['objection', 'competitor', 'risk_signal']);
  const EXP = 'expansion_signal';
  const risks = [], asks = [];
  for (const r of readable) {
    const v = r.value ?? {}; const m = v.metadata ?? {};
    const cat = String(v.category ?? '').toLowerCase();
    const a = accountOf(r.entity_id);
    if (!a) continue;
    if (cat === 'competitor' && m.stance === 'past_failure') continue;
    if (cat === 'objection' && ['resolved', 'addressed', 'closed'].includes(String(m.status ?? '').toLowerCase())) continue;
    const row = { account_id: a, account: nameOf(a), category: cat, text: String(v.content ?? '').slice(0, 200), quote: m.quote ? String(m.quote).slice(0, 200) : null, said_at: m.occurred_at ?? r.valid_from, claim_id: r.id };
    if (RISK.has(cat)) risks.push({ ...row, severity: m.severity ?? m.hardness ?? m.stance ?? null });
    else if (cat === EXP && m.stance === 'asked' && m.product) asks.push({ ...row, product: String(m.product) });
  }
  const risks_in_conversation = {
    n: risks.length, accounts: new Set(risks.map(r => r.account_id)).size,
    by_category: countBy(risks, r => r.category),
    rows: risks.slice(0, 40),
  };

  // ── 5. Going dark: an open deal, and nobody inbound for a month ──
  const dark = [];
  for (const r of account.values()) {
    if (!(Number(r.open_deals) > 0)) continue;
    const last = r.last_inbound_at ? Date.parse(r.last_inbound_at) : (r.last_activity_at ? Date.parse(r.last_activity_at) : NaN);
    if (!Number.isFinite(last)) continue;
    const days = Math.round((now - last) / DAY);
    if (days > darkDays) dark.push({ account_id: r.entity_id, account: r.name, open_deals: Number(r.open_deals), days_quiet: days, owner: r.owner_name ?? null });
  }
  const going_dark = { n: dark.length, rows: dark.sort((a, b) => b.days_quiet - a.days_quiet).slice(0, 30) };

  // ── 6. Close dates the CRM moved twice or more in the window ──
  // Counted with the registry's closeDateMoves (GET-1782), the same count as the audit's PIPE-08: a change of
  // day between consecutive entries, so a sync writing the same date again is not a move. The whole history is
  // read so the value before the window is known and the first move inside it counts.
  const cdRows = await pageAll(() => supabase.from('observations')
    .select('entity_id, value, observed_at').eq('workspace_id', workspaceId).eq('property', 'close_date')
    .order('observed_at', { ascending: true }).order('id', { ascending: true }));
  const history = new Map();
  for (const c of cdRows ?? []) { if (!history.has(c.entity_id)) history.set(c.entity_id, []); history.get(c.entity_id).push({ close_date: val(c.value), changed_at: c.observed_at }); }
  const moves = new Map();
  for (const [id, rows] of history) {
    const m = closeDateMoves(rows, { since });
    if (m.moves >= CLOSE_DATE_SLIPPED_MIN_MOVES) moves.set(id, m);
  }
  const slippedIds = [...moves.keys()];
  const slipped = [];
  if (slippedIds.length) {
    const { data: dealClaims } = await supabase.from('claims').select('entity_id, property, value')
      .eq('workspace_id', workspaceId).is('invalid_at', null).in('entity_id', slippedIds.slice(0, 200)).in('property', ['name', 'value', 'stage']);
    const dealInfo = new Map();
    for (const d of dealClaims ?? []) { const cur = dealInfo.get(d.entity_id) ?? {}; cur[d.property] = val(d.value); dealInfo.set(d.entity_id, cur); }
    const { data: belongs } = await supabase.from('relationships').select('from_entity_id, to_entity_id')
      .eq('workspace_id', workspaceId).eq('type', 'belongs_to').in('from_entity_id', slippedIds.slice(0, 200));
    const acctOfDeal = new Map((belongs ?? []).map(b => [b.from_entity_id, b.to_entity_id]));
    for (const id of slippedIds) {
      const m = moves.get(id); const info = dealInfo.get(id) ?? {};
      slipped.push({ deal_id: id, deal: info.name ?? 'Untitled deal', account: nameOf(acctOfDeal.get(id)) ?? null, value: Number(info.value) || null, stage: info.stage ?? null, moves: m.moves, first: m.first, last: m.last });
    }
  }
  const close_dates_slipped = { n: slipped.length, rows: slipped.sort((a, b) => b.moves - a.moves).slice(0, 30), definition: METRICS.close_date_moves.definition() };

  // ── 7. Expansion they asked for, with no deal open for it ──
  const unpitched = asks.filter(x => !(Number(account.get(x.account_id)?.open_deals) > 0));
  const expansion_unpitched = { n: unpitched.length, rows: unpitched.slice(0, 30) };

  const supports = {
    activity_by_source: touches.length > 0,
    // False when the CRM logged nearly everything: the coverage share is true and misleading.
    coverage_share_is_the_finding: touches.length > 0 && (pct(inCrm, touches.length) ?? 0) < 80,
    commitments_unfiled: (actionRows ?? []).length > 0,
    questions_unanswered: qRows.length > 0,
    risks_in_conversation: readable.length > 0,
    going_dark: account.size > 0,
    close_dates_slipped: (cdRows ?? []).length > 0,
    expansion_unpitched: asks.length > 0,
  };
  if (!(actionRows ?? []).length) caveats.push('No commitments were extracted in the window: either no calls or email were read, or nobody promised anything.');
  if (!(cdRows ?? []).length) caveats.push('No close-date history in the window: the CRM sync may not carry property history for this portal.');

  return {
    window: { since, to: new Date(now).toISOString(), days: sinceDays },
    // Write this name everywhere the report would otherwise say "the CRM".
    crm: crm ?? 'the CRM',
    crm_connected: !!crm,
    accounts: account.size,
    activity_by_source, commitments_unfiled, questions_unanswered, risks_in_conversation,
    going_dark, close_dates_slipped, expansion_unpitched,
    supports,
    provenance: {
      caveats,
      definitions: {
        in_crm: `a conversation logged in ${crm ?? 'the CRM'}; everything else reached the record from the inbox, the notetaker or LinkedIn`,
        going_dark: `an account with an open deal and no inbound touch for more than ${darkDays} days (quiet_after_days)`,
        unanswered: 'a question.asked event on a call with no real touch on the account in the day after',
      },
    },
  };
}

/**
 * Count rows by a key, AND the distinct accounts behind each one.
 *
 * The account count is not decoration: without it the report wrote a table with an Accounts
 * column it had no figures for and filled it with dashes, which reads as missing data rather
 * than as a column that should not exist. A breakdown carries its own denominator.
 */
function countBy(rows, key) {
  const m = new Map();
  for (const r of rows) {
    const k = key(r) ?? 'unknown';
    if (!m.has(k)) m.set(k, { count: 0, accounts: new Set() });
    const g = m.get(k);
    g.count += 1;
    if (r.account_id) g.accounts.add(r.account_id);
  }
  return [...m.entries()]
    .map(([k, g]) => ({ key: k, count: g.count, accounts: g.accounts.size }))
    .sort((a, b) => b.count - a.count);
}
