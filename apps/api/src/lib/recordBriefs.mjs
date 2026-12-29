// The Brief tab's written briefs for one record, as the viewer may see them, and their rewrite in
// the background when the record's facts have moved past them (GET-1800).
//
// A page load never waits on the model: it gets the stored briefs, plus a "writing" row for each
// brief the facts call for that has not been written yet, and the next load gets the text. The
// rewrite reads the record's full fact set and writes only the briefs whose facts changed (core
// staleBriefs), one record at a time, at most once per record per RETRY_MS.
//
// And a brief does not wait for a page view (GET-1812): when new facts land on an account or a
// person, its brief is rewritten once SETTLE_MS have passed since the last of them, so a call that
// files fifteen facts gives one rewrite, not fifteen (refreshSettledBriefs, every minute). A person's
// new fact also moves their account's brief. Only records on People and Companies get one.
//
// The viewer rule is the topic summaries' rule (intelTopics.mjs): a brief was written from all of
// its facts, so a viewer who may not read every one of them gets its title and question, not its
// text. See packages/core/src/db/recordBriefs.ts for what a brief is.

import {
  loadRecordBriefs, allBriefSpecs, briefFactHash, staleBriefs, writeRecordBrief, topicFacts,
  loadDealCandidates, listClaimLinks, WHERE_IT_STANDS, WORKING_STYLE,
  listNotes, listAccountNotes, listTeamPositions, teamReadContext,
} from '@useroothq/core';
import { createMessage, messageText, writingModel } from './llm.mjs';

const inFlight = new Set();
const lastTry = new Map();            // entityId -> ms of the last rewrite pass
const RETRY_MS = 10 * 60 * 1000;      // one pass per record per ten minutes, whatever the traffic
const MAX_PER_PASS = 8;               // briefs written in one pass; the rest wait for the next

async function ask(prompt, workspaceId) {
  try {
    const msg = await createMessage({
      meter: { workspaceId },
      feature: 'record-brief', tier: 'writing', max_tokens: 2500,
      accept: (t) => String(t ?? '').trim().length > 0,
      messages: [{ role: 'user', content: prompt }],
    });
    return messageText(msg) || null;
  } catch (err) {
    console.warn('[RECORD_BRIEF] model failed:', err.message);
    return null;
  }
}

/**
 * The cause links between these facts (claim_links caused_by, GET-1053) as { from, to }: `from`
 * happened because of `to`. Only links with both ends among the facts given, so a viewer never
 * learns of a fact they may not read. [] on any failure.
 */
export async function factLinksAmong(supabase, workspaceId, notes) {
  const ids = [...new Set((notes ?? []).map((n) => n?.id).filter(Boolean))];
  if (!ids.length) return [];
  const have = new Set(ids);
  const links = await listClaimLinks(supabase, workspaceId, ids).catch(() => []);
  const seen = new Set();
  const out = [];
  for (const l of links) {
    const k = `${l.from_claim_id}>${l.to_claim_id}`;
    if (!have.has(l.from_claim_id) || !have.has(l.to_claim_id) || seen.has(k)) continue;
    seen.add(k);
    out.push({ from: l.from_claim_id, to: l.to_claim_id });
  }
  return out;
}

const personName = (c) => [c.first_name, c.last_name].filter(Boolean).join(' ').trim() || c.email || null;

/**
 * The records a brief may name: the account, its people and its deals. For a person, their
 * account's (so a colleague or the deal they are on can be a chip too). Never throws.
 */
export async function briefEntities(supabase, workspaceId, { companyId = null, personId = null } = {}) {
  try {
    let cid = companyId;
    const out = [];
    if (personId && !cid) {
      const { data: me } = await supabase.from('contacts').select('company_id').eq('workspace_id', workspaceId).eq('id', personId).maybeSingle();
      cid = me?.company_id ?? null;
    }
    if (cid) {
      const { data: co } = await supabase.from('companies').select('id, name, domain').eq('workspace_id', workspaceId).eq('id', cid).maybeSingle();
      if (co?.name) out.push({ id: co.id, kind: 'company', name: co.name, detail: co.domain ?? null, domain: co.domain ?? null });
    }
    const people = cid
      ? (await supabase.from('contacts').select('id, first_name, last_name, email, job_title, photo_url')
        .eq('workspace_id', workspaceId).eq('company_id', cid).limit(40)).data ?? []
      : personId
        ? (await supabase.from('contacts').select('id, first_name, last_name, email, job_title, photo_url')
          .eq('workspace_id', workspaceId).eq('id', personId)).data ?? []
        : [];
    for (const p of people) {
      const name = personName(p);
      if (name) out.push({ id: p.id, kind: 'person', name, detail: p.job_title ?? null, photo_url: p.photo_url ?? null, email: p.email ?? null });
    }
    if (cid) {
      const deals = await loadDealCandidates(supabase, workspaceId, cid).catch(() => []);
      for (const d of deals.slice(0, 12)) {
        if (d.name) out.push({ id: d.dealEntityId, kind: 'deal', name: d.name, detail: d.stage ?? null });
      }
    }
    return out;
  } catch (err) {
    console.warn('[RECORD_BRIEF] entities failed:', err.message);
    return [];
  }
}

/**
 * When a Company or Person has no extracted `note.*` claims yet (e.g. Gmail-only history like
 * Hbrandes), pull recent `interaction.%` observations from the record (and its linked people
 * via entity_list_rows) so its "Where it stands" brief is still generated cleanly.
 */
async function loadInteractionFacts(supabase, workspaceId, entityId, object) {
  try {
    const ids = [entityId];
    if (object === 'company') {
      const { data: people } = await Promise.resolve(
        supabase
          .from('entity_list_rows')
          .select('entity_id')
          .eq('workspace_id', workspaceId)
          .eq('kind', 'person')
          .eq('company_id', entityId)
          .limit(30),
      ).catch(() => ({ data: [] }));
      for (const p of people ?? []) if (p?.entity_id && !ids.includes(p.entity_id)) ids.push(p.entity_id);
    }
    const { data: obs } = await Promise.resolve(
      supabase
        .from('observations')
        .select('id, source, property, value, raw, observed_at')
        .eq('workspace_id', workspaceId)
        .in('entity_id', ids)
        .like('property', 'interaction.%')
        .order('observed_at', { ascending: false })
        .limit(18),
    ).catch(() => ({ data: [] }));
    const out = [];
    for (const o of obs ?? []) {
      const v = o?.value && typeof o.value === 'object' ? o.value : {};
      const r = o?.raw && typeof o.raw === 'object' ? o.raw : {};
      const title = String(v.subject || v.title || r.subject || r.title || '').trim();
      const body = String(v.summary || v.snippet || v.description || r.snippet || r.summary || r.text || '').trim().slice(0, 420);
      const label = String(o.property || '').replace(/^interaction\./, '').replace(/_/g, ' ');
      const text = [title ? `${label}: ${title}` : label, body].filter(Boolean).join(' — ').trim();
      if (text.length < 10) continue;
      out.push({
        id: o.id,
        content: text,
        text,
        intel: true,
        is_active: true,
        category: 'general',
        created_at: o.observed_at || null,
        said_at: o.observed_at || null,
        source: o.source || 'email',
        metadata: { source: o.source || 'email', from_observation: true },
      });
    }
    return out;
  } catch (err) {
    console.warn('[RECORD_BRIEF] interaction fallback failed:', err.message);
    return [];
  }
}

/** Resolve the current relationship of a person or company so briefs use the right framing. */
async function resolveBriefRelationship(supabase, workspaceId, entityId, object) {
  try {
    if (object === 'person') {
      const { data: cr } = await supabase
        .from('contact_relationships')
        .select('group_key, status')
        .eq('workspace_id', workspaceId)
        .eq('contact_id', entityId)
        .maybeSingle();
      if (cr?.group_key && cr.status !== 'ignored') return String(cr.group_key).toLowerCase();
      const { data: c } = await supabase
        .from('contacts')
        .select('company_id, pipeline_stage')
        .eq('workspace_id', workspaceId)
        .eq('id', entityId)
        .maybeSingle();
      if (c?.pipeline_stage === 'closed_won') return 'client';
      if (c?.company_id) {
        const { data: coClaim } = await supabase
          .from('claims')
          .select('value')
          .eq('workspace_id', workspaceId)
          .eq('entity_id', c.company_id)
          .eq('property', 'relationship_group')
          .is('invalid_at', null)
          .maybeSingle();
        const raw = coClaim?.value && typeof coClaim.value === 'object' && 'value' in coClaim.value ? coClaim.value.value : coClaim?.value;
        if (raw) return String(raw).toLowerCase();
      }
      return 'prospect';
    }
    if (object === 'company') {
      const { data: coClaim } = await supabase
        .from('claims')
        .select('value')
        .eq('workspace_id', workspaceId)
        .eq('entity_id', entityId)
        .eq('property', 'relationship_group')
        .is('invalid_at', null)
        .maybeSingle();
      const raw = coClaim?.value && typeof coClaim.value === 'object' && 'value' in coClaim.value ? coClaim.value.value : coClaim?.value;
      if (raw) return String(raw).toLowerCase();
      const { data: edges } = await supabase
        .from('relationships')
        .select('from_entity_id')
        .eq('workspace_id', workspaceId)
        .eq('type', 'works_at')
        .is('valid_to', null)
        .eq('to_entity_id', entityId)
        .limit(20);
      const pids = (edges ?? []).map((e) => e.from_entity_id).filter(Boolean);
      if (pids.length) {
        const { data: crs } = await supabase
          .from('contact_relationships')
          .select('group_key, status')
          .eq('workspace_id', workspaceId)
          .in('contact_id', pids);
        const found = (crs ?? []).find((r) => r?.group_key && r.status !== 'ignored' && r.group_key !== 'teammate');
        if (found?.group_key) return String(found.group_key).toLowerCase();
      }
    }
  } catch (err) {
    console.warn('[RECORD_BRIEF] relationship lookup failed:', err?.message ?? err);
  }
  return 'prospect';
}

function mergeNotesUnique(...lists) {
  const seen = new Set();
  const out = [];
  for (const list of lists) {
    for (const item of list ?? []) {
      if (!item?.id || seen.has(item.id)) continue;
      seen.add(item.id);
      out.push(item);
    }
  }
  return out;
}

/** Write the briefs of one record whose facts or relationship changed. Returns how many were written. */
export async function rewriteRecordBriefs(
  supabase,
  workspaceId,
  entityId,
  { object, name, loadNotes, loadEntities, relationship = null, extraNotes = [], force = false },
) {
  const [notes, rows, resolvedRel] = await Promise.all([
    loadNotes(),
    loadRecordBriefs(supabase, workspaceId, entityId),
    relationship ? Promise.resolve(relationship) : resolveBriefRelationship(supabase, workspaceId, entityId, object),
  ]);
  let facts = topicFacts(mergeNotesUnique(notes, extraNotes));
  // Always blend direct email/meeting interactions when extracted note.* facts are absent or sparse (< 3)
  // so records with real email history (like Hbrandes) are never summarized from a single stray note.
  if (facts.length < 3 && (object === 'company' || object === 'person')) {
    const interactionFacts = await loadInteractionFacts(supabase, workspaceId, entityId, object);
    facts = topicFacts(mergeNotesUnique(facts, interactionFacts));
  }
  const links = await factLinksAmong(supabase, workspaceId, facts);
  const specs = allBriefSpecs({ object, name, facts, entityId, links, relationship: resolvedRel });
  const todo = (force ? specs : staleBriefs(specs, rows, Date.now(), resolvedRel)).slice(0, MAX_PER_PASS);
  if (!todo.length) return 0;
  const entities = await loadEntities();
  let n = 0;
  for (const spec of todo) {
    const r = await writeRecordBrief(supabase, workspaceId, entityId, {
      spec, subject: { object, name }, facts, entities, model: writingModel(),
      relationship: resolvedRel,
      ask: (prompt) => ask(prompt, workspaceId),
    }).catch((err) => { console.warn('[RECORD_BRIEF] save failed:', err.message); return 'failed'; });
    if (r === 'built') n += 1;
  }
  return n;
}

/** Clear retry throttle so an explicit relationship change or manual refresh rewrites the brief immediately. */
export function resetBriefRetry(entityId) {
  if (entityId) lastTry.delete(entityId);
}

/**
 * Bulk-rewrite stale or missing briefs across active Companies and People in a workspace.
 * Runs in bounded concurrency so existing workspaces can bring every brief up to date on demand.
 */
export async function refreshWorkspaceBriefs(supabase, workspaceId, { force = false, limit = 60 } = {}) {
  const [{ data: companies }, { data: people }] = await Promise.all([
    supabase.from('companies').select('id').eq('workspace_id', workspaceId).limit(limit),
    supabase.from('contacts').select('id').eq('workspace_id', workspaceId).limit(limit),
  ]);
  const targets = [
    ...(companies ?? []).map((c) => ({ id: c.id, object: 'company' })),
    ...(people ?? []).map((p) => ({ id: p.id, object: 'person' })),
  ];
  let written = 0;
  let checked = 0;
  for (const t of targets) {
    checked += 1;
    resetBriefRetry(t.id);
    if (inFlight.has(t.id)) continue;
    inFlight.add(t.id);
    try {
      const opts = await briefInputs(supabase, workspaceId, t.id, t.object);
      if (opts) {
        const n = await rewriteRecordBriefs(supabase, workspaceId, t.id, { ...opts, force });
        written += n;
      }
    } catch (err) {
      console.warn(`[RECORD_BRIEF] bulk refresh ${t.object}:${t.id} failed:`, err?.message ?? err);
    } finally {
      inFlight.delete(t.id);
      lastTry.set(t.id, Date.now());
    }
  }
  return { checked, written };
}

function scheduleRewrite(supabase, workspaceId, entityId, opts) {
  if (inFlight.has(entityId)) return;
  if (Date.now() - (lastTry.get(entityId) ?? 0) < RETRY_MS) return;
  inFlight.add(entityId);
  lastTry.set(entityId, Date.now());
  rewriteRecordBriefs(supabase, workspaceId, entityId, opts)
    .then((n) => { if (n) console.log(`[RECORD_BRIEF] ${entityId} wrote ${n}`); })
    .catch((err) => console.warn('[RECORD_BRIEF] rewrite failed:', err.message))
    .finally(() => inFlight.delete(entityId));
}

export async function recordBriefsFor(supabase, workspaceId, entityId, { object, name, visibleNotes, loadNotes, loadEntities, relationship = null, schedule = scheduleRewrite }) {
  const [rows, resolvedRel] = await Promise.all([
    loadRecordBriefs(supabase, workspaceId, entityId),
    relationship ? Promise.resolve(relationship) : resolveBriefRelationship(supabase, workspaceId, entityId, object),
  ]);
  let visible = topicFacts(visibleNotes ?? []);
  let usingFallback = false;
  if (visible.length < 3 && (object === 'company' || object === 'person')) {
    const interactionFacts = await loadInteractionFacts(supabase, workspaceId, entityId, object);
    if (interactionFacts.length) {
      visible = topicFacts(mergeNotesUnique(visible, interactionFacts));
      usingFallback = true;
    }
  }
  const seen = new Set([...(visibleNotes ?? []).map((n) => n.id), ...visible.map((n) => n.id)]);
  // What the viewer's facts call for. The rewrite works from the full set; this is the page's list.
  const specs = allBriefSpecs({ object, name, facts: visible, entityId, relationship: resolvedRel });
  if (!specs.length && !rows.length) return [];
  schedule(supabase, workspaceId, entityId, {
    object, name, loadNotes, loadEntities, relationship: resolvedRel, extraNotes: visibleNotes ?? [],
  });

  const byKey = new Map(rows.map((r) => [r.key, r]));
  const order = specs.map((s) => s.key);
  // A written brief whose topic is still there, or Where it stands / Working style, even when the viewer's own
  // facts would not have called for it.
  if (byKey.has(WHERE_IT_STANDS) && !order.includes(WHERE_IT_STANDS)) order.unshift(WHERE_IT_STANDS);
  if (byKey.has(WORKING_STYLE) && !order.includes(WORKING_STYLE)) order.push(WORKING_STYLE);
  const out = [];
  let activeTeamIds = null;
  for (const key of order) {
    const r = byKey.get(key);
    const spec = specs.find((s) => s.key === key);
    if (!r) {
      out.push({ key, title: spec.title, question: spec.question, status: 'writing', refreshing: true, refreshed_at: null, body: null, entities: {} });
      continue;
    }
    const missing = usingFallback ? [] : (r.fact_ids ?? []).filter((id) => !seen.has(id));
    let whole = missing.length === 0;
    const isPersonalScope = ['network', 'friend', 'personal'].includes(String(resolvedRel ?? '').toLowerCase());
    // A fact_id missing from visibleNotes may simply have been retired/superseded (or moved to a
    // Network/personal scope where teamReadContext returns no team facts). Only restrict when an
    // ACTIVE team fact behind the brief is hidden from this viewer.
    if (!whole && isPersonalScope) {
      whole = true;
    } else if (!whole && typeof loadNotes === 'function') {
      if (activeTeamIds === null) {
        const teamNotes = await loadNotes().catch(() => null);
        activeTeamIds = Array.isArray(teamNotes) ? new Set(teamNotes.map((n) => n.id)) : new Set();
      }
      if (activeTeamIds.size > 0 && missing.every((id) => !activeTeamIds.has(id))) whole = true;
    }
    const expectedHash = spec ? briefFactHash(spec.factIds, spec.links, resolvedRel) : null;
    const isStale = !!(expectedHash && r.fact_hash !== expectedHash);
    out.push({
      key, title: spec?.title ?? r.title, question: spec?.question ?? r.question,
      status: !whole ? 'restricted' : r.status,
      refreshing: isStale && whole,
      refreshed_at: r.refreshed_at,
      body: whole && r.status === 'ok' ? r.body : null,
      entities: whole ? (r.entities ?? {}) : {},
    });
  }
  await hydrateBriefEntities(supabase, workspaceId, out);
  return out;
}

/**
 * Overlay live person photos/emails and company domains onto stored brief entity snapshots.
 * Brief snapshots freeze whatever was on the row when the brief was written; hydrating on read
 * lets enriched avatars and logos appear on existing chips immediately without rewriting briefs.
 */
async function hydrateBriefEntities(supabase, workspaceId, briefs) {
  const personIds = new Set();
  const companyIds = new Set();
  for (const b of briefs) {
    if (!b?.entities || typeof b.entities !== 'object') continue;
    for (const [id, e] of Object.entries(b.entities)) {
      if (!e || typeof e !== 'object') continue;
      if (e.kind === 'person') personIds.add(id);
      else if (e.kind === 'company') companyIds.add(id);
    }
  }
  if (!personIds.size && !companyIds.size) return;
  try {
    const people = new Map();
    const companies = new Map();
    await Promise.all([
      ...[...chunk([...personIds])].map(async (part) => {
        const { data } = await supabase.from('contacts').select('id, email, photo_url')
          .eq('workspace_id', workspaceId).in('id', part);
        for (const row of data ?? []) people.set(row.id, row);
      }),
      ...[...chunk([...companyIds])].map(async (part) => {
        const { data } = await supabase.from('companies').select('id, domain')
          .eq('workspace_id', workspaceId).in('id', part);
        for (const row of data ?? []) companies.set(row.id, row);
      }),
    ]);
    for (const b of briefs) {
      if (!b?.entities || typeof b.entities !== 'object') continue;
      const next = {};
      for (const [id, e] of Object.entries(b.entities)) {
        if (!e || typeof e !== 'object') { next[id] = e; continue; }
        if (e.kind === 'person' && people.has(id)) {
          const live = people.get(id);
          next[id] = { ...e, photo_url: live.photo_url ?? e.photo_url ?? null, email: live.email ?? e.email ?? null };
        } else if (e.kind === 'company' && companies.has(id)) {
          const live = companies.get(id);
          next[id] = { ...e, domain: live.domain ?? e.domain ?? null };
        } else {
          next[id] = e;
        }
      }
      b.entities = next;
    }
  } catch (err) {
    console.warn('[RECORD_BRIEF] entity hydration failed:', err.message);
  }
}

/**
 * Strip inline web-app markers from a stored brief so agents and API callers read clean text:
 * entity links ([[p:id]], [[c:id]], [[d:id]]) become the entity's name, and fact citations
 * ([[f:id]]) are removed. Pure.
 */
export function plainBriefBody(body, entities = {}) {
  if (typeof body !== 'string' || !body.trim()) return '';
  return body
    .replace(/\[\[(?:p|c|d):([^\]]+)\]\]/g, (_, id) => entities?.[id]?.name ?? '')
    .replace(/\[\[f:[^\]]+\]\]/g, '')
    .replace(/[ \t]+([.,;:!?])/g, '$1')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * The stored "Current state" brief for one record, for the /v2 Context API and MCP `context` tool.
 * Enforces the same privacy rule as recordBriefsFor: a viewer who cannot read every fact behind the
 * brief gets null instead of leaking restricted facts.
 */
export async function briefForViewer(supabase, workspaceId, entityId, { object = 'company', readCtx = null, key = WHERE_IT_STANDS } = {}) {
  const rows = await loadRecordBriefs(supabase, workspaceId, entityId);
  const row = key === WHERE_IT_STANDS
    ? (rows.find((r) => r.key === WHERE_IT_STANDS) ?? rows[0])
    : rows.find((r) => r.key === key);
  if (!row || row.status !== 'ok' || !row.body) return null;

  const factIds = Array.isArray(row.fact_ids) ? row.fact_ids : [];
  const restrictedViewer = !!readCtx && !readCtx.isAdmin && readCtx.scope !== 'workspace';
  if (restrictedViewer && factIds.length) {
    let visibleNotes = [];
    if (object === 'person') {
      visibleNotes = await listNotes(supabase, workspaceId, { entityId, limit: 200 }, readCtx).catch(() => []);
    } else {
      let companyId = entityId;
      if (object === 'deal') {
        const { data: rel } = await supabase.from('relationships').select('to_entity_id')
          .eq('workspace_id', workspaceId).eq('from_entity_id', entityId).eq('type', 'belongs_to').limit(1).maybeSingle();
        companyId = rel?.to_entity_id ?? null;
      }
      if (!companyId) return null;
      const { data: rels } = await supabase.from('relationships').select('from_entity_id')
        .eq('workspace_id', workspaceId).eq('to_entity_id', companyId).eq('type', 'works_at').limit(500);
      const contactIds = (rels ?? []).map((r) => r.from_entity_id);
      const [notes, teamPositions] = await Promise.all([
        listAccountNotes(supabase, workspaceId, companyId, contactIds, {}, readCtx).catch(() => []),
        listTeamPositions(supabase, workspaceId, companyId, readCtx).catch(() => []),
      ]);
      visibleNotes = [...(notes ?? []), ...(teamPositions ?? [])];
    }
    const seen = new Set(visibleNotes.map((n) => n.id));
    if (!factIds.every((id) => seen.has(id))) return null;
  }

  const body = plainBriefBody(row.body, row.entities ?? {});
  if (!body) return null;
  return {
    title: row.title || (key === WORKING_STYLE ? (object === 'person' ? 'How they communicate' : 'How they work') : 'Current state'),
    body,
    refreshed_at: row.refreshed_at ?? null,
  };
}

/** The stored Dossier (`working_style`) for a Person or Company, behind the same visibility check as briefForViewer. */
export async function dossierForViewer(supabase, workspaceId, entityId, { object = 'company', readCtx = null } = {}) {
  if (object !== 'person' && object !== 'company') return null;
  return briefForViewer(supabase, workspaceId, entityId, { object, readCtx, key: WORKING_STYLE });
}

// ── On arrival (GET-1812) ─────────────────────────────────────────────────────

/** A brief is rewritten this long after the last new fact on its record. */
export const SETTLE_MS = 10 * 60 * 1000;
/** New facts older than this are not looked for: the page view covers anything older. */
const LOOKBACK_MS = 6 * 60 * 60 * 1000;
const MAX_RECORDS_PER_PASS = 12;
const handled = new Map();            // entityId -> newest fact time already handled
const skipped = new Map();            // entityId -> newest fact time when it was not a record
const companyOfPerson = new Map();     // personId -> their account, as last looked up

/**
 * The records whose brief is due: their newest new fact (their own, or for an account any of its
 * people's) is at least SETTLE_MS old, and newer than their brief. `facts`: [{ workspace_id,
 * entity_id, computed_at }] new facts; `people`: Map<personId, companyId|null> of those on People;
 * `companies`: Set of account ids on Companies; `briefs`: Map<entityId, refreshed_at>. Pure.
 * -> [{ workspaceId, entityId, object: 'company'|'person', newest }], oldest wait first
 */
export function settledRecords({ facts, people, companies, deals = new Map(), briefs, now = Date.now(), done = new Map() }) {
  const newest = new Map();   // entityId -> { workspaceId, object, at }
  const bump = (ws, id, object, at) => {
    const cur = newest.get(id);
    if (!cur || at > cur.at) newest.set(id, { workspaceId: ws, object, at });
  };
  const bumpDeals = (ws, companyId, at) => {
    for (const dealId of deals.get(companyId) ?? []) bump(ws, dealId, 'deal', at);
  };
  for (const f of facts ?? []) {
    const at = Date.parse(f.computed_at);
    if (!Number.isFinite(at)) continue;
    if (people.has(f.entity_id)) {
      bump(f.workspace_id, f.entity_id, 'person', at);
      const co = people.get(f.entity_id);
      if (co && companies.has(co)) {
        bump(f.workspace_id, co, 'company', at);
        bumpDeals(f.workspace_id, co, at);
      }
    } else if (companies.has(f.entity_id)) {
      bump(f.workspace_id, f.entity_id, 'company', at);
      bumpDeals(f.workspace_id, f.entity_id, at);
    }
  }
  const out = [];
  for (const [entityId, r] of newest) {
    if (now - r.at < SETTLE_MS) continue;                       // still arriving
    const written = Date.parse(briefs.get(entityId) ?? '');
    if (Number.isFinite(written) && written >= r.at) continue;  // already written after it
    if ((done.get(entityId) ?? 0) >= r.at) continue;            // looked at, nothing changed
    out.push({ workspaceId: r.workspaceId, entityId, object: r.object, newest: r.at });
  }
  return out.sort((a, b) => a.newest - b.newest);
}

const nameOf = (c) => [c?.first_name, c?.last_name].filter(Boolean).join(' ').trim() || c?.email || null;

/** What a rewrite of one record reads, as the record pages build it, unscoped. */
export async function briefInputs(supabase, workspaceId, entityId, object) {
  const team = teamReadContext(workspaceId);
  if (object === 'deal') {
    const { data: ent } = await supabase.from('entities').select('id, display_name').eq('workspace_id', workspaceId).eq('id', entityId).maybeSingle();
    if (!ent) return null;
    const { data: rel } = await supabase.from('relationships').select('to_entity_id')
      .eq('workspace_id', workspaceId).eq('from_entity_id', entityId).eq('type', 'belongs_to').limit(1).maybeSingle();
    const companyId = rel?.to_entity_id ?? null;
    if (!companyId) return null;
    const { data: ppl } = await supabase.from('contacts').select('id').eq('workspace_id', workspaceId).eq('company_id', companyId);
    const contactIds = (ppl ?? []).map((p) => p.id);
    return {
      object, name: ent.display_name ?? 'this deal',
      loadNotes: async () => [
        ...await listAccountNotes(supabase, workspaceId, companyId, contactIds, {}, team),
        ...await listTeamPositions(supabase, workspaceId, companyId, team),
      ],
      loadEntities: () => briefEntities(supabase, workspaceId, { companyId }),
    };
  }
  if (object === 'company') {
    const { data: co } = await supabase.from('companies').select('id, name').eq('workspace_id', workspaceId).eq('id', entityId).maybeSingle();
    if (!co) return null;
    const { data: ppl } = await supabase.from('contacts').select('id').eq('workspace_id', workspaceId).eq('company_id', entityId);
    const contactIds = (ppl ?? []).map((p) => p.id);
    return {
      object, name: co.name ?? 'this account',
      loadNotes: async () => [
        ...await listAccountNotes(supabase, workspaceId, entityId, contactIds, {}, team),
        ...await listTeamPositions(supabase, workspaceId, entityId, team),
      ],
      loadEntities: () => briefEntities(supabase, workspaceId, { companyId: entityId }),
    };
  }
  const { data: c } = await supabase.from('contacts').select('id, first_name, last_name, email, company_id').eq('workspace_id', workspaceId).eq('id', entityId).maybeSingle();
  if (!c) return null;
  return {
    object, name: nameOf(c) ?? 'this person',
    loadNotes: () => listNotes(supabase, workspaceId, { entityId, limit: 200 }, team),
    loadEntities: () => briefEntities(supabase, workspaceId, { companyId: c.company_id ?? null, personId: entityId }),
  };
}

const must = (r) => { if (r?.error) throw new Error(r.error.message ?? String(r.error)); return r?.data ?? []; };
const chunk = (xs, n = 200) => { const o = []; for (let i = 0; i < xs.length; i += n) o.push(xs.slice(i, i + n)); return o; };

/**
 * One pass: rewrite the briefs of records whose new facts have settled. -> number of records rewritten
 * `rewrite(supabase, ws, id, inputs)` is rewriteRecordBriefs; injectable for tests.
 */
export async function refreshSettledBriefs(supabase, { now = Date.now(), rewrite = rewriteRecordBriefs, inputs = briefInputs } = {}) {
  const since = new Date(now - LOOKBACK_MS).toISOString();
  const [claimFacts, obsRows] = await Promise.all([
    supabase.from('claims').select('workspace_id, entity_id, computed_at')
      .like('property', 'note.%').is('invalid_at', null).gte('computed_at', since)
      .order('computed_at', { ascending: false }).limit(5000).then(must),
    // Also trigger brief updates when new emails or meetings arrive (observations interaction.*),
    // not only when Engine V2 files note.* claims.
    Promise.resolve(
      supabase.from('observations').select('workspace_id, entity_id, observed_at')
        .like('property', 'interaction.%').gte('observed_at', since)
        .order('observed_at', { ascending: false }).limit(2000),
    ).then((r) => (r?.error ? [] : (r?.data ?? []).map((o) => ({ workspace_id: o.workspace_id, entity_id: o.entity_id, computed_at: o.observed_at }))), () => []),
  ]);
  const facts = [...claimFacts, ...obsRows];
  if (!facts.length) return 0;
  // Only entities with a fact not yet looked at, so a quiet minute costs one query.
  const latest = new Map();
  for (const f of facts) {
    const at = Date.parse(f.computed_at);
    if (at > (latest.get(f.entity_id) ?? 0)) latest.set(f.entity_id, at);
  }
  const settled = (id, at) => (handled.get(id) ?? 0) >= at;
  const ids = [...latest.keys()].filter((id) => {
    const at = latest.get(id);
    if ((skipped.get(id) ?? 0) >= at) return false;
    // A person's fact is done once their brief and their account's are.
    const co = companyOfPerson.get(id);
    return !(settled(id, at) && (!co || settled(co, at)));
  });
  if (!ids.length) return 0;
  const people = new Map();
  const companies = new Set();
  for (const part of chunk(ids)) {
    for (const p of must(await supabase.from('contacts').select('id, company_id').in('id', part))) {
      people.set(p.id, p.company_id ?? null);
      companyOfPerson.set(p.id, p.company_id ?? null);
    }
    for (const c of must(await supabase.from('companies').select('id').in('id', part))) companies.add(c.id);
  }
  // Not on People or Companies (a cold lead, a deal): no brief; not looked up again until a newer fact.
  for (const id of ids) if (!people.has(id) && !companies.has(id)) skipped.set(id, latest.get(id));
  const accountIds = [...new Set([...people.values()].filter(Boolean))].filter((id) => !companies.has(id));
  for (const part of chunk(accountIds)) {
    for (const c of must(await supabase.from('companies').select('id').in('id', part))) companies.add(c.id);
  }
  const deals = new Map();
  const companyIdsList = [...companies];
  for (const part of chunk(companyIdsList)) {
    const rels = must(await supabase.from('relationships').select('from_entity_id, to_entity_id')
      .eq('type', 'belongs_to').in('to_entity_id', part));
    if (!rels.length) continue;
    const dealIds = [...new Set(rels.map((r) => r.from_entity_id))];
    const openSet = new Set();
    for (const dpart of chunk(dealIds)) {
      for (const row of must(await supabase.from('entities').select('id').eq('type', 'deal').is('merged_into', null).in('id', dpart))) {
        openSet.add(row.id);
      }
    }
    for (const r of rels) {
      if (!openSet.has(r.from_entity_id)) continue;
      const list = deals.get(r.to_entity_id) ?? [];
      if (!list.includes(r.from_entity_id)) list.push(r.from_entity_id);
      deals.set(r.to_entity_id, list);
    }
  }
  const allDealIds = [...new Set([...deals.values()].flat())];
  const targets = [...people.keys(), ...companies, ...allDealIds];
  const briefs = new Map();
  for (const part of chunk(targets)) {
    for (const b of must(await supabase.from('record_briefs').select('entity_id, refreshed_at').eq('key', WHERE_IT_STANDS).in('entity_id', part))) briefs.set(b.entity_id, b.refreshed_at);
  }
  const dueAll = settledRecords({ facts, people, companies, deals, briefs, now, done: handled });
  // Defer brief rewrites while a workspace has an active historical import/backfill running so we
  // don't burn DB IOPS and LLM calls on half-loaded data; briefs write cleanly once the import finishes.
  const activeImportWorkspaces = new Set();
  const wsIds = [...new Set(dueAll.map((r) => r.workspaceId).filter(Boolean))];
  if (wsIds.length) {
    try {
      const { data: activeJobs } = await supabase.from('contact_enrichment_jobs')
        .select('workspace_id').in('workspace_id', wsIds).in('status', ['pending', 'running']);
      for (const j of activeJobs ?? []) if (j?.workspace_id) activeImportWorkspaces.add(j.workspace_id);
    } catch { /* best-effort: never block briefs if job check fails */ }
  }
  const due = dueAll.filter((r) => !activeImportWorkspaces.has(r.workspaceId)).slice(0, MAX_RECORDS_PER_PASS);
  let n = 0;
  for (const r of due) {
    if (inFlight.has(r.entityId)) continue;
    inFlight.add(r.entityId);
    try {
      const opts = await inputs(supabase, r.workspaceId, r.entityId, r.object);
      if (opts && await rewrite(supabase, r.workspaceId, r.entityId, opts) > 0) n += 1;
      handled.set(r.entityId, r.newest);
      lastTry.set(r.entityId, Date.now());
    } catch (err) {
      console.warn(`[RECORD_BRIEF] ${r.entityId} on arrival failed:`, err.message);
    } finally {
      inFlight.delete(r.entityId);
    }
  }
  return n;
}

let refreshing = false;

/** Every minute in the api process. Returns a stop function. */
export function startBriefRefresh(supabase, { everyMs = 60_000 } = {}) {
  if (String(process.env.BRIEF_REFRESH ?? '').trim().toLowerCase() === 'false') return () => {};
  const tick = async () => {
    if (refreshing) return;
    refreshing = true;
    try {
      const n = await refreshSettledBriefs(supabase);
      if (n) console.log(`[RECORD_BRIEF] rewrote ${n} brief(s) after new facts`);
    } catch (err) {
      console.warn('[RECORD_BRIEF] refresh failed:', err.message);
    } finally { refreshing = false; }
  };
  const timer = setInterval(tick, everyMs);
  timer.unref?.();
  return () => clearInterval(timer);
}
