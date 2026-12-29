// Stage conversion and pipeline created (GET-1930): one definition each, used by the revenue report,
// the deal list and the coverage report. Pure, no imports.
//
// Stage conversion walks each deal's stage history (one ordered walk per deal, re-syncs of the same stage
// collapsed), orders the stages by where they typically appear (the median position, robust to the deal
// that skipped three steps), and counts per stage how many deals entered it and how many went further.
// Terminal stages (won, lost, disqualified, churned) are outcomes, not steps. Below
// STAGE_CONVERSION_MIN_DEALS deals the counts stand and the rates are withheld by the caller.

const DAY = 86_400_000;
const TERMINAL_RE = /closed[\s_-]*won|closed[\s_-]*lost|closed[\s_-]*no|won$|lost$|no[\s_-]*decision|disqualif|unqualif|churn|abandon|cancel(?:led|ed)|not[\s_-]*interested|\bdead\b/i;
const WON_RE = /closed[\s_-]*won|won$/i;
const explicitStatusOf = (o) => {
  const s = String(o?.status ?? o?.value?.status ?? o?.raw?.status ?? '').trim().toLowerCase();
  if (!s) return null;
  if (s === 'won' || s === 'closed_won') return 'won';
  if (s === 'lost' || s === 'closed_lost' || s === 'no_decision' || s === 'disqualified' || s === 'churned' || s === 'closed') return 'terminal';
  if (s === 'open' || s === 'active') return 'open';
  return null;
};
const isStepWon = (step) => (step.status ? step.status === 'won' : WON_RE.test(step.label));
const isStepTerminal = (step) => (step.status ? (step.status === 'won' || step.status === 'terminal') : TERMINAL_RE.test(step.label));
const nums = (xs) => xs.filter((x) => typeof x === 'number' && Number.isFinite(x));
function median(xs) {
  const v = nums(xs).sort((a, b) => a - b);
  if (!v.length) return null;
  const mid = v.length >> 1;
  return v.length % 2 ? v[mid] : (v[mid - 1] + v[mid]) / 2;
}
const round1 = (n) => (n == null ? null : Math.round(n * 10) / 10);
const pct = (n, d) => (d > 0 ? Math.round((n / d) * 1000) / 10 : null);

/** Fewest deals with stage history before a conversion rate is called a pattern. */
export const STAGE_CONVERSION_MIN_DEALS = 8;

export const STAGE_CONVERSION_DEFINITION = () =>
  `For each stage of the team's own pipeline, in the order deals usually pass through them: how many deals entered it and the share that went on to a later stage, read from each deal's stage history (a re-sync of the same stage is not a move). Won, lost, disqualified and churned are outcomes, not stages. With fewer than ${STAGE_CONVERSION_MIN_DEALS} deals carrying stage history the counts are shown and the rates withheld. Median days in a stage is the time to the next stage, gaps under a day left out.`;

export const PIPELINE_CREATED_DEFINITION = () =>
  'The value of deals created (opened in the CRM) in the period, at their amount today, split by what became of them: won, lost, no decision or still open. Deals with no amount add nothing to the value and are counted beside it.';

/**
 * Stage conversion from stage observations [{ entity_id, value, observed_at }] (value a stage label, or
 * { value }). Returns { moved, deals, rows: [{ stage, entered, advanced, conversion_pct, median_days }] }.
 */
export function stageConversion(dealStageObs) {
  return dealFunnelWalk(dealStageObs);
}

/**
 * Pipeline created: deals [{ value_usd, outcome }] created in the window, outcome won | lost | no_decision |
 * anything else (open). Returns the total and the split by outcome.
 */
export function pipelineCreated(deals = []) {
  const value = (d) => { const v = Number(d.value_usd); return d.value_usd != null && Number.isFinite(v) && v > 0 ? v : 0; };
  const total = deals.reduce((a, d) => a + value(d), 0);
  const cohort = (o) => (o === 'won' || o === 'lost' || o === 'no_decision' ? o : 'open');
  const by_outcome = ['won', 'lost', 'no_decision', 'open'].map((k) => {
    const rows = deals.filter((d) => cohort(d.outcome) === k);
    const v = rows.reduce((a, d) => a + value(d), 0);
    return { outcome: k, deals: rows.length, value_usd: v || null, share_pct: pct(v, total) };
  }).filter((r) => r.deals > 0);
  return {
    created_usd: total || null, deals: deals.length, deals_without_amount: deals.filter((d) => value(d) === 0).length,
    by_outcome, definition: PIPELINE_CREATED_DEFINITION(),
  };
}

function dealFunnelWalk(dealStageObs) {
  // One ordered walk per deal, consecutive repeats collapsed. A re-sync writes the current
  // stage again, and counting that as re-entering the stage would inflate every row.
  const walks = new Map();
  for (const o of dealStageObs) {
    const label = typeof o.value === 'string' ? o.value : (o.value?.value ?? null);
    const t = new Date(o.observed_at ?? o.created_at ?? 0).getTime();
    if (!label || !Number.isFinite(t)) continue;
    const status = explicitStatusOf(o);
    // Normalize inferred + explicit status BEFORE deduplication so a repeated terminal stage
    // changing from missing status -> explicit won/lost never registers as movement (GET-1937).
    const normStatus = status ?? (WON_RE.test(label) ? 'won' : TERMINAL_RE.test(label) ? 'terminal' : null);
    const w = walks.get(o.entity_id) ?? [];
    if (w.length && w[w.length - 1].label === label) {
      const prev = w[w.length - 1];
      const prevOpenLike = !prev.normStatus || prev.normStatus === 'open';
      const curOpenLike = !normStatus || normStatus === 'open';
      if (prevOpenLike && curOpenLike) {
        if (status === 'open') { prev.status = 'open'; prev.normStatus = 'open'; }
        continue;
      }
      if (normStatus === prev.normStatus) {
        if (status && !prev.status) prev.status = status;
        continue;
      }
      // Distinct open <-> terminal/won transition on the same stage label (e.g., Proposal open -> won): keep both steps.
    }
    w.push({ label, at: t, status, normStatus });
    walks.set(o.entity_id, w);
  }

  // Rank each stage by where it typically appears. A median index is robust to the one deal
  // that skipped three steps, which an average is not.
  // A stage label is globally terminal only when every observation of that label carries a terminal
  // CRM status, OR its name matches TERMINAL_RE without ever being observed explicitly open (GET-1937).
  // Exclude terminal steps when collecting stage positions so terminal outcomes at an active stage
  // (e.g., Proposal-only losses) never distort stage ranking.
  const positions = new Map();
  const labelCounts = new Map();
  const explicitlyOpenLabels = new Set();
  for (const w of walks.values()) {
    const seen = new Set();
    let activeIdx = 0;
    w.forEach((step) => {
      const counts = labelCounts.get(step.label) ?? { total: 0, terminal: 0 };
      counts.total += 1;
      const terminal = isStepTerminal(step);
      if (terminal) counts.terminal += 1;
      if (step.status === 'open') explicitlyOpenLabels.add(step.label);
      labelCounts.set(step.label, counts);
      if (terminal) return;
      const idx = activeIdx++;
      if (seen.has(step.label)) return;
      seen.add(step.label);
      if (!positions.has(step.label)) positions.set(step.label, []);
      positions.get(step.label).push(idx);
    });
  }
  const alwaysTerminalLabels = new Set(
    [...labelCounts.entries()]
      .filter(([, c]) => c.total > 0 && c.terminal === c.total)
      .map(([label]) => label),
  );
  const rankOf = new Map();
  for (const [label, idxs] of positions) {
    const v = idxs.slice().sort((a, b) => a - b);
    rankOf.set(label, v[v.length >> 1]);
  }

  const ladder = [...rankOf.entries()]
    .filter(([label]) => !alwaysTerminalLabels.has(label) && (!TERMINAL_RE.test(label) || explicitlyOpenLabels.has(label)))
    .sort((a, b) => a[1] - b[1])
    .map(([label]) => label);

  const stats = new Map(ladder.map((l) => [l, { entered: 0, advanced: 0, days: [] }]));
  let moved = 0;
  for (const w of walks.values()) {
    // Count both stage-label moves and meaningful status transitions (e.g., Proposal open -> won) as movement (GET-1937).
    if (w.length > 1) moved += 1;
    // How far the deal got on the ladder. A win is past every stage; a loss, a disqualification, a no-decision
    // or a churn is an outcome, not a step forward, so a deal lost from Discovery never counts as having advanced.
    const won = w.some((x) => isStepWon(x));
    const maxRank = won ? Infinity : Math.max(-1, ...w.filter((x) => !isStepTerminal(x) && !alwaysTerminalLabels.has(x.label)).map((x) => rankOf.get(x.label) ?? -1));
    const seen = new Set();
    w.forEach((step, i) => {
      const st = stats.get(step.label);
      if (!st || seen.has(step.label) || isStepTerminal(step)) return;
      seen.add(step.label);
      st.entered += 1;
      if (maxRank > (rankOf.get(step.label) ?? -1)) st.advanced += 1;
      // Time to the NEXT distinct stage. Sub-day gaps are dropped for the same reason the
      // cycle length drops them: a seeded portal walks a deal through six stages in one
      // second, and "0 days in Discovery" is a statement rather than a gap.
      const next = w[i + 1];
      if (next) {
        const d = (next.at - step.at) / DAY;
        if (d >= 1) st.days.push(d);
      }
    });
  }

  return {
    moved,
    deals: walks.size,
    rows: ladder.map((label) => {
      const st = stats.get(label);
      return {
        canonical: null,
        stage: label,
        entered: st.entered,
        advanced: moved > 0 ? st.advanced : null,
        conversion_pct: moved > 0 ? pct(st.advanced, st.entered) : null,
        median_days: round1(median(st.days)),
      };
    }).filter((r) => r.entered > 0),
  };
}
