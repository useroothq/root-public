// Sales capacity (GET-1930): who carries quota, when they start, how long they take to ramp and
// how much ramped quota the team has on the floor for a period. Kept in the Brain, never invented.
//
// Like brain/TARGETS.md, a team's roster and quotas are its own plan, so they live in
// brain/CAPACITY.md: a member suggests a change and an admin accepts it. The file is a table,
// one row per rep or planned hire:
//
//   | Rep | Role | Start | End | Ramp (months) | Quarterly quota | Confirmed |
//   | --- | --- | --- | --- | --- | --- | --- |
//   | Dana Whitlow | AE | 2026-01-01 | - | 3 | $150,000 | 2026-12-15 |
//
// Ramp is linear from 0% on the start date to 100% after `Ramp (months)`, evaluated day by day
// across the period. A rep starting on the first day of a quarter with a 3-month ramp contributes
// 50.0% of their quarterly quota (0.5 ramped rep equivalents). For a monthly period, a rep's full
// period quota is one third of their quarterly quota.
//
// No database imports here except loadCapacity, so the math stays pure and easy to test.

import { parseAmount, periodBounds, TARGETS_BRAIN_PATH } from './targets.mjs';
import { pct1 } from './rates.mjs';

/** Where a workspace's sales capacity plan lives in the Brain. */
export const CAPACITY_BRAIN_PATH = 'brain/CAPACITY.md';

/** Confirmations older than this many days raise a staleness caveat. */
export const CAPACITY_STALE_DAYS = 90;

const DAY = 86_400_000;
const FM = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/;
const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;
const ISO_MONTH = /^(\d{4})-(0[1-9]|1[0-2])$/;

const round2 = (x) => Math.round(x * 100) / 100;
const isBlankCell = (v) => {
  const s = String(v ?? '').trim();
  return !s || s === '-' || s === '—';
};

/** Parse a start date: YYYY-MM-DD, or YYYY-MM (first of the month). Null when blank or unreadable. */
function parseStartDate(v) {
  const s = String(v ?? '').trim();
  if (!s || s === '-' || s === '—') return null;
  if (ISO_DAY.test(s)) return Number.isFinite(Date.parse(`${s}T00:00:00Z`)) ? s : null;
  const m = ISO_MONTH.exec(s);
  if (m) return `${m[1]}-${m[2]}-01`;
  return null;
}

/** Parse an end date: YYYY-MM-DD, or YYYY-MM (last day of the month). Null when blank or unreadable. */
function parseEndDate(v) {
  const s = String(v ?? '').trim();
  if (!s || s === '-' || s === '—') return null;
  if (ISO_DAY.test(s)) return Number.isFinite(Date.parse(`${s}T00:00:00Z`)) ? s : null;
  const m = ISO_MONTH.exec(s);
  if (m) {
    const last = new Date(Date.UTC(Number(m[1]), Number(m[2]), 0));
    return last.toISOString().slice(0, 10);
  }
  return null;
}

/** Parse ramp length in months: 0, 3, 4.5, 3m, 3 months. Null when blank or unreadable. */
function parseRampMonths(v) {
  const s = String(v ?? '').trim().toLowerCase();
  if (!s || s === '-' || s === '—') return null;
  const m = /^(\d+(?:\.\d+)?)\s*(?:m|mo|mos|month|months)?$/.exec(s);
  if (!m) return null;
  const n = Number(m[1]);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

/** Add `months` (integer or fractional) to a UTC epoch timestamp, clamping month-end days. */
function addMonthsUtc(ms, months) {
  const d = new Date(ms);
  const whole = Math.floor(months);
  const frac = months - whole;
  const targetMonth = d.getUTCMonth() + whole;
  const y = d.getUTCFullYear() + Math.floor(targetMonth / 12);
  const mo = ((targetMonth % 12) + 12) % 12;
  const lastDay = new Date(Date.UTC(y, mo + 1, 0)).getUTCDate();
  const day = Math.min(d.getUTCDate(), lastDay);
  const base = Date.UTC(y, mo, day, d.getUTCHours(), d.getUTCMinutes(), d.getUTCSeconds(), d.getUTCMilliseconds());
  return base + frac * 30.4375 * DAY;
}

/** The sales roster in a brain/CAPACITY.md text. Pure; a missing or empty file is no reps, never an error. */
export function capacityFromText(text) {
  const s = String(text ?? '').replace(/^\uFEFF/, '');
  const fm = FM.exec(s);
  let currency = 'USD';
  if (fm) {
    if (/^status:\s*['"]?archived['"]?\s*(?:#.*)?$/mi.test(fm[1])) return { currency, reps: [] };
    for (const line of fm[1].split(/\r?\n/)) {
      const kv = /^currency:\s*([A-Za-z]{3})\s*$/.exec(line);
      if (kv) currency = kv[1].toUpperCase();
    }
  }
  const reps = [];
  for (const line of s.slice(fm ? fm[0].length : 0).split(/\r?\n/)) {
    if (!line.includes('|')) continue;
    const cells = line.trim().replace(/^\||\|$/g, '').split('|').map(c => c.trim());
    if (cells.length < 6) continue;
    const name = cells[0];
    if (!name || /^-+$/.test(name) || name.toLowerCase() === 'rep') continue;
    const quarterly_quota_usd = parseAmount(cells[5]);
    if (quarterly_quota_usd == null) continue;
    const role = cells[1] && cells[1] !== '-' && cells[1] !== '—' ? cells[1] : null;
    const invalid_fields = [];
    const start = isBlankCell(cells[2]) ? null : parseStartDate(cells[2]);
    if (!isBlankCell(cells[2]) && start == null) invalid_fields.push(`Start "${cells[2]}"`);
    const end = isBlankCell(cells[3]) ? null : parseEndDate(cells[3]);
    if (!isBlankCell(cells[3]) && end == null) invalid_fields.push(`End "${cells[3]}"`);
    const ramp_months = isBlankCell(cells[4]) ? null : parseRampMonths(cells[4]);
    if (!isBlankCell(cells[4]) && ramp_months == null) invalid_fields.push(`Ramp "${cells[4]}"`);
    const confirmed_on = ISO_DAY.test(cells[6] ?? '') ? cells[6] : null;
    reps.push({
      name, role, start, end, ramp_months, quarterly_quota_usd, confirmed_on,
      ...(invalid_fields.length ? { invalid_fields } : {}),
    });
  }
  return { currency, reps };
}

/** A workspace's sales capacity plan, read from brain/CAPACITY.md. Never throws. */
export async function loadCapacity(db, workspaceId) {
  try {
    const r = await db.from('workspace_context_files').select('body')
      .eq('workspace_id', workspaceId).eq('path', CAPACITY_BRAIN_PATH).limit(1).maybeSingle();
    return capacityFromText(r?.data?.body);
  } catch {
    return capacityFromText(null);
  }
}

/** The file a workspace starts from: an empty table and what each column means. Never invented reps. */
export function capacityBrainTemplate() {
  return [
    '---',
    'title: Capacity',
    'currency: USD',
    '---',
    '',
    '# Capacity',
    '',
    'Who carries quota, when they start, how long they take to ramp and what they are expected to close. Sales capacity and the gap against your target are calculated from this table. A member suggests a change, an admin accepts it.',
    '',
    '| Rep | Role | Start | End | Ramp (months) | Quarterly quota | Confirmed |',
    '| --- | --- | --- | --- | --- | --- | --- |',
    '',
    '- **Rep**: the rep name, or a planned hire (for example "Planned AE #1").',
    '- **Role**: optional role or segment (AE, Enterprise AE, Founder).',
    '- **Start**: start date (YYYY-MM-DD or YYYY-MM). Leave blank if already fully ramped.',
    '- **End**: optional end date (YYYY-MM-DD or YYYY-MM) if leaving or moving off quota; leave blank or `-` while active.',
    '- **Ramp (months)**: months from start date to reach 100% quota, ramping linearly from 0% on day one (`0` for no ramp).',
    '- **Quarterly quota**: full-ramp new business quota per quarter in the currency above (150000, $150,000 or 150k). Monthly periods use one third of this.',
    '- **Confirmed**: the day someone last confirmed the row (YYYY-MM-DD), so an old plan shows its age.',
    '',
  ].join('\n');
}

export const RAMPED_REPS_DEFINITION = () =>
  `Effective quota-carrying reps in the period from ${CAPACITY_BRAIN_PATH}, after start dates, end dates and linear ramp from 0% on the start date to 100% after each rep's ramp months.`;

export const SALES_CAPACITY_DEFINITION = () =>
  `Summed ramped quota across all active reps in the period from ${CAPACITY_BRAIN_PATH} (for a month, one third of each rep's quarterly quota), weighted by each rep's active days and linear ramp. No reps set means no number: the team is asked for their roster, it is never invented.`;

export const CAPACITY_COVERAGE_DEFINITION = () =>
  `Sales capacity ÷ the period's new business target (from ${TARGETS_BRAIN_PATH}), to one decimal. Shows whether the team has enough ramped quota on the floor to carry the target. Null when no target is set.`;

export const CAPACITY_GAP_DEFINITION = () =>
  `The period's new business target minus sales capacity, never below 0: how much ramped quota the team is short of the target. Null when no target is set.`;

/**
 * Sales capacity for a period (GET-1930): ramped headcount, ramped quota, and coverage/gap against
 * the period's target, all counted once in code. Pure.
 *   period    calendar quarter (2027-Q1) or month (2027-02)
 *   capacity  { currency, reps } from capacityFromText / loadCapacity
 *   target    optional target row { target_usd, confirmed_on } from targetFor(loadTargets(...), period)
 *   now       epoch ms (for staleness caveats)
 */
export function salesCapacity({ period, capacity = null, target = null, now = Date.now() } = {}) {
  const bounds = periodBounds(period);
  const currency = String(capacity?.currency ?? 'USD').toUpperCase();
  const targetCurrency = target?.currency ? String(target.currency).toUpperCase() : null;
  const currencyMismatch = Boolean(targetCurrency && targetCurrency !== currency);
  const targetUsd = Number.isFinite(Number(target?.target_usd)) && Number(target?.target_usd) > 0
    ? Math.round(Number(target.target_usd))
    : null;
  const comparableTargetUsd = currencyMismatch ? null : targetUsd;
  const definition = [
    RAMPED_REPS_DEFINITION(),
    SALES_CAPACITY_DEFINITION(),
    CAPACITY_COVERAGE_DEFINITION(),
    CAPACITY_GAP_DEFINITION(),
  ].join(' ');

  if (!bounds) {
    return {
      status: 'invalid_period', period: period ?? null, bounds: null, currency,
      headcount: { total: 0, active: 0, ramped: 0, ramping: 0, not_started: 0, departed: 0 },
      active_fte: 0, ramped_fte: 0, full_quota_usd: null, sales_capacity_usd: null, ramp_cost_usd: null,
      target_usd: targetUsd, capacity_coverage_pct: null, capacity_gap_usd: null, capacity_surplus_usd: null,
      reps: [], caveats: [], definition,
    };
  }

  const rawReps = Array.isArray(capacity?.reps) ? capacity.reps : [];
  if (!rawReps.length) {
    return {
      status: 'no_capacity', period, bounds, currency,
      headcount: { total: 0, active: 0, ramped: 0, ramping: 0, not_started: 0, departed: 0 },
      active_fte: 0, ramped_fte: 0, full_quota_usd: null, sales_capacity_usd: null, ramp_cost_usd: null,
      target_usd: targetUsd, capacity_coverage_pct: null, capacity_gap_usd: null, capacity_surplus_usd: null,
      reps: [], caveats: [], definition,
      ask: `No sales roster is set yet. Ask the team who carries quota, their start dates, ramp length in months and quarterly quota, then save it in ${CAPACITY_BRAIN_PATH} (an admin accepts it). Never invent headcount or quotas.`,
    };
  }

  const isQuarter = /^\d{4}-Q[1-4]$/.test(period);
  const periodStartMs = Date.parse(bounds.start);
  const periodEndMs = Date.parse(bounds.end);
  const periodDays = Math.round((periodEndMs + 1 - periodStartMs) / DAY);

  const headcount = { total: rawReps.length, active: 0, ramped: 0, ramping: 0, not_started: 0, departed: 0 };
  let activeFteRaw = 0;
  let rampedFteRaw = 0;
  let fullQuotaRaw = 0;
  let salesCapacityUsd = 0;
  const reps = [];
  const noStartReps = [];
  const noRampRecentReps = [];
  const invalidRepCaveats = [];
  let invalidCount = 0;
  let oldestConfirmed = null;

  for (const r of rawReps) {
    const periodQuota = isQuarter ? r.quarterly_quota_usd : r.quarterly_quota_usd / 3;
    if (Array.isArray(r.invalid_fields) && r.invalid_fields.length) {
      invalidCount++;
      invalidRepCaveats.push(
        `${r.name} was left out of ${CAPACITY_BRAIN_PATH} totals because ${r.invalid_fields.join(', ')} could not be read (use YYYY-MM-DD or YYYY-MM for dates and a number of months for ramp).`,
      );
      reps.push({
        name: r.name, role: r.role ?? null, start: r.start ?? null, end: r.end ?? null,
        ramp_months: r.ramp_months ?? null, quarterly_quota_usd: r.quarterly_quota_usd,
        period_quota_usd: Math.round(periodQuota), active_fte: 0, ramped_fte: 0,
        ramp_pct: 0, ramped_quota_usd: 0, status: 'invalid', invalid_fields: r.invalid_fields,
        confirmed_on: r.confirmed_on ?? null,
      });
      continue;
    }
    const startMs = r.start ? Date.parse(`${r.start}T00:00:00Z`) : -Infinity;
    const endMs = r.end ? Date.parse(`${r.end}T23:59:59.999Z`) : Infinity;

    if (endMs < periodStartMs) {
      headcount.departed++;
      reps.push({
        name: r.name, role: r.role ?? null, start: r.start ?? null, end: r.end ?? null,
        ramp_months: r.ramp_months ?? null, quarterly_quota_usd: r.quarterly_quota_usd,
        period_quota_usd: Math.round(periodQuota), active_fte: 0, ramped_fte: 0,
        ramp_pct: 0, ramped_quota_usd: 0, status: 'departed', confirmed_on: r.confirmed_on ?? null,
      });
      continue;
    }
    if (startMs > periodEndMs) {
      headcount.not_started++;
      if (r.confirmed_on && (!oldestConfirmed || r.confirmed_on < oldestConfirmed)) oldestConfirmed = r.confirmed_on;
      reps.push({
        name: r.name, role: r.role ?? null, start: r.start ?? null, end: r.end ?? null,
        ramp_months: r.ramp_months ?? null, quarterly_quota_usd: r.quarterly_quota_usd,
        period_quota_usd: Math.round(periodQuota), active_fte: 0, ramped_fte: 0,
        ramp_pct: 0, ramped_quota_usd: 0, status: 'not_started', confirmed_on: r.confirmed_on ?? null,
      });
      continue;
    }

    // Active during at least one day of the period.
    headcount.active++;
    if (r.confirmed_on && (!oldestConfirmed || r.confirmed_on < oldestConfirmed)) oldestConfirmed = r.confirmed_on;
    if (!r.start) noStartReps.push(r.name);
    else if (r.ramp_months == null && (periodEndMs - startMs) < 365 * DAY) noRampRecentReps.push(r.name);

    const rampMonths = r.ramp_months ?? 0;
    const rampEndMs = (r.start && rampMonths > 0) ? addMonthsUtc(startMs, rampMonths) : startMs;

    let activeDays = 0;
    let rampedDaySum = 0;
    for (let i = 0; i < periodDays; i++) {
      const dayStart = periodStartMs + i * DAY;
      if (dayStart < startMs || dayStart > endMs) continue;
      activeDays++;
      if (!r.start || rampMonths <= 0 || dayStart >= rampEndMs) {
        rampedDaySum += 1;
      } else {
        const dayMid = dayStart + DAY / 2;
        const frac = (dayMid - startMs) / (rampEndMs - startMs);
        rampedDaySum += Math.min(1, Math.max(0, frac));
      }
    }

    const activeFrac = activeDays / periodDays;
    const rampedFrac = rampedDaySum / periodDays;
    const rampedQuotaUsd = Math.round(periodQuota * rampedFrac);
    const isFullyRamped = rampedDaySum >= activeDays - 1e-9;
    const status = isFullyRamped ? 'ramped' : 'ramping';
    if (isFullyRamped) headcount.ramped++;
    else headcount.ramping++;

    activeFteRaw += activeFrac;
    rampedFteRaw += rampedFrac;
    fullQuotaRaw += periodQuota * activeFrac;
    salesCapacityUsd += rampedQuotaUsd;

    reps.push({
      name: r.name, role: r.role ?? null, start: r.start ?? null, end: r.end ?? null,
      ramp_months: r.ramp_months ?? null, quarterly_quota_usd: r.quarterly_quota_usd,
      period_quota_usd: Math.round(periodQuota), active_fte: round2(activeFrac), ramped_fte: round2(rampedFrac),
      ramp_pct: activeDays > 0 ? pct1(rampedDaySum, activeDays) : 0,
      ramped_quota_usd: rampedQuotaUsd, status, confirmed_on: r.confirmed_on ?? null,
    });
  }

  const fullQuotaUsd = Math.round(fullQuotaRaw);
  const rampCostUsd = Math.max(fullQuotaUsd - salesCapacityUsd, 0);
  const caveats = [];

  if (targetUsd == null) {
    caveats.push(`No target is set for ${period} in ${TARGETS_BRAIN_PATH}, so capacity is shown on its own without a gap against target.`);
  } else if (currencyMismatch) {
    caveats.push(`Sales capacity in ${CAPACITY_BRAIN_PATH} is in ${currency} while the target for ${period} in ${TARGETS_BRAIN_PATH} is in ${targetCurrency}: coverage and gap are withheld until both use the same currency.`);
  } else if (target?.confirmed_on) {
    const targetAge = Math.floor((now - Date.parse(`${target.confirmed_on}T00:00:00Z`)) / DAY);
    if (targetAge > CAPACITY_STALE_DAYS) {
      caveats.push(`The target for ${period} was last confirmed on ${target.confirmed_on} (${targetAge} days ago): check it still holds.`);
    }
  }
  if (oldestConfirmed) {
    const planAge = Math.floor((now - Date.parse(`${oldestConfirmed}T00:00:00Z`)) / DAY);
    if (planAge > CAPACITY_STALE_DAYS) {
      caveats.push(`Parts of ${CAPACITY_BRAIN_PATH} were last confirmed on ${oldestConfirmed} (${planAge} days ago): check headcount, start dates and quotas still hold.`);
    }
  }
  if (invalidCount > 0) headcount.invalid = invalidCount;
  if (invalidRepCaveats.length) caveats.push(...invalidRepCaveats);
  if (noStartReps.length) {
    caveats.push(`${noStartReps.join(', ')} ${noStartReps.length === 1 ? 'has' : 'have'} no start date in ${CAPACITY_BRAIN_PATH}, so ${noStartReps.length === 1 ? 'this rep is' : 'they are'} counted as fully ramped.`);
  }
  if (noRampRecentReps.length) {
    caveats.push(`${noRampRecentReps.join(', ')} ${noRampRecentReps.length === 1 ? 'has' : 'have'} no ramp length set in ${CAPACITY_BRAIN_PATH}, so full quota is counted from start date.`);
  }

  return {
    status: 'ok',
    period,
    bounds,
    currency,
    headcount,
    active_fte: round2(activeFteRaw),
    ramped_fte: round2(rampedFteRaw),
    full_quota_usd: fullQuotaUsd,
    sales_capacity_usd: salesCapacityUsd,
    ramp_cost_usd: rampCostUsd,
    target_usd: comparableTargetUsd,
    target_currency: targetCurrency ?? currency,
    capacity_coverage_pct: comparableTargetUsd != null ? pct1(salesCapacityUsd, comparableTargetUsd) : null,
    capacity_gap_usd: comparableTargetUsd != null ? Math.max(comparableTargetUsd - salesCapacityUsd, 0) : null,
    capacity_surplus_usd: comparableTargetUsd != null ? Math.max(salesCapacityUsd - comparableTargetUsd, 0) : null,
    reps,
    caveats,
    definition,
  };
}
