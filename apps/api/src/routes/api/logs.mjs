// /api/logs — the Logs drawer (GET-1155): what the agent did and what it was unsure of, at the bottom
// of any page. Events reads the existing conversation ledger (/api/activity-stats/conversations) and
// Review reads the memory layer's (/api/memory), so neither is here.
//
//   GET  /routing          who each conversation was with: one row per outside person (set or latest
//                          relationship, calls, unsure, not read), each with their calls. ?filter=unsure
//                          keeps the people who need you: unsure or unread calls and nothing set.
//   PUT  /routing          { source_ref, people: [group...] }  one call's exception; it stands on every re-read
//   PUT  /routing/person   { contact_id, group | null }  a person's relationship, set by hand (GET-1157):
//                          every call they are on follows it and is queued to be read again
//   PUT  /routing/teammate { contact_id, user_id | null }  "This is me" / "This is a teammate" (GET-1228):
//                          the address becomes theirs and the record is hidden; null puts it back
//   POST /routing/retry    { source_ref? }  read again the calls whose read failed (one, or all)
//   GET  /signals          every signal on the records this viewer may see, newest first
//   GET  /identity         records that look like the same person (the audit's resolved check)
//   POST /identity/merge   { keep, drop: [ids] }  lossless and reversible (core mergeEntities)
//   POST /identity/unmerge { drop_id }  puts a merged record back
//
// Every list is held to the viewer's book: someone else's personal records (GET-1143) never show,
// and nothing is changed on a record the viewer can't see.
import { Router } from 'express';
import { getSupabaseClient, inBook, loadExtractionGroups, mergeGroups, mergeEntities, unmergeEntities, runAudit, callGroupOf, loadSetRelationships, isNotRead, isThinReason, canRereadCall, retireOffGroupClaims, loadMemberIdentities, ownSideMatch, markEntityInternal, applyPersonRelationship, confirmOwnRecord, attributeRelationship, getOrCreateEntity, hideTeammateAlias, restoreTeammateAlias } from '@useroothq/core';
import { verifySupabaseAuth } from '../../middleware/supabaseAuth.mjs';
import { canWrite, isWorkspaceMember } from '../../lib/authz.mjs';
import { requestBook } from '../../lib/visibility.mjs';
import { resolveUnresolvedRow, RESOLVABLE } from '../../lib/unresolvedResolve.mjs';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MISSING = new Set(['42P01', 'PGRST205', '42703']);
const UNKNOWN_COLUMN = new Set(['PGRST204', '42703']);
const nameOf = (c) => [c?.first_name, c?.last_name].filter(Boolean).join(' ') || c?.email || null;

/** A verdict the viewer may see: one of its people is in their book. One with no people is nobody's. Pure. */
export const verdictVisible = (row, book) => (row.contact_ids ?? []).some(id => id && inBook(book, id));

/** The people of a verdict, named, each with their group. Pure. */
export function peopleOf(row, names) {
  return (row.contact_ids ?? []).map((id, i) => ({ contact_id: id || null, name: (id && names.get(id)) || null, group: row.people?.[i] ?? row.group_key }));
}

// The call's group from its people's (core, GET-1157); kept exported here for the drawer's callers.
export { callGroupOf };

/** One call as Routing shows it (pure): "Not read" for a read that failed, a reason only when there is one. */
export function callView(r, named) {
  const notRead = isNotRead(r);
  const thin = !notRead && (!!r.thin || isThinReason(r.why));
  return {
    source_ref: r.source_ref, source: String(r.source_ref ?? '').split('/')[2] ?? null, title: r.title ?? null,
    at: r.occurred_at ?? r.updated_at ?? null, group: r.group_key, unsure: !notRead && !!r.unsure, not_read: notRead, thin,
    confidence: r.confidence == null ? null : Number(r.confidence), why: notRead || thin ? null : (r.why ?? null), decided_by: r.decided_by,
    rereading: !!r.reread_requested_at,
    speaks_for: r.speaks_for ? { company: r.speaks_for, quote: r.speaks_for_quote ?? null } : null,
    people: peopleOf(r, named),
  };
}

/**
 * One row per outside person (pure, GET-1157): their set relationship or the latest call's, how
 * many calls, the latest, and how many were unsure or not read. `calls` are views (callView),
 * newest first. People who need you (nothing set, something unsure or unread) come first.
 */
export function personRows(calls, set = new Map()) {
  const by = new Map();
  for (const c of calls) {
    for (const p of c.people) {
      if (!p.contact_id) continue;
      const s0 = set.get(p.contact_id);
      const e = by.get(p.contact_id) ?? { contact_id: p.contact_id, name: p.name, set: s0 && s0.status !== 'proposed' ? s0.group : null, latest: null, at: null, calls: 0, unsure: 0, not_read: 0, refs: [] };
      if (e.refs.includes(c.source_ref)) continue;
      e.calls++; e.refs.push(c.source_ref);
      if (!e.latest) { e.latest = p.group; e.at = c.at; }
      if (c.not_read) e.not_read++; else if (c.unsure) e.unsure++;
      e.name = e.name ?? p.name;
      by.set(p.contact_id, e);
    }
  }
  const needs = (e) => !e.set && e.unsure + e.not_read > 0;
  return [...by.values()].map(e => ({ ...e, group: e.set ?? e.latest, needs_you: needs(e) }))
    .sort((a, b) => Number(b.needs_you) - Number(a.needs_you) || String(b.at ?? '').localeCompare(String(a.at ?? '')));
}

/**
 * Which people are us (pure, GET-1159). An address on file for a member is them: shown as "Me",
 * never asked about. The same full name, or a looser likeness, is asked: "You?". `contacts`: Map id ->
 * { name, email }. `viewer`: the member looking, whose own matches read "Me" rather than a teammate's.
 */
export function withOwnSide(people, contacts, members, viewer = null) {
  return people.map(p => {
    const c = contacts.get(p.contact_id);
    const m = c ? ownSideMatch({ name: c.name, email: c.email }, members) : null;
    if (!m) return { ...p, me: false, you: null };
    if (m.how === 'address') return { ...p, me: m.userId === viewer, member: m.userId, you: null, needs_you: false, group: 'teammate' };
    // My own full name is me (GET-1166): never a contact to route, never asked.
    if (m.how === 'name' && viewer && m.userId === viewer) return { ...p, me: true, member: m.userId, you: null, needs_you: false, group: 'teammate' };
    if (p.set) return { ...p, me: false, you: null };
    return { ...p, me: false, member: m.userId, you: m.how, needs_you: true, ...(m.how === 'name' ? { group: 'teammate' } : {}) };
  }).sort((a, b) => Number(b.needs_you) - Number(a.needs_you) || String(b.at ?? '').localeCompare(String(a.at ?? '')));
}

/**
 * The agent's per-person proposals laid over the person rows (pure, GET-1159). A proposed person
 * shows the proposal (group, confidence, the evidence line, a second role) even before any of their
 * calls was read; they need you when the answer matters (askPriority above 0, confidence under the
 * bar). People worth asking come first, the most worth it on top.
 * `proposals`: contact_relationships rows with status 'proposed'. `names`: Map id -> name.
 */
export function withProposals(people, proposals = [], names = new Map(), { bar = 0.85 } = {}) {
  const by = new Map(people.map(p => [p.contact_id, { ...p }]));
  for (const r of proposals) {
    const id = r.contact_id;
    const e = by.get(id) ?? { contact_id: id, name: names.get(id) ?? null, set: null, latest: null, at: null, calls: 0, unsure: 0, not_read: 0, refs: [] };
    if (e.set) { by.set(id, e); continue; }
    const priority = Number(r.ask_priority ?? 0);
    const confidence = r.confidence == null ? null : Number(r.confidence);
    e.proposed = { group: r.group_key, confidence, reason: r.evidence ?? null, secondary: r.secondary_group ?? null, priority, volume: r.volume ?? 0 };
    e.group = r.group_key;
    e.needs_you = priority > 0 && (confidence ?? 0) < bar;
    by.set(id, e);
  }
  const rank = (p) => (p.proposed && p.needs_you ? 2 : p.needs_you ? 1 : 0);
  return [...by.values()].sort((a, b) => rank(b) - rank(a)
    || Number(b.proposed?.priority ?? 0) - Number(a.proposed?.priority ?? 0)
    || String(b.at ?? '').localeCompare(String(a.at ?? '')));
}

/** Parked calls as the Unmatched list shows them (pure): the viewer's own, newest first, a short summary. */
export function unmatchedRows(rows = [], viewer = null) {
  return (rows ?? [])
    .filter(r => { const o = r.raw?.owner_user_id ?? null; return !o || o === viewer; })
    .map(r => ({
      id: r.id, source: r.source, title: r.title ?? null, at: r.occurred_at ?? r.last_seen_at ?? null,
      summary: r.summary ? String(r.summary).replace(/\s+/g, ' ').trim().slice(0, 160) : null,
      names: r.detected_names ?? [], emails: r.detected_emails ?? [],
    }));
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** A contact from a name and an address (one we have already is used, not copied). */
async function contactFrom(supabase, workspaceId, userId, { name, email }, newEntity) {
  const [first_name, ...rest] = String(name ?? '').trim().split(/\s+/).filter(Boolean);
  const address = email ? String(email).trim().toLowerCase() : null;
  if (address && !EMAIL_RE.test(address)) return { error: 'bad_email' };
  if (address) {
    const { data: known } = await supabase.from('entity_identifiers').select('entity_id')
      .eq('workspace_id', workspaceId).eq('kind', 'email').eq('value', address).eq('status', 'active').maybeSingle();
    if (known?.entity_id) return { id: known.entity_id };
  }
  if (!first_name) return { error: 'name_required' };
  const id = await newEntity(supabase, workspaceId);
  const { error } = await supabase.from('contacts').insert({
    id, workspace_id: workspaceId, first_name, last_name: rest.join(' ') || null, email: address, source: 'manual',
    created_by: userId ?? null, pipeline_stage: 'identified', first_seen_at: new Date().toISOString(),
  });
  if (error) throw error;
  // Made by hand, it is the maker's (GET-1143), as POST /api/contacts does.
  if (userId) await attributeRelationship(supabase, workspaceId, id, userId).catch(() => {});
  return { id };
}

export function logsRouter({
  db = getSupabaseClient, auth = verifySupabaseAuth, member = isWorkspaceMember, writer = canWrite,
  book = requestBook, audit = runAudit, merge = mergeEntities, unmerge = unmergeEntities, retire = retireOffGroupClaims,
  members = loadMemberIdentities, markInternal = markEntityInternal, resolveRow = resolveUnresolvedRow,
  hideAlias = hideTeammateAlias, restoreAlias = restoreTeammateAlias,
  newEntity = (supabase, ws) => getOrCreateEntity(supabase, ws, 'person', [], { source: 'manual' }),
} = {}) {
  const router = Router();
  const guarded = (route, handler) => async (req, res, next) => {
    try { await handler(req, res, next); } catch (err) {
      console.error(`[${route}]`, err.message);
      if (!res.headersSent) res.status(500).json({ error: 'internal_error' });
    }
  };
  const seat = guarded('logs seat', async (req, res, next) => {
    const workspaceId = req.query.workspaceId ?? req.body?.workspaceId;
    if (typeof workspaceId !== 'string') return res.status(400).json({ error: 'workspaceId_required' });
    if (!req.internalUserId || !await member(db(), workspaceId, req.internalUserId)) return res.status(403).json({ error: 'not_a_member' });
    req.workspaceId = workspaceId;
    next();
  });
  const contactsOf = async (supabase, ws, ids) => {
    const list = [...new Set(ids.filter(id => id && UUID.test(id)))];
    if (!list.length) return new Map();
    const { data } = await supabase.from('contacts').select('id, first_name, last_name, email').eq('workspace_id', ws).in('id', list.slice(0, 500));
    return new Map((data ?? []).map(c => [c.id, { name: nameOf(c), email: c.email ? String(c.email).toLowerCase() : null }]));
  };
  const names = async (supabase, ws, ids) => new Map([...(await contactsOf(supabase, ws, ids)).entries()].map(([id, c]) => [id, c.name]));
  const membersOf = (supabase, ws) => Promise.resolve().then(() => members(supabase, ws)).catch(() => []);
  const groupsOf = (supabase, ws) => loadExtractionGroups(supabase, ws).catch(() => mergeGroups([]));
  // One person's relationship, as the owner's word (GET-1157, shared by GET-1159's rules): kept as
  // set, and every call they are on follows it, is re-read where it can be, and loses the facts its
  // new groups don't allow (core applyPersonRelationship).
  const applyPerson = (supabase, ws, userId, contactId, group, groups, { note = null } = {}) =>
    applyPersonRelationship(supabase, ws, { userId, contactId, group, groups, note, retire });
  const retireFor = async (supabase, ws, sourceRef, contactIds, people, groups) => {
    try { return await retire(supabase, ws, sourceRef, { contactIds, people, groups }); }
    catch (err) { console.warn('[logs routing] could not retire facts for', sourceRef, err.message); return { claims: 0, about_us: 0 }; }
  };

  router.get('/routing', auth, seat, guarded('GET /api/logs/routing', async (req, res) => {
    const supabase = db();
    const { data, error } = await supabase.from('call_relationships').select('*').eq('workspace_id', req.workspaceId)
      .order('occurred_at', { ascending: false, nullsFirst: false }).limit(500);
    if (error && MISSING.has(error.code)) return res.json({ rows: [], people: [], groups: mergeGroups([]) });
    if (error) throw error;
    const visible = await book(supabase, req.workspaceId, req);
    const rows = (data ?? []).filter(r => verdictVisible(r, visible));
    const ids = rows.flatMap(r => r.contact_ids ?? []).filter(id => id && inBook(visible, id));
    const [contacts, groups, set, team] = await Promise.all([contactsOf(supabase, req.workspaceId, ids), groupsOf(supabase, req.workspaceId), loadSetRelationships(supabase, req.workspaceId, ids), membersOf(supabase, req.workspaceId)]);
    const named = new Map([...contacts.entries()].map(([id, c]) => [id, c.name]));
    const calls = rows.map(r => callView(r, named));
    // Someone else's personal record on a shared call is never a row of its own. One of us under
    // another address is "Me" (or a teammate); the same name is asked: "You?" (GET-1159).
    let people = withOwnSide(personRows(calls, set).filter(p => inBook(visible, p.contact_id)), contacts, team, req.internalUserId);
    // The agent's per-person proposals (GET-1159), with or without a call read yet, and the domain
    // rules it proposes.
    const [proposals, rules] = await Promise.all([
      supabase.from('contact_relationships').select('contact_id, group_key, confidence, evidence, ask_priority, volume, secondary_group')
        .eq('workspace_id', req.workspaceId).eq('status', 'proposed').order('ask_priority', { ascending: false }).limit(300)
        .then(r => (r.error ? [] : (r.data ?? []).filter(x => inBook(visible, x.contact_id))), () => []),
      supabase.from('relationship_domain_rules').select('domain, group_key, people').eq('workspace_id', req.workspaceId).eq('status', 'proposed')
        .then(r => (r.error ? [] : r.data ?? []), () => []),
    ]);
    const extraNames = await names(supabase, req.workspaceId, proposals.map(x => x.contact_id).filter(id => !named.has(id)));
    people = withProposals(people, proposals, new Map([...named, ...extraNames]));
    if (req.query.filter === 'unsure') people = people.filter(p => p.needs_you);
    const shown = new Set(people.flatMap(p => p.refs));
    res.json({
      groups: groups.map(g => ({ key: g.key, label: g.label, team: !!g.team })),
      people,
      rows: calls.filter(c => shown.has(c.source_ref)),
      rules: rules.map(r => ({ domain: r.domain, group: r.group_key, people: r.people ?? 0 })),
    });
  }));

  router.put('/routing', auth, seat, guarded('PUT /api/logs/routing', async (req, res) => {
    const supabase = db();
    if (!await writer(supabase, req.workspaceId, req.internalUserId)) return res.status(403).json({ error: 'read_only' });
    const sourceRef = String(req.body?.source_ref ?? '');
    const people = Array.isArray(req.body?.people) ? req.body.people.map(String) : null;
    if (!sourceRef || !people?.length) return res.status(400).json({ error: 'source_ref_and_people_required' });
    const { data: row } = await supabase.from('call_relationships').select('*').eq('workspace_id', req.workspaceId).eq('source_ref', sourceRef).maybeSingle();
    if (!row || !verdictVisible(row, await book(supabase, req.workspaceId, req))) return res.status(404).json({ error: 'not_found' });
    const groups = await groupsOf(supabase, req.workspaceId);
    const keys = new Set(groups.map(g => g.key));
    if (people.length !== (row.contact_ids ?? []).length || !people.every(k => keys.has(k))) return res.status(400).json({ error: 'bad_groups' });
    // A person's word: certain, and kept as theirs, so a re-read uses it instead of asking again.
    const now = new Date().toISOString();
    const patch = { people, group_key: callGroupOf(people, groups), unsure: false, confidence: 1, decided_by: 'person', updated_at: now,
      // Read again under the correction (GET-1157), where the call can be.
      read_failed: false, ...(canRereadCall(sourceRef) ? { reread_requested_at: now } : {}) };
    let { error } = await supabase.from('call_relationships').update(patch).eq('workspace_id', req.workspaceId).eq('source_ref', sourceRef);
    if (error && UNKNOWN_COLUMN.has(error.code)) {
      const { read_failed: _f, reread_requested_at: _r, ...older } = patch;
      ({ error } = await supabase.from('call_relationships').update(older).eq('workspace_id', req.workspaceId).eq('source_ref', sourceRef));
    }
    if (error) throw error;
    const retired = await retireFor(supabase, req.workspaceId, sourceRef, row.contact_ids ?? [], people, groups);
    res.json({ source_ref: sourceRef, people, group: callGroupOf(people, groups), retired });
  }));

  // A person's relationship, set by hand (GET-1157). Every call they are on follows it at once and is
  // queued to be read again under it (the worker's routing re-read sweep); their account and contact
  // pages read it first (core loadRelationship). Teammate puts them on our side. null clears it:
  // their next reads are the agent's again.
  router.put('/routing/person', auth, seat, guarded('PUT /api/logs/routing/person', async (req, res) => {
    const supabase = db();
    if (!await writer(supabase, req.workspaceId, req.internalUserId)) return res.status(403).json({ error: 'read_only' });
    const contactId = String(req.body?.contact_id ?? '');
    const group = req.body?.group == null ? null : String(req.body.group);
    if (!UUID.test(contactId)) return res.status(400).json({ error: 'contact_id_required' });
    if (!inBook(await book(supabase, req.workspaceId, req), contactId)) return res.status(404).json({ error: 'not_found' });
    if (group === null) {
      const { error } = await supabase.from('contact_relationships').delete().eq('workspace_id', req.workspaceId).eq('contact_id', contactId);
      if (error && !MISSING.has(error.code)) throw error;
      return res.json({ contact_id: contactId, group: null });
    }
    const groups = await groupsOf(supabase, req.workspaceId);
    const note = typeof req.body?.note === 'string' ? req.body.note.slice(0, 300) : null;
    // "Me" (GET-1159): this person is the viewer under another address (core confirmOwnRecord).
    if (group === 'me') {
      const { data: c } = await supabase.from('contacts').select('email').eq('workspace_id', req.workspaceId).eq('id', contactId).maybeSingle();
      const out = await confirmOwnRecord(supabase, req.workspaceId, { userId: req.internalUserId, contactId, email: c?.email ?? null, groups, note, retire, markInternal });
      return res.json({ contact_id: contactId, group: 'me', ...out });
    }
    if (!groups.some(g => g.key === group)) return res.status(400).json({ error: 'bad_group' });
    const out = await applyPerson(supabase, req.workspaceId, req.internalUserId, contactId, group, groups, { note });
    res.json({ contact_id: contactId, group, ...out });
  }));

  // "This is me" / "This is a teammate" on a contact (GET-1228): the record is a member under another
  // address. The address joins theirs, the record is theirs (as "Me" in Routing) and is hidden from
  // People, the graph, search and counts. user_id null: "Not a teammate", the record comes back.
  router.put('/routing/teammate', auth, seat, guarded('PUT /api/logs/routing/teammate', async (req, res) => {
    const supabase = db();
    if (!await writer(supabase, req.workspaceId, req.internalUserId)) return res.status(403).json({ error: 'read_only' });
    const contactId = String(req.body?.contact_id ?? '');
    if (!UUID.test(contactId)) return res.status(400).json({ error: 'contact_id_required' });
    if (!inBook(await book(supabase, req.workspaceId, req), contactId)) return res.status(404).json({ error: 'not_found' });
    const raw = req.body?.user_id == null ? null : String(req.body.user_id);
    if (raw === null) {
      await restoreAlias(supabase, req.workspaceId, contactId);
      return res.json({ contact_id: contactId, teammate: null, hidden: false });
    }
    const userId = raw === 'me' ? req.internalUserId : raw;
    const team = await membersOf(supabase, req.workspaceId);
    if (userId !== req.internalUserId && !team.some(m => m.userId === userId)) return res.status(400).json({ error: 'not_a_member' });
    const { data: c } = await supabase.from('contacts').select('email').eq('workspace_id', req.workspaceId).eq('id', contactId).maybeSingle();
    const groups = await groupsOf(supabase, req.workspaceId);
    const out = await confirmOwnRecord(supabase, req.workspaceId, {
      userId, setBy: req.internalUserId, contactId, email: c?.email ?? null, groups, retire, markInternal,
      source: 'manual', hide: true, hideAlias,
    });
    res.json({ contact_id: contactId, teammate: userId, me: userId === req.internalUserId, hidden: true, ...out });
  }));

  // "Looks right" (GET-1159): the agent's proposals become the owner's word, as proposed. Their calls
  // were read under them already, so nothing is read again. `contact_ids` limits it; none: every
  // proposal the viewer may see.
  router.post('/routing/confirm', auth, seat, guarded('POST /api/logs/routing/confirm', async (req, res) => {
    const supabase = db();
    if (!await writer(supabase, req.workspaceId, req.internalUserId)) return res.status(403).json({ error: 'read_only' });
    const only = Array.isArray(req.body?.contact_ids) ? req.body.contact_ids.map(String).filter(id => UUID.test(id)) : null;
    let q = supabase.from('contact_relationships').select('contact_id').eq('workspace_id', req.workspaceId).eq('status', 'proposed');
    if (only) q = q.in('contact_id', only);
    const { data, error } = await q.limit(1000);
    if (error && MISSING.has(error.code)) return res.json({ confirmed: 0 });
    if (error) throw error;
    const visible = await book(supabase, req.workspaceId, req);
    const ids = (data ?? []).map(r => r.contact_id).filter(id => inBook(visible, id));
    const at = new Date().toISOString();
    for (let i = 0; i < ids.length; i += 200) {
      const { error: e } = await supabase.from('contact_relationships').update({ status: 'set', set_by: req.internalUserId ?? null, set_at: at })
        .eq('workspace_id', req.workspaceId).eq('status', 'proposed').in('contact_id', ids.slice(i, i + 200));
      if (e) throw e;
    }
    res.json({ confirmed: ids.length });
  }));

  // A rule for a domain (GET-1159), proposed when two or more people there were confirmed the same:
  // apply sets everyone at it the viewer may see (each one's calls follow, as a person setting does);
  // dismiss leaves it be.
  router.post('/routing/rule', auth, seat, guarded('POST /api/logs/routing/rule', async (req, res) => {
    const supabase = db();
    if (!await writer(supabase, req.workspaceId, req.internalUserId)) return res.status(403).json({ error: 'read_only' });
    const domain = String(req.body?.domain ?? '').toLowerCase();
    const apply = req.body?.apply !== false;
    const { data: rule } = await supabase.from('relationship_domain_rules').select('*').eq('workspace_id', req.workspaceId).eq('domain', domain).maybeSingle();
    if (!rule) return res.status(404).json({ error: 'not_found' });
    await supabase.from('relationship_domain_rules').update({ status: apply ? 'set' : 'dismissed', set_by: req.internalUserId ?? null, updated_at: new Date().toISOString() })
      .eq('workspace_id', req.workspaceId).eq('domain', domain);
    if (!apply) return res.json({ domain, applied: 0 });
    const groups = await groupsOf(supabase, req.workspaceId);
    if (!groups.some(g => g.key === rule.group_key)) return res.status(400).json({ error: 'bad_group' });
    const { data: people } = await supabase.from('contacts').select('id, email').eq('workspace_id', req.workspaceId).ilike('email', `%@${domain}`).limit(500);
    const visible = await book(supabase, req.workspaceId, req);
    const ids = (people ?? []).filter(p => String(p.email ?? '').toLowerCase().endsWith(`@${domain}`) && inBook(visible, p.id)).map(p => p.id);
    const onFile = await loadSetRelationships(supabase, req.workspaceId, ids);
    let applied = 0;
    for (const id of ids) {
      const had = onFile.get(id);
      if (had?.status === 'set') continue;   // someone's word stands
      await applyPerson(supabase, req.workspaceId, req.internalUserId, id, rule.group_key, groups, { note: `Everyone at ${domain}` });
      applied++;
    }
    res.json({ domain, applied });
  }));

  // Read again the calls whose read failed (credits out, the model down): one, or every one the
  // viewer can see. The worker's routing re-read sweep takes them within 15 minutes.
  router.post('/routing/retry', auth, seat, guarded('POST /api/logs/routing/retry', async (req, res) => {
    const supabase = db();
    if (!await writer(supabase, req.workspaceId, req.internalUserId)) return res.status(403).json({ error: 'read_only' });
    const only = req.body?.source_ref ? String(req.body.source_ref) : null;
    let q = supabase.from('call_relationships').select('*').eq('workspace_id', req.workspaceId);
    if (only) q = q.eq('source_ref', only);
    const { data, error } = await q.limit(500);
    if (error && MISSING.has(error.code)) return res.json({ queued: 0 });
    if (error) throw error;
    const visible = await book(supabase, req.workspaceId, req);
    const due = (data ?? []).filter(r => verdictVisible(r, visible) && isNotRead(r) && canRereadCall(r.source_ref));
    if (only && !due.length) return res.status(404).json({ error: 'not_found' });
    const now = new Date().toISOString();
    for (const r of due) {
      const { error: e } = await supabase.from('call_relationships').update({ reread_requested_at: now })
        .eq('workspace_id', req.workspaceId).eq('source_ref', r.source_ref);
      if (e) throw e;
    }
    res.json({ queued: due.length });
  }));

  // ── Unmatched (GET-1166) ─────────────────────────────────────────────────────────────────────
  // Calls that came in but matched nobody (unresolved_ingest, pending). A row is the seat's whose
  // note-taker sent it (GET-1143); one from before owners were stamped is anyone's to sort.
  const ownRow = (r, viewer) => { const o = r.raw?.owner_user_id ?? null; return !o || o === viewer; };
  router.get('/unmatched', auth, seat, guarded('GET /api/logs/unmatched', async (req, res) => {
    const supabase = db();
    const { data, error } = await supabase.from('unresolved_ingest')
      .select('id, source, title, occurred_at, summary, detected_names, detected_emails, raw, last_seen_at')
      .eq('workspace_id', req.workspaceId).eq('status', 'pending')
      .order('occurred_at', { ascending: false, nullsFirst: false }).limit(200);
    if (error && MISSING.has(error.code)) return res.json({ rows: [] });
    if (error) throw error;
    res.json({ rows: unmatchedRows(data, req.internalUserId) });
  }));

  // "Who's this with?": { contact_id } picks someone we have; { name, email? } adds them first.
  // The call is attached to them and read again through its note-taker's ingest.
  router.post('/unmatched/:id', auth, seat, guarded('POST /api/logs/unmatched/:id', async (req, res) => {
    const supabase = db();
    if (!await writer(supabase, req.workspaceId, req.internalUserId)) return res.status(403).json({ error: 'read_only' });
    if (!UUID.test(req.params.id)) return res.status(404).json({ error: 'not_found' });
    const { data: row } = await supabase.from('unresolved_ingest').select('*').eq('workspace_id', req.workspaceId).eq('id', req.params.id).maybeSingle();
    if (!row || !ownRow(row, req.internalUserId)) return res.status(404).json({ error: 'not_found' });
    if (row.status !== 'pending') return res.json({ ok: true, already: true });
    if (!RESOLVABLE.has(row.source)) return res.status(400).json({ error: 'unsupported_source' });
    let contactId = req.body?.contact_id ? String(req.body.contact_id) : null;
    if (contactId) {
      if (!UUID.test(contactId) || !inBook(await book(supabase, req.workspaceId, req), contactId)) return res.status(404).json({ error: 'contact_not_found' });
      const { data: c } = await supabase.from('contacts').select('id').eq('workspace_id', req.workspaceId).eq('id', contactId).maybeSingle();
      if (!c) return res.status(404).json({ error: 'contact_not_found' });
    } else {
      const made = await contactFrom(supabase, req.workspaceId, req.internalUserId, req.body ?? {}, newEntity);
      if (made.error) return res.status(400).json({ error: made.error });
      contactId = made.id;
    }
    const out = await resolveRow(supabase, req.workspaceId, row, contactId);
    if (out.error === 'worker_unreachable') return res.status(503).json({ error: 'worker_unreachable' });
    if (out.error) return res.status(400).json({ error: out.error });
    // Picked by a person: theirs even when the read is still running.
    if (!out.resolved) {
      await supabase.from('unresolved_ingest').update({ resolved_entity_id: contactId }).eq('id', row.id).eq('status', 'pending');
    }
    res.json({ id: row.id, contact_id: contactId, resolved: !!out.resolved });
  }));

  router.get('/signals', auth, seat, guarded('GET /api/logs/signals', async (req, res) => {
    const supabase = db();
    const { data, error } = await supabase.from('claims').select('entity_id, property, value, computed_at')
      .eq('workspace_id', req.workspaceId).like('property', 'signal.%').is('invalid_at', null)
      .order('computed_at', { ascending: false }).limit(300);
    if (error) throw error;
    const visible = await book(supabase, req.workspaceId, req);
    const rows = (data ?? []).filter(r => r.entity_id && inBook(visible, r.entity_id)).slice(0, 150);
    const ids = [...new Set(rows.map(r => r.entity_id))];
    const [people, companies] = await Promise.all([
      ids.length ? supabase.from('contacts').select('id, first_name, last_name, email').eq('workspace_id', req.workspaceId).in('id', ids) : { data: [] },
      ids.length ? supabase.from('companies').select('id, name, domain').eq('workspace_id', req.workspaceId).in('id', ids) : { data: [] },
    ]);
    const label = new Map([...(people.data ?? []).map(c => [c.id, { name: nameOf(c), kind: 'contact' }]), ...(companies.data ?? []).map(c => [c.id, { name: c.name ?? c.domain, kind: 'company' }])]);
    res.json({
      rows: rows.map(r => ({
        entity_id: r.entity_id, entity: label.get(r.entity_id)?.name ?? null, kind: label.get(r.entity_id)?.kind ?? null,
        signal: r.property.replace(/^signal\./, ''), detected: r.value?.detected ?? null, implies: r.value?.implies ?? null,
        score: r.value?.score ?? null, at: r.computed_at,
      })),
    });
  }));

  router.get('/identity', auth, seat, guarded('GET /api/logs/identity', async (req, res) => {
    const supabase = db();
    const result = await audit(supabase, req.workspaceId);
    const visible = await book(supabase, req.workspaceId, req);
    const subjects = (result.findings ?? []).filter(f => f.check === 'resolved').flatMap(f => (f.subjects ?? []).map(s => ({ ...s, severity: f.severity })))
      .filter(s => (s.entity_ids ?? []).length > 1 && s.entity_ids.every(id => inBook(visible, id)));
    const named = await names(supabase, req.workspaceId, subjects.flatMap(s => s.entity_ids));
    res.json({
      rows: subjects.slice(0, 100).map(s => ({
        entity_ids: s.entity_ids, names: s.entity_ids.map(id => named.get(id) ?? null), who: s.who ?? null,
        why: s.why ?? null, confidence: s.confidence ?? null,
      })),
    });
  }));

  router.post('/identity/merge', auth, seat, guarded('POST /api/logs/identity/merge', async (req, res) => {
    const supabase = db();
    if (!await writer(supabase, req.workspaceId, req.internalUserId)) return res.status(403).json({ error: 'read_only' });
    const keep = String(req.body?.keep ?? '');
    const drop = (Array.isArray(req.body?.drop) ? req.body.drop : []).map(String).filter(id => id !== keep);
    if (!UUID.test(keep) || !drop.length || !drop.every(id => UUID.test(id))) return res.status(400).json({ error: 'keep_and_drop_required' });
    const visible = await book(supabase, req.workspaceId, req);
    if (![keep, ...drop].every(id => inBook(visible, id))) return res.status(404).json({ error: 'not_found' });
    const merged = [];
    for (const d of drop) merged.push({ drop_id: d, summary: await merge(supabase, req.workspaceId, keep, d) });
    res.json({ keep, merged });
  }));

  router.post('/identity/unmerge', auth, seat, guarded('POST /api/logs/identity/unmerge', async (req, res) => {
    const supabase = db();
    if (!await writer(supabase, req.workspaceId, req.internalUserId)) return res.status(403).json({ error: 'read_only' });
    const dropId = String(req.body?.drop_id ?? '');
    if (!UUID.test(dropId)) return res.status(400).json({ error: 'drop_id_required' });
    res.json({ drop_id: dropId, summary: await unmerge(supabase, req.workspaceId, dropId) });
  }));

  return router;
}
