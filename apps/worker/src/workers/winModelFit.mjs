// Win-model fitting — layer 3's learning loop.
//
// Assembles the (deal, week) training panel from every CLOSED deal's reconstructed
// history, fits the offset-logistic coefficients (prior-centered L2, sign constraints,
// the 20/50-win unfreeze schedule, time-ordered holdout — all in @useroothq/core winModel.ts),
// and stores the result in win_models. runForecast only APPLIES a stored fit when it beat
// the stage-only baseline out-of-sample; everything else keeps the hand-set defaults, so
// this job can run safely from day one — on a young workspace it simply concludes
// "not enough wins" and stores nothing.
//
// Point-in-time honesty, feature by feature (the freeze date is the panel row's date):
//   stage, age, activity, stakeholders  reconstructed from timestamped interactions
//   objections, competitors             note.% claims filtered by valid_from/invalid_at
//                                       (already historized — each is its own claim row)
//   icp fit/pain/ability                the icp.% history observations (logged on change
//                                       by writeLayerClaims); claims as fallback for
//                                       history older than the log, marked approximate
//   intent                              replayed: gather once per deal, filter the event
//                                       lists to the row's date, re-score with the clock
//                                       moved back (scoreIntent is pure)
//
// Also runs contrastive discovery (discoverSignals) over the same closed-deal episodes —
// the "features beyond the twelve" surface. Proposals are STORED on the model row for
// review, not auto-wired into coefficients.

import {
  getSupabaseClient, listSignals, pipelineFeatures,
  assembleForecast, encodeWinFeatures,
  daysQuietAt, engagementTrendAt, latestValueAt, WIN_FEATURE_VERSION,
  INBOUND_TYPES, isTerminalStage,
} from '@useroothq/core';
import { discoverSignals, trainingRowsFromLadder, fitWinModel } from '@useroothq/core/features';
import { gatherIntent, scoreIntent } from '../intentScore.mjs';

const DAY = 86_400_000;

// Below this many closed deals a fit is pointless (the unfreeze gate needs 20 wins
// anyway) — the cheap pre-check that lets this cron skip thousands of young workspaces.
const MIN_CLOSED_DEALS = 8;

export async function runWinModelFit() {
  const supabase = getSupabaseClient();
  const startedAt = Date.now();
  const stats = { workspaces: 0, fitted: 0, skipped: 0, failed: 0 };

  const wsIds = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await supabase.from('workspaces')
      .select('id').order('id').range(from, from + 999);
    if (error) { console.error('[WIN_MODEL] workspace scan failed:', error.message); return; }
    if (!data?.length) break;
    wsIds.push(...data.map(w => w.id));
    if (data.length < 1000) break;
  }

  for (const ws of wsIds) {
    stats.workspaces++;
    try {
      const outcome = await fitWorkspace(supabase, ws);
      if (outcome === 'fitted') stats.fitted++;
      else stats.skipped++;
    } catch (e) {
      stats.failed++;
      console.error(`[WIN_MODEL] fit failed ws=${ws}:`, e?.message || e);
    }
  }

  console.log(
    `[WIN_MODEL] ${stats.workspaces} workspaces · ${stats.fitted} fitted · ` +
    `${stats.skipped} skipped · ${stats.failed} failed · ${Date.now() - startedAt}ms`,
  );
}

async function fitWorkspace(supabase, ws) {
  const now = Date.now();
  const asm = await assembleForecast(supabase, ws, { now });

  // Closed deals only — the ones with an answer. A win ANYWHERE in the ladder is a win
  // (matching trainingRowsFromLadder / timeToWinRows): 'churned' is only reachable FROM
  // closed_won, so a former customer's ladder ends [..., closed_won, churned] — keying off
  // the last hop alone would label every won-then-churned deal a loss and undercount the
  // wins that drive the unfreeze gate.
  const closed = [];
  for (const [accountId, hops] of asm.laddersByAccount) {
    if (!hops.length) continue;
    const wonHop = hops.find(h => h.stage === 'closed_won');
    const last = hops[hops.length - 1];
    if (wonHop || isTerminalStage(last.stage)) {
      closed.push({ accountId, hops, resolvedAt: wonHop ? wonHop.at : last.at, won: !!wonHop });
    }
  }
  if (closed.length < MIN_CLOSED_DEALS) {
    // Clear any previously stored fit rather than early-returning past it: a workspace
    // whose closed-deal set shrank (merges, retractions) must not keep serving a model the
    // data no longer supports. A no-row delete is free.
    await supabase.from('win_models').delete().eq('workspace_id', ws).then(() => {}, () => {});
    return 'skipped';
  }

  // ── point-in-time sources, fetched once for the workspace ──

  // Contact → company domain, resolved the same way the live scoring cron does
  // (intentScore.mjs): gatherIntent inherits company-level signals (hiring, momentum)
  // through the person's domain, so training without domains would replay intent
  // systematically colder than the live path scores the same evidence.
  const contactIds = [...new Set(
    [...asm.contactTimesByAccount.values()].flatMap(m => [...m.keys()]),
  )];
  const domainByContact = new Map();
  for (let i = 0; i < contactIds.length; i += 200) {
    const grp = contactIds.slice(i, i + 200);
    const { data: dom } = await supabase.from('entity_identifiers')
      .select('entity_id, value')
      .eq('workspace_id', ws).eq('kind', 'domain').in('entity_id', grp);
    for (const d of dom ?? []) domainByContact.set(d.entity_id, (d.value || '').toLowerCase());
  }

  // Objection/competitor claims INCLUDING invalidated ones: the invalid_at stamp is what
  // makes "was this objection open on March 14th" answerable.
  const noteClaims = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await supabase.from('claims')
      .select('entity_id, value, valid_from, invalid_at')
      .eq('workspace_id', ws)
      .like('property', 'note.%')
      .or('value->>category.eq.objection,value->>category.eq.competitor')
      // Unordered LIMIT/OFFSET pages can overlap or skip once matches pass 1000 — and this
      // set only grows (it deliberately keeps invalidated claims). Order by the PK.
      .order('id', { ascending: true })
      .range(from, from + 999);
    if (error) break;
    if (!data?.length) break;
    noteClaims.push(...data);
    if (data.length < 1000) break;
  }
  const accountKey = (entityId) => asm.contactCompany.get(entityId) || entityId;

  // The icp.% history observations (the on-change log). Grouped per account per layer.
  const icpSeries = new Map();   // account -> layer -> [{at, value}]
  for (let from = 0; ; from += 1000) {
    const { data, error } = await supabase.from('observations')
      .select('entity_id, property, value, observed_at')
      .eq('workspace_id', ws)
      .in('property', ['icp.fit', 'icp.pain', 'icp.ability'])
      // Same stable-pagination rule: the history log is append-only and only grows.
      .order('id', { ascending: true })
      .range(from, from + 999);
    if (error) break;
    if (!data?.length) break;
    for (const o of data) {
      const v = Number(typeof o.value === 'object' && o.value !== null ? o.value.value : o.value);
      if (!Number.isFinite(v)) continue;
      const key = accountKey(o.entity_id);
      const layer = o.property.replace('icp.', '');
      const perAccount = icpSeries.get(key) ?? icpSeries.set(key, new Map()).get(key);
      (perAccount.get(layer) ?? perAccount.set(layer, []).get(layer)).push({ at: o.observed_at, value: v });
    }
    if (data.length < 1000) break;
  }

  // Current icp claims as the fallback for dates older than the history log. Approximate
  // by construction (today's value standing in for the past) — the log grows forward and
  // this fallback fades out with it.
  const icpCurrent = new Map();  // account -> {fit, pain, ability}
  {
    const contactIds = [...asm.contactCompany.keys()];
    for (let i = 0; i < contactIds.length; i += 100) {
      const { data } = await supabase.from('claims')
        .select('entity_id, property, value')
        .eq('workspace_id', ws)
        .in('property', ['icp.fit', 'icp.pain', 'icp.ability'])
        .is('invalid_at', null)
        .in('entity_id', contactIds.slice(i, i + 100));
      for (const r of data || []) {
        const n = Number(r.value);
        if (!Number.isFinite(n)) continue;
        const key = accountKey(r.entity_id);
        const cur = icpCurrent.get(key) ?? {};
        const layer = r.property.replace('icp.', '');
        if ((cur[layer] ?? -1) < n) cur[layer] = n;
        icpCurrent.set(key, cur);
      }
    }
  }

  const icpAt = (account, layer, asOfIso) => {
    const series = icpSeries.get(account)?.get(layer);
    const fromLog = series ? latestValueAt(series, asOfIso) : null;
    if (fromLog !== null) return fromLog;
    return icpCurrent.get(account)?.[layer] ?? null;
  };

  const objectionsAt = (account, asOfIso) => {
    let open = 0;
    for (const c of noteClaims) {
      if (accountKey(c.entity_id) !== account) continue;
      if (c.value?.category !== 'objection') continue;
      if ((c.value?.metadata?.status || 'open') !== 'open') continue;
      if (c.valid_from && c.valid_from > asOfIso) continue;
      if (c.invalid_at && c.invalid_at <= asOfIso) continue;
      open++;
    }
    return open;
  };
  const competitorAt = (account, asOfIso) => {
    for (const c of noteClaims) {
      if (accountKey(c.entity_id) !== account) continue;
      if (c.value?.category !== 'competitor') continue;
      if (c.valid_from && c.valid_from > asOfIso) continue;
      if (c.invalid_at && c.invalid_at <= asOfIso) continue;
      return true;
    }
    return false;
  };

  // ── the training panel ──

  const fitRows = [];
  for (const deal of closed) {
    const rows = trainingRowsFromLadder(deal.hops);
    if (!rows.length) continue;
    const account = asm.accounts.get(deal.accountId);
    const times = account?.activityTimes ?? [];
    const perContact = asm.contactTimesByAccount.get(deal.accountId) ?? new Map();
    const firstTouch = account?.firstTouchType ?? null;
    const inbound = !!firstTouch && INBOUND_TYPES.some(t => firstTouch.includes(t));

    // Intent, replayed once per deal: gather the bounded event lists at the deal's LAST
    // row date, then re-score per row by filtering to events at or before that row —
    // scoreIntent is pure, so moving the clock back is free after one gather. The lookback
    // is widened to reach 180 days before the deal's EARLIEST row, not just its last:
    // gatherIntent's window is anchored at the date it is given, and a long-running deal's
    // early rows would otherwise see a truncated event history.
    const persons = [...perContact.keys()]
      .map(id => ({ entity_id: id, domain: domainByContact.get(id) ?? null }));
    const rowTimes = rows.map(r => Date.parse(r.enteredAt)).filter(Number.isFinite);
    if (!rowTimes.length || !persons.length) continue;
    const lastAsOfMs = Math.max(...rowTimes);
    const lookbackDays = 180 + Math.ceil((lastAsOfMs - Math.min(...rowTimes)) / DAY);
    let intentCounts = new Map();
    try {
      intentCounts = await gatherIntent(supabase, ws, persons, lastAsOfMs, { lookbackDays });
    } catch { /* intent stays neutral for this deal */ }
    const intentAt = (asOfMs) => {
      // null when NO evidence precedes the date — the serving side encodes "never scored"
      // as null (neutral), and training must speak the same language. Scoring an empty
      // event set would return 0 ("Dormant"), a real penalty the live path never applies.
      let best = null;
      for (const p of persons) {
        const counts = intentCounts.get(p.entity_id) || {};
        const filtered = {};
        let any = false;
        for (const [cls, isoList] of Object.entries(counts)) {
          const kept = (isoList || []).filter(iso => Date.parse(iso) <= asOfMs);
          if (kept.length) { filtered[cls] = kept; any = true; }
        }
        if (!any) continue;
        const r = scoreIntent(filtered, asOfMs);
        if (best === null || r.score > best) best = r.score;
      }
      return best;
    };

    for (const row of rows) {
      const asOfMs = Date.parse(row.enteredAt);
      if (!Number.isFinite(asOfMs)) continue;
      const asOfIso = row.enteredAt;
      const rungEnteredMs = Date.parse(
        deal.hops.find(h => h.stage === row.stage)?.at ?? row.enteredAt);
      const daysInStage = Math.max(0, (asOfMs - rungEnteredMs) / DAY);
      const median = asm.medianDaysByStage[row.stage];
      let stakeholders = 0;
      for (const ts of perContact.values()) {
        if (ts.some(t => Date.parse(t) <= asOfMs)) stakeholders++;
      }
      let engaged = 0;
      for (const ts of perContact.values()) {
        if (ts.some(t => { const m = Date.parse(t); return m <= asOfMs && asOfMs - m <= 45 * DAY; })) engaged++;
      }

      const pStage = asm.winByStage[row.stage];
      if (!Number.isFinite(pStage) || pStage <= 0 || pStage >= 1) continue;

      fitRows.push({
        x: encodeWinFeatures({
          ageRatio: median != null && median > 0 ? daysInStage / median : null,
          daysQuiet: daysQuietAt(times, asOfMs),
          engagementTrend: engagementTrendAt(times, asOfMs),
          icpFit: icpAt(deal.accountId, 'fit', asOfIso),
          icpPain: icpAt(deal.accountId, 'pain', asOfIso),
          icpAbility: icpAt(deal.accountId, 'ability', asOfIso),
          intentScore: intentAt(asOfMs),
          stakeholderCount: stakeholders || null,
          singleThreaded: engaged <= 1,
          openObjections: objectionsAt(deal.accountId, asOfIso),
          competitorPresent: competitorAt(deal.accountId, asOfIso),
          inbound,
        }),
        pStage,
        label: row.label,
        resolvedAt: row.resolvedAt,
        // Deal identity: drives the distinct-win count for the unfreeze gate and keeps the
        // holdout split at deal granularity (resolvedAt alone collapses on date-only
        // imports where many deals share one midnight).
        dealId: deal.accountId,
      });
    }
  }

  const fit = fitWinModel(fitRows);

  // ── discovery: the features beyond the twelve ──
  // Same contrastive sweep the ICP learning loop runs, pointed at deal outcomes: company
  // firmographics + how-the-deal-went features, disposition-labelled, recency-weighted.
  // Proposals are stored for review — never auto-wired into the regression.
  let discovered = [];
  try {
    const accountIds = closed.map(d => d.accountId);
    const claimsByAccount = new Map();
    for (let i = 0; i < accountIds.length; i += 100) {
      const { data } = await supabase.from('claims')
        .select('entity_id, property, value')
        .eq('workspace_id', ws)
        .is('invalid_at', null)
        .in('entity_id', accountIds.slice(i, i + 100));
      for (const r of data || []) {
        if (String(r.property).startsWith('note.')) continue;   // free text, not features
        const m = claimsByAccount.get(r.entity_id) ?? claimsByAccount.set(r.entity_id, {}).get(r.entity_id);
        m[r.property] = r.value;
      }
    }
    const episodes = closed.map(d => {
      const account = asm.accounts.get(d.accountId);
      const features = { ...(claimsByAccount.get(d.accountId) ?? {}) };
      const pipe = pipelineFeatures(
        (asm.activitiesByAccount.get(d.accountId) ?? []).map(a => ({
          property: a.property, observed_at: a.observed_at,
          source: a.raw && typeof a.raw === 'object' ? a.raw.source ?? null : null,
        })),
      );
      for (const [k, v] of Object.entries(pipe)) if (!(k in features)) features[k] = v;
      return { features, disposition: d.won ? 'won' : 'lost', at: d.resolvedAt };
    });
    const existing = await listSignals(supabase, ws);
    discovered = discoverSignals(episodes, existing);
  } catch { /* discovery is additive — never fails the fit */ }

  // Store only a real fit; a defaults-only result would just shadow the product's own
  // defaults with a stale copy. (Clear any previous row if the fit regressed to default,
  // so runForecast cannot keep applying a fit the data no longer supports.)
  if (fit.basis === 'fitted') {
    await supabase.from('win_models').upsert({
      workspace_id: ws,
      coefficients: fit.coefficients,
      basis: fit.basis,
      training_wins: fit.trainingWins,
      training_losses: fit.trainingLosses,
      training_rows: fit.trainingRows,
      beats_baseline: fit.beatsBaseline,
      holdout: fit.holdout,
      discovered,
      feature_version: WIN_FEATURE_VERSION,
      fitted_at: new Date().toISOString(),
    }, { onConflict: 'workspace_id' });
    console.log(
      `[WIN_MODEL] ws=${ws} fitted on ${fit.trainingRows} rows ` +
      `(${fit.trainingWins}W/${fit.trainingLosses}L) · beats baseline: ${fit.beatsBaseline}` +
      (discovered.length ? ` · ${discovered.length} discovery proposal(s)` : ''),
    );
    return 'fitted';
  }
  await supabase.from('win_models').delete().eq('workspace_id', ws).then(() => {}, () => {});
  return 'skipped';
}
