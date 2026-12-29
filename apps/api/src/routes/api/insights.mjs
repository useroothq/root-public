// /api/insights — Settings > Workspace > Insights.
//
// Aggregates two Root-native views for the settings Insights page:
//   1. Capture heatmap: daily calls, emails, and facts captured over a 16-week grid,
//      with active-day streak (current + longest) and range navigation.
//   2. Themes over time: top live themes (fact_themes + claim_themes) bucketed weekly
//      for a smooth stacked area chart, hover summary, and drill-down by category & accounts.
//
// Respects member visibility (viewerScope + requestBook) and supports scope=workspace|mine.

import { Router } from 'express';
import { factThemes, getSupabaseClient } from '@useroothq/core';
import { verifySupabaseAuth } from '../../middleware/supabaseAuth.mjs';
import { isWorkspaceMember } from '../../lib/authz.mjs';
import { inBook, requestBook } from '../../lib/visibility.mjs';
import { viewerScope } from './memoryTopics.mjs';

export const insightsRouter = Router();

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DAY_MS = 86_400_000;
const CHUNK = 500;
const HEATMAP_WEEKS = 16;

const CATEGORY_LABELS = {
  pain: 'Pain',
  objection: 'Objection',
  goal: 'Goal',
  requirement: 'Requirement',
  blocker: 'Blocker',
  risk_signal: 'Risk signal',
  expansion_signal: 'Expansion',
  competitor: 'Competitor',
  our_view: 'Our view',
  friction: 'Friction',
  bug: 'Bug',
  feature_ask: 'Feature ask',
  praise: 'Praise',
  churn_risk: 'Churn risk',
  pricing: 'Pricing',
  must_have: 'Must have',
};

const CALL_PROP = /meeting|call|transcript|recording/i;
const CALL_SOURCE = /^(granola|fathom|fireflies|fellow|gong|zoom|google_calendar|meeting_bot|calendar|cal_com|calendly)$/i;
const EMAIL_PROP = /email|mail/i;
const EMAIL_SOURCE = /^(gmail|gmail_oauth|smtp|outlook|imap|mail)$/i;

/** Format a UTC Date as YYYY-MM-DD. */
export function dayKey(input) {
  if (!input) return null;
  const d = input instanceof Date ? input : new Date(input);
  if (Number.isNaN(d.getTime())) return null;
  return d.toISOString().slice(0, 10);
}

/** Classify an observation into 'call' | 'email' | null for the capture heatmap. Pure. */
export function classifyObservationChannel(property, source) {
  const prop = String(property ?? '');
  const src = String(source ?? '');
  if (CALL_PROP.test(prop) || CALL_SOURCE.test(src)) return 'call';
  if (EMAIL_PROP.test(prop) || EMAIL_SOURCE.test(src)) return 'email';
  return null;
}

/**
 * Compute current and longest consecutive active-day streaks from a Set of YYYY-MM-DD strings.
 * Current streak counts backwards from today (or yesterday if today has no activity yet). Pure.
 */
export function computeStreak(activeDaySet, nowDate = new Date()) {
  const todayStr = dayKey(nowDate);
  if (!todayStr || !activeDaySet || activeDaySet.size === 0) {
    return { current: 0, longest: 0 };
  }

  const todayMs = Date.parse(`${todayStr}T00:00:00Z`);
  let current = 0;
  let cursor = activeDaySet.has(todayStr) ? todayMs : todayMs - DAY_MS;
  while (activeDaySet.has(dayKey(new Date(cursor)))) {
    current++;
    cursor -= DAY_MS;
  }

  const sorted = [...activeDaySet].filter(Boolean).sort();
  let longest = 0;
  let run = 0;
  let prevMs = null;
  for (const ds of sorted) {
    const ms = Date.parse(`${ds}T00:00:00Z`);
    if (Number.isNaN(ms)) continue;
    if (prevMs !== null && ms - prevMs === DAY_MS) {
      run++;
    } else {
      run = 1;
    }
    if (run > longest) longest = run;
    prevMs = ms;
  }

  return { current, longest: Math.max(longest, current) };
}

/**
 * Build a 16-week Sunday-aligned heatmap grid ending in the week of `endDate`. Pure.
 * Each cell has { date, calls, emails, facts, total, isFuture, isToday }.
 */
export function buildHeatmap({ byDay, nowDate = new Date(), offsetWindows = 0, weeks = HEATMAP_WEEKS }) {
  const todayStr = dayKey(nowDate);
  const todayMs = Date.parse(`${todayStr}T00:00:00Z`);
  const anchorMs = todayMs - Math.max(0, offsetWindows) * 28 * DAY_MS;
  const anchor = new Date(anchorMs);
  // Align the right edge to Saturday of the anchor's week so columns are Sunday..Saturday.
  const dow = anchor.getUTCDay(); // 0=Sun..6=Sat
  const endOfWeekMs = anchorMs + (6 - dow) * DAY_MS;
  const totalDays = weeks * 7;
  const startMs = endOfWeekMs - (totalDays - 1) * DAY_MS;

  const days = [];
  let calls = 0;
  let emails = 0;
  let facts = 0;
  let activeDays = 0;

  for (let i = 0; i < totalDays; i++) {
    const ms = startMs + i * DAY_MS;
    const date = dayKey(new Date(ms));
    const isFuture = ms > todayMs;
    const isToday = date === todayStr;
    const entry = !isFuture && byDay.get(date) ? byDay.get(date) : { calls: 0, emails: 0, facts: 0 };
    const total = entry.calls + entry.emails + entry.facts;
    if (!isFuture) {
      calls += entry.calls;
      emails += entry.emails;
      facts += entry.facts;
      if (total > 0) activeDays++;
    }
    days.push({
      date,
      calls: entry.calls,
      emails: entry.emails,
      facts: entry.facts,
      total,
      isFuture,
      isToday,
    });
  }

  return {
    weeks,
    startDate: days[0]?.date ?? todayStr,
    endDate: days[days.length - 1]?.date ?? todayStr,
    canGoForward: offsetWindows > 0,
    totals: { calls, emails, facts, activeDays },
    days,
  };
}

/** Start of the UTC week (Monday 00:00Z) containing `ms`. */
function startOfWeekMonday(ms) {
  const d = new Date(ms);
  const dow = (d.getUTCDay() + 6) % 7; // 0=Mon..6=Sun
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - dow);
}

/**
 * Build weekly theme time-series for the stacked area chart + hover summary + category drill-down. Pure.
 */
export function buildThemeTimeline({ themes, links, claimsById, accountOf, names, faces, hidden, anonFacts, weeks = 8, nowDate = new Date() }) {
  const todayStr = dayKey(nowDate);
  const todayMs = Date.parse(`${todayStr}T00:00:00Z`);
  const thisWeekStart = startOfWeekMonday(todayMs);
  const windowWeeks = Math.min(Math.max(Number(weeks) || 8, 4), 16);
  const firstWeekStart = thisWeekStart - (windowWeeks - 1) * 7 * DAY_MS;

  const buckets = [];
  for (let i = 0; i < windowWeeks; i++) {
    const startMs = firstWeekStart + i * 7 * DAY_MS;
    const d = new Date(startMs);
    const label = i === windowWeeks - 1
      ? 'This week'
      : d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
    buckets.push({ startMs, date: dayKey(d), label });
  }

  const themeById = new Map(themes.map((t) => [t.id, t]));
  const stats = new Map();
  let totalWindowFacts = 0;
  const seenWindowClaims = new Set();

  for (const link of links) {
    const theme = themeById.get(link.theme_id);
    const claim = claimsById.get(link.claim_id);
    if (!theme || !claim) continue;
    const saidIso = claim.valid_from || claim.computed_at || claim.created_at;
    const saidMs = saidIso ? Date.parse(saidIso) : NaN;
    if (Number.isNaN(saidMs) || saidMs < firstWeekStart) continue;

    const weekIdx = Math.min(windowWeeks - 1, Math.max(0, Math.floor((saidMs - firstWeekStart) / (7 * DAY_MS))));
    let st = stats.get(theme.id);
    if (!st) {
      st = {
        theme,
        claimIds: new Set(),
        accounts: new Map(),
        weekly: new Array(windowWeeks).fill(0),
        weekClaimSets: Array.from({ length: windowWeeks }, () => new Set()),
        subCats: new Map(),
        sampleFacts: [],
      };
      stats.set(theme.id, st);
    }

    const catKey = String(claim.value?.category || link.category || 'other').toLowerCase();
    let sub = st.subCats.get(catKey);
    if (!sub) {
      sub = {
        key: catKey,
        label: CATEGORY_LABELS[catKey] || catKey.replace(/_/g, ' ').replace(/^\w/, (c) => c.toUpperCase()),
        claimIds: new Set(),
        weekly: new Array(windowWeeks).fill(0),
      };
      st.subCats.set(catKey, sub);
    }
    if (!sub.claimIds.has(claim.id)) {
      sub.claimIds.add(claim.id);
      sub.weekly[weekIdx]++;
    }

    if (!st.claimIds.has(claim.id)) {
      st.claimIds.add(claim.id);
      if (!seenWindowClaims.has(claim.id)) {
        seenWindowClaims.add(claim.id);
        totalWindowFacts++;
      }
      if (!st.weekClaimSets[weekIdx].has(claim.id)) {
        st.weekClaimSets[weekIdx].add(claim.id);
        st.weekly[weekIdx]++;
      }

      const acctId = accountOf.get(claim.entity_id) ?? claim.entity_id;
      const canNameAcct = acctId && !hidden?.has(acctId) && !anonFacts?.has(claim.id);
      const acctKey = acctId || `claim:${claim.id}`;
      const acctFace = canNameAcct ? faces?.get(acctId) : null;
      const existingAcct = st.accounts.get(acctKey) ?? {
        id: canNameAcct ? acctId : null,
        name: canNameAcct ? (names?.get(acctId) ?? null) : null,
        domain: acctFace?.domain ?? null,
        facts: 0,
      };
      existingAcct.facts++;
      st.accounts.set(acctKey, existingAcct);

      const text = String(claim.value?.quote ?? claim.value?.content ?? '').trim();
      if (text) {
        const meta = claim.value?.metadata ?? {};
        const rawSource = String(meta.source ?? meta.provider ?? meta.channel ?? '').trim();
        const canNameEntity = claim.entity_id && !hidden?.has(claim.entity_id) && !anonFacts?.has(claim.id);
        const entityName = canNameEntity ? (names?.get(claim.entity_id) ?? null) : null;
        const entityFace = canNameEntity ? faces?.get(claim.entity_id) : null;
        const acctName = canNameAcct ? (names?.get(acctId) ?? null) : null;
        st.sampleFacts.push({
          id: claim.id,
          text: text.length > 180 ? `${text.slice(0, 177).trimEnd()}...` : text,
          category: sub.label,
          saidAt: saidIso,
          source: rawSource || null,
          personName: entityName && entityName !== acctName ? entityName : null,
          personPhotoUrl: entityName && entityName !== acctName ? (entityFace?.photo_url ?? null) : null,
          accountName: acctName,
          accountDomain: acctFace?.domain ?? null,
        });
      }
    }
  }

  const ranked = [...stats.values()]
    .filter((s) => s.claimIds.size > 0)
    .sort((a, b) => b.claimIds.size - a.claimIds.size || b.accounts.size - a.accounts.size || a.theme.name.localeCompare(b.theme.name))
    .slice(0, 5);

  const series = ranked.map((st, idx) => {
    const factsCount = st.claimIds.size;
    const sharePct = totalWindowFacts > 0 ? Math.round((factsCount / totalWindowFacts) * 100) : 0;
    const subSeries = [...st.subCats.values()]
      .filter((s) => s.claimIds.size > 0)
      .sort((a, b) => b.claimIds.size - a.claimIds.size)
      .slice(0, 5)
      .map((s) => ({
        key: s.key,
        label: s.label,
        totalFacts: s.claimIds.size,
        weekly: s.weekly,
      }));
    const topAccounts = [...st.accounts.values()]
      .filter((a) => a.name)
      .sort((a, b) => b.facts - a.facts || a.name.localeCompare(b.name))
      .slice(0, 5);
    const recentFacts = st.sampleFacts
      .sort((a, b) => String(b.saidAt ?? '').localeCompare(String(a.saidAt ?? '')))
      .slice(0, 3);

    return {
      id: st.theme.id,
      name: st.theme.name,
      description: st.theme.description || recentFacts[0]?.text || null,
      colorIndex: idx,
      totalFacts: factsCount,
      totalAccounts: st.accounts.size,
      sharePct,
      weekly: st.weekly,
      subSeries,
      topAccounts,
      recentFacts,
    };
  });

  const top = series[0];
  const headline = top
    ? `${top.name} came up most recently`
    : 'No conversation themes yet';

  return {
    headline,
    totalFacts: totalWindowFacts,
    weeks: buckets.map((b) => ({ date: b.date, label: b.label })),
    series,
  };
}

function addDayCount(byDay, dateStr, field) {
  if (!dateStr) return;
  const cur = byDay.get(dateStr) ?? { calls: 0, emails: 0, facts: 0 };
  cur[field]++;
  byDay.set(dateStr, cur);
}

insightsRouter.get('/', verifySupabaseAuth, async (req, res) => {
  try {
    const ws = String(req.query.workspaceId ?? '');
    if (!UUID.test(ws)) return res.status(400).json({ error: 'workspaceId_required' });
    const db = getSupabaseClient();
    if (!req.internalUserId || !(await isWorkspaceMember(db, ws, req.internalUserId))) {
      return res.status(403).json({ error: 'not_a_member' });
    }

    const scopeParam = req.query.scope === 'mine' ? 'mine' : 'workspace';
    const heatmapOffset = Math.min(Math.max(parseInt(String(req.query.heatmapOffset ?? '0'), 10) || 0, 0), 12);
    const themeWeeks = Math.min(Math.max(parseInt(String(req.query.weeks ?? '8'), 10) || 8, 4), 16);
    const now = new Date();
    const lookbackDays = Math.max(365, (HEATMAP_WEEKS + heatmapOffset * 4) * 7 + 14);
    const sinceIso = new Date(now.getTime() - lookbackDays * DAY_MS).toISOString();

    const viewerIds = new Set([req.internalUserId, req.memberUserId].filter(Boolean));

    const [scope, book, connRes] = await Promise.all([
      viewerScope({ db, ws }, req),
      requestBook(db, ws, req),
      db.from('workflow_provider_connections')
        .select('owner_user_id, provider:workflow_providers(name)')
        .eq('workspace_id', ws)
        .eq('is_verified', true),
    ]);

    const connectedProviders = new Set(
      (connRes.data ?? [])
        .filter((c) => !c.owner_user_id || viewerIds.has(c.owner_user_id))
        .map((c) => String(c.provider?.name ?? '').toLowerCase())
        .filter(Boolean),
    );

    // 1. Load observations for calls & emails in lookback window.
    const byDay = new Map();
    const obsRows = [];
    for (let from = 0; from < 10000; from += 1000) {
      let q = db
        .from('observations')
        .select('entity_id, property, source, observed_at, owner_user_id')
        .eq('workspace_id', ws)
        .gte('observed_at', sinceIso)
        .order('observed_at', { ascending: false })
        .range(from, from + 999);
      if (scopeParam === 'mine' && req.internalUserId) {
        q = q.in('owner_user_id', [...viewerIds]);
      }
      const { data, error } = await q;
      if (error) throw error;
      if (!data?.length) break;
      obsRows.push(...data);
      if (data.length < 1000) break;
    }

    for (const o of obsRows) {
      if (o.entity_id && !inBook(book, o.entity_id)) continue;
      const channel = classifyObservationChannel(o.property, o.source);
      if (!channel) continue;
      const dk = dayKey(o.observed_at);
      if (channel === 'call') addDayCount(byDay, dk, 'calls');
      else if (channel === 'email') addDayCount(byDay, dk, 'emails');
    }

    // 2. Load visible live claims (facts) for both the heatmap and the theme timeline.
    const claimsById = new Map();
    for (let from = 0; from < 20000; from += 1000) {
      const { data, error } = await db
        .from('claims')
        .select('id, entity_id, value, valid_from, computed_at')
        .eq('workspace_id', ws)
        .like('property', 'note.%')
        .is('invalid_at', null)
        .is('value->metadata->>doc_type', null)
        .gte('computed_at', sinceIso)
        .order('computed_at', { ascending: false })
        .range(from, from + 999);
      if (error) throw error;
      if (!data?.length) break;
      for (const c of data) {
        if (!scope.visibleFacts.has(c.id)) continue;
        if (scopeParam === 'mine') {
          const owner = scope.factOwner.get(c.id)?.owner ?? c.value?.metadata?.owner_user_id ?? null;
          if (!owner || !viewerIds.has(owner)) continue;
        }
        claimsById.set(c.id, c);
        addDayCount(byDay, dayKey(c.valid_from || c.computed_at), 'facts');
      }
      if (data.length < 1000) break;
    }

    const activeDaySet = new Set();
    for (const [d, counts] of byDay.entries()) {
      if (counts.calls + counts.emails + counts.facts > 0) activeDaySet.add(d);
    }

    const heatmap = {
      ...buildHeatmap({ byDay, nowDate: now, offsetWindows: heatmapOffset, weeks: HEATMAP_WEEKS }),
      streak: computeStreak(activeDaySet, now),
    };

    // 3. Load themes + claim_themes + entity->account mapping for the Themes over time chart.
    let themeTimeline = {
      headline: 'No conversation themes yet',
      totalFacts: 0,
      weeks: [],
      series: [],
    };

    try {
      const { data: themeRows, error: themeErr } = await db
        .from('fact_themes')
        .select('id, category, name, description, merged_into')
        .eq('workspace_id', ws)
        .is('merged_into', null);
      if (themeErr) throw themeErr;

      const claimIds = [...claimsById.keys()];
      const linkRows = [];
      if (themeRows?.length && claimIds.length) {
        for (let i = 0; i < claimIds.length; i += CHUNK) {
          const { data: links, error: linkErr } = await db
            .from('claim_themes')
            .select('claim_id, theme_id, category')
            .eq('workspace_id', ws)
            .in('claim_id', claimIds.slice(i, i + CHUNK));
          if (linkErr) throw linkErr;
          if (links?.length) linkRows.push(...links);
        }

        // Resolve contact -> company account mapping for accurate account counts.
        const entityIds = [...new Set([...claimsById.values()].map((c) => c.entity_id).filter(Boolean))];
        const accountOf = new Map();
        for (let i = 0; i < entityIds.length; i += CHUNK) {
          const { data: rels } = await db
            .from('relationships')
            .select('from_entity_id, to_entity_id')
            .eq('workspace_id', ws)
            .eq('type', 'works_at')
            .is('valid_to', null)
            .in('from_entity_id', entityIds.slice(i, i + CHUNK));
          for (const r of rels ?? []) {
            if (!accountOf.has(r.from_entity_id)) accountOf.set(r.from_entity_id, r.to_entity_id);
          }
        }

        themeTimeline = buildThemeTimeline({
          themes: themeRows,
          links: linkRows,
          claimsById,
          accountOf,
          names: scope.names,
          faces: scope.faces,
          hidden: scope.hidden,
          anonFacts: scope.anonFacts,
          weeks: themeWeeks,
          nowDate: now,
        });
      }
    } catch (err) {
      if (!factThemes.themesMissing(err)) {
        console.warn('[GET /api/insights] themes load skipped:', err?.message || err);
      }
    }

    const hasCalendarOrMail =
      connectedProviders.has('google_calendar') ||
      connectedProviders.has('gmail_oauth') ||
      connectedProviders.has('gmail') ||
      connectedProviders.has('outlook');
    const hasMeetings =
      connectedProviders.has('granola') ||
      connectedProviders.has('fathom') ||
      connectedProviders.has('fireflies') ||
      connectedProviders.has('fellow') ||
      connectedProviders.has('gong');

    return res.json({
      scope: scopeParam,
      heatmap,
      themes: themeTimeline,
      sources: {
        connectedCount: connectedProviders.size,
        hasCalendarOrMail,
        hasMeetings,
      },
    });
  } catch (err) {
    console.error('[GET /api/insights]', err);
    return res.status(500).json({ error: 'insights_load_failed' });
  }
});
