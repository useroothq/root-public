// When a deal will really close: what the buyer said against the CRM close date, and a close date that keeps
// moving while the deal does not (GET-342, GET-343).
//
// One definition for the audit (PIPE-08, PIPE-09) and the forecast, so the two can never disagree about which
// deal's timing is in doubt. Pure: the readers load the rows (gtmAudit/snapshot.mjs loadDealEvidence) and pass
// them in.
//
// Both are evidence for a person to weigh, never a correction written anywhere. The buyer may have been
// speculating; the rep may know something the call did not contain. Only the direction that costs money is
// flagged: a buyer date earlier than the CRM's is upside and can wait.

import { closeDateMoves, CLOSE_DATE_SLIPPED_MIN_MOVES } from '@useroothq/core';

const DAY = 86_400_000;
const t = (v) => (v == null || v === '' ? NaN : Date.parse(v));

/** YYYY-MM-DD of a date or instant, else null. A CRM may send epoch milliseconds. */
export function dayOf(v) {
  if (v == null || v === '') return null;
  const s = String(v).trim();
  const ms = /^\d{10,13}$/.test(s) ? Number(s) * (s.length === 10 ? 1000 : 1) : Date.parse(s);
  return Number.isFinite(ms) ? new Date(ms).toISOString().slice(0, 10) : null;
}

/**
 * The buyer's timing is later than the close date: it starts after the day after the close date. A day of
 * slack, because a CRM stores a close date as an instant, so east or west of UTC its calendar day can read one
 * off. "Q1" against a close date in February is not later.
 */
export function timingIsLater(closeDate, startsOn) {
  const close = dayOf(closeDate), starts = dayOf(startsOn);
  if (!close || !starts) return false;
  const dayAfter = new Date(Date.parse(`${close}T00:00:00Z`) + DAY).toISOString().slice(0, 10);
  return starts > dayAfter;
}

/**
 * The timing that speaks for each open deal, from buyerTimingRows (gtmAudit/snapshot.mjs). Only timing said
 * since the deal was opened is about this deal; one filed on the deal beats one read from its company, then the
 * latest said wins. `openedAt`: deal id -> opened_at, for the open deals only. Pure.
 */
export function pickBuyerTiming(rows = [], openedAt = new Map()) {
  const out = new Map();
  const rank = (b) => [b.filed ? 1 : 0, t(b.said_at) || 0];
  for (const b of rows) {
    if (!dayOf(b.starts_on) || !openedAt.has(b.deal_id)) continue;
    const opened = openedAt.get(b.deal_id);
    if (Number.isFinite(t(opened)) && Number.isFinite(t(b.said_at)) && t(b.said_at) < t(opened)) continue;
    const prev = out.get(b.deal_id);
    const [f, s] = rank(b), [pf, ps] = prev ? rank(prev) : [-1, -1];
    if (f > pf || (f === pf && s > ps)) out.set(b.deal_id, b);
  }
  return out;
}

/**
 * A close date that moved twice or more while the stage never changed (GET-343). A close date moving while the
 * deal advances is a normal deal; moving again and again on the same stage is a forecast being managed instead
 * of a deal. closeRows: [{ close_date, changed_at }] for one deal; stageRows: [{ changed_at }] for the same
 * deal, each the deal entering a stage. The stage counts as having moved when it entered any stage after the
 * first close-date move. Pure.
 *
 * Returns { moves, slipping_without_progress } with slipping null when there is no close-date history (unknown,
 * never "steady").
 */
export function slipWithoutProgress(closeRows = [], stageRows = []) {
  if (!closeRows.length) return { moves: null, slipping_without_progress: null };
  const { moves } = closeDateMoves(closeRows);
  if (moves < CLOSE_DATE_SLIPPED_MIN_MOVES) return { moves, slipping_without_progress: false };
  // When the first move happened: the first history entry whose day differs from the one before it.
  const seq = closeRows.filter(r => Number.isFinite(t(r.changed_at)) && dayOf(r.close_date))
    .sort((a, b) => t(a.changed_at) - t(b.changed_at));
  let firstMoveAt = NaN;
  for (let i = 1; i < seq.length; i++) {
    if (dayOf(seq[i].close_date) !== dayOf(seq[i - 1].close_date)) { firstMoveAt = t(seq[i].changed_at); break; }
  }
  const stageMoved = stageRows.some(s => Number.isFinite(t(s.changed_at)) && t(s.changed_at) > firstMoveAt);
  return { moves, slipping_without_progress: !stageMoved };
}
