// HOW FAR BACK A WORKSPACE'S HISTORY IS READ, BY PLAN (GET-1796).
//
// The plan sets it; nobody picks it. We pay for reading history on our models, so the window is
// part of what a plan includes: the trial and Starter (level 1) read 90 days, Team (level 2) and the
// bigger levels 180, Managed (White Glove) and Enterprise 730. A workspace with no plan reads 90.
// Moving up a plan reads the extra days on its own (apps/api/src/lib/historyDeepen.mjs).
//
// One copy, read by the api (lib/plans.mjs, lib/runner.mjs) and the worker (contactHistoryEnricher).
// Pure: no database.

import { resolvePlan } from './planLevels.mjs';

/** Days of history each plan reads. */
export const BACKFILL_DAYS = Object.freeze({
  trial: 90,
  level_1: 90,
  team: 180,
  level_2: 180,
  level_3: 180,
  level_4: 180,
  level_5: 180,
  white_glove: 730,
  enterprise: 730,
});

/** What a workspace with no plan (or one we cannot place) reads. */
export const DEFAULT_BACKFILL_DAYS = 90;

/** Days of history a plan id reads (any id ever written; unknown → the default). */
export function backfillDaysForPlanId(planId) {
  return BACKFILL_DAYS[String(planId ?? '').trim().toLowerCase()] ?? DEFAULT_BACKFILL_DAYS;
}

/** Days of history a `subscriptions` row reads, through the same resolution every gate uses. */
export function backfillDaysForSubscription(sub, now = Date.now()) {
  const resolved = resolvePlan(sub, now);
  if (resolved.kind === 'none' || resolved.kind === 'free') return DEFAULT_BACKFILL_DAYS;
  return backfillDaysForPlanId(resolved.planId);
}

// Explicitly quoted, usage-funded imports have a fixed workspace start. Clamp
// calendar anniversaries to the last day of the target month (including Feb 29).
export function importWindow(saved, now = new Date()) {
  const before = months => {
    const date = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - months, 1));
    const last = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0));
    date.setUTCDate(Math.min(last.getUTCDate(), now.getUTCDate()));
    return date.toISOString().slice(0, 10);
  };
  const readFrom = saved || before(6);
  const earliest = before(12);
  return { readFrom, earliest, start: readFrom < earliest ? earliest : readFrom };
}
