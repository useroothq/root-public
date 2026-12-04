// Revenue numbers for a window, counted in code.
//
// ── Why this file exists ──
//
// "Report me on the pipeline last 7 days" is the most natural question anyone asks this
// product, and until now nothing could answer it without the model doing arithmetic. `pipeline`
// is a snapshot with no window; `query` takes `since_days` but returns raw observations, which
// leaves the model counting rows in its head. That is the exact failure `revenueReport.mjs` was
// written to end: a model counting gets it wrong confidently, and differently every run.
//
// So a question about a window gets its numbers here, and the model is left with the parts it
// is good at: picking the block and saying what the number means (`present_answer`).
//
// ── Not a tool per question ──
//
// A handful of MEASURES, each groupable a few ways, over any window. "Meetings this month",
// "what closed this week", "touches by channel since Monday" and "where is the pipeline
// sitting" are all combinations of the same parameters. A new question should be a new
// combination, never a new function.
//
// ── Rules this file holds to (the same ones as revenueReport.mjs) ──
//
//  1. Calendar days in the operator's timezone. "Last 7 days" is today and the six days before
//     it, and a bucket labelled Sep 5 holds what happened on Sep 5 where they are.
//  2. Every result carries the PREVIOUS window of the same length, because a number with no
//     comparison is a number nobody can read.
//  3. The rows arrive labelled for a chart, and `suggested_block` names which block their
//     shape fits. The form follows from the data rather than from the wording of the question.
//  4. No direction on an observation, so a touch is ours OR theirs, and the definition says so.

import { definitionsFor } from '@useroothq/core';
import { pageAll } from './pageAll.mjs';
import { ensureLedger } from './revenueReport.mjs';
import { workspaceFocusCountry, applyFocusCountry } from './focusCountry.mjs';

const DAY = 86400000;

export const MEASURES = ['touches', 'stage_moves', 'pipeline_by_stage', 'deals_closed', 'new_accounts', 'tasks_created', 'signals_raised'];

const GROUPS = {
  touches:           ['day', 'week', 'channel', 'type', 'source'],
  stage_moves:       ['stage', 'day', 'week'],
  pipeline_by_stage: ['stage'],
  deals_closed:      ['outcome', 'day', 'week'],
  new_accounts:      ['day', 'week', 'type'],
  // What Root did with what it read (GET-416): the commitments it filed as tasks, and the
  // signals it raised — by where they came from, so a report can say "23 tasks from 14 calls".
  tasks_created:     ['source', 'owner', 'person', 'day', 'week'],
  signals_raised:    ['kind', 'source', 'day', 'week'],
};
const DEFAULT_GROUP = {
  touches: 'day', stage_moves: 'stage', pipeline_by_stage: 'stage', deals_closed: 'outcome', new_accounts: 'day',
  tasks_created: 'source', signals_raised: 'kind',
};

// What each measure means lives in the semantic layer (GET-1660), one definition for every number.
const DEFINITIONS = definitionsFor(MEASURES);

// ── Touches ─────────────────────────────────────────────────────────────────

// Signals and bookkeeping, not conversations. Counting an email OPEN as a touch would triple
// the number in any workspace with open tracking, and a reader asking "how active were we"
// means conversations.
const NOT_A_TOUCH = new Set([
  'email_opened', 'linkedin_post_engagement', 'enrichment_run', 'added_to_campaign', 'deal_won', 'deal_lost',
  // Product use from PostHog (GET-751): their activity in the product, not a conversation with us.
  'signed_up', 'product_used',
]);

/** 'interaction.email_sent' → 'email_sent'; anything that is not an interaction → null. */
export function touchType(property) {
  const m = /^interaction\.(.+)$/.exec(String(property ?? ''));
  return m ? m[1] : null;
}

export function isTouch(property) {
  const t = touchType(property);
  return Boolean(t) && !NOT_A_TOUCH.has(t);
}

/** The channel a touch travelled on, by its type. */
export function channelOf(type) {
  const t = String(type ?? '');
  if (/^meeting/.test(t)) return 'meeting';
  if (/^call/.test(t)) return 'call';
  if (/^linkedin/.test(t)) return 'linkedin';
  if (/^email|reply$/.test(t)) return 'email';
  return 'other';
}

const CHANNEL_LABEL = { email: 'Email', linkedin: 'LinkedIn', meeting: 'Meetings', call: 'Calls', other: 'Other' };

// The product names a reader recognises. Internal keys ("v1_compat") fall through to a
// sentence-cased version of themselves rather than appearing raw.
const SOURCE_LABEL = {
  gmail: 'Gmail', linkedin: 'LinkedIn', hubspot: 'HubSpot', attio: 'Attio', fireflies: 'Fireflies',
  fathom: 'Fathom', recall: 'Root', granola: 'Granola', wispr: 'Wispr Flow', fellow: 'Fellow', google_calendar: 'Google Calendar', instantly: 'Instantly',
  heyreach: 'HeyReach', lead_list: 'Lead list', 'closed-deals-import': 'Closed-deals import',
};

/** 'meeting_booked' → 'Meeting booked'. */
export function humanize(key) {
  const s = String(key ?? '').replace(/[_-]+/g, ' ').trim();
  return s ? s[0].toUpperCase() + s.slice(1) : 'Unknown';
}

// ── Calendar arithmetic ─────────────────────────────────────────────────────

const DAY_FORMAT = new Map();

/** The calendar day an instant falls on, in a timezone, as YYYY-MM-DD. */
export function dayKey(ms, timeZone = 'UTC') {
  let f = DAY_FORMAT.get(timeZone);
  if (!f) {
    const opts = { year: 'numeric', month: '2-digit', day: '2-digit' };
    try { f = new Intl.DateTimeFormat('en-CA', { ...opts, timeZone }); }
    catch { f = new Intl.DateTimeFormat('en-CA', { ...opts, timeZone: 'UTC' }); }
    DAY_FORMAT.set(timeZone, f);
  }
  return f.format(new Date(ms));
}

/** A YYYY-MM-DD key moved by whole days. Calendar arithmetic, independent of any timezone. */
export function addDays(key, n) {
  const [y, m, d] = key.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d) + n * DAY).toISOString().slice(0, 10);
}

/** The Monday that starts the week a day falls in. */
export function weekKey(key) {
  const [y, m, d] = key.split('-').map(Number);
  const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  return addDays(key, -((dow + 6) % 7));
}

/**
 * The current window and the one before it, as calendar days. `days` = 7 is today and the six
 * days before it; the previous window is the seven days before that.
 */
export function windowFor(days, now = Date.now(), timeZone = 'UTC') {
  const to = dayKey(now, timeZone);
  const from = addDays(to, -(days - 1));
  return { from, to, days, prev_from: addDays(from, -days), prev_to: addDays(from, -1), timezone: timeZone };
}

/** Every bucket in the window, in order, so a chart has a column for a day where nothing happened. */
export function timeBuckets(from, to, by) {
  const out = [];
  for (let k = from; k <= to; k = addDays(k, 1)) {
    const b = by === 'week' ? weekKey(k) : k;
    if (out[out.length - 1] !== b) out.push(b);
  }
  return out;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** The label under a column: "Sep 5", or "Wk of Sep 1". */
export function timeLabel(key, by) {
  const [, m, d] = key.split('-').map(Number);
  const day = `${MONTHS[m - 1]} ${d}`;
  return by === 'week' ? `Wk of ${day}` : day;
}

// ── Shaping ─────────────────────────────────────────────────────────────────

const round1 = (n) => Math.round(n * 10) / 10;

/** Percentage change against the previous window, or null when there is nothing to compare to. */
export function changePct(total, previous) {
  if (previous == null || previous === 0) return null;
  return round1(((total - previous) / previous) * 100);
}

/**
 * Which block the SHAPE of the result fits. This is the "not hardcoded" part: nothing here
 * knows what the question was, only whether the rows are a series over time or a set of
 * categories, and how many there are.
 */
export function suggestBlock(by, rows) {
  const n = rows.length;
  // Nothing, or a row of zeros: seven empty columns say nothing a sentence cannot.
  if (!n || rows.every((r) => !r.value)) return 'none';
  const isTime = by === 'day' || by === 'week';
  // Under four points, a chart is a sentence pretending to be one.
  if (n < 4) return 'metrics';
  if (isTime) return n > 14 ? 'line' : 'column';
  return 'bar';
}

/**
 * Rank categories: the biggest first, and a TIE broken by where the category sits in the
 * funnel. Alphabetical tie-breaking put "Contract Sent" ahead of "Appointment Scheduled" in a
 * book where every stage held three deals, which reads as a funnel running backwards.
 */
const byValueThenRank = (rankOf) => (a, b) => {
  const ra = rankOf?.(a.key) ?? Infinity;
  const rb = rankOf?.(b.key) ?? Infinity;
  return (b.value - a.value) || (ra === rb ? 0 : ra < rb ? -1 : 1) || a.label.localeCompare(b.label);
};

/**
 * Split items into the current and previous window, and group the current ones.
 *
 * @param {{at:number, entity?:string, value_usd?:number, [k:string]:any}[]} items
 * @param {object} o
 * @param {string} o.by                      day | week | a category key
 * @param {ReturnType<typeof windowFor>} o.window
 * @param {(it:any)=>string|null} [o.categoryOf]
 * @param {(key:string)=>string} [o.categoryLabel]
 * @param {(key:string)=>number|undefined} [o.rankOf]   tie-break order for categories
 */
export function summarize(items, { by, window, categoryOf = () => null, categoryLabel = humanize, rankOf } = {}) {
  const tz = window.timezone;
  const isTime = by === 'day' || by === 'week';
  const cur = [];
  let previous = 0;
  for (const it of items) {
    if (!Number.isFinite(it.at)) continue;
    const d = dayKey(it.at, tz);
    if (d >= window.from && d <= window.to) cur.push({ ...it, day: d });
    else if (d >= window.prev_from && d <= window.prev_to) previous += 1;
  }

  const groups = new Map();
  const blank = () => ({ value: 0, entities: new Set(), usd: 0, hasUsd: false });
  if (isTime) for (const k of timeBuckets(window.from, window.to, by)) groups.set(k, blank());

  const entities = new Set();
  let usdTotal = 0, anyUsd = false;
  for (const it of cur) {
    const key = by === 'day' ? it.day : by === 'week' ? weekKey(it.day) : (categoryOf(it) ?? 'unknown');
    if (!groups.has(key)) groups.set(key, blank());
    const g = groups.get(key);
    g.value += 1;
    if (it.entity) { g.entities.add(it.entity); entities.add(it.entity); }
    const usd = Number(it.value_usd);
    if (it.value_usd != null && Number.isFinite(usd)) { g.usd += usd; g.hasUsd = true; usdTotal += usd; anyUsd = true; }
  }

  const rows = [...groups.entries()].map(([key, g]) => ({
    key,
    label: isTime ? timeLabel(key, by) : categoryLabel(key),
    value: g.value,
    accounts: g.entities.size,
    ...(g.hasUsd ? { value_usd: Math.round(g.usd) } : {}),
  }));
  if (!isTime) rows.sort(byValueThenRank(rankOf));

  return {
    rows,
    total: cur.length,
    accounts_total: entities.size,
    ...(anyUsd ? { value_usd_total: Math.round(usdTotal) } : {}),
    previous_total: previous,
    change_pct: changePct(cur.length, previous),
  };
}

/** Rows for a point-in-time snapshot: no window, no previous total. */
export function snapshot(items, categoryLabel = humanize, rankOf) {
  const groups = new Map();
  let usdTotal = 0, anyUsd = false;
  for (const it of items) {
    const g = groups.get(it.stage) ?? { value: 0, usd: 0, hasUsd: false };
    g.value += 1;
    if (it.value_usd != null && Number.isFinite(Number(it.value_usd))) {
      g.usd += Number(it.value_usd); g.hasUsd = true; usdTotal += Number(it.value_usd); anyUsd = true;
    }
    groups.set(it.stage, g);
  }
  const rows = [...groups.entries()]
    .map(([key, g]) => ({ key, label: categoryLabel(key), value: g.value, accounts: g.value, ...(g.hasUsd ? { value_usd: Math.round(g.usd) } : {}) }))
    .sort(byValueThenRank(rankOf));
  return {
    rows,
    total: items.length,
    accounts_total: items.length,
    ...(anyUsd ? { value_usd_total: Math.round(usdTotal) } : {}),
    previous_total: null,
    change_pct: null,
  };
}

// ── Stage histories ─────────────────────────────────────────────────────────

const TERMINAL_RE = /closed[\s_-]*won|closed[\s_-]*lost|won$|lost$|disqualif|churn|abandon/i;

// The canonical account ladder, in order — the fallback when a workspace has not ordered its
// own stages. Same ladder revenueReport.mjs reads.
const LADDER = ['identified', 'connected', 'interested', 'meeting_booked', 'discovery', 'demo', 'negotiation', 'closed_won'];

const stageValue = (v) => (typeof v === 'string' ? v : (v?.value ?? v?.stage ?? null));

/**
 * Stage ENTRIES from an ordered history: one per time an entity arrived in a stage, with
 * consecutive repeats collapsed. A re-sync or a re-derivation writes the current stage again,
 * and counting that as a move would inflate every number on a quiet week.
 */
export function stageEntries(rows) {
  const last = new Map();
  const out = [];
  for (const r of rows) {
    const stage = stageValue(r.value);
    const at = new Date(r.at).getTime();
    if (!stage || !Number.isFinite(at) || !r.entity) continue;
    if (last.get(r.entity) === stage) continue;
    last.set(r.entity, stage);
    out.push({ entity: r.entity, stage, at });
  }
  return out;
}

/**
 * Where each stage sits in the funnel, read off the deals' own walks: its median position
 * across every deal that passed through it. The team's real order, in the team's own names,
 * with no vocabulary to maintain — the same derivation the revenue report's funnel uses.
 */
export function stageRanks(entries) {
  const step = new Map();
  const seen = new Map();
  const positions = new Map();
  for (const e of entries) {
    const i = step.get(e.entity) ?? 0;
    step.set(e.entity, i + 1);
    const s = seen.get(e.entity) ?? new Set();
    seen.set(e.entity, s);
    if (s.has(e.stage)) continue;
    s.add(e.stage);
    if (!positions.has(e.stage)) positions.set(e.stage, []);
    positions.get(e.stage).push(i);
  }
  const ranks = new Map();
  for (const [stage, xs] of positions) {
    const v = xs.slice().sort((a, b) => a - b);
    ranks.set(stage, v[v.length >> 1]);
  }
  return ranks;
}

// ── The builder ─────────────────────────────────────────────────────────────

/** Normalise what the model asked for into something this file can answer, noting every change. */
export function resolveRequest({ measure, since_days, group_by, channel } = {}) {
  const notes = [];
  const m = MEASURES.includes(measure) ? measure : null;
  if (!m) return { error: 'unknown_measure', detail: `measure must be one of: ${MEASURES.join(', ')}` };

  const raw = Number(since_days);
  const days = Number.isFinite(raw) ? Math.min(365, Math.max(1, Math.round(raw))) : 7;

  let by = GROUPS[m].includes(group_by) ? group_by : DEFAULT_GROUP[m];
  if (group_by && by !== group_by) notes.push(`${m} cannot be grouped by "${group_by}", so it is grouped by ${by}.`);
  // Three hundred daily columns is a texture, not a chart.
  if (by === 'day' && days > 92) {
    by = 'week';
    notes.push('Grouped by week: a window this long has too many days to read as columns.');
  }
  const ch = m === 'touches' && ['email', 'linkedin', 'meeting', 'call'].includes(channel) ? channel : null;
  return { measure: m, days, by, channel: ch, notes };
}

/**
 * One measure, over one window, for one workspace.
 *
 * Returns rows labelled for a chart, the totals, the previous window's total, the block the
 * shape fits, and the caveats a reader needs — never a formatted number.
 *
 * `refreshLedger: false` skips rebuilding `deal_outcomes` when it is stale. The agent always
 * refreshes; a read-only check against production should not write.
 */
export async function buildMetric(supabase, workspaceId, input = {}, { timezone = 'UTC', now = Date.now(), refreshLedger = true } = {}) {
  const req = resolveRequest(input);
  if (req.error) return { ok: false, error: req.error, detail: req.detail };
  const { measure, days, by, channel, notes } = req;

  const window = windowFor(days, now, timezone);
  // Fetch a little past both windows; the calendar split happens in summarize().
  const sinceIso = new Date(now - (2 * days + 2) * DAY).toISOString();
  const caveats = [...notes];
  let basis = null;
  let result;

  if (measure === 'touches') {
    const obs = await pageAll(() => supabase.from('observations')
      .select('entity_id, property, source, observed_at, created_at')
      .eq('workspace_id', workspaceId)
      .eq('kind', 'event')
      .like('property', 'interaction.%')
      .gte('observed_at', sinceIso)
      .order('observed_at', { ascending: true }));
    const items = obs
      .filter((o) => isTouch(o.property))
      .map((o) => {
        const type = touchType(o.property);
        return { at: new Date(o.observed_at ?? o.created_at).getTime(), entity: o.entity_id, type, channel: channelOf(type), source: o.source };
      })
      .filter((it) => !channel || it.channel === channel);
    basis = channel ? `touches_${channel}` : 'touches';
    result = summarize(items, {
      by, window,
      categoryOf: (it) => (by === 'channel' ? it.channel : by === 'type' ? it.type : it.source || 'unknown'),
      categoryLabel: (k) => (by === 'channel' ? (CHANNEL_LABEL[k] ?? humanize(k)) : by === 'source' ? (SOURCE_LABEL[k] ?? humanize(k)) : humanize(k)),
    });
    caveats.push('No direction is recorded on a touch, so these count ours and theirs together.');
  }

  if (measure === 'stage_moves' || measure === 'pipeline_by_stage') {
    // The deals' own stages when the CRM sends deals, in the team's own stage names. The
    // account-level ladder otherwise. Same preference as the revenue report's funnel.
    const dealEnts = await pageAll(() => supabase.from('entities')
      .select('id').eq('workspace_id', workspaceId).eq('type', 'deal').order('id', { ascending: true }));
    const dealIds = new Set(dealEnts.map((e) => e.id));
    const dealEntries = dealIds.size ? await dealStageEntries(supabase, workspaceId, dealIds) : [];
    const dealRanks = stageRanks(dealEntries);

    let rankOf = (k) => dealRanks.get(k);
    let labelOf = humanize;
    const useAccountVocabulary = async () => {
      const vocab = await stageVocabulary(supabase, workspaceId);
      rankOf = (k) => vocab.ranks.get(k) ?? (LADDER.includes(k) ? LADDER.indexOf(k) : undefined);
      labelOf = (k) => vocab.labels.get(k) ?? humanize(k);
    };

    if (measure === 'stage_moves') {
      let entries = dealEntries;
      basis = 'crm_deals';
      if (!entries.some((e) => dayKey(e.at, timezone) >= window.prev_from)) {
        const claims = await pageAll(() => supabase.from('claims')
          .select('entity_id, value, valid_from, computed_at')
          .eq('workspace_id', workspaceId).eq('property', 'pipeline_stage')
          .order('valid_from', { ascending: true }));
        entries = stageEntries(claims.map((c) => ({ entity: c.entity_id, value: c.value, at: c.valid_from ?? c.computed_at })));
        basis = 'account_stages';
        await useAccountVocabulary();
      }
      result = summarize(entries, { by, window, categoryOf: (it) => it.stage, categoryLabel: (k) => labelOf(k), rankOf: (k) => rankOf(k) });
    } else {
      // The snapshot: each entity's CURRENT stage.
      let current = [];
      if (dealIds.size) {
        const claims = await pageAll(() => supabase.from('claims')
          .select('entity_id, property, value')
          .eq('workspace_id', workspaceId).in('property', ['stage', 'value', 'amount'])
          .is('invalid_at', null)
          .order('entity_id', { ascending: true }));
        const byDeal = new Map();
        for (const c of claims) {
          if (!dealIds.has(c.entity_id)) continue;
          const d = byDeal.get(c.entity_id) ?? {};
          if (c.property === 'stage') d.stage = stageValue(c.value);
          else if (d.value_usd == null) {
            const n = Number(typeof c.value === 'object' && c.value !== null ? c.value.value : c.value);
            if (Number.isFinite(n)) d.value_usd = n;
          }
          byDeal.set(c.entity_id, d);
        }
        current = [...byDeal.entries()].filter(([, d]) => d.stage).map(([entity, d]) => ({ entity, ...d }));
      }
      basis = 'crm_deals';
      if (!current.length) {
        const claims = await pageAll(() => supabase.from('claims')
          .select('entity_id, value')
          .eq('workspace_id', workspaceId).eq('property', 'pipeline_stage')
          .is('invalid_at', null)
          .order('entity_id', { ascending: true }));
        current = claims.map((c) => ({ entity: c.entity_id, stage: stageValue(c.value) })).filter((c) => c.stage);
        basis = 'account_stages';
        await useAccountVocabulary();
      }
      const open = current.filter((c) => !TERMINAL_RE.test(c.stage) && c.stage !== 'disqualified');
      result = snapshot(open, (k) => labelOf(k), (k) => rankOf(k));
    }
    if (basis === 'account_stages') caveats.push('Read from account stages; no CRM deals with stage history were found for this window.');
  }

  if (measure === 'deals_closed') {
    // The ledger is this measure's only input and nothing builds it on a schedule, so a stale
    // one would report last week's closes as this week's. Rebuilt here when it is over a day old.
    if (refreshLedger) await ensureLedger(supabase, workspaceId);
    // Filtered to the workspace's market, like every other reader of this ledger (GET-318).
    const focusCountry = await workspaceFocusCountry(supabase, workspaceId);
    const rows = await pageAll(() => applyFocusCountry(supabase.from('deal_outcomes')
      .select('entity_id, outcome, closed_at, value_usd, country')
      .eq('workspace_id', workspaceId)
      .gte('closed_at', sinceIso), focusCountry)
      .order('closed_at', { ascending: true }));
    const OUTCOME = { won: 'Won', lost: 'Lost', no_decision: 'No decision' };
    const ORDER = { won: 0, lost: 1, no_decision: 2 };
    basis = 'deal_outcomes';
    result = summarize(rows.map((r) => ({
      at: new Date(r.closed_at).getTime(), entity: r.entity_id, outcome: r.outcome,
      value_usd: r.value_usd == null ? null : Number(r.value_usd),
    })), {
      by, window,
      categoryOf: (it) => it.outcome,
      categoryLabel: (k) => OUTCOME[k] ?? humanize(k),
      rankOf: (k) => ORDER[k],
    });
    if (result.total > 0 && result.value_usd_total == null) caveats.push('No deal values in the record: these are deal COUNTS.');
  }

  if (measure === 'new_accounts') {
    const ents = await pageAll(() => supabase.from('entities')
      .select('id, type, created_at')
      .eq('workspace_id', workspaceId)
      .in('type', ['person', 'company'])
      .is('merged_into', null)
      .gte('created_at', sinceIso)
      .order('created_at', { ascending: true }));
    basis = 'entities';
    result = summarize(ents.map((e) => ({ at: new Date(e.created_at).getTime(), entity: e.id, type: e.type })), {
      by, window,
      categoryOf: (it) => it.type,
      categoryLabel: (k) => (k === 'person' ? 'People' : k === 'company' ? 'Companies' : humanize(k)),
    });
  }

  if (measure === 'tasks_created') {
    // Half-open range on the property, never LIKE: an index scan where LIKE is a sequential one
    // (GET-400). `computed_at` bounds the read; the calendar split is on when it was SAID.
    const rows = await pageAll(() => supabase.from('claims')
      .select('entity_id, value, computed_at')
      .eq('workspace_id', workspaceId).gte('property', 'action_item.').lt('property', 'action_item/')
      .is('invalid_at', null).gte('computed_at', sinceIso)
      .order('computed_at', { ascending: true }).order('id', { ascending: true }));
    const items = rows.map((r) => {
      const v = r.value ?? {};
      const said = v.occurred_at ?? v.recorded_at ?? r.computed_at;
      return {
        at: new Date(said).getTime(), entity: r.entity_id,
        source: String(v.source_kind ?? v.source ?? 'unknown').toLowerCase(),
        owner: v.owner_kind === 'user' ? 'ours' : 'theirs',
        // Who it is for, as the source named them — "Chris", "the CS team". Unattributed tasks
        // are counted as such rather than dropped: a task nobody is named on is a finding.
        person: String(v.for_name ?? '').trim() || 'Unassigned',
      };
    });
    basis = 'action_items';
    result = summarize(items, {
      by, window,
      categoryOf: (it) => (by === 'owner' ? it.owner : by === 'person' ? it.person : it.source),
      categoryLabel: (k) => (by === 'owner' ? (k === 'ours' ? 'We owe them' : 'They owe us')
        : by === 'person' ? k
        : (SOURCE_LABEL[k] ?? humanize(k))),
    });
  }

  if (measure === 'signals_raised') {
    // The decision-relevant half of the taxonomy: what a CRM field cannot hold. Three kinds made
    // the report read as if the record held only risks; a buying signal, a stated budget and a
    // named timeline are the same kind of fact and belong in the same count (GET-416).
    const SIGNAL = new Set([
      'risk_signal', 'expansion_signal', 'buying_signal', 'objection', 'competitor',
      'budget', 'timeline', 'authority', 'staff_change', 'adoption', 'pain', 'goal',
    ]);
    const rows = await pageAll(() => supabase.from('claims')
      .select('entity_id, value, valid_from')
      .eq('workspace_id', workspaceId).gte('property', 'note.').lt('property', 'note/')
      .is('invalid_at', null).gte('valid_from', sinceIso)
      .order('valid_from', { ascending: true }).order('id', { ascending: true }));
    const items = rows
      .map((r) => {
        const v = r.value ?? {}; const m = v.metadata ?? {};
        const kind = String(v.category ?? '').toLowerCase();
        if (!SIGNAL.has(kind)) return null;
        return { at: new Date(m.occurred_at ?? r.valid_from).getTime(), entity: r.entity_id, kind, source: String(m.extraction_source ?? v.source ?? 'unknown').toLowerCase() };
      })
      .filter(Boolean);
    basis = 'note_claims';
    result = summarize(items, {
      by, window,
      categoryOf: (it) => (by === 'source' ? it.source : it.kind),
      categoryLabel: (k) => (by === 'source' ? (SOURCE_LABEL[k] ?? humanize(k)) : humanize(k)),
    });
  }

  if (by === 'week' && measure !== 'pipeline_by_stage') {
    caveats.push('The first and last weeks can be partial: the window is counted in days, not whole weeks.');
  }
  if (measure !== 'pipeline_by_stage' && result.total === 0 && result.previous_total === 0) {
    caveats.push('Nothing recorded in this window or the one before it. Check that a source is connected before reading this as a quiet period.');
  }

  return {
    ok: true,
    measure,
    definition: DEFINITIONS[measure],
    basis,
    unit: 'count',
    window: measure === 'pipeline_by_stage' ? { as_of: window.to, timezone } : window,
    group_by: by,
    ...result,
    suggested_block: suggestBlock(by, result.rows),
    caveats,
  };
}

/** Every deal's stage walk, as entries, oldest first. */
async function dealStageEntries(supabase, workspaceId, dealIds) {
  const obs = await pageAll(() => supabase.from('observations')
    .select('entity_id, value, observed_at, created_at')
    .eq('workspace_id', workspaceId).eq('property', 'stage')
    .order('observed_at', { ascending: true }));
  return stageEntries(obs.filter((o) => dealIds.has(o.entity_id))
    .map((o) => ({ entity: o.entity_id, value: o.value, at: o.observed_at ?? o.created_at })));
}

/**
 * The workspace's own names and order for its stages, so a row reads "Demo booked" rather than
 * "meeting_booked", and a tie ranks in the order the team set.
 */
async function stageVocabulary(supabase, workspaceId) {
  const labels = new Map();
  const ranks = new Map();
  try {
    const { data } = await supabase.from('workspace_stages')
      .select('key, label, canonical, sort_order').eq('workspace_id', workspaceId);
    for (const s of data ?? []) {
      for (const k of [s.key, s.canonical]) {
        if (!k) continue;
        if (s.label && !labels.has(k)) labels.set(k, s.label);
        if (Number.isFinite(s.sort_order) && !ranks.has(k)) ranks.set(k, s.sort_order);
      }
    }
  } catch { /* no vocabulary — humanized keys and the canonical ladder stand in */ }
  return { labels, ranks };
}
