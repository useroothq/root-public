// /api/meetings — the Meetings page (GET-1092): every recorded call, from any note-taker, and one
// call's summary, transcript, follow-up card and HubSpot note. The rules are in lib/meetingsTable.mjs.
//
// One write: POST /crm-note (GET-1109) puts a call's summary on HubSpot when a person presses the
// button, on any call that summary was shown for, however old, and never one with an internal
// recording. meeting_crm_notes makes it one note a call: rows are taken before HubSpot is called, and a
// write with no clear answer stays unknown until a person sends it again. The transcript never goes. A follow-up card comes through loadFollowUpCards, so this tab shows what the Inbox shows.
//
// POST /share (GET-1123) gives a teammate a call, or takes it back. Only someone with their own access
// to the call can, and it covers only the recordings they can read.
//
// The list never selects a claim's content. A transcript is read by claim id, in meetingDetail, after
// canReadMeetingRaw has passed. Errors log the route and the message, never a body.

import { workspaceIsOpen } from '@useroothq/core';
import { Router } from 'express';
import {
  getSupabaseClient, listInternalMeetings, loadMessageViewer, callPageSeries, getInternalEntityIds,
  getInternalIdentities, loadOwnDomains, crmWritebackEnabled, hubspotWritebackToken, resolveHubspotTargets,
  hubspotMeetingNoteProperties, addMeetingNoteToHubspot, getWorkspaceTimezone, meetingPlace,
  canReadMeetingRaw, privateHiddenIds, withoutPrivate, loadConversationCards,
} from '@useroothq/core';
import { verifySupabaseAuth } from '../../middleware/supabaseAuth.mjs';
import { isWorkspaceAdmin, isWorkspaceMember } from '../../lib/authz.mjs';
import { viewerVisibleAccountSet } from '../../lib/visibility.mjs';
import { requireFeature } from '../../lib/access.mjs';
import { hubspotLinker } from '../../lib/crmLinks.mjs';
import { DEFAULT_STATUSES, loadFollowUpCards } from './followUps.mjs';
import {
  withConversationCards, buildMeetingRow, callFor, foldMeetings, followUpOf, heldMinutes, meetingDetail, markNoteUnknown, meetingKeysOf,
  noteRowOf, pageOf, parseRef, roomOf, sharableRefs, takeNoteRow,
} from '../../lib/meetingsTable.mjs';
import { logView } from '../../lib/viewLog.mjs';

const CLAIM_PAGE = 1000;
const MAX_CLAIMS = 20 * CLAIM_PAGE;
const CHUNK = 200;
const PAGE_SIZE = 50;
const DETAIL_SECTIONS = new Set(['Next steps', 'Sales call score', 'Went well', 'Improve']);
const RECORDING_ID = /^recording:([0-9a-f-]{36})$/;
const USER_ID = /^[0-9a-f-]{36}$/;

async function inChunks(values, read) {
  const out = [];
  const list = [...new Set(values)].filter(Boolean);
  for (let i = 0; i < list.length; i += CHUNK) {
    const { data, error } = await read(list.slice(i, i + CHUNK));
    if (error) throw error;
    out.push(...(data ?? []));
  }
  return out;
}

/** Every meeting_notes claim's metadata, newest first. No content. */
async function noteRows(supabase, workspaceId) {
  const rows = [];
  for (let from = 0; rows.length < MAX_CLAIMS; from += CLAIM_PAGE) {
    const { data, error } = await supabase.from('claims').select('id, entity_id, valid_from, meta:value->metadata')
      .eq('workspace_id', workspaceId).like('property', 'note.%').is('invalid_at', null)
      .eq('value->metadata->>doc_type', 'meeting_notes')
      .order('valid_from', { ascending: false }).range(from, from + CLAIM_PAGE - 1);
    if (error) throw error;
    rows.push(...(data ?? []));
    if ((data ?? []).length < CLAIM_PAGE) break;
  }
  return rows;
}

/** Who is asking and what they may see, worked out once for the whole read. */
async function viewerScope(supabase, req) {
  const workspaceId = req.workspaceId;
  const isAdmin = await isWorkspaceAdmin(supabase, workspaceId, req.internalUserId);
  const loaded = await loadMessageViewer(supabase, workspaceId, req.internalUserId);
  // A share ends when they leave: one from before they last joined opens nothing.
  const { data: seat } = await supabase.from('workspace_members').select('created_at')
    .eq('workspace_id', workspaceId).eq('user_id', req.internalUserId).maybeSingle();
  const { data: shared, error } = await supabase.from('meeting_shares').select('meeting_ref')
    .eq('workspace_id', workspaceId).eq('user_id', req.internalUserId).gte('created_at', seat?.created_at ?? new Date(0).toISOString());
  if (error) throw error;
  const sharedRefs = new Set((shared ?? []).map(s => s.meeting_ref));
  const viewer = { ...(loaded ?? { emails: new Set() }), userId: req.internalUserId, isAdmin, sharedRefs };
  const open = await workspaceIsOpen(supabase, workspaceId);
  const set = await viewerVisibleAccountSet(supabase, workspaceId, req.internalUserId, { isAdmin });
  // An admin reads every account but not someone else's personal records (GET-1143, GET-1269).
  const book = set.unrestricted
    ? (isAdmin ? withoutPrivate(null, (await privateHiddenIds(supabase, workspaceId, req.internalUserId)).ids) : null)
    : set.ids;
  return { viewer, open, book };
}

async function visibleCalls(supabase, req) {
  const workspaceId = req.workspaceId;
  const [{ viewer, open, book }, notes, internalCalls, internal] = await Promise.all([
    viewerScope(supabase, req), noteRows(supabase, workspaceId), listInternalMeetings(supabase, workspaceId),
    getInternalEntityIds(supabase, workspaceId),
  ]);
  // Each call's card, for its class under the Message content setting (GET-1435). A card we cannot
  // load leaves the notes' stamp to decide; a call with neither stays with the people on it.
  const cards = await loadConversationCards(supabase, workspaceId, [...new Set(notes.map(r => r.meta?.source_ref).filter(Boolean))])
    .catch(() => new Map());
  const rows = withConversationCards(notes, cards);
  const internalRefs = new Set(internalCalls.flatMap(c => c.refs ?? [c.ref]));
  const calls = foldMeetings(rows);
  const contacts = await inChunks(calls.flatMap(roomOf), ids =>
    supabase.from('contacts').select('id, company_id, first_name, last_name, email').eq('workspace_id', workspaceId).in('id', ids));
  const companyOf = new Map(contacts.filter(c => c.company_id).map(c => [c.id, c.company_id]));
  const listed = calls.map(c => callFor(c, viewer, { open, book, internalRefs, companyOf, internal })).filter(Boolean);
  return { viewer, open, listed, companyOf, contacts, internal, internalRefs };
}

/** Is this address ours? Anyone on the team, or any domain the workspace owns. */
async function ownAddresses(supabase, workspaceId) {
  const [identities, domains] = await Promise.all([
    getInternalIdentities(supabase, workspaceId), loadOwnDomains(supabase, workspaceId),
  ]);
  const emails = new Set(identities.filter(i => i.kind === 'email').map(i => String(i.value).toLowerCase()));
  const owned = new Set([...domains].map(d => String(d).toLowerCase()));
  return (email) => emails.has(email) || owned.has(email.split('@')[1]);
}

async function rowsFor(supabase, workspaceId, { listed, companyOf, contacts, internal, viewer, open }) {
  const refs = listed.flatMap(c => c.refs);
  const ids = refs.map(ref => parseRef(ref).id);
  const owners = listed.flatMap(c => c.rows.map(r => r.meta?.owner_user_id));
  const hostEmails = listed.flatMap(c => c.rows.map(r => String(r.meta?.host_email ?? '').toLowerCase()));
  const room = listed.flatMap(roomOf);
  const contactsById = new Map(contacts.map(c => [c.id, {
    id: c.id, email: c.email ?? null, name: [c.first_name, c.last_name].filter(Boolean).join(' ') || null,
  }]));
  // A note's subject that isn't a person is the company itself.
  const filedOn = listed.flatMap(c => c.rows.map(r => r.entity_id)).filter(id => !contactsById.has(id));
  const [companies, users, usersByEmail, ours, held, scores, pages, recordings, shared, events, cards] = await Promise.all([
    inChunks([...companyOf.values(), ...filedOn], chunk =>
      supabase.from('companies').select('id, name, domain').eq('workspace_id', workspaceId).in('id', chunk)),
    inChunks(owners, chunk => supabase.from('users').select('id, name, email').in('id', chunk)),
    // Our own members only: a host's address must never pull a name from another workspace.
    supabase.from('workspace_members').select('users:user_id(id, name, email)').eq('workspace_id', workspaceId)
      .then(({ data, error }) => { if (error) throw error; return (data ?? []).map(m => m.users).filter(Boolean); }),
    ownAddresses(supabase, workspaceId),
    inChunks(room, chunk => supabase.from('observations')
      .select('source, entity_id, external_id, minutes:raw->>duration_minutes, note_id:raw->>note_id, meeting_id:raw->>meeting_id')
      .eq('workspace_id', workspaceId).eq('property', 'interaction.meeting_held').in('entity_id', chunk)
      .not('raw->>duration_minutes', 'is', null)),
    inChunks(ids, chunk =>
      supabase.from('call_scorecards').select('meeting_id, overall').eq('workspace_id', workspaceId).in('meeting_id', chunk)),
    inChunks(refs.map(ref => callPageSeries(parseRef(ref).system, parseRef(ref).id)), chunk =>
      supabase.from('documents').select('id, series').eq('workspace_id', workspaceId).eq('kind', 'call').eq('status', 'live')
        .is('deleted_at', null).in('series', chunk)),
    inChunks(refs.filter(ref => parseRef(ref).system === 'recall').map(ref => parseRef(ref).id), chunk =>
      supabase.from('meeting_recordings').select('recall_bot_id, duration_minutes, meeting_url').eq('workspace_id', workspaceId)
        .in('recall_bot_id', chunk)),
    inChunks(refs, chunk => supabase.from('meeting_shares').select('meeting_ref, user_id, shared_by')
      .eq('workspace_id', workspaceId).in('meeting_ref', chunk)),
    inChunks(room, chunk => supabase.from('observations').select('entity_id, at:observed_at, location:raw->>location')
      .eq('workspace_id', workspaceId).eq('source', 'google_calendar').in('entity_id', chunk)
      .not('raw->>location', 'is', null)),
    // Keep private / Share memory (GET-1390). Before its migration: every call on auto.
    inChunks(refs, chunk => supabase.from('conversations').select('ref, memory_visibility')
      .eq('workspace_id', workspaceId).in('ref', chunk)).catch(() => []),
  ]);
  const choiceOf = new Map(cards.map(c => [c.ref, c.memory_visibility ?? 'auto']));
  const shares = new Map();
  for (const s of shared) (shares.get(s.meeting_ref) ?? shares.set(s.meeting_ref, []).get(s.meeting_ref)).push(s);
  const ctx = {
    companyOf, contactsById, internal, ours, viewer, open, shares, events,
    places: new Map(recordings.map(r => [r.recall_bot_id, meetingPlace(r.meeting_url)])),
    names: new Map(usersByEmail.map(u => [u.id, u.name || u.email])),
    companies: new Map(companies.map(c => [c.id, c])),
    hosts: new Map(users.map(u => [u.id, u.name || u.email])),
    hostsByEmail: new Map(usersByEmail.filter(u => u.name && u.email).map(u => [u.email.toLowerCase(), u.name])),
    scores: new Map(scores.filter(s => s.overall != null).map(s => [s.meeting_id, Number(s.overall)])),
    minutes: new Map([...heldMinutes(held), ...recordings.filter(r => r.duration_minutes != null).map(r => [r.recall_bot_id, Math.round(Number(r.duration_minutes))])]),
    pages: new Map(pages.map(p => [String(p.series).split(':').slice(2).join(':'), p.id])),
  };
  return listed.map(c => ({ ...buildMeetingRow(c, ctx), memory: meetingMemory(c, choiceOf, viewer) }));
}

/**
 * The call's memory control (GET-1390): what its card chose, whether its memory is shared now, and
 * whether this viewer may change it (the call is theirs). Pure.
 */
export function meetingMemory(call, choiceOf, viewer) {
  const choice = call.refs.map(ref => choiceOf.get(ref)).find(v => v && v !== 'auto') ?? 'auto';
  const cls = call.rows.map(r => r.meta?.conversation_class).find(Boolean) ?? null;
  const personal = call.rows.some(r => r.meta?.visibility === 'personal');
  const shared = choice === 'shared' || (choice === 'auto' && cls === 'business' && !personal);
  const mine = !!viewer?.userId && call.rows.some(r => r.meta?.owner_user_id === viewer.userId);
  return { choice, shared, can_change: mine && !call.byShare };
}

/** The call's summary and words for this viewer, with the call page they came from. */
async function callWords(supabase, workspaceId, call, viewer, open) {
  const words = await meetingDetail(call, viewer, {
    open,
    readContent: async (claimId) => {
      const { data } = await supabase.from('claims').select('content:value->>content')
        .eq('workspace_id', workspaceId).eq('id', claimId).maybeSingle();
      return data?.content ?? null;
    },
  });
  const series = call.refs.map(ref => callPageSeries(parseRef(ref).system, parseRef(ref).id));
  const { data: pages } = await supabase.from('documents').select('sections').eq('workspace_id', workspaceId)
    .eq('kind', 'call').eq('status', 'live').is('deleted_at', null).in('series', series).limit(1);
  const sections = Array.isArray(pages?.[0]?.sections) ? pages[0].sections : [];
  return { words, sections, summary: sections.find(s => s.label === 'Summary')?.body ?? words.recap ?? null };
}

/** The card this call produced, as the Inbox would show it to this viewer. Never fails the sheet. */
async function callCard(supabase, req, call, accountId, others, scope = null) {
  const opts = { statuses: DEFAULT_STATUSES, scope };
  const [byKey, byAccount] = await Promise.all([
    loadFollowUpCards(supabase, req.workspaceId, req, { ...opts, meetingKeys: meetingKeysOf(call) }),
    accountId ? loadFollowUpCards(supabase, req.workspaceId, req, { ...opts, accountId }) : { cards: [] },
  ]);
  return followUpOf(call, [...byKey.cards, ...byAccount.cards], accountId, others);
}

/** The account's other calls, to tell this call's card from theirs. */
const otherCalls = ({ listed, companyOf }, call, accountId) => (!accountId ? [] : listed.filter(c => c !== call
  && roomOf(c).some(id => id === accountId || companyOf.get(id) === accountId)));

/** Nothing of a call that holds an internal recording goes to the CRM, nor from someone who holds it only by a share. */
const noCrm = (call, { internalRefs }) => call.byShare || call.refs.some(ref => internalRefs.has(ref));

/** The card that places the note, whoever presses: its deal is a fact, the reviewer rule is for reading. */
const placingCard = (supabase, req, call, accountId, others) =>
  callCard(supabase, req, call, accountId, others, 'team').catch(() => null);

/** Where this call's note would land. The outside people on it, not our own. */
async function noteTargets(supabase, workspaceId, call, card, accountId, { contacts, internal }) {
  const room = new Set(roomOf(call).filter(id => !internal.has(id)));
  const to = contacts.filter(c => room.has(c.id) && c.email).map(c => c.email);
  return resolveHubspotTargets(supabase, workspaceId, {
    account_entity_id: accountId, deal_entity_id: card?.deal_id ?? null,
    content: { attribution: card?.attribution ?? null, email: { to } },
  });
}

/** The HubSpot record a note can be opened on: its deal, else its company. */
async function noteLink(supabase, workspaceId, targets) {
  const link = await hubspotLinker(supabase, workspaceId).catch(() => null);
  if (!link) return null;
  if (targets.dealIds[0]) return link('deal', targets.dealIds[0]);
  return targets.companyId ? link('company', targets.companyId) : null;
}

/** What the CRM tab's button shows. */
async function noteState(supabase, req, call, accountId, others, visible) {
  const { workspaceId } = req;
  const [row, on, token, card] = await Promise.all([
    noteRowOf(supabase, workspaceId, call),
    crmWritebackEnabled(supabase, workspaceId).catch(() => false),
    hubspotWritebackToken(supabase, workspaceId).catch(() => null),
    placingCard(supabase, req, call, accountId, others),
  ]);
  const targets = await noteTargets(supabase, workspaceId, call, card, accountId, visible);
  const url = await noteLink(supabase, workspaceId, targets);
  const placed = !!(targets.companyId || targets.dealIds.length || targets.contactIds?.length);
  return {
    added_at: row?.state === 'added' ? row.created_at : null, unknown: row?.state === 'unknown', url,
    blocked: !token ? 'hubspot_not_connected' : !on ? 'writeback_off' : !placed ? 'not_in_hubspot' : null,
  };
}

/** A pasted test link that matched nobody: only its row holds the words, and only admins get it. */
async function unmatchedRows(supabase, workspaceId, viewer) {
  const { data, error } = await supabase.from('meeting_recordings')
    .select('id, title, start_at, duration_minutes, meeting_url, owner_user_id').eq('workspace_id', workspaceId)
    .not('transcript_text', 'is', null).order('start_at', { ascending: false }).limit(200);
  if (error) throw error;
  // Admins see that an unmatched recording exists, to fix its matching; its owner sees their own.
  // Its words follow the call rule in /detail (GET-1269).
  return (data ?? []).filter(r => viewer.isAdmin || (r.owner_user_id && r.owner_user_id === viewer.userId)).map(r => ({
    id: `recording:${r.id}`, title: r.title || 'Meeting', date: r.start_at, host: null, contacts: [], account: null,
    location: meetingPlace(r.meeting_url), can_share: false, shared_with: [], shared_by: null,
    minutes: r.duration_minutes == null ? null : Math.round(Number(r.duration_minutes)),
    source: 'recall', sources: ['recall'], score: null, page_id: null,
  }));
}

export function meetingsRouter({ db = getSupabaseClient } = {}) {
  const router = Router();

  // Every plan reads its calls, as it does its Inbox and Tasks (the page's route gates on tasks).
  // Only sending the bot is Custom: that is meetingBot.mjs.
  const member = async (req, res, next) => {
    const workspaceId = req.query.workspaceId ?? req.body?.workspaceId;
    if (typeof workspaceId !== 'string') return res.status(400).json({ error: 'workspaceId_required' });
    if (!req.internalUserId || !await isWorkspaceMember(db(), workspaceId, req.internalUserId)) {
      return res.status(403).json({ error: 'not_a_member' });
    }
    req.workspaceId = workspaceId;
    next();
  };

  router.get('/', verifySupabaseAuth, member, requireFeature('tasks'), async (req, res) => {
    try {
      const supabase = db();
      const visible = await visibleCalls(supabase, req);
      const { viewer } = visible;
      const rows = await rowsFor(supabase, req.workspaceId, visible);
      rows.push(...await unmatchedRows(supabase, req.workspaceId, viewer));
      rows.sort((a, b) => String(b.date).localeCompare(String(a.date)));
      // ?ref= is one call by any of its recordings (the Inbox's "open this meeting", GET-1156); a
      // call this viewer can't see is simply not in the answer.
      if (req.query.ref) {
        const ref = String(req.query.ref);
        const call = visible.listed.find(c => c.refs.includes(ref));
        const hit = rows.filter(r => r.id === (call?.ref ?? ref));
        return res.json({ rows: hit, total: hit.length, page: 1, page_size: PAGE_SIZE });
      }
      res.json(pageOf(rows, { q: req.query.q, page: Number(req.query.page) || 1, pageSize: PAGE_SIZE }));
    } catch (err) {
      console.error('[GET /api/meetings]', err.message);
      res.status(500).json({ error: 'internal_error' });
    }
  });

  /** The newest engine v2 read of this call, shaped for the drawer, or null (none yet, or no table). */
  async function ourRead(supabase, workspaceId, refs) {
    const { data, error } = await supabase.from('engine_v2_runs').select('output, created_at')
      .eq('workspace_id', workspaceId).eq('kind', 'conversation').in('source_ref', refs)
      .order('created_at', { ascending: false }).limit(1).maybeSingle();
    if (error || !data?.output) return null;
    const o = data.output;
    const f = o.frame ?? null;
    const nameOf = (ref) => (o.roster ?? []).find(p => p.ref === ref)?.name ?? null;
    const names = (refs_) => (refs_ ?? []).map(nameOf).filter(Boolean);
    const step = o.call?.next_step ?? null;
    return {
      type: f?.type ?? null, about: f?.about ?? null,
      same_side: names(f?.same_side), other_side: names(f?.other_side),
      discussed: (f?.discussed ?? []).map(d => ({ name: d.name, what: d.what ?? null, note: d.note ?? null })),
      memo: o.memo ?? null,
      next_step: step ? { what: step.what, owner: nameOf(step.owner) ?? step.owner ?? null, when: step.when ?? null, agreed: !!step.agreed } : null,
      written_at: data.created_at,
    };
  }

  router.get('/detail', verifySupabaseAuth, member, requireFeature('tasks'), async (req, res) => {
    try {
      const supabase = db();
      const id = String(req.query.id ?? '');

      const recording = RECORDING_ID.exec(id);
      if (recording) {
        const isAdmin = await isWorkspaceAdmin(supabase, req.workspaceId, req.internalUserId);
        const { data } = await supabase.from('meeting_recordings').select('transcript_text, owner_user_id')
          .eq('workspace_id', req.workspaceId).eq('id', recording[1]).maybeSingle();
        if (!data?.transcript_text) return res.status(404).json({ error: 'not_found' });
        const own = !!data.owner_user_id && data.owner_user_id === req.internalUserId;
        if (!isAdmin && !own) return res.status(404).json({ error: 'not_found' });
        logView(req, 'meeting', id);
        // The words are the recorder's (GET-1269): an admin sees the recording exists, not what was said.
        const viewer = await loadMessageViewer(supabase, req.workspaceId, req.internalUserId);
        const canRead = canReadMeetingRaw({ owner_user_id: data.owner_user_id ?? null }, viewer);
        return res.json({ summary: null, transcript: canRead ? data.transcript_text : null, transcript_locked: !canRead, sections: [], follow_up: null, crm_note: null });
      }

      const visible = await visibleCalls(supabase, req);
      const { viewer, open, listed } = visible;
      const call = listed.find(c => c.refs.includes(id));
      // Not listed reads as not there: a viewer outside the book learns nothing from the id.
      if (!call) return res.status(404).json({ error: 'not_found' });
      logView(req, 'meeting', call.refs?.[0] ?? id);

      const { words, sections, summary } = await callWords(supabase, req.workspaceId, call, viewer, open);
      const [row] = await rowsFor(supabase, req.workspaceId, { ...visible, listed: [call] });
      const accountId = row.account?.id ?? null;
      const others = otherCalls(visible, call, accountId);
      const follow_up = await callCard(supabase, req, call, accountId, others).catch((err) => {
        console.error('[GET /api/meetings/detail] card', err.message);
        return null;
      });
      const crm_note = noCrm(call, visible) ? null
        : await noteState(supabase, req, call, accountId, others, visible).catch((err) => {
          console.error('[GET /api/meetings/detail] note', err.message);
          return null;
        });
      // Our own read of the call (GET-1171), from the transcript, in place of the note-taker's summary:
      // what it was for, who was on which side, who was discussed, the memo and the next step. Only for
      // someone who may read the words it came from.
      const ours = words.transcript_locked ? null : await ourRead(supabase, req.workspaceId, call.refs).catch(() => null);
      // The summary and the call page's sections are written from the transcript: locked words lock
      // them too (GET-1269).
      res.json({
        summary: words.transcript_locked ? null : summary, ours, transcript: words.transcript, transcript_locked: words.transcript_locked,
        sections: words.transcript_locked ? [] : sections.filter(s => DETAIL_SECTIONS.has(s.label)).map(s => ({ label: s.label, body: s.body })),
        follow_up, crm_note,
      });
    } catch (err) {
      console.error('[GET /api/meetings/detail]', err.message);
      res.status(500).json({ error: 'internal_error' });
    }
  });

  // POST /api/meetings/share { workspaceId, id, userId, shared }  shared: false takes it back.
  router.post('/share', verifySupabaseAuth, member, requireFeature('tasks'), async (req, res) => {
    try {
      const supabase = db();
      const { workspaceId } = req;
      const id = String(req.body?.id ?? '');
      const userId = String(req.body?.userId ?? '');
      if (!USER_ID.test(userId) || userId === req.internalUserId) return res.status(400).json({ error: 'bad_user' });
      const { viewer, open, listed } = await visibleCalls(supabase, req);
      const call = listed.find(c => c.refs.includes(id));
      if (!call) return res.status(404).json({ error: 'not_found' });
      const refs = sharableRefs(call, viewer, open);
      if (!refs.length) return res.status(403).json({ error: 'not_yours' });
      if (req.body?.shared === false) {
        const { error } = await supabase.from('meeting_shares').delete().eq('workspace_id', workspaceId)
          .eq('user_id', userId).in('meeting_ref', refs);
        if (error) throw error;
        return res.json({ ok: true });
      }
      if (!await isWorkspaceMember(supabase, workspaceId, userId)) return res.status(400).json({ error: 'bad_user' });
      const { error } = await supabase.from('meeting_shares').upsert(
        refs.map(ref => ({ workspace_id: workspaceId, meeting_ref: ref, user_id: userId, shared_by: req.internalUserId })),
        { onConflict: 'workspace_id,meeting_ref,user_id', ignoreDuplicates: true },
      );
      if (error) throw error;
      res.json({ ok: true });
    } catch (err) {
      console.error('[POST /api/meetings/share]', err.message);
      res.status(500).json({ error: 'internal_error' });
    }
  });

  // POST /api/meetings/memory { workspaceId, id, visibility: 'private' | 'shared' | 'auto' } (GET-1390):
  // "Keep private" / "Share memory" on the call. Only the person whose call it is. Its facts follow.
  router.post('/memory', verifySupabaseAuth, member, requireFeature('tasks'), async (req, res) => {
    try {
      const supabase = db();
      const { workspaceId } = req;
      const id = String(req.body?.id ?? '');
      const visibility = String(req.body?.visibility ?? '');
      if (!['private', 'shared', 'auto'].includes(visibility)) return res.status(400).json({ error: 'bad_visibility' });
      const { viewer, listed } = await visibleCalls(supabase, req);
      const call = listed.find(c => c.refs.includes(id));
      if (!call) return res.status(404).json({ error: 'not_found' });
      if (!meetingMemory(call, new Map(), viewer).can_change) return res.status(403).json({ error: 'not_yours' });
      const at = new Date().toISOString();
      const { error } = await supabase.from('conversations').upsert(
        call.refs.map(ref => ({ workspace_id: workspaceId, ref, tool: /^source:\/\/([a-z0-9_-]+)\//i.exec(ref)?.[1]?.toLowerCase() ?? 'call',
          memory_visibility: visibility, updated_at: at })),
        { onConflict: 'workspace_id,ref' },
      );
      if (error) throw error;
      const { error: remarkError } = await supabase.rpc('remark_memory_visibility', { p_workspace: workspaceId, p_apply: true });
      if (remarkError) console.warn('[POST /api/meetings/memory] re-mark failed:', remarkError.message);
      res.json({ ok: true, memory: meetingMemory(call, new Map(call.refs.map(r => [r, visibility])), viewer) });
    } catch (err) {
      console.error('[POST /api/meetings/memory]', err.message);
      res.status(500).json({ error: 'internal_error' });
    }
  });

  // POST /api/meetings/crm-note { workspaceId, id, force }  Signed-in people only: a key can't press this.
  router.post('/crm-note', verifySupabaseAuth, member, requireFeature('tasks'), requireFeature('crmSync'), async (req, res) => {
    let taken = null;
    const supabase = db();
    const release = async () => {
      if (!taken) return;
      await supabase.from('meeting_crm_notes').delete().eq('workspace_id', req.workspaceId).in('meeting_ref', taken.refs)
        .eq('state', 'writing');
    };
    try {
      const workspaceId = req.workspaceId;
      const id = String(req.body?.id ?? '');
      const visible = await visibleCalls(supabase, req);
      const call = visible.listed.find(c => c.refs.includes(id));
      if (!call || noCrm(call, visible)) return res.status(404).json({ error: 'not_found' });
      if (!await crmWritebackEnabled(supabase, workspaceId)) return res.status(409).json({ error: 'writeback_off' });
      const token = await hubspotWritebackToken(supabase, workspaceId).catch(() => null);
      if (!token) return res.status(409).json({ error: 'hubspot_not_connected' });

      const { summary } = await callWords(supabase, workspaceId, call, visible.viewer, visible.open);
      if (!summary) return res.status(409).json({ error: 'no_summary' });

      const lock = await takeNoteRow(supabase, workspaceId, call, req.internalUserId, { force: req.body?.force === true });
      if (lock.done) return res.json({ added_at: lock.done, already: true });
      if (lock.busy) return res.status(409).json({ error: 'in_progress' });
      if (lock.unknown) return res.status(409).json({ error: 'unknown', message: 'This may already be in HubSpot. Check the record first.' });
      taken = call;

      const [row] = await rowsFor(supabase, workspaceId, { ...visible, listed: [call] });
      const accountId = row.account?.id ?? null;
      const card = await placingCard(supabase, req, call, accountId, otherCalls(visible, call, accountId));
      const targets = await noteTargets(supabase, workspaceId, call, card, accountId, visible);
      const [{ data: user }, timeZone] = await Promise.all([
        supabase.from('users').select('name').eq('id', req.internalUserId).maybeSingle(),
        getWorkspaceTimezone(supabase, workspaceId).catch(() => undefined),
      ]);
      // From here on HubSpot may hold the note: only a clear refusal gives the rows back.
      const written = taken;
      taken = null;
      const out = await addMeetingNoteToHubspot({
        supabase, workspaceId, token, targets, meetingRef: call.ref, approverId: req.internalUserId,
        properties: hubspotMeetingNoteProperties({
          meeting: { title: row.title, at: row.date }, summary, approverName: user?.name ?? null, timeZone,
        }),
      });
      if (out.error) {
        if (out.uncertain) await markNoteUnknown(supabase, workspaceId, call);
        else { taken = written; await release(); }
        const status = out.error === 'crm_write_not_allowed' ? 403 : out.error === 'not_in_hubspot' ? 409 : 502;
        return res.status(status).json({ error: out.error, message: out.message });
      }
      const now = new Date().toISOString();
      // HubSpot holds the note now, so a row that can't be updated stays and ends up unknown, never free.
      const { error } = await supabase.from('meeting_crm_notes').update({ state: 'added', hubspot_note_id: out.id, created_at: now })
        .eq('workspace_id', workspaceId).in('meeting_ref', call.refs);
      if (error) console.error('[POST /api/meetings/crm-note] keep id', error.message);
      res.json({ added_at: now, url: await noteLink(supabase, workspaceId, targets) });
    } catch (err) {
      console.error('[POST /api/meetings/crm-note]', err.message);
      await release().catch(() => {});
      res.status(500).json({ error: 'internal_error' });
    }
  });

  return router;
}
