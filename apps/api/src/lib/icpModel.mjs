import { listNotes, systemReadContext, TIER_META, IMPACT_LABEL, RATIO_CAP, summarizeScoreQuality, computeIcpModel } from '@useroothq/core';

// The ICP model, rendered for write-back into the user's own ICP file.
//
// Root keeps the ICP PROSE as a mirror of the user's file (context/icp.md), but
// it OWNS the learned half: which signals actually predict a win, by how much,
// and whether the model is calibrated. That learned half is what gets written
// back into their file inside a fenced <!-- root:icp --> block, so the file they
// already maintain keeps sharpening underneath their own words.
//
// This module computes that learned model (computeIcpModel), finds the file to
// write it into (findIcpSourcePath), and renders the block (renderIcpBlock).
// readIcpModel puts the three together for GET /v2/workspace/icp/model and GET /v2/icp
// (routes/v2/workspaceStatus.mjs reaches it through lib/icpScorer.mjs). Cloud-only: the
// learned half is Root Cloud's model (GET-754 slice 8).

// The default file Root reads/writes when the user has no existing ICP file and
// the agent creates one during onboarding. Convention-aligned (context/ is where
// Claude Code GTM setups keep foundations).
export const DEFAULT_ICP_PATH = 'context/icp.md';

export const ICP_BLOCK_START = '<!-- root:icp start -->';
export const ICP_BLOCK_END = '<!-- root:icp end -->';

// summarizeScoreQuality and computeIcpModel live in core (services/icpModel.mjs, GET-1414): the
// worker's brain loop reads the model too. Re-exported here for the API's callers.
export { summarizeScoreQuality, computeIcpModel };

const fmtPct = (r) => `${Math.round(r * 1000) / 10}%`;
const fmtN = (n) => n.toLocaleString('en-US');

// The file the learned block writes into: the source_path recorded on the ICP
// section at import time, falling back to the canonical default.
export async function findIcpSourcePath(supabase, workspaceId) {
  const notes = await listNotes(supabase, workspaceId, { categories: ['ICP'], limit: 50 }, systemReadContext(workspaceId));
  for (const n of notes) {
    const sp = n.metadata?.source_path;
    if (sp) return sp;
  }
  return DEFAULT_ICP_PATH;
}

const fmtWeight = (w) => (w > 0 ? `+${w}` : `${w}`);

// Render the fenced block the agent writes into the user's ICP file. The server
// renders it (not the agent) so the format is controlled centrally. Everything
// between the markers is Root-owned and regenerated each sync.
export function renderIcpBlock(model, { syncedAt } = {}) {
  const date = (syncedAt || new Date().toISOString()).slice(0, 10);
  const lines = [ICP_BLOCK_START];
  lines.push(
    '<!-- Managed by Root from your closed-deal outcomes. ' +
    'Edit your ICP above or below this block, never inside it. ' +
    'This block is regenerated on each sync. -->'
  );

  if (!model.has_model) {
    lines.push('## ICP scoring model (not built yet)');
    lines.push('');
    lines.push('_No scoring model yet. Run sync_icp to seed it from this file, then add closed deals to sharpen it._');
    lines.push(ICP_BLOCK_END);
    return lines.join('\n');
  }

  if (model.backtest) {
    lines.push(...backtestLines(model.backtest, date, model.quality));
    lines.push(ICP_BLOCK_END);
    return lines.join('\n');
  }

  const drivers = model.signals.filter(s => s.weight > 0).sort((a, b) => b.weight - a.weight);
  // Hard exclusions ("who we are NOT") are pulled out of the detractors so they
  // read as a distinct, decisive list in the user's file — not lumped with the
  // soft loss-drivers the learning loop discovers.
  const exclusions = model.signals.filter(s => s.rule?.disqualify);
  const detractors = model.signals.filter(s => s.weight < 0 && !s.rule?.disqualify).sort((a, b) => a.weight - b.weight);
  // Describe the evidence honestly. Lift can only be LEARNED from wins (losses
  // alone give nothing to contrast against), so a cohort of losses with zero wins
  // is still seed estimates — don't call it "learned … N closed deals" as if the
  // model trained on them. Split won/lost so the header can't overstate.
  const won = model.calibration?.won ?? 0;
  const lost = model.calibration?.lost ?? 0;
  const n = won + lost;
  const learned = won > 0;
  const dealsNote = !model.has_outcomes ? ''
    : learned ? `, ${n} closed deal${n === 1 ? '' : 's'} — ${won} won / ${lost} lost`
    : `, ${lost} closed-lost, no wins yet`;

  lines.push(`## What predicts a win (${learned ? 'learned by Root' : 'seed estimates'}${dealsNote}, synced ${date})`);

  // Trust first (GET-1070): whether to rely on the score is what a reader, person
  // or agent, needs before the drivers.
  const q = model.quality;
  const showQuality = q && (q.graded.won + q.graded.lost + q.left_out.already_decided) > 0;
  if (showQuality) {
    lines.push('');
    lines.push('How good is this score:');
    const out = [];
    if (q.left_out.already_decided) out.push(`${fmtN(q.left_out.already_decided)} left out: already customers or already lost when scored`);
    if (q.left_out.no_opportunity) out.push(`${fmtN(q.left_out.no_opportunity)} never became an opportunity`);
    lines.push(`- Graded on ${fmtN(q.graded.won)} won / ${fmtN(q.graded.lost)} lost${out.length ? `. ${out.join('; ')}` : ''}`);
    const conv = q.tiers.filter(t => t.rate != null).map((t, i) => `${t.label}${i === 0 ? ' converted' : ''} ${fmtPct(t.rate)}`);
    if (conv.length) lines.push(`- ${conv.join(' · ')}`);
    lines.push(`- ${q.verdict.text}`);
    lines.push(`- For agents: ${q.verdict.key === 'separates'
      ? 'route on the tier.'
      : 'the tier is a hint, not yet proven by outcomes. Check the account yourself before you route on it.'}`);
  }

  // Drivers as a table so the columns line up wherever the file is read.
  const cell = (v) => String(v).replace(/\|/g, '\\|');
  const table = (title, list) => {
    lines.push('');
    lines.push(`| ${title} | Weight | Lift | n |`);
    lines.push('|---|---:|---:|---:|');
    for (const s of list) {
      lines.push(`| ${cell(s.label)} | ${fmtWeight(s.weight)} | ${s.lift != null ? `${s.lift}x` : '–'} | ${s.fires > 0 ? s.fires : '–'} |`);
    }
  };

  if (drivers.length) table('Win drivers', drivers);
  if (exclusions.length) {
    lines.push('');
    lines.push('Not a fit (hard exclusions — capped below Not-ICP):');
    // Show each exclusion with its feature key. Semantic exclusions (exclusion.*)
    // are judged from the website by signal-scan, which reads this block as its
    // lens and records the verdict on the matching key with the normal `record`
    // tool — so the key is shown for both the human and that pass to use.
    for (const s of exclusions) {
      const feat = s.rule?.feature ? `  \`${s.rule.feature}\`` : '';
      lines.push(`- ${s.label}${feat}`);
    }
  }
  if (detractors.length) table('Loss drivers', detractors);
  if (drivers.length || detractors.length) {
    lines.push('');
    lines.push('_Weight feeds the 0-100 ICP score. Lift = how much more often a deal wins when this is true. n = deals behind it._');
  }

  // The calibration gap says what the quality verdict says, less readably; keep it
  // only as the fallback when there is no quality summary.
  if (!showQuality && model.calibration?.gap != null) {
    lines.push('');
    const g = model.calibration.gap;
    const reads = g > 0
      ? 'high-fit accounts convert more than low-fit'
      : 'not yet predictive — add more closed deals';
    lines.push(`Calibration gap ${g > 0 ? '+' : ''}${g} (${reads})`);
  } else if (!model.has_outcomes) {
    lines.push('');
    lines.push('_Seeded from your ICP. Add closed-won and closed-lost deals (train_icp_model) so Root can learn which signals actually predict revenue._');
  }

  lines.push(ICP_BLOCK_END);
  return lines.join('\n');
}

// With a backtest (GET-1074) the block reads like the ICP page: same sections, same words.
const pct1 = (r) => (r == null ? '–' : `${Math.round(r * 1000) / 10}%`);
const cell = (v) => String(v).replace(/\|/g, '\\|');
const fmtX = (x) => (x >= RATIO_CAP ? `${RATIO_CAP}×+` : `${x}×`);

function backtestLines(bt, date, quality) {
  const r = bt.result ?? bt;
  const a = r.accuracy;
  const scored = r.coverage.won.scored + r.coverage.lost.scored;
  const since = r.period?.from ? ` since ${r.period.from.slice(0, 4)}` : '';
  // ", synced <date>)" is the form livingFiles.mjs strips to tell a real change from a new day.
  const out = [`## What the deals say (backtest, synced ${date})`, '', `Score accuracy: ${a.label}`];
  out.push(`- Deals analyzed: ${fmtN(scored)}${since} · win rate ${pct1(a.win_rate)}`);
  if (a.fit_rate != null && a.rest_rate != null) {
    const raw = a.raw_ratio != null ? ` (${fmtX(a.raw_ratio)})` : '';
    const ctl = a.controlled_ratio != null ? `; ${fmtX(a.controlled_ratio)} at equal contact coverage` : '';
    out.push(`- ICP win rate ${pct1(a.fit_rate)} vs ${pct1(a.rest_rate)} non-ICP${raw}${ctl}`);
  }
  if (quality && quality.graded.won + quality.graded.lost > 0) out.push(`- Live: ${fmtN(quality.graded.won)} won / ${fmtN(quality.graded.lost)} lost graded since scoring`);
  out.push(`- For agents: ${a.key === 'validated' ? 'route on the tier.' : 'treat the tier as a hint. Research the account before you route on it.'}`);

  out.push('', 'Win rate by tier', '| Tier | Deals | Win rate | Won / lost |', '|---|---:|---:|---|');
  for (const t of r.tiers) out.push(`| ${t.label} | ${fmtN(t.won + t.lost)} | ${pct1(t.rate)} | ${fmtN(t.won)} / ${fmtN(t.lost)} |`);

  if (r.rules.length) {
    out.push('', 'Scoring criteria', '| Criterion | Weight | Deals | Impact |', '|---|---:|---:|---|');
    for (const c of r.rules) {
      const n = c.fired_won + c.fired_lost;
      const impact = IMPACT_LABEL[c.impact] + ((c.impact === 'positive' || c.impact === 'negative') && c.controlled_lift != null ? ` · ${fmtX(c.controlled_lift)}` : '');
      out.push(`| ${cell(c.label)} | ${fmtWeight(c.weight)} | ${n ? fmtN(n) : '–'} | ${impact} |`);
    }
  }

  if (r.disqualifiers.length) {
    // The feature key stays visible: signal-scan reads this block as its lens and records the
    // verdict on that key with the normal `record` tool.
    const STATUS = { no_data: 'No data', working: 'Working', review: 'Review' };
    out.push('', 'Disqualifiers', '| Disqualifier | Deals capped | Status |', '|---|---:|---|');
    for (const d of r.disqualifiers) {
      const key = d.feature ? ` \`${d.feature}\`` : '';
      out.push(`| ${cell(d.label)}${key} | ${d.capped ? fmtN(d.capped) : '–'} | ${STATUS[d.status]}${d.status === 'review' ? ` · ${d.won} won` : ''} |`);
    }
  }

  if (r.data_coverage.length) out.push('', 'Data coverage', `- ${r.data_coverage.map(c => `${c.label} ${Math.round(c.share * 100)}%`).join(' · ')}`);
  if (r.recommendations.length) {
    out.push('', 'Recommendations');
    for (const x of r.recommendations) out.push(`- ${x.text} (${x.meta})`);
  }
  return out;
}

/** The learned ICP model as GET /v2/workspace/icp/model serves it. Also read by GET /v2/icp. */
export async function readIcpModel(supabase, workspaceId) {
  const model = await computeIcpModel(supabase, workspaceId);
  const target_path = await findIcpSourcePath(supabase, workspaceId);
  const block = renderIcpBlock(model, {});
  return {
    has_model: model.has_model,
    has_outcomes: model.has_outcomes ?? false,
    target_path,
    block,
    block_start: '<!-- root:icp start -->',
    block_end: '<!-- root:icp end -->',
    signals: model.signals,
    calibration: model.calibration,
    quality: model.quality ?? null,   // how good the score is, per tier (GET-1069)
    model_version: model.model_version,
  };
}
