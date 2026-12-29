// /v2/voice — Public Voice of Customer API (themes, facts with quote provenance, graph, mentions).
//
// Reads share the exact same book-scoped loader as /api/voice/themes (loadVoiceThemesData) and
// /v2/accounts/mentions (loadWorkspaceMentions), normalized to /v2 snake_case. Every read applies
// requestBook(supabase, req.workspaceId, req); PATCH /themes/:id verifies write capability and
// book visibility before updating persisted triage state.
//
//   GET   /v2/voice/themes       ?category=&status=&brain_id=&q=&limit=
//   GET   /v2/voice/themes/:id
//   PATCH /v2/voice/themes/:id   { status?, priority?, assignee_user_id? }
//   GET   /v2/voice/facts        ?category=&theme_id=&sentiment=&confirmed=&is_internal=&q=&limit=
//   GET   /v2/voice/graph
//   GET   /v2/voice/mentions     ?entity_id=&category=&entity_type=&status=&q=&limit=

import { Router } from 'express';
import { getSupabaseClient } from '@useroothq/core';
import { requestBook } from '../../lib/visibility.mjs';
import {
  loadThemeStateRow,
  loadVoiceThemesData,
  VALID_THEME_PRIORITIES,
  VALID_THEME_STATUSES,
} from '../api/voice.mjs';
import { loadWorkspaceMentions } from './accounts.mjs';

const str = (v) => (typeof v === 'string' && v.trim() ? v.trim() : null);

function parseBoolParam(v) {
  if (v == null || v === '') return null;
  const s = String(v).trim().toLowerCase();
  if (s === 'true' || s === '1') return true;
  if (s === 'false' || s === '0') return false;
  return undefined;
}

export function shapeEvidenceV2(e, theme = null) {
  return {
    id: e.id,
    theme_id: e.themeId ?? theme?.id ?? null,
    ...(theme ? { theme_title: theme.title, theme_category: theme.category } : {}),
    claim_id: e.claimId ?? null,
    title: e.title ?? '',
    quote: e.quote ?? '',
    confirmed: Boolean(e.confirmed),
    confirmed_by: e.confirmedBy ?? null,
    confirmed_at: e.confirmedAt ?? null,
    is_internal: Boolean(e.isInternal),
    sentiment: e.sentiment ?? 'neutral',
    severity: e.severity ?? null,
    category: e.voiceCategory ?? e.categoryTag ?? null,
    category_label: e.categoryTag ?? null,
    source: e.source ?? null,
    source_label: e.sourceLabel ?? null,
    source_system: e.sourceSystem ?? e.sourceLabel ?? null,
    source_title: e.sourceTitle ?? null,
    source_ref: e.sourceRef ?? null,
    contact_id: e.contactId ?? null,
    contact_name: e.contactName ?? null,
    contact_email: e.contactEmail || null,
    contact_role: e.contactRole ?? null,
    company_id: e.companyId ?? null,
    company_name: e.companyName ?? null,
    company_domain: e.companyDomain ?? null,
    arr: Number(e.arr ?? 0),
    stage: e.stage || null,
    plan: e.plan || null,
    region: e.region || null,
    date: e.date ?? null,
    occurred_at: e.saidAt ?? e.occurredAt ?? null,
    epistemic_class: e.epistemicClass ?? null,
    freshness: e.freshness ?? null,
    classified_by: e.classifiedBy ?? null,
    caused_by_ids: Array.isArray(e.causedByIds) ? e.causedByIds : [],
    conflicts: Array.isArray(e.conflicts) ? e.conflicts : [],
  };
}

export function shapeThemeV2(t) {
  return {
    id: t.id,
    slug: t.slug ?? t.id,
    title: t.title,
    summary: t.summary ?? '',
    category: t.category ?? 'feedback',
    status: t.status ?? 'Open',
    priority: t.priority ?? 'Medium',
    assignee: t.assignee ?? 'Unassigned',
    assignee_user_id: t.assigneeUserId ?? null,
    sum_arr: Number(t.sumArr ?? 0),
    company_count: Number(t.contactsCount ?? 0),
    evidence_count: Number(t.evidenceCount ?? (t.evidence?.length ?? 0)),
    sources_count: Number(t.sourcesCount ?? 0),
    trend_pct: Number(t.trendPct ?? 0),
    recent_90: Number(t.recent90 ?? 0),
    prev_90: Number(t.prev90 ?? 0),
    sentiment_split: t.sentimentSplit ?? { positive: 0, neutral: 0, negative: 0 },
    top_companies: Array.isArray(t.topCompanies) ? t.topCompanies : [],
    category_tags: Array.isArray(t.categoryTags) ? t.categoryTags : [],
    topic_tags: Array.isArray(t.topicTags) ? t.topicTags : [],
    brain_id: t.brainId ?? null,
    brain_slug: t.brainSlug ?? null,
    brain_name: t.brainName ?? null,
    brain_scope: t.brainScope ?? 'auto',
    brain_file: t.brainFile ?? null,
    updated_at: t.updatedAt ?? null,
  };
}

export function createVoiceV2Router({
  getClient = getSupabaseClient,
  getBook = requestBook,
  loadThemes = loadVoiceThemesData,
  loadStateRow = loadThemeStateRow,
  loadMentions = loadWorkspaceMentions,
} = {}) {
  const router = Router();

  // GET /v2/voice/themes
  router.get('/themes', async (req, res) => {
    const workspaceId = req.workspaceId;
    if (!workspaceId) return res.status(400).json({ error: 'workspace_required' });
    try {
      const supabase = getClient();
      const book = await getBook(supabase, workspaceId, req);
      const data = await loadThemes(supabase, workspaceId, book);
      if (!data.ok) return res.status(503).json({ error: 'voice_tables_unavailable' });

      const category = str(req.query.category)?.toLowerCase() ?? null;
      const status = str(req.query.status)?.toLowerCase() ?? null;
      const brainFilter = str(req.query.brain_id || req.query.brain)?.toLowerCase() ?? null;
      const q = str(req.query.q)?.toLowerCase() ?? null;
      const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 50));

      const filtered = (data.themes ?? []).filter((t) => {
        if (category && String(t.category ?? '').toLowerCase() !== category) return false;
        if (status && String(t.status ?? '').toLowerCase() !== status) return false;
        if (brainFilter) {
          const idMatch = String(t.brainId ?? '').toLowerCase() === brainFilter;
          const slugMatch = String(t.brainSlug ?? '').toLowerCase() === brainFilter;
          if (!idMatch && !slugMatch) return false;
        }
        if (q) {
          const hay = [
            t.title,
            t.summary,
            ...(t.evidence ?? []).flatMap((e) => [e.quote, e.companyName, e.contactName]),
          ].filter(Boolean).join(' ').toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      });

      return res.json({
        themes: filtered.slice(0, limit).map(shapeThemeV2),
        total: filtered.length,
        source: data.source,
      });
    } catch (err) {
      console.error('[GET /v2/voice/themes]', err);
      return res.status(500).json({ error: 'internal_error' });
    }
  });

  // GET /v2/voice/themes/:id
  router.get('/themes/:id', async (req, res) => {
    const workspaceId = req.workspaceId;
    if (!workspaceId) return res.status(400).json({ error: 'workspace_required' });
    const themeId = str(req.params.id);
    if (!themeId) return res.status(400).json({ error: 'theme_id_required' });
    try {
      const supabase = getClient();
      const book = await getBook(supabase, workspaceId, req);
      const data = await loadThemes(supabase, workspaceId, book);
      if (!data.ok) return res.status(503).json({ error: 'voice_tables_unavailable' });

      const found = (data.themes ?? []).find((t) => t.id === themeId || t.slug === themeId);
      if (!found) return res.status(404).json({ error: 'theme_not_found' });

      const evidence = (found.evidence ?? []).map((e) => shapeEvidenceV2(e));
      const claimIds = new Set(evidence.map((e) => e.claim_id || e.id).filter(Boolean));
      const companyIds = new Set(evidence.map((e) => e.company_id).filter(Boolean));
      const caused_by = (data.links?.causedBy ?? []).filter((l) => claimIds.has(l.from) || claimIds.has(l.to));
      const conflicts = (data.links?.conflicts ?? []).filter((c) => companyIds.has(c.entityId));

      return res.json({
        theme: shapeThemeV2(found),
        evidence,
        links: { caused_by, conflicts },
      });
    } catch (err) {
      console.error('[GET /v2/voice/themes/:id]', err);
      return res.status(500).json({ error: 'internal_error' });
    }
  });

  // PATCH /v2/voice/themes/:id
  router.patch('/themes/:id', async (req, res) => {
    if (req.keyCapability === 'read_only') {
      return res.status(403).json({ error: 'read_only_key' });
    }
    const workspaceId = req.workspaceId;
    if (!workspaceId) return res.status(400).json({ error: 'workspace_required' });
    const themeId = str(req.params.id);
    if (!themeId) return res.status(400).json({ error: 'theme_id_required' });

    const body = req.body ?? {};
    const patch = { updated_at: new Date().toISOString() };
    let hasChange = false;

    if (body.status !== undefined) {
      const s = String(body.status).trim();
      if (!VALID_THEME_STATUSES.has(s)) {
        return res.status(400).json({ error: 'invalid_status', supported: [...VALID_THEME_STATUSES] });
      }
      patch.status = s;
      hasChange = true;
    }
    if (body.priority !== undefined) {
      const p = String(body.priority).trim();
      if (!VALID_THEME_PRIORITIES.has(p)) {
        return res.status(400).json({ error: 'invalid_priority', supported: [...VALID_THEME_PRIORITIES] });
      }
      patch.priority = p;
      hasChange = true;
    }
    const hasAssignee = 'assignee_user_id' in body || 'assigneeUserId' in body;
    if (hasAssignee) {
      const rawUid = 'assignee_user_id' in body ? body.assignee_user_id : body.assigneeUserId;
      patch.assignee_user_id = rawUid ? String(rawUid).trim() : null;
      hasChange = true;
    }
    if (!hasChange) {
      return res.status(400).json({ error: 'no_updates_provided', supported: ['status', 'priority', 'assignee_user_id'] });
    }

    try {
      const supabase = getClient();
      const book = await getBook(supabase, workspaceId, req);
      const { table, row } = await loadStateRow(supabase, workspaceId, themeId, 'id, status, priority, assignee_user_id');
      if (!table || !row) return res.status(404).json({ error: 'theme_not_found' });

      // Enforce book visibility so restricted members cannot mutate out-of-book themes.
      if (book !== null) {
        const data = await loadThemes(supabase, workspaceId, book);
        if (!data.ok) return res.status(503).json({ error: 'voice_tables_unavailable' });
        if (!(data.themes ?? []).some((t) => t.id === themeId)) {
          return res.status(404).json({ error: 'theme_not_found' });
        }
      }

      const { error: uErr } = await supabase.from(table).update(patch).eq('workspace_id', workspaceId).eq('id', themeId);
      if (uErr) throw uErr;

      return res.json({
        ok: true,
        id: themeId,
        ...(patch.status !== undefined ? { status: patch.status } : {}),
        ...(patch.priority !== undefined ? { priority: patch.priority } : {}),
        ...(hasAssignee ? { assignee_user_id: patch.assignee_user_id } : {}),
      });
    } catch (err) {
      console.error('[PATCH /v2/voice/themes/:id]', err);
      return res.status(500).json({ error: 'internal_error' });
    }
  });

  // GET /v2/voice/facts
  router.get('/facts', async (req, res) => {
    const workspaceId = req.workspaceId;
    if (!workspaceId) return res.status(400).json({ error: 'workspace_required' });

    const confirmedParam = parseBoolParam(req.query.confirmed);
    const internalParam = parseBoolParam(req.query.is_internal);
    if (confirmedParam === undefined || internalParam === undefined) {
      return res.status(400).json({ error: 'invalid_boolean_param' });
    }

    try {
      const supabase = getClient();
      const book = await getBook(supabase, workspaceId, req);
      const data = await loadThemes(supabase, workspaceId, book);
      if (!data.ok) return res.status(503).json({ error: 'voice_tables_unavailable' });

      const category = str(req.query.category)?.toLowerCase() ?? null;
      const themeFilter = str(req.query.theme_id) ?? null;
      const sentiment = str(req.query.sentiment)?.toLowerCase() ?? null;
      const q = str(req.query.q)?.toLowerCase() ?? null;
      const limit = Math.min(200, Math.max(1, Number(req.query.limit) || 50));

      const facts = [];
      for (const theme of data.themes ?? []) {
        if (themeFilter && theme.id !== themeFilter) continue;
        for (const ev of theme.evidence ?? []) {
          const item = shapeEvidenceV2(ev, theme);
          if (category && String(item.category ?? theme.category ?? '').toLowerCase() !== category) continue;
          if (sentiment && String(item.sentiment ?? '').toLowerCase() !== sentiment) continue;
          if (confirmedParam !== null && item.confirmed !== confirmedParam) continue;
          if (internalParam !== null && item.is_internal !== internalParam) continue;
          if (q) {
            const hay = [item.title, item.quote, item.company_name, item.contact_name, item.theme_title, item.source_ref]
              .filter(Boolean).join(' ').toLowerCase();
            if (!hay.includes(q)) continue;
          }
          facts.push(item);
        }
      }

      facts.sort((a, b) => String(b.occurred_at ?? '').localeCompare(String(a.occurred_at ?? '')));
      return res.json({ facts: facts.slice(0, limit), total: facts.length });
    } catch (err) {
      console.error('[GET /v2/voice/facts]', err);
      return res.status(500).json({ error: 'internal_error' });
    }
  });

  // GET /v2/voice/graph
  router.get('/graph', async (req, res) => {
    const workspaceId = req.workspaceId;
    if (!workspaceId) return res.status(400).json({ error: 'workspace_required' });
    try {
      const supabase = getClient();
      const book = await getBook(supabase, workspaceId, req);
      const data = await loadThemes(supabase, workspaceId, book);
      if (!data.ok) return res.status(503).json({ error: 'voice_tables_unavailable' });

      const nodes = (data.themes ?? []).map((t) => ({
        id: t.id,
        title: t.title,
        category: t.category ?? 'feedback',
        status: t.status ?? 'Open',
        sum_arr: Number(t.sumArr ?? 0),
        company_count: Number(t.contactsCount ?? 0),
        evidence_count: Number(t.evidenceCount ?? 0),
      }));

      const claimToTheme = new Map();
      const companyToThemes = new Map();
      for (const t of data.themes ?? []) {
        for (const e of t.evidence ?? []) {
          const cid = e.claimId ?? e.id;
          if (cid) claimToTheme.set(cid, t.id);
          if (e.companyId) {
            const set = companyToThemes.get(e.companyId) ?? new Set();
            set.add(t.id);
            companyToThemes.set(e.companyId, set);
          }
        }
      }

      const edges = [];
      for (const l of data.links?.causedBy ?? []) {
        edges.push({
          kind: 'caused_by',
          from: l.from,
          to: l.to,
          from_theme_id: claimToTheme.get(l.from) ?? null,
          to_theme_id: claimToTheme.get(l.to) ?? null,
        });
      }
      for (const cf of data.links?.conflicts ?? []) {
        edges.push({
          kind: 'conflict',
          id: cf.id,
          entity_id: cf.entityId ?? null,
          property: cf.property ?? null,
          status: cf.status ?? 'open',
          theme_ids: [...(companyToThemes.get(cf.entityId) ?? [])],
        });
      }

      return res.json({ nodes, edges });
    } catch (err) {
      console.error('[GET /v2/voice/graph]', err);
      return res.status(500).json({ error: 'internal_error' });
    }
  });

  // GET /v2/voice/mentions
  router.get('/mentions', async (req, res) => {
    const workspaceId = req.workspaceId;
    if (!workspaceId) return res.status(400).json({ error: 'workspace_required' });
    try {
      const supabase = getClient();
      const book = await getBook(supabase, workspaceId, req);
      return res.json(await loadMentions(supabase, workspaceId, book, req.query));
    } catch (err) {
      console.error('[GET /v2/voice/mentions]', err);
      return res.status(500).json({ error: 'internal_error' });
    }
  });

  return router;
}

export const voiceV2Router = createVoiceV2Router();
