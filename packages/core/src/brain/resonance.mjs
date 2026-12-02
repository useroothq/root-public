// Intelligence · Synthesize: resonance (GET-1594). Adherence (mapTouches.mjs, GET-1593) says whether
// we said what the Brain aims at a buyer; resonance says whether buyers responded. Together they are
// the learning loops' input (GET-1595): said it and it landed, said it and it did not, went off it
// and won.
//
// THE NEXT MOVE. For each of our touches (a pillar_touches row on our side), what the buyer's account
// did next, inside a window: 14 days after an email; after a call, until the next meeting with that
// account (at most 30 days). Strongest first:
//
//   won        a deal on the account closed won within 90 days of the touch (deals take longer than a window)
//   advanced   a contact's pipeline stage climbed above where the account stood before the touch
//   booked     a meeting was booked (or held)
//   positive_reply / signal / replied    a reply the read marked positive, a buying_signal claim, any other reply
//   objection / negative_reply           a new objection (not the one raised on the same call), a negative reply
//   lost       a deal on the account closed lost within 90 days
//   no_reply   nothing in the window, but the account was heard from within 30 days
//   quiet      nothing for 30 days
//
// A positive move beats an objection in the same window (objections are part of buying); a deal's
// result beats everything. Until the window closes with nothing in it, the touch stays open (null).
// A settled touch is checked again until its deal horizon passes, so a later win still counts.
//
// THE ROLL-UP. Per Brain file (pillar or capability; lines that matched nothing are their own row, "off
// the Brain", which the promote quadrant reads) and per slice: segment, persona, motion, or the
// objection or competitor that came up in that conversation. A cell under RES.minSample says "not
// enough data" and has no score: it never borrows its parent's number.

import { STAGE_RANK } from '../pipeline.js';
import { collapseMeetingDupes } from '../db/activities.js';

const DAY = 86_400_000;

/** The windows and the sample gate. */
export const RES = { emailDays: 14, callMaxDays: 30, quietDays: 30, dealDays: 90, minSample: 8, lookDays: 120 };

/** How good each next move is, from the buyer's side. */
export const OUTCOME_SCORE = {
  won: 1, advanced: 0.6, booked: 0.6, positive_reply: 0.5, signal: 0.4, replied: 0.2,
  no_reply: 0, objection: -0.4, negative_reply: -0.5, quiet: -0.5, lost: -1,
};
const POSITIVE = ['advanced', 'booked', 'positive_reply', 'signal', 'replied'];
const NEGATIVE = ['negative_reply', 'objection'];
const INBOUND = new Set(['positive_reply', 'replied', 'negative_reply', 'objection', 'signal', 'booked', 'meeting']);

const ms = (v) => (typeof v === 'number' ? v : Date.parse(v));
const EMAIL_REF = /^source:\/\/(gmail|outlook|email|mail|smartlead|instantly|lemlist|heyreach|apollo)\b/i;
// Every inbound reply the ingest writes: email, LinkedIn (heyreach and the extension) and the outbound tools' replies.
const REPLIES = new Set(['interaction.email_received', 'interaction.email_reply', 'interaction.email_replied', 'interaction.reply', 'interaction.positive_reply',
  'interaction.linkedin_message_received', 'interaction.linkedin_reply', 'interaction.linkedin_replied', 'interaction.linkedin_inmail_received']);
const MEETINGS = new Set(['interaction.meeting_scheduled', 'interaction.meeting_held', 'interaction.meeting_cancelled']);
/** The observation properties the pass reads (pipeline_stage is read on its own, all of its history). */
export const OUTCOME_PROPERTIES = [...REPLIES, ...MEETINGS];

/** When a touch's window closes (ms). Pure. */
export function windowOf(touch, events = []) {
  const s = ms(touch.said_at);
  if (EMAIL_REF.test(String(touch.source_ref ?? ''))) return s + RES.emailDays * DAY;
  const next = events.filter((e) => e.kind === 'meeting' && e.at > s + 3_600_000).sort((a, b) => a.at - b.at)[0];
  if (!next) return s + RES.emailDays * DAY;
  return Math.min(next.at, s + RES.callMaxDays * DAY);
}

/**
 * One account's activity as a timeline of { kind, at, rank?, source_ref? }: replies by the read's
 * signal (auto replies and bounces are nothing), meetings (booked, and every meeting for the call
 * window), pipeline stage moves with their rank, deals won or lost, buying signals and objections. Pure.
 */
export function eventsOf({ observations = [], deals = [], claims = [] } = {}) {
  const out = [];
  for (const o of observations) {
    const at = ms(o.observed_at);
    if (!Number.isFinite(at)) continue;
    if (REPLIES.has(o.property)) {
      const sig = o.property === 'interaction.positive_reply' ? 'positive' : String(o.raw?.reply_signal ?? '').toLowerCase();
      if (['auto_reply', 'bounce', 'bounced'].includes(sig)) continue;
      const kind = sig === 'positive' ? 'positive_reply' : sig === 'objection' ? 'objection' : ['negative', 'unsubscribe', 'do_not_contact'].includes(sig) ? 'negative_reply' : 'replied';
      out.push({ kind, at, source_ref: o.source_ref ?? null });
    } else if (o.property === 'interaction.meeting_scheduled' || o.property === 'interaction.meeting_held') {
      // A booking counts when it was BOOKED (the row's write time), not when the meeting starts: a demo booked
      // on day 2 for day 20 answers a day-0 touch, and one booked before the touch answers nothing.
      if (o.property === 'interaction.meeting_scheduled') {
        const bookedAt = ms(o.ingested_at ?? o.created_at ?? o.observed_at);
        if (Number.isFinite(bookedAt)) out.push({ kind: 'booked', at: Math.min(bookedAt, at), source_ref: o.source_ref ?? null });
      }
      out.push({ kind: 'meeting', at, source_ref: o.source_ref ?? null });
    } else if (o.property === 'pipeline_stage') {
      const v = typeof o.value === 'string' ? o.value : o.value?.stage ?? o.value?.value;
      const rank = STAGE_RANK[String(v ?? '').toLowerCase()];
      if (rank != null) out.push({ kind: 'stage', at, rank });
    }
  }
  for (const d of deals) {
    const at = ms(d.closed_at);
    if (Number.isFinite(at) && (d.outcome === 'won' || d.outcome === 'lost')) out.push({ kind: d.outcome, at });
  }
  for (const c of claims) {
    const cat = String(c.value?.category ?? '').toLowerCase();
    const at = ms(c.valid_from ?? c.computed_at);
    if (!Number.isFinite(at)) continue;
    const source_ref = c.value?.metadata?.source_ref ?? null;
    if (cat === 'buying_signal') out.push({ kind: 'signal', at, source_ref });
    else if (cat === 'objection' || cat === 'objections') out.push({ kind: 'objection', at, source_ref });
  }
  return out.sort((a, b) => a.at - b.at);
}

const TERMINAL_RANK = STAGE_RANK.closed_won;
const result = (outcome, at) => ({ outcome, score: OUTCOME_SCORE[outcome], at: at == null ? null : new Date(at).toISOString() });

/**
 * The buyer's next move after a touch, from its account's timeline: { outcome, score, at } or null
 * while the window is still open with nothing in it. Pure.
 */
export function outcomeOf(touch, events = [], now = Date.now()) {
  const s = ms(touch.said_at);
  if (!Number.isFinite(s)) return null;
  const deal = events.find((e) => (e.kind === 'won' || e.kind === 'lost') && e.at > s && e.at <= s + RES.dealDays * DAY && e.at <= now);
  if (deal) return result(deal.kind, deal.at);
  const end = windowOf(touch, events);
  const baseline = Math.max(-1, ...events.filter((e) => e.kind === 'stage' && e.at <= s).map((e) => e.rank));
  const inWindow = events.filter((e) => e.at > s && e.at <= end && e.at <= now
    && !(e.source_ref && e.source_ref === touch.source_ref && e.kind !== 'stage'))
    .map((e) => (e.kind === 'stage' ? (e.rank > baseline && e.rank < TERMINAL_RANK ? { ...e, kind: 'advanced' } : null) : e))
    .filter(Boolean);
  for (const kind of POSITIVE) { const e = inWindow.find((x) => x.kind === kind); if (e) return result(kind, e.at); }
  for (const kind of NEGATIVE) { const e = inWindow.find((x) => x.kind === kind); if (e) return result(kind, e.at); }
  if (now < end) return null;
  const heard = events.find((e) => INBOUND.has(e.kind) && e.at > end && e.at <= s + RES.quietDays * DAY && e.at <= now);
  if (heard) return result('no_reply', null);
  return now >= s + RES.quietDays * DAY ? result('quiet', null) : result('no_reply', null);
}

/**
 * Resonance per Brain file and slice. `rows`: pillar_touches rows (only our side's touches with a
 * settled outcome count). `slice`: null (per file only), 'segment', 'persona', 'motion', or 'objection'
 * / 'competitor' read from `sliceOf[slice]` (source_ref -> values that came up in that conversation).
 * -> [{ brain_path, label, slice, value, n, positive, neutral, negative, score, verdict }] Pure.
 */
export function resonanceCells(rows = [], { slice = null, sliceOf = {}, min = RES.minSample } = {}) {
  const cells = new Map();
  const valuesOf = (r) => {
    if (!slice) return [null];
    if (slice === 'objection' || slice === 'competitor') return [...new Set(sliceOf[slice]?.get(r.source_ref) ?? [])];
    return r[slice] ? [r[slice]] : [];
  };
  for (const r of rows) {
    if (r.side !== 'ours' || r.row_type !== 'touch' || r.outcome == null) continue;
    const score = Number.isFinite(r.outcome_score) ? r.outcome_score : OUTCOME_SCORE[r.outcome] ?? 0;
    for (const value of valuesOf(r)) {
      const key = `${r.brain_path ?? ''}\u0000${value ?? ''}`;
      if (!cells.has(key)) cells.set(key, { brain_path: r.brain_path ?? null, label: r.brain_path ?? 'off the Brain', slice, value, n: 0, positive: 0, neutral: 0, negative: 0, sum: 0 });
      const c = cells.get(key);
      c.n++; c.sum += score;
      if (score > 0) c.positive++; else if (score < 0) c.negative++; else c.neutral++;
    }
  }
  return [...cells.values()].map(({ sum, ...c }) => ({ ...c, score: c.n >= min ? sum / c.n : null, verdict: c.n >= min ? 'ok' : 'not_enough_data' }))
    .sort((a, b) => String(a.brain_path ?? '~').localeCompare(String(b.brain_path ?? '~')) || String(a.value ?? '').localeCompare(String(b.value ?? '')));
}

// ── The passes ──────────────────────────────────────────────────────────────

const PAGE = 1000;   // PostgREST's max_rows: every read pages, ordered, so no run sees an arbitrary subset
async function pages(query) {
  const out = [];
  for (let at = 0; ; at += PAGE) {
    const { data, error } = await query().order('id').range(at, at + PAGE - 1).then((r) => r, (e) => ({ error: e }));
    if (error) throw new Error(error.message ?? String(error));
    out.push(...(data ?? []));
    if ((data ?? []).length < PAGE) return out;
  }
}
async function rowsIn(db, table, cols, ws, key, ids, extra = (q) => q) {
  const out = [];
  for (let i = 0; i < ids.length; i += 200) {
    const part = ids.slice(i, i + 200);
    try { out.push(...await pages(() => extra(db.from(table).select(cols).eq('workspace_id', ws).in(key, part)))); }
    catch (e) { throw new Error(`${table}: ${e.message}`); }
  }
  return out;
}

/**
 * Fill in the next move of our touches still open (or settled but inside their deal horizon, so a
 * later win counts). -> { checked, settled }
 */
export async function fillTouchOutcomes(db, ws, { now = Date.now() } = {}) {
  const since = now - RES.lookDays * DAY;
  const data = await pages(() => db.from('pillar_touches').select('id, side, row_type, source_ref, company_id, contact_id, said_at, outcome, outcome_score')
    .eq('workspace_id', ws).eq('side', 'ours').eq('row_type', 'touch').gte('said_at', new Date(since).toISOString()));
  const open = data.filter((t) => t.side === 'ours' && t.row_type === 'touch' && ms(t.said_at) >= since && t.company_id
    && (t.outcome == null || (!['won', 'lost'].includes(t.outcome) && ms(t.said_at) + RES.dealDays * DAY > now)));
  if (!open.length) return { checked: 0, settled: 0 };

  const companies = [...new Set(open.map((t) => t.company_id))];
  // The account's people: the People view, and everyone the graph says works there (cold and outbound-only
  // people are not on People, but their replies and stage moves are the account's).
  const [people, staff] = await Promise.all([
    rowsIn(db, 'contacts', 'id, company_id', ws, 'company_id', companies),
    rowsIn(db, 'relationships', 'id, from_entity_id, to_entity_id', ws, 'to_entity_id', companies, (q) => q.eq('type', 'works_at').is('valid_to', null)),
  ]);
  const companyOf = new Map(companies.map((c) => [c, c]));
  for (const p of people) if (p.company_id) companyOf.set(p.id, p.company_id);
  for (const r of staff) if (!companyOf.has(r.from_entity_id)) companyOf.set(r.from_entity_id, r.to_entity_id);
  for (const t of open) if (t.contact_id && !companyOf.has(t.contact_id)) companyOf.set(t.contact_id, t.company_id);
  const entities = [...companyOf.keys()];
  const from = new Date(Math.min(...open.map((t) => ms(t.said_at))) - RES.quietDays * DAY).toISOString();
  const [activity, stages, deals, claims] = await Promise.all([
    rowsIn(db, 'observations', 'id, entity_id, property, value, source, observed_at, ingested_at, created_at, raw, source_ref', ws, 'entity_id', entities, (q) => q.in('property', OUTCOME_PROPERTIES).gte('observed_at', from)),
    // Every stage the account ever had: the baseline is where it stood before the touch, however long ago that was set.
    rowsIn(db, 'observations', 'id, entity_id, property, value, observed_at', ws, 'entity_id', entities, (q) => q.eq('property', 'pipeline_stage')),
    rowsIn(db, 'deal_outcomes', 'id, entity_id, outcome, closed_at', ws, 'entity_id', entities, (q) => q.in('outcome', ['won', 'lost'])),
    rowsIn(db, 'claims', 'id, entity_id, value, valid_from, computed_at', ws, 'entity_id', entities, (q) => q.like('property', 'note.%').is('invalid_at', null).in('value->>category', ['buying_signal', 'objection', 'objections']).gte('computed_at', from)),
  ]);
  // Cancelled, declined and duplicate bookings drop out the way the app's timeline drops them.
  const obs = [...collapseMeetingDupes(activity).filter((o) => o.property !== 'interaction.meeting_cancelled'), ...stages];
  const by = (rows) => { const m = new Map(); for (const r of rows) { const c = companyOf.get(r.entity_id); if (!c) continue; if (!m.has(c)) m.set(c, []); m.get(c).push(r); } return m; };
  const O = by(obs), D = by(deals), C = by(claims);
  const timeline = new Map(companies.map((c) => [c, eventsOf({ observations: O.get(c) ?? [], deals: D.get(c) ?? [], claims: C.get(c) ?? [] })]));

  let settled = 0;
  const checkedAt = new Date(now).toISOString();
  for (const t of open) {
    const r = outcomeOf(t, timeline.get(t.company_id) ?? [], now);
    if (!r || (r.outcome === t.outcome)) continue;   // outcome_checked_at: when the outcome last changed
    const { error: e } = await db.from('pillar_touches').update({ outcome: r.outcome, outcome_score: r.score, outcome_at: r.at, outcome_checked_at: checkedAt }).eq('id', t.id)
      .then((x) => x, (err) => ({ error: err }));
    if (e) throw new Error(`pillar_touches: ${e.message ?? e}`);
    settled++;
  }
  return { checked: open.length, settled };
}

/**
 * Resonance for a workspace: settled touches of the last `days`, rolled up per Brain file and `slice`.
 * The objection slice reads the buyer's objections mapped in the same conversation; the competitor slice,
 * the competitors named in it. -> cells (resonanceCells)
 */
export async function resonance(db, ws, { slice = null, days = RES.lookDays, now = Date.now(), min = RES.minSample } = {}) {
  const since = new Date(now - days * DAY).toISOString();
  const data = await pages(() => db.from('pillar_touches').select('id, side, row_type, brain_path, brain_kind, source_ref, segment, persona, motion, outcome, outcome_score, said_at')
    .eq('workspace_id', ws).gte('said_at', since));
  const rows = data.filter((r) => !(ms(r.said_at) < ms(since)));
  const sliceOf = {};
  if (slice === 'objection') {
    const m = new Map();
    for (const r of rows) if (r.side === 'buyer' && r.brain_kind === 'objection' && r.brain_path && r.source_ref) { if (!m.has(r.source_ref)) m.set(r.source_ref, []); m.get(r.source_ref).push(r.brain_path); }
    sliceOf.objection = m;
  }
  if (slice === 'competitor') {
    const refs = [...new Set(rows.filter((r) => r.side === 'ours' && r.source_ref).map((r) => r.source_ref))];
    const m = new Map();
    for (let i = 0; i < refs.length; i += 200) {
      const { data: cl } = await db.from('claims').select('id, value').eq('workspace_id', ws).like('property', 'note.%').is('invalid_at', null)
        .eq('value->>category', 'competitor').in('value->metadata->>source_ref', refs.slice(i, i + 200)).then((x) => x, () => ({ data: [] }));
      for (const c of cl ?? []) {
        const ref = c.value?.metadata?.source_ref, name = c.value?.metadata?.entity ?? c.value?.label;
        if (!ref || !name) continue;
        if (!m.has(ref)) m.set(ref, []);
        m.get(ref).push(String(name));
      }
    }
    sliceOf.competitor = m;
  }
  return resonanceCells(rows, { slice, sliceOf, min });
}
