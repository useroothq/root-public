// The Mind — calibration metric (Phase 3).
//
// Surfaces the single headline number for "is the Mind getting smarter":
// the calibration gap. A well-calibrated ICP scores the contacts who actually
// convert higher than those who don't, so
//
//   gap = avg(outcome_score | predicted_score >= 70)
//       - avg(outcome_score | predicted_score <  70)
//
// is large and positive. The judge (Phase 4) widens it; this endpoint lets the
// Mind page plot it. See docs/compound-intelligence-mind.md §7.

import { viewerReadContext } from '../../lib/messagePrivacy.mjs';
import { Router } from 'express';
import { runClosedDeals } from '../../lib/closedDealsRecord.mjs';
import { getSupabaseClient, getEntity, listSignals, listNotes, icpSignals, getWorkspaceEntityId, normalizeStage, isLearnableDisposition } from '@useroothq/core';
import { scoreLead } from '@useroothq/core/features';
import { seedScorecardFromMemory } from '../../lib/scorecardSeed.mjs';
import { requireFeature } from '../../lib/access.mjs';
import { writeIcp } from '../../lib/icp.mjs';
import { getIcpModelYaml, saveIcpModelYaml } from '../../lib/icpModelStore.mjs';
import { computeIcpModel } from '../../lib/icpModel.mjs';
import { loadIcpPage } from '../../lib/icpPage.mjs';
import { requestBook, inBook, viewerVisibleAccountSet } from '../../lib/visibility.mjs';
import { fetchIntentByEntity } from '../../lib/icpFit.mjs';

export const mindRouter = Router();

// Building and seeding the ICP scoring model: every plan on Cloud has it, and a self-hosted
// install passes (GET-1722).
const requireIcpModel = requireFeature('icpScoring');

// Features a seed signal's rule may reference. The lead feature snapshot is
// populated by enrichment; until then rules are valid but inert.
// FEATURE_VOCAB + the scorecard-seed routine now live in lib/scorecardSeed.mjs,
// shared with the agent route POST /v2/workspace/scoring-model.

// Monday-of-week key (UTC) — buckets episodes for the weekly trend.
function weekKey(iso) {
  const d = new Date(iso);
  const dow = (d.getUTCDay() + 6) % 7; // 0 = Monday
  d.setUTCDate(d.getUTCDate() - dow);
  return d.toISOString().slice(0, 10);
}

const round3 = (n) => Math.round(n * 1000) / 1000;
const avg = (arr) => (arr.length ? arr.reduce((s, v) => s + v, 0) / arr.length : null);

// GET /api/mind/substrate?workspaceId=… — the compound-intelligence loop,
// stage by stage, read straight from the v2 evidence substrate:
//
//   observations  →  claims (self-healing)  →  predictions  →  calibration
//
// Each stage is a real table. This is the loop made transparent: the
// evidence it has seen, the beliefs it derived, the predictions it staked,
// and how well those predictions held up.
mindRouter.get('/substrate', async (req, res) => {
  try {
    const { workspaceId } = req.query;
    if (!workspaceId) return res.status(400).json({ error: 'workspaceId required' });
    const supabase = getSupabaseClient();
    const sevenDaysAgo = new Date(Date.now() - 7 * 86400_000).toISOString();

    // Totals via count('exact') — Supabase/PostgREST caps row-returning
    // queries at 1000 server-side, so .length of a fetched array LIES about
    // total count. Use head:true count queries for the headline numbers and
    // separate (capped) sample queries for breakdowns.
    // The Foundations page reads only predictions + calibration + top_signals +
    // recent_predictions from this endpoint, so we skip the two 2000-row
    // observations/claims SAMPLE fetches (their by-source / freshness / epistemic
    // breakdowns are unused) and keep only the cheap head-count totals. That trims
    // the endpoint's two heaviest row transfers.
    const [
      obsTotalRes, obs7Res,
      claimsTotalRes,
      jobsRes,
      predTotalRes, predSampleRes,
    ] = await Promise.all([
      // observations total
      supabase.from('observations').select('id', { count: 'exact', head: true })
        .eq('workspace_id', workspaceId),
      // last-7d observations count
      supabase.from('observations').select('id', { count: 'exact', head: true })
        .eq('workspace_id', workspaceId).gte('ingested_at', sevenDaysAgo),
      // claims total
      supabase.from('claims').select('id', { count: 'exact', head: true })
        .eq('workspace_id', workspaceId).is('invalid_at', null),
      // self-healing — the unprocessed recompute queue
      supabase.from('claim_jobs').select('id', { count: 'exact', head: true })
        .eq('workspace_id', workspaceId).is('picked_at', null),
      // predictions total
      supabase.from('predictions').select('id', { count: 'exact', head: true })
        .eq('workspace_id', workspaceId),
      // predictions sample for kind/open/resolved + calibration trend
      supabase.from('predictions')
        .select('kind, predicted_value, outcome_value, predicted_at, resolved_at, feature_snapshot')
        .eq('workspace_id', workspaceId).limit(2000),
    ]);
    if (predSampleRes.error) throw predSampleRes.error;

    const observationsTotal = obsTotalRes.count ?? 0;
    const claimsTotal = claimsTotalRes.count ?? 0;
    const predictionsTotal = predTotalRes.count ?? 0;

    // ── 1. evidence ──────────────────────────────────────────────
    // by-source breakdown intentionally omitted — the Foundations page shows totals
    // only, so we don't pay for the 2000-row sample fetch.
    const sources = [];

    // ── 2. beliefs ───────────────────────────────────────────────
    // freshness / epistemic-class breakdowns omitted for the same reason.
    const freshness = { fresh: 0, aging: 0, suspect: 0, expired: 0 };
    const epistemic = { observed: 0, inferred: 0, predicted: 0, asserted: 0 };

    // ── 3 + 4. predictions and calibration ───────────────────────
    // A well-calibrated model scores the accounts that actually convert
    // higher than those that don't, so
    //   gap = avg(outcome | predicted >= 70) - avg(outcome | predicted < 70)
    // is large and positive.
    const preds = predSampleRes.data || [];
    const byKind = {};
    let open = 0, resolved = 0, won = 0, lost = 0, fit = 0;
    const high = [], low = [];
    const byWeek = new Map();
    for (const p of preds) {
      byKind[p.kind] = (byKind[p.kind] || 0) + 1;
      // Fit accounts = the current qualified list: icp_fit predictions scoring >= 70,
      // open OR resolved. Counted from the same 2000-row sample as open/resolved/won/
      // lost so the tile is consistent with its neighbours.
      if (p.kind === 'icp_fit' && Number(p.predicted_value?.score) >= 70) fit++;
      if (!p.resolved_at) { open++; continue; }
      resolved++;
      const disp = p.outcome_value?.disposition;
      if (disp === 'won') won++;
      else if (disp === 'lost') lost++;
      if (disp === 'already_decided') continue;   // known before scoring: not a test of the score
      const ps = Number(p.predicted_value?.score);
      const os = Number(p.outcome_value?.score);
      if (!Number.isFinite(ps) || !Number.isFinite(os)) continue;
      (ps >= 70 ? high : low).push(os);
      const k = weekKey(p.predicted_at);
      if (!byWeek.has(k)) byWeek.set(k, { high: [], low: [] });
      (ps >= 70 ? byWeek.get(k).high : byWeek.get(k).low).push(os);
    }
    const avgHigh = avg(high), avgLow = avg(low);
    const gap = avgHigh != null && avgLow != null ? round3(avgHigh - avgLow) : null;
    const trend = [...byWeek.entries()]
      .sort((a, b) => a[0].localeCompare(b[0]))
      .map(([week, c]) => {
        const h = avg(c.high), l = avg(c.low);
        return { week, n: c.high.length + c.low.length, gap: h != null && l != null ? round3(h - l) : null };
      });

    // ── 5. compound-intelligence layer — signals, predictions feed, misses, attention ──

    // Active scorecard signals (used both for hit-rate analysis and ranking)
    const activeSignals = await listSignals(supabase, workspaceId, { activeOnly: true });

    // Top firing signals — by re-evaluating each resolved prediction's
    // feature_snapshot through the current Scorecard. We count fires + hits
    // (positive outcome = outcome_value.score >= 0.5).
    const signalStats = new Map();
    for (const s of activeSignals) signalStats.set(s.key, { signal: s, fires: 0, hits: 0 });
    // Decided cohort = resolved predictions with a finite outcome. Lift compares
    // the win rate among accounts where a signal fired vs where it didn't.
    let totalDecided = 0, totalWins = 0;
    for (const p of preds) {
      if (!p.resolved_at) continue;
      // Cohort = won + qualified-lost. 'no_opportunity' (scored but never a real
      // opportunity, then quiet) is excluded so cold touches can't poison the
      // lift. Predictions resolved before dispositions existed fall back to the
      // outcome-score threshold.
      const disp = p.outcome_value?.disposition;
      let isWin;
      if (disp) {
        if (!isLearnableDisposition(disp)) continue;   // no_opportunity, already_decided (GET-1068)
        isWin = disp === 'won';
      } else {
        const out = Number(p.outcome_value?.score);
        if (!Number.isFinite(out)) continue;
        isWin = out >= 0.5;
      }
      totalDecided++;
      if (isWin) totalWins++;
      const snap = p.feature_snapshot || {};
      const features = {};
      for (const [k, v] of Object.entries(snap)) features[k] = v?.value;
      const { fired } = scoreLead(features, icpSignals(activeSignals));
      for (const f of fired) {
        const stat = signalStats.get(f.key);
        if (!stat) continue;
        stat.fires++;
        if (isWin) stat.hits++;
      }
    }
    // lift(signal) = winRate(fired) / winRate(not-fired). Null until both groups
    // have a minimum sample and a non-zero baseline — small cohorts lie.
    const liftOf = (fires, hits) => {
      const notFired = totalDecided - fires;
      const winsNotFired = totalWins - hits;
      if (fires < 3 || notFired < 1) return null;
      const wrFired = hits / fires;
      // metric-ok: one side of a lift ratio, a model statistic
      const wrNot = winsNotFired / notFired;
      if (wrNot <= 0) return null;
      return Math.round((wrFired / wrNot) * 10) / 10;
    };
    const topSignals = [...signalStats.values()]
      .filter(s => s.fires > 0)
      .sort((a, b) => b.fires - a.fires)
      .slice(0, 8)
      .map(s => ({
        key: s.signal.key,
        label: s.signal.label,
        weight: s.signal.weight,
        fires: s.fires,
        hits: s.hits,
        hit_rate: s.fires ? Math.round((s.hits / s.fires) * 100) : 0,
        lift: liftOf(s.fires, s.hits),
        sample: s.fires,
      }));

    // ── deal patterns — the fingerprint of a win vs a loss ───────────────
    // Per outcome cohort, how often each signal fired. share = % of that cohort's
    // deals carrying the signal. This is the "pattern" of won vs lost, one bar
    // chart each. hits = fired in a win, so (fires − hits) = fired in a loss.
    const wonTotal = totalWins;
    const lostTotal = totalDecided - totalWins;
    const firedSignals = [...signalStats.values()].filter(s => s.fires > 0);
    const wonPattern = firedSignals
      .filter(s => s.hits > 0)
      .map(s => ({ key: s.signal.key, label: s.signal.label, count: s.hits, share: wonTotal ? Math.round((s.hits / wonTotal) * 100) : 0 }))
      .sort((a, b) => b.count - a.count).slice(0, 8);
    const lostPattern = firedSignals
      .map(s => ({ key: s.signal.key, label: s.signal.label, count: s.fires - s.hits }))
      .filter(s => s.count > 0)
      .map(s => ({ ...s, share: lostTotal ? Math.round((s.count / lostTotal) * 100) : 0 }))
      .sort((a, b) => b.count - a.count).slice(0, 8);
    const dealPatterns = { won: { total: wonTotal, signals: wonPattern }, lost: { total: lostTotal, signals: lostPattern } };

    // Analyzed-accounts feed — every account we've scored (newest first), one
    // row per account (latest prediction wins), enriched with name + email.
    const recentPredsRes = await supabase
      .from('predictions')
      .select('id, entity_id, predicted_value, predicted_at, outcome_value, resolved_at')
      .eq('workspace_id', workspaceId).eq('kind', 'icp_fit')
      .order('predicted_at', { ascending: false }).limit(500);
    // Dedupe by entity — keep the newest prediction per account — then order by
    // most-recent activity (resolved-now accounts surface above old scores).
    const seenEntity = new Set();
    const recentRows = (recentPredsRes.data || [])
      .filter(r => {
        if (seenEntity.has(r.entity_id)) return false;
        seenEntity.add(r.entity_id);
        return true;
      })
      .sort((a, b) => String(b.resolved_at || b.predicted_at).localeCompare(String(a.resolved_at || a.predicted_at)));
    const recentEntityIds = [...new Set(recentRows.map(r => r.entity_id))];

    let nameByEntity = {}, emailByEntity = {}, domainByEntity = {}, companyByEntity = {}, displayNameByEntity = {};
    if (recentEntityIds.length) {
      const [{ data: claimsForNames }, { data: emailIdents }, { data: domainIdents }] = await Promise.all([
        supabase.from('claims').select('entity_id, property, value')
          .in('entity_id', recentEntityIds).is('invalid_at', null)
          .in('property', ['first_name', 'last_name', 'company', 'name']),
        supabase.from('entity_identifiers').select('entity_id, value')
          .in('entity_id', recentEntityIds).eq('kind', 'email').eq('status', 'active'),
        supabase.from('entity_identifiers').select('entity_id, value')
          .in('entity_id', recentEntityIds).eq('kind', 'domain').eq('status', 'active'),
      ]);
      for (const c of claimsForNames || []) {
        if (c.property === 'company') {
          if (!companyByEntity[c.entity_id] && c.value != null) companyByEntity[c.entity_id] = c.value;
          continue;
        }
        if (c.property === 'name') {
          // Company entities carry their display name as a 'name' claim (the
          // companies view derives its name column from it) — without this,
          // a company with no active domain identifier renders as "Account".
          if (!displayNameByEntity[c.entity_id] && c.value != null) displayNameByEntity[c.entity_id] = c.value;
          continue;
        }
        if (!nameByEntity[c.entity_id]) nameByEntity[c.entity_id] = { first_name: null, last_name: null };
        nameByEntity[c.entity_id][c.property] = c.value;
      }
      for (const i of emailIdents || []) emailByEntity[i.entity_id] = i.value;
      for (const i of domainIdents || []) if (!domainByEntity[i.entity_id]) domainByEntity[i.entity_id] = i.value;
    }

    const buildRecent = (p) => {
      const n = nameByEntity[p.entity_id];
      // Person → full name; company (closed-deal) → its name claim, else domain.
      const name = (n ? [n.first_name, n.last_name].filter(Boolean).join(' ') || null : null) || displayNameByEntity[p.entity_id] || domainByEntity[p.entity_id] || null;
      // Top firing signal keys (recompute, lightweight)
      const snap = p.feature_snapshot || {};
      const features = {};
      for (const [k, v] of Object.entries(snap)) features[k] = v?.value;
      const fired = scoreLead(features, icpSignals(activeSignals)).fired.slice(0, 3).map(f => f.key);
      return {
        id: p.id,
        entity_id: p.entity_id,
        name,
        company: companyByEntity[p.entity_id] || displayNameByEntity[p.entity_id] || domainByEntity[p.entity_id] || null,
        email: emailByEntity[p.entity_id] || null,
        score: p.predicted_value?.score ?? null,
        fit: p.predicted_value?.fit ?? null,
        predicted_at: p.predicted_at,
        resolved_at: p.resolved_at,
        outcome_score: p.outcome_value?.score ?? null,
        disposition: p.outcome_value?.disposition ?? null,
        replied: p.outcome_value?.replied ?? null,
        fired,
      };
    };
    const recentEnriched = recentRows.map(buildRecent);

    // Misses — resolved predictions where the model and reality disagreed
    const misses = recentEnriched
      .filter(p => {
        if (!p.resolved_at || typeof p.outcome_score !== 'number') return false;
        const s = Number(p.score);
        if (!Number.isFinite(s)) return false;
        return (s >= 70 && p.outcome_score < 0.3) || (s < 30 && p.outcome_score > 0.7);
      })
      .slice(0, 10);

    // Attention feed intentionally not computed here — it's unused by the
    // Foundations page and lives behind its own endpoint. Skipping it removes an
    // extra multi-query helper from this hot path.
    const attention = [];

    return res.json({
      observations: {
        total: observationsTotal,
        last_7d: obs7Res.count ?? 0,
        by_source: sources,
      },
      claims: { total: claimsTotal, freshness, epistemic },
      recompute: { pending: jobsRes.count ?? 0 },
      predictions: { total: predictionsTotal, open, resolved, won, lost, fit, by_kind: byKind },
      calibration: {
        resolved: high.length + low.length,
        gap,
        high: { count: high.length, avg_outcome: avgHigh != null ? round3(avgHigh) : null },
        low: { count: low.length, avg_outcome: avgLow != null ? round3(avgLow) : null },
        trend,
      },
      top_signals: topSignals,
      deal_patterns: dealPatterns,
      recent_predictions: recentEnriched,
      misses,
      attention,
    });
  } catch (err) {
    console.error('[GET /api/mind/substrate]', err);
    return res.status(500).json({ error: 'internal_error' });
  }
});

// GET /api/mind/account/:entityId?workspaceId=… — the ICP record for one
// analyzed account, standalone (NOT the CRM contact view). Everything the
// Context page needs to show "what we did to this account": the current fit,
// why it scored, the full trail of scores, and how each resolved outcome fed
// the learning model. Sourced entirely from the ICP substrate (predictions +
// scorecard_runs), independent of the contacts table.
mindRouter.get('/account/:entityId', async (req, res) => {
  try {
    const { workspaceId } = req.query;
    const { entityId } = req.params;
    if (!workspaceId) return res.status(400).json({ error: 'workspaceId required' });
    const supabase = getSupabaseClient();

    // Bind the path :entityId to the caller's already-authorized workspace.
    // verifySupabaseAuth proves the caller belongs to req.query.workspaceId, but
    // NOT that :entityId does. Without this gate a foreign entity UUID leaks its
    // name/email/firmographics/pipeline across tenants (the service-role client
    // bypasses RLS). getEntity returns null when the entity is not in this workspace.
    const entity = await getEntity(supabase, workspaceId, entityId);
    if (!entity) return res.status(404).json({ error: 'not_found' });
    if (!inBook(await requestBook(supabase, workspaceId, req), entityId)) return res.status(404).json({ error: 'not_found' });

    const { data: preds } = await supabase
      .from('predictions')
      .select('id, predicted_value, predicted_at, resolved_at, outcome_value, model_version')
      .eq('workspace_id', workspaceId).eq('entity_id', entityId).eq('kind', 'icp_fit')
      .order('predicted_at', { ascending: false }).limit(30);

    // Flatten each prediction row into trail entries: the row's current
    // (head) score, then any prior scores from re-scores (predicted_value.history),
    // so the trail reads "Re-scored 35 → Scored 15". Newest-first throughout.
    const history = [];
    for (const p of preds || []) {
      const pv = p.predicted_value || {};
      const priors = Array.isArray(pv.history) ? pv.history : [];
      history.push({
        id:            p.id,
        score:         pv.score ?? null,
        fit:           pv.fit ?? null,
        reason:        pv.reason ?? null,
        scored_at:     pv.rescored_at || p.predicted_at,
        rescored:      priors.length > 0,
        resolved_at:   p.resolved_at,
        disposition:   p.resolved_at ? (p.outcome_value?.disposition ?? null) : null,
        outcome_score: p.resolved_at ? (p.outcome_value?.score ?? null) : null,
        learned:       null,
      });
      for (const h of priors) {
        history.push({
          id:            `${p.id}:${h.at}`,
          score:         h.score ?? null,
          fit:           h.fit ?? null,
          reason:        h.reason ?? null,
          scored_at:     h.at,
          rescored:      false,
          resolved_at:   null,
          disposition:   null,
          outcome_score: null,
          learned:       null,
        });
      }
    }

    // Tie each resolved won/lost outcome to the first scorecard_run after it
    // resolved — the run whose training cohort it was part of.
    const learnable = history.filter(h => h.resolved_at && (h.disposition === 'won' || h.disposition === 'lost'));
    if (learnable.length) {
      const { data: runs } = await supabase
        .from('scorecard_runs')
        .select('note, created_at')
        .eq('workspace_id', workspaceId)
        .order('created_at', { ascending: true });
      const runRows = runs || [];
      for (const h of learnable) {
        const run = runRows.find(r => r.created_at >= h.resolved_at);
        if (!run) { h.learned = { status: 'pending' }; continue; }
        const changed = typeof run.note === 'string' && run.note.startsWith('kept');
        const detail = changed ? run.note.replace(/^kept\s+\d+:\s*/, '') : null;
        h.learned = { status: changed ? 'changed' : 'no_change', at: run.created_at, detail };
      }
    }

    // Name/email for the header — from claims + identifiers, not the CRM row.
    let name = null, email = null;
    const [{ data: nameClaims }, { data: emailIdent }] = await Promise.all([
      supabase.from('claims').select('property, value')
        .eq('workspace_id', workspaceId).eq('entity_id', entityId).is('invalid_at', null).in('property', ['first_name', 'last_name']),
      supabase.from('entity_identifiers').select('value')
        .eq('workspace_id', workspaceId).eq('entity_id', entityId).eq('kind', 'email').eq('status', 'active').limit(1),
    ]);
    if (nameClaims?.length) {
      const byProp = Object.fromEntries(nameClaims.map(c => [c.property, c.value]));
      name = [byProp.first_name, byProp.last_name].filter(Boolean).join(' ') || null;
    }
    email = emailIdent?.[0]?.value ?? null;

    // ── Company report — who they are. For a person the firmographics live on
    // their employer (works_at); for a company entity, on itself. Merge: the
    // entity's own claims first, the employer fills any gaps.
    const ownClaimsRes = await supabase.from('claims').select('property, value')
      .eq('workspace_id', workspaceId).eq('entity_id', entityId).is('invalid_at', null);
    let companyClaims = ownClaimsRes.data || [];
    const { data: rels } = await supabase.from('relationships').select('to_entity_id')
      .eq('workspace_id', workspaceId).eq('from_entity_id', entityId).eq('type', 'works_at').is('valid_to', null).limit(1);
    const employerId = rels?.[0]?.to_entity_id ?? null;
    if (employerId) {
      const { data: empClaims } = await supabase.from('claims').select('property, value')
        .eq('workspace_id', workspaceId).eq('entity_id', employerId).is('invalid_at', null);
      const have = new Set(companyClaims.map(c => c.property));
      companyClaims = [...companyClaims, ...(empClaims || []).filter(c => !have.has(c.property))];
    }
    const cm = {};
    for (const c of companyClaims) cm[c.property] = c.value;
    const collect = (prefix) => companyClaims
      .filter(c => c.property.startsWith(prefix) && c.value === true)
      .map(c => c.property.slice(prefix.length).replace(/_/g, ' '));
    const company = {
      what_they_do: cm.what_they_do ?? null,
      industry: cm.industry ?? null,
      company_type: cm.company_type ?? null,
      size_band: cm.size_band ?? (cm.employee_count != null ? String(cm.employee_count) : null),
      funding_stage: cm.funding_stage ?? null,
      country: cm.country ?? null,
      target_market: cm['signal.target_market'] ?? null,
      pricing_model: cm['signal.pricing_model'] ?? null,
      recently_funded: cm['signal.recently_funded'] ?? null,
      product: ['has_api', 'has_docs', 'has_sandbox', 'self_serve_signup', 'free_trial'].filter(k => cm[`signal.${k}`] === true).map(k => k.replace(/_/g, ' ')),
      tech: collect('signal.tech.'),
      hiring: collect('signal.hiring.'),
      compliance: collect('signal.compliance.'),
    };
    const hasCompany = Object.values(company).some(v => Array.isArray(v) ? v.length : (v != null && v !== false));

    // ── Pipeline report — how the deal went, derived from the activity log. ──
    const { data: acts } = await supabase.from('observations')
      .select('property, source, observed_at')
      .eq('workspace_id', workspaceId).eq('entity_id', entityId).eq('kind', 'event').like('property', 'interaction.%')
      .order('observed_at', { ascending: true }).limit(500);
    const events = acts || [];
    const typeOf = (p) => (p || '').replace(/^interaction\./, '');
    const count = (pred) => events.filter(e => pred(typeOf(e.property))).length;
    const pipeline = events.length ? {
      n_touches: events.length,
      n_meetings: count(t => t.includes('meeting') || t.includes('call')),
      n_emails: count(t => t.includes('email')),
      n_linkedin: count(t => t.includes('linkedin')),
      n_replies: count(t => t.includes('reply') || t.includes('replied') || t.includes('received')),
      first_touch_at: events[0].observed_at,
      last_touch_at: events[events.length - 1].observed_at,
      lead_source: events[0].source || null,
      first_touch_type: typeOf(events[0].property),
      stage: cm.pipeline_stage ?? null,
    } : null;

    return res.json({
      account: { entity_id: entityId, name, email, company: cm.company ?? cm.name ?? null },
      icp: history.length ? { current: history[0], history } : null,
      company: hasCompany ? company : null,
      pipeline,
    });
  } catch (err) {
    console.error('[GET /api/mind/account/:entityId]', err);
    return res.status(500).json({ error: 'internal_error' });
  }
});

// GET /api/mind/icp?workspaceId=… — the plain-English ICP, the Scorecard seed.
mindRouter.get('/icp', async (req, res) => {
  try {
    const { workspaceId } = req.query;
    if (!workspaceId) return res.status(400).json({ error: 'workspaceId required' });
    const { data, error } = await getSupabaseClient()
      .from('workspaces')
      .select('icp_text')
      .eq('id', workspaceId)
      .maybeSingle();
    if (error) throw error;
    return res.json({ icp_text: data?.icp_text ?? null });
  } catch (err) {
    console.error('[GET /api/mind/icp]', err);
    return res.status(500).json({ error: 'internal_error' });
  }
});

// PUT /api/mind/icp — set the ICP. Body: { workspaceId, icp_text }.
//
// Writes through lib/icp.mjs so this lands in the Vault and the ICP note as well as the
// column. It used to write `icp_text` alone, which meant editing your ICP here changed
// nothing your agent or the scoring model could see.
mindRouter.put('/icp', async (req, res) => {
  try {
    const { workspaceId, icp_text } = req.body;
    if (!workspaceId) return res.status(400).json({ error: 'workspaceId required' });
    const value = typeof icp_text === 'string' ? icp_text.trim() : '';

    // Clearing it is a different operation from setting it — there is no "empty ICP"
    // foundation, so drop the row rather than upserting a blank one that would keep the
    // onboarding gate open on nothing.
    if (!value) {
      const supabase = getSupabaseClient();
      await supabase.from('foundations').delete().eq('workspace_id', workspaceId).eq('kind', 'icp');
      await supabase.from('workspaces').update({ icp_text: null }).eq('id', workspaceId);
      return res.json({ icp_text: null });
    }

    await writeIcp(getSupabaseClient(), workspaceId, { body_md: value, source: 'root' });
    return res.json({ icp_text: value });
  } catch (err) {
    console.error('[PUT /api/mind/icp]', err);
    return res.status(500).json({ error: 'internal_error' });
  }
});

// GET /api/mind/icp-model?workspaceId=… — the per-workspace ICP dial model as YAML
// (the operator's saved edit, or the repo default seed when none exists yet).
mindRouter.get('/icp-model', async (req, res) => {
  try {
    const { workspaceId } = req.query;
    if (!workspaceId) return res.status(400).json({ error: 'workspaceId required' });
    const yaml = await getIcpModelYaml(getSupabaseClient(), workspaceId);
    return res.json({ yaml });
  } catch (err) {
    console.error('[GET /api/mind/icp-model]', err);
    return res.status(500).json({ error: 'internal_error' });
  }
});

// PUT /api/mind/icp-model — save the dial model. Body: { workspaceId, yaml }.
// Owner/admin only (verifySupabaseAuth already proved workspace membership; we require
// the admin scope on top). Validates the YAML structurally before persisting.
mindRouter.put('/icp-model', async (req, res) => {
  try {
    const { workspaceId, yaml } = req.body;
    if (!workspaceId) return res.status(400).json({ error: 'workspaceId required' });
    if (req.viewerScope !== 'admin') return res.status(403).json({ error: 'owner_or_admin_only' });
    if (typeof yaml !== 'string' || !yaml.trim()) return res.status(400).json({ error: 'yaml required' });
    const result = await saveIcpModelYaml(getSupabaseClient(), workspaceId, yaml, req.internalUserId);
    if (!result.ok) return res.status(422).json({ error: 'invalid_model', details: result.errors });
    return res.json({ ok: true });
  } catch (err) {
    console.error('[PUT /api/mind/icp-model]', err);
    return res.status(500).json({ error: 'internal_error' });
  }
});

// GET /api/mind/scorecard?workspaceId=… — the current weighted signal list.
mindRouter.get('/scorecard', async (req, res) => {
  try {
    const { workspaceId } = req.query;
    if (!workspaceId) return res.status(400).json({ error: 'workspaceId required' });
    const signals = await listSignals(getSupabaseClient(), workspaceId);
    return res.json({ signals });
  } catch (err) {
    console.error('[GET /api/mind/scorecard]', err);
    return res.status(500).json({ error: 'internal_error' });
  }
});

// GET /api/mind/score-quality?workspaceId=… — how good the ICP score is (GET-1069):
// conversion per tier, what was left out, the verdict, and the signals that carry
// the score. The same summary the ICP file's learned block and GET /v2/icp show.
mindRouter.get('/score-quality', async (req, res) => {
  try {
    const { workspaceId } = req.query;
    if (!workspaceId) return res.status(400).json({ error: 'workspaceId required' });
    const model = await computeIcpModel(getSupabaseClient(), workspaceId);
    const carriers = (model.signals || [])
      .filter(s => s.lift != null)
      .sort((a, b) => b.lift - a.lift)
      .slice(0, 6)
      .map(s => ({ key: s.key, label: s.label, weight: s.weight, lift: s.lift, fires: s.fires }));
    res.json({ has_model: model.has_model, quality: model.quality ?? null, carriers });
  } catch (err) {
    console.error('[mind/score-quality]', err.message);
    return res.status(500).json({ error: 'internal_error' });
  }
});

// GET /api/mind/icp-page?workspaceId=… — the ICP page (GET-1074): the ICP file's own words, its
// latest Root change, and the newest backtest (accuracy, tiers, criteria impact, disqualifiers,
// data coverage, recommendations, recent closed deals).
mindRouter.get('/icp-page', async (req, res) => {
  try {
    const { workspaceId } = req.query;
    if (!workspaceId) return res.status(400).json({ error: 'workspaceId required' });
    const sb = getSupabaseClient();
    const visible = await viewerVisibleAccountSet(sb, workspaceId, req.internalUserId, { isAdmin: req.viewerScope === 'admin' });
    res.json(await loadIcpPage(sb, workspaceId, { visible }));
  } catch (err) {
    console.error('[mind/icp-page]', err.message);
    return res.status(500).json({ error: 'internal_error' });
  }
});

// GET /api/mind/icp-map?workspaceId=… — the scored accounts as points for the
// Fit × Intent map: latest icp_fit score (x) + decaying intent score (y) + tier,
// per person entity. Powers the ICP page's account quadrant.
mindRouter.get('/icp-map', async (req, res) => {
  try {
    const { workspaceId } = req.query;
    if (!workspaceId) return res.status(400).json({ error: 'workspaceId required' });
    const supabase = getSupabaseClient();

    const { data: preds } = await supabase.from('predictions')
      .select('entity_id, predicted_value, predicted_at')
      .eq('workspace_id', workspaceId).eq('kind', 'icp_fit')
      .order('predicted_at', { ascending: false }).limit(3000);
    const latest = new Map();
    for (const p of preds || []) if (!latest.has(p.entity_id)) latest.set(p.entity_id, p.predicted_value || {});
    const ids = [...latest.keys()];
    if (!ids.length) return res.json({ accounts: [] });

    const intent = await fetchIntentByEntity(supabase, workspaceId, ids);

    const names = new Map();
    const companies = new Map();
    for (let i = 0; i < ids.length; i += 200) {
      const { data: nc } = await supabase.from('claims')
        .select('entity_id, property, value')
        .eq('workspace_id', workspaceId).in('entity_id', ids.slice(i, i + 200))
        .in('property', ['full_name', 'name', 'first_name', 'last_name', 'company', 'job_title']).is('invalid_at', null);
      const byEnt = new Map();
      for (const c of nc || []) { const m = byEnt.get(c.entity_id) || {}; m[c.property] = c.value; byEnt.set(c.entity_id, m); }
      for (const [eid, m] of byEnt) {
        const nm = m.full_name || m.name || [m.first_name, m.last_name].filter(Boolean).join(' ') || null;
        if (nm) names.set(eid, String(nm));
        if (m.company) companies.set(eid, String(m.company));
      }
    }

    const accounts = ids.map((id) => {
      const pv = latest.get(id) || {};
      if (pv.score == null) return null;
      const it = intent.get(id) || { score: 0 };
      return { id, name: names.get(id) || companies.get(id) || null, company: companies.get(id) || null, fit: Number(pv.score), intent: Number(it.score) || 0, tier: pv.tier ?? null };
    }).filter(Boolean);
    return res.json({ accounts });
  } catch (err) {
    console.error('[GET /api/mind/icp-map]', err);
    return res.status(500).json({ error: 'internal_error' });
  }
});

const SIGNAL_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// PATCH /api/mind/scorecard/signals/:id — edit a signal's label / weight /
// active flag. Body: { workspaceId, label?, weight?, active? }. Scoped to the
// workspace so one tenant can't touch another's Scorecard.
mindRouter.patch('/scorecard/signals/:id', async (req, res) => {
  try {
    const { id } = req.params;
    const { workspaceId, label, weight, active } = req.body;
    if (!workspaceId) return res.status(400).json({ error: 'workspaceId required' });
    if (!SIGNAL_ID_RE.test(id)) return res.status(400).json({ error: 'invalid_id' });

    const updates = {};
    if (typeof label === 'string' && label.trim()) updates.label = label.trim().slice(0, 200);
    if (weight !== undefined && Number.isFinite(Number(weight))) {
      updates.weight = Math.max(-10, Math.min(10, Math.round(Number(weight))));
    }
    if (typeof active === 'boolean') updates.active = active;
    if (Object.keys(updates).length === 0) return res.status(400).json({ error: 'nothing_to_update' });

    const { data, error } = await getSupabaseClient()
      .from('scorecard_signals')
      .update(updates)
      .eq('id', id)
      .eq('workspace_id', workspaceId)
      .select('id, key, label, weight, coverage, active')
      .maybeSingle();
    if (error) throw error;
    if (!data) return res.status(404).json({ error: 'not_found' });
    return res.json({ signal: data });
  } catch (err) {
    console.error('[PATCH /api/mind/scorecard/signals/:id]', err);
    return res.status(500).json({ error: 'internal_error' });
  }
});

// DELETE /api/mind/scorecard/signals/:id — remove a signal. Body: { workspaceId }.
mindRouter.delete('/scorecard/signals/:id', async (req, res) => {
  try {
    const { id } = req.params;
    const { workspaceId } = req.body;
    if (!workspaceId) return res.status(400).json({ error: 'workspaceId required' });
    if (!SIGNAL_ID_RE.test(id)) return res.status(400).json({ error: 'invalid_id' });
    const { error } = await getSupabaseClient()
      .from('scorecard_signals')
      .delete()
      .eq('id', id)
      .eq('workspace_id', workspaceId);
    if (error) throw error;
    return res.json({ ok: true });
  } catch (err) {
    console.error('[DELETE /api/mind/scorecard/signals/:id]', err);
    return res.status(500).json({ error: 'internal_error' });
  }
});

const LAYERS = ['fit', 'pain', 'intent', 'ability'];

// POST /api/mind/scorecard/signals — add a signal the operator typed by hand on the
// ICP page. They pick a layer (fit / pain / intent / ability) and write a plain-English
// criterion; we store it as a keyword (contains_any) signal on that layer, tagged
// manual=true so re-seeding the ICP (sync_icp) never wipes it. Body:
//   { workspaceId, layer, label, weight?, disqualify? }
mindRouter.post('/scorecard/signals', async (req, res) => {
  try {
    const { workspaceId, layer, label, weight, disqualify } = req.body || {};
    if (!workspaceId) return res.status(400).json({ error: 'workspaceId required' });
    const L = String(layer || '').toLowerCase();
    if (!LAYERS.includes(L)) return res.status(400).json({ error: 'invalid_layer' });
    const text = typeof label === 'string' ? label.trim().slice(0, 200) : '';
    if (!text) return res.status(400).json({ error: 'label_required' });

    const isDisqualify = disqualify === true;
    // Default weight: a positive criterion adds, a disqualifier subtracts. Clamp ±10.
    let w = Number.isFinite(Number(weight)) ? Math.round(Number(weight)) : (isDisqualify ? -4 : 2);
    w = Math.max(-10, Math.min(10, w));

    // Keyword terms from the label — split on comma / slash / "or", else the whole phrase.
    const terms = text.split(/[,/]|\bor\b/i).map((t) => t.trim()).filter(Boolean);
    const rule = { feature: 'keywords', op: 'contains_any', value: terms.length ? terms : [text] };
    if (isDisqualify) rule.disqualify = true;

    const key = `manual_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
    const { data, error } = await getSupabaseClient()
      .from('scorecard_signals')
      .insert({
        workspace_id: workspaceId,
        key,
        label: text,
        weight: w,
        rule,
        layer: L,
        manual: true,       // survives ICP re-seeds; tagged "You" on the page
        added_in: null,
        active: true,
      })
      .select('id, workspace_id, key, label, weight, rule, coverage, added_in, active, layer, manual, created_at, updated_at')
      .single();
    if (error) throw error;
    return res.status(201).json({ signal: data });
  } catch (err) {
    console.error('[POST /api/mind/scorecard/signals]', err);
    return res.status(500).json({ error: 'internal_error' });
  }
});

// GET /api/mind/worker-runs?workspaceId=…&limit=50 — surface the
// compound-intelligence loop's run history on the Intelligence page.
//
// Scoped tightly: only the two workers that *are* the loop —
//   mind_outcomes  (outcome resolution, nightly)
//   scorecard_loop (Scorecard learning, nightly)
// Infrastructure workers (crm_sync, pipeline_decay, claim_engine,
// embeddings, lead_replies, score_entities) write to worker_runs too,
// but they belong in a separate "infra" view, not in this one — the
// user wants the loop dashboard to be about the loop, not plumbing.
const LOOP_WORKERS = ['mind_outcomes', 'scorecard_loop'];

mindRouter.get('/worker-runs', async (req, res) => {
  try {
    const { workspaceId } = req.query;
    if (!workspaceId) return res.status(400).json({ error: 'workspaceId required' });
    const limit = Math.min(200, Math.max(1, Number(req.query.limit) || 50));

    // Scope strictly to this workspace. NULL workspace_id rows are cross-tenant
    // infra runs that have nothing to do with one customer's loop — surfacing
    // them here was leaking other workspaces' activity into a fresh tenant.
    const { data, error } = await getSupabaseClient()
      .from('worker_runs')
      .select('id, workspace_id, worker, status, summary, details, error, duration_ms, started_at, finished_at')
      .in('worker', LOOP_WORKERS)
      .eq('workspace_id', workspaceId)
      .order('finished_at', { ascending: false })
      .limit(limit);

    if (error?.code === '42P01' || error?.code === 'PGRST205') {
      return res.json({ runs: [], migration_pending: true });
    }
    if (error) throw error;
    return res.json({ runs: data || [] });
  } catch (err) {
    console.error('[GET /api/mind/worker-runs]', err);
    return res.status(500).json({ error: 'internal_error' });
  }
});

// GET /api/mind/scorecard/runs?workspaceId=… — the learning loop's run history.
mindRouter.get('/scorecard/runs', async (req, res) => {
  try {
    const { workspaceId } = req.query;
    if (!workspaceId) return res.status(400).json({ error: 'workspaceId required' });
    const { data, error } = await getSupabaseClient()
      .from('scorecard_runs')
      .select('id, target, steps, gap_before, gap_after, signal_count, note, created_at')
      .eq('workspace_id', workspaceId)
      .order('created_at', { ascending: false })
      .limit(30);
    if (error) throw error;
    return res.json({ runs: data || [] });
  } catch (err) {
    console.error('[GET /api/mind/scorecard/runs]', err);
    return res.status(500).json({ error: 'internal_error' });
  }
});

// GET /api/mind/context-changes?workspaceId=… — the workspace's context
// evolution: every GTM fact that was superseded, as from→to pairs, newest
// first. Half of the "what it's learned" timeline (the other half is the
// scoring-model runs above) — this is the workspace sharpening its own profile.
mindRouter.get('/context-changes', async (req, res) => {
  try {
    const { workspaceId } = req.query;
    if (!workspaceId) return res.status(400).json({ error: 'workspaceId required' });
    const supabase = getSupabaseClient();
    const entityId = await getWorkspaceEntityId(supabase, workspaceId);
    if (!entityId) return res.json({ changes: [] });

    const all = await listNotes(supabase, workspaceId, { entityId, includeInactive: true, limit: 300 }, viewerReadContext(req, workspaceId));
    const byId = new Map(all.map(n => [n.id, n]));
    const changes = all
      .filter(n => !n.is_active && n.superseded_by && byId.has(n.superseded_by))
      .map(n => {
        const next = byId.get(n.superseded_by);
        return { category: next.category, from: n.content, to: next.content, at: next.created_at, source: next.source };
      })
      .sort((a, b) => new Date(b.at).getTime() - new Date(a.at).getTime())
      .slice(0, 20);
    return res.json({ changes });
  } catch (err) {
    console.error('[GET /api/mind/context-changes]', err);
    return res.status(500).json({ error: 'internal_error' });
  }
});

// POST /api/mind/scorecard/seed — translate the plain-English ICP into a seed
// Scorecard. Body: { workspaceId, force? }. Refuses to clobber an existing
// Scorecard unless force=true.
mindRouter.post('/scorecard/seed', requireIcpModel, async (req, res) => {
  try {
    const { workspaceId, force } = req.body;
    if (!workspaceId) return res.status(400).json({ error: 'workspaceId required' });
    const supabase = getSupabaseClient();

    const r = await seedScorecardFromMemory(supabase, workspaceId, { force });
    if (r.status === 'exists')             return res.status(409).json({ error: 'scorecard_exists', signals: r.signals });
    if (r.status === 'no_icp_memory')      return res.status(400).json({ error: 'no_icp_memory' });
    if (r.status === 'translation_failed') return res.status(502).json({ error: 'translation_failed' });
    return res.status(201).json({ signals: r.signals });
  } catch (err) {
    console.error('[POST /api/mind/scorecard/seed]', err);
    return res.status(500).json({ error: 'internal_error' });
  }
});

// POST /api/mind/closed-deals — build the scoring model from real closed deals.
// Body: { workspaceId, won: [domain|{domain}], lost: [domain|{domain}] }
// For each account: resolve a company entity, extract website signals, record the
// won/lost outcome, then run contrastive lift discovery over the cohort and seed
// the Scorecard from what actually predicts revenue. The owned, no-CSV version of
// Deepline's signal discovery. See docs/icp-from-closed-deals.md, Step 5. Recording the deals is
// public (lib/closedDealsRecord.mjs); learning from them is lib/closedDealsLearn.mjs.
mindRouter.post('/closed-deals', requireIcpModel, async (req, res) => {
  try {
    const { workspaceId, won = [], lost = [] } = req.body;
    if (!workspaceId) return res.status(400).json({ error: 'workspaceId required' });
    const r = await runClosedDeals(getSupabaseClient(), workspaceId, { won, lost });
    if (r.need_more_deals) return res.status(400).json({ error: 'need_more_deals', detail: 'add at least one closed deal (a won or lost domain)' });
    return res.status(201).json(r);
  } catch (err) {
    console.error('[POST /api/mind/closed-deals]', err);
    return res.status(500).json({ error: 'internal_error' });
  }
});

// GET /api/mind/journey — the customer-journey funnel, bucketed into the eight
// human stages the Pipeline page shows. For each acquisition stage: how many ever
// reached it, how many advanced to the next, the conversion rate, median days
// spent in it, and how many dropped (went terminal) from it. Powers the
// click-a-stage drill-down. Un-metered; person-centric (personal/team excluded).
// Buckets group the funnel's rungs into the coarser journey the page shows. The
// bucket KEYS are unchanged (the frontend reads them by name); only which stages
// feed each one moved to the new ladder. The old 'onboarding' bucket is gone —
// no backend stage ever produced it, so it was permanently empty.
const J_BUCKETS = [
  { key: 'new', stages: ['identified'] },
  { key: 'engaged', stages: ['connected'] },
  { key: 'evaluating', stages: ['interested', 'meeting_booked', 'discovery', 'demo'] },
  { key: 'closing', stages: ['negotiation'] },
  { key: 'customer', stages: ['closed_won'] },
];
const J_ACQ = ['new', 'engaged', 'evaluating', 'closing', 'customer'];
const J_TERMINAL = new Set(['closed_lost', 'disqualified', 'churned']);
// Normalize first: this reads the historical observation log, where rows still
// hold pre-migration names. A raw lookup would bucket every one of them as null
// and quietly empty the journey.
const jBucketFor = (s) => {
  const n = normalizeStage(s);
  return n ? (J_BUCKETS.find(b => b.stages.includes(n))?.key ?? null) : null;
};
const jMedian = (arr) => { if (!arr.length) return null; const a = [...arr].sort((x, y) => x - y); const m = Math.floor(a.length / 2); return Math.round(a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2); };

mindRouter.get('/journey', async (req, res) => {
  try {
    const { workspaceId } = req.query;
    if (!workspaceId) return res.status(400).json({ error: 'workspaceId required' });
    const supabase = getSupabaseClient();

    // Every pipeline_stage transition, oldest-first, so each entity's list is a timeline.
    const obs = [];
    for (let from = 0; ; from += 1000) {
      const { data, error } = await supabase.from('observations')
        .select('entity_id, value, observed_at')
        .eq('workspace_id', workspaceId).eq('property', 'pipeline_stage')
        .order('observed_at', { ascending: true })
        .range(from, from + 999);
      if (error) throw error;
      if (!data?.length) break;
      obs.push(...data);
      if (data.length < 1000) break;
    }

    // Person-centric: only contacts, and drop personal/team (not deals).
    const allIds = [...new Set(obs.map(o => o.entity_id).filter(Boolean))];
    const isContact = new Set(); const skip = new Set();
    for (let i = 0; i < allIds.length; i += 100) {
      const { data } = await supabase.from('contacts')
        .select('id, is_personal, is_internal')
        .in('id', allIds.slice(i, i + 100));
      for (const c of data || []) { isContact.add(c.id); if (c.is_personal || c.is_internal) skip.add(c.id); }
    }

    // Per-entity bucket timeline (collapse consecutive duplicate buckets; keep terminal as its own marker).
    const tl = new Map();
    for (const o of obs) {
      if (!isContact.has(o.entity_id) || skip.has(o.entity_id)) continue;
      const stage = typeof o.value === 'string' ? o.value : String(o.value ?? '');
      const b = J_TERMINAL.has(stage) ? 'terminal' : jBucketFor(stage);
      if (!b) continue;
      const seq = tl.get(o.entity_id) || tl.set(o.entity_id, []).get(o.entity_id);
      if (!seq.length || seq[seq.length - 1].b !== b) seq.push({ b, at: o.observed_at });
    }

    const reached = {}, advanced = {}, dropped = {}, current = {}, timeIn = {};
    for (const b of J_BUCKETS) { reached[b.key] = 0; advanced[b.key] = 0; dropped[b.key] = 0; current[b.key] = 0; timeIn[b.key] = []; }

    for (const seq of tl.values()) {
      const buckets = seq.map(x => x.b);
      const nonTerminal = buckets.filter(b => b !== 'terminal');
      const reachedSet = new Set(nonTerminal);
      const cur = nonTerminal[nonTerminal.length - 1];
      if (cur && current[cur] != null) current[cur]++;
      for (const b of J_BUCKETS) if (reachedSet.has(b.key)) reached[b.key]++;
      for (let i = 0; i < J_ACQ.length - 1; i++) {
        if (reachedSet.has(J_ACQ[i]) && reachedSet.has(J_ACQ[i + 1])) advanced[J_ACQ[i]]++;
      }
      if (buckets[buckets.length - 1] === 'terminal' && cur && dropped[cur] != null) dropped[cur]++;
      for (let i = 0; i < seq.length - 1; i++) {
        if (seq[i].b !== 'terminal' && timeIn[seq[i].b]) timeIn[seq[i].b].push((new Date(seq[i + 1].at) - new Date(seq[i].at)) / 86400000);
      }
    }

    const stages = J_BUCKETS.map(b => {
      const isAcq = J_ACQ.includes(b.key);
      const hasNext = isAcq && J_ACQ.indexOf(b.key) < J_ACQ.length - 1;
      return {
        key: b.key,
        reached: reached[b.key],
        advanced: advanced[b.key],
        conversion: (hasNext && reached[b.key]) ? +(advanced[b.key] / reached[b.key]).toFixed(2) : null,
        dropped: dropped[b.key],
        median_days: jMedian(timeIn[b.key]),
      };
    });
    return res.json({ stages, total_tracked: tl.size });
  } catch (err) {
    console.error('[GET /api/mind/journey]', err);
    return res.status(500).json({ error: 'internal_error' });
  }
});

