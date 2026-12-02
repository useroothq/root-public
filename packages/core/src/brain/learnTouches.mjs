// The learning loops from adherence × resonance (GET-1595). Intelligence · Map (mapTouches.mjs) says
// whether our side said what the Brain aims at each buyer; Synthesize (resonance.mjs) says how buyers
// answered. Each slice of our touches lands in one quadrant, and each quadrant does something else:
//
//   on the Brain, landing       scale    the pillar is proven for that slice: "Proven with <slice>" in its How it lands
//   on the Brain, not landing   fix      we said it and buyers did not move: rewrite it for that slice or stop leading with it there
//   off the Brain, landing      promote  reps went off the Brain and buyers moved: the lines they used, suggested as a new pillar, crediting the reps
//   off the Brain, not landing  coach    execution, not strategy: a coaching item for the rep (returned; the scorecard wiring is GET-1611)
//
// "Landing" is against the workspace's own baseline (the mean score of all its settled touches), by at
// least QUAD.delta, on at least QUAD.min touches: a small slice never decides, and the bar moves with the
// team. Cells rank by lift times sample, so a strong small slice still surfaces next to a mild big one.
//
// Strategy changes go through the Brain's queue like the rest of the loop (files.mjs propose): a
// suggestion a person accepts or dismisses, one open suggestion per file, origin memory_loop so the
// Changelog tags it Learning loops, and nothing suggested again within 30 days of a dismissal unless
// the evidence grew (learn.mjs dismissedLately).

import { OUTCOME_SCORE, RES } from './resonance.mjs';
import { propose, listProposals } from './files.mjs';
import { splitSections, joinSections } from './markdown.mjs';
import { dismissedLately } from './learn.mjs';
import { shortQuote } from '../privacy/memoryVisibility.mjs';

const DAY = 86_400_000;

/** The bar: a slice needs `min` settled touches, and a score `delta` above or below the workspace's baseline. */
export const QUAD = { min: RES.minSample, delta: 0.2, days: RES.lookDays, perRun: 6 };

const clip = (s, n) => { const t = String(s ?? '').replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };
const r2 = (x) => Math.round(x * 100) / 100;
const scoreOf = (r) => (Number.isFinite(r.outcome_score) ? r.outcome_score : OUTCOME_SCORE[r.outcome] ?? 0);
/**
 * Rows ready to judge: a touch tagged to a capability counts for the pillars that capability solves (its
 * How it lands lives on the pillar, not the products file). `solves`: capability path -> pillar paths. Pure.
 */
export function onPillars(rows = [], solves = new Map()) {
  return rows.flatMap((r) => (r.brain_path && r.brain_path.includes('#') ? (solves.get(r.brain_path) ?? []).map((p) => ({ ...r, brain_path: p })) : [r]));
}
const settled = (rows) => rows.filter((r) => r.side === 'ours' && r.row_type === 'touch' && r.outcome != null);

function group(rows, keyOf) {
  const m = new Map();
  for (const r of rows) { const k = keyOf(r); if (k == null) continue; if (!m.has(k)) m.set(k, []); m.get(k).push(r); }
  return m;
}
const stats = (rows) => {
  const n = rows.length, sum = rows.reduce((a, r) => a + scoreOf(r), 0);
  return { n, score: n ? sum / n : 0, positive: rows.filter((r) => scoreOf(r) > 0).length, negative: rows.filter((r) => scoreOf(r) < 0).length,
    accounts: new Set(rows.map((r) => r.company_id).filter(Boolean)).size, claim_ids: rows.map((r) => r.claim_id).filter(Boolean),
    reps: [...new Set(rows.map((r) => r.rep).filter(Boolean))] };
};

/**
 * The quadrant cells. `rows`: pillar_touches rows with outcomes; `slices`: null (all of a pillar's
 * touches), 'segment', 'persona', 'motion'. -> [{ quadrant, brain_path, slice, value, rep?, n, score,
 * baseline, lift, rank, positive, negative, accounts, claim_ids, reps }], best first. Pure.
 */
export function quadrants(rows = [], { slices = [null, 'segment', 'persona'], min = QUAD.min, delta = QUAD.delta } = {}) {
  const all = settled(rows);
  if (!all.length) return [];
  const total = all.reduce((a, r) => a + scoreOf(r), 0);
  // Each cell against the rest of the team (leave-one-out): a cell that is most of the touches never hides itself.
  const restOf = (rs) => { const n = all.length - rs.length; return n > 0 ? (total - rs.reduce((a, r) => a + scoreOf(r), 0)) / n : null; };
  const out = [];
  const judge = (rs, extra, high, low) => {
    const base = restOf(rs);
    if (base == null) return;
    const s = stats(rs), lift = s.score - base;
    const quadrant = lift >= delta ? high : lift <= -delta ? low : null;
    if (quadrant) out.push({ quadrant, ...extra, ...s, score: r2(s.score), baseline: r2(base), lift: r2(lift), rank: Math.abs(lift) * s.n });
  };
  const on = all.filter((r) => r.adherence === 'on' && r.brain_path);
  const off = all.filter((r) => r.adherence === 'off');
  const unmatched = off.filter((r) => !r.brain_path);
  const elsewhere = off.filter((r) => r.brain_path);
  for (const slice of slices) {
    const valueOf = (r) => (slice ? r[slice] ?? null : '');
    for (const [key, rs] of group(on, (r) => { const v = valueOf(r); return v == null ? null : `${r.brain_path}\u0000${v}`; })) {
      if (rs.length < min) continue;
      const [brain_path, value] = key.split('\u0000');
      judge(rs, { brain_path, slice, value: value || null }, 'scale', 'fix');
    }
    // Off the Brain only promotes inside a slice: "it landed with everyone" is not a buyer to write a pillar for.
    if (!slice) continue;
    // Lines that matched no file and landed: a new pillar for that slice.
    for (const [value, rs] of group(unmatched, (r) => r[slice] ?? null)) if (rs.length >= min) judge(rs, { brain_path: null, slice, value }, 'promote', null);
    // A pillar aimed elsewhere that landed with this slice: the slice belongs in its For, not in a copy of it.
    for (const [key, rs] of group(elsewhere, (r) => (r[slice] ? `${r.brain_path}\u0000${r[slice]}` : null))) {
      if (rs.length < min) continue;
      const [brain_path, value] = key.split('\u0000');
      judge(rs, { brain_path, slice, value }, 'extend', null);
    }
  }
  for (const [rep, rs] of group(off, (r) => r.rep ?? null)) if (rs.length >= min) judge(rs, { brain_path: null, slice: null, value: null, rep }, null, 'coach');
  return out.sort((a, b) => b.rank - a.rank);
}

const sliceName = (c) => c.value ?? 'everyone';
const evidenceOf = (c, quotes = []) => ({ counts: { mentions: c.n, accounts: c.accounts }, ...(quotes.length ? { quotes } : {}) });
const line = (c) => `${c.n} touches score ${c.score} against ${c.baseline} for the team (${c.positive} moved forward, ${c.negative} went the other way)`;

/**
 * The suggestions from the quadrant cells: proven and not-landing lines into each pillar's How it lands
 * (one suggestion per pillar, its cells together), and each promoted slice as a new pillar built from the
 * lines reps used, crediting them. `textOf(claim_id)` -> { content, quote, speaker } | null. Coaching
 * cells are not suggestions. Pure.
 */
export function touchProposals(cells = [], { textOf = () => null } = {}) {
  const byPath = new Map();
  const out = [];
  for (const c of cells) {
    if (c.quadrant === 'scale' || c.quadrant === 'fix') {
      const text = c.quadrant === 'scale'
        ? `Proven with ${sliceName(c)}: ${line(c)}. Lead with it there.`
        : `Not landing with ${sliceName(c)}: ${line(c)}. Rewrite it for them or stop leading with it there.`;
      if (!byPath.has(c.brain_path)) byPath.set(c.brain_path, { path: c.brain_path, fields: { lands: [] }, cells: [], rank: 0 });
      const p = byPath.get(c.brain_path);
      p.fields.lands.push(text); p.cells.push(c); p.rank = Math.max(p.rank, c.rank);
    } else if (c.quadrant === 'promote') {
      const said = c.claim_ids.map(textOf).filter(Boolean);
      const lines = [...new Set(said.map((x) => clip(x.content, 200)).filter(Boolean))].slice(0, 5);
      const quotes = said.filter((x) => x.quote).map((x) => ({ text: shortQuote(x.quote), label: x.speaker ? `${x.speaker}, our side` : 'our side' })).filter((q) => q.text).slice(0, 3);
      const reps = c.reps.length ? c.reps.join(', ') : 'the team';
      out.push({
        section: 'pillars', quadrant: 'promote', rank: c.rank,
        // A stable title per slice, so the suggestion keeps one path, merges and is remembered when dismissed.
        title: `What lands with ${sliceName(c)}`,
        body: `Lines our side used off the Brain that landed with ${sliceName(c)}. Name the pain they answer, then accept or dismiss.`,
        fields: { for: [sliceName(c)], proof: lines },
        evidence: evidenceOf(c, quotes),
        reason: clip(`Off the Brain and landing with ${sliceName(c)}: ${line(c)}. Credit: ${reps}.`, 400),
      });
    } else if (c.quadrant === 'extend') {
      out.push({ path: c.brain_path, quadrant: 'extend', rank: c.rank, fields: { for: [sliceName(c)] }, evidence: evidenceOf(c),
        reason: clip(`Aimed elsewhere, but landing with ${sliceName(c)}: ${line(c)}. Add them to who it is for. Credit: ${c.reps.join(', ') || 'the team'}.`, 400) });
    }
  }
  for (const p of byPath.values()) {
    const top = p.cells.sort((a, b) => b.rank - a.rank)[0];
    out.push({ path: p.path, quadrant: top.quadrant, rank: p.rank, fields: p.fields,
      evidence: { counts: { mentions: Math.max(...p.cells.map((x) => x.n)), accounts: Math.max(...p.cells.map((x) => x.accounts)) } },
      reason: clip(p.fields.lands.join(' '), 400) });
  }
  return out.sort((a, b) => b.rank - a.rank);
}

// ── A pillar's How it lands: one line per slice ─────────────────────────────

const LANDS = 'How it lands';
const VERDICT = /^-?\s*(Proven with|Not landing with)\s+(.+?):\s+\d/i;
/** A How it lands line's slice and verdict: { slice, verdict } | null. Pure. */
export function landsKey(line) {
  const m = VERDICT.exec(String(line ?? '').trim());
  return m ? { slice: m[2].trim().toLowerCase(), verdict: /^proven/i.test(m[1]) ? 'proven' : 'not_landing' } : null;
}
const DAY_LABEL = (at) => new Date(at).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }).replace(/,/g, '');

/**
 * A pillar's text with its How it lands set from the learning loops: each new line replaces the line for
 * the same slice (so numbers stay current and a flipped verdict never sits next to the old one), other
 * lines stay. -> { text, changed } where `changed` is false when every slice already had the same verdict:
 * a fresher number alone is not worth asking a person about. Pure.
 */
export function setLands(text, lines = [], { at = Date.now() } = {}) {
  const parts = splitSections(String(text ?? ''));
  let sec = parts.sections.find((x) => x.heading.trim().toLowerCase() === LANDS.toLowerCase());
  const had = sec ? sec.text.split('\n').filter((l) => l.trim().startsWith('-')) : [];
  const before = new Map(had.map((l) => [landsKey(l)?.slice, landsKey(l)?.verdict]).filter(([k]) => k));
  const fresh = lines.map((l) => ({ l, k: landsKey(l) })).filter((x) => x.k);
  const changed = fresh.some(({ k }) => before.get(k.slice) !== k.verdict);
  const slices = new Set(fresh.map(({ k }) => k.slice));
  const kept = had.filter((l) => { const k = landsKey(l); return !k || !slices.has(k.slice); });
  const body = [...kept, ...fresh.map(({ l }) => `- ${l} (learning loops, ${DAY_LABEL(at)})`)].join('\n');
  if (sec) sec.text = body; else { sec = { heading: LANDS, text: body }; parts.sections.push(sec); }
  return { text: `${joinSections(parts)}\n`, changed };
}

async function pages(query) {
  const out = [];
  for (let at = 0; ; at += 1000) {
    const { data, error } = await query().order('id').range(at, at + 999).then((r) => r, (e) => ({ error: e }));
    if (error) throw new Error(error.message ?? String(error));
    out.push(...(data ?? []));
    if ((data ?? []).length < 1000) return out;
  }
}

/**
 * Read the workspace's settled touches, put each slice in its quadrant and suggest the strategy changes.
 * -> { proposed, merged, skipped, cells, coach } (coach: the rep cells, for the scorecard). Never throws on
 * a workspace without touches.
 */
export async function learnFromTouches(db, ws, { now = Date.now(), days = QUAD.days, limit = QUAD.perRun } = {}) {
  const out = { proposed: 0, merged: 0, skipped: 0, cells: 0, coach: [] };
  const since = new Date(now - days * DAY).toISOString();
  let rows;
  try {
    rows = (await pages(() => db.from('pillar_touches').select('id, claim_id, side, row_type, brain_path, company_id, rep, segment, persona, motion, adherence, outcome, outcome_score, said_at')
      .eq('workspace_id', ws).eq('side', 'ours').eq('row_type', 'touch').gte('said_at', since))).filter((r) => !(Date.parse(r.said_at) < Date.parse(since)));
  } catch (e) { return { ...out, reason: `no_touches: ${e.message}` }; }
  const { listFiles } = await import('./files.mjs');
  const { mapEntries } = await import('./mapTouches.mjs');
  const solves = new Map(mapEntries(await listFiles(db, ws, {}, {}).catch(() => [])).filter((e) => e.kind === 'capability').map((e) => [e.path, e.solves ?? []]));
  const cells = quadrants(onPillars(rows, solves));
  out.cells = cells.length;
  out.coach = cells.filter((c) => c.quadrant === 'coach').map(({ rep, n, score, baseline, lift }) => ({ rep, n, score, baseline, lift }));
  if (!cells.some((c) => c.quadrant !== 'coach')) return out;

  const ids = [...new Set(cells.filter((c) => c.quadrant === 'promote').flatMap((c) => c.claim_ids))];
  const text = new Map();
  for (let i = 0; i < ids.length; i += 200) {
    const { data } = await db.from('claims').select('id, value').eq('workspace_id', ws).in('id', ids.slice(i, i + 200)).then((r) => r, () => ({ data: [] }));
    for (const c of data ?? []) text.set(c.id, { content: c.value?.content ?? c.value?.label ?? null, quote: c.value?.metadata?.quote ?? null, speaker: c.value?.metadata?.speaker ?? null });
  }
  const proposals = touchProposals(cells, { textOf: (id) => text.get(id) ?? null });
  const dismissed = await listProposals(db, ws, { status: 'dismissed', limit: 500 }).catch(() => []);
  const paths = proposals.filter((p) => p.path).map((p) => p.path);
  const bodies = new Map();
  for (let i = 0; i < paths.length; i += 200) {
    const { data } = await db.from('workspace_context_files').select('path, body').eq('workspace_id', ws).in('path', paths.slice(i, i + 200)).then((r) => r, () => ({ data: [] }));
    for (const f of data ?? []) bodies.set(f.path, f.body ?? '');
  }
  let made = 0;
  for (const { quadrant, rank, ...raw } of proposals) {
    if (made >= limit) break;
    let p = raw;
    if (raw.path && raw.fields?.lands) {
      if (!bodies.has(raw.path)) { out.skipped++; continue; }   // the pillar is gone
      const { text: next, changed } = setLands(bodies.get(raw.path), raw.fields.lands, { at: now });
      if (!changed) { out.skipped++; continue; }   // every slice already says this
      const { fields, ...rest } = raw;
      p = { ...rest, replace: next };
    }
    if (dismissedLately(p, dismissed, { now })) { out.skipped++; continue; }
    made++;
    try {
      const r = await propose(db, ws, p, { kind: 'system' }, { origin: 'memory_loop', reason: p.reason, at: new Date(now), match: false });
      if (r.skipped) out.skipped++; else if (r.merged) out.merged++; else out.proposed++;
    } catch (e) { console.warn(`[brain-learn] touches ${ws} ${p.path ?? p.title}: ${e?.message ?? e}`); out.skipped++; }
  }
  return out;
}
