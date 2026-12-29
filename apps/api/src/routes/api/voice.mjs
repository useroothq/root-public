// /api/voice — Live Voice of Customer themes, verified evidence, Root Activity classifications
// (including Internal call vs external Sales/Discovery/Support routing), and System Log.
import { Router } from 'express';
import {
  factThemes,
  getSupabaseClient,
  getWorkspaceMemberNames,
  gtmBrain,
  isFreeEmailDomain,
  labelEntities,
  listClaimLinks,
  listConflicts,
  loadActiveEntityArr,
  loadClaimProvenance,
  loadLiveNoteClaim,
  loadVoiceEvidenceRow,
  loadVoiceTables,
  updateLiveNoteClaim,
  updateVoiceEvidenceProvenance,
  writeDocument,
} from '@useroothq/core';
import { encrypt, decrypt } from '../../utils/crypto.mjs';
import { getLinearClient } from '../../providers/linear.mjs';
import { postAutomationSlack } from '../../lib/automationSlack.mjs';
import { createMessage, messageText, pipelineModel, writingModel } from '../../lib/llm.mjs';
import { verifySupabaseAuth } from '../../middleware/supabaseAuth.mjs';
import { inBook, requestBook } from '../../lib/visibility.mjs';
import {
  ROOT_ACTIVITY_TAGS,
  classifyActivity,
  loadInternalContext,
  normalizeObservation,
  saveActivityClassification,
} from '../../lib/activityClassifier.mjs';
import { processActivityForVoice, recomputeThemeTotals } from '../../lib/voiceWorker.mjs';
import {
  buildMentionExtractionPrompt,
  cleanMentionKey as normalizeMentionKey,
  formatMentionClaim,
  normalizeDomain as normalizeMentionDomain,
  normalizeEmail as normalizeMentionEmail,
  normalizeMentionKind,
  verifyEntityMentionGrounded,
} from '../../lib/mentionExtraction.mjs';
import {
  BRAIN_ONLY_CATEGORIES,
  CATEGORY_LABELS,
  buildFactProvenancePatch,
  chunkTranscript,
  cleanCompanyDisplayName,
  extractObservationText,
  factVisibleInBook,
  mapCoreCategoryToVoice,
  projectFactThemeToVoice,
  systemLabel,
  verifyMentionGrounded,
} from '../../lib/voiceProjection.mjs';

export const voiceRouter = Router();

const wsFrom = (req) => req.workspaceId || req.query.workspaceId || req.body?.workspaceId;
const ALLOWED_TAGS = new Set(ROOT_ACTIVITY_TAGS);
export const VALID_THEME_STATUSES = new Set(['Open', 'In progress', 'Planned', 'Shipped', 'Monitoring', 'Archived', 'Dismissed']);
export const VALID_THEME_PRIORITIES = new Set(['High', 'Medium', 'Low']);

function mapLinearStateToVoiceStatus(stateType, stateName) {
  const t = String(stateType || '').toLowerCase();
  const n = String(stateName || '').toLowerCase();
  if (t === 'completed' || n.includes('done') || n.includes('shipped')) return 'Shipped';
  if (t === 'started' || n.includes('progress') || n.includes('review')) return 'In progress';
  if (t === 'canceled' || t === 'cancelled' || n.includes('cancel')) return 'Dismissed';
  if (t === 'unstarted' || t === 'backlog' || t === 'triage' || n.includes('todo') || n.includes('backlog')) return 'Planned';
  return 'In progress';
}

export async function loadThemeStateRow(supabase, workspaceId, themeId, cols = 'id, name, reactions, comments, linear_issue, status, priority, assignee_user_id, reports') {
  const ftCols = cols.replace(/\btitle\b/g, 'name');
  const { data: ft, error: ftErr } = await supabase
    .from('fact_themes')
    .select(ftCols)
    .eq('workspace_id', workspaceId)
    .eq('id', themeId)
    .maybeSingle();
  if (!ftErr && ft) return { table: 'fact_themes', row: { ...ft, title: ft.name ?? ft.title ?? 'Voice theme' } };
  const vtCols = cols.replace(/\bname\b/g, 'title');
  const { data: vt, error: vtErr } = await supabase
    .from('voice_themes')
    .select(vtCols)
    .eq('workspace_id', workspaceId)
    .eq('id', themeId)
    .maybeSingle();
  if (!vtErr && vt) return { table: 'voice_themes', row: vt };
  return { table: null, row: null, error: ftErr || vtErr || null };
}

function formatShortDate(iso) {
  if (!iso) return 'Recent';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return 'Recent';
  return d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
}

function buildTimeSeries(evs) {
  const now = Date.now();
  const dayMs = 86_400_000;
  let recent90 = 0;
  let prev90 = 0;
  const buckets = new Array(10).fill(0);

  for (const e of evs) {
    const t = new Date(e.occurred_at || e.created_at || now).getTime();
    const ageDays = Math.max(0, Math.floor((now - t) / dayMs));
    if (ageDays <= 90) {
      recent90++;
      const idx = Math.min(9, Math.max(0, 9 - Math.floor(ageDays / 9)));
      buckets[idx]++;
    } else if (ageDays <= 180) {
      prev90++;
    }
  }

  const trendPct = prev90 > 0 ? Math.round(((recent90 - prev90) / prev90) * 100) : recent90 > 0 ? 100 : 0;
  return { recent90, prev90, trendPct, sparkline: buckets, bars: buckets };
}

function hydrateTheme(row, evidenceRows, { scoped = false, workspaceName = 'Workspace', workspaceDomain = null } = {}) {
  const isInternalTheme = row.category === 'internal_insight';
  const evs = evidenceRows.filter((e) => e.theme_id === row.id && (isInternalTheme ? Boolean(e.is_internal) : !e.is_internal));
  const byCompany = new Map();
  let pos = 0;
  let neu = 0;
  let neg = 0;
  const sources = new Set();

  for (const e of evs) {
    sources.add(e.source || 'gong');
    if (e.sentiment === 'positive') pos++;
    else if (e.sentiment === 'negative') neg++;
    else neu++;
    if (!isInternalTheme && !e.is_internal) {
      const cname = e.company_name || 'Customer';
      byCompany.set(cname, Math.max(byCompany.get(cname) ?? 0, Number(e.arr || 0)));
    }
  }

  const totalSent = Math.max(pos + neu + neg, 1);
  const sortedCompanies = [...byCompany.entries()]
    .map(([name, arr]) => ({ name, arr }))
    .sort((a, b) => b.arr - a.arr);

  // Never fall back to workspace-wide row.sum_arr for book-scoped members (prevents out-of-book ARR leaks)
  const visibleArr = sortedCompanies.reduce((s, c) => s + c.arr, 0);
  const sumArr = isInternalTheme ? 0 : (scoped ? visibleArr : (visibleArr || Number(row.sum_arr || 0)));
  const series = buildTimeSeries(evs);

  return {
    id: row.id,
    slug: row.slug,
    title: row.title,
    category: mapCoreCategoryToVoice(row.category) || 'feedback',
    status: row.status || 'Open',
    priority: row.priority || 'Medium',
    assignee: row.assignee && row.assignee !== 'Workspace' ? row.assignee : 'Unassigned',
    assigneeUserId: row.assignee_user_id ?? null,
    assigneePhotoUrl: null,
    linear: row.linear_issue || undefined,
    reports: Array.isArray(row.reports) ? row.reports : [],
    brainFile: row.brain_file || 'MARKET.md',
    evidenceCount: evs.length,
    trendPct: series.trendPct,
    recent90: series.recent90,
    prev90: series.prev90,
    sparkline: series.sparkline,
    bars: series.bars,
    sourcesCount: sources.size,
    contactsCount: isInternalTheme ? evs.length : byCompany.size,
    sumArr,
    topCompanies: sortedCompanies.slice(0, 5),
    moreCompaniesCount: Math.max(0, sortedCompanies.length - 5),
    categoryTags: Array.isArray(row.category_tags) ? row.category_tags : [],
    topicTags: Array.isArray(row.topic_tags) ? row.topic_tags : [],
    sentimentSplit: {
      positive: Math.round((pos / totalSent) * 100),
      neutral: Math.round((neu / totalSent) * 100),
      negative: Math.round((neg / totalSent) * 100),
    },
    updatedAt: formatShortDate(row.updated_at),
    summary: row.summary || '',
    recommendations: Array.isArray(row.recommendations) ? row.recommendations : [],
    reactions: Array.isArray(row.reactions) ? row.reactions : [],
    comments: Array.isArray(row.comments) ? row.comments : [],
    evidence: evs.map((e) => {
      const meta = e.metadata && typeof e.metadata === 'object' ? e.metadata : {};
      const reclassifications = Array.isArray(meta.reclassifications) ? meta.reclassifications : [];
      return {
        id: e.id,
        themeId: row.id,
        title: e.title,
        source: e.source || 'gong',
        sourceLabel: e.source_label || e.activity_tag || (e.is_internal ? 'Internal Sync' : 'Sales Call'),
        date: formatShortDate(e.occurred_at || e.created_at),
        quote: e.quote,
        sentiment: e.sentiment || 'neutral',
        severity: e.severity || undefined,
        categoryTag:
          (meta.voice_category && CATEGORY_LABELS[meta.voice_category]) ||
          e.category_tag ||
          'Feedback',
        clientTags: Array.isArray(e.client_tags) ? e.client_tags : [],
        contactName: e.contact_name || (e.is_internal ? 'Team' : 'Buyer'),
        contactEmail: e.contact_email || '',
        contactRole: e.contact_role || (e.is_internal ? 'Team' : 'Stakeholder'),
        isInternal: Boolean(e.is_internal),
        companyName: e.is_internal ? workspaceName : (cleanCompanyDisplayName(e.company_name) || 'Unlinked'),
        companyDomain: e.is_internal ? workspaceDomain : null,
        companyId: e.is_internal ? null : (e.entity_id ?? null),
        industry: e.industry || '',
        companySize: e.company_size || '',
        arr: e.is_internal ? 0 : Number(e.arr || 0),
        mrr: e.is_internal ? 0 : Number(e.mrr || 0),
        stage: e.is_internal ? 'Internal' : (e.stage || ''),
        plan: e.is_internal ? '' : (e.plan || ''),
        region: e.region || '',
        confirmed: meta.confirmed === true,
        confirmedBy: meta.confirmed_by ?? null,
        confirmedAt: meta.confirmed_at ?? null,
        classifiedBy: meta.classified_by ?? 'model',
        reclassification: reclassifications.length ? reclassifications[reclassifications.length - 1] : null,
        reclassifications,
      };
    }),
  };
}

/** Load real concept-resolved themes from @useroothq/core's fact_themes + claim_links + field_conflicts. */
async function loadCoreConceptThemes(supabase, workspaceId, book) {
  let summaries = [];
  try {
    summaries = await factThemes.themeCounts(supabase, workspaceId, { limit: book !== null ? 60 : 35 });
  } catch (err) {
    if (factThemes.themesMissing(err)) return { themes: [], causedBy: [], conflicts: [] };
    console.warn('[GET /api/voice/themes] factThemes.themeCounts failed:', err?.message || err);
    return { themes: [], causedBy: [], conflicts: [] };
  }

  const nonComp = summaries.filter((t) => t.kind !== 'competitor');
  if (!nonComp.length) return { themes: [], causedBy: [], conflicts: [] };

  const pages = await Promise.all(
    nonComp.slice(0, book !== null ? 40 : 24).map((t) =>
      factThemes.themePage(supabase, workspaceId, t.id, { limit: book !== null ? 60 : 30 }).catch(() => null),
    ),
  );

  // Collect all claim IDs and entity IDs strictly visible in the member's book (both account AND contact checked)
  const visibleClaimIds = new Set();
  const visibleEntityIds = new Set();
  const filteredPages = pages.map((p) => {
    if (!p) return null;
    const visFacts = (p.facts ?? []).filter((f) =>
      factVisibleInBook(book, f.account?.id ?? null, f.record?.id ?? null),
    );
    for (const f of visFacts) {
      visibleClaimIds.add(f.id);
      if (f.account?.id) visibleEntityIds.add(f.account.id);
      if (f.record?.id) visibleEntityIds.add(f.record.id);
    }
    return { ...p, facts: visFacts };
  });

  const claimIdList = [...visibleClaimIds];
  const entityIdList = [...visibleEntityIds];

  // Hydrate via @useroothq/core DB helpers + workspace/member/call-relationship context
  const [labels, claimMetaById, arrByEntity, claimLinks, conflicts, wsRes, internalCtx, callRelsRes] = await Promise.all([
    entityIdList.length ? labelEntities(supabase, workspaceId, entityIdList).catch(() => new Map()) : new Map(),
    claimIdList.length ? loadClaimProvenance(supabase, workspaceId, claimIdList).catch(() => new Map()) : new Map(),
    entityIdList.length ? loadActiveEntityArr(supabase, workspaceId, entityIdList).catch(() => new Map()) : new Map(),
    claimIdList.length ? listClaimLinks(supabase, workspaceId, claimIdList, { kind: 'caused_by' }).catch(() => []) : [],
    listConflicts(supabase, workspaceId, { statuses: ['open'], limit: 100 }).catch(() => []),
    Promise.resolve(supabase.from('workspaces').select('name, website').eq('id', workspaceId).maybeSingle()).catch(() => ({ data: null })),
    loadInternalContext(supabase, workspaceId).catch(() => ({ domains: new Set(), emails: new Set() })),
    Promise.resolve(supabase.from('call_relationships').select('source_ref, group_key').eq('workspace_id', workspaceId).limit(500)).catch(() => ({ data: [] })),
  ]);

  const workspaceName = wsRes?.data?.name?.trim() || 'Workspace';
  const workspaceDomain = wsRes?.data?.website
    ? String(wsRes.data.website).trim().toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').split('/')[0]
    : null;

  // Build internalSpeakers set (workspace members + pending invited teammates + their entity names)
  const internalSpeakers = new Set();
  for (const em of internalCtx.emails ?? []) {
    if (em) internalSpeakers.add(String(em).toLowerCase());
  }
  const { data: wsMembers } = await Promise.resolve(
    supabase
      .from('workspace_members')
      .select('user_id')
      .eq('workspace_id', workspaceId),
  ).catch(() => ({ data: [] }));
  const memberUserIds = [...new Set((wsMembers ?? []).map((m) => m.user_id).filter(Boolean))];
  if (memberUserIds.length) {
    const { data: memberUsers } = await Promise.resolve(
      supabase
        .from('users')
        .select('name, email')
        .in('id', memberUserIds),
    ).catch(() => ({ data: [] }));
    for (const u of memberUsers ?? []) {
      if (u.email) internalSpeakers.add(String(u.email).trim().toLowerCase());
      if (u.name) {
        const full = String(u.name).trim().toLowerCase();
        internalSpeakers.add(full);
        const first = full.split(/\s+/)[0];
        if (first && first.length >= 3) internalSpeakers.add(first);
      }
    }
  }
  // Also resolve any contact entity whose email matches an internal/invited teammate email
  const internalEmailList = [...(internalCtx.emails ?? [])].filter(Boolean);
  if (internalEmailList.length) {
    const { data: intIdents } = await Promise.resolve(
      supabase
        .from('entity_identifiers')
        .select('entity_id')
        .eq('workspace_id', workspaceId)
        .eq('kind', 'email')
        .eq('status', 'active')
        .in('value', internalEmailList),
    ).catch(() => ({ data: [] }));
    const intEntIds = [...new Set((intIdents ?? []).map((r) => r.entity_id).filter(Boolean))];
    if (intEntIds.length) {
      const intLabels = await labelEntities(supabase, workspaceId, intEntIds).catch(() => new Map());
      for (const lbl of intLabels.values()) {
        if (lbl?.name) {
          const full = String(lbl.name).trim().toLowerCase();
          internalSpeakers.add(full);
          const first = full.split(/\s+/)[0];
          if (first && first.length >= 3) internalSpeakers.add(first);
        }
      }
    }
  }

  const internalSourceRefs = new Set();
  const networkingSourceRefs = new Set();
  for (const r of callRelsRes?.data ?? []) {
    if (!r?.source_ref) continue;
    const g = String(r.group_key ?? '').toLowerCase();
    if (g === 'internal') internalSourceRefs.add(r.source_ref);
    else if (g === 'network') networkingSourceRefs.add(r.source_ref);
  }

  // Resolve voiced_by_contact_id + company membership via entity_list_rows (where Root links
  // people -> company_id) AND brain_proposals sync status so unlinked speakers are
  // never falsely attributed to another person's company (e.g. fernpoint.example).
  const voicedIds = [
    ...new Set(
      [...claimMetaById.values()]
        .map((m) => (typeof m?.metadata?.voiced_by_contact_id === 'string' ? m.metadata.voiced_by_contact_id : null))
        .filter(Boolean),
    ),
  ];
  const accountEntityIds = [
    ...new Set(
      filteredPages.flatMap((p) => (p?.facts ?? []).map((f) => f.account?.id).filter(Boolean)),
    ),
  ];
  const themeIds = nonComp.map((t) => t.id).filter(Boolean);
  const [voicedLabels, compMembersRes, voicedListRes, brainPropsRes, themeBrainRowsRes, workspaceBrains, linearClientInfo] = await Promise.all([
    voicedIds.length ? labelEntities(supabase, workspaceId, voicedIds).catch(() => new Map()) : new Map(),
    accountEntityIds.length
      ? Promise.resolve(
          supabase
            .from('entity_list_rows')
            .select('entity_id, company_id, name')
            .eq('workspace_id', workspaceId)
            .eq('kind', 'person')
            .in('company_id', accountEntityIds.slice(0, 100)),
        ).catch(() => ({ data: [] }))
      : { data: [] },
    voicedIds.length
      ? Promise.resolve(
          supabase
            .from('entity_list_rows')
            .select('entity_id, company_id, company_name')
            .eq('workspace_id', workspaceId)
            .eq('kind', 'person')
            .in('entity_id', voicedIds.slice(0, 100)),
        ).catch(() => ({ data: [] }))
      : { data: [] },
    Promise.resolve(
      supabase
        .from('brain_proposals')
        .select('id, path, status, fields, updated_at, created_at')
        .eq('workspace_id', workspaceId)
        .in('status', ['proposed', 'accepted'])
        .order('updated_at', { ascending: false })
        .limit(200),
    ).catch(() => ({ data: [] })),
    themeIds.length
      ? Promise.resolve(
          supabase
            .from('fact_themes')
            .select('id, brain_id, brain_scope, status, priority, assignee_user_id, linear_issue, reactions, comments, reports')
            .eq('workspace_id', workspaceId)
            .in('id', themeIds),
        ).catch(() => ({ data: [] }))
      : { data: [] },
    gtmBrain.listWorkspaceBrains(supabase, workspaceId).catch(() => []),
    getLinearClient(supabase, workspaceId)
      .then(async (c) => {
        const baseTeams = Array.isArray(c.teams) ? c.teams : [];
        let teamsWithStates = baseTeams;
        try {
          const data = await c.gql(`query VoiceLinearTeams { teams(first: 50) { nodes { id key name states { nodes { id name type position } } } } }`);
          const nodes = data?.teams?.nodes ?? [];
          if (nodes.length) {
            teamsWithStates = nodes.map((tm) => ({
              id: tm.id,
              key: tm.key,
              name: tm.name,
              states: (tm.states?.nodes ?? [])
                .sort((a, b) => (a.position ?? 0) - (b.position ?? 0))
                .map((s) => ({ id: s.id, name: s.name, type: s.type })),
            }));
          }
        } catch { /* fall back to cached teams without states */ }
        return { connected: true, defaultTeamId: c.defaultTeamId ?? null, teams: teamsWithStates };
      })
      .catch(() => ({ connected: false, defaultTeamId: null, teams: [] })),
  ]);
  const themeBrainById = new Map((themeBrainRowsRes?.data ?? []).map((r) => [r.id, r]));
  const brainById = new Map((workspaceBrains ?? []).map((b) => [b.id, b]));
  const assigneeIds = [...new Set((themeBrainRowsRes?.data ?? []).map((r) => r.assignee_user_id).filter(Boolean))];
  const { data: assigneeUsers } = assigneeIds.length
    ? await Promise.resolve(supabase.from('users').select('id, name, email, profile_picture_url').in('id', assigneeIds)).catch(() => ({ data: [] }))
    : { data: [] };
  const assigneeById = new Map((assigneeUsers ?? []).map((u) => [u.id, u]));

  const voicedCompIds = [...new Set((voicedListRes?.data ?? []).map((r) => r.company_id).filter(Boolean))];
  const voicedCompLabels = voicedCompIds.length
    ? await labelEntities(supabase, workspaceId, voicedCompIds.slice(0, 100)).catch(() => new Map())
    : new Map();

  const memberNamesByCompany = new Map();
  for (const r of compMembersRes?.data ?? []) {
    if (!r?.company_id || !r?.name) continue;
    const set = memberNamesByCompany.get(r.company_id) ?? new Set();
    const full = String(r.name).trim().toLowerCase();
    set.add(full);
    const first = full.split(/\s+/)[0];
    if (first) set.add(first);
    memberNamesByCompany.set(r.company_id, set);
  }
  const companyByVoicedContact = new Map();
  for (const r of voicedListRes?.data ?? []) {
    if (!r?.entity_id || !r?.company_id) continue;
    const comp = voicedCompLabels.get(r.company_id);
    if (comp) companyByVoicedContact.set(r.entity_id, comp);
  }

  const brainSyncByThemeId = new Map();
  for (const bp of brainPropsRes?.data ?? []) {
    const tid = bp?.fields?.voice_theme_id;
    if (!tid || brainSyncByThemeId.has(tid)) continue;
    brainSyncByThemeId.set(tid, {
      status: bp.status === 'accepted' ? 'in_brain' : 'proposed',
      path: bp.path,
      proposalId: bp.id,
      syncedAt: bp.updated_at || bp.created_at || null,
      syncedEvidenceCount: Number(bp.fields?.voice_evidence_count ?? 0) || null,
      contradicts: bp.fields?.contradicts ?? null,
    });
  }

  const conflictsByEntity = new Map();
  const visibleConflicts = [];
  for (const cf of conflicts ?? []) {
    if (!factVisibleInBook(book, cf.entity_id ?? null, null)) continue;
    visibleConflicts.push(cf);
    if (cf.entity_id) {
      const arr = conflictsByEntity.get(cf.entity_id) ?? [];
      arr.push(cf);
      conflictsByEntity.set(cf.entity_id, arr);
    }
  }

  const visibleClaimLinks = (claimLinks ?? []).filter(
    (l) => visibleClaimIds.has(l.from_claim_id) && visibleClaimIds.has(l.to_claim_id),
  );
  const causedByMap = new Map();
  for (const l of visibleClaimLinks) {
    const arr = causedByMap.get(l.from_claim_id) ?? [];
    arr.push(l.to_claim_id);
    causedByMap.set(l.from_claim_id, arr);
  }

  const projectedThemes = [];
  for (let i = 0; i < nonComp.length && i < filteredPages.length; i++) {
    const p = filteredPages[i];
    if (!p?.facts?.length) continue;
    const enrichedPage = {
      ...p,
      facts: p.facts.map((f) => {
        const metaRow = claimMetaById.get(f.id);
        const meta = metaRow?.metadata && typeof metaRow.metadata === 'object' ? metaRow.metadata : {};
        const voicedId = typeof meta.voiced_by_contact_id === 'string' ? meta.voiced_by_contact_id : null;
        const voicedLbl = voicedId ? voicedLabels.get(voicedId) : null;
        const voicedComp = voicedId ? companyByVoicedContact.get(voicedId) : null;
        const acctLabel = f.account?.id ? labels.get(f.account.id) : null;
        const recLabel = f.record?.id ? labels.get(f.record.id) : null;

        let resolvedAccount = null;
        if (voicedComp) {
          resolvedAccount = { id: voicedComp.id, name: voicedComp.name || voicedComp.domain || null, domain: voicedComp.domain || null };
        } else if (f.account) {
          const speakerLc = String(meta.speaker || '').trim().toLowerCase();
          const speakerFirst = speakerLc.split(/\s+/)[0] || '';
          const compMembers = memberNamesByCompany.get(f.account.id);
          // Guard against mis-attributing an unlinked speaker to another person's company (e.g. fernpoint.example).
          const speakerMismatched =
            !voicedId &&
            speakerLc &&
            !internalSpeakers.has(speakerLc) &&
            compMembers &&
            compMembers.size > 0 &&
            !compMembers.has(speakerLc) &&
            !compMembers.has(speakerFirst);
          if (!speakerMismatched) {
            resolvedAccount = {
              ...f.account,
              name: f.account.name || (typeof acctLabel === 'string' ? acctLabel : acctLabel?.name || acctLabel?.domain) || null,
              domain: (typeof acctLabel === 'object' ? acctLabel?.domain : null) || null,
            };
          }
        }

        const resolvedRecord = voicedLbl
          ? {
              id: voicedLbl.id,
              name: voicedLbl.name || null,
              email: voicedLbl.email || null,
              photo_url: voicedLbl.photo_url || null,
              title: voicedLbl.title || null,
            }
          : f.record
            ? {
                ...f.record,
                name: f.record.name || (typeof recLabel === 'string' ? recLabel : recLabel?.name) || null,
                email: (typeof recLabel === 'object' ? recLabel?.email : null) || null,
                photo_url: (typeof recLabel === 'object' ? recLabel?.photo_url : null) || null,
                title: (typeof recLabel === 'object' ? recLabel?.title : null) || null,
              }
            : null;

        return {
          ...f,
          account: resolvedAccount,
          record: resolvedRecord,
        };
      }),
    };
    const projected = projectFactThemeToVoice(nonComp[i], enrichedPage, {
      arrByEntity,
      claimMetaById,
      conflictsByEntity,
      causedByMap,
      internalSpeakers,
      internalSourceRefs,
      networkingSourceRefs,
      workspaceName,
      workspaceDomain,
      brainSync: brainSyncByThemeId.get(nonComp[i].id) ?? null,
    });
    if (projected) {
      const stored = themeBrainById.get(nonComp[i].id) ?? null;
      let brain = stored?.brain_id ? (brainById.get(stored.brain_id) ?? null) : null;
      let brainScope = stored?.brain_scope || 'auto';
      if (brainScope !== 'shared' && !brain && workspaceBrains.length > 0) {
        const cls = gtmBrain.classifyBrainForTheme(
          { title: projected.title, summary: projected.summary, category: projected.category, evidence: projected.evidence },
          workspaceBrains,
        );
        brain = cls.brain;
        brainScope = cls.scope;
      }
      const assigneeUser = stored?.assignee_user_id ? (assigneeById.get(stored.assignee_user_id) ?? null) : null;
      const assigneeName = assigneeUser
        ? (assigneeUser.name || String(assigneeUser.email || '').split('@')[0] || 'Unassigned')
        : 'Unassigned';
      projectedThemes.push({
        ...projected,
        status: stored?.status && VALID_THEME_STATUSES.has(stored.status) ? stored.status : 'Open',
        priority: stored?.priority && VALID_THEME_PRIORITIES.has(stored.priority) ? stored.priority : projected.priority,
        assignee: assigneeName,
        assigneeUserId: stored?.assignee_user_id ?? null,
        assigneePhotoUrl: assigneeUser?.profile_picture_url ?? null,
        linear: stored?.linear_issue || undefined,
        reactions: Array.isArray(stored?.reactions) ? stored.reactions : [],
        comments: Array.isArray(stored?.comments) ? stored.comments : [],
        reports: Array.isArray(stored?.reports) ? stored.reports : [],
        brainId: brainScope === 'shared' ? null : (brain?.id ?? null),
        brainSlug: brainScope === 'shared' ? 'shared' : (brain?.slug ?? null),
        brainName: brainScope === 'shared' ? 'Shared' : (brain?.name ?? null),
        brainKind: brainScope === 'shared' ? 'shared' : (brain?.kind ?? null),
        brainScope,
      });
    }
  }

  return {
    themes: projectedThemes,
    brains: (workspaceBrains ?? []).map((b) => ({
      id: b.id,
      slug: b.slug,
      name: b.name,
      kind: b.kind,
      is_default: Boolean(b.is_default),
      scope_summary: b.scope_summary ?? '',
    })),
    linear: linearClientInfo,
    workspaceName,
    workspaceDomain,
    causedBy: visibleClaimLinks.map((l) => ({ from: l.from_claim_id, to: l.to_claim_id, kind: l.kind })),
    conflicts: visibleConflicts.map((cf) => ({
      id: cf.id,
      entityId: cf.entity_id,
      property: cf.canonical_property ?? cf.property ?? null,
      status: cf.status,
    })),
  };
}

/**
 * Load unified, book-scoped Voice themes (fact_themes + voice_themes) plus brains and graph links.
 * Shared by internal GET /api/voice/themes and public GET /v2/voice/*.
 */
export async function loadVoiceThemesData(supabase, workspaceId, book) {
  const [coreData, voiceTables] = await Promise.all([
    loadCoreConceptThemes(supabase, workspaceId, book),
    loadVoiceTables(supabase, workspaceId),
  ]);

  if (voiceTables.error && !coreData.themes.length) {
    return { ok: false, error: voiceTables.error };
  }

  const visibleEvidence = (voiceTables.evidence ?? []).filter((e) =>
    factVisibleInBook(book, e.entity_id ?? null, e.contact_entity_id ?? null, {
      allowUnlinkedInternal: Boolean(e.is_internal),
    }),
  );
  const voiceHydrated = (voiceTables.themes ?? [])
    .filter((t) => !BRAIN_ONLY_CATEGORIES.has(String(t.category ?? '').toLowerCase()))
    .map((t) => {
      const h = hydrateTheme(t, visibleEvidence, {
        scoped: book !== null,
        workspaceName: coreData.workspaceName || 'Workspace',
        workspaceDomain: coreData.workspaceDomain || null,
      });
      const brainsList = coreData.brains ?? [];
      const brainMap = new Map(brainsList.map((b) => [b.id, b]));
      let brain = t.brain_id ? (brainMap.get(t.brain_id) ?? null) : null;
      let brainScope = t.brain_scope || 'auto';
      if (brainScope !== 'shared' && !brain && brainsList.length > 0) {
        const cls = gtmBrain.classifyBrainForTheme(
          { title: h.title, summary: h.summary, category: h.category, evidence: h.evidence },
          brainsList,
        );
        brain = cls.brain;
        brainScope = cls.scope;
      }
      return {
        ...h,
        brainId: brainScope === 'shared' ? null : (brain?.id ?? null),
        brainSlug: brainScope === 'shared' ? 'shared' : (brain?.slug ?? null),
        brainName: brainScope === 'shared' ? 'Shared' : (brain?.name ?? null),
        brainKind: brainScope === 'shared' ? 'shared' : (brain?.kind ?? null),
        brainScope,
      };
    })
    .filter((t) => t.evidenceCount > 0);

  // Merge real concept-resolved themes first, then any non-duplicate voice_themes rows
  const seenTitles = new Set(coreData.themes.map((t) => t.title.toLowerCase().trim()));
  const merged = [
    ...coreData.themes,
    ...voiceHydrated.filter((t) => !seenTitles.has(t.title.toLowerCase().trim())),
  ].sort((a, b) => b.sumArr - a.sumArr || b.evidenceCount - a.evidenceCount);

  return {
    ok: true,
    themes: merged,
    brains: coreData.brains ?? [],
    linear: coreData.linear ?? { connected: false, defaultTeamId: null, teams: [] },
    links: { causedBy: coreData.causedBy, conflicts: coreData.conflicts },
    source: coreData.themes.length && voiceHydrated.length ? 'merged' : coreData.themes.length ? 'core_themes' : 'voice_tables',
  };
}

// GET /api/voice/themes — unified concept-resolved themes (fact_themes + voice_themes), book-scoped
voiceRouter.get('/themes', verifySupabaseAuth, async (req, res) => {
  const workspaceId = wsFrom(req);
  if (!workspaceId) return res.status(400).json({ error: 'workspaceId_required' });
  try {
    const supabase = getSupabaseClient();
    const book = await requestBook(supabase, workspaceId, req);
    const data = await loadVoiceThemesData(supabase, workspaceId, book);
    if (!data.ok) {
      console.warn('[GET /api/voice/themes] query error:', data.error?.message);
      return res.status(503).json({ error: 'voice_tables_unavailable', themes: [], live: false });
    }
    return res.json({
      themes: data.themes,
      brains: data.brains,
      linear: data.linear,
      links: data.links,
      source: data.source,
      live: true,
    });
  } catch (err) {
    console.error('[GET /api/voice/themes]', err);
    return res.status(500).json({ error: 'internal_error' });
  }
});

// POST /api/voice/facts/:id/confirm — confirm/unconfirm a live note claim or voice_evidence fact (GET-1972)
voiceRouter.post('/facts/:id/confirm', verifySupabaseAuth, async (req, res) => {
  const workspaceId = wsFrom(req);
  if (!workspaceId) return res.status(400).json({ error: 'workspaceId_required' });
  const confirmed = req.body?.confirmed !== false;
  const actor = String(req.user?.user_metadata?.name || req.user?.name || req.user?.email || 'Team member');
  try {
    const supabase = getSupabaseClient();
    const book = await requestBook(supabase, workspaceId, req);

    // 1. Live note claim in @useroothq/core (`property LIKE 'note.%' AND invalid_at IS NULL`)
    const claim = await loadLiveNoteClaim(supabase, workspaceId, req.params.id);
    if (claim) {
      if (!factVisibleInBook(book, claim.entity_id ?? null, null)) return res.status(403).json({ error: 'forbidden' });
      const { _nextEpistemicClass, ...nextValue } = buildFactProvenancePatch(claim.value, {
        kind: 'confirm',
        confirmed,
        actor,
        requirePlainObject: true,
        currentEpistemicClass: claim.epistemic_class,
      });
      await updateLiveNoteClaim(supabase, workspaceId, claim.id, {
        value: nextValue,
        epistemic_class: _nextEpistemicClass,
      });
      return res.json({
        ok: true,
        id: claim.id,
        confirmed,
        epistemicClass: _nextEpistemicClass,
        confirmedBy: nextValue.metadata.confirmed_by,
        confirmedAt: nextValue.metadata.confirmed_at,
      });
    }

    // 2. Fallback to voice_evidence (requires metadata column; never fakes success)
    const ev = await loadVoiceEvidenceRow(supabase, workspaceId, req.params.id);
    if (!ev) return res.status(404).json({ error: 'not_found' });
    if (!factVisibleInBook(book, ev.entity_id ?? null, ev.contact_entity_id ?? null, { allowUnlinkedInternal: Boolean(ev.is_internal) })) {
      return res.status(403).json({ error: 'forbidden' });
    }
    if (ev.missingMetadataColumn) {
      return res.status(409).json({
        error: 'voice_evidence_metadata_migration_required',
        detail: 'Apply migration 2026_12_22_voice_evidence_metadata.sql to persist confirmation provenance on voice_evidence rows.',
      });
    }
    const { _nextEpistemicClass: _ignored, ...patched } = buildFactProvenancePatch(
      { category: ev.category_tag, metadata: ev.metadata ?? {} },
      { kind: 'confirm', confirmed, actor },
    );
    const saved = await updateVoiceEvidenceProvenance(supabase, workspaceId, ev.id, { metadata: patched.metadata });
    if (!saved.ok) {
      return res.status(409).json({ error: 'voice_evidence_metadata_migration_required' });
    }
    return res.json({
      ok: true,
      id: ev.id,
      confirmed,
      confirmedBy: patched.metadata.confirmed_by,
      confirmedAt: patched.metadata.confirmed_at,
    });
  } catch (err) {
    if (String(err?.message ?? '') === 'invalid_claim_value') {
      return res.status(400).json({ error: 'invalid_claim_value' });
    }
    console.error('[POST /api/voice/facts/:id/confirm]', err);
    return res.status(500).json({ error: 'internal_error' });
  }
});

// PATCH /api/voice/facts/:id/reclassify — reclassify a fact and keep the reason in its audit trail (GET-1973)
voiceRouter.patch('/facts/:id/reclassify', verifySupabaseAuth, async (req, res) => {
  const workspaceId = wsFrom(req);
  if (!workspaceId) return res.status(400).json({ error: 'workspaceId_required' });
  const { category, reason } = req.body ?? {};
  const actor = String(req.user?.user_metadata?.name || req.user?.name || req.user?.email || 'Team member');
  try {
    const supabase = getSupabaseClient();
    const book = await requestBook(supabase, workspaceId, req);

    // 1. Live note claim in @useroothq/core (keeps canonical value.category intact; stores override in metadata.voice_category)
    const claim = await loadLiveNoteClaim(supabase, workspaceId, req.params.id);
    if (claim) {
      if (!factVisibleInBook(book, claim.entity_id ?? null, null)) return res.status(403).json({ error: 'forbidden' });
      const nextValue = buildFactProvenancePatch(claim.value, {
        kind: 'reclassify',
        category,
        reason,
        actor,
        requirePlainObject: true,
        preserveCanonicalCategory: true,
      });
      await updateLiveNoteClaim(supabase, workspaceId, claim.id, { value: nextValue });
      const history = nextValue.metadata.reclassifications;
      return res.json({
        ok: true,
        id: claim.id,
        category: nextValue.metadata.voice_category,
        latest: history[history.length - 1],
        reclassifications: history,
      });
    }

    // 2. Fallback to voice_evidence (requires metadata column to persist reason & audit trail)
    const ev = await loadVoiceEvidenceRow(supabase, workspaceId, req.params.id);
    if (!ev) return res.status(404).json({ error: 'not_found' });
    if (!factVisibleInBook(book, ev.entity_id ?? null, ev.contact_entity_id ?? null, { allowUnlinkedInternal: Boolean(ev.is_internal) })) {
      return res.status(403).json({ error: 'forbidden' });
    }
    if (ev.missingMetadataColumn) {
      return res.status(409).json({
        error: 'voice_evidence_metadata_migration_required',
        detail: 'Apply migration 2026_12_22_voice_evidence_metadata.sql to persist reclassification history on voice_evidence rows.',
      });
    }
    const nextValue = buildFactProvenancePatch(
      { category: ev.category_tag, metadata: ev.metadata ?? {} },
      { kind: 'reclassify', category, reason, actor },
    );
    const saved = await updateVoiceEvidenceProvenance(supabase, workspaceId, ev.id, {
      category_tag: CATEGORY_LABELS[nextValue.category] || nextValue.category.replace(/_/g, ' '),
      metadata: nextValue.metadata,
    });
    if (!saved.ok) {
      return res.status(409).json({ error: 'voice_evidence_metadata_migration_required' });
    }
    const history = nextValue.metadata.reclassifications;
    return res.json({
      ok: true,
      id: ev.id,
      category: nextValue.category,
      latest: history[history.length - 1],
      reclassifications: history,
    });
  } catch (err) {
    const msg = String(err?.message ?? '');
    if (msg.startsWith('invalid_voice_category') || msg === 'reason_required' || msg === 'invalid_claim_value') {
      return res.status(400).json({ error: msg });
    }
    console.error('[PATCH /api/voice/facts/:id/reclassify]', err);
    return res.status(500).json({ error: 'internal_error' });
  }
});

// PATCH /api/voice/themes/:id — update persisted status, priority, or assignee on fact_themes / voice_themes
voiceRouter.patch('/themes/:id', verifySupabaseAuth, async (req, res) => {
  const workspaceId = wsFrom(req);
  if (!workspaceId) return res.status(400).json({ error: 'workspaceId_required' });
  const themeId = String(req.params.id || '').trim();
  if (!themeId) return res.status(400).json({ error: 'theme_id_required' });

  try {
    const supabase = getSupabaseClient();
    const { table, row } = await loadThemeStateRow(supabase, workspaceId, themeId, 'id, status, priority, assignee_user_id');
    if (!table || !row) return res.status(404).json({ error: 'not_found' });

    const patch = { updated_at: new Date().toISOString() };
    if (req.body?.status !== undefined) {
      const s = String(req.body.status).trim();
      if (!VALID_THEME_STATUSES.has(s)) return res.status(400).json({ error: 'invalid_status' });
      patch.status = s;
    }
    if (req.body?.priority !== undefined) {
      const p = String(req.body.priority).trim();
      if (!VALID_THEME_PRIORITIES.has(p)) return res.status(400).json({ error: 'invalid_priority' });
      patch.priority = p;
    }
    let assigneeName = undefined;
    let assigneePhotoUrl = null;
    if ('assigneeUserId' in (req.body ?? {})) {
      const uid = req.body.assigneeUserId ? String(req.body.assigneeUserId).trim() : null;
      patch.assignee_user_id = uid;
      if (uid) {
        const { data: u } = await supabase.from('users').select('id, name, email, profile_picture_url').eq('id', uid).maybeSingle();
        assigneeName = u ? (u.name || String(u.email || '').split('@')[0] || 'Unassigned') : 'Unassigned';
        assigneePhotoUrl = u?.profile_picture_url ?? null;
      } else {
        assigneeName = 'Unassigned';
      }
      if (table === 'voice_themes') patch.assignee = assigneeName;
    }

    const { error: uErr } = await supabase.from(table).update(patch).eq('workspace_id', workspaceId).eq('id', themeId);
    if (uErr) return res.status(500).json({ error: uErr.message });

    return res.json({
      ok: true,
      ...(patch.status ? { status: patch.status } : {}),
      ...(patch.priority ? { priority: patch.priority } : {}),
      ...(assigneeName !== undefined ? { assignee: assigneeName, assigneeUserId: patch.assignee_user_id, assigneePhotoUrl } : {}),
    });
  } catch (err) {
    console.error('[PATCH /api/voice/themes/:id]', err);
    return res.status(500).json({ error: 'internal_error' });
  }
});

// POST /api/voice/themes/:id/reactions — toggle an emoji reaction (persists on fact_themes or voice_themes)
voiceRouter.post('/themes/:id/reactions', verifySupabaseAuth, async (req, res) => {
  const workspaceId = wsFrom(req);
  const { emoji, person } = req.body ?? {};
  if (!workspaceId || !emoji) return res.status(400).json({ error: 'emoji_required' });
  try {
    const supabase = getSupabaseClient();
    const { table, row, error: rErr } = await loadThemeStateRow(supabase, workspaceId, req.params.id, 'id, reactions');
    if (rErr && !row) return res.status(500).json({ error: rErr.message });
    if (!table || !row) return res.status(404).json({ error: 'not_found' });

    const who = String(person || req.user?.name || req.user?.email || 'You');
    const list = Array.isArray(row.reactions) ? [...row.reactions] : [];
    const idx = list.findIndex((r) => r.emoji === emoji);
    if (idx >= 0) {
      const people = Array.isArray(list[idx].people) ? list[idx].people : [];
      if (people.includes(who)) {
        const nextPeople = people.filter((p) => p !== who);
        if (nextPeople.length === 0) list.splice(idx, 1);
        else list[idx] = { ...list[idx], people: nextPeople };
      } else {
        list[idx] = { ...list[idx], people: [...people, who] };
      }
    } else {
      list.push({ emoji, people: [who] });
    }

    const { error: uErr } = await supabase
      .from(table)
      .update({ reactions: list, updated_at: new Date().toISOString() })
      .eq('workspace_id', workspaceId)
      .eq('id', req.params.id);
    if (uErr) return res.status(500).json({ error: uErr.message });

    return res.json({ reactions: list });
  } catch (err) {
    console.error('[POST /api/voice/themes/:id/reactions]', err);
    return res.status(500).json({ error: 'internal_error' });
  }
});

function escapeHtml(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

async function sendCommentMentionEmail({ to, mentionedName, authorName, themeTitle, themeId, commentBody }) {
  const key = process.env.RESEND_API_KEY;
  if (!key || !to) return { sent: false, reason: 'not_configured' };
  const from = process.env.RESEND_FROM_EMAIL || 'Root <noreply@useroothq.com>';
  const appDomain = process.env.APP_DOMAIN || 'app.useroothq.com';
  const link = `https://${appDomain}/voice?theme=${encodeURIComponent(String(themeId || ''))}`;
  const safeAuthor = escapeHtml(authorName || 'A teammate');
  const safeName = escapeHtml(mentionedName || 'there');
  const safeTitle = escapeHtml(themeTitle || 'a Voice theme');
  const safeBody = escapeHtml(commentBody || '');
  try {
    const resp = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
      body: JSON.stringify({
        from,
        to: [to],
        subject: `${authorName || 'A teammate'} mentioned you on "${themeTitle || 'Voice theme'}"`,
        html: `
          <div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;max-width:520px;margin:0 auto;padding:28px 24px;color:#111">
            <p style="margin:0 0 12px;font-size:14px">Hi ${safeName},</p>
            <p style="margin:0 0 16px;font-size:14px;line-height:1.5">
              <strong>${safeAuthor}</strong> mentioned you in a comment on <strong>${safeTitle}</strong>:
            </p>
            <blockquote style="margin:0 0 20px;padding:12px 14px;border-left:3px solid #066B39;background:#f7f8f7;border-radius:6px;font-size:13.5px;line-height:1.5;color:#222">
              ${safeBody}
            </blockquote>
            <a href="${link}" style="display:inline-block;background:#111;color:#fff;padding:10px 18px;border-radius:8px;text-decoration:none;font-size:13px;font-weight:500">View in Voice</a>
            <p style="margin:22px 0 0;color:#777;font-size:12px">Sent by Root · ${escapeHtml(appDomain)}</p>
          </div>
        `,
      }),
    });
    if (!resp.ok) {
      const errBody = await resp.text().catch(() => '');
      console.error(`[VOICE_MENTION_EMAIL] Resend rejected (${resp.status}): ${errBody.slice(0, 300)}`);
      return { sent: false, reason: 'send_failed' };
    }
    return { sent: true };
  } catch (err) {
    console.error('[VOICE_MENTION_EMAIL] Failed to send:', err.message);
    return { sent: false, reason: 'exception' };
  }
}

// POST /api/voice/themes/:id/comments — append a comment & notify @mentioned teammates by email
voiceRouter.post('/themes/:id/comments', verifySupabaseAuth, async (req, res) => {
  const workspaceId = wsFrom(req);
  const { body, author, mentionedUserIds } = req.body ?? {};
  const trimmedBody = String(body || '').trim();
  if (!workspaceId || !trimmedBody) return res.status(400).json({ error: 'body_required' });
  try {
    const supabase = getSupabaseClient();
    const { table, row, error: rErr } = await loadThemeStateRow(supabase, workspaceId, req.params.id, 'id, title, comments');
    if (rErr && !row) return res.status(500).json({ error: rErr.message });
    if (!table || !row) return res.status(404).json({ error: 'not_found' });

    // Resolve caller's real profile name & photo when available
    let authorName = String(author || '').trim();
    let authorPhotoUrl = null;
    if (req.user?.id) {
      const { data: me } = await supabase
        .from('users')
        .select('name, email, profile_picture_url')
        .eq('id', req.user.id)
        .maybeSingle();
      if (me) {
        if (!authorName || authorName === 'You') authorName = me.name || me.email || 'You';
        authorPhotoUrl = me.profile_picture_url || null;
      }
    }
    if (!authorName) authorName = req.user?.name || req.user?.email || 'You';

    // Resolve tagged workspace members (both explicit mentionedUserIds and @handle text tokens)
    const { data: memberRows } = await supabase
      .from('workspace_members')
      .select('user_id, users(id, name, email, profile_picture_url)')
      .eq('workspace_id', workspaceId);
    const members = (memberRows ?? []).map((m) => m.users).filter(Boolean);
    const idSet = new Set(Array.isArray(mentionedUserIds) ? mentionedUserIds.map(String) : []);
    const lowerBody = trimmedBody.toLowerCase();
    const matchedMembers = members.filter((u) => {
      if (idSet.has(String(u.id))) return true;
      const nameToken = u.name ? `@${String(u.name).trim().toLowerCase()}` : null;
      const firstToken = u.name ? `@${String(u.name).trim().split(/\s+/)[0].toLowerCase()}` : null;
      const emailUser = u.email ? `@${String(u.email).split('@')[0].toLowerCase()}` : null;
      const fullEmail = u.email ? `@${String(u.email).toLowerCase()}` : null;
      const matchesToken = (tok) => {
        if (!tok || tok.length < 2) return false;
        const idx = lowerBody.indexOf(tok);
        if (idx === -1) return false;
        const next = lowerBody[idx + tok.length];
        return !next || /[\s,.;:!?)}\]]/.test(next);
      };
      return matchesToken(nameToken) || matchesToken(fullEmail) || matchesToken(emailUser) || matchesToken(firstToken);
    });
    const uniqueMentions = matchedMembers.filter((u, idx, arr) => arr.findIndex((x) => x.id === u.id) === idx);

    const list = Array.isArray(row.comments) ? [...row.comments] : [];
    const item = {
      id: `c-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      author: authorName,
      author_id: req.user?.id || null,
      author_photo_url: authorPhotoUrl,
      ago: 'just now',
      created_at: new Date().toISOString(),
      body: trimmedBody,
      mentions: uniqueMentions.map((u) => ({ id: u.id, name: u.name || u.email, email: u.email })),
      likes: 0,
    };
    list.push(item);

    const { error: uErr } = await supabase
      .from(table)
      .update({ comments: list, updated_at: new Date().toISOString() })
      .eq('workspace_id', workspaceId)
      .eq('id', req.params.id);
    if (uErr) return res.status(500).json({ error: uErr.message });

    // Best-effort email notification for every tagged workspace member (skip self unless alone)
    const notifyTargets = uniqueMentions.filter((u) => u.email && String(u.id) !== String(req.user?.id));
    const notified = [];
    for (const target of notifyTargets) {
      const mailRes = await sendCommentMentionEmail({
        to: target.email,
        mentionedName: target.name || target.email.split('@')[0],
        authorName,
        themeTitle: row.title || 'Voice theme',
        themeId: row.id,
        commentBody: trimmedBody,
      });
      if (mailRes.sent) notified.push(target.email);
    }

    return res.json({ comment: item, comments: list, notified });
  } catch (err) {
    console.error('[POST /api/voice/themes/:id/comments]', err);
    return res.status(500).json({ error: 'internal_error' });
  }
});

// DELETE /api/voice/themes/:id/comments/:commentId — delete a comment
voiceRouter.delete('/themes/:id/comments/:commentId', verifySupabaseAuth, async (req, res) => {
  const workspaceId = wsFrom(req);
  const commentId = String(req.params.commentId || '').trim();
  if (!workspaceId || !commentId) return res.status(400).json({ error: 'comment_id_required' });
  try {
    const supabase = getSupabaseClient();
    const { table, row, error: rErr } = await loadThemeStateRow(supabase, workspaceId, req.params.id, 'id, comments');
    if (rErr && !row) return res.status(500).json({ error: rErr.message });
    if (!table || !row) return res.status(404).json({ error: 'not_found' });

    const list = Array.isArray(row.comments) ? [...row.comments] : [];
    const target = list.find((c) => String(c?.id) === commentId);
    if (!target) return res.status(404).json({ error: 'comment_not_found' });

    // Allow author, legacy authorless comments, or workspace owner/admin to delete
    if (target.author_id && req.user?.id && String(target.author_id) !== String(req.user.id)) {
      const { data: mem } = await supabase
        .from('workspace_members')
        .select('role')
        .eq('workspace_id', workspaceId)
        .eq('user_id', req.user.id)
        .maybeSingle();
      if (!mem || !['owner', 'admin'].includes(String(mem.role || '').toLowerCase())) {
        return res.status(403).json({ error: 'forbidden' });
      }
    }

    const nextList = list.filter((c) => String(c?.id) !== commentId);
    const { error: uErr } = await supabase
      .from(table)
      .update({ comments: nextList, updated_at: new Date().toISOString() })
      .eq('workspace_id', workspaceId)
      .eq('id', req.params.id);
    if (uErr) return res.status(500).json({ error: uErr.message });

    return res.json({ ok: true, comments: nextList });
  } catch (err) {
    console.error('[DELETE /api/voice/themes/:id/comments/:commentId]', err);
    return res.status(500).json({ error: 'internal_error' });
  }
});

// PATCH /api/voice/themes/:id/linear — create or update a real Linear issue and persist on fact_themes / voice_themes
voiceRouter.patch('/themes/:id/linear', verifySupabaseAuth, async (req, res) => {
  const workspaceId = wsFrom(req);
  const { title, description, teamId, stateId, priority } = req.body ?? {};
  const cleanTitle = String(title || '').trim();
  const cleanDesc = String(description || '').trim();
  const linearPriority = Number.isInteger(Number(priority)) && Number(priority) >= 0 && Number(priority) <= 4 ? Number(priority) : null;
  const cleanStateId = typeof stateId === 'string' && stateId.trim() ? stateId.trim() : null;
  if (!workspaceId || !cleanTitle) return res.status(400).json({ error: 'title_required' });
  try {
    const supabase = getSupabaseClient();
    const { table, row } = await loadThemeStateRow(supabase, workspaceId, req.params.id, 'id, linear_issue, status');
    if (!table || !row) return res.status(404).json({ error: 'not_found' });

    let client;
    try {
      client = await getLinearClient(supabase, workspaceId);
    } catch (e) {
      return res.status(409).json({
        error: e?.code || 'linear_not_connected',
        message: 'Connect Linear in Settings → Connections before creating issues.',
      });
    }

    const existing = row.linear_issue && typeof row.linear_issue === 'object' ? row.linear_issue : null;
    const appDomain = process.env.APP_DOMAIN || 'app.useroothq.com';
    const voiceLink = `https://${appDomain}/voice?theme=${encodeURIComponent(req.params.id)}`;
    const fullDescription = cleanDesc.includes(voiceLink)
      ? cleanDesc
      : `${cleanDesc}\n\n---\n_Linked from [Root Voice of Customer](${voiceLink})_`.trim();

    let linear;
    let nextStatus = row.status || 'In progress';
    if (existing?.issueId) {
      const updateInput = {
        title: cleanTitle,
        description: fullDescription,
        ...(cleanStateId ? { stateId: cleanStateId } : {}),
        ...(linearPriority !== null ? { priority: linearPriority } : {}),
      };
      const data = await client.gql(
        `mutation UpdateIssue($id: String!, $input: IssueUpdateInput!) {
          issueUpdate(id: $id, input: $input) {
            success
            issue { id identifier title description url priority state { id name type } team { id key name } }
          }
        }`,
        { id: existing.issueId, input: updateInput },
      );
      const iss = data?.issueUpdate?.issue;
      if (!iss?.id) return res.status(502).json({ error: 'linear_update_failed' });
      linear = {
        issueId: iss.id,
        key: iss.identifier,
        title: iss.title,
        description: cleanDesc,
        url: iss.url,
        priority: iss.priority ?? linearPriority ?? existing.priority ?? 0,
        stateId: iss.state?.id ?? cleanStateId ?? existing.stateId ?? null,
        status: iss.state?.name || existing.status || 'In progress',
        stateType: iss.state?.type || null,
        teamId: iss.team?.id ?? existing.teamId ?? null,
        teamKey: iss.team?.key ?? existing.teamKey ?? null,
        teamName: iss.team?.name ?? existing.teamName ?? null,
        syncedAt: new Date().toISOString(),
      };
      nextStatus = mapLinearStateToVoiceStatus(iss.state?.type, iss.state?.name);
    } else {
      const resolvedTeamId = String(teamId || client.defaultTeamId || client.teams?.[0]?.id || '').trim();
      if (!resolvedTeamId) {
        return res.status(400).json({ error: 'linear_team_required', message: 'Select a Linear team to create this issue.' });
      }
      const createInput = {
        teamId: resolvedTeamId,
        title: cleanTitle,
        description: fullDescription,
        ...(cleanStateId ? { stateId: cleanStateId } : {}),
        ...(linearPriority !== null ? { priority: linearPriority } : {}),
      };
      const data = await client.gql(
        `mutation CreateIssue($input: IssueCreateInput!) {
          issueCreate(input: $input) {
            success
            issue { id identifier title description url priority state { id name type } team { id key name } }
          }
        }`,
        { input: createInput },
      );
      const iss = data?.issueCreate?.issue;
      if (!iss?.id) return res.status(502).json({ error: 'linear_create_failed' });
      linear = {
        issueId: iss.id,
        key: iss.identifier,
        title: iss.title,
        description: cleanDesc,
        url: iss.url,
        priority: iss.priority ?? linearPriority ?? 0,
        stateId: iss.state?.id ?? cleanStateId ?? null,
        status: iss.state?.name || 'Todo',
        stateType: iss.state?.type || null,
        teamId: iss.team?.id ?? resolvedTeamId,
        teamKey: iss.team?.key ?? null,
        teamName: iss.team?.name ?? null,
        syncedAt: new Date().toISOString(),
      };
      nextStatus = mapLinearStateToVoiceStatus(iss.state?.type, iss.state?.name);
    }

    const { error: uErr } = await supabase
      .from(table)
      .update({ linear_issue: linear, status: nextStatus, updated_at: new Date().toISOString() })
      .eq('workspace_id', workspaceId)
      .eq('id', req.params.id);
    if (uErr) return res.status(500).json({ error: uErr.message });
    return res.json({ linear, status: nextStatus, createdInLinear: !existing?.issueId });
  } catch (err) {
    console.error('[PATCH /api/voice/themes/:id/linear]', err);
    return res.status(err?.code === 'linear_unauthorized' ? 401 : 500).json({ error: err?.code || 'linear_error', message: err?.message || 'Could not save Linear issue' });
  }
});

// POST /api/voice/themes/:id/linear/sync — pull live status from Linear back into the Voice theme
voiceRouter.post('/themes/:id/linear/sync', verifySupabaseAuth, async (req, res) => {
  const workspaceId = wsFrom(req);
  if (!workspaceId) return res.status(400).json({ error: 'workspaceId_required' });
  try {
    const supabase = getSupabaseClient();
    const { table, row } = await loadThemeStateRow(supabase, workspaceId, req.params.id, 'id, linear_issue, status');
    if (!table || !row) return res.status(404).json({ error: 'not_found' });
    const existing = row.linear_issue && typeof row.linear_issue === 'object' ? row.linear_issue : null;
    if (!existing?.issueId) return res.status(404).json({ error: 'no_linked_linear_issue' });

    const client = await getLinearClient(supabase, workspaceId);
    const data = await client.gql(
      `query ReadIssue($id: String!) {
        issue(id: $id) { id identifier title url state { name type } team { id key name } }
      }`,
      { id: existing.issueId },
    );
    const iss = data?.issue;
    if (!iss?.id) return res.status(404).json({ error: 'linear_issue_not_found' });

    const linear = {
      ...existing,
      key: iss.identifier || existing.key,
      title: iss.title || existing.title,
      url: iss.url || existing.url,
      status: iss.state?.name || existing.status,
      stateType: iss.state?.type || null,
      teamId: iss.team?.id ?? existing.teamId ?? null,
      teamKey: iss.team?.key ?? existing.teamKey ?? null,
      teamName: iss.team?.name ?? existing.teamName ?? null,
      syncedAt: new Date().toISOString(),
    };
    const nextStatus = mapLinearStateToVoiceStatus(iss.state?.type, iss.state?.name);
    await supabase
      .from(table)
      .update({ linear_issue: linear, status: nextStatus, updated_at: new Date().toISOString() })
      .eq('workspace_id', workspaceId)
      .eq('id', req.params.id);

    return res.json({ ok: true, linear, status: nextStatus });
  } catch (err) {
    console.error('[POST /api/voice/themes/:id/linear/sync]', err);
    return res.status(500).json({ error: err?.code || 'linear_sync_failed', message: err?.message || 'Could not sync Linear status' });
  }
});

// POST /api/voice/synthesize — classify recent interaction observations (skipping Internal calls) & extract Voice
voiceRouter.post('/synthesize', verifySupabaseAuth, async (req, res) => {
  const workspaceId = wsFrom(req);
  if (!workspaceId) return res.status(400).json({ error: 'workspaceId_required' });
  try {
    const supabase = getSupabaseClient();
    const book = await requestBook(supabase, workspaceId, req);
    const { data: obs, error: oErr } = await supabase
      .from('observations')
      .select('id, entity_id, property, source, value, raw, observed_at, created_at')
      .eq('workspace_id', workspaceId)
      .like('property', 'interaction.%')
      .order('observed_at', { ascending: false })
      .limit(30);

    if (oErr) {
      console.warn('[POST /api/voice/synthesize] observations query error:', oErr.message);
      return res.status(500).json({ error: oErr.message });
    }

    const visibleObs = (obs ?? []).filter((o) => !o.entity_id || inBook(book, o.entity_id));
    let processed = 0;
    let internalSkipped = 0;
    let voiceAdded = 0;
    for (const o of visibleObs) {
      const r = await processActivityForVoice(supabase, workspaceId, o);
      processed++;
      if (r?.classified?.isInternal) internalSkipped++;
      if (r?.routedToVoice) voiceAdded++;
    }
    return res.json({ processed, internalSkipped, voiceAdded });
  } catch (err) {
    console.error('[POST /api/voice/synthesize]', err);
    return res.status(500).json({ error: 'internal_error' });
  }
});

// GET /api/voice/activities — real interaction observations with Root Activity tags (Internal call vs external)
voiceRouter.get('/activities', verifySupabaseAuth, async (req, res) => {
  const workspaceId = wsFrom(req);
  if (!workspaceId) return res.status(400).json({ error: 'workspaceId_required' });
  try {
    const supabase = getSupabaseClient();
    const book = await requestBook(supabase, workspaceId, req);
    const viewerId = req.internalUserId ?? req.memberUserId ?? null;
    const [{ data: obs, error: oErr }, { data: clsRows, error: cErr }, { data: memberPrivacyRows }] = await Promise.all([
      supabase
        .from('observations')
        .select('id, entity_id, owner_user_id, property, source, value, raw, observed_at, created_at')
        .eq('workspace_id', workspaceId)
        .like('property', 'interaction.%')
        .order('observed_at', { ascending: false })
        .limit(80),
      supabase
        .from('activity_classifications')
        .select('observation_id, activity_tag, is_internal, routing_action, confidence, classified_by')
        .eq('workspace_id', workspaceId)
        .limit(200),
      Promise.resolve(
        supabase
          .from('workspace_members')
          .select('user_id, personal_mailboxes, share_meetings')
          .eq('workspace_id', workspaceId),
      ).catch(() => ({ data: [] })),
    ]);

    if (oErr) {
      console.warn('[GET /api/voice/activities] observations error:', oErr.message);
      return res.status(500).json({ error: oErr.message });
    }
    if (cErr) {
      console.warn('[GET /api/voice/activities] classifications error:', cErr.message);
    }

    // Enforce personal mailbox & meeting-notes privacy even for admins:
    // - Gmail observations owned by another member with private mailbox(es) are hidden.
    // - Meeting/notetaker observations (Wispr Flow, Granola, Fireflies, Fathom, Fellow, etc.)
    //   owned by another member with share_meetings === false are hidden.
    const MEETING_SOURCES = new Set(['wispr', 'wispr_flow', 'granola', 'fireflies', 'fathom', 'fellow', 'gong', 'recall']);
    const privateMailboxOwners = new Set(
      (memberPrivacyRows ?? [])
        .filter((m) => m?.user_id && Array.isArray(m.personal_mailboxes) && m.personal_mailboxes.length > 0)
        .map((m) => m.user_id),
    );
    const privateMeetingOwners = new Set(
      (memberPrivacyRows ?? [])
        .filter((m) => m?.user_id && m.share_meetings === false)
        .map((m) => m.user_id),
    );
    const visibleObs = (obs ?? []).filter((o) => {
      if (o.entity_id && !inBook(book, o.entity_id)) return false;
      if (o.source === 'gmail' && o.owner_user_id && o.owner_user_id !== viewerId && privateMailboxOwners.has(o.owner_user_id)) {
        return false;
      }
      if (MEETING_SOURCES.has(String(o.source || '').toLowerCase()) && o.owner_user_id && o.owner_user_id !== viewerId && privateMeetingOwners.has(o.owner_user_id)) {
        return false;
      }
      return true;
    });
    const clsMap = new Map((clsRows ?? []).map((c) => [c.observation_id, c]));
    const [internalCtx, wsRes] = await Promise.all([
      loadInternalContext(supabase, workspaceId),
      Promise.resolve(supabase.from('workspaces').select('name, website').eq('id', workspaceId).maybeSingle()).catch(() => ({ data: null })),
    ]);
    const workspaceName = wsRes?.data?.name?.trim() || 'Workspace';
    const workspaceDomain = wsRes?.data?.website
      ? String(wsRes.data.website).trim().toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').split('/')[0]
      : null;

    const entityIds = [...new Set(visibleObs.map((o) => o.entity_id).filter(Boolean))];
    const labels = entityIds.length > 0 ? await labelEntities(supabase, workspaceId, entityIds.slice(0, 100)) : new Map();

    // Load full meeting transcripts & notes from claims (doc_type = 'meeting_notes'),
    // keyed by `source://<source>/<note_id>`, because observations.raw only stores metadata.
    const meetingRefs = [...new Set(
      visibleObs
        .map((o) => {
          const noteId = o?.raw && typeof o.raw === 'object' ? o.raw.note_id : null;
          if (!noteId || !o.source) return null;
          return `source://${o.source}/${noteId}`;
        })
        .filter(Boolean),
    )];
    const meetingDocsByRef = new Map();
    if (meetingRefs.length > 0) {
      const { data: docRows } = await Promise.resolve(
        supabase
          .from('claims')
          .select('value')
          .eq('workspace_id', workspaceId)
          .eq('value->metadata->>doc_type', 'meeting_notes')
          .in('value->metadata->>source_ref', meetingRefs.slice(0, 100)),
      ).catch(() => ({ data: [] }));
      for (const row of docRows ?? []) {
        const val = row?.value;
        const ref = val?.metadata?.source_ref;
        const text = typeof val?.content === 'string' ? val.content : '';
        if (!ref || !text) continue;
        const prev = meetingDocsByRef.get(ref);
        if (!prev || text.length > prev.length) {
          meetingDocsByRef.set(ref, text);
        }
      }
    }

    const TRANSCRIPT_MARKER = /—{2,}\s*Transcript\s*—{2,}/i;

    // Resolve linked company for person entities via entity_list_rows so Activities always show both Contact and Account.
    const personIds = [...labels.values()].filter((l) => l && l.type === 'person').map((l) => l.id);
    const companyByPerson = new Map();
    if (personIds.length > 0) {
      const { data: listCompRows } = await Promise.resolve(
        supabase
          .from('entity_list_rows')
          .select('entity_id, company_id, company_name')
          .eq('workspace_id', workspaceId)
          .eq('kind', 'person')
          .in('entity_id', personIds.slice(0, 100)),
      ).catch(() => ({ data: [] }));
      const compIds = [...new Set((listCompRows ?? []).map((r) => r.company_id).filter(Boolean))];
      const compLabels = compIds.length > 0 ? await labelEntities(supabase, workspaceId, compIds.slice(0, 100)) : new Map();
      for (const r of listCompRows ?? []) {
        if (!r?.entity_id || !r?.company_id) continue;
        const comp = compLabels.get(r.company_id);
        const dom = comp?.domain || null;
        const nm = cleanCompanyDisplayName(comp?.name || r.company_name, dom) || dom || r.company_name;
        if (nm) companyByPerson.set(r.entity_id, { name: nm, domain: dom });
      }
    }

    const activities = visibleObs.map((o) => {
      const saved = clsMap.get(o.id);
      const cls = saved
        ? {
            activityTag: saved.activity_tag,
            isInternal: !!saved.is_internal,
            routingAction: saved.routing_action,
            confidence: saved.confidence,
            classifiedBy: saved.classified_by,
          }
        : { ...classifyActivity(o, internalCtx), classifiedBy: 'rules' };

      const norm = normalizeObservation(o);
      const label = labels.get(o.entity_id);
      const isPersonEntity = label && typeof label === 'object' && label.type === 'person';
      const entityName = typeof label === 'string' ? label : label?.name || label?.domain || null;
      const entityDomain = label && typeof label === 'object' ? label.domain || null : null;
      const entityEmail = label && typeof label === 'object' ? label.email : null;
      const emailDom = entityEmail && entityEmail.includes('@') ? entityEmail.split('@')[1].toLowerCase() : null;
      const corpEmailDom = emailDom && !isFreeEmailDomain(emailDom) ? emailDom : null;

      // Internal calls show the workspace company name (e.g. Harborline) while keeping the real Contact (e.g. Sam Mercer).
      let resolvedAccount;
      let resolvedAccountDomain = null;
      if (cls.isInternal) {
        resolvedAccount = workspaceName;
        resolvedAccountDomain = workspaceDomain;
      } else if (isPersonEntity) {
        const linked = companyByPerson.get(o.entity_id);
        resolvedAccountDomain = linked?.domain || corpEmailDom || null;
        resolvedAccount =
          linked?.name ||
          cleanCompanyDisplayName(norm.rawData.company_name, resolvedAccountDomain) ||
          'Unlinked';
      } else {
        resolvedAccountDomain = entityDomain || corpEmailDom || null;
        resolvedAccount =
          cleanCompanyDisplayName(entityName || norm.rawData.company_name, resolvedAccountDomain) ||
          'Unlinked';
      }

      // Extract clean human-readable title (never raw `google_calendar · meeting_scheduled`)
      const propLabel = String(o.property || '')
        .replace(/^interaction\./, '')
        .replace(/_/g, ' ')
        .replace(/^\w/, (c) => c.toUpperCase());
      const cleanTitle = (
        norm.title ||
        (entityName ? `${propLabel} — ${entityName}` : `${propLabel} (${systemLabel(o.source)})`)
      ).slice(0, 140);

      // Extract real contact name/email from attendees, sender metadata, or linked person entity
      const firstExternal = Array.isArray(norm.rawData.attendees)
        ? norm.rawData.attendees.find((a) => {
            const em = typeof a === 'string' ? a : a?.email || '';
            return em && !internalCtx.domains.has(em.split('@')[1]?.toLowerCase());
          })
        : null;
      const attendeeName =
        typeof firstExternal === 'string'
          ? firstExternal
          : firstExternal?.displayName || firstExternal?.name || firstExternal?.email || null;

      const resolvedContact =
        (isPersonEntity ? entityName : null) ||
        norm.rawData.contact_name ||
        norm.rawData.sender_name ||
        attendeeName ||
        (cls.isInternal ? 'Internal team' : entityName || 'Contact');

      // Split meeting_notes document (summary on top, verbatim transcript below) when present.
      const noteRef = norm.rawData.note_id && o.source ? `source://${o.source}/${norm.rawData.note_id}` : null;
      const docText = noteRef ? meetingDocsByRef.get(noteRef) || '' : '';
      let fullNotes = '';
      let fullTranscript = '';
      if (docText) {
        const markerMatch = docText.match(TRANSCRIPT_MARKER);
        if (markerMatch && markerMatch.index !== undefined) {
          fullNotes = docText.slice(0, markerMatch.index).trim();
          fullTranscript = docText.slice(markerMatch.index + markerMatch[0].length).trim().slice(0, 100000);
        } else {
          fullNotes = docText.trim().slice(0, 20000);
        }
      }
      const obsText = extractObservationText(o, norm).slice(0, 20000);
      if (!fullNotes && obsText && !/gmail|outlook|mail/i.test(o.source || '')) {
        fullNotes = obsText;
      }
      const fullContent = fullTranscript || obsText || fullNotes || (norm.body || cleanTitle || '');

      return {
        id: o.id,
        title: cleanTitle,
        tag: cls.activityTag,
        isInternal: cls.isInternal,
        routingAction: cls.routingAction,
        date: formatShortDate(o.observed_at || o.created_at),
        contact: resolvedContact,
        contactPhotoUrl: (isPersonEntity && label?.photo_url) ? label.photo_url : null,
        account: resolvedAccount,
        accountDomain: resolvedAccountDomain,
        source: systemLabel(o.source),
        sourceKey: o.source || 'root',
        summary: (norm.body || cleanTitle || '').slice(0, 320),
        content: fullContent,
        transcript: fullTranscript,
        meetingNotes: fullNotes,
        hasTranscript: !!fullTranscript,
        contactEmail: (isPersonEntity && label?.email) ? label.email : (norm.rawData.sender_email || norm.rawData.from || null),
        emailFrom: typeof norm.rawData.from === 'string' ? norm.rawData.from : null,
        emailTo: Array.isArray(norm.rawData.to) ? norm.rawData.to.map(String).filter(Boolean) : typeof norm.rawData.to === 'string' ? [norm.rawData.to] : [],
        externalUrl: typeof norm.rawData.url === 'string' && /^https?:\/\//i.test(norm.rawData.url) ? norm.rawData.url : null,
        fromEmail: typeof norm.rawData.from === 'string' ? norm.rawData.from : null,
        toEmails: Array.isArray(norm.rawData.to) ? norm.rawData.to.filter((e) => typeof e === 'string') : [],
        ccEmails: Array.isArray(norm.rawData.cc) ? norm.rawData.cc.filter((e) => typeof e === 'string') : [],
        extractedTo: cls.isInternal
          ? 'Internal notes only (excluded from Voice & CRM)'
          : cls.activityTag === 'Networking call'
            ? 'Networking notes only (excluded from Sales ARR)'
            : cls.routingAction === 'crm_hygiene'
              ? 'Changelog · CRM checks'
              : 'Voice · Evidence',
      };
    });

    // Deduplicate identical email rows (prefer external Customer email over any mirrored Internal call row).
    const deduped = [];
    const emailIdxByKey = new Map();
    for (const act of activities) {
      if (act.sourceKey === 'gmail') {
        const key = `${String(act.title || '').trim().toLowerCase()}|${act.date}|${String(act.contact || '').trim().toLowerCase()}`;
        const prevIdx = emailIdxByKey.get(key);
        if (prevIdx !== undefined) {
          if (deduped[prevIdx].isInternal && !act.isInternal) deduped[prevIdx] = act;
          continue;
        }
        emailIdxByKey.set(key, deduped.length);
      }
      deduped.push(act);
    }

    return res.json({ activities: deduped, tags: ROOT_ACTIVITY_TAGS, live: true });
  } catch (err) {
    console.error('[GET /api/voice/activities]', err);
    return res.status(500).json({ error: 'internal_error' });
  }
});

// PATCH /api/voice/activities/:id/tag — re-tag an activity (e.g. Sales call <-> Internal call)
voiceRouter.patch('/activities/:id/tag', verifySupabaseAuth, async (req, res) => {
  const workspaceId = wsFrom(req);
  const tag = String(req.body?.tag || '').trim();
  if (!workspaceId || !tag) return res.status(400).json({ error: 'tag_required' });
  if (!ALLOWED_TAGS.has(tag)) return res.status(400).json({ error: 'invalid_tag', allowed: ROOT_ACTIVITY_TAGS });

  try {
    const supabase = getSupabaseClient();
    const book = await requestBook(supabase, workspaceId, req);

    // Verify observation ownership and member visibility before modifying
    const { data: obs, error: obsErr } = await supabase
      .from('observations')
      .select('id, entity_id')
      .eq('workspace_id', workspaceId)
      .eq('id', req.params.id)
      .maybeSingle();
    if (obsErr) return res.status(500).json({ error: obsErr.message });
    if (!obs || (obs.entity_id && !inBook(book, obs.entity_id))) {
      return res.status(404).json({ error: 'not_found' });
    }

    const isInternal = tag === 'Internal call' || tag === 'Internal email' || tag === 'Partner call';
    const isNonVoice = isInternal || tag === 'Network call' || tag === 'Networking call' || tag === 'Investor call' || tag === 'Vendor / Skip';
    const routingAction = isInternal
      ? 'internal_notes_only'
      : tag === 'Network call' || tag === 'Networking call'
        ? 'networking_notes_only'
        : tag === 'Investor call'
          ? 'investor_notes_only'
          : tag === 'Vendor / Skip'
            ? 'skip_vendor'
            : tag === 'Support ticket'
              ? 'support_triage'
              : tag === 'CRM event'
                ? 'crm_hygiene'
                : 'voice_and_crm';

    const saved = await saveActivityClassification(
      supabase,
      workspaceId,
      req.params.id,
      { activityTag: tag, isInternal: isNonVoice, routingAction, confidence: 1.0, reason: 'Manually tagged by user' },
      'human',
    );
    if (!saved) return res.status(500).json({ error: 'classification_save_failed' });

    // If re-tagged as non-customer (Internal, Partner, Investor, Network, Vendor), exclude linked Voice ARR immediately.
    const { data: linkedEv } = await supabase
      .from('voice_evidence')
      .select('id, theme_id')
      .eq('workspace_id', workspaceId)
      .eq('observation_id', req.params.id);

    if (linkedEv && linkedEv.length > 0) {
      await supabase
        .from('voice_evidence')
        .update({ activity_tag: tag, is_internal: isNonVoice })
        .eq('workspace_id', workspaceId)
        .eq('observation_id', req.params.id);
      for (const ev of linkedEv) {
        if (ev.theme_id) await recomputeThemeTotals(supabase, workspaceId, ev.theme_id);
      }
    }

    return res.json({ ok: true, tag, isInternal, routingAction });
  } catch (err) {
    console.error('[PATCH /api/voice/activities/:id/tag]', err);
    return res.status(500).json({ error: 'internal_error' });
  }
});

// GET /api/voice/system-log — real recent workflow runs for the System Log tab
voiceRouter.get('/system-log', verifySupabaseAuth, async (req, res) => {
  const workspaceId = wsFrom(req);
  if (!workspaceId) return res.status(400).json({ error: 'workspaceId_required' });
  try {
    const supabase = getSupabaseClient();
    const { data: runs, error: rErr } = await supabase
      .from('workflow_runs')
      .select('id, play_key, status, trigger, context, started_at, finished_at')
      .eq('workspace_id', workspaceId)
      .order('started_at', { ascending: false })
      .limit(40);

    if (rErr) {
      console.warn('[GET /api/voice/system-log] workflow_runs error:', rErr.message);
      return res.status(500).json({ error: rErr.message });
    }

    const events = (runs ?? []).map((r) => {
      const durMs =
        r.started_at && r.finished_at
          ? Math.max(0, new Date(r.finished_at).getTime() - new Date(r.started_at).getTime())
          : null;
      const statusLabel =
        r.status === 'failed'
          ? 'Failed'
          : r.status === 'cancelled'
            ? 'Blocked'
            : r.status === 'running'
              ? 'Running'
              : 'Completed';
      return {
        id: r.id,
        action: r.play_key || `Workflow run (${r.trigger || 'manual'})`,
        kind: 'Workflow',
        actor: r.trigger || 'Workflow runner',
        status: statusLabel,
        date: formatShortDate(r.started_at),
        duration: durMs != null ? `${(durMs / 1000).toFixed(1)}s` : '—',
        contextRead: ['Root repo', 'Verified activities'],
        summary: r.context?.summary || r.context?.error || `Play ${r.play_key || 'workflow'} (${r.status || 'completed'})`,
        rawPayload: { run_id: r.id, play_key: r.play_key, status: r.status, trigger: r.trigger, context: r.context ?? null },
      };
    });

    return res.json({ events, live: true });
  } catch (err) {
    console.error('[GET /api/voice/system-log]', err);
    return res.status(500).json({ error: 'internal_error' });
  }
});

// PATCH /api/voice/themes/:id/brain — reassign a Voice theme's target Brain (or mark Shared)
voiceRouter.patch('/themes/:id/brain', verifySupabaseAuth, async (req, res) => {
  const workspaceId = wsFrom(req);
  if (!workspaceId) return res.status(400).json({ error: 'workspaceId_required' });
  const themeId = String(req.params.id || '').trim();
  const target = String(req.body?.brain ?? req.body?.brainId ?? '').trim();
  if (!themeId || !target) return res.status(400).json({ error: 'brain_required' });

  try {
    const supabase = getSupabaseClient();
    const isShared = target.toLowerCase() === 'shared';
    let brain = null;
    if (!isShared) {
      const brains = await gtmBrain.listWorkspaceBrains(supabase, workspaceId).catch(() => []);
      brain = brains.find((b) => b.id === target || b.slug === target) ?? null;
      if (!brain) return res.status(404).json({ error: 'brain_not_found' });
    }
    const patch = isShared
      ? { brain_id: null, brain_scope: 'shared' }
      : { brain_id: brain.id, brain_scope: 'assigned' };

    const { data: ftRows } = await supabase
      .from('fact_themes')
      .update(patch)
      .eq('workspace_id', workspaceId)
      .eq('id', themeId)
      .select('id');
    if (!ftRows?.length) {
      await supabase
        .from('voice_themes')
        .update(patch)
        .eq('workspace_id', workspaceId)
        .eq('id', themeId);
    }

    return res.json({
      ok: true,
      brainId: isShared ? null : brain.id,
      brainSlug: isShared ? 'shared' : brain.slug,
      brainName: isShared ? 'Shared' : brain.name,
      brainKind: isShared ? 'shared' : brain.kind,
      brainScope: isShared ? 'shared' : 'assigned',
    });
  } catch (err) {
    console.error('[PATCH /api/voice/themes/:id/brain]', err);
    return res.status(500).json({ error: 'internal_error' });
  }
});

// POST /api/voice/themes/:id/propose-brain — promote a Voice insight (Internal or Customer) into a
// structured Company Brain proposal in Changelog (choosing the best file, formatting cleanly, and
// handling bi-temporal contradictions without silently overwriting existing truth).
voiceRouter.post('/themes/:id/propose-brain', verifySupabaseAuth, async (req, res) => {
  const workspaceId = wsFrom(req);
  if (!workspaceId) return res.status(400).json({ error: 'workspaceId_required' });
  const themeId = String(req.params.id || '').trim();
  const title = String(req.body?.title || '').trim();
  const summary = String(req.body?.summary || '').trim();
  const category = String(req.body?.category || 'internal_insight').trim();
  const evidence = Array.isArray(req.body?.evidence) ? req.body.evidence.slice(0, 20) : [];
  if (!title) return res.status(400).json({ error: 'title_required' });

  try {
    const supabase = getSupabaseClient();
    const viewer = { userId: req.internalUserId ?? null, role: req.workspaceRole ?? 'member' };
    const workspaceBrains = await gtmBrain.listWorkspaceBrains(supabase, workspaceId).catch(() => []);
    const reqBrain = String(req.body?.brain || '').trim();
    let targetBrain = reqBrain && reqBrain !== 'shared'
      ? workspaceBrains.find((b) => b.slug === reqBrain || b.id === reqBrain) ?? null
      : null;
    if (!targetBrain && workspaceBrains.length > 1) {
      const { data: ft } = await supabase.from('fact_themes').select('brain_id, brain_scope').eq('workspace_id', workspaceId).eq('id', themeId).maybeSingle().catch(() => ({ data: null }));
      if (ft?.brain_id) targetBrain = workspaceBrains.find((b) => b.id === ft.brain_id) ?? null;
      if (!targetBrain && ft?.brain_scope !== 'shared') {
        targetBrain = gtmBrain.classifyBrainForTheme({ title, summary, category, evidence }, workspaceBrains).brain;
      }
    }
    if (!targetBrain && workspaceBrains.length > 0) {
      targetBrain = workspaceBrains.find((b) => b.is_default) ?? workspaceBrains[0];
    }
    const bOpts = targetBrain ? { brainId: targetBrain.id, isDefaultBrain: Boolean(targetBrain.is_default) } : {};
    const existingFiles = await gtmBrain.listFiles(supabase, workspaceId, viewer, bOpts).catch(() => []);
    const editableFiles = (existingFiles ?? []).filter(
      (f) => f?.path && !String(f.path).startsWith('brain/people/') && f.status !== 'archived',
    );

    const fileCatalog = editableFiles
      .slice(0, 35)
      .map((f) => {
        const snippet = String(f.body || '').slice(0, 700).replace(/\s+/g, ' ');
        return `- ${f.path} (title: "${f.title || f.path}")\n  Excerpt: ${snippet}`;
      })
      .join('\n');

    const evidenceBlock = evidence
      .map(
        (e, i) =>
          `${i + 1}. [${e.date || 'Recent'} · ${e.sourceLabel || 'Call'} · ${e.contactName || 'Team'}${e.companyName ? ` (${e.companyName})` : ''}] "${String(e.quote || e.title || '').slice(0, 320)}"`,
      )
      .join('\n');

    const today = new Date().toISOString().slice(0, 10);
    const prompt = [
      `You are Root's Company Brain editor. A team member clicked "Update Brain" on a staged Voice insight.`,
      `Your job is to propose a clean, concrete update to the Company Brain (as a reviewable Changelog diff — never a sloppy dump).`,
      ``,
      `Today's date: ${today}`,
      `Insight Title: ${title}`,
      `Category: ${category}`,
      summary ? `Summary: ${summary}` : '',
      `Verified Evidence (${evidence.length} quotes):`,
      evidenceBlock || '(none provided)',
      ``,
      `Existing Company Brain files:`,
      fileCatalog || '(no existing files yet — use brain/POSITIONING.md or brain/motions/<slug>.md)',
      ``,
      `Rules:`,
      `1. Pick the SINGLE best existing file path from the list above whenever one fits (e.g. brain/OFFER.md, brain/ICP.md, brain/VALUE-PROP.md, brain/MARKET.md, brain/POSITIONING.md, brain/motions/<name>.md). Only propose a new path (like brain/motions/<slug>.md) when this is a distinct new motion/topic that does not fit any existing file.`,
      `2. Return the FULL updated markdown body for that file in \`proposed_body\`, preserving all existing YAML frontmatter and unaffected sections verbatim, and adding or refining the relevant section concisely with dated provenance (e.g. "Updated ${today} from ${evidence.length} calls").`,
      `3. CONTRADICTIONS (bi-temporal validity): If this new insight contradicts an existing statement in the file, DO NOT silently delete the old statement. Mark the old stance with its validity range (e.g. "~~old stance~~ *(valid until ${today}, superseded)*") and add the new active stance ("*Active since ${today}:* ..."), and explain the contradiction in \`contradicts\`.`,
      `4. Respond with ONLY valid JSON (no markdown fences):`,
      `{"action":"update_existing|create_new|supersede_contradiction","path":"brain/...md","summary":"1-line changelog reason","contradicts":null,"proposed_body":"full markdown file body"}`,
    ]
      .filter(Boolean)
      .join('\n');

    const msg = await createMessage({
      meter: { workspaceId },
      feature: 'voice_update_brain',
      tier: 'writing',
      model: writingModel(),
      max_tokens: 3500,
      messages: [{ role: 'user', content: prompt }],
    });
    const rawText = messageText(msg) || '';
    const jsonMatch = rawText.match(/\{[\s\S]*\}/);
    if (!jsonMatch) {
      return res.status(502).json({ error: 'brain_proposal_parse_failed' });
    }
    const parsed = JSON.parse(jsonMatch[0]);
    let targetPath = String(parsed.path || '').trim();
    if (!targetPath || !targetPath.endsWith('.md')) {
      const slug = title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 48) || 'insight';
      targetPath = `brain/motions/${slug}.md`;
    }
    if (!targetPath.startsWith('brain/')) targetPath = `brain/${targetPath.replace(/^\/+/, '')}`;
    const proposedBody = String(parsed.proposed_body || '').trim();
    if (!proposedBody) return res.status(502).json({ error: 'empty_proposed_body' });

    const reason = String(parsed.summary || `Proposed from Voice insight "${title}" (${evidence.length} mentions)`).slice(0, 380);
    const contradicts = typeof parsed.contradicts === 'string' && parsed.contradicts.trim() ? parsed.contradicts.trim().slice(0, 240) : null;

    const actor = { kind: 'user', userId: req.internalUserId ?? null, role: req.workspaceRole ?? 'admin' };
    const result = await gtmBrain.propose(
      supabase,
      workspaceId,
      {
        path: targetPath,
        replace: proposedBody,
        evidence: {
          note: `Promoted from Voice insight "${title}" (${evidence.length} mentions)`,
          quotes: evidence.slice(0, 5).map((e) => ({
            text: String(e.quote || e.title || '').slice(0, 240),
            speaker: e.contactName || null,
            date: e.date || null,
          })),
        },
      },
      actor,
      {
        origin: 'agent',
        reason,
        requireEvidence: false,
        match: false,
        ...bOpts,
        extraFields: {
          voice_theme_id: themeId,
          voice_theme_title: title,
          voice_evidence_count: evidence.length,
          contradicts,
        },
      },
    );

    if (result?.skipped) {
      return res.json({ ok: true, skipped: result.skipped, path: targetPath, summary: reason });
    }

    const proposal = result?.proposal;
    return res.json({
      ok: true,
      proposalId: proposal?.id ?? null,
      path: proposal?.path ?? targetPath,
      kind: proposal?.kind ?? (parsed.action === 'create_new' ? 'new' : 'update'),
      action: parsed.action || 'update_existing',
      summary: reason,
      contradicts,
      merged: Boolean(result?.merged),
      brainSync: {
        status: 'proposed',
        path: proposal?.path ?? targetPath,
        proposalId: proposal?.id ?? null,
        syncedAt: new Date().toISOString(),
        syncedEvidenceCount: evidence.length,
        newMentions: 0,
        contradicts,
      },
    });
  } catch (err) {
    console.error('[POST /api/voice/themes/:id/propose-brain]', err);
    return res.status(500).json({ error: err?.message || 'propose_brain_failed' });
  }
});

// ── Step 2: Third-party Account Mentions ("said ABOUT an account", not WITH them) ──
// Extracts clearly named companies mentioned in internal calls/emails with second_hand provenance
// so agents & humans can query "who are potential design partners?" or "which clients have churn
// risk?" without polluting Customer Voice ARR or buyer-evidence themes.

function cleanMentionKey(name) {
  return String(name ?? '').trim().toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

const MENTION_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// GET /api/voice/mentions — list saved third-party account mentions (epistemic_class: second_hand)
voiceRouter.get('/mentions', verifySupabaseAuth, async (req, res) => {
  const workspaceId = wsFrom(req);
  if (!workspaceId) return res.status(400).json({ error: 'workspaceId_required' });
  try {
    const supabase = getSupabaseClient();
    const book = await requestBook(supabase, workspaceId, req);
    const filterEntityId = String(req.query.entityId || '').trim() || null;
    if (filterEntityId && !MENTION_UUID_RE.test(filterEntityId)) {
      return res.json({ mentions: [], live: true });
    }
    let q = supabase
      .from('claims')
      .select('id, entity_id, property, value, epistemic_class, valid_from, computed_at')
      .eq('workspace_id', workspaceId)
      .eq('property', 'third_party_mention')
      .is('invalid_at', null)
      .order('computed_at', { ascending: false })
      .limit(100);
    if (filterEntityId) q = q.eq('entity_id', filterEntityId);
    const { data: rows, error } = await q;
    if (error) return res.status(500).json({ error: error.message });

    const visibleRows = (rows ?? []).filter((r) => !r.entity_id || inBook(book, r.entity_id));
    const entIds = [...new Set(visibleRows.map((r) => r.entity_id).filter(Boolean))];
    const labels = entIds.length ? await labelEntities(supabase, workspaceId, entIds).catch(() => new Map()) : new Map();

    const mentions = visibleRows.map((r) => {
      const lbl = r.entity_id ? labels.get(r.entity_id) : null;
      return formatMentionClaim(r, { entityLabel: lbl });
    });

    return res.json({ mentions, live: true });
  } catch (err) {
    console.error('[GET /api/voice/mentions]', err);
    return res.status(500).json({ error: 'internal_error' });
  }
});

// POST /api/voice/mentions/scan — scan internal calls & summaries for third-party account mentions
voiceRouter.post('/mentions/scan', verifySupabaseAuth, async (req, res) => {
  const workspaceId = wsFrom(req);
  if (!workspaceId) return res.status(400).json({ error: 'workspaceId_required' });
  try {
    const supabase = getSupabaseClient();
    const [
      { data: obsRecent },
      { data: obsWispr },
      { data: wsRes },
      { data: existingAccounts },
      { data: existingPeople },
      { data: existingMentions },
      { data: parkedOrArchived },
      teamMemberNames,
    ] = await Promise.all([
      supabase
        .from('observations')
        .select('id, source, source_ref, value, raw, observed_at')
        .eq('workspace_id', workspaceId)
        .like('property', 'interaction.%')
        .order('observed_at', { ascending: false })
        .limit(25),
      supabase
        .from('observations')
        .select('id, source, source_ref, value, raw, observed_at')
        .eq('workspace_id', workspaceId)
        .eq('source', 'wispr')
        .like('property', 'interaction.%')
        .order('observed_at', { ascending: false })
        .limit(15),
      supabase.from('workspaces').select('name, website').eq('id', workspaceId).maybeSingle(),
      supabase
        .from('entity_list_rows')
        .select('entity_id, name, domain')
        .eq('workspace_id', workspaceId)
        .eq('kind', 'account')
        .limit(300),
      supabase
        .from('entity_list_rows')
        .select('entity_id, name, email')
        .eq('workspace_id', workspaceId)
        .eq('kind', 'person')
        .limit(300),
      supabase
        .from('claims')
        .select('id, entity_id, value')
        .eq('workspace_id', workspaceId)
        .eq('property', 'third_party_mention')
        .is('invalid_at', null)
        .limit(300),
      supabase
        .from('entities')
        .select('id, type, status')
        .eq('workspace_id', workspaceId)
        .in('type', ['company', 'person'])
        .in('status', ['parked', 'archived'])
        .limit(500),
      getWorkspaceMemberNames(supabase, workspaceId).catch(() => []),
    ]);
    const obsMap = new Map();
    for (const o of [...(obsWispr ?? []), ...(obsRecent ?? [])]) {
      const k = o.source_ref || o.id;
      const prev = obsMap.get(k);
      if (!prev || JSON.stringify(o.raw || {}).length > JSON.stringify(prev.raw || {}).length) {
        obsMap.set(k, o);
      }
    }
    const obs = [...obsMap.values()];

    const ownName = String(wsRes?.name || '').trim().toLowerCase();
    const ownDom = String(wsRes?.website || '').trim().toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').split('/')[0];
    const teamKeys = new Set((teamMemberNames ?? []).map((n) => normalizeMentionKey(n)).filter(Boolean));

    const seenKeys = new Set(
      (existingMentions ?? []).map((r) => {
        const m = r.value?.metadata || {};
        const eType = m.entity_type === 'person' ? 'person' : 'company';
        const nm = eType === 'person' ? (m.person_name || r.value?.label) : (m.company_name || r.value?.label);
        return `${eType}|${normalizeMentionKey(nm)}|${String(m.source_ref || '')}`;
      }),
    );

    const accountsByKey = new Map();
    for (const a of existingAccounts ?? []) {
      if (a.name) accountsByKey.set(normalizeMentionKey(a.name), a);
      if (a.domain) {
        accountsByKey.set(normalizeMentionKey(a.domain), a);
        const base = a.domain.split('.')[0];
        if (base && base.length >= 3) accountsByKey.set(normalizeMentionKey(base), a);
      }
    }

    const peopleByKey = new Map();
    for (const p of existingPeople ?? []) {
      if (p.name) peopleByKey.set(normalizeMentionKey(p.name), p);
      if (p.email) peopleByKey.set(String(p.email).trim().toLowerCase(), p);
    }

    const archivedIds = new Set((parkedOrArchived ?? []).filter((e) => e.status === 'archived').map((e) => e.id));
    const dismissedKeys = new Set();
    // Reuse existing parked stubs so repeat scans don't duplicate them,
    // and remember dismissed (archived) entities so they never re-surface.
    for (const m of existingMentions ?? []) {
      const meta = m.value?.metadata || {};
      const eType = meta.entity_type === 'person' ? 'person' : 'company';
      const rawName = eType === 'person' ? (meta.person_name || m.value?.label) : (meta.company_name || m.value?.label);
      const mKey = normalizeMentionKey(rawName);
      if (!mKey || !m.entity_id) continue;
      if (archivedIds.has(m.entity_id)) {
        dismissedKeys.add(`${eType}|${mKey}`);
        continue;
      }
      if (eType === 'person') {
        if (!peopleByKey.has(mKey)) {
          peopleByKey.set(mKey, {
            entity_id: m.entity_id,
            name: rawName || null,
            email: meta.person_email || null,
          });
        }
      } else if (!accountsByKey.has(mKey)) {
        accountsByKey.set(mKey, {
          entity_id: m.entity_id,
          name: rawName || null,
          domain: meta.company_domain || null,
        });
      }
    }

    const docs = obs
      .map((o) => {
        const norm = normalizeObservation(o);
        const fullText = extractObservationText(o, norm);
        return fullText.length > 30
          ? {
              id: o.id,
              source: o.source || 'wispr',
              sourceRef: o.source_ref || `obs:${o.id}`,
              date: o.observed_at || new Date().toISOString(),
              fullText,
            }
          : null;
      })
      .filter(Boolean)
      .slice(0, 15);

    if (!docs.length) return res.json({ ok: true, created: 0, rejected: 0, mentions: [] });

    // Chunk long transcripts into overlapping windows so mentions deep in a call are never truncated.
    const docByRef = new Map(docs.map((d) => [d.sourceRef, d]));
    const windows = [];
    for (const d of docs) {
      const chunks = chunkTranscript(d.fullText, { chunkSize: 6000, overlap: 400, maxChunks: 6 });
      chunks.forEach((chunk, idx) => {
        windows.push({ ...d, chunkIdx: idx, totalChunks: chunks.length, text: chunk });
      });
    }

    const batches = [];
    for (let i = 0; i < windows.length; i += 4) batches.push(windows.slice(i, i + 4));

    const items = [];
    for (const batch of batches.slice(0, 8)) {
      const corpus = batch
        .map((d, i) => `[DOC ${i + 1}] source_ref=${d.sourceRef} chunk=${d.chunkIdx + 1}/${d.totalChunks} date=${d.date.slice(0, 10)}\n${d.text}`)
        .join('\n\n---\n\n');

      const prompt = buildMentionExtractionPrompt({ corpus, ownName, ownDom });

      const msg = await createMessage({
        meter: { workspaceId },
        feature: 'voice_third_party_mentions',
        tier: 'extraction',
        model: pipelineModel(),
        max_tokens: 2200,
        messages: [{ role: 'user', content: prompt }],
      });
      const raw = messageText(msg) || '';
      const match = raw.match(/\{[\s\S]*\}/);
      const parsed = match ? JSON.parse(match[0]) : { mentions: [] };
      if (Array.isArray(parsed?.mentions)) items.push(...parsed.mentions);
    }

    let created = 0;
    let companiesCreated = 0;
    let peopleCreated = 0;
    let rejected = 0;
    const inserted = [];
    for (const item of items.slice(0, 40)) {
      const entityType = item?.entity_type === 'person' ? 'person' : 'company';
      const name = entityType === 'person'
        ? String(item?.person_name || item?.name || '').trim()
        : String(item?.company_name || item?.name || '').trim();
      const key = normalizeMentionKey(name);
      if (!key) continue;
      if (entityType === 'company' && key === normalizeMentionKey(ownName)) continue;
      if (entityType === 'person' && teamKeys.has(key)) continue;
      if (dismissedKeys.has(`${entityType}|${key}`)) continue;

      const srcRef = String(item?.source_ref || '').trim();
      const doc = docByRef.get(srcRef);
      if (!doc) {
        rejected++;
        continue;
      }
      const grounded = verifyEntityMentionGrounded(item, doc.fullText);
      if (!grounded.ok) {
        rejected++;
        continue;
      }
      const dedupeKey = `${entityType}|${key}|${doc.sourceRef}`;
      if (seenKeys.has(dedupeKey)) continue;
      seenKeys.add(dedupeKey);

      const mentionKind = normalizeMentionKind(item?.mention_kind);
      const validFrom = item?.date ? new Date(item.date).toISOString() : doc.date;
      const normDomain = entityType === 'company' ? normalizeMentionDomain(item?.company_domain) : null;
      const normEmail = entityType === 'person' ? normalizeMentionEmail(item?.person_email) : null;
      const personTitle = entityType === 'person' && item?.person_title ? String(item.person_title).trim() : null;
      const companyName = item?.company_name ? String(item.company_name).trim() : (entityType === 'company' ? name : null);

      let matched = entityType === 'person'
        ? (peopleByKey.get(key) || (normEmail ? peopleByKey.get(normEmail) : null) || null)
        : (accountsByKey.get(key) || (normDomain ? accountsByKey.get(normalizeMentionKey(normDomain)) : null) || null);

      // When a clearly named external company or person doesn't exist yet, create a lightweight
      // parked 'mentioned' stub entity so it lands in Proposed triage without polluting active lists.
      let entityId = matched?.entity_id ?? null;
      let createdStub = false;
      if (!entityId) {
        const { data: stubEnt } = await Promise.resolve(
          supabase
            .from('entities')
            .insert({ workspace_id: workspaceId, type: entityType, status: 'parked' })
            .select('id')
            .single(),
        ).catch(() => ({ data: null }));
        if (stubEnt?.id) {
          entityId = stubEnt.id;
          createdStub = true;
          const nowIso = new Date().toISOString();
          const stubClaims = [
            {
              workspace_id: workspaceId,
              entity_id: entityId,
              property: 'name',
              epistemic_class: 'second_hand',
              freshness: 'fresh',
              valid_from: nowIso,
              value: name,
            },
            {
              workspace_id: workspaceId,
              entity_id: entityId,
              property: 'lifecycle_stage',
              epistemic_class: 'second_hand',
              freshness: 'fresh',
              valid_from: nowIso,
              value: { value: 'mentioned', source: 'mention', about_not_with: true },
            },
          ];
          if (entityType === 'company') {
            matched = { entity_id: entityId, name, domain: normDomain };
            accountsByKey.set(key, matched);
            if (normDomain) {
              stubClaims.push({
                workspace_id: workspaceId,
                entity_id: entityId,
                property: 'domain',
                epistemic_class: 'second_hand',
                freshness: 'fresh',
                valid_from: nowIso,
                value: normDomain,
              });
            }
          } else {
            matched = { entity_id: entityId, name, email: normEmail };
            peopleByKey.set(key, matched);
            const parts = name.split(/\s+/);
            stubClaims.push({
              workspace_id: workspaceId,
              entity_id: entityId,
              property: 'first_name',
              epistemic_class: 'second_hand',
              freshness: 'fresh',
              valid_from: nowIso,
              value: parts[0] || name,
            });
            if (parts.length > 1) {
              stubClaims.push({
                workspace_id: workspaceId,
                entity_id: entityId,
                property: 'last_name',
                epistemic_class: 'second_hand',
                freshness: 'fresh',
                valid_from: nowIso,
                value: parts.slice(1).join(' '),
              });
            }
            if (normEmail) {
              stubClaims.push({
                workspace_id: workspaceId,
                entity_id: entityId,
                property: 'email',
                epistemic_class: 'second_hand',
                freshness: 'fresh',
                valid_from: nowIso,
                value: normEmail,
              });
            }
            if (personTitle) {
              stubClaims.push({
                workspace_id: workspaceId,
                entity_id: entityId,
                property: 'job_title',
                epistemic_class: 'second_hand',
                freshness: 'fresh',
                valid_from: nowIso,
                value: personTitle,
              });
            }
            if (companyName) {
              stubClaims.push({
                workspace_id: workspaceId,
                entity_id: entityId,
                property: 'company_name',
                epistemic_class: 'second_hand',
                freshness: 'fresh',
                valid_from: nowIso,
                value: companyName,
              });
            }
          }
          await Promise.resolve(supabase.from('claims').insert(stubClaims)).catch(() => null);
        }
      }

      const { data: row, error: insErr } = await supabase
        .from('claims')
        .insert({
          workspace_id: workspaceId,
          entity_id: entityId,
          property: 'third_party_mention',
          epistemic_class: 'second_hand',
          freshness: 'fresh',
          valid_from: Number.isNaN(Date.parse(validFrom)) ? new Date().toISOString() : validFrom,
          value: {
            label: name,
            content: String(item?.summary || '').trim(),
            metadata: {
              entity_type: entityType,
              company_name: companyName,
              company_domain: normDomain || (entityType === 'company' ? matched?.domain : null) || null,
              person_name: entityType === 'person' ? name : null,
              person_email: normEmail || (entityType === 'person' ? matched?.email : null) || null,
              person_title: personTitle,
              mention_kind: mentionKind,
              mentioned_by: String(item?.mentioned_by || 'Team'),
              quote: String(item?.quote || '').trim(),
              source: doc.source,
              source_ref: srcRef || doc.sourceRef,
              trust: 'second_hand',
              about_not_with: true,
              stub_entity: createdStub,
            },
          },
        })
        .select('id')
        .single();
      if (!insErr && row) {
        created++;
        if (entityType === 'person') peopleCreated++;
        else companiesCreated++;
        inserted.push({
          id: row.id,
          entityId,
          entityType,
          name,
          companyName,
          mentionKind,
          linkedAccount: Boolean(matched && !createdStub),
          createdStub,
        });
      }
    }

    return res.json({
      ok: true,
      created,
      companiesCreated,
      peopleCreated,
      rejected,
      scannedDocs: docs.length,
      scannedWindows: windows.length,
      mentions: inserted,
    });
  } catch (err) {
    console.error('[POST /api/voice/mentions/scan]', err);
    return res.status(500).json({ error: err?.message || 'mentions_scan_failed' });
  }
});

// POST /api/voice/themes/:id/share-slack — post a Voice insight brief directly to a Slack channel or DM
voiceRouter.post('/themes/:id/share-slack', verifySupabaseAuth, async (req, res) => {
  const workspaceId = wsFrom(req);
  if (!workspaceId) return res.status(400).json({ error: 'workspaceId_required' });
  const channelId = String(req.body?.channelId || '').trim() || null;
  const userId = String(req.body?.userId || '').trim() || null;
  const note = String(req.body?.note || '').trim();
  const title = String(req.body?.title || '').trim();
  const summary = String(req.body?.summary || '').trim();
  const category = String(req.body?.category || 'feedback').trim();
  const evidence = Array.isArray(req.body?.evidence) ? req.body.evidence.slice(0, 5) : [];
  if (!channelId && !userId) return res.status(400).json({ error: 'channel_or_user_required' });
  if (!title) return res.status(400).json({ error: 'title_required' });

  const appUrl = (process.env.APP_URL || 'https://app.useroothq.com').replace(/\/$/, '');
  const lines = [
    `*${title}* (${category.replace(/_/g, ' ')})`,
    note ? `\n>${note}` : '',
    summary ? `\n${summary}` : '',
    evidence.length ? `\n*Top evidence (${evidence.length}):*` : '',
    ...evidence.map((e) => `• "${String(e.quote || e.title || '').slice(0, 200)}" — _${e.contactName || 'Contact'}${e.date ? ` · ${e.date}` : ''}_`),
    `\n<${appUrl}/voice|Open in Root Voice>`,
  ].filter(Boolean);

  try {
    const out = await postAutomationSlack({
      supabase: getSupabaseClient(),
      workspaceId,
      channelId,
      userId,
      text: lines.join('\n'),
    });
    return res.status(out.ok ? 200 : 409).json(out);
  } catch (err) {
    console.error('[POST /api/voice/themes/:id/share-slack]', err);
    return res.status(500).json({ error: err?.message || 'slack_share_failed' });
  }
});

// POST /api/voice/themes/:id/create-report — generate an LLM report from a Voice insight and save it to Documents
voiceRouter.post('/themes/:id/create-report', verifySupabaseAuth, async (req, res) => {
  const workspaceId = wsFrom(req);
  if (!workspaceId) return res.status(400).json({ error: 'workspaceId_required' });
  const title = String(req.body?.title || '').trim();
  const summary = String(req.body?.summary || '').trim();
  const category = String(req.body?.category || 'feedback').trim();
  const evidence = Array.isArray(req.body?.evidence) ? req.body.evidence.slice(0, 25) : [];
  if (!title) return res.status(400).json({ error: 'title_required' });

  try {
    const evidenceBlock = evidence
      .map(
        (e, i) =>
          `${i + 1}. [${e.date || 'Recent'} · ${e.sourceLabel || 'Call'} · ${e.contactName || 'Contact'}${e.companyName ? ` (${e.companyName})` : ''}] "${String(e.quote || e.title || '').slice(0, 360)}"`,
      )
      .join('\n');

    const prompt = [
      `You are Root's revenue intelligence writer. Turn this Voice insight and its verified quotes into a crisp, executive report for leadership.`,
      `Return ONLY valid JSON with this exact shape (no markdown fences):`,
      `{"headline":"1-sentence takeaway","sections":[{"label":"Executive Summary","body":"concise markdown paragraph"},{"label":"Key Evidence & Quotes","body":"bullet list citing speakers and dates verbatim"},{"label":"Patterns & Implications","body":"what this means for product, positioning, or GTM"},{"label":"Recommended Next Steps","body":"3 concrete numbered actions with owners/scope"}]}`,
      ``,
      `Insight: ${title}`,
      `Category: ${category.replace(/_/g, ' ')}`,
      summary ? `Context: ${summary}` : '',
      `Verified evidence (${evidence.length}):`,
      evidenceBlock || '(none provided)',
    ]
      .filter(Boolean)
      .join('\n');

    const msg = await createMessage({
      meter: { workspaceId },
      feature: 'voice_create_report',
      tier: 'writing',
      model: writingModel(),
      max_tokens: 2800,
      messages: [{ role: 'user', content: prompt }],
    });
    const raw = messageText(msg) || '';
    const match = raw.match(/\{[\s\S]*\}/);
    const parsed = match ? JSON.parse(match[0]) : null;
    const headline = String(parsed?.headline || summary || title).trim().slice(0, 280);
    const sections = Array.isArray(parsed?.sections) && parsed.sections.length
      ? parsed.sections.map((s) => ({ label: String(s?.label || 'Summary').trim(), body: String(s?.body || '').trim() })).filter((s) => s.body)
      : [
          { label: 'Executive Summary', body: summary || `Summary report for ${title}.` },
          { label: 'Evidence', body: evidenceBlock || 'No verbatim quotes attached.' },
        ];

    const supabase = getSupabaseClient();
    const doc = await writeDocument(supabase, workspaceId, {
      kind: 'report',
      title: `${title} — Report`,
      headline,
      sections,
      authorUserId: req.internalUserId ?? null,
      visibility: 'workspace',
      skill: 'voice_report',
      writtenBy: 'agent',
      supersede: false,
    });

    const reportEntry = {
      id: doc.id,
      title: doc.title,
      url: `/documents/${doc.id}`,
      createdAt: new Date().toISOString(),
    };
    let reports = [reportEntry];
    const themeId = String(req.params.id || '').trim();
    if (themeId) {
      const { table, row } = await loadThemeStateRow(supabase, workspaceId, themeId, 'id, reports');
      if (table && row) {
        const existingReports = Array.isArray(row.reports) ? row.reports : [];
        reports = [reportEntry, ...existingReports.filter((r) => r?.id !== doc.id)].slice(0, 10);
        try {
          await supabase
            .from(table)
            .update({ reports, updated_at: new Date().toISOString() })
            .eq('workspace_id', workspaceId)
            .eq('id', themeId);
        } catch { /* non-fatal: document is already saved */ }
      }
    }

    return res.json({
      ok: true,
      id: doc.id,
      title: doc.title,
      headline: doc.headline,
      bodyMd: doc.body_md,
      url: `/documents/${doc.id}`,
      reports,
    });
  } catch (err) {
    console.error('[POST /api/voice/themes/:id/create-report]', err);
    return res.status(500).json({ error: err?.message || 'create_report_failed' });
  }
});

// ── Buzz integration (workspace-scoped webhook/API configured in Settings → Connections) ──

async function findBuzzProviderId(supabase) {
  const { data: existing } = await supabase
    .from('workflow_providers')
    .select('id')
    .eq('name', 'buzz')
    .limit(1)
    .maybeSingle();
  if (existing?.id) return existing.id;
  const { data: created } = await Promise.resolve(
    supabase
      .from('workflow_providers')
      .insert({ name: 'buzz', display_name: 'Buzz', category: 'messaging', auth_type: 'api_key' })
      .select('id')
      .single(),
  ).catch(() => ({ data: null }));
  return created?.id ?? null;
}

async function loadBuzzConfig(supabase, workspaceId) {
  const providerId = await findBuzzProviderId(supabase);
  if (!providerId) return null;
  const { data: conn } = await supabase
    .from('workflow_provider_connections')
    .select('id, encrypted_credentials, is_verified')
    .eq('workspace_id', workspaceId)
    .eq('provider_id', providerId)
    .limit(1)
    .maybeSingle();
  if (!conn?.encrypted_credentials) return null;
  try {
    const raw = decrypt(conn.encrypted_credentials);
    const parsed = JSON.parse(raw);
    return {
      connectionId: conn.id,
      providerId,
      webhookUrl: String(parsed?.webhookUrl || '').trim() || null,
      apiToken: String(parsed?.apiToken || '').trim() || null,
      defaultChannel: String(parsed?.defaultChannel || '').trim() || null,
    };
  } catch {
    return null;
  }
}

// GET /api/voice/buzz — return non-secret Buzz connection state
voiceRouter.get('/buzz', verifySupabaseAuth, async (req, res) => {
  const workspaceId = wsFrom(req);
  if (!workspaceId) return res.status(400).json({ error: 'workspaceId_required' });
  try {
    const cfg = await loadBuzzConfig(getSupabaseClient(), workspaceId);
    if (!cfg?.webhookUrl) {
      return res.json({ connected: false, webhookUrl: null, defaultChannel: null, hasToken: false });
    }
    return res.json({
      connected: true,
      webhookUrl: cfg.webhookUrl,
      defaultChannel: cfg.defaultChannel,
      hasToken: Boolean(cfg.apiToken),
    });
  } catch (err) {
    console.error('[GET /api/voice/buzz]', err);
    return res.status(500).json({ error: 'internal_error' });
  }
});

// PUT /api/voice/buzz — save or update workspace Buzz webhook config (encrypted at rest)
voiceRouter.put('/buzz', verifySupabaseAuth, async (req, res) => {
  const workspaceId = wsFrom(req);
  if (!workspaceId) return res.status(400).json({ error: 'workspaceId_required' });
  const webhookUrl = String(req.body?.webhookUrl || '').trim();
  const defaultChannel = String(req.body?.defaultChannel || '').trim() || null;
  const incomingToken = typeof req.body?.apiToken === 'string' ? req.body.apiToken.trim() : null;
  if (!/^https?:\/\/\S+$/i.test(webhookUrl)) {
    return res.status(400).json({ error: 'valid_webhook_url_required' });
  }
  try {
    const supabase = getSupabaseClient();
    const providerId = await findBuzzProviderId(supabase);
    if (!providerId) return res.status(500).json({ error: 'buzz_provider_unavailable' });

    const existing = await loadBuzzConfig(supabase, workspaceId);
    const apiToken = incomingToken === '' ? existing?.apiToken ?? null : incomingToken ?? existing?.apiToken ?? null;
    const encryptedCredentials = encrypt(JSON.stringify({ webhookUrl, apiToken, defaultChannel }));

    if (existing?.connectionId) {
      const { error } = await supabase
        .from('workflow_provider_connections')
        .update({
          encrypted_credentials: encryptedCredentials,
          is_verified: true,
          updated_at: new Date().toISOString(),
        })
        .eq('id', existing.connectionId)
        .eq('workspace_id', workspaceId);
      if (error) return res.status(500).json({ error: error.message });
    } else {
      const { error } = await supabase.from('workflow_provider_connections').insert({
        workspace_id: workspaceId,
        provider_id: providerId,
        owner_user_id: req.internalUserId ?? null,
        encrypted_credentials: encryptedCredentials,
        is_verified: true,
      });
      if (error) return res.status(500).json({ error: error.message });
    }

    return res.json({
      ok: true,
      connected: true,
      webhookUrl,
      defaultChannel,
      hasToken: Boolean(apiToken),
    });
  } catch (err) {
    console.error('[PUT /api/voice/buzz]', err);
    return res.status(500).json({ error: err?.message || 'buzz_save_failed' });
  }
});

// DELETE /api/voice/buzz — disconnect Buzz webhook config
voiceRouter.delete('/buzz', verifySupabaseAuth, async (req, res) => {
  const workspaceId = wsFrom(req);
  if (!workspaceId) return res.status(400).json({ error: 'workspaceId_required' });
  try {
    const supabase = getSupabaseClient();
    const providerId = await findBuzzProviderId(supabase);
    if (providerId) {
      await supabase
        .from('workflow_provider_connections')
        .delete()
        .eq('workspace_id', workspaceId)
        .eq('provider_id', providerId);
    }
    return res.json({ ok: true, connected: false });
  } catch (err) {
    console.error('[DELETE /api/voice/buzz]', err);
    return res.status(500).json({ error: 'internal_error' });
  }
});

// POST /api/voice/themes/:id/share-buzz — post a Voice insight brief to the connected Buzz webhook
voiceRouter.post('/themes/:id/share-buzz', verifySupabaseAuth, async (req, res) => {
  const workspaceId = wsFrom(req);
  if (!workspaceId) return res.status(400).json({ error: 'workspaceId_required' });
  const title = String(req.body?.title || '').trim();
  const summary = String(req.body?.summary || '').trim();
  const category = String(req.body?.category || 'feedback').trim();
  const note = String(req.body?.note || '').trim();
  const channel = String(req.body?.channel || '').trim() || null;
  const evidence = Array.isArray(req.body?.evidence) ? req.body.evidence.slice(0, 5) : [];
  if (!title) return res.status(400).json({ error: 'title_required' });

  try {
    const cfg = await loadBuzzConfig(getSupabaseClient(), workspaceId);
    if (!cfg?.webhookUrl) {
      return res.status(409).json({ ok: false, reason: 'buzz_not_connected' });
    }
    const appUrl = (process.env.APP_URL || 'https://app.useroothq.com').replace(/\/$/, '');
    const targetChannel = channel || cfg.defaultChannel || undefined;
    const text = [
      `**${title}** (${category.replace(/_/g, ' ')})`,
      note ? `> ${note}` : '',
      summary,
      ...evidence.map((e) => `- "${String(e.quote || e.title || '').slice(0, 200)}" — ${e.contactName || 'Contact'}${e.date ? ` (${e.date})` : ''}`),
      `Open in Root: ${appUrl}/voice`,
    ]
      .filter(Boolean)
      .join('\n');

    const headers = { 'content-type': 'application/json' };
    if (cfg.apiToken) headers.authorization = `Bearer ${cfg.apiToken}`;

    const resp = await fetch(cfg.webhookUrl, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        channel: targetChannel,
        title,
        category,
        summary,
        note: note || undefined,
        text,
        url: `${appUrl}/voice`,
        evidence: evidence.map((e) => ({
          quote: String(e.quote || e.title || '').slice(0, 240),
          contactName: e.contactName || null,
          date: e.date || null,
        })),
      }),
    });
    if (!resp.ok) {
      return res.status(502).json({ ok: false, reason: `buzz_http_${resp.status}` });
    }
    return res.json({ ok: true, channel: targetChannel || null });
  } catch (err) {
    console.error('[POST /api/voice/themes/:id/share-buzz]', err);
    return res.status(500).json({ ok: false, reason: err?.message || 'buzz_share_failed' });
  }
});
