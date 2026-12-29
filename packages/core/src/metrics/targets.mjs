// The period's target (GET-1930): what the team is aiming for, kept in the Brain, never guessed.
//
// A target is the company's decision, so it lives in brain/TARGETS.md like the Metrics settings live
// in brain/METRICS.md: a member suggests a change and an admin accepts it. The file is a table, one row
// per period, with the day the target was last confirmed:
//
//   | Period  | New business target | Confirmed  |
//   | ------- | ------------------- | ---------- |
//   | 2027-Q1 | $400,000            | 2026-12-11 |
//
// Periods are calendar quarters (2027-Q1) or months (2027-02). A fiscal year that starts in another
// month is not handled yet: write the calendar quarter the period falls in.
//
// No imports and no database here except loadTargets, so the app can read the same file.

/** Where a workspace's targets live in the Brain. */
export const TARGETS_BRAIN_PATH = 'brain/TARGETS.md';

const PERIOD = /^(\d{4})-(?:Q([1-4])|(0[1-9]|1[0-2]))$/;
const FM = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/;

/** A money amount as written by a person: 400000, $400,000, 400k, 1.2M. Null when it is not one. */
export function parseAmount(v) {
  const t = String(v ?? '').trim().replace(/[$€£,\s]/g, '').toLowerCase();
  const m = /^(\d+(?:\.\d+)?)([km])?$/.exec(t);
  if (!m) return null;
  const n = Number(m[1]) * (m[2] === 'k' ? 1e3 : m[2] === 'm' ? 1e6 : 1);
  return Number.isFinite(n) && n > 0 ? Math.round(n) : null;
}

/** The start and end (ISO, UTC) of a period id, or null for one that is not a quarter or a month. */
export function periodBounds(id) {
  const m = PERIOD.exec(String(id ?? '').trim());
  if (!m) return null;
  const y = Number(m[1]);
  const first = m[2] ? (Number(m[2]) - 1) * 3 : Number(m[3]) - 1;
  const months = m[2] ? 3 : 1;
  return { start: new Date(Date.UTC(y, first, 1)).toISOString(), end: new Date(Date.UTC(y, first + months, 1) - 1).toISOString() };
}

const quarterId = (y, q) => `${y + Math.floor((q - 1) / 4)}-Q${((q - 1) % 4) + 1}`;
const monthId = (y, m) => { const d = new Date(Date.UTC(y, m, 1)); return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`; };

/** A period id from what a caller asks for: this_quarter, next_quarter, this_month, next_month, or an id. */
export function resolveTargetPeriod(asked, now = Date.now()) {
  const a = String(asked ?? 'this_quarter').trim().toLowerCase();
  const d = new Date(now), y = d.getUTCFullYear(), mo = d.getUTCMonth(), q = Math.floor(mo / 3) + 1;
  if (a === 'this_quarter' || a === 'quarter') return quarterId(y, q);
  if (a === 'next_quarter') return quarterId(y, q + 1);
  if (a === 'this_month' || a === 'month') return monthId(y, mo);
  if (a === 'next_month') return monthId(y, mo + 1);
  const id = String(asked ?? '').trim().toUpperCase();
  return periodBounds(id) ? id : null;
}

/** The targets in a brain/TARGETS.md text. Pure; a missing or empty file is no targets, never an error. */
export function targetsFromText(text) {
  const s = String(text ?? '').replace(/^﻿/, '');
  const fm = FM.exec(s);
  let currency = 'USD';
  if (fm) {
    if (/^status:\s*['"]?archived['"]?\s*(?:#.*)?$/mi.test(fm[1])) return { currency, periods: [] };
    for (const line of fm[1].split(/\r?\n/)) {
      const kv = /^currency:\s*([A-Za-z]{3})\s*$/.exec(line);
      if (kv) currency = kv[1].toUpperCase();
    }
  }
  const periods = [];
  for (const line of s.slice(fm ? fm[0].length : 0).split(/\r?\n/)) {
    const cells = line.trim().replace(/^\||\|$/g, '').split('|').map(c => c.trim());
    if (cells.length < 2) continue;
    const period = cells[0].toUpperCase();
    if (!periodBounds(period)) continue;
    const target_usd = parseAmount(cells[1]);
    if (target_usd == null) continue;
    const confirmed_on = /^\d{4}-\d{2}-\d{2}$/.test(cells[2] ?? '') ? cells[2] : null;
    periods.push({ period, target_usd, confirmed_on });
  }
  return { currency, periods };
}

/** The target row for a period id (preserving the file's currency), or null when the team has not set one. */
export const targetFor = (targets, period) => {
  const row = (targets?.periods ?? []).find(p => p.period === period);
  return row ? { ...row, currency: String(targets?.currency ?? 'USD').toUpperCase() } : null;
};

/** A workspace's targets, read from brain/TARGETS.md. Never throws: no file or a bad read is no targets. */
export async function loadTargets(db, workspaceId) {
  try {
    const r = await db.from('workspace_context_files').select('body')
      .eq('workspace_id', workspaceId).eq('path', TARGETS_BRAIN_PATH).limit(1).maybeSingle();
    return targetsFromText(r?.data?.body);
  } catch {
    return targetsFromText(null);
  }
}

/** The file a workspace starts from: an empty table and what each column means. Never an invented target. */
export function targetsBrainTemplate() {
  return [
    '---',
    'title: Targets',
    'currency: USD',
    '---',
    '',
    '# Targets',
    '',
    'What the team is aiming for, one row per period. Pipeline coverage, the gap and the forecast are measured against these. A member suggests a change, an admin accepts it.',
    '',
    '| Period | New business target | Confirmed |',
    '| --- | --- | --- |',
    '',
    '- **Period**: a calendar quarter (2027-Q1) or month (2027-02).',
    '- **New business target**: the new revenue to close in that period, in the currency above (400000, $400,000 or 400k).',
    '- **Confirmed**: the day someone last confirmed it (YYYY-MM-DD), so an old target shows its age.',
    '',
  ].join('\n');
}
