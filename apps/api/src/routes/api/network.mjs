// /api/network (GET-1174): the people and accounts we know and what connects them, for the Graph
// panel, and the links that make it: which records a fact names, and typed relationships.
//
//   GET  /                          ?center=<id>&depth=1..3 (or all=1)  { nodes, edges }
//   GET  /evidence?a=&b=            the relationships between two records and the facts that connect them
//   GET  /fact-links?ids=a,b        the records each fact names: { links: { [claimId]: [{ id, name, kind, method }] } }
//   POST /fact-link                 { claim_id, entity_id }  a person links a fact to a record
//   POST /fact-link/remove          { claim_id, entity_id }  archived, kept
//   POST /relationship              { from, to, type }       a typed link (co-founder, advisor, employer…)
//   POST /relationship/remove       { from, to, type }       closed (valid_to), kept
//   POST /backfill                  find the records every fact names, from its text (admins)
//
// Members read and link only what they may open (requestUnopenable: someone else's personal records,
// and on a closed workspace everything outside their book, GET-1757); writers link. Session-authed, like the rest of /api.

import { nameFromDomain } from '../../lib/accountName.mjs';
import { Router } from 'express';
import { factVisible, getSupabaseClient } from '@useroothq/core';
import { viewerReadContext } from '../../lib/messagePrivacy.mjs';
import { verifySupabaseAuth } from '../../middleware/supabaseAuth.mjs';
import { isWorkspaceAdmin, isWorkspaceMember, canWrite } from '../../lib/authz.mjs';
// A failed private-records lookup is an error, never "nothing hidden" (GET-1269).
import { requestUnopenable, requestBook, requestOpens, openableIds } from '../../lib/visibility.mjs';
import { RELATIONSHIP_TYPES, relType, relLabel, nameIndex, namesIn, buildNetwork, around, suggestRelationships } from '../../lib/network.mjs';

export const networkApiRouter = Router();
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CHUNK = 200;
const must = ({ data, error }) => { if (error) throw error; return data ?? []; };

async function caller(req, res, { write = false, admin = false } = {}) {
  const ws = String(req.query.workspaceId ?? req.body?.workspaceId ?? '');
  if (!UUID.test(ws)) { res.status(400).json({ error: 'workspaceId_required' }); return null; }
  const db = getSupabaseClient();
  if (!req.internalUserId || !await isWorkspaceMember(db, ws, req.internalUserId)) { res.status(403).json({ error: 'not_a_member' }); return null; }
  if (write && !await canWrite(db, ws, req.internalUserId)) { res.status(403).json({ error: 'read_only' }); return null; }
  if (admin && !await isWorkspaceAdmin(db, ws, req.internalUserId)) { res.status(403).json({ error: 'admin_required' }); return null; }
  return { db, ws };
}

/** People and accounts: [{ id, kind, name, first_name, last_name, domain, company_id, aliases }]. */
async function records(db, ws) {
  const [people, companies, aliases, members] = await Promise.all([
    db.from('contacts').select('id, first_name, last_name, email, company_id').eq('workspace_id', ws).limit(10000),
    db.from('companies').select('id, name, domain').eq('workspace_id', ws).limit(10000),
    db.from('entity_aliases').select('entity_id, spoken').eq('workspace_id', ws).eq('source', 'confirmed').limit(10000),
    db.from('workspace_members').select('users(name, email)').eq('workspace_id', ws),
  ]);
  // The workspace's own members are who the network is seen from, never a node in it: "Bennet" is
  // said on every call, and a link from every fact to him says nothing.
  const own = new Set((members.data ?? []).flatMap(m => [m.users?.email, m.users?.name, m.users?.email?.split('@')[0]]).filter(Boolean).map(x => String(x).toLowerCase().replace(/\s+/g, '')));
  const isOwn = (p) => [p.email, [p.first_name, p.last_name].filter(Boolean).join(''), p.email?.split('@')[0]].filter(Boolean).some(x => own.has(String(x).toLowerCase().replace(/\s+/g, '')));
  const aka = new Map();
  for (const a of aliases.data ?? []) aka.set(a.entity_id, [...(aka.get(a.entity_id) ?? []), a.spoken]);
  return [
    ...(people.data ?? []).filter(p => !isOwn(p)).map(p => ({ id: p.id, kind: 'person', name: [p.first_name, p.last_name].filter(Boolean).join(' ') || p.email || 'Unnamed',
      first_name: p.first_name, last_name: p.last_name, company_id: p.company_id, aliases: aka.get(p.id) ?? [] })),
    ...(companies.data ?? []).map(c => ({ id: c.id, kind: 'company', name: c.name || nameFromDomain(c.domain) || c.domain || 'Unnamed', domain: c.domain, aliases: aka.get(c.id) ?? [] })),
  ];
}

/** Active facts: [{ id, entity_id, content, quote, at, title }] (not documents, not bookkeeping). */
/** With `ctx`, a fact from a call that was not about a sale shows only to its owner (GET-1174). */
async function facts(db, ws, ctx) {
  const out = [];
  for (let from = 0; from < 40000; from += 1000) {
    const rows = must(await db.from('claims').select('id, entity_id, value, valid_from').eq('workspace_id', ws).like('property', 'note.%')
      .is('invalid_at', null).is('value->metadata->>doc_type', null).range(from, from + 999));
    for (const r of rows) if (factVisible(r.value?.metadata, ctx)) out.push({ id: r.id, entity_id: r.entity_id, content: r.value?.content ?? '', context: r.value?.metadata?.context ?? '',
      quote: r.value?.metadata?.quote ?? null, at: r.valid_from, title: r.value?.metadata?.source_title ?? null });
    if (rows.length < 1000) break;
  }
  return out;
}

/**
 * Who was talked about with whom (Memory): each linked mention, paired with the people on the call it
 * came from (the contacts the call is filed to). The caller's own mentions and the shared ones.
 */
async function talkedAbout(db, ws, userId) {
  const mentions = must(await db.from('memory_mentions').select('resolved_entity_id, source_id, owner_user_id, visibility')
    .eq('workspace_id', ws).eq('tier', 'linked').not('resolved_entity_id', 'is', null).limit(20000))
    .filter(m => m.visibility === 'shared' || m.owner_user_id === userId);
  const refs = [...new Set(mentions.map(m => m.source_id))];
  const onCall = new Map();
  for (let i = 0; i < refs.length; i += CHUNK) {
    const docs = must(await db.from('claims').select('entity_id, value').eq('workspace_id', ws).like('property', 'note.%')
      .not('value->metadata->>doc_type', 'is', null).in('value->metadata->>source_ref', refs.slice(i, i + CHUNK)));
    for (const d of docs) {
      const ref = d.value?.metadata?.source_ref;
      if (ref) onCall.set(ref, new Set([...(onCall.get(ref) ?? []), d.entity_id]));
    }
  }
  const out = [];
  for (const m of mentions) for (const p of onCall.get(m.source_id) ?? []) if (p !== m.resolved_entity_id) out.push({ participant_id: p, entity_id: m.resolved_entity_id });
  return out;
}

/** GET /names: every name that points at one record, for turning names in text into links. */
networkApiRouter.get('/names', verifySupabaseAuth, async (req, res) => {
  try {
    const c = await caller(req, res);
    if (!c) return;
    const [recs, hidden] = await Promise.all([records(c.db, c.ws), requestUnopenable(c.db, c.ws, req)]);
    const byId = new Map(recs.map(r => [r.id, r]));
    const names = nameIndex(recs).filter(n => !hidden.has(n.id)).map(n => ({ key: n.key, id: n.id, kind: byId.get(n.id)?.kind, name: byId.get(n.id)?.name }));
    return res.json({ names });
  } catch (err) {
    console.error('[GET /api/network/names]', err);
    return res.status(500).json({ error: 'load_failed' });
  }
});

// GET /api/network/card?id= — the head of a record picked in the graph: name, photo or domain (for
// the logo), title or company, and its one summary (the newest memory_summary).
networkApiRouter.get('/card', verifySupabaseAuth, async (req, res) => {
  try {
    const c = await caller(req, res);
    if (!c) return;
    const id = String(req.query.id ?? '');
    if (!UUID.test(id)) return res.status(400).json({ error: 'bad_id' });
    const hidden = await requestUnopenable(c.db, c.ws, req);
    if (hidden.has(id)) return res.status(404).json({ error: 'not_found' });
    // The Accounts setting too: an "Owners only" workspace shows a member their own book only.
    const book = await requestBook(c.db, c.ws, req);
    if (book && !book.has(id)) return res.status(404).json({ error: 'not_found' });
    const one = (q) => q.maybeSingle().then(r => r.data ?? null, () => null);
    const [person, company, sum] = await Promise.all([
      one(c.db.from('contacts').select('id, first_name, last_name, email, job_title, photo_url, memory_summary, company_id').eq('workspace_id', c.ws).eq('id', id)),
      one(c.db.from('companies').select('id, name, domain').eq('workspace_id', c.ws).eq('id', id)),
      one(c.db.from('claims').select('value').eq('workspace_id', c.ws).eq('entity_id', id).eq('property', 'memory_summary').is('invalid_at', null)
        .order('computed_at', { ascending: false }).limit(1)),
    ]);
    const text = (v) => (typeof v === 'string' ? v : typeof v?.text === 'string' ? v.text : null);
    const summary = text(sum?.value) ?? person?.memory_summary ?? null;
    if (person) {
      const co = person.company_id && !hidden.has(person.company_id)
        ? await one(c.db.from('companies').select('id, name, domain').eq('workspace_id', c.ws).eq('id', person.company_id)) : null;
      return res.json({ id, kind: 'person', name: [person.first_name, person.last_name].filter(Boolean).join(' ') || person.email || 'Unnamed',
        email: person.email ?? null, photo: person.photo_url ?? null, domain: co?.domain ?? null,
        sub: person.job_title || null, summary,
        // Where they work, as its own thing: the graph shows it as the account, with its logo.
        account: co ? { id: co.id, name: co.name || nameFromDomain(co.domain) || co.domain, domain: co.domain ?? null } : null });
    }
    if (company) {
      return res.json({ id, kind: 'company', name: company.name || nameFromDomain(company.domain) || company.domain || 'Unnamed', email: null, photo: null,
        domain: company.domain ?? null, sub: company.domain || null, summary });
    }
    return res.status(404).json({ error: 'not_found' });
  } catch (err) {
    console.error('[GET /api/network/card]', err);
    return res.status(500).json({ error: 'load_failed' });
  }
});

async function factLinks(db, ws) {
  return must(await db.from('fact_entities').select('claim_id, entity_id, method, spoken').eq('workspace_id', ws).is('archived_at', null).limit(50000));
}

networkApiRouter.get('/', verifySupabaseAuth, async (req, res) => {
  try {
    const c = await caller(req, res);
    if (!c) return;
    const [recs, allFacts, links, rels, hidden, talked] = await Promise.all([
      records(c.db, c.ws), facts(c.db, c.ws, viewerReadContext(req, c.ws)), factLinks(c.db, c.ws),
      c.db.from('relationships').select('from_entity_id, to_entity_id, type').eq('workspace_id', c.ws).is('valid_to', null)
        .or('type.eq.works_at,type.like.rel:%').limit(20000).then(must),
      requestUnopenable(c.db, c.ws, req),
      talkedAbout(c.db, c.ws, req.internalUserId),
    ]);
    // A fact on a record the caller may not open counts for nothing here (GET-1757).
    const fs = allFacts.filter(f => !hidden.has(f.entity_id));
    const subjectOf = new Map(fs.map(f => [f.id, f.entity_id]));
    const factCounts = new Map();
    for (const f of fs) factCounts.set(f.entity_id, (factCounts.get(f.entity_id) ?? 0) + 1);
    const net = buildNetwork({
      records: recs, relationships: rels, hidden, factCounts,
      talked,
      links: links.filter(l => subjectOf.has(l.claim_id)).map(l => ({ claim_id: l.claim_id, entity_id: l.entity_id, subject_id: subjectOf.get(l.claim_id) })),
    });
    const center = UUID.test(String(req.query.center ?? '')) && req.query.all !== '1' ? String(req.query.center) : null;
    const depth = Math.min(3, Math.max(1, Number(req.query.depth) || 2));
    const out = around(net, center, depth);
    // The record you are on is drawn even when nothing connects to it yet.
    if (center && !out.nodes.some(n => n.id === center)) {
      const r = recs.find(x => x.id === center);
      if (r && !hidden.has(r.id)) out.nodes.push({ id: r.id, kind: r.kind, name: r.name, domain: r.domain ?? null, facts: factCounts.get(r.id) ?? 0 });
    }
    return res.json({ ...out, center, types: RELATIONSHIP_TYPES });
  } catch (err) {
    console.error('[GET /api/network]', err);
    return res.status(500).json({ error: 'load_failed' });
  }
});

networkApiRouter.get('/evidence', verifySupabaseAuth, async (req, res) => {
  try {
    const c = await caller(req, res);
    if (!c) return;
    const a = String(req.query.a ?? '');
    const b = String(req.query.b ?? '');
    if (!UUID.test(a) || !UUID.test(b)) return res.status(400).json({ error: 'two_records_required' });
    const hidden = await requestUnopenable(c.db, c.ws, req);
    if (hidden.has(a) || hidden.has(b)) return res.status(404).json({ error: 'not_found' });
    const rels = must(await c.db.from('relationships').select('from_entity_id, to_entity_id, type, valid_from').eq('workspace_id', c.ws).is('valid_to', null)
      .or(`and(from_entity_id.eq.${a},to_entity_id.eq.${b}),and(from_entity_id.eq.${b},to_entity_id.eq.${a})`));
    const links = must(await c.db.from('fact_entities').select('claim_id, entity_id').eq('workspace_id', c.ws).is('archived_at', null).in('entity_id', [a, b]));
    const ids = [...new Set(links.map(l => l.claim_id))];
    const rows = [];
    for (let i = 0; i < ids.length; i += CHUNK) {
      rows.push(...must(await c.db.from('claims').select('id, entity_id, value, valid_from').eq('workspace_id', c.ws).in('id', ids.slice(i, i + CHUNK)).is('invalid_at', null)));
    }
    // A fact on one of the two that names the other.
    const want = new Set(links.map(l => `${l.claim_id}|${l.entity_id}`));
    const ctx = viewerReadContext(req, c.ws);
    const factsOut = rows.filter(r => factVisible(r.value?.metadata, ctx)).filter(r => (r.entity_id === a && want.has(`${r.id}|${b}`)) || (r.entity_id === b && want.has(`${r.id}|${a}`)))
      .sort((x, y) => String(y.valid_from).localeCompare(String(x.valid_from)))
      .map(r => ({ id: r.id, on: r.entity_id, content: r.value?.content ?? '', context: r.value?.metadata?.context ?? null, quote: r.value?.metadata?.quote ?? null,
        at: r.valid_from, title: r.value?.metadata?.source_title ?? null }));
    // Talked about on a call with: the mentions of one on calls filed to the other (Memory).
    const docs = must(await c.db.from('claims').select('entity_id, value').eq('workspace_id', c.ws).like('property', 'note.%')
      .not('value->metadata->>doc_type', 'is', null).in('entity_id', [a, b]).limit(500));
    const callsOf = (id) => new Set(docs.filter(d => d.entity_id === id).map(d => d.value?.metadata?.source_ref).filter(Boolean));
    const callsA = callsOf(a);
    const callsB = callsOf(b);
    const ms = must(await c.db.from('memory_mentions').select('id, resolved_entity_id, source_id, source_title, why, quote, said_at, owner_user_id, visibility')
      .eq('workspace_id', c.ws).eq('tier', 'linked').in('resolved_entity_id', [a, b]).limit(500))
      .filter(m => (m.visibility === 'shared' || m.owner_user_id === req.internalUserId)
        && ((m.resolved_entity_id === b && callsA.has(m.source_id)) || (m.resolved_entity_id === a && callsB.has(m.source_id))));
    return res.json({
      talked: ms.sort((x, y) => String(y.said_at).localeCompare(String(x.said_at)))
        .map(m => ({ id: m.id, about: m.resolved_entity_id, why: m.why, quote: m.quote, at: m.said_at, title: m.source_title })),
      relationships: rels.filter(r => r.type !== 'works_at' || true).map(r => ({ from: r.from_entity_id, to: r.to_entity_id, type: r.type, label: r.type === 'works_at' ? 'works at' : relLabel(r.type), since: r.valid_from })),
      facts: factsOut,
    });
  } catch (err) {
    console.error('[GET /api/network/evidence]', err);
    return res.status(500).json({ error: 'load_failed' });
  }
});

networkApiRouter.get('/fact-links', verifySupabaseAuth, async (req, res) => {
  try {
    const c = await caller(req, res);
    if (!c) return;
    const ids = String(req.query.ids ?? '').split(',').filter(id => UUID.test(id)).slice(0, 500);
    if (!ids.length) return res.json({ links: {} });
    const hidden = await requestUnopenable(c.db, c.ws, req);
    // Only facts on records the caller may open: a claim id from elsewhere tells them nothing (GET-1757).
    const onOpen = new Set(must(await c.db.from('claims').select('id, entity_id').eq('workspace_id', c.ws).in('id', ids))
      .filter(cl => !hidden.has(cl.entity_id)).map(cl => cl.id));
    const links = must(await c.db.from('fact_entities').select('claim_id, entity_id, method').eq('workspace_id', c.ws).is('archived_at', null).in('claim_id', ids))
      .filter(l => onOpen.has(l.claim_id));
    const recs = new Map((await records(c.db, c.ws)).map(r => [r.id, r]));
    const out = {};
    for (const l of links) {
      const r = recs.get(l.entity_id);
      if (!r || hidden.has(r.id)) continue;
      (out[l.claim_id] ??= []).push({ id: r.id, name: r.name, kind: r.kind, method: l.method });
    }
    return res.json({ links: out });
  } catch (err) {
    console.error('[GET /api/network/fact-links]', err);
    return res.status(500).json({ error: 'load_failed' });
  }
});

/** A record in this workspace the caller may open, or null: not a teammate's personal record and, on
 *  a closed workspace, in the caller's book (GET-1757). */
async function openRecord(c, req, id) {
  if (!UUID.test(String(id ?? ''))) return null;
  const { data } = await c.db.from('entities').select('id, type').eq('workspace_id', c.ws).eq('id', id).maybeSingle();
  if (!data || !['person', 'company'].includes(data.type)) return null;
  return await requestOpens(c.db, c.ws, req, data.id, data.type) ? data : null;
}

/** May the caller open the record this fact is on? */
async function factOpens(c, req, claim) {
  return (await openableIds(c.db, c.ws, req, [claim.entity_id])).has(claim.entity_id);
}

networkApiRouter.post('/fact-link', verifySupabaseAuth, async (req, res) => {
  try {
    const c = await caller(req, res, { write: true });
    if (!c) return;
    const ent = await openRecord(c, req, req.body?.entity_id);
    if (!ent) return res.status(404).json({ error: 'record_not_found' });
    const { data: claim } = await c.db.from('claims').select('id, entity_id').eq('workspace_id', c.ws).eq('id', req.body?.claim_id).maybeSingle();
    if (!claim || !await factOpens(c, req, claim)) return res.status(404).json({ error: 'fact_not_found' });
    if (claim.entity_id === ent.id) return res.status(400).json({ error: 'same_record' });
    const { error } = await c.db.from('fact_entities').upsert({ workspace_id: c.ws, claim_id: claim.id, entity_id: ent.id, method: 'person', created_by: req.internalUserId, archived_at: null },
      { onConflict: 'claim_id,entity_id' });
    if (error) throw error;
    return res.status(201).json({ ok: true });
  } catch (err) {
    console.error('[POST /api/network/fact-link]', err);
    return res.status(500).json({ error: 'save_failed' });
  }
});

networkApiRouter.post('/fact-link/remove', verifySupabaseAuth, async (req, res) => {
  try {
    const c = await caller(req, res, { write: true });
    if (!c) return;
    // Both ends must be the caller's to open: the record named, and the record the fact is on.
    const ent = await openRecord(c, req, req.body?.entity_id);
    if (!ent) return res.status(404).json({ error: 'record_not_found' });
    const { data: claim } = await c.db.from('claims').select('id, entity_id').eq('workspace_id', c.ws).eq('id', req.body?.claim_id).maybeSingle();
    if (!claim || !await factOpens(c, req, claim)) return res.status(404).json({ error: 'fact_not_found' });
    const { error } = await c.db.from('fact_entities').update({ archived_at: new Date().toISOString() })
      .eq('workspace_id', c.ws).eq('claim_id', req.body?.claim_id).eq('entity_id', req.body?.entity_id).is('archived_at', null);
    if (error) throw error;
    return res.json({ ok: true });
  } catch (err) {
    console.error('[POST /api/network/fact-link/remove]', err);
    return res.status(500).json({ error: 'save_failed' });
  }
});

networkApiRouter.post('/relationship', verifySupabaseAuth, async (req, res) => {
  try {
    const c = await caller(req, res, { write: true });
    if (!c) return;
    const [from, to] = await Promise.all([openRecord(c, req, req.body?.from), openRecord(c, req, req.body?.to)]);
    if (!from || !to || from.id === to.id) return res.status(404).json({ error: 'record_not_found' });
    const label = String(req.body?.type ?? '').trim().toLowerCase();
    if (!label || label.length > 40) return res.status(400).json({ error: 'type_required' });
    const type = relType(label);
    const { data: had } = await c.db.from('relationships').select('id').eq('workspace_id', c.ws).eq('from_entity_id', from.id).eq('to_entity_id', to.id)
      .eq('type', type).is('valid_to', null).limit(1).maybeSingle();
    if (!had) {
      // One row per pair and type: one removed or turned down before is opened again.
      const now = new Date().toISOString();
      const { error } = await c.db.from('relationships').upsert({ workspace_id: c.ws, from_entity_id: from.id, to_entity_id: to.id, type, confidence: 1, valid_from: now, valid_to: null, computed_at: now },
        { onConflict: 'workspace_id,from_entity_id,to_entity_id,type' });
      if (error) throw error;
    }
    return res.status(201).json({ ok: true, type, label: relLabel(type) });
  } catch (err) {
    console.error('[POST /api/network/relationship]', err);
    return res.status(500).json({ error: 'save_failed' });
  }
});

// GET /api/network/suggestions?id= — relationships the facts suggest around a record, to confirm
// (POST /relationship) or turn down (POST /relationship/dismiss). Nothing is saved until then.
networkApiRouter.get('/suggestions', verifySupabaseAuth, async (req, res) => {
  try {
    const c = await caller(req, res);
    if (!c) return;
    const id = String(req.query.id ?? '');
    if (!UUID.test(id)) return res.status(400).json({ error: 'bad_id' });
    const [recs, hidden, allFacts, links, existing] = await Promise.all([
      records(c.db, c.ws), requestUnopenable(c.db, c.ws, req), facts(c.db, c.ws, viewerReadContext(req, c.ws)), factLinks(c.db, c.ws),
      c.db.from('relationships').select('from_entity_id, to_entity_id, type').eq('workspace_id', c.ws).like('type', 'rel:%')
        .or(`from_entity_id.eq.${id},to_entity_id.eq.${id}`).limit(2000).then(r => must(r)),
    ]);
    if (hidden.has(id)) return res.status(404).json({ error: 'not_found' });
    const shown = recs.filter(r => !hidden.has(r.id));
    const fs = allFacts.filter(f => !hidden.has(f.entity_id));
    const mine = new Set(fs.filter(f => f.entity_id === id).map(f => f.id));
    const near = links.filter(l => l.entity_id === id || mine.has(l.claim_id));
    const suggestions = suggestRelationships({ facts: fs, links: near, records: shown, existing })
      .filter(s => s.from === id || s.to === id).slice(0, 8);
    const nameOf = new Map(shown.map(r => [r.id, { name: r.name, kind: r.kind }]));
    return res.json({ suggestions: suggestions.map(s => ({ ...s, from_name: nameOf.get(s.from)?.name ?? null, to_name: nameOf.get(s.to)?.name ?? null,
      from_kind: nameOf.get(s.from)?.kind ?? null, to_kind: nameOf.get(s.to)?.kind ?? null })) });
  } catch (err) {
    console.error('[GET /api/network/suggestions]', err);
    return res.status(500).json({ error: 'load_failed' });
  }
});

// POST /api/network/relationship/dismiss { from, to, type } — not that: kept as a closed row, so the
// same suggestion is not made again. Connect to… can still add it later.
networkApiRouter.post('/relationship/dismiss', verifySupabaseAuth, async (req, res) => {
  try {
    const c = await caller(req, res, { write: true });
    if (!c) return;
    const [from, to] = await Promise.all([openRecord(c, req, req.body?.from), openRecord(c, req, req.body?.to)]);
    if (!from || !to || from.id === to.id) return res.status(404).json({ error: 'record_not_found' });
    const type = relType(String(req.body?.type ?? '').replace(/^rel:/, '').replace(/_/g, ' '));
    const now = new Date().toISOString();
    const { error } = await c.db.from('relationships').upsert({ workspace_id: c.ws, from_entity_id: from.id, to_entity_id: to.id, type, confidence: 0, valid_from: now, valid_to: now, computed_at: now },
      { onConflict: 'workspace_id,from_entity_id,to_entity_id,type', ignoreDuplicates: true });
    if (error) throw error;
    return res.json({ ok: true });
  } catch (err) {
    console.error('[POST /api/network/relationship/dismiss]', err);
    return res.status(500).json({ error: 'save_failed' });
  }
});

networkApiRouter.post('/relationship/remove', verifySupabaseAuth, async (req, res) => {
  try {
    const c = await caller(req, res, { write: true });
    if (!c) return;
    const type = String(req.body?.type ?? '').startsWith('rel:') ? req.body.type : relType(req.body?.type ?? '');
    if (!type.startsWith('rel:')) return res.status(400).json({ error: 'only_relationships' });
    const [from, to] = await Promise.all([openRecord(c, req, req.body?.from), openRecord(c, req, req.body?.to)]);
    if (!from || !to) return res.status(404).json({ error: 'record_not_found' });
    const { error } = await c.db.from('relationships').update({ valid_to: new Date().toISOString() }).eq('workspace_id', c.ws)
      .eq('type', type).is('valid_to', null)
      .or(`and(from_entity_id.eq.${from.id},to_entity_id.eq.${to.id}),and(from_entity_id.eq.${to.id},to_entity_id.eq.${from.id})`);
    if (error) throw error;
    return res.json({ ok: true });
  } catch (err) {
    console.error('[POST /api/network/relationship/remove]', err);
    return res.status(500).json({ error: 'save_failed' });
  }
});

/** Find the records every active fact names, from its text and context. Returns how many links it added. */
export async function backfillFactLinks(db, ws) {
  const [recs, fs, have] = await Promise.all([records(db, ws), facts(db, ws), factLinks(db, ws)]);
  const index = nameIndex(recs);
  const seen = new Set(have.map(l => `${l.claim_id}|${l.entity_id}`));
  const rows = [];
  for (const f of fs) {
    for (const n of namesIn(`${f.content} ${f.context ?? ''}`, index, f.entity_id)) {
      if (seen.has(`${f.id}|${n.id}`)) continue;
      seen.add(`${f.id}|${n.id}`);
      rows.push({ workspace_id: ws, claim_id: f.id, entity_id: n.id, spoken: n.spoken, method: 'text' });
    }
  }
  for (let i = 0; i < rows.length; i += 500) {
    const { error } = await db.from('fact_entities').upsert(rows.slice(i, i + 500), { onConflict: 'claim_id,entity_id', ignoreDuplicates: true });
    if (error) throw error;
  }
  // Links the text found to someone who is not a node (one of our own members): archived, kept.
  const known = new Set(recs.map(r => r.id));
  const stale = have.filter(l => l.method === 'text' && !known.has(l.entity_id));
  for (let i = 0; i < stale.length; i += 200) {
    const ids = stale.slice(i, i + 200);
    for (const l of ids) {
      await db.from('fact_entities').update({ archived_at: new Date().toISOString() }).eq('workspace_id', ws).eq('claim_id', l.claim_id).eq('entity_id', l.entity_id).is('archived_at', null);
    }
  }
  return { facts: fs.length, added: rows.length, archived: stale.length };
}

networkApiRouter.post('/backfill', verifySupabaseAuth, async (req, res) => {
  try {
    const c = await caller(req, res, { admin: true });
    if (!c) return;
    return res.json(await backfillFactLinks(c.db, c.ws));
  } catch (err) {
    console.error('[POST /api/network/backfill]', err);
    return res.status(500).json({ error: 'backfill_failed' });
  }
});
