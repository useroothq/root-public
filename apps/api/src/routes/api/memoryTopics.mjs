// /api/memory-topics (GET-1275): what we talk about with a record, by topic, and the workspace's
// memory as a constellation. See lib/memoryTopics.mjs.
//
//   GET  /record?workspaceId=&entityId=   { topics, pending, building }   the Profile's topics
//   POST /record/build { workspaceId, entityId }                          consolidate now (writers)
//   GET  /constellation?workspaceId=      { topics, beliefs }             the Memory page's graph
//   GET  /topics?workspaceId=             { topics }                      the Memory page's list (GET-1276)
//   GET  /home?workspaceId=               { counts, graph, changes, new_topics, moves }   Home (GET-1361)
//   GET  /topic/:id?workspaceId=          { name, summary, records… }     one topic's page (GET-1276)
//   POST /changed { workspaceId, text, entityId? | topicId?, visibility? }  "This changed": a note that
//        enters memory as a newly heard fact from the caller (GET-1359)
//
// Members read what they may open: a belief shows only when the viewer can read the facts behind it
// (factVisible, the same rule as the Graph) and the record is not someone else's personal one.
// A page load never waits on the model: it gets what is built, and starts a build in the background
// when the record has facts no topic covers yet.

import { Router } from 'express';
import { factVisible, getSupabaseClient, crmPersonalContacts, crmFriendFactVisible, memoryVisibility } from '@useroothq/core';
import { viewerReadContext } from '../../lib/messagePrivacy.mjs';
import { verifySupabaseAuth } from '../../middleware/supabaseAuth.mjs';
import { isWorkspaceMember, canWrite } from '../../lib/authz.mjs';
import { requestHidden, requestBook } from '../../lib/visibility.mjs';
import { createMessage, messageText } from '../../lib/llm.mjs';
import { memoryTopics, affiliations } from '@useroothq/core';
import { addChangeNote, NOTE_MAX } from '../../lib/changeNote.mjs';
import { homeMemory } from '../../lib/homeMemory.mjs';
const { consolidateRecord, constellation, pendingCount, recordTopics, topicList, topicPage, refreshTopicSummary, beliefVisible, loadFactsById } = memoryTopics;
import { getLinearClient } from '../../providers/linear.mjs';
import { sendPointToLinear } from '../../lib/pulseLinear.mjs';
import { appUrl } from '../../lib/linearSend.mjs';

export const memoryTopicsApiRouter = Router();
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const must = ({ data, error }) => { if (error) throw error; return data ?? []; };

const building = new Set();
const lastTry = new Map();
const RETRY_MS = 10 * 60 * 1000;

async function caller(req, res, { write = false } = {}) {
  const ws = String(req.query.workspaceId ?? req.body?.workspaceId ?? '');
  if (!UUID.test(ws)) { res.status(400).json({ error: 'workspaceId_required' }); return null; }
  const db = getSupabaseClient();
  if (!req.internalUserId || !await isWorkspaceMember(db, ws, req.internalUserId)) { res.status(403).json({ error: 'not_a_member' }); return null; }
  if (write && !await canWrite(db, ws, req.internalUserId)) { res.status(403).json({ error: 'read_only' }); return null; }
  return { db, ws };
}

function asker(ws) {
  return async (prompt, feature) => {
    try {
      const msg = await createMessage({
        meter: { workspaceId: ws }, feature, max_tokens: 8000,
        // MEMORY_TOPICS_MODEL picks the model, as in the worker; else the extraction tier.
        model: (process.env.MEMORY_TOPICS_MODEL || '').trim() || undefined,
        accept: (t) => t.includes('{'),
        messages: [{ role: 'user', content: prompt }],
      });
      return messageText(msg) || null;
    } catch (err) {
      console.warn(`[MEMORY_TOPICS] ${feature} failed:`, err.message);
      return null;
    }
  };
}

function build(db, ws, entityId) {
  if (building.has(entityId)) return false;
  building.add(entityId);
  lastTry.set(entityId, Date.now());
  consolidateRecord(db, ws, entityId, { ask: asker(ws), log: (m) => console.log(`[MEMORY_TOPICS] ${entityId} ${m}`) })
    .then(c => console.log(`[MEMORY_TOPICS] ${entityId} built`, JSON.stringify(c)))
    .catch(err => console.warn(`[MEMORY_TOPICS] ${entityId} build failed:`, err.message))
    .finally(() => building.delete(entityId));
  return true;
}

memoryTopicsApiRouter.get('/record', verifySupabaseAuth, async (req, res) => {
  try {
    const c = await caller(req, res);
    if (!c) return;
    const entityId = String(req.query.entityId ?? '');
    if (!UUID.test(entityId)) return res.status(400).json({ error: 'entityId_required' });
    if ((await requestHidden(c.db, c.ws, req)).has(entityId)) return res.status(404).json({ error: 'not_found' });
    // About them and fed by them (GET-1277): each belief checked on the facts behind it, wherever they are
    // filed, with the reader's full check (GET-1392), the same as Pulse focus.
    const [topics, pending] = await Promise.all([
      readerRecordTopics(c, req, entityId),
      pendingCount(c.db, c.ws, entityId),
    ]);
    if (pending > 0 && !building.has(entityId) && Date.now() - (lastTry.get(entityId) ?? 0) > RETRY_MS && await canWrite(c.db, c.ws, req.internalUserId)) {
      build(c.db, c.ws, entityId);
    }
    return res.json({ topics, pending, building: building.has(entityId) });
  } catch (err) {
    console.error('[GET /api/memory-topics/record]', err);
    return res.status(500).json({ error: 'load_failed' });
  }
});

memoryTopicsApiRouter.post('/record/build', verifySupabaseAuth, async (req, res) => {
  try {
    const c = await caller(req, res, { write: true });
    if (!c) return;
    const entityId = String(req.body?.entityId ?? '');
    if (!UUID.test(entityId)) return res.status(400).json({ error: 'entityId_required' });
    if ((await requestHidden(c.db, c.ws, req)).has(entityId)) return res.status(404).json({ error: 'not_found' });
    const started = build(c.db, c.ws, entityId);
    return res.json({ started, building: true });
  } catch (err) {
    console.error('[POST /api/memory-topics/record/build]', err);
    return res.status(500).json({ error: 'build_failed' });
  }
});

/**
 * The reader's full check on one fact (GET-1392): its record (the book, a teammate's personal record, a CRM
 * friend) and its own flag. The memory rule (beliefVisible) and the quote rule (recordTopics) are applied on
 * top. `blocked(f)`: hidden by its record; `canSee(f)`: may be read. viewerScope uses the same check for the
 * whole workspace.
 */
export async function readerFactRule(c, req) {
  const ctx = viewerReadContext(req, c.ws);
  // Accounts "Owners only" (GET-1284): a member reads facts on the records in their own book.
  const [book, crmPersonal] = await Promise.all([requestBook(c.db, c.ws, req), crmPersonalContacts(c.db, c.ws)]);
  // A CRM friend shares only their CRM fields (G13): facts heard off a sale stay their owner's.
  const crmOk = (f) => crmFriendFactVisible(f.entity_id, f.metadata, ctx, crmPersonal);
  const blocked = (f) => !((!book || book.has(f.entity_id)) && crmOk(f));
  return { ctx, book, viewerUserId: ctx.viewerUserId ?? null, blocked, crmOk, canSee: (f) => !blocked(f) && factVisible(f.metadata, ctx) };
}

/**
 * One record's topics (its Profile, Pulse focus) as this reader may see them (GET-1392): one helper for both,
 * so the app and an agent read the same. Pass the reader's viewerScope when it is already loaded.
 */
export async function readerRecordTopics(c, req, entityId, scope = null) {
  if (scope) {
    return recordTopics(c.db, c.ws, entityId, { canSee: (_m, f) => scope.visibleFacts.has(f.id), blocked: (f) => scope.blockedFacts.has(f.id),
      viewerUserId: scope.viewerUserId });
  }
  const rule = await readerFactRule(c, req);
  return recordTopics(c.db, c.ws, entityId, { canSee: (_m, f) => rule.canSee(f), blocked: rule.blocked, viewerUserId: rule.viewerUserId });
}

/** What this viewer may read across the workspace: fact ids, records hidden from them, and names.
 *  Shared with GET /v2/pulse (GET-1284), so an agent reads exactly what its person reads. */
export async function viewerScope(c, req) {
  const { ctx, book, blocked, crmOk } = await readerFactRule(c, req);
  const hiddenPrivate = await requestHidden(c.db, c.ws, req);
  // Shared memory is the team's (GET-1774): on "Owners only" a fact on an account outside the reader's book
  // still feeds the patterns. The point and the fact's text show; the account is not named or linked (it is
  // in `hidden`) and the fact carries no quote (anonFacts). A teammate's personal record and a CRM friend
  // still block, and a personal fact still follows factVisible. The record page stays closed (its own gate).
  const anonFacts = new Set();
  const outsideBook = (f) => !!book && !book.has(f.entity_id) && !hiddenPrivate.has(f.entity_id) && crmOk(f);
  // blockedFacts (2026-11-17): facts hidden by their RECORD (a teammate's personal record, outside the book,
  // a CRM friend), not by their own flag. Only these hide a shared point; a private fact behind it just
  // stays out of its sources. factOwner: whose conversation each fact came from, for "from Dana's call".
  const visibleFacts = new Set(), currentFacts = new Set(), blockedFacts = new Set();
  const factOwner = new Map();
  const factRecord = new Map();   // fact → the record it is filed on: where a workspace belief came from
  for (let from = 0; from < 40000; from += 1000) {
    const rows = must(await c.db.from('claims').select('id, entity_id, value').eq('workspace_id', c.ws).like('property', 'note.%')
      .is('invalid_at', null).is('value->metadata->>doc_type', null).range(from, from + 999));
    for (const r of rows) {
      currentFacts.add(r.id); factRecord.set(r.id, r.entity_id);
      const meta = r.value?.metadata;
      if (meta?.owner_user_id) factOwner.set(r.id, { owner: meta.owner_user_id, channel: memoryVisibility.channelOf(meta) });
      const fact = { entity_id: r.entity_id, metadata: meta };
      if (outsideBook(fact)) { if (factVisible(meta, ctx)) { visibleFacts.add(r.id); anonFacts.add(r.id); } }
      else if (blocked(fact)) blockedFacts.add(r.id);
      else if (factVisible(meta, ctx)) visibleFacts.add(r.id);
    }
    if (rows.length < 1000) break;
  }
  const [people, companies, memberNames] = await Promise.all([
    c.db.from('contacts').select('id, first_name, last_name, email, photo_url').eq('workspace_id', c.ws).limit(10000).then(must),
    c.db.from('companies').select('id, name, domain').eq('workspace_id', c.ws).limit(10000).then(must),
    memberNamesOf(c.db, c.ws),
  ]);
  const hidden = book ? new Set([...people, ...companies].map(r => r.id).filter(id => !book.has(id)).concat([...hiddenPrivate])) : hiddenPrivate;
  const names = new Map([
    ...people.map(p => [p.id, [p.first_name, p.last_name].filter(Boolean).join(' ') || p.email]),
    ...companies.map(co => [co.id, co.name || co.domain]),
  ]);
  const kinds = new Map([...people.map(p => [p.id, 'person']), ...companies.map(co => [co.id, 'company'])]);
  // What a face is drawn from on the topic page (GET-1283): the photo, else the email or domain.
  const faces = new Map([...people.map(p => [p.id, { email: p.email ?? null, photo_url: p.photo_url ?? null }]), ...companies.map(co => [co.id, { domain: co.domain ?? null }])]);
  return { visibleFacts, currentFacts, blockedFacts, anonFacts, hidden, names, kinds, faces, factRecord, factOwner, memberNames,
    viewerUserId: ctx.viewerUserId ?? null };
}

/** Members' first names, for "from Dana's call" (2026-11-17). */
async function memberNamesOf(db, ws) {
  const { data } = await db.from('workspace_members').select('user_id, users(name, email)').eq('workspace_id', ws);
  return new Map((data ?? []).map(m => [m.user_id, String(m.users?.name || m.users?.email?.split('@')[0] || '').trim().split(/\s+/)[0] || null]).filter(([, n]) => n));
}

memoryTopicsApiRouter.get('/constellation', verifySupabaseAuth, async (req, res) => {
  try {
    const c = await caller(req, res);
    if (!c) return;
    return res.json(await constellation(c.db, c.ws, await viewerScope(c, req)));
  } catch (err) {
    console.error('[GET /api/memory-topics/constellation]', err);
    return res.status(500).json({ error: 'load_failed' });
  }
});

// GET /home: Home's Memory card and What changed (GET-1361), with the Memory page's visibility rules.
memoryTopicsApiRouter.get('/home', verifySupabaseAuth, async (req, res) => {
  try {
    const c = await caller(req, res);
    if (!c) return;
    const scope = await viewerScope(c, req);
    return res.json(await homeMemory(c.db, c.ws, { scope, ctx: viewerReadContext(req, c.ws), userId: req.internalUserId ?? null }));
  } catch (err) {
    console.error('[GET /api/memory-topics/home]', err);
    return res.status(500).json({ error: 'load_failed' });
  }
});

// GET /topics: the workspace's topics the viewer may see, most recently talked about first.
memoryTopicsApiRouter.get('/topics', verifySupabaseAuth, async (req, res) => {
  try {
    const c = await caller(req, res);
    if (!c) return;
    return res.json({ topics: await topicList(c.db, c.ws, await viewerScope(c, req)) });
  } catch (err) {
    console.error('[GET /api/memory-topics/topics]', err);
    return res.status(500).json({ error: 'load_failed' });
  }
});

// GET /topic/:id: the topic's page (where it stands, what changed, what is open) and what each
// record said. A page behind its beliefs is rewritten in the background; the next load has it.
const writingPage = new Set();
memoryTopicsApiRouter.get('/topic/:id', verifySupabaseAuth, async (req, res) => {
  try {
    const c = await caller(req, res);
    if (!c) return;
    const id = String(req.params.id ?? '');
    if (!UUID.test(id)) return res.status(400).json({ error: 'topic_required' });
    const scope = await viewerScope(c, req);
    const page = await topicPage(c.db, c.ws, id, scope);
    if (!page) return res.status(404).json({ error: 'not_found' });
    const faced = (p) => ({ ...p, from: p.from.map(r => ({ ...r, kind: scope.kinds.get(r.id) ?? null, ...(scope.faces.get(r.id) ?? {}) })) });
    page.points = page.points.map(faced);
    page.only_you = (page.only_you ?? []).map(faced);
    // Who left the company this topic is named after (GET-1359): Key people mark them "left". Only
    // changes this viewer may see, the same rule as the facts they came from.
    const people = [...new Set(page.points.flatMap(p => p.from.filter(f => f.kind === 'person').map(f => f.id)))];
    if (people.length) {
      const ctx = viewerReadContext(req, c.ws);
      const folded = affiliations.foldAffiliations(await affiliations.loadAffiliations(c.db, c.ws, { personIds: people }), (v) => factVisible(v, ctx));
      page.points = affiliations.markLeft(page.points, folded, page.name);
    }
    if (page.stale && !writingPage.has(id)) {
      writingPage.add(id);
      refreshTopicSummary(c.db, c.ws, id, { ask: asker(c.ws), names: scope.names })
        .catch(err => console.warn('[MEMORY_TOPICS] page failed:', err.message))
        .finally(() => writingPage.delete(id));
    }
    return res.json({ ...page, writing: writingPage.has(id) });
  } catch (err) {
    console.error('[GET /api/memory-topics/topic]', err);
    return res.status(500).json({ error: 'load_failed' });
  }
});

// POST /point/:id/linear { workspaceId, teamId? } (GET-1299): a Feature ask, Bug or Friction point
// becomes a Linear issue, or returns the one a previous send filed. Only what the sender may read
// goes into it.
const LINEAR_ERRORS = {
  linear_not_connected: 'Linear is not connected. An owner or admin connects it under Integrations.',
  provider_not_configured: 'Linear is not connected. An owner or admin connects it under Integrations.',
  linear_reconnect_required: 'The Linear connection expired. Reconnect it under Integrations.',
  linear_token_failed: 'Linear refused the stored connection. Reconnect it under Integrations.',
  linear_unauthorized: 'Linear refused the stored connection. Reconnect it under Integrations.',
};
memoryTopicsApiRouter.post('/point/:id/linear', verifySupabaseAuth, async (req, res) => {
  try {
    const c = await caller(req, res, { write: true });
    if (!c) return;
    const id = String(req.params.id ?? '');
    if (!UUID.test(id)) return res.status(400).json({ error: 'point_required' });
    const [b] = must(await c.db.from('memory_beliefs').select('id, topic_id, text, tags, source_claim_ids, status, audience, memory_topics(name)')
      .eq('workspace_id', c.ws).eq('id', id).limit(1));
    const scope = await viewerScope(c, req);
    if (!b || b.status !== 'current' || !beliefVisible(b, scope.visibleFacts, scope.currentFacts, scope.blockedFacts)) return res.status(404).json({ error: 'not_found' });
    const facts = await loadFactsById(c.db, c.ws, b.source_claim_ids ?? []);
    const sources = [...facts.values()].filter(f => scope.visibleFacts.has(f.id)).sort((x, y) => String(y.said_at).localeCompare(String(x.said_at)));
    const from = [...new Set(sources.map(f => f.entity_id).filter(e => e && !scope.hidden.has(e)))].map(e => ({ id: e, name: scope.names.get(e) ?? null }));
    let client;
    try { client = await getLinearClient(c.db, c.ws); } catch (e) {
      const msg = LINEAR_ERRORS[e?.code];
      if (msg) return res.status(409).json({ error: e.code === 'provider_not_configured' ? 'linear_not_connected' : e.code, message: msg });
      throw e;
    }
    const want = req.body?.teamId ? String(req.body.teamId) : null;
    if (want && !client.teams.some(t => t.id === want)) return res.status(400).json({ error: 'unknown_team', teams: client.teams });
    const teamId = want || client.defaultTeamId || (client.teams.length === 1 ? client.teams[0].id : null);
    if (!teamId) return res.status(409).json({ error: 'linear_team_required', message: 'Pick the Linear team new issues go to, under Integrations.', teams: client.teams });
    const out = await sendPointToLinear({ id: b.id, topic_id: b.topic_id, topic: b.memory_topics?.name ?? 'Pulse', text: b.text, tags: b.tags ?? [], from, sources },
      { gql: client.gql, teamId, appUrl: appUrl() });
    return res.status(out.status).json(out.body);
  } catch (err) {
    console.error('[POST /api/memory-topics/point/linear]', err);
    return res.status(502).json({ error: 'linear_error', message: `Linear said: ${err.message}` });
  }
});

// GET /point/:id/sources (GET-1312): the facts behind one point, for the card shown on hover. Only
// facts this viewer may read; a point they can't see is not found.
memoryTopicsApiRouter.get('/point/:id/sources', verifySupabaseAuth, async (req, res) => {
  try {
    const c = await caller(req, res);
    if (!c) return;
    const id = String(req.params.id ?? '');
    if (!UUID.test(id)) return res.status(400).json({ error: 'point_required' });
    const [b] = must(await c.db.from('memory_beliefs').select('id, source_claim_ids, status, audience').eq('workspace_id', c.ws).eq('id', id).limit(1));
    const scope = await viewerScope(c, req);
    if (!b || b.status !== 'current' || !beliefVisible(b, scope.visibleFacts, scope.currentFacts, scope.blockedFacts)) return res.status(404).json({ error: 'not_found' });
    const facts = await loadFactsById(c.db, c.ws, b.source_claim_ids ?? []);
    return res.json({ sources: memoryTopics.pointSources(facts, scope) });
  } catch (err) {
    console.error('[GET /api/memory-topics/point/sources]', err);
    return res.status(500).json({ error: 'load_failed' });
  }
});

// PATCH /point/:id/tags { workspaceId, tags } (GET-1304): set a point's kinds by hand. The model's guess
// is a starting point; a co-founder's internal review is not an Objection because the model said so.
memoryTopicsApiRouter.patch('/point/:id/tags', verifySupabaseAuth, async (req, res) => {
  try {
    const c = await caller(req, res, { write: true });
    if (!c) return;
    const id = String(req.params.id ?? '');
    if (!UUID.test(id)) return res.status(400).json({ error: 'point_required' });
    if (!Array.isArray(req.body?.tags)) return res.status(400).json({ error: 'tags_required' });
    const tags = memoryTopics.normTags(req.body.tags);
    const [b] = must(await c.db.from('memory_beliefs').select('id, source_claim_ids, status, audience').eq('workspace_id', c.ws).eq('id', id).limit(1));
    const scope = await viewerScope(c, req);
    if (!b || b.status !== 'current' || !beliefVisible(b, scope.visibleFacts, scope.currentFacts, scope.blockedFacts)) return res.status(404).json({ error: 'not_found' });
    must(await c.db.from('memory_beliefs').update({ tags }).eq('id', id).select('id'));
    return res.json({ id, tags });
  } catch (err) {
    console.error('[PATCH /api/memory-topics/point/tags]', err);
    return res.status(500).json({ error: 'save_failed' });
  }
});

// POST /changed { workspaceId, text, entityId? | topicId?, visibility?: 'shared' | 'personal' } (GET-1359):
// "This changed". The note is filed as a fact said now by the caller, on the record (or, for a topic,
// on the workspace with the topic as context), and that record is consolidated right away, so the
// belief it changes moves to history the normal way. Visibility defaults to the record's.
memoryTopicsApiRouter.post('/changed', verifySupabaseAuth, async (req, res) => {
  try {
    const c = await caller(req, res, { write: true });
    if (!c) return;
    const text = typeof req.body?.text === 'string' ? req.body.text.trim() : '';
    if (!text) return res.status(400).json({ error: 'text_required' });
    if (text.length > NOTE_MAX) return res.status(400).json({ error: 'text_too_long', max: NOTE_MAX });
    const entityId = req.body?.entityId ? String(req.body.entityId) : null;
    const topicId = req.body?.topicId ? String(req.body.topicId) : null;
    if (!entityId === !topicId) return res.status(400).json({ error: 'entity_or_topic_required' });
    if ((entityId && !UUID.test(entityId)) || (topicId && !UUID.test(topicId))) return res.status(400).json({ error: 'invalid_id' });
    const visibility = ['shared', 'personal'].includes(req.body?.visibility) ? req.body.visibility : null;
    let topic = null;
    if (topicId) {
      [topic] = must(await c.db.from('memory_topics').select('id, name').eq('workspace_id', c.ws).eq('id', topicId).limit(1));
      if (!topic) return res.status(404).json({ error: 'not_found' });
    } else if ((await requestHidden(c.db, c.ws, req)).has(entityId)) {
      return res.status(404).json({ error: 'not_found' });
    }
    const { data: user } = await c.db.from('users').select('id, name, email').eq('id', req.internalUserId).maybeSingle();
    const out = await addChangeNote(c.db, c.ws, { text, user: user ?? { id: req.internalUserId }, entityId, topic, visibility });
    build(c.db, c.ws, out.entityId);
    return res.status(201).json({ fact: { id: out.fact?.id ?? null, content: text, said_at: out.fact?.said_at ?? new Date().toISOString() },
      visibility: out.visibility, building: building.has(out.entityId) });
  } catch (err) {
    console.error('[POST /api/memory-topics/changed]', err);
    return res.status(500).json({ error: 'save_failed' });
  }
});
