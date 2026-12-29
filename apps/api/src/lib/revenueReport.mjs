// Every number in the revenue report, computed once, in code.
//
// ── Why this file exists ──
//
// The report needs roughly forty statistics: stage-by-stage conversion, created pipeline by
// outcome, median cycle length won against lost, stakeholder counts, idle time, coverage
// counts. None of them existed as a primitive, which left the agent to pull raw rows through
// `query` and do the arithmetic itself.
//
// A model computing a median across a hundred and thirty opportunities gets it wrong, and it
// gets it wrong CONFIDENTLY — the same reason `$1.34M` is formatted by the renderer and not
// by the model. Worse, it gets it wrong differently each run, so the same window produces two
// different reports and neither can be checked. So the arithmetic happens here and the model
// is left with the part it is actually good at: choosing the thesis, picking the block, and
// saying what the number means.
//
// ── Four rules this file holds to ──
//
//  1. MEDIANS, never means. One $2M deal in a book of thirty makes an average a lie, and the
//     deals this report is about are exactly the ones that skew.
//  2. NULL, never zero, when we cannot know. A workspace with no notetaker has no meeting
//     data; reporting "0 meetings" states something false, where null states the truth and
//     `supports` tells the skill not to write that section at all.
//  3. Small cohorts carry their own n. Four won deals cannot separate a behaviour from noise,
//     so every cohort statistic ships beside the count it was computed from and the skill is
//     told to say so.
//  4. Leakage is OVERLAPPING EXPOSURE, never a total. One deal can be quiet AND
//     single-threaded, so the patterns double-count on purpose; `additive: false` exists so
//     nobody sums them into a headline number the data does not support.
//
// ── What we deliberately do NOT claim ──
//
// There is no `direction` on an observation, so we cannot know whether an email was ours or
// theirs. "Follow-up latency" is therefore not computable here, and is not offered: what we
// compute is the median hours from a meeting to the NEXT RECORDED TOUCH of any kind, named
// exactly that. Measuring something adjacent and labelling it with the thing leadership
// actually asked for is how a report loses the right to be trusted.

import { pageAll } from './pageAll.mjs';
import { buildOutcomeLedger } from './outcomeLedger.mjs';
import { scopeToPipeline, latestPipelineIdByDeal, effectivePipelineRef, MIN_SAMPLE } from './pipelineScope.mjs';
import { readPrimaryPipelineRef, winRate, createdToWon, avgDealSize, daysToClose, loadMetricSettings, stageConversion, pipelineCreated, loadOpenedDealOutcomes, loadEntityCountryMap, loadDealCurrencyMap } from '@useroothq/core';
import { isMeeting, isEmail, isCall, isTouch, oneEach } from './activityKinds.mjs';
import { listWorkspaceDeals } from './workspaceDeals.mjs';
import { workspaceFocusCountry, applyFocusCountry } from './focusCountry.mjs';

const DAY = 86400000;

// Enrichment and scoring providers write observations too. They are not a record of a
// conversation, and listing them beside HubSpot and Fellow as "sources analysed" overstates
// what the document read.
const NOT_A_CONVERSATION_SOURCE = new Set([
  'prospeo', 'apollo', 'clearbit', 'clay', 'enrichment', 'icp', 'scoring', 'import', 'system', 'unknown',
]);
// The product names a reader recognises, for the source table.
const SOURCE_LABEL = {
  hubspot: 'HubSpot', gmail: 'Gmail', google: 'Gmail', fellow: 'Fellow', fireflies: 'Fireflies',
  fathom: 'Fathom', recall: 'Root', granola: 'Granola', wispr: 'Wispr Flow', linkedin: 'LinkedIn', calendar: 'Google Calendar',
  smtp: 'Email (IMAP)', slack: 'Slack', pipedrive: 'Pipedrive',
};
const HOUR = 3600000;

// ── Small stats helpers ─────────────────────────────────────────────────────

const nums = (xs) => xs.filter((x) => typeof x === 'number' && Number.isFinite(x));

/** The median, or null on an empty set. Never 0 — see rule 2. */
function median(xs) {
  const v = nums(xs).sort((a, b) => a - b);
  if (!v.length) return null;
  const mid = v.length >> 1;
  return v.length % 2 ? v[mid] : (v[mid - 1] + v[mid]) / 2;
}
const sum = (xs) => nums(xs).reduce((a, b) => a + b, 0);
const round1 = (n) => (n == null ? null : Math.round(n * 10) / 10);
/** A rate as a percentage, null when the denominator is zero — not 0%, which reads as a finding. */
const pct = (n, d) => (d > 0 ? Math.round((n / d) * 1000) / 10 : null);

/** The gap between two cohorts, expressed the way a reader compares them. */
function gap(a, b) {
  if (a == null || b == null) return null;
  if (b === 0) return null;
  return round1(a / b);
}

// ── The stage ladder ────────────────────────────────────────────────────────

// The canonical ladder, in order. A workspace names its own stages (workspace_stages.label)
// and maps each to one of these, so the funnel is reported in the team's own words while the
// ORDER comes from here. Terminal ranks are excluded from the funnel: "closed_lost" is an
// outcome, not a step somebody advances through.
const LADDER = [
  'identified', 'connected', 'interested', 'meeting_booked', 'discovery', 'demo', 'negotiation', 'closed_won',
];
const TERMINAL = new Set(['closed_lost', 'disqualified', 'churned']);

// ── Reading the stage history ───────────────────────────────────────────────

/**
 * An account's stage history, oldest first. `pipeline_stage` claims are temporal, so the
 * superseded ones ARE the history of how the account moved — which is the whole reason this
 * is answerable here and not in a CRM, where the current stage overwrites the last one.
 */
function stageTimeline(claims) {
  return (claims ?? [])
    .map((c) => ({
      stage: typeof c.value === 'string' ? c.value : (c.value?.value ?? c.value?.stage ?? null),
      at: new Date(c.valid_from ?? c.computed_at ?? 0).getTime(),
      until: c.invalid_at ? new Date(c.invalid_at).getTime() : null,
    }))
    .filter((s) => s.stage && Number.isFinite(s.at))
    .sort((a, b) => a.at - b.at);
}


// ── The funnel, read from the deals themselves ───────────────────────────────
//
// ⚠️ WHY THIS DOES NOT USE `workspace_stages`.
//
// The funnel used to be computed from `pipeline_stage` claims on ACCOUNTS, mapped onto our
// canonical ladder through the workspace's stage vocabulary. Two things were wrong with
// that on real data. Accounts carry ONE stage claim each, so there was no movement to
// measure and conversion was withheld everywhere. And the vocabularies do not match: one
// production workspace defines Qualification · Discovery · Demo · Proposal · Negotiation
// while its deals move through Appointment Scheduled · Qualified To Buy · Presentation
// Scheduled · Decision Maker Bought-In · Contract Sent. Only "Closed Won" appears in both.
// Forcing one onto the other would have reported a funnel the customer does not have.
//
// So the ladder is derived from the DEALS. Every deal's stage history is an ordered walk,
// and a stage's position is its median index across all of them — which yields the team's
// real funnel, in the team's own words, with conversion between the steps they actually
// use. No mapping, no vocabulary to maintain, and it works for any CRM that reports a
// stage label.
//
// One more thing the deals carry that accounts do not: a pipeline. A CRM with a Sales
// pipeline and an Expansion pipeline has two ladders, and stage labels repeat across them
// ("Prospecting/Lead" is the first step of both), so ranking every deal's walk in one pool
// merges two funnels into one that nobody runs. The walks are therefore narrowed to the
// workspace's PRIMARY pipeline before the ladder is derived (crm_sync_configs
// .primary_pipeline_ref, the CRM's own id, the literal `default` on HubSpot; the rule is
// scopeToPipeline in pipelineScope.mjs). Two defaults in that rule are deliberate. No
// primary ref recorded means no filter, which is this funnel exactly as it was before
// pipelines had an identity. And a deal with no `pipeline_id` observation is KEPT: older
// deals predate the sync writing that property, and the primary pipeline is by a wide margin
// where a deal we cannot place actually sits, so dropping the unknowns would empty the
// funnel on precisely the workspaces with the most history. The payload says which pipeline
// the funnel describes (`funnel_pipeline`, `funnel_scoped`) and the caveats say that
// unknown counts as primary.

/** The deal funnel: core's stage conversion, the one definition (GET-1930). */
export const dealFunnel = stageConversion;

/**
 * Rebuild the outcome ledger when it is missing or stale. Never fatal: a report that can
 * still describe coverage, the funnel and the open book is worth handing over, and the
 * cohort sections will simply mark themselves unsupported.
 */
export async function ensureLedger(supabase, workspaceId, { maxAgeMs = 24 * 60 * 60 * 1000 } = {}) {
  try {
    const { data } = await supabase.from('deal_outcomes')
      .select('derived_at')
      .eq('workspace_id', workspaceId)
      .order('derived_at', { ascending: false })
      .limit(1);
    const newest = data?.[0]?.derived_at ? new Date(data[0].derived_at).getTime() : null;
    if (newest && Date.now() - newest < maxAgeMs) return { rebuilt: false };
    return { rebuilt: true, ...(await buildOutcomeLedger(workspaceId, { supabase })) };
  } catch (err) {
    return { rebuilt: false, error: err?.message ?? String(err) };
  }
}

/**
 * The CRM's own id for the workspace's primary pipeline, or null.
 *
 * Null means "apply no pipeline filter", which is the funnel exactly as it was before
 * pipelines had an identity, so a workspace that has not synced since then reads the same
 * as it always did. The column itself may not exist yet on a database the migration has not
 * reached (it is applied by hand); that arrives as a select error, and a missing column is
 * not a reason to fail the report. A workspace holds one config per provider, so the newest
 * row carrying a value wins.
 */
// Read through core's one definition (see @useroothq/core db/crmPipelineRef), so this report and the
// deal list can never disagree about which pipeline is primary for a workspace.

// ── The payload ─────────────────────────────────────────────────────────────

/**
 * Build every figure the revenue report needs for one workspace and one window.
 *
 * Returns a payload whose shape the skill can rely on, with `supports` naming which sections
 * the data can actually carry. Nothing here narrates; nothing here formats. Raw numbers with
 * a stated unit, because the renderer formats once and correctly.
 */
function visibleByScope(scope) {
  const book = Array.isArray(scope?.book) ? new Set(scope.book) : null;
  const hidden = Array.isArray(scope?.hidden) && scope.hidden.length ? new Set(scope.hidden) : null;
  if (!book && !hidden) return () => true;
  return (...ids) => {
    const present = ids.filter(Boolean);
    if (!present.length) return true;
    if (hidden && present.some((id) => hidden.has(id))) return false;
    if (book && !present.every((id) => book.has(id))) return false;
    return true;
  };
}

export async function buildRevenueReportPayload(supabase, workspaceId, { months = 6, scope = {} } = {}) {
  const to = Date.now();
  const from = to - months * 30 * DAY;
  const fromIso = new Date(from).toISOString();
  const isVisible = visibleByScope(scope);

  // The ledger is this report's input, and NOTHING builds it on a schedule — its only caller
  // is an HTTP route with `?rebuild=1`, so `deal_outcomes` was empty in every production
  // workspace and half this report would have reported itself unsupported forever. So the
  // report ensures its own input: rebuilt when the table is empty for this workspace or the
  // last derivation is over a day old. It is idempotent and takes well under a second on
  // real data, and a stale ledger is worse than a slow call — it reports last week's win
  // rate as this week's.
  await ensureLedger(supabase, workspaceId);

  // The cohort spine. deal_outcomes is derived with point-in-time correctness by
  // outcomeLedger — outcome, when it opened, when it closed, what it was worth — so the
  // report reads it rather than re-deriving the same thing a second, divergent way.
  // The market the workspace works (GET-318) — the same setting the lists follow, so a report and
  // the list it came from cannot disagree about which deals count.
  const focusCountry = await workspaceFocusCountry(supabase, workspaceId);
  const [rawOutcomes, rawOpenedOutcomes, { data: stages }, recordedPrimaryRef] = await Promise.all([
    pageAll(() => applyFocusCountry(supabase.from('deal_outcomes')
      .select('entity_id, deal_id, outcome_key, outcome, opened_at, closed_at, value_usd, features_at, country')
      .eq('workspace_id', workspaceId)
      .gte('closed_at', fromIso), focusCountry)
      .order('closed_at', { ascending: true })
      .order('entity_id', { ascending: true })),
    // Separate opened-in-window cohort for pipelineCreated so older deals closing in-window do not
    // inflate created pipeline (GET-1937; read via core).
    loadOpenedDealOutcomes(supabase, workspaceId, { fromIso, focusCountry }),
    supabase.from('workspace_stages')
      .select('key, label, canonical, sort_order, kind')
      .eq('workspace_id', workspaceId)
      .order('sort_order', { ascending: true }),
    readPrimaryPipelineRef(supabase, workspaceId),
  ]);

  const deals = (rawOutcomes ?? []).filter((d) => isVisible(d.deal_id, d.entity_id));
  const openedOutcomes = (rawOpenedOutcomes ?? []).filter((d) => isVisible(d.deal_id, d.entity_id));
  const stageRows = stages ?? [];

  // Every account that either closed in the window or is still open, so the funnel and the
  // recovery set are read off the same history.
  // The deals' own stage walks, which is where real movement lives. Preferred over the
  // account-level claims below wherever a workspace's CRM sends deals.
  const rawDealEnts = await pageAll(() => supabase.from('entities')
    .select('id').eq('workspace_id', workspaceId).eq('type', 'deal').order('id', { ascending: true }));
  const dealEnts = rawDealEnts.filter((e) => isVisible(e.id));
  const dealStageObs = dealEnts.length
    ? await pageAll(() => supabase.from('observations')
        .select('entity_id, value, raw, observed_at, created_at')
        .eq('workspace_id', workspaceId).eq('property', 'stage')
        .order('observed_at', { ascending: true }).order('id', { ascending: true }))
    : [];
  const dealIdSet = new Set(dealEnts.map((e) => e.id));
  // Which pipeline each deal sits in, by the CRM's own id, newest write per deal. Read only
  // when there is a primary pipeline to narrow to: with no ref there is no filter, and the
  // query would be a round-trip spent on nothing.
  const pipelineObs = recordedPrimaryRef && dealEnts.length
    ? await pageAll(() => supabase.from('observations')
        .select('entity_id, value, observed_at, created_at')
        .eq('workspace_id', workspaceId).eq('property', 'pipeline_id')
        .order('observed_at', { ascending: true }))
    : [];
  // The primary pipeline's deals only. See the header above: a deal with no known pipeline
  // counts as primary, and no ref means nothing is filtered.
  // A recorded primary that holds no deal (HubSpot's untouched `default`) gives way to the
  // pipeline the deals are actually in (GET-1822).
  const pipelineByDeal = latestPipelineIdByDeal(pipelineObs.filter((o) => dealIdSet.has(o.entity_id)));
  const { ref: primaryRef, replaced: primaryReplaced } = effectivePipelineRef(pipelineByDeal, recordedPrimaryRef);
  const scopedStageObs = scopeToPipeline(
    dealStageObs.filter((o) => dealIdSet.has(o.entity_id)),
    pipelineByDeal,
    primaryRef,
  );
  const crmFunnel = scopedStageObs.length ? dealFunnel(scopedStageObs) : null;

  const stageClaims = await pageAll(() => supabase.from('claims')
    .select('entity_id, value, valid_from, invalid_at, computed_at')
    .eq('workspace_id', workspaceId)
    .eq('property', 'pipeline_stage')
    .order('valid_from', { ascending: true }).order('id', { ascending: true }));

  // The fallback is a funnel of ACCOUNTS. `pipeline_stage` also sits on people (every contact at
  // a won account reads closed_won), and counting them printed a funnel of contacts as though it
  // were deals (GET-1822). Companies only.
  const companyIds = new Set((await pageAll(() => supabase.from('entities')
    .select('id').eq('workspace_id', workspaceId).eq('type', 'company').order('id', { ascending: true })))
    .filter((e) => isVisible(e.id))
    .map((e) => e.id));
  const byEntity = new Map();
  for (const c of (stageClaims ?? []).filter((x) => companyIds.has(x.entity_id))) {
    if (!byEntity.has(c.entity_id)) byEntity.set(c.entity_id, []);
    byEntity.get(c.entity_id).push(c);
  }

  const entityIds = [...new Set([...deals.map((d) => d.entity_id), ...byEntity.keys()])];

  // Activity and stakeholders. Both directions on `relationships`: when the deal sits on a
  // company its contacts point AT it, and when it sits on a person the edge points away at
  // their employer. Querying one direction returns nothing on real data.
  // Activity is read WORKSPACE-WIDE, not restricted to the accounts carrying a stage.
  //
  // The first version filtered by `entity_id IN (deal accounts)` and reported 0 emails, 0
  // meetings and 0% linked on a workspace holding 71,589 observations. Two reasons it was
  // wrong: an observation about a conversation is attached to the PERSON, not the company the
  // deal sits on; and coverage is a question about the whole backfill ("8,462 emails came in")
  // rather than about the deal cohort. Per-account activity is indexed below from the same
  // rows, so this costs one pass, not two.
  //
  // GET-269: only CONVERSATIONS (`interaction.*`) and only as far back as a metric needs — the
  // earliest window deal's open date, a month of lead-in, never past three years — read newest
  // first on a unique key. Reading every observation oldest-first hit pageAll's 200k ceiling on
  // a CRM-sized workspace and dropped the NEWEST rows: the very window being reported on.
  const earliestOpen = Math.min(from, ...deals.map((d) => new Date(d.opened_at ?? d.closed_at).getTime()).filter(Number.isFinite));
  const lookbackIso = new Date(Math.max(to - 36 * 30 * DAY, earliestOpen - 30 * DAY)).toISOString();
  const [rawObs, rawEdgesIn, edgesOut] = await Promise.all([
    pageAll(() => supabase.from('observations')
      .select('id, entity_id, property, source, kind, external_id, observed_at, created_at')
      .eq('workspace_id', workspaceId)
      .like('property', 'interaction.%')
      .gte('observed_at', lookbackIso)
      .order('observed_at', { ascending: false })
      .order('id', { ascending: false })),
    pageAll(() => supabase.from('relationships')
      .select('from_entity_id, to_entity_id, type, valid_from')
      .eq('workspace_id', workspaceId).eq('type', 'works_at')
      .order('id', { ascending: true })),
    Promise.resolve([]),
  ]);

  // Scope interactions and works_at edges so hidden accounts and private contacts never contribute
  // to activity counts or fallback funnel coverage (GET-1937).
  const employerByPerson = new Map();
  for (const e of rawEdgesIn ?? []) {
    if (!employerByPerson.has(e.from_entity_id)) employerByPerson.set(e.from_entity_id, []);
    employerByPerson.get(e.from_entity_id).push(e.to_entity_id);
  }
  const obs = (rawObs ?? []).filter((o) => {
    if (!isVisible(o.entity_id)) return false;
    const employers = employerByPerson.get(o.entity_id);
    if (employers?.length && employers.every((co) => !isVisible(co))) return false;
    return true;
  });
  const edgesIn = (rawEdgesIn ?? []).filter((e) => isVisible(e.from_entity_id, e.to_entity_id));

  const obsByEntity = new Map();
  for (const o of obs ?? []) {
    if (!obsByEntity.has(o.entity_id)) obsByEntity.set(o.entity_id, []);
    obsByEntity.get(o.entity_id).push(o);
  }
  // A conversation is filed on the PERSON; an account's activity is its own plus its people's.
  const peopleAt = new Map();
  for (const e of edgesIn ?? []) {
    if (!peopleAt.has(e.to_entity_id)) peopleAt.set(e.to_entity_id, new Set());
    peopleAt.get(e.to_entity_id).add(e.from_entity_id);
  }
  const accountObs = (id) => oneEach([id, ...(peopleAt.get(id) ?? [])].flatMap((m) => obsByEntity.get(m) ?? []));
  // Stakeholders per account, from works_at edges in BOTH directions. When the deal sits on a
  // company its contacts point at it; when it sits on a person — which is how most CRMs send
  // it — the edge points away, at their employer. Querying one direction finds nothing at all
  // on real data, which is how the ledger caught this first.
  const idSet = new Set(entityIds);
  const contactCount = new Map();
  for (const e of [...(edgesIn ?? []), ...(edgesOut ?? [])]) {
    for (const side of [e.to_entity_id, e.from_entity_id]) {
      if (idSet.has(side)) contactCount.set(side, (contactCount.get(side) ?? 0) + 1);
    }
  }

  // Meeting / email / call / touch are read from the activity's property (activityKinds.mjs):
  // a CRM delivers every kind under one source name, so the source cannot say which it was.
  const at = (o) => new Date(o.observed_at ?? o.created_at ?? 0).getTime();

  // ── §02 Coverage ──────────────────────────────────────────────────────────
  //
  // This section is load-bearing rather than informational: it decides which of the sections
  // below may be written at all. A workspace with no notetaker has no behavioural data, and
  // the honest move is to say so here and omit those sections, not to fill them from the
  // sources that did connect.
  const bySource = new Map();
  for (const o of obs ?? []) {
    const k = o.source || 'unknown';
    const t = at(o);
    const cur = bySource.get(k) ?? { source: k, observations: 0, first: null, last: null };
    cur.observations += 1;
    if (t) {
      cur.first = cur.first == null ? t : Math.min(cur.first, t);
      cur.last = cur.last == null ? t : Math.max(cur.last, t);
    }
    bySource.set(k, cur);
  }
  const windowObs = oneEach((obs ?? []).filter((o) => at(o) >= from));
  const meetingTotal = windowObs.filter(isMeeting).length;
  const emailTotal = windowObs.filter(isEmail).length;
  const callTotal = windowObs.filter(isCall).length;
  // "Linked" = an account carrying a pipeline stage that we also hold activity for. A stage
  // with no activity behind it is a CRM row nobody has touched, and that gap is itself one of
  // the report's findings rather than a defect in the measurement.
  const linked = entityIds.filter((id) => accountObs(id).length > 0).length;

  // `opportunities_open` is filled in after the open book is built, below.
  const coverage = {
    window: { from: new Date(from).toISOString(), to: new Date(to).toISOString(), months },
    // Every account that has ever carried a stage, and the subset still live. The demo's
    // "137 OPPORTUNITIES" means the live book, so both are named rather than one number
    // doing duty for two questions.
    opportunities_ever: entityIds.length || null,
    emails: emailTotal || null,
    meetings: meetingTotal || null,
    calls: callTotal || null,
    records_linked_pct: pct(linked, entityIds.length),
    // WHAT THE REPORT WAS READ FROM, and nothing else (GET-416).
    //
    // `source` on an observation names whatever wrote the row, which includes enrichment
    // providers: the first real report listed "Prospeo, 30 observations" beside HubSpot and
    // Fellow as though a contact-enrichment lookup were a conversation source. It also carried
    // raw keys a reader does not recognise. So each source is labelled for a person, the ones
    // that carry no conversation are separated out, and both lists keep their span.
    sources: [...bySource.values()]
      .filter((s) => !NOT_A_CONVERSATION_SOURCE.has(String(s.source).toLowerCase()))
      .sort((a, b) => b.observations - a.observations)
      .map((s) => ({
        source: SOURCE_LABEL[String(s.source).toLowerCase()] ?? s.source,
        key: s.source,
        observations: s.observations,
        first: s.first ? new Date(s.first).toISOString() : null,
        last: s.last ? new Date(s.last).toISOString() : null,
      })),
    // Named so the report can say what else is connected without listing it as a source it read.
    other_providers: [...bySource.values()]
      .filter((s) => NOT_A_CONVERSATION_SOURCE.has(String(s.source).toLowerCase()))
      .sort((a, b) => b.observations - a.observations)
      .map((s) => ({ source: SOURCE_LABEL[String(s.source).toLowerCase()] ?? s.source, observations: s.observations })),
  };

  // ── §03 The funnel ────────────────────────────────────────────────────────
  //
  // Entered / advanced / conversion / median days in stage, read off the stage HISTORY rather
  // than the current snapshot. `advanced` counts accounts that reached any later rank — not
  // "is now later", which would miss every account that advanced and then lost.
  const labelFor = new Map(stageRows.map((s) => [s.canonical, s.label]));
  const rank = new Map(LADDER.map((c, i) => [c, i]));
  const canonOf = new Map(stageRows.map((s) => [s.key, s.canonical]));
  const canon = (raw) => {
    const v = String(raw ?? '').toLowerCase();
    return canonOf.get(v) ?? (rank.has(v) || TERMINAL.has(v) ? v : null);
  };

  const stageStats = new Map(LADDER.map((c) => [c, { entered: 0, advanced: 0, days: [] }]));
  // How many accounts we ever saw MOVE. On a CRM sync that writes only the current stage
  // there is no history at all, every account shows one claim, and "advanced" is zero for
  // structural reasons rather than commercial ones. Reporting that as 0% conversion states
  // something false and alarming, so conversion is withheld unless movement was observed.
  let movedAccounts = 0;
  for (const [id, claims] of byEntity) {
    const tl = stageTimeline(claims).map((s) => ({ ...s, canon: canon(s.stage) })).filter((s) => s.canon);
    if (!tl.length) continue;
    const maxRank = Math.max(...tl.map((s) => rank.get(s.canon) ?? -1));
    if (new Set(tl.map((s) => s.canon)).size > 1) movedAccounts += 1;
    const seen = new Set();
    for (const s of tl) {
      const r = rank.get(s.canon);
      if (r == null || seen.has(s.canon)) continue;
      seen.add(s.canon);
      const st = stageStats.get(s.canon);
      st.entered += 1;
      if (maxRank > r) st.advanced += 1;
      // Time in stage: until the next claim superseded it, or until it closed.
      const next = tl.find((o) => o.at > s.at);
      const end = s.until ?? next?.at ?? null;
      if (end && end > s.at) st.days.push((end - s.at) / DAY);
    }
    void id;
  }
  // With no observed movement anywhere, the funnel can still say how many accounts sit at
  // each stage — that much is true — but not how many advanced.
  const hasStageHistory = (crmFunnel?.moved ?? 0) > 0 || movedAccounts > 0;
  const accountFunnel = LADDER
    .map((c) => {
      const s = stageStats.get(c);
      return {
        canonical: c,
        stage: labelFor.get(c) ?? c.replace(/_/g, ' '),
        entered: s.entered,
        advanced: hasStageHistory ? s.advanced : null,
        conversion_pct: hasStageHistory ? pct(s.advanced, s.entered) : null,
        median_days: round1(median(s.days)),
      };
    })
    // A stage nobody ever entered is not a row — it is a stage this team does not use.
    .filter((r) => r.entered > 0);

  // The deals' funnel wins when there is one: it is the team's own stage names with real
  // movement behind them, where the account-level version is a snapshot of where records sit.
  // Also preserve single-stage CRM funnels when observed transitions (e.g., Proposal open -> won) occurred (GET-1937).
  const useCrmFunnel = (crmFunnel?.rows?.length ?? 0) >= 2 || ((crmFunnel?.rows?.length ?? 0) === 1 && (crmFunnel?.moved ?? 0) > 0);
  const funnelRows = useCrmFunnel ? crmFunnel.rows : accountFunnel;
  const funnelSource = useCrmFunnel ? 'crm_deals' : 'account_stage_claims';
  // Whether the funnel above was narrowed to the primary pipeline's deals. False with no
  // primary ref, because nothing was filtered, and false on the account-claim fallback, which
  // knows nothing about pipelines even when the workspace has named one.
  const funnelScoped = primaryRef != null && funnelSource === 'crm_deals';
  // How many deals' walks the funnel rests on, so a rate can carry its n. Null on the
  // fallback: accounts are not deals, and those rows already carry `entered`.
  const funnelDeals = funnelSource === 'crm_deals' ? crmFunnel.deals : null;
  // Under the floor, the RATES go and the COUNTS stay. A conversion percentage from six deals is
  // arithmetic on anecdotes, and shipping it beside its n still invites it into a sentence; how
  // many deals reached each stage is an observation, and stays true at any size.
  const funnelThin = funnelDeals != null && funnelDeals < MIN_SAMPLE;
  const funnel = funnelThin
    ? funnelRows.map((r) => ({ ...r, advanced: null, conversion_pct: null }))
    : funnelRows;

  // ── §01 / §03 Created pipeline by outcome (computed after open deals load below) ─

  // ── §05 / §06 Cohort behaviour ────────────────────────────────────────────
  //
  // Computed from the raw timeline, NOT from deal_outcomes.features_at — those features are
  // bucketed strings ("3-5 stakeholders") because the ICP model fits categoricals, and a
  // bucket cannot produce a median. Same source material, different arithmetic.
  const cohortStats = (rows) => {
    const cycle = [], meets = [], stake = [], toNext = [], idle = [];
    let multi = 0, withMeeting = 0;
    for (const d of rows) {
      const open = new Date(d.opened_at ?? d.closed_at).getTime();
      const close = new Date(d.closed_at).getTime();
      // A cycle under a day is not a fast deal, it is a missing opened date. Before the CRM
      // sync captured `createdate`, a deal's only timestamps were written minutes apart by
      // the sync itself, and the median came out as "0 days" — which states that these deals
      // closed the same day they began. Unknown is the honest answer, and `n` beside the
      // median already tells the reader how many deals it rests on.
      const days = (close - open) / DAY;
      if (Number.isFinite(open) && Number.isFinite(close) && days >= 1) cycle.push(days);

      const live = accountObs(d.entity_id)
        .filter((o) => { const t = at(o); return t >= open && t <= close && isTouch(o); })
        .sort((a, b) => at(a) - at(b));
      const mtgs = live.filter(isMeeting);
      meets.push(mtgs.length);
      if (mtgs.length) withMeeting += 1;

      const n = contactCount.get(d.entity_id) ?? 0;
      stake.push(n);
      if (n >= 3) multi += 1;

      // Hours from a meeting to the next recorded touch of ANY kind. Not "follow-up
      // latency" — we have no direction on an observation and will not imply one.
      for (const m of mtgs) {
        const nxt = live.find((o) => at(o) > at(m));
        if (nxt) toNext.push((at(nxt) - at(m)) / HOUR);
      }
      // The longest silence while the deal was live, per deal — then the median of THOSE.
      //
      // The first version pushed every consecutive gap into one pool and took the median of
      // all of them, which is a different question and answers 0 on any workspace whose
      // history arrived as a bulk backfill: hundreds of rows share a timestamp, so the
      // typical gap is nothing while the real silences are weeks long. It reported "longest
      // silence: 0 days" for both cohorts, which is not a thin finding but a false one.
      let worst = null;
      for (let i = 1; i < live.length; i++) {
        const g = (at(live[i]) - at(live[i - 1])) / DAY;
        if (worst == null || g > worst) worst = g;
      }
      // Same guard as the cycle length: this is a metric in DAYS, so a gap measured in
      // minutes between two rows a sync wrote together is not a silence. Reporting it as
      // "0 days" says the account was never quiet, which is the opposite of unknown.
      if (worst != null && worst >= 1) idle.push(worst);
    }
    return {
      n: rows.length,
      median_cycle_days: round1(median(cycle)),
      median_meetings: round1(median(meets)),
      median_stakeholders: round1(median(stake)),
      multithreaded_pct: pct(multi, rows.length),
      had_meeting_pct: pct(withMeeting, rows.length),
      median_hours_to_next_touch: round1(median(toNext)),
      median_idle_gap_days: round1(median(idle)),
    };
  };

  const cohorts = {
    won: cohortStats(deals.filter((d) => d.outcome === 'won')),
    lost: cohortStats(deals.filter((d) => d.outcome === 'lost')),
    no_decision: cohortStats(deals.filter((d) => d.outcome === 'no_decision')),
  };
  // Lost and no-decision are held apart everywhere else on principle, but a behavioural
  // comparison needs a counterweight with enough rows to mean anything, so §05 compares won
  // against "did not close" and says so.
  const notWon = cohortStats(deals.filter((d) => d.outcome === 'lost' || d.outcome === 'no_decision'));

  // §05 separators and §06 velocity are the same comparison read two ways: what winners do
  // differently, and how long everything takes. Both are ASSOCIATIONS across cohorts and are
  // labelled as such — never as cause.
  const separators = [
    { signal: 'Stakeholders engaged (median)',            won: cohorts.won.median_stakeholders,           not_won: notWon.median_stakeholders,           unit: 'count' },
    { signal: 'Multi-threaded (3+ stakeholders)',         won: cohorts.won.multithreaded_pct,             not_won: notWon.multithreaded_pct,             unit: 'pct' },
    { signal: 'Meetings held (median)',                   won: cohorts.won.median_meetings,               not_won: notWon.median_meetings,               unit: 'count' },
    { signal: 'Hours from meeting to next touch (median)', won: cohorts.won.median_hours_to_next_touch,   not_won: notWon.median_hours_to_next_touch,     unit: 'count' },
    { signal: 'Longest silence while live (median days)', won: cohorts.won.median_idle_gap_days,          not_won: notWon.median_idle_gap_days,          unit: 'days' },
  ].map((r) => ({ ...r, ratio: gap(r.not_won, r.won) })).filter((r) => r.won != null || r.not_won != null);

  const velocity = [
    { metric: 'Days open to close (median)', won: cohorts.won.median_cycle_days, not_won: notWon.median_cycle_days, unit: 'days' },
    { metric: 'Longest silence (median days)', won: cohorts.won.median_idle_gap_days, not_won: notWon.median_idle_gap_days, unit: 'days' },
    { metric: 'Hours to next touch after a meeting', won: cohorts.won.median_hours_to_next_touch, not_won: notWon.median_hours_to_next_touch, unit: 'count' },
  ].map((r) => ({ ...r, difference: r.won != null && r.not_won != null ? round1(r.not_won - r.won) : null }))
   .filter((r) => r.won != null || r.not_won != null);

  // ── §04 / §07 Open pipeline, and where it leaks ───────────────────────────
  //
  // The patterns are applied to what is STILL OPEN, which is the only part anybody can act
  // on. A retrospective that stops at "here is what went wrong" gives a leader nothing to do
  // on Monday.
  const closedIds = new Set(deals.map((d) => d.entity_id));
  const open = [];
  const openFrom = (id, activity, extra) => {
    const touches = activity.filter(isTouch).sort((x, y) => at(x) - at(y));
    const lastTouch = touches.length ? at(touches[touches.length - 1]) : null;
    return {
      entity_id: id,
      days_quiet: lastTouch ? round1((to - lastTouch) / DAY) : null,
      meetings: activity.filter(isMeeting).length,
      has_activity: touches.length > 0,
      ...extra,
    };
  };
  let openWorkspaceDeals = [];
  if (dealEnts.length) {
    // GET-269: a workspace with CRM deals leaks DEALS, not people's stage claims. Each open deal
    // is judged on its own people (the roster) and its account; days in stage come from its own
    // stage history.
    const lastStageAt = new Map();
    for (const o of dealStageObs) lastStageAt.set(o.entity_id, new Date(o.observed_at ?? o.created_at).getTime());
    // Normalized country from entity_list_rows via core when focus_country is active (GET-1937).
    const countryByEntity = focusCountry ? await loadEntityCountryMap(supabase, workspaceId) : new Map();
    const rawOpenDeals = await listWorkspaceDeals(supabase, workspaceId, { status: 'open', requireCompany: false });
    openWorkspaceDeals = rawOpenDeals.filter((d) => {
      if (!isVisible(d.id, d.company_id)) return false;
      if (!focusCountry) return true;
      const c = countryByEntity.get(d.id) ?? (d.company_id ? countryByEntity.get(d.company_id) : null) ?? null;
      return c == null || c === focusCountry;
    });
    for (const d of openWorkspaceDeals) {
      // Filter deal roster by visibility scope so hidden contacts never inflate stakeholder count
      // or hide single_threaded leakage flags (GET-1937).
      const visibleRoster = d.roster_ids.filter((id) => isVisible(id));
      const roster = visibleRoster.length ? visibleRoster : (d.company_id ? [...(peopleAt.get(d.company_id) ?? [])] : []);
      const activity = [
        ...(d.company_id ? (obsByEntity.get(d.company_id) ?? []) : []),
        ...roster.flatMap((m) => obsByEntity.get(m) ?? []),
      ];
      const since = lastStageAt.get(d.id);
      open.push(openFrom(d.company_id ?? d.id, activity, {
        deal_id: d.id,
        deal_name: d.name,
        stage: d.stage ?? 'Open',
        stage_canonical: null,
        days_in_stage: since ? round1((to - since) / DAY) : null,
        stakeholders: visibleRoster.length || (d.company_id ? (contactCount.get(d.company_id) || (peopleAt.get(d.company_id)?.size ?? 0)) : 0),
      }));
    }
  } else {
    for (const [id, claims] of byEntity) {
      if (closedIds.has(id) || !isVisible(id)) continue;
      const tl = stageTimeline(claims).map((s) => ({ ...s, canon: canon(s.stage) })).filter((s) => s.canon);
      if (!tl.length) continue;
      const last = tl[tl.length - 1];
      if (TERMINAL.has(last.canon) || last.canon === 'closed_won') continue;
      open.push(openFrom(id, accountObs(id), {
        stage: labelFor.get(last.canon) ?? last.canon.replace(/_/g, ' '),
        stage_canonical: last.canon,
        days_in_stage: round1((to - last.at) / DAY),
        stakeholders: contactCount.get(id) ?? 0,
      }));
    }
  }

  // ── §01 / §03 Created pipeline by outcome (GET-1930, GET-1937) ────────────
  // Deals OPENED during the window (decided + still-open), never the closed-at cohort.
  // Keyed by deal identity (`deal_id` / `outcome_key`), never account `entity_id`, so multiple
  // deals at one account never overwrite each other. Resolve each decided CRM deal's native
  // currency claim so cross-currency amounts are never silently summed.
  const decidedDealIds = [...new Set([...deals, ...openedOutcomes].filter((d) => d.deal_id && Number(d.value_usd) > 0).map((d) => d.deal_id))];
  const currencyByDeal = await loadDealCurrencyMap(supabase, workspaceId, decidedDealIds);
  const currencyOfOutcome = (d) => (Number(d.value_usd) > 0 ? ((d.deal_id ? currencyByDeal.get(d.deal_id) : null) || 'USD') : null);

  const openedById = new Map();
  for (const d of openedOutcomes) {
    const t = d.opened_at ? Date.parse(d.opened_at) : NaN;
    if (Number.isFinite(t) && (t < from || t > to)) continue;
    const key = d.deal_id ?? d.outcome_key ?? `${d.entity_id}|${d.opened_at ?? ''}|${d.closed_at ?? ''}`;
    openedById.set(key, { value_usd: d.value_usd, outcome: d.outcome, currency: currencyOfOutcome(d) });
  }
  for (const d of openWorkspaceDeals) {
    if (openedById.has(d.id)) continue;
    const t = d.opened_at ? Date.parse(d.opened_at) : NaN;
    if (Number.isFinite(t) && t >= from && t <= to) {
      const cur = d.currency ? String(d.currency).trim().toUpperCase() : null;
      openedById.set(d.id, { value_usd: d.value, outcome: 'open', currency: Number(d.value) > 0 ? (cur || 'USD') : null });
    }
  }
  const openedDeals = [...openedById.values()];
  const createdCurrencies = [...new Set(openedDeals.filter((d) => Number(d.value_usd) > 0 && d.currency).map((d) => d.currency))].sort();
  const wonCurrencies = [...new Set(deals.filter((d) => d.outcome === 'won' && Number(d.value_usd) > 0).map(currencyOfOutcome).filter(Boolean))].sort();
  const lostCurrencies = [...new Set(deals.filter((d) => d.outcome === 'lost' && Number(d.value_usd) > 0).map(currencyOfOutcome).filter(Boolean))].sort();
  const noDecisionCurrencies = [...new Set(deals.filter((d) => d.outcome === 'no_decision' && Number(d.value_usd) > 0).map(currencyOfOutcome).filter(Boolean))].sort();
  const allCurrencies = [...new Set([...createdCurrencies, ...wonCurrencies, ...lostCurrencies, ...noDecisionCurrencies])].sort();
  const createdMixedCurrency = createdCurrencies.length > 1;
  const wonMixedCurrency = wonCurrencies.length > 1;
  const lostMixedCurrency = lostCurrencies.length > 1;
  const noDecisionMixedCurrency = noDecisionCurrencies.length > 1;
  const ratioMixedCurrency = allCurrencies.length > 1;
  const createdNonUsd = createdCurrencies.length === 1 && createdCurrencies[0] !== 'USD';
  const wonNonUsd = wonCurrencies.length === 1 && wonCurrencies[0] !== 'USD';
  const anyNonUsd = allCurrencies.length === 1 && allCurrencies[0] !== 'USD';
  const created = pipelineCreated(
    createdMixedCurrency ? openedDeals.map((d) => ({ value_usd: null, outcome: d.outcome })) : openedDeals,
  );
  const createdValue = createdMixedCurrency ? 0 : (created.created_usd ?? 0);
  const byOutcome = created.by_outcome;

  // Each pattern is a named, observable failure mode with a threshold drawn from the won
  // cohort where one exists, so the rule is the team's own behaviour rather than a
  // best-practice number from a blog post.
  // Gone quiet is the registry's quiet_deals, at the workspace's quiet_after_days (GET-1826), the same
  // number the audit, the deals list and the skills use. A deal never touched is the no_activity pattern.
  const settings = await loadMetricSettings(supabase, workspaceId);
  const quietThreshold = settings.quiet_after_days;
  const PATTERNS = [
    { key: 'gone_quiet',       label: `No recorded activity for over ${quietThreshold} days`, test: (a) => a.days_quiet != null && a.days_quiet > quietThreshold },
    { key: 'single_threaded',  label: 'Single-threaded — fewer than 3 stakeholders',           test: (a) => a.stakeholders < 3 },
    { key: 'no_meeting',       label: 'No meeting ever recorded',                              test: (a) => a.meetings === 0 },
    { key: 'stage_stalled',    label: 'Sitting in one stage longer than the won median cycle', test: (a) => cohorts.won.median_cycle_days != null && a.days_in_stage != null && a.days_in_stage > cohorts.won.median_cycle_days },
    { key: 'no_activity',      label: 'In the CRM with no activity of any kind',               test: (a) => !a.has_activity },
  ];
  const leakage = PATTERNS.map((p) => {
    const hit = open.filter(p.test);
    return { pattern: p.label, key: p.key, deals: hit.length, accounts: hit.map((a) => a.entity_id).slice(0, 25) };
  }).filter((r) => r.deals > 0).sort((a, b) => b.deals - a.deals);

  // The recovery set: open accounts carrying more than one pattern at once. One flag is a
  // maybe; two on the same deal is a deal in trouble.
  const recovery = open
    .map((a) => ({ ...a, flags: PATTERNS.filter((p) => p.test(a)).map((p) => p.key) }))
    .filter((a) => a.flags.length >= 2)
    .sort((a, b) => b.flags.length - a.flags.length || (b.days_quiet ?? 0) - (a.days_quiet ?? 0))
    .slice(0, 12);

  coverage.opportunities_open = open.length || null;

  // ── §08 Win/loss, teased only ─────────────────────────────────────────────
  const winloss = {
    wins: deals.filter((d) => d.outcome === 'won').length,
    losses: deals.filter((d) => d.outcome === 'lost').length,
    no_decision: deals.filter((d) => d.outcome === 'no_decision').length,
    no_decision_value_usd: noDecisionMixedCurrency ? null : (sum(deals.filter((d) => d.outcome === 'no_decision').map((d) => Number(d.value_usd))) || null),
    lost_value_usd: lostMixedCurrency ? null : (sum(deals.filter((d) => d.outcome === 'lost').map((d) => Number(d.value_usd))) || null),
  };

  // ── §01 The headline ──────────────────────────────────────────────────────
  const wonDeals = deals.filter((d) => d.outcome === 'won');
  const lostDeals = deals.filter((d) => d.outcome === 'lost');
  const wonValue = wonMixedCurrency ? 0 : sum(wonDeals.map((d) => Number(d.value_usd)));
  const avgWon = wonMixedCurrency ? { value_usd: null, deals_with_value: 0 } : avgDealSize(wonDeals);
  const wonCycle = daysToClose(wonDeals);
  const lostCycle = daysToClose(lostDeals);
  const headline = {
    pipeline_created_usd: createdValue || null,
    closed_won_usd: wonValue || null,
    avg_deal_size_usd: avgWon.value_usd,
    deals_with_value: avgWon.deals_with_value,
    days_to_close_won: wonCycle.value_days,
    days_to_close_lost: lostCycle.value_days,
    created_to_won_pct: ratioMixedCurrency ? null : createdToWon({ won_usd: wonValue, created_usd: createdValue }).value_pct,
    // Deal COUNT win rate, which is the honest one when values are missing or thin. The registry's (GET-1660).
    win_rate_pct: winRate({ won: winloss.wins, lost: winloss.losses, no_decision: winloss.no_decision }, settings).value_pct,
    open_opportunities: open.length || null,
    recovery_set: recovery.length || null,
  };

  // ── What the data can actually carry ──────────────────────────────────────
  //
  // The skill is told never to write a section this says false. That is the difference
  // between a thin report that admits what is missing and a full one that invented it.
  const hasUsdDecided = !wonMixedCurrency && !lostMixedCurrency && !noDecisionMixedCurrency && !anyNonUsd && deals.some((d) => Number(d.value_usd) > 0);
  const hasUsdCreated = !createdMixedCurrency && !createdNonUsd && openedDeals.some((d) => Number(d.value_usd) > 0);
  const hasValues = !ratioMixedCurrency && (hasUsdDecided || hasUsdCreated);
  const supports = {
    headline: deals.length > 0 || open.length > 0,
    coverage: (obs ?? []).length > 0,
    funnel: funnel.length >= 2 || (funnelSource === 'crm_deals' && funnel.length === 1 && (crmFunnel?.moved ?? 0) > 0),
    // Conversion and median-days rows only mean something once an account has been seen to
    // move between stages.
    funnel_conversion: hasStageHistory && (funnel.length >= 2 || (funnelSource === 'crm_deals' && funnel.length === 1 && (crmFunnel?.moved ?? 0) > 0)) && !funnelThin,
    created_by_outcome: byOutcome.length > 0,
    // Behaviour needs both cohorts, and enough of each to separate a pattern from noise.
    // Five is still thin — the caveat below says so up to ten — but four won deals against
    // three is arithmetic on anecdotes, and a CRO reading "79% of wins were multi-threaded"
    // deserves to know it means three deals out of four.
    separators: cohorts.won.n >= 5 && notWon.n >= 5,
    velocity: cohorts.won.n >= 5 && notWon.n >= 5,
    leakage: leakage.length > 0,
    recovery: recovery.length > 0,
    winloss: winloss.wins + winloss.losses + winloss.no_decision > 0,
    // Dollars, or deal counts only. The skill says which out loud rather than quietly
    // reporting counts where a leader expects money.
    values_in_usd: hasValues,
  };

  return {
    window: coverage.window,
    headline,
    coverage,
    funnel,
    // Which reading the funnel came from, so the report can say whose stage names these are.
    funnel_source: funnelSource,
    // Which pipeline the funnel describes, by the CRM's own id, and whether the rows above
    // were actually narrowed to it. The ref is the workspace's primary pipeline whenever one
    // is recorded; `funnel_scoped` is what says these rows are that pipeline's deals and no
    // other's (it is false on the account-claim fallback, which has no pipeline).
    funnel_pipeline: primaryRef,
    funnel_scoped: funnelScoped,
    // The deals behind the funnel; null when it came from account claims.
    funnel_deals: funnelDeals,
    created_by_outcome: byOutcome,
    cohorts: { ...cohorts, not_won: notWon },
    separators,
    velocity,
    leakage: { additive: false, patterns: leakage },
    recovery,
    winloss,
    supports,
    // Provenance, so §02's honesty layer is structural rather than a promise in prose.
    provenance: {
      observed: 'deal stage history, conversation timestamps by activity type (meeting · call · email), deal rosters and works_at edges — present in a source record',
      derived: 'medians, conversion rates, idle gaps, days in stage — computed from observed facts',
      inferred: 'the won/not-won separators — associations across cohorts, never presented as cause',
      caveats: [
        ...(funnelSource === 'crm_deals' ? ['The funnel is the stage ladder your own deals move through, in your CRM\'s stage names, ordered by where each stage typically appears.'] : []),
        ...(funnelScoped
          ? [`The funnel covers deals in the primary pipeline (${primaryRef}) only; deals in any other pipeline are left out of it. A deal whose pipeline is not recorded is counted as primary.`]
          : []),
        ...(funnelScoped && primaryReplaced
          ? [`The pipeline your CRM marks as primary (${recordedPrimaryRef}) has none of your deals, so the funnel follows ${primaryRef}, the pipeline most of your deals are in.`]
          : []),
        // Rule 3, applied to the funnel: a rate from a handful of deals ships beside its count
        // and is named directional, never withheld and never dressed up as a pattern.
        ...(funnelDeals != null && funnelDeals < MIN_SAMPLE
          ? [`Only ${funnelDeals} deals carry the stage history behind this funnel, under the ${MIN_SAMPLE} it takes to call a rate a pattern. Its conversion figures are directional, not conclusive; state the deal count beside any of them.`]
          : []),
        ...(hasStageHistory ? [] : ['No stage HISTORY is recorded — every account carries a single stage claim, so the funnel reports how many accounts sit at each stage and cannot report conversion between them. A CRM sync that writes only the current stage produces this.']),
        ...(ratioMixedCurrency
          ? [`Deals in this revenue window are in multiple currencies (${allCurrencies.join(', ')}) and are never converted: cross-currency totals and ratios are withheld.`]
          : anyNonUsd
            ? [`Deal amounts are in ${allCurrencies[0]} as the CRM holds them, not converted: monetary fields carry ${allCurrencies[0]}.`]
            : []),
        ...(hasValues || ratioMixedCurrency || anyNonUsd ? [] : ['No deal values in the record: every figure is a deal COUNT, and dollars need a CRM or Stripe connected.']),
        ...(cohorts.won.n < 10
          ? [`Only ${cohorts.won.n} won deals and ${notWon.n} that did not close in this window. Every behavioural comparison is directional, not conclusive — state the counts beside any percentage drawn from them.`]
          : []),
        'Leakage patterns overlap by design; one deal can carry several, so they never sum to a total.',
        '"Hours to next touch" counts any recorded conversation in either direction; it is not a follow-up latency.',
      ],
    },
  };
}
