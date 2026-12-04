// /api/memory — a person's or a company's Memory tab (GET-1152): every time they came up, newest
// first, with the source, why it came up, the words and the lines.
//
// Who sees what:
//   - the record itself: the same gate as opening it (workspace member, then entityVisibleToMember,
//     which takes out a teammate's personal records, GET-1143). A record you may not open is a 404.
//   - each row: a 'personal' mention only for its owner, whatever the reader's role; hypotheticals,
//     jokes and agenda lines never; only Linked and Probably rows (store.ts listEntityMemory).
//
// Confirm or reject (POST /api/memory/:mentionId/confirm): only the mention's owner, whatever their
// role; only onto a record of the same kind they may open; never a joke or a hypothetical. A
// confirmation writes a scoped alias (learn.ts); "Not them" writes nothing that could link it back.
// Review (GET /api/memory/review): the caller's own open mentions with up to three records each,
// only records the caller may open. No model call.
// Review (GET /api/memory/review/groups, POST /api/memory/review/groups/:id, GET-1152): what the Logs
// drawer's Review tab shows, only real decisions. Each of the caller's Probably mentions is one item
// (type 'mention', its id the mention's), and each open group of mentions that proposes a record is
// one (type 'group'). Never a not-on-file mention, never a group with no record. Accept links (a
// group: all of them, an alias per name); reject turns the record down ("Not them"). Only the owner;
// only a record they may open.
// After a confirmation or an accepted group, the caller's other open mentions of the same names
// re-resolve, code only (no model call here; the nightly pass asks the judge).
// Review learns (GET-1157): one item per name (one answer settles all its mentions), "Not them" is
// remembered as a negative alias, and every answer is recorded for calibration (learning.ts).
// Session-authed, like the rest of /api.

import { nameFromDomain } from '../../lib/accountName.mjs';
import { Router } from 'express';
import {
  getSupabaseClient, listEntityMemory, listReviewMentions, confirmMention, rejectMention, MemoryConfirmError, MEMORY_FILTERS,
  listReviewItems, acceptReviewGroup, rejectReviewGroup, MemoryGroupError, resolvePending, groupOpenMentions,
  answerReviewMention, recordReviewAnswer, isAskedQuestion,
} from '@useroothq/core';
import { verifySupabaseAuth } from '../../middleware/supabaseAuth.mjs';
import { ensureUserAndTeam } from '../../lib/auth.mjs';
import { entityVisibleToMember } from '../../lib/visibility.mjs';
import { groupUnfiled, candidatesFor, relatedCompanies, rankRecords } from '../../lib/unfiled.mjs';
import { requestOpener, openableIds } from '../../lib/visibility.mjs';
import { attributeRelationship, recordObservation, nameKey, COMPETITOR_FOLDER, factVisible, memoryTopics } from '@useroothq/core';
import { viewerReadContext } from '../../lib/messagePrivacy.mjs';

export const memoryApiRouter = Router();

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** One stored mention → what the tab draws. */
export function memoryRowOut(r) {
  return {
    id: r.id,
    about_entity_id: r.about_entity_id ?? r.resolved_entity_id,
    spoken_name: r.spoken_name,
    kind: r.mention_kind,
    source: { kind: r.source_kind, id: r.source_id, channel: r.channel, title: r.source_title ?? null, document_id: r.document_id ?? null },
    said_at: r.said_at ?? null,
    happened_at: r.happened_at ?? null,
    share: r.share,
    why: r.why ?? null,
    quote: r.quote ?? null,
    speaker: r.speaker_uncertain ? null : (r.speaker ?? null),
    speaker_uncertain: !!r.speaker_uncertain,
    lines: r.line_start ? { start: r.line_start, end: r.line_end ?? r.line_start } : null,
    tier: r.tier,
    standing: r.standing,
    visibility: r.visibility,
    // Linked on its own from this workspace's past answers (GET-1157): undone with Not them.
    auto: r.method === 'history',
  };
}

/** A record, followed through merges (a few hops at most). Null when there is none. */
async function canonicalEntity(supabase, entityId, workspaceId = null) {
  let q = supabase.from('entities').select('id, workspace_id, type, merged_into').eq('id', entityId);
  if (workspaceId) q = q.eq('workspace_id', workspaceId);
  let { data: ent } = await q.maybeSingle();
  for (let hop = 0; ent?.merged_into && hop < 5; hop++) {
    const { data: next } = await supabase.from('entities').select('id, workspace_id, type, merged_into')
      .eq('workspace_id', ent.workspace_id).eq('id', ent.merged_into).maybeSingle();
    if (!next) break;
    ent = next;
  }
  return ent ?? null;
}

/** The caller's role in a workspace, or null when they are not in it. */
async function memberRole(supabase, workspaceId, userId) {
  const { data } = await supabase.from('workspace_members').select('role')
    .eq('workspace_id', workspaceId).eq('user_id', userId).maybeSingle();
  return data?.role ?? null;
}

/** A person or company record this member may open, followed through merges; else null. */
async function openableRecord(supabase, entityId, userId, workspaceId = null) {
  const ent = await canonicalEntity(supabase, entityId, workspaceId);
  if (!ent || !['person', 'company'].includes(ent.type)) return null;
  const role = await memberRole(supabase, ent.workspace_id, userId);
  if (!role) return null;
  const isAdmin = ['owner', 'admin'].includes(role);
  if (!(await entityVisibleToMember(supabase, ent.workspace_id, userId, ent.id, { isAdmin }))) return null;
  return { ent, isAdmin };
}

/** A review row → the mention as the tab draws it, plus the records it could be. */
export function reviewRowOut(r) {
  return { ...memoryRowOut(r), candidates: (r.candidates ?? []).map(c => ({ id: c.id, kind: c.kind, name: c.name, profile: c.profile || null })) };
}

// GET /api/memory/review?entityId=… | ?workspaceId=…
// The caller's own Probably and Unresolved mentions, newest first, each with up to three records.
// With entityId: only the rows that offer that record (the record's Memory tab).
memoryApiRouter.get('/review', verifySupabaseAuth, async (req, res) => {
  try {
    const entityId = req.query.entityId ? String(req.query.entityId) : null;
    const workspaceParam = req.query.workspaceId ? String(req.query.workspaceId) : null;
    if (entityId && !UUID.test(entityId)) return res.status(400).json({ error: 'invalid_entity_id' });
    if (!entityId && !(workspaceParam && UUID.test(workspaceParam))) return res.status(400).json({ error: 'workspaceId_required' });
    const supabase = getSupabaseClient();
    const { user } = await ensureUserAndTeam(req.user);

    let workspaceId = workspaceParam;
    let isAdmin = false;
    let recordId = null;
    if (entityId) {
      const open = await openableRecord(supabase, entityId, user.id, workspaceParam);
      if (!open) return res.status(404).json({ error: 'not_found' });
      ({ isAdmin } = open);
      workspaceId = open.ent.workspace_id;
      recordId = open.ent.id;
    } else {
      const role = await memberRole(supabase, workspaceId, user.id);
      if (!role) return res.status(404).json({ error: 'not_found' });
      isAdmin = ['owner', 'admin'].includes(role);
    }
    const rows = await listReviewMentions(supabase, workspaceId, { viewerUserId: user.id, isAdmin, entityId: recordId });
    return res.json({ workspace_id: workspaceId, entity_id: recordId, rows: rows.map(reviewRowOut) });
  } catch (err) {
    if (err?.status === 503) return res.status(503).json({ error: 'access_unavailable' });
    console.error('[GET /api/memory/review]', err);
    return res.status(500).json({ error: 'load_failed' });
  }
});

// GET /api/memory/review/groups?workspaceId=…
// The caller's own open groups, newest first: descriptors, sample quotes, sources and the record
// each could be, re-checked against what the caller may open now.
memoryApiRouter.get('/review/groups', verifySupabaseAuth, async (req, res) => {
  try {
    const workspaceId = req.query.workspaceId ? String(req.query.workspaceId) : null;
    if (!(workspaceId && UUID.test(workspaceId))) return res.status(400).json({ error: 'workspaceId_required' });
    const supabase = getSupabaseClient();
    const { user } = await ensureUserAndTeam(req.user);
    const role = await memberRole(supabase, workspaceId, user.id);
    if (!role) return res.status(404).json({ error: 'not_found' });
    const isAdmin = ['owner', 'admin'].includes(role);
    // viewerBook-equivalent: listReviewGroups holds candidates to privateHiddenIds + visibleBook, and
    // each candidate is checked with entityVisibleToMember below as well.
    const items = await listReviewItems(supabase, workspaceId, { viewerUserId: user.id, isAdmin });
    const out = [];
    for (const g of items) {
      // A record the caller may no longer open: nothing left to decide, the item is not shown.
      const ok = g.candidate ? await entityVisibleToMember(supabase, workspaceId, user.id, g.candidate.id, { isAdmin }) : false;
      if (ok) out.push(g);
    }
    return res.json({ workspace_id: workspaceId, groups: out });
  } catch (err) {
    if (err?.status === 503) return res.status(503).json({ error: 'access_unavailable' });
    console.error('[GET /api/memory/review/groups]', err);
    return res.status(500).json({ error: 'load_failed' });
  }
});

/** The caller's other open mentions of these names, again, code only; then their groups. Never fails
 *  the answer it follows. */
async function afterAnswer(supabase, workspaceId, userId, names) {
  try {
    if (names.length) await resolvePending(supabase, { workspaceId, ownerUserId: userId, names, judge: null });
    await groupOpenMentions(supabase, workspaceId, { ownerUserId: userId });
  } catch (err) {
    console.warn('[memory] re-resolve after an answer failed:', err?.message ?? err);
  }
}

// ── People and companies we only heard about (GET-1172) ──────────────────────────────────────────
// GET  /api/memory/unfiled?workspaceId=…   the caller's unresolved mentions, one row per name, with a draft
// POST /api/memory/unfiled/create          { workspaceId, kind, mention_ids, fields }  make the record and
//                                          link every mention to it (a confirmed alias each); its Memory fills
// POST /api/memory/unfiled/dismiss         { workspaceId, mention_ids }  not worth a record: off the list, kept

const UNFILED_COLUMNS = 'id, spoken_name, mention_kind, tier, method, standing, resolved_entity_id, source_kind, source_id, source_title, said_at, why, quote';

async function unfiledCaller(req, res, workspaceId) {
  if (!(workspaceId && UUID.test(workspaceId))) { res.status(400).json({ error: 'workspaceId_required' }); return null; }
  const supabase = getSupabaseClient();
  const { user } = await ensureUserAndTeam(req.user);
  const role = await memberRole(supabase, workspaceId, user.id);
  if (!role) { res.status(404).json({ error: 'not_found' }); return null; }
  return { supabase, user, isAdmin: ['owner', 'admin'].includes(role) };
}

/** The caller's own unresolved mentions among these ids, of one kind. */
async function ownUnfiled(supabase, workspaceId, userId, ids, kind) {
  const clean = (Array.isArray(ids) ? ids : []).filter(id => typeof id === 'string' && UUID.test(id)).slice(0, 500);
  if (!clean.length) return [];
  const { data, error } = await supabase.from('memory_mentions').select(UNFILED_COLUMNS)
    .eq('workspace_id', workspaceId).eq('owner_user_id', userId).eq('tier', 'unresolved').is('resolved_entity_id', null).in('id', clean);
  if (error) throw error;
  return (data ?? []).filter(m => !kind || m.mention_kind === kind);
}

memoryApiRouter.get('/unfiled', verifySupabaseAuth, async (req, res) => {
  try {
    const workspaceId = req.query.workspaceId ? String(req.query.workspaceId) : null;
    const c = await unfiledCaller(req, res, workspaceId);
    if (!c) return;
    const { data, error } = await c.supabase.from('memory_mentions').select(UNFILED_COLUMNS)
      .eq('workspace_id', workspaceId).eq('owner_user_id', c.user.id).eq('tier', 'unresolved').is('resolved_entity_id', null)
      .order('said_at', { ascending: false }).limit(2000);
    if (error) throw error;
    // A company that has a page under Competitors (a competitor, or one Root found was not) is
    // known already: it is no account to file, so it is not asked about here (GET-1174).
    const { data: comp } = await c.supabase.from('workspace_context_files').select('title').eq('workspace_id', workspaceId).eq('folder', COMPETITOR_FOLDER).limit(500);
    const competitors = new Set((comp ?? []).map(f => nameKey(f.title)).filter(Boolean));
    const known = (g) => g.kind === 'company' && competitors.has(nameKey(g.name));
    const groups = groupUnfiled(data ?? []).filter(g => !known(g)).slice(0, 200);
    const dismissed = groupUnfiled(data ?? [], { dismissed: true }).slice(0, 200);
    // Who each name might be: the records this person may open, with their confirmed aliases.
    const records = await openableRecords(c.supabase, workspaceId, req);
    for (const g of groups) {
      g.candidates = candidatesFor(g, records);
      if (g.kind === 'person') g.related = relatedCompanies(g, records);
    }
    return res.json({ groups, dismissed });
  } catch (err) {
    console.error('[GET /api/memory/unfiled]', err);
    return res.status(500).json({ error: 'load_failed' });
  }
});

/** The people and companies this request may open: [{ id, kind, name, domain, aliases }]. On a
 *  closed workspace, only the caller's book (GET-1757). A failed read of the book fails the request. */
export async function openableRecords(supabase, workspaceId, req) {
  const [people, companies, aliases, opens] = await Promise.all([
    supabase.from('contacts').select('id, first_name, last_name, email, company, company_id').eq('workspace_id', workspaceId).limit(5000),
    supabase.from('companies').select('id, name, domain').eq('workspace_id', workspaceId).limit(5000),
    supabase.from('entity_aliases').select('entity_id, spoken').eq('workspace_id', workspaceId).eq('source', 'confirmed').limit(5000),
    requestOpener(supabase, workspaceId, req),
  ]);
  const aka = new Map();
  for (const a of aliases.data ?? []) aka.set(a.entity_id, [...(aka.get(a.entity_id) ?? []), a.spoken]);
  const out = [];
  const coName = new Map((companies.data ?? []).map(co => [co.id, co.name || nameFromDomain(co.domain) || co.domain]));
  const coDomain = new Map((companies.data ?? []).map(co => [co.id, co.domain]));
  for (const p of people.data ?? []) {
    const name = [p.first_name, p.last_name].filter(Boolean).join(' ') || p.email;
    const company = coName.get(p.company_id) ?? p.company ?? null;
    if (name && opens(p.id, 'person')) out.push({ id: p.id, kind: 'person', name, email: p.email ?? null, company, company_domain: coDomain.get(p.company_id) ?? null, aliases: aka.get(p.id) ?? [] });
  }
  for (const co of companies.data ?? []) {
    // Most accounts carry only a domain: it is their name until they have one.
    const name = co.name || nameFromDomain(co.domain) || co.domain;
    if (name && opens(co.id, 'company')) out.push({ id: co.id, kind: 'company', name, domain: co.domain ?? null, aliases: aka.get(co.id) ?? [] });
  }
  return out;
}

// GET /api/memory/unfiled/search?q=&kind=   records to link a name to, by name, email or domain
memoryApiRouter.get('/unfiled/search', verifySupabaseAuth, async (req, res) => {
  try {
    const workspaceId = req.query.workspaceId ? String(req.query.workspaceId) : null;
    const c = await unfiledCaller(req, res, workspaceId);
    if (!c) return;
    const kind = req.query.kind === 'company' ? 'company' : 'person';
    const q = String(req.query.q ?? '').trim().toLowerCase();
    const records = (await openableRecords(c.supabase, workspaceId, req)).filter(r => r.kind === kind);
    const hits = rankRecords(records, q, 12);
    const results = hits.slice(0, 12).map(r => ({ id: r.id, kind: r.kind, name: r.name, sub: r.email ?? r.domain ?? null, domain: r.domain ?? null }));
    // A company picker also offers the companies heard about on calls and not on file yet.
    let heard = [];
    if (kind === 'company' && req.query.heard === '1' && q) {
      const { data } = await c.supabase.from('memory_mentions').select('spoken_name')
        .eq('workspace_id', workspaceId).eq('owner_user_id', c.user.id).eq('mention_kind', 'company').eq('tier', 'unresolved')
        .ilike('spoken_name', `%${q.replace(/[%_]/g, '')}%`).limit(50);
      const have = new Set(results.map(r => r.name.toLowerCase()));
      heard = [...new Set((data ?? []).map(m => m.spoken_name.trim()))].filter(n => !have.has(n.toLowerCase())).slice(0, 6)
        .map(name => ({ id: null, kind: 'company', name, sub: 'heard on a call', heard: true }));
    }
    return res.json({ results, heard });
  } catch (err) {
    console.error('[GET /api/memory/unfiled/search]', err);
    return res.status(500).json({ error: 'load_failed' });
  }
});

/** Link these mentions to a record that exists, each with a confirmed alias. */
async function linkMentions(supabase, ws, user, isAdmin, mentions, entityId, kind) {
  for (const m of mentions) {
    await confirmMention(supabase, ws, { entityId, kind, mentionId: m.id, userId: user.id, isAdmin });
  }
  await afterAnswer(supabase, ws, user.id, [...new Set(mentions.map(m => m.spoken_name))]);
  return mentions.length;
}

// POST /api/memory/unfiled/link { workspaceId, mention_ids, entity_id }   they are this record
memoryApiRouter.post('/unfiled/link', verifySupabaseAuth, async (req, res) => {
  try {
    const body = req.body ?? {};
    const c = await unfiledCaller(req, res, body.workspaceId);
    if (!c) return;
    if (!(typeof body.entity_id === 'string' && UUID.test(body.entity_id))) return res.status(400).json({ error: 'entity_required' });
    const ent = await canonicalEntity(c.supabase, body.entity_id, body.workspaceId);
    if (!ent || !['person', 'company'].includes(ent.type)) return res.status(404).json({ error: 'record_not_found' });
    const mentions = await ownUnfiled(c.supabase, body.workspaceId, c.user.id, body.mention_ids, ent.type);
    if (!mentions.length) return res.status(409).json({ error: 'nothing_to_file' });
    const linked = await linkMentions(c.supabase, body.workspaceId, c.user, c.isAdmin, mentions, ent.id, ent.type);
    return res.json({ entity_id: ent.id, kind: ent.type, linked });
  } catch (err) {
    if (err instanceof MemoryConfirmError && REFUSED[err.code]) {
      const [status, error] = REFUSED[err.code];
      return res.status(status).json({ error });
    }
    console.error('[POST /api/memory/unfiled/link]', err);
    return res.status(500).json({ error: 'link_failed' });
  }
});

// POST /api/memory/unfiled/kind { workspaceId, mention_ids, kind }   it is an account, not a person (or back)
memoryApiRouter.post('/unfiled/kind', verifySupabaseAuth, async (req, res) => {
  try {
    const body = req.body ?? {};
    const c = await unfiledCaller(req, res, body.workspaceId);
    if (!c) return;
    const kind = body.kind === 'company' ? 'company' : 'person';
    const ids = (Array.isArray(body.mention_ids) ? body.mention_ids : []).filter(id => typeof id === 'string' && UUID.test(id)).slice(0, 500);
    if (!ids.length) return res.json({ changed: 0 });
    const { data, error } = await c.supabase.from('memory_mentions').update({ mention_kind: kind })
      .eq('workspace_id', body.workspaceId).eq('owner_user_id', c.user.id).eq('tier', 'unresolved').in('id', ids).select('id');
    if (error) throw error;
    return res.json({ changed: data?.length ?? 0, kind });
  } catch (err) {
    console.error('[POST /api/memory/unfiled/kind]', err);
    return res.status(500).json({ error: 'save_failed' });
  }
});

// POST /api/memory/unfiled/restore { workspaceId, mention_ids }   back on the list
memoryApiRouter.post('/unfiled/restore', verifySupabaseAuth, async (req, res) => {
  try {
    const body = req.body ?? {};
    const c = await unfiledCaller(req, res, body.workspaceId);
    if (!c) return;
    const ids = (Array.isArray(body.mention_ids) ? body.mention_ids : []).filter(id => typeof id === 'string' && UUID.test(id)).slice(0, 500);
    if (!ids.length) return res.json({ restored: 0 });
    const { data, error } = await c.supabase.from('memory_mentions').update({ method: 'none' })
      .eq('workspace_id', body.workspaceId).eq('owner_user_id', c.user.id).eq('method', 'not_linkable').in('id', ids).select('id');
    if (error) throw error;
    return res.json({ restored: data?.length ?? 0 });
  } catch (err) {
    console.error('[POST /api/memory/unfiled/restore]', err);
    return res.status(500).json({ error: 'restore_failed' });
  }
});

const text = (v, n = 200) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, n) : null);
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

memoryApiRouter.post('/unfiled/create', verifySupabaseAuth, async (req, res) => {
  try {
    const body = req.body ?? {};
    const c = await unfiledCaller(req, res, body.workspaceId);
    if (!c) return;
    const { supabase, user, isAdmin } = c;
    const ws = body.workspaceId;
    const kind = body.kind === 'company' ? 'company' : 'person';
    const f = body.fields ?? {};
    const mentions = await ownUnfiled(supabase, ws, user.id, body.mention_ids, kind);
    if (!mentions.length) return res.status(409).json({ error: 'nothing_to_file' });

    let entityId = null;
    let entityCompany = null;
    if (kind === 'company') {
      const name = text(f.name, 120);
      if (!name) return res.status(400).json({ error: 'name_required' });
      const domain = text(f.domain, 120)?.replace(/^https?:\/\//i, '').replace(/^www\./i, '').toLowerCase().split('/')[0] ?? null;
      // The same domain or the same name is the account we already have: link to it, never a second one.
      const sameDomain = domain ? (await supabase.from('companies').select('id').eq('workspace_id', ws).eq('domain', domain).limit(1).maybeSingle()).data : null;
      const sameName = sameDomain ? null : (await supabase.from('companies').select('id').eq('workspace_id', ws).ilike('name', name).limit(1).maybeSingle()).data;
      const existing = sameDomain ?? sameName;
      if (existing) {
        const linked = await linkMentions(supabase, ws, user, isAdmin, mentions, existing.id, 'company');
        return res.status(200).json({ entity_id: existing.id, kind, linked, existing: true, matched_on: sameDomain ? 'domain' : 'name' });
      }
      const { data, error } = await supabase.from('companies').insert({ workspace_id: ws, name, domain }).select('id').single();
      if (error) throw error;
      entityId = data.id;
    } else {
      const first = text(f.first_name, 80);
      if (!first) return res.status(400).json({ error: 'name_required' });
      const email = text(f.email, 200)?.toLowerCase() ?? null;
      if (email && !EMAIL_RE.test(email)) return res.status(400).json({ error: 'invalid_email_format' });
      // Someone with this email is already on file: they are that person.
      const known = email ? (await supabase.from('contacts').select('id').eq('workspace_id', ws).eq('email', email).limit(1).maybeSingle()).data : null;
      if (known) {
        const linked = await linkMentions(supabase, ws, user, isAdmin, mentions, known.id, 'person');
        return res.status(200).json({ entity_id: known.id, kind, linked, existing: true, matched_on: 'email' });
      }
      // Their company: the account picked, else one we have by domain or by name, else a new one.
      let companyId = null;
      let companyName = text(f.company, 120);
      if (typeof f.company_id === 'string' && UUID.test(f.company_id)) {
        const { data: ex } = await supabase.from('companies').select('id, name').eq('workspace_id', ws).eq('id', f.company_id).maybeSingle();
        if (ex) { companyId = ex.id; companyName = ex.name; }
      }
      const typedDomain = text(f.domain, 120)?.replace(/^https?:\/\//i, '').replace(/^www\./i, '').toLowerCase().split('/')[0] ?? null;
      if (!companyId && typedDomain) {
        const { data: ex } = await supabase.from('companies').select('id, name').eq('workspace_id', ws).eq('domain', typedDomain).limit(1).maybeSingle();
        if (ex) { companyId = ex.id; companyName = ex.name; }
        else if (companyName) {
          companyId = (await supabase.from('companies').insert({ workspace_id: ws, name: companyName, domain: typedDomain }).select('id').single()).data?.id ?? null;
        }
      }
      if (!companyId && companyName) {
        const asDomain = /^(https?:\/\/)?(www\.)?[a-z0-9-]+(\.[a-z0-9-]+)+\/?$/i.test(companyName)
          ? companyName.replace(/^https?:\/\//i, '').replace(/^www\./i, '').toLowerCase().split('/')[0] : null;
        const { data: byDomain } = asDomain ? await supabase.from('companies').select('id, name').eq('workspace_id', ws).eq('domain', asDomain).limit(1).maybeSingle() : { data: null };
        const { data: byName } = byDomain || asDomain ? { data: null } : await supabase.from('companies').select('id, name').eq('workspace_id', ws).ilike('name', companyName).limit(1).maybeSingle();
        const ex = byDomain ?? byName;
        if (ex) { companyId = ex.id; companyName = ex.name; }
        else {
          const name = asDomain ? asDomain.split('.')[0].replace(/^\w/, c => c.toUpperCase()) : companyName;
          companyId = (await supabase.from('companies').insert({ workspace_id: ws, name, domain: asDomain }).select('id').single()).data?.id ?? null;
          companyName = name;
        }
      }
      const { data, error } = await supabase.from('contacts').insert({
        workspace_id: ws, first_name: first, last_name: text(f.last_name, 80), email, job_title: text(f.title, 120),
        company: companyName, company_id: companyId, linkedin_url: text(f.linkedin_url, 300), source: 'memory', created_by: user.id,
      }).select('id').single();
      if (error) {
        if (error.code === '23505') return res.status(409).json({ error: 'contact_already_exists' });
        throw error;
      }
      entityId = data.id;
      if (companyId) entityCompany = { id: companyId, name: companyName };
    }
    // The company they were put under was itself heard about on calls: those mentions are its too.
    if (kind === 'person' && entityCompany) {
      const { data: heardCo } = await supabase.from('memory_mentions').select('id, spoken_name, mention_kind, tier, method, standing, resolved_entity_id, source_kind, source_id, source_title, said_at, why, quote')
        .eq('workspace_id', ws).eq('owner_user_id', user.id).eq('mention_kind', 'company').eq('tier', 'unresolved').is('resolved_entity_id', null)
        .ilike('spoken_name', entityCompany.name).limit(100);
      if (heardCo?.length) await linkMentions(supabase, ws, user, isAdmin, heardCo, entityCompany.id, 'company').catch(e => console.warn('[memory unfiled] company mentions not linked:', e.message));
    }
    // Made by hand: a manual observation is what puts a person on the Contacts list (the contacts
    // view lists people with an interaction, a CRM id, a stage, or one made by hand).
    await recordObservation(supabase, { workspaceId: ws, entityId, kind: 'state', property: 'source', value: 'memory', source: 'manual', method: 'user_input' })
      .catch(e => console.warn('[memory unfiled] manual mark not recorded:', e.message));
    // Made by hand from what was said: personal to its maker until shared (GET-1143).
    await attributeRelationship(supabase, ws, entityId, user.id).catch(e => console.warn('[memory unfiled] owner not recorded:', e.message));
    const linked = await linkMentions(supabase, ws, user, isAdmin, mentions, entityId, kind);
    return res.status(201).json({ entity_id: entityId, kind, linked });
  } catch (err) {
    if (err instanceof MemoryConfirmError && REFUSED[err.code]) {
      const [status, error] = REFUSED[err.code];
      return res.status(status).json({ error });
    }
    console.error('[POST /api/memory/unfiled/create]', err);
    return res.status(500).json({ error: 'create_failed' });
  }
});

memoryApiRouter.post('/unfiled/dismiss', verifySupabaseAuth, async (req, res) => {
  try {
    const body = req.body ?? {};
    const c = await unfiledCaller(req, res, body.workspaceId);
    if (!c) return;
    const mentions = await ownUnfiled(c.supabase, body.workspaceId, c.user.id, body.mention_ids, null);
    if (!mentions.length) return res.json({ dismissed: 0 });
    // Kept, never deleted: marked as nothing to link, so it leaves the list.
    const { error } = await c.supabase.from('memory_mentions').update({ method: 'not_linkable' })
      .eq('workspace_id', body.workspaceId).eq('owner_user_id', c.user.id).in('id', mentions.map(m => m.id));
    if (error) throw error;
    return res.json({ dismissed: mentions.length });
  } catch (err) {
    console.error('[POST /api/memory/unfiled/dismiss]', err);
    return res.status(500).json({ error: 'dismiss_failed' });
  }
});

// POST /api/memory/review/groups/:id
//   { verdict: 'accept' }                 they are all the proposed record
//   { verdict: 'accept', entityId }       they are all this record
//   { verdict: 'reject' }                 they are not the proposed record (or: dismiss)
memoryApiRouter.post('/review/groups/:groupId', verifySupabaseAuth, async (req, res) => {
  try {
    const { groupId } = req.params;
    if (!UUID.test(groupId)) return res.status(400).json({ error: 'invalid_group_id' });
    const body = req.body ?? {};
    const verdict = body.verdict;
    const entityId = body.entityId ?? null;
    if (!['accept', 'reject'].includes(verdict) || (entityId !== null && !(typeof entityId === 'string' && UUID.test(entityId)))
      || (verdict === 'reject' && entityId)) {
      return res.status(400).json({ error: 'invalid_body', detail: "send { verdict: 'accept' }, { verdict: 'accept', entityId } or { verdict: 'reject' }" });
    }
    const supabase = getSupabaseClient();
    const { user } = await ensureUserAndTeam(req.user);
    const { data: g } = await supabase.from('memory_review_groups').select('id, workspace_id, owner_user_id').eq('id', groupId).maybeSingle();
    // Not a group: a single Probably mention from the same list, answered the same way.
    if (!g) return await answerMention(res, supabase, user, groupId, verdict, entityId);
    // Only the owner, and only while they are still in the workspace. Anyone else: not found.
    if (g.owner_user_id !== user.id) return res.status(404).json({ error: 'not_found' });
    const role = await memberRole(supabase, g.workspace_id, user.id);
    if (!role) return res.status(404).json({ error: 'not_found' });
    const isAdmin = ['owner', 'admin'].includes(role);
    if (verdict === 'reject') {
      const { rejectedEntityId } = await rejectReviewGroup(supabase, g.workspace_id, { groupId, userId: user.id });
      await afterAnswer(supabase, g.workspace_id, user.id, []);
      return res.json({ id: groupId, status: 'rejected', rejected_entity_id: rejectedEntityId });
    }
    // A merged record accepts as the one it was merged into.
    let target = null;
    if (entityId) {
      const ent = await canonicalEntity(supabase, entityId, g.workspace_id);
      if (!ent) return res.status(404).json({ error: 'record_not_found' });
      target = ent.id;
    }
    const done = await acceptReviewGroup(supabase, g.workspace_id, {
      groupId, userId: user.id, entityId: target, isAdmin,
      canSee: (id) => entityVisibleToMember(supabase, g.workspace_id, user.id, id, { isAdmin }),
    });
    await afterAnswer(supabase, g.workspace_id, user.id, []);
    return res.json({ id: groupId, status: 'accepted', resolved_entity_id: done.entityId, linked: done.linked });
  } catch (err) {
    if (err instanceof MemoryGroupError) {
      const [status, error] = { group_not_found: [404, 'not_found'], group_closed: [409, 'group_closed'], no_candidate: [422, 'no_candidate'] }[err.code];
      return res.status(status).json({ error });
    }
    if (err instanceof MemoryConfirmError && REFUSED[err.code]) {
      const [status, error] = REFUSED[err.code];
      return res.status(status).json({ error });
    }
    if (err?.status === 503) return res.status(503).json({ error: 'access_unavailable' });
    console.error('[POST /api/memory/review/groups/:id]', err);
    return res.status(500).json({ error: 'answer_failed' });
  }
});

/** A Review item that is one name's Probably mentions (its id the newest one's): accept confirms all of
 *  them onto the pick (or `entityId`), reject is "Not them" for all of them, remembered. The same rules
 *  as POST /:mentionId/confirm. */
async function answerMention(res, supabase, user, mentionId, verdict, entityId) {
  const { data: m } = await supabase.from('memory_mentions').select('id, workspace_id, owner_user_id, mention_kind, spoken_name, tier, resolved_entity_id')
    .eq('id', mentionId).maybeSingle();
  if (!m || m.owner_user_id !== user.id) return res.status(404).json({ error: 'not_found' });
  const role = await memberRole(supabase, m.workspace_id, user.id);
  if (!role) return res.status(404).json({ error: 'not_found' });
  const isAdmin = ['owner', 'admin'].includes(role);
  if (m.tier !== 'probably' || !m.resolved_entity_id) return res.status(409).json({ error: 'group_closed' });
  let target = null;
  if (verdict === 'accept') {
    const ent = await canonicalEntity(supabase, entityId ?? m.resolved_entity_id, m.workspace_id);
    if (!ent) return res.status(404).json({ error: 'record_not_found' });
    target = ent.id;
  }
  const done = await answerReviewMention(supabase, m.workspace_id, {
    mentionId, userId: user.id, verdict, entityId: target, isAdmin,
    canSee: (id) => entityVisibleToMember(supabase, m.workspace_id, user.id, id, { isAdmin }),
  });
  await afterAnswer(supabase, m.workspace_id, user.id, done.names);
  if (verdict === 'reject') return res.json({ id: mentionId, status: 'rejected', rejected_entity_id: done.entityId, unlinked: done.unlinked });
  return res.json({ id: mentionId, status: 'accepted', resolved_entity_id: done.entityId, linked: done.linked });
}

/** Why a confirm or reject was refused → status and code. Someone else's mention, or a record the
 *  caller may not open, reads as not found: it says nothing about what exists. */
const REFUSED = {
  mention_not_found: [404, 'not_found'],
  not_your_mention: [404, 'not_found'],
  record_not_found: [404, 'record_not_found'],
  record_not_visible: [404, 'record_not_found'],
  kind_mismatch: [422, 'kind_mismatch'],
  not_linkable: [422, 'not_linkable'],
  not_linked: [409, 'not_linked'],
};

// POST /api/memory/:mentionId/confirm
//   { entityId }                        this mention is that record: link it, learn the alias
//   { entityId: null, verdict: 'not_this' }  it is not the record it is linked to: unlink it
memoryApiRouter.post('/:mentionId/confirm', verifySupabaseAuth, async (req, res) => {
  try {
    const { mentionId } = req.params;
    if (!UUID.test(mentionId)) return res.status(400).json({ error: 'invalid_mention_id' });
    const body = req.body ?? {};
    const reject = body.entityId === null && body.verdict === 'not_this';
    if (!reject && !(typeof body.entityId === 'string' && UUID.test(body.entityId))) {
      return res.status(400).json({ error: 'invalid_body', detail: "send { entityId } or { entityId: null, verdict: 'not_this' }" });
    }
    const supabase = getSupabaseClient();
    const { user } = await ensureUserAndTeam(req.user);

    const { data: m } = await supabase.from('memory_mentions').select('id, workspace_id, owner_user_id, mention_kind, spoken_name, tier, method, match_kind, resolved_entity_id')
      .eq('id', mentionId).maybeSingle();
    // Only the owner, and only while they are still in the workspace. Anyone else: not found.
    if (!m || m.owner_user_id !== user.id) return res.status(404).json({ error: 'not_found' });
    const role = await memberRole(supabase, m.workspace_id, user.id);
    if (!role) return res.status(404).json({ error: 'not_found' });
    const isAdmin = ['owner', 'admin'].includes(role);

    // Only a question the resolver asked (a Probably pick, or a link it made from history) is an answer.
    const asked = isAskedQuestion(m) && m.resolved_entity_id;
    if (reject) {
      const { rejectedEntityId, unlinked } = await rejectMention(supabase, m.workspace_id, { mentionId, userId: user.id });
      if (asked) await recordReviewAnswer(supabase, m.workspace_id, { userId: user.id, matchKind: m.match_kind, verdict: 'no', entityId: rejectedEntityId, mentionIds: [mentionId, ...unlinked] });
      if (m.spoken_name) await afterAnswer(supabase, m.workspace_id, user.id, [m.spoken_name]);
      return res.json({ id: mentionId, tier: 'unresolved', resolved_entity_id: null, rejected_entity_id: rejectedEntityId });
    }
    // A merged record confirms as the one it was merged into.
    const ent = await canonicalEntity(supabase, body.entityId, m.workspace_id);
    if (!ent) return res.status(404).json({ error: 'record_not_found' });
    const { alias } = await confirmMention(supabase, m.workspace_id, {
      mentionId, entityId: ent.id, kind: m.mention_kind, userId: user.id, isAdmin,
      canSee: (id) => entityVisibleToMember(supabase, m.workspace_id, user.id, id, { isAdmin }),
    });
    if (asked) await recordReviewAnswer(supabase, m.workspace_id, { userId: user.id, matchKind: m.match_kind, verdict: ent.id === m.resolved_entity_id ? 'yes' : 'no', entityId: m.resolved_entity_id, mentionIds: [mentionId] });
    // The new alias settles the caller's other open mentions of the same name (GET-1152, cold start).
    if (m.spoken_name) await afterAnswer(supabase, m.workspace_id, user.id, [m.spoken_name]);
    return res.json({
      id: mentionId, tier: 'linked', resolved_entity_id: ent.id,
      alias: alias ? { spoken: alias.spoken, scope_entity_id: alias.scope_entity_id } : null,
    });
  } catch (err) {
    if (err instanceof MemoryConfirmError && REFUSED[err.code]) {
      const [status, error] = REFUSED[err.code];
      return res.status(status).json({ error });
    }
    if (err?.status === 503) return res.status(503).json({ error: 'access_unavailable' });
    console.error('[POST /api/memory/:id/confirm]', err);
    return res.status(500).json({ error: 'confirm_failed' });
  }
});

// GET /api/memory/:entityId?filter=all|calls|email|dms|slack|agents
/** Facts filed on OTHER records that name this one (fact_entities), as Memory rows (GET-1287). Read
 *  as the viewer: a personal fact stays its owner's, a record they may not open stays out. */
export function factAboutRow(c, spoken, who) {
  const m = c.value?.metadata ?? {};
  const ref = String(m.source_ref ?? '');
  const channel = /email|gmail|outlook/i.test(ref) ? 'email' : /slack/i.test(ref) ? 'slack' : 'call';
  return {
    id: `fact:${c.id}`, about_entity_id: null, spoken_name: spoken ?? '', kind: 'fact',
    source: { kind: 'fact', id: ref || c.id, channel, title: m.source_title ?? null, document_id: null },
    said_at: c.valid_from ?? c.computed_at ?? null, happened_at: null, share: 'main',
    why: String(c.value?.content ?? '').trim(), quote: m.quote ?? null, speaker: who, speaker_uncertain: false,
    lines: null, tier: 'linked', standing: null, visibility: m.visibility ?? null, auto: false, mine: false,
  };
}

export async function factsAboutRows(supabase, ws, entityId, req, ctx) {
  const { data: links, error } = await supabase.from('fact_entities').select('claim_id, spoken').eq('workspace_id', ws)
    .eq('entity_id', entityId).is('archived_at', null).limit(2000);
  if (error) throw error;
  if (!links?.length) return [];
  const spokenOf = new Map(links.map(l => [l.claim_id, l.spoken]));
  const claims = [];
  const ids = [...spokenOf.keys()];
  for (let i = 0; i < ids.length; i += 200) {
    const { data, error: e } = await supabase.from('claims').select('id, entity_id, value, valid_from, computed_at').eq('workspace_id', ws)
      .in('id', ids.slice(i, i + 200)).is('invalid_at', null).like('property', 'note.%');
    if (e) throw e;
    claims.push(...(data ?? []));
  }
  // A fact on another record that names this one is that record's: on a closed workspace, only the
  // ones in the caller's book (GET-1757).
  const opens = await openableIds(supabase, ws, req, claims.map(c => c.entity_id));
  const [ours, names] = await Promise.all([memoryTopics.ourPeople(supabase, ws).catch(() => []), recordNamesFor(supabase, ws, claims.map(c => c.entity_id))]);
  const people = { ours, records: names };
  const us = (await memoryTopics.companyName(supabase, ws).catch(() => null)) || 'us';
  return claims
    .filter(c => c.entity_id !== entityId && opens.has(c.entity_id) && factVisible(c.value?.metadata, ctx) && !memoryTopics.isBookkeeping(c.value) && !c.value?.metadata?.doc_type
      // Named in the fact itself, not only in its background context.
      && memoryTopics.namesInText(c.value?.content, spokenOf.get(c.id)))
    .map(c => factAboutRow(c, spokenOf.get(c.id), memoryTopics.whoSaid({ metadata: { ...(c.value?.metadata ?? {}), voiced_by_contact_id: c.value?.metadata?.voiced_by_contact_id ?? c.entity_id } }, people, us)));
}

async function recordNamesFor(supabase, ws, ids) {
  const list = [...new Set(ids.filter(Boolean))];
  if (!list.length) return new Map();
  const [p, co] = await Promise.all([
    supabase.from('contacts').select('id, first_name, last_name, email').eq('workspace_id', ws).in('id', list),
    supabase.from('companies').select('id, name, domain').eq('workspace_id', ws).in('id', list),
  ]);
  return new Map([...(p.data ?? []).map(x => [x.id, [x.first_name, x.last_name].filter(Boolean).join(' ') || x.email]), ...(co.data ?? []).map(x => [x.id, x.name || x.domain])]);
}

memoryApiRouter.get('/:entityId', verifySupabaseAuth, async (req, res) => {
  try {
    const { entityId } = req.params;
    if (!UUID.test(entityId)) return res.status(400).json({ error: 'invalid_entity_id' });
    const filter = String(req.query.filter ?? 'all').toLowerCase();
    if (!(filter in MEMORY_FILTERS)) return res.status(400).json({ error: 'invalid_filter' });
    const supabase = getSupabaseClient();
    const { user } = await ensureUserAndTeam(req.user);

    const open = await openableRecord(supabase, entityId, user.id);
    if (!open) return res.status(404).json({ error: 'not_found' });
    const { ent, isAdmin } = open;

    const rows = await listEntityMemory(supabase, ent.workspace_id, ent.id, { viewerUserId: user.id, filter, isAdmin });
    // `mine`: only the owner may answer Yes or Not them on a row.
    const out = rows.map(r => ({ ...memoryRowOut(r), mine: r.owner_user_id === user.id }));
    // Facts said about them on other records' calls (GET-1287): "Bennet will ask Dom to help with
    // leads", said to Rhea, is about Soren. The same links the relationship graph draws.
    if (filter === 'all' || filter === 'calls') {
      const ctx = viewerReadContext({ ...req, memberUserId: user.id, internalUserId: user.id }, ent.workspace_id);
      const extra = await factsAboutRows(supabase, ent.workspace_id, ent.id, req, ctx).catch((err) => { console.warn('[memory] facts about', err.message); return []; });
      const seen = new Set(out.map(r => String(r.why ?? '').toLowerCase()));
      out.push(...extra.filter(r => !seen.has(String(r.why).toLowerCase())));
    }
    out.sort((a, b) => String(b.said_at ?? '').localeCompare(String(a.said_at ?? '')));
    return res.json({ entity_id: ent.id, rows: out });
  } catch (err) {
    if (err?.status === 503) return res.status(503).json({ error: 'access_unavailable' });
    console.error('[GET /api/memory]', err);
    return res.status(500).json({ error: 'load_failed' });
  }
});
