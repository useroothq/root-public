#!/usr/bin/env node
// THE NOEMA WEEKLY READ (GET-193).
//
// One number nobody reads is worth less than no number at all, so this is built to be read: by us,
// weekly, and by the engineering team when something moved. It answers four questions and refuses
// to answer them badly.
//
//   What is the taxonomy doing?     active, proposed, watched — and what is accumulating in `general`
//   Is what we assert honest?       the share of claims resting on a quote checked against the source
//   Is the pipeline coping?         parse failures and fallbacks per feature
//   Who is the exception?           the workspace deviating from its own segment
//
// THE TRAP IT AVOIDS. A global average across workspaces is worse than useless, because a customer
// success corpus and a sales corpus have genuinely different distributions: a success-led workspace's
// competitor share might be 1% and a sales-led workspace's 15%. Averaged, the number describes nobody, and
// someone concludes extraction is broken when it is only a different motion. So: segment by motion,
// report the MEDIAN and the spread, and carry `n` on every line. A rate without its sample size is
// a rumour.
//
// PRIVACY. This reads across tenants, so it reports aggregates only — never claim content, never a
// label, never an account name. No segment statistic is shown for fewer than MIN_WORKSPACES. It is
// an internal surface and must not become a customer-facing peer benchmark without a separate
// decision.
//
// USAGE:
//   docker compose run --rm --no-deps worker node apps/worker/scripts/noemaReport.mjs
//   … noemaReport.mjs --days 7 --workspace <uuid>     # one workspace, no cross-tenant read
//
// Calls no model. Reads only aggregates.

import { getSupabaseClient } from '@useroothq/core';

const arg = (n, d = null) => { const i = process.argv.indexOf(n); return i === -1 ? d : process.argv[i + 1]; };
const DAYS = Number(arg('--days', 7)) || 7;
const ONLY_WS = arg('--workspace', null);

/** Below this, a segment statistic identifies a customer rather than describing a population. */
const MIN_WORKSPACES = 3;

const supabase = getSupabaseClient();
const since = new Date(Date.now() - DAYS * 86400_000).toISOString().slice(0, 10);
const prevSince = new Date(Date.now() - 2 * DAYS * 86400_000).toISOString().slice(0, 10);

const pct = (n, d) => (d > 0 ? `${(100 * n / d).toFixed(1)}%` : '—');
const median = (xs) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

async function metrics(from, to) {
  const out = new Map();   // workspace -> metric -> summed value
  const PAGE = 1000;
  for (let i = 0; ; i += PAGE) {
    let q = supabase.from('system_metrics')
      .select('workspace_id, metric, value')
      .gte('measured_on', from).lt('measured_on', to)
      .order('workspace_id', { ascending: true })   // ordered, or the pages are not pages
      .range(i, i + PAGE - 1);
    if (ONLY_WS) q = q.eq('workspace_id', ONLY_WS);
    const { data, error } = await q;
    if (error) throw new Error(`system_metrics: ${error.message}`);
    for (const r of data ?? []) {
      const m = out.get(r.workspace_id) ?? new Map();
      m.set(r.metric, (m.get(r.metric) ?? 0) + Number(r.value));
      out.set(r.workspace_id, m);
    }
    if ((data ?? []).length < PAGE) break;
  }
  return out;
}

/**
 * A workspace's motion, from the shape of what it holds rather than from anything anyone declared.
 * Crude on purpose: two buckets that behave differently, not a taxonomy of its own.
 */
function segmentOf(m) {
  const claims = [...m.entries()].filter(([k]) => k.startsWith('noema.claims.'));
  const total = claims.reduce((a, [, v]) => a + v, 0);
  if (!total) return 'no claims';
  const get = (c) => m.get(`noema.claims.${c}`) ?? 0;
  const dealShare = (get('objection') + get('budget') + get('timeline') + get('competitor') + get('buying_signal')) / total;
  return dealShare >= 0.15 ? 'sales-led' : 'success-led';
}

const now = await metrics(since, '9999-12-31');
const before = await metrics(prevSince, since);

// ── The taxonomy ────────────────────────────────────────────────────────────────
const { data: cats } = await supabase.from('noema_categories')
  .select('key, status, label, evidence, notes').order('status').order('key');

console.log(`\n=== NOEMA — last ${DAYS} days ===\n`);
console.log('TAXONOMY');
for (const status of ['active', 'proposed', 'watched', 'retired']) {
  const rows = (cats ?? []).filter(c => c.status === status);
  if (!rows.length) continue;
  console.log(`  ${status}: ${rows.map(r => r.key).join(', ')}`);
  for (const r of rows.filter(x => x.status === 'proposed' || x.status === 'watched')) {
    const e = r.evidence ?? {};
    console.log(`     ${r.key.padEnd(14)} ${String(e.claims ?? '?').padStart(3)} claims · ${String(e.accounts ?? '?')} accounts${e.bar ? ` · ${e.bar}` : ''}`);
  }
}

// ── Quality, per segment ────────────────────────────────────────────────────────
const bySegment = new Map();
for (const [ws, m] of now) {
  const seg = segmentOf(m);
  const claims = [...m.entries()].filter(([k]) => k.startsWith('noema.claims.'));
  const total = claims.reduce((a, [, v]) => a + v, 0);
  if (!total) continue;
  const written = m.get('noema.claims_written') ?? 0;
  const grounded = m.get('noema.claims_written_grounded') ?? 0;
  const rows = bySegment.get(seg) ?? [];
  rows.push({
    ws, total, written, grounded,
    groundingRate: written > 0 ? grounded / written : null,
    generalShare: (m.get('noema.claims.general') ?? 0) / total,
    coverage: (m.get('extraction.inbound_sources') ?? 0) > 0
      ? (m.get('extraction.inbound_sources_with_claims') ?? 0) / m.get('extraction.inbound_sources') : null,
  });
  bySegment.set(seg, rows);
}

console.log('\nQUALITY, by segment (median · n workspaces)');
for (const [seg, rows] of bySegment) {
  if (!ONLY_WS && rows.length < MIN_WORKSPACES) {
    console.log(`  ${seg}: ${rows.length} workspace(s) — withheld, a statistic over fewer than ${MIN_WORKSPACES} names a customer`);
    continue;
  }
  const g = rows.map(r => r.groundingRate).filter(x => x !== null);
  const wrote = rows.filter(r => r.written > 0);
  console.log(`  ${seg}  (n=${rows.length})`);
  console.log(`     grounding      ${g.length ? (100 * median(g)).toFixed(1) + '%' : '—'}   (${wrote.length} workspace(s) wrote anything)`);
  console.log(`     general share  ${(100 * median(rows.map(r => r.generalShare))).toFixed(1)}%   ← the taxonomy reporting its own fit`);
  const cov = rows.map(r => r.coverage).filter(x => x !== null);
  if (cov.length) console.log(`     coverage       ${(100 * median(cov)).toFixed(1)}%   ⚠ mixed source types; read per source, not as one number`);
}

// ── Outliers: the only line that is ever a work item ────────────────────────────
// ── Per source ──────────────────────────────────────────────────────────────────
// A meeting corpus and an email corpus have different shapes: email is heavier on commitments and
// timing, a call heavier on pain and objection. One distribution across both describes neither, and
// the moment a second source outweighs the first, every week-on-week comparison silently changes
// meaning without anything looking wrong.
const bySource = new Map();
for (const m of now.values()) {
  for (const [k, v] of m) {
    const mm = /^noema\.source\.([^.]+)\.(.+)$/.exec(k);
    if (mm) {
      const [, src, cat] = mm;
      const row = bySource.get(src) ?? { cats: new Map(), written: 0, grounded: 0 };
      row.cats.set(cat, (row.cats.get(cat) ?? 0) + v);
      bySource.set(src, row);
    }
    const w = /^noema\.(written|grounded)\.(.+)$/.exec(k);
    if (w) {
      const [, which, src] = w;
      const row = bySource.get(src) ?? { cats: new Map(), written: 0, grounded: 0 };
      row[which] += v;
      bySource.set(src, row);
    }
  }
}

if (bySource.size) {
  console.log('\nBY SOURCE  (distribution is shape, not quality — compare a source with itself over time)');
  for (const [src, row] of [...bySource].sort((a, b) => b[1].cats.size - a[1].cats.size)) {
    const total = [...row.cats.values()].reduce((a, b) => a + b, 0);
    if (!total) continue;
    const top = [...row.cats].sort((a, b) => b[1] - a[1]).slice(0, 5)
      .map(([c, n]) => `${c} ${(100 * n / total).toFixed(0)}%`).join(' · ');
    const g = row.written > 0 ? pct(row.grounded, row.written) : '—';
    console.log(`  ${src.padEnd(10)} ${String(total).padStart(6)} claims · grounding ${g} (n=${row.written})`);
    console.log(`  ${''.padEnd(10)} ${top}`);
    const gen = row.cats.get('general') ?? 0;
    if (total >= 50 && gen / total > 0.10) {
      console.log(`  ${''.padEnd(10)} ⚠ general ${(100 * gen / total).toFixed(1)}% — mine it before driving it down (GET-327)`);
    }
  }
}

console.log('\nOUTLIERS');
let found = 0;
for (const [seg, rows] of bySegment) {
  if (rows.length < MIN_WORKSPACES) continue;
  const med = median(rows.map(r => r.groundingRate).filter(x => x !== null));
  if (med === null) continue;
  for (const r of rows) {
    // A rate over a handful of claims is noise, not a finding.
    if (r.groundingRate === null || r.written < 20) continue;
    if (r.groundingRate < med - 0.15) {
      console.log(`  ${r.ws}  grounding ${pct(r.grounded, r.written)} vs ${seg} median ${(100 * med).toFixed(1)}%  (n=${r.written} claims)`);
      found++;
    }
  }
}
if (!found) console.log('  none — no workspace is more than 15 points below its segment on a sample worth trusting');

// ── Movement ────────────────────────────────────────────────────────────────────
const sum = (mm, k) => [...mm.values()].reduce((a, m) => a + (m.get(k) ?? 0), 0);
console.log('\nMOVEMENT (this period vs the one before)');
for (const k of ['noema.claims_written', 'noema.claims_written_grounded', 'llm.unparseable', 'llm.fallback', 'llm.cost_usd']) {
  const a = sum(now, k), b = sum(before, k);
  const delta = b > 0 ? `${a >= b ? '+' : ''}${(100 * (a - b) / b).toFixed(0)}%` : (a > 0 ? 'new' : '—');
  console.log(`  ${k.padEnd(30)} ${String(Math.round(a * 100) / 100).padStart(10)}   ${delta}`);
}

const wrote = sum(now, 'noema.claims_written');
const ground = sum(now, 'noema.claims_written_grounded');
console.log(`\n  GROUNDING, all workspaces: ${pct(ground, wrote)} of ${wrote} claims written`);
console.log('  (honesty, not usefulness — a model that quotes everything and extracts nothing scores 100%)\n');

process.exit(0);
