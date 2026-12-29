// Conversation engine v2: file one read for real (GET-1171, GET-1174). What the four passes found
// goes onto the records with the app's own writers; no model is called here.
//
//   learned, question   → Profile: a fact on the person or company it is about, with its section,
//                         signal, context, quote, lines and source
//   ours, response      → "What we promised": our side's statements, on the record they were made to
//   mention (a name)    → Memory: a mention of that person or company; resolved to a record we have
//                         only when certain, else left for Identity → Not on file yet
//   mention (no name)   → a fact on the named person it concerns, never a new "Immigration lawyer"
//   todo                → Tasks (`fileTodos`, the caller's task writer)
//   promise             → a fact on the account it was made to, metadata.promise (GET-1856); never a task
//   a company's size    → also a `headcount` state observation on the company (GET-1838)
//   where a company came from → also an `acquisition_source` state observation on it (GET-1857)
//   the size of their CS team → also a `cs_team_size` state observation on the company (GET-1858)
//   changes             → updates retire the older fact (kept as history), resolves close it,
//                         contradicts flag both; a promise on file is updated by a new promise or
//                         withdrawn (retired, metadata.promise.status 'withdrawn'), GET-1900
//   about_id            → a known record the reader named by its ref (GET-1900): the fact, promise
//                         or mention lands on that record; a bare name is matched as before
//   because, answers    → cause links between the claims they became (claim_links caused_by,
//                         GET-1802): "the budget froze because the CFO left", "our reply because of
//                         their objection". Only between items of this call that were both filed.
//   theme               → the theme the reader named for the fact (GET-1845), linked in claim_themes
//                         before the live hook runs, so the embedding path leaves it alone
// The current engine's facts from the same call are retired (invalid_at), never deleted.
//
// Shared by the apply script (CLI backfills) and the worker (every new call, live).
import { createHash } from 'node:crypto';
import { saveNote, getWorkspaceEntityId } from '../db/notes.js';
import { isNameLike } from './names.mjs';
import { upsertInsightItems } from '../db/insights.js';
import { getPersonalEntityIds } from '../db/relationship.js';
import { conversationClass, memoryVisibilityOf } from '../privacy/memoryVisibility.mjs';
import { saveClaimLinks } from '../db/claimLinks.js';
import { recordObservations } from '../db/observations.js';
import { headcountOf, headcountObservation } from './headcount.mjs';
import { sourceObservation } from './dealSource.mjs';
import { csTeamOf, csTeamObservation } from './csTeam.mjs';
import { fileReaderThemes } from '../themes/themes.mjs';

/**
 * The cause links among one call's items, as claim ids: each `because` (this item happened because
 * of that earlier one) and each response's `answers` (our reply, because of their question or
 * objection). Only when both items became claims; never a claim linked to itself. Pure.
 * @param items the checked items
 * @param claimOf Map item id → claim id it was filed as
 */
export function itemCauseLinks(items, claimOf) {
  const out = [];
  const seen = new Set();
  const add = (fromItem, toItem) => {
    const from = claimOf.get(fromItem), to = claimOf.get(toItem);
    if (!from || !to || from === to) return;
    const key = `${from}|${to}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ fromClaimId: from, toClaimId: to, kind: 'caused_by' });
  };
  for (const i of items ?? []) {
    for (const to of Array.isArray(i?.because) ? i.because : []) add(i.id, to);
    if (i?.kind === 'response' && i.answers) add(i.id, i.answers);
  }
  return out;
}

export const norm = (s) => String(s ?? '').toLowerCase().normalize('NFKD').replace(/[^\p{L}\p{N} ]+/gu, ' ').replace(/\s+/g, ' ').trim();
export const uuidOf = (s) => { const h = createHash('sha1').update(s).digest('hex'); return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`; };
const must = ({ data, error }) => { if (error) throw error; return data; };

const SIGNAL_CATEGORY = {
  buying_signal: 'buying_signal', stall: 'risk_signal', pain: 'pain', competitor: 'competitor', objection: 'objection', blocker: 'blocker',
  authority: 'authority', budget: 'budget', timeline: 'timeline', risk: 'risk_signal', expansion: 'expansion_signal', feature_request: 'requirement',
};
const SECTION_CATEGORY = {
  situation: 'status_quo', goals: 'goal', pains: 'pain', buying: 'general', people: 'relationship', competition: 'competitor',
  risks: 'objection', product: 'requirement', personal: 'preference', notes: 'general',
};
// The tags a conversation card carries come from these (conversationCard facetsOf): `section:<key>` and
// `signal:<key>` with underscores as dashes. Skills and tool descriptions may only name these (GET-1821).
export const CARD_SECTIONS = Object.keys(SECTION_CATEGORY);
export const CARD_SIGNALS = Object.keys(SIGNAL_CATEGORY);
// Off a sale (a friend, a peer, a teammate, a partner planning with us), nothing is a buying signal,
// a budget, an objection or a churn risk: the fact keeps its section and a plain category, so the
// account's signals (account_signals, fired by category) stay a sale's.
const PLAIN_CATEGORY = {
  situation: 'status_quo', goals: 'goal', pains: 'pain', buying: 'general', people: 'relationship', competition: 'general',
  risks: 'general', product: 'requirement', personal: 'preference', notes: 'general',
};
export const SALE_FRAMES = new Set(['sale', 'customer']);
/** A fact on this record takes a plain category: the call was no sale, or the person is in our network. Pure. */
export const plainOn = (frame, entityId, network = new Set()) => !SALE_FRAMES.has(frame?.type) || network.has(entityId);
/** The category a promise is filed under: our side's commitment (claimCategories OUR_SIDE_CATEGORIES). */
export const PROMISE_CATEGORY = 'our_commitment';
/**
 * The promise's own fields, kept on the fact's metadata.promise (GET-1856): what, by when, who promised
 * it, to whom. Pure.
 */
export function promiseOf(i, { promisedBy = null, to = null, toName = null } = {}) {
  const name = to ? [to.first_name, to.last_name].filter(Boolean).join(' ') || null : null;
  return {
    deliverable: String(i.deliverable ?? i.fact ?? '').trim().slice(0, 140),
    due_at: /^\d{4}-\d{2}-\d{2}$/.test(String(i.when ?? '')) ? i.when : null,
    due_phrase: i.by ?? null,
    promised_by: promisedBy,
    promised_to: name ?? toName ?? null,
    promised_to_contact_id: to?.id ?? null,
  };
}
const CONFIDENCE = { committed: 0.95, likely: 0.8, exploring: 0.6, hypothetical: 0.4 };
const COMPANYISH = /\b(inc|llc|ltd|gmbh|ag|corp|co|labs|ai|group|capital|partners|bank|university|college)\b|\.(com|io|ai|de|co)\b/i;

/**
 * File one conversation's read. `run` { source_ref, occurred_at, title, output }. `known` maps a
 * fact's text (norm) to the claim it is on file as, for changes against earlier calls; the new
 * facts join it. `fileTodos(plans, { frame, date })` writes the to-dos: plans are
 * { entityId, externalId, title, dueAt, quote, statedBy, awaitingThem }. Returns
 * { counts, missed, claimIds }.
 */
export async function fileConversation(sb, ws, run, { label, force = false, dry = false, known = new Map(), fileTodos = null } = {}) {
  const counts = { facts: 0, ours: 0, mentions: 0, unnamed_as_facts: 0, tasks: 0, changes: 0, retired_old: 0, about_us_skipped: 0, no_record: 0, skipped: 0 };
  const missed = [];
  const claimIds = [];
  const claimOfItem = new Map();   // item id → the claim it was filed as, for cause links (GET-1802)
  const themeChoices = new Map();  // claim id → the reader's theme for it (GET-1845)
  const ref = run.source_ref;
  const o = run.output ?? {};
  const date = run.occurred_at ?? null;
  const already = must(await sb.from('claims').select('id').eq('workspace_id', ws).like('property', 'note.%').is('invalid_at', null)
    .eq('value->metadata->>engine', 'v2').eq('value->metadata->>source_ref', ref).limit(1));
  if (already.length && !force) { counts.skipped++; return { counts, missed, claimIds }; }
  // Filed again on purpose: this call's earlier v2 facts are retired first (kept as history), so
  // nothing shows twice.
  if (already.length && force && !dry) {
    const earlier = must(await sb.from('claims').select('id').eq('workspace_id', ws).like('property', 'note.%').is('invalid_at', null)
      .eq('value->metadata->>engine', 'v2').eq('value->metadata->>source_ref', ref).limit(1000));
    if (earlier.length) must(await sb.from('claims').update({ invalid_at: new Date().toISOString() }).eq('workspace_id', ws).in('id', earlier.map(r => r.id)));
    counts.retired_earlier_v2 = earlier.length;
  }

  const members = must(await sb.from('workspace_members').select('user_id, users(name, email)').eq('workspace_id', ws));
  const memberNames = new Set(members.flatMap(m => [m.users?.name, m.users?.email?.split('@')[0]]).filter(Boolean).map(norm));
  // A member's own contact record ("Bennet Glinder", their old address) is the member, never someone
  // on the other side: matched by email or by name with spaces ignored, as peopleFor does.
  const flat = (s) => norm(s).replace(/ /g, '');
  const memberFlat = new Set([...memberNames].map(flat).filter(Boolean));
  const memberEmails = new Set(members.map(m => String(m.users?.email ?? '').toLowerCase()).filter(Boolean));
  const isMemberContact = (c) => (c.email && memberEmails.has(String(c.email).toLowerCase())) || memberFlat.has(flat([c.first_name, c.last_name].filter(Boolean).join(' ')));
  // Teammates (contacts marked is_internal: a co-founder who is no member here). What we say to them
  // is our company talking, not a promise to a buyer: it feeds the Company page, not their record.
  const teammates = new Set(must(await sb.from('claims').select('entity_id').eq('workspace_id', ws).eq('property', 'is_internal')
    .is('invalid_at', null).eq('value', true).limit(1000)).map(r => r.entity_id));
  // Network (marked personal: a friend, a peer founder). Their facts are kept, but nothing on them is
  // a budget, a buying signal or an objection, whatever the call looked like (GET-1014, GET-1174).
  const network = await getPersonalEntityIds(sb, ws).catch(() => new Set());
  const accountRows = must(await sb.from('companies').select('id, name, domain').eq('workspace_id', ws).limit(5000));
  const knownAccounts = new Set(accountRows.flatMap(c => [c.name, c.domain, c.domain?.split('.')[0]]).filter(Boolean).map(norm));
  // A known record the reader named by ref (GET-1900) counts only when it is this workspace's.
  const accountIds = new Set(accountRows.map(c => c.id));
  const knownPersonIds = [...new Set((o.items ?? []).filter(i => i.about_kind === 'person' && i.about_id).map(i => i.about_id))];
  const personIds = new Set(knownPersonIds.length ? must(await sb.from('contacts').select('id').eq('workspace_id', ws).in('id', knownPersonIds)).map(c => c.id) : []);
  const knownIdOf = (i) => (i.about_kind === 'company' && accountIds.has(i.about_id)) || (i.about_kind === 'person' && personIds.has(i.about_id)) ? i.about_id : null;

  // Who is who on this call: the contacts filed on it, by name; the call's owner.
  const docs = must(await sb.from('claims').select('entity_id, value').eq('workspace_id', ws).like('property', 'note.%')
    .eq('value->metadata->>source_ref', ref).not('value->metadata->>doc_type', 'is', null).limit(20));
  const owner = docs.map(d => d.value?.metadata?.owner_user_id).find(Boolean) ?? members[0]?.user_id ?? null;
  const rel = must(await sb.from('call_relationships').select('contact_ids, group_key, people').eq('workspace_id', ws).eq('source_ref', ref).limit(1));
  const ids = [...new Set([...docs.map(d => d.entity_id), ...(rel[0]?.contact_ids ?? [])])];
  const contacts = ids.length ? must(await sb.from('contacts').select('id, first_name, last_name, email, company, company_id').eq('workspace_id', ws).in('id', ids)) : [];
  const byName = new Map();
  for (const c of contacts) {
    const full = norm([c.first_name, c.last_name].filter(Boolean).join(' '));
    if (full) byName.set(full, c);
    if (c.first_name && ![...byName.keys()].some(k => k !== full && k.split(' ')[0] === norm(c.first_name))) byName.set(norm(c.first_name), c);
  }
  const roster = new Map((o.roster ?? []).map(p => [p.ref, p]));
  const contactOf = (ref_) => {
    const p = roster.get(ref_);
    if (!p || p.side === 'us') return null;
    return byName.get(norm(p.name)) ?? byName.get(norm(p.name).split(' ')[0]) ?? (p.id ? contacts.find(c => c.id === p.id) : null) ?? null;
  };
  // One unnamed speaker and one person filed on the call nobody matched by name: the same person.
  // Matched means heard on the call under their name: someone invited who never spoke as themselves
  // (the note-taker heard "Speaker 3") is still to be paired.
  const matched = new Set([...roster.values()].filter(p => p.side !== 'unknown' && p.onCall !== false).map(p => contactOf(p.ref)?.id).filter(Boolean));
  const unknownRefs = [...roster.values()].filter(p => p.side === 'unknown').map(p => p.ref);
  // A teammate is never the person an unnamed voice turns out to be (GET-1808), and an unnamed voice
  // while one of ours on the invite never spoke under their name may be ours: no pairing then.
  const unmatched = contacts.filter(c => !matched.has(c.id) && !isMemberContact(c) && !teammates.has(c.id));
  const ourSilent = [...roster.values()].some(p => p.side === 'us' && p.attended && p.onCall === false);
  // Several unnamed speakers (a note-taker that labels "Speaker 2/3/4"): the one the reader's frame
  // names as the other main party, when it names one only, is that one person (GET-1174).
  const frameRefs = new Set([...(o.frame?.other_side ?? []), ...(o.frame?.same_side ?? [])]);
  const framedUnknown = unknownRefs.filter(r => frameRefs.has(r));
  const pairRef = unknownRefs.length === 1 ? unknownRefs[0] : framedUnknown.length === 1 ? framedUnknown[0] : null;
  if (pairRef && unmatched.length === 1 && !ourSilent) {
    const p = roster.get(pairRef);
    roster.set(pairRef, { ...p, side: 'them', name: [unmatched[0].first_name, unmatched[0].last_name].filter(Boolean).join(' '), id: unmatched[0].id });
  }
  const isUs = (ref_) => roster.get(ref_)?.side === 'us' || memberFlat.has(flat(roster.get(ref_)?.name)) || teammates.has(contactOf(ref_)?.id);
  const companyOf = async (name) => {
    const fromContact = contacts.find(c => c.company_id && norm(c.company) === norm(name));
    if (fromContact) return fromContact.company_id;
    const hit = must(await sb.from('companies').select('id').eq('workspace_id', ws).ilike('name', name).limit(1));
    if (hit[0]) return hit[0].id;
    // Said by its short name ("Wyndrel" for "Wyndrel Data", GET-1885): only when exactly one company starts with it.
    const short = String(name ?? '').trim();
    if (short.length < 3 || /[%_\\]/.test(short)) return null;
    const starts = must(await sb.from('companies').select('id').eq('workspace_id', ws).ilike('name', `${short} %`).limit(2));
    return starts.length === 1 ? starts[0].id : null;
  };
  // The company an item is about: the known record it named by ref, else by its name.
  const companyFor = async (i, name) => (i.about_kind === 'company' ? knownIdOf(i) : null) ?? companyOf(name);
  // The record a statement to them is filed on: who we were talking to, else anyone outside who was there.
  const frame = o.frame ?? {};
  const counterpart = [...(frame.other_side ?? []), ...(frame.same_side ?? []), ...roster.keys()].map(contactOf).find(Boolean) ?? null;
  // On internal / co-founder planning calls where every identified participant is on our side
  // (counterpart === null), anchor strategic decisions, views, plans, and internal action items on
  // the workspace's own internal entity (`getWorkspaceEntityId`) — NEVER on a member's external
  // contact or company record (e.g. a co-founder's prior company).
  const isTeamStrategyCall = !counterpart && ['internal', 'partner_planning'].includes(frame.type);
  const workspaceEntityId = isTeamStrategyCall ? await getWorkspaceEntityId(sb, ws).catch(() => null) : null;
  const teamAnchorId = isTeamStrategyCall
    ? (workspaceEntityId ?? contacts.find(c => teammates.has(c.id))?.id ?? null)
    : null;
  const teamPositionCategory = (i) => {
    const text = `${i.fact ?? ''} ${i.context ?? ''}`.toLowerCase();
    if (i.section === 'goals' || /\b(decid|agreed|agree|will focus|comes first|one website|single brain|priorit|lead with|positioning|pitch)\b/.test(text)) return 'our_decision';
    if (/\b(next step|sprint|by sunday|this week|plan to|will build|will define|will work|schedule)\b/.test(text)) return 'our_plan';
    return 'our_view';
  };
  // Who this conversation's memory belongs to (the agreed model, 2026-11-17): the team's only when it
  // was business. See privacy/memoryVisibility.mjs; the same rule re-marks facts already on file (SQL).
  const cls = conversationClass({
    frameType: frame.type ?? null,
    callGroup: rel[0]?.group_key ?? null,
    peopleGroups: [...(Array.isArray(rel[0]?.people) ? rel[0].people : []), ...await personGroups(sb, ws, ids)],
    crmPerson: await anyCrmPerson(sb, ws, ids),
    personalMailbox: run.personal_account === true || await fromPersonalMailbox(sb, ws, ref, owner),
  });
  const settings = await memorySettings(sb, ws);
  // "Keep private" / "Share memory" on the card wins (GET-1390).
  const chosen = await cardChoice(sb, ws, ref);
  const personal = chosen === 'private' ? true : chosen === 'shared' ? false : memoryVisibilityOf(cls, settings) === 'personal';
  // The call's notes and transcript carry its class: Share meetings opens business meetings only.
  if (!dry && docs.length) await stampDocs(sb, ws, ref, chosen === 'private' ? 'private' : cls);

  const meta = (i) => ({
    engine: 'v2', run_label: label, source_ref: ref, source_title: run.title ?? null, section: i.section ?? null, signal: i.signal ?? null,
    context: i.context ?? null, quote: i.quote ?? null, speaker: roster.get(i.speaker)?.name ?? null,
    voiced_by_contact_id: contactOf(i.speaker)?.id ?? null, lines: i.lines ?? null, kind: i.kind, certainty: i.certainty ?? null,
    frame_type: frame.type ?? null, conversation_class: cls, owner_user_id: owner, visibility: personal ? 'personal' : 'shared',
    ...(i.signal?.type === 'competitor' ? { entity: i.signal.name ?? null, stance: i.signal.stance ?? null } : {}),
    ...(i.signal?.type === 'objection' || i.signal?.type === 'blocker' ? { status: i.signal.status ?? null } : {}),
    ...(i.signal?.type === 'authority' ? { role: i.signal.role ?? null } : {}),
  });
  const file = async (entityId, i, extra = {}, { category = null } = {}) => {
    if (dry) return `dry:${i.id}`;
    const note = await saveNote(sb, ws, {
      entityId, category: category ?? (plainOn(frame, entityId, network) ? (PLAIN_CATEGORY[i.section] ?? 'general') : (SIGNAL_CATEGORY[i.signal?.type] ?? SECTION_CATEGORY[i.section] ?? 'general')),
      label: i.tag ? String(i.tag).replace(/^new:/, '').slice(0, 60) : undefined, content: i.fact, source: 'signal_extraction',
      saidAt: date, confidence: CONFIDENCE[i.certainty] ?? 0.85, metadata: { ...meta(i), ...extra },
    });
    if (note?.id) {
      claimIds.push(note.id);
      if (i.id && !claimOfItem.has(i.id)) claimOfItem.set(i.id, note.id);
      if (i.theme && (i.theme.id || i.theme.name)) themeChoices.set(note.id, { ...(i.theme.id ? { id: i.theme.id } : {}), ...(i.theme.name ? { name: i.theme.name } : {}), ...(i.theme.category ? { category: i.theme.category } : {}) });
    }
    return note?.id ?? null;
  };
  const noRecord = (i) => { counts.no_record++; missed.push({ kind: i.kind, about: i.about, speaker: roster.get(i.speaker)?.name ?? i.speaker, fact: i.fact }); };

  const mentions = [];
  const todos = [];
  const heard = [];
  const headcounts = [];
  const sources = [];
  for (const i of o.items ?? []) {
    const about = String(i.about ?? '');
    // Where a company came from (GET-1857), whatever kind the item is: a founder's tally on a partner
    // call names companies that were never in the room. Filed only on a company found by its exact
    // name, never on whoever we were talking to, and never from a conversation kept private.
    if (i.source && /^[cx]:/.test(about) && !personal) {
      const companyId = await companyFor(i, about.slice(2).trim());
      if (companyId) {
        sources.push(sourceObservation({ workspaceId: ws, entityId: companyId, value: i.source, sourceRef: ref, observedAt: date,
          quote: i.quote ?? null, fact: i.fact, speaker: roster.get(i.speaker)?.name ?? null, lines: i.lines ?? null }));
      }
    }
    if (i.kind === 'todo') {
      const onId = contactOf(about)?.id ?? counterpart?.id ?? (isTeamStrategyCall ? teamAnchorId : null);
      if (!onId) { noRecord(i); continue; }
      todos.push({ entityId: onId, externalId: `engine_v2:${ref}:${i.id}`, title: i.fact, dueAt: i.when ?? null, quote: i.quote ?? null,
        statedBy: roster.get(i.speaker)?.name ?? null, awaitingThem: isTeamStrategyCall ? false : !isUs(about),
        ...(isTeamStrategyCall ? { internal: true } : {}),
        sourceRef: ref, sourceTitle: run.title ?? null, owner, date });
      continue;
    }
    // A promise (GET-1856): what our side promised them our product or company will deliver. One fact
    // on the account it was made to (on the person when they have no account), with who promised it,
    // to whom, what and by when. Our side's, so no buyer view, signal or Insight reads it; never a task.
    // The promise check (promiseCheck) adds whether it was logged, whether delivery knows, and the roadmap.
    if (i.kind === 'promise') {
      const to = (isUs(about) ? null : contactOf(about)) ?? counterpart;
      const onId = about.startsWith('c:') ? await companyFor(i, about.slice(2)) ?? to?.company_id ?? to?.id ?? null : to?.company_id ?? to?.id ?? null;
      if (!onId || (to && teammates.has(to.id))) { noRecord(i); continue; }
      const id = await file(onId, { ...i, section: 'notes', signal: null }, { side: 'ours', promise: promiseOf(i, {
        promisedBy: roster.get(i.speaker)?.name ?? null, to, toName: about.startsWith('c:') ? about.slice(2) : roster.get(about)?.name ?? null,
      }) }, { category: PROMISE_CATEGORY });
      if (id) known.set(norm(i.fact), id);
      counts.promises = (counts.promises ?? 0) + 1;
      continue;
    }
    if (i.kind === 'mention' || about.startsWith('x:')) {
      const name = about.replace(/^x:/, '').trim();
      if (name && isNameLike(name)) {
        const d = (frame.discussed ?? []).find(x => norm(x.name) === norm(name));
        // A name we already have as an account is a company, whatever the reader called it.
        const isAccount = knownAccounts.has(norm(name));
        const kind = i.about_kind && knownIdOf(i) ? i.about_kind : isAccount || ['company', 'competitor', 'customer'].includes(d?.what) || COMPANYISH.test(name) ? 'company' : 'person';
        mentions.push({ name, kind, i, entityId: knownIdOf(i) });
        continue;
      }
      // Someone unnamed ("his immigration lawyer"): the fact stays, on the named person it concerns.
      const on = contactOf(i.speaker) ?? counterpart;
      if (!on) { noRecord(i); continue; }
      const id = await file(on.id, { ...i, kind: 'learned' });
      if (id) known.set(norm(i.fact), id);
      counts.unnamed_as_facts++;
      continue;
    }
    // Relayed (GET-1174): what someone outside the room said, passed on. Filed on who passed it on,
    // under "Heard from their buyers", and kept as market evidence for Insights. A thing our own
    // side relays is evidence only: it is no fact about anyone in the room.
    if (i.kind === 'relayed') {
      const by = isUs(about) ? null : contactOf(about) ?? contactOf(i.speaker) ?? counterpart;
      if (by) {
        const id = await file(by.id, { ...i, section: 'market', signal: null }, { relayed_from: i.from ?? null, answer: i.answer ?? null });
        if (id) known.set(norm(i.fact), id);
        counts.relayed = (counts.relayed ?? 0) + 1;
      }
      heard.push({ i, by });
      continue;
    }
    if (i.kind === 'ours' || i.kind === 'response') {
      if (isTeamStrategyCall && teamAnchorId) {
        const id = await file(teamAnchorId, i, { side: 'ours', team_position: true, internal: true, visibility: 'shared' }, { category: teamPositionCategory(i) });
        if (id) known.set(norm(i.fact), id);
        counts.team_positions = (counts.team_positions ?? 0) + 1;
        continue;
      }
      if (counterpart && teammates.has(counterpart.id)) { counts.ours_to_teammate = (counts.ours_to_teammate ?? 0) + 1; continue; }
      if (!counterpart) { noRecord(i); continue; }
      await file(counterpart.id, i, { side: 'ours' });
      counts.ours++;
      continue;
    }
    // learned, question: on the person or company it is about. A fact about one of us is not filed on them,
    // except on internal / co-founder strategy calls where every speaker is ours: file on the workspace's own
    // internal entity so facts cluster into Insights first without touching any member's external record.
    if (isUs(about)) {
      if (isTeamStrategyCall && teamAnchorId && i.kind === 'learned') {
        const id = await file(teamAnchorId, i, { side: 'ours', team_position: true, internal: true, visibility: 'shared' }, { category: teamPositionCategory(i) });
        if (id) known.set(norm(i.fact), id);
        counts.team_positions = (counts.team_positions ?? 0) + 1;
        continue;
      }
      counts.about_us_skipped++;
      continue;
    }
    const entityId = about.startsWith('c:') ? await companyFor(i, about.slice(2)) ?? counterpart?.company_id ?? null : contactOf(about)?.id ?? null;
    if (!entityId) { noRecord(i); continue; }
    const id = await file(entityId, i);
    if (id) known.set(norm(i.fact), id);
    counts.facts++;
    // The company's size, as a value to group by (GET-1838): a state observation on the company, with
    // its quote and the conversation it came from. Root derives the `headcount` claim from it. Never
    // from a conversation kept private.
    const hc = about.startsWith('c:') ? headcountOf(i) : null;
    if (hc != null && !personal) {
      headcounts.push(headcountObservation({ workspaceId: ws, entityId, value: hc, sourceRef: ref, observedAt: date,
        quote: i.quote ?? null, fact: i.fact, speaker: roster.get(i.speaker)?.name ?? null, lines: i.lines ?? null, claimId: id }));
    }
    // The CS team's size (GET-1858), the same way.
    const cs = about.startsWith('c:') ? csTeamOf(i) : null;
    if (cs != null && !personal) {
      headcounts.push(csTeamObservation({ workspaceId: ws, entityId, value: cs, sourceRef: ref, observedAt: date,
        quote: i.quote ?? null, fact: i.fact, speaker: roster.get(i.speaker)?.name ?? null, lines: i.lines ?? null, claimId: id }));
    }
  }
  if (headcounts.length) {
    const sizes = headcounts.filter(o => o.property === 'headcount').length;
    if (sizes) counts.headcount = sizes;
    if (headcounts.length > sizes) counts.cs_team = headcounts.length - sizes;
    if (!dry) await recordObservations(sb, headcounts).catch((e) => { console.warn('[engine v2] headcount not filed:', e.message); });
  }
  if (sources.length) {
    counts.sources = sources.length;
    if (!dry) await recordObservations(sb, sources).catch((e) => { console.warn('[engine v2] source not filed:', e.message); });
  }

  // Changes: the older fact (filed from an earlier call) is retired or flagged, never deleted.
  for (const e of o.changes ?? []) {
    // The claim the changed item is on file as: named on the change when the reader's state knew it
    // (a promise, GET-1900), else found by its text.
    const oldId = e.claim ?? known.get(norm(e.was));
    const newId = known.get(norm(e.now));
    if (!oldId || dry) { if (oldId) counts.changes++; continue; }
    const at = new Date().toISOString();
    if (e.type === 'updates' || e.type === 'resolves' || e.type === 'withdraws') must(await sb.from('claims').update({ invalid_at: at }).eq('workspace_id', ws).eq('id', oldId));
    // A promise taken back stays as history, marked withdrawn (GET-1900).
    if (e.type === 'withdraws') {
      const row = must(await sb.from('claims').select('value').eq('id', oldId).maybeSingle());
      const m = row?.value?.metadata ?? {};
      if (m.promise) {
        must(await sb.from('claims').update({ value: { ...row.value, metadata: { ...m, promise: { ...m.promise, status: 'withdrawn', withdrawn_at: date, withdrawn_in: ref } } } }).eq('id', oldId));
      }
      counts.promises_withdrawn = (counts.promises_withdrawn ?? 0) + 1;
    }
    if (newId) {
      const row = must(await sb.from('claims').select('value').eq('id', newId).maybeSingle());
      const link = e.type === 'contradicts' ? 'contradicts' : e.type === 'withdraws' ? 'withdraws' : 'supersedes';
      const value = { ...(row?.value ?? {}), metadata: { ...(row?.value?.metadata ?? {}), [link]: oldId, change: e.type } };
      must(await sb.from('claims').update({ value }).eq('id', newId));
    }
    counts.changes++;
  }

  // Cause links (GET-1802): which of this call's facts happened because of which, once all are filed.
  if (!dry) {
    const links = itemCauseLinks(o.items, claimOfItem);
    if (links.length) {
      const { written } = await saveClaimLinks(sb, ws, links);
      counts.links = written;
      if (written) console.log(`[engine v2] ${written} cause link(s) filed for ${ref}`);
    }
  }

  // Themes the reader named (GET-1845): linked now, so the live hook that themes the rest skips these.
  // Never throws; a fact whose theme could not be used is themed by the hook as before.
  if (!dry && themeChoices.size) {
    const r = await fileReaderThemes(sb, ws, themeChoices);
    if (r) counts.themed = r.reader;
  }

  // Memory: one mention per named person or company; certain ones are linked by linkCertainMentions.
  for (const m of mentions) {
    if (!dry) {
      const dup = must(await sb.from('memory_mentions').select('id').eq('workspace_id', ws).eq('source_id', ref).eq('spoken_name', m.name).eq('why', m.i.fact).limit(1));
      if (!dup.length) {
        // A known record named by ref (GET-1900): linked when it was found by its whole name or a
        // confirmed alias, offered as "probably" (Identity asks) when only by a prefix or first name.
        const link = !m.entityId ? { tier: 'unresolved' }
          : ['name', 'alias'].includes(m.i.about_match) ? { resolved_entity_id: m.entityId, tier: 'linked', method: m.i.about_match === 'alias' ? 'alias' : 'identifier', confidence: 1 }
            : { resolved_entity_id: m.entityId, tier: 'probably', method: 'none', confidence: 0.7 };
        must(await sb.from('memory_mentions').insert({
          workspace_id: ws, owner_user_id: owner, source_kind: 'meeting', source_id: ref, channel: 'call', source_title: run.title ?? null,
          spoken_name: m.name, mention_kind: m.kind, quote: m.i.quote ?? null, why: m.i.fact, speaker: roster.get(m.i.speaker)?.name ?? null,
          said_at: date, standing: 'relayed', visibility: 'personal', ...link,
        }));
        if (m.entityId) counts.mentions_known = (counts.mentions_known ?? 0) + 1;
      }
    }
    counts.mentions++;
  }

  // Market evidence for Insights: what buyers ask, and the answer that worked, under Positioning.
  if (heard.length && !dry) {
    const system = /^source:\/\/([a-z0-9_-]+)\//i.exec(ref)?.[1] ?? null;
    counts.insights = await upsertInsightItems(sb, ws, heard.map(({ i, by }) => ({
      source: 'external', category: 'positioning',
      statement: i.answer ? `${i.fact}. Answer that worked: ${i.answer}` : i.fact,
      quote: i.quote ?? null, speaker: roster.get(i.speaker)?.name ?? null,
      contact_id: by?.id ?? null, company_id: by?.company_id ?? null,
      occurred_at: date, source_ref: ref, source_system: system,
    }))).catch((e) => { console.warn('[engine v2] insights not filed:', e.message); return 0; });
  }

  if (todos.length && !dry && fileTodos) {
    const props = await fileTodos(todos, { frame, date });
    // A to-do from a call that was no sale is a task, not a deal's next step: its signal is archived.
    if (!SALE_FRAMES.has(frame.type)) {
      for (const p of props ?? []) {
        await sb.from('account_signals').update({ archived_at: new Date().toISOString() })
          .eq('workspace_id', ws).eq('entity_id', p.entityId).eq('claim_property', p.property).eq('kind', 'next_step').is('archived_at', null);
      }
    }
  }
  counts.tasks += todos.length;

  // The current engine's facts from this call: retired, kept as history.
  const old = must(await sb.from('claims').select('id').eq('workspace_id', ws).like('property', 'note.%').is('invalid_at', null)
    .eq('value->metadata->>source_ref', ref).is('value->metadata->>doc_type', null).is('value->metadata->>engine', null));
  if (old.length && !dry) must(await sb.from('claims').update({ invalid_at: new Date().toISOString() }).eq('workspace_id', ws).in('id', old.map(r => r.id)));
  counts.retired_old += old.length;
  return { counts, missed, claimIds, frame };
}

/** The groups people on a call were given by hand or by a read (contact_relationships), not turned down. */
async function personGroups(sb, ws, ids) {
  if (!ids.length) return [];
  const { data, error } = await sb.from('contact_relationships').select('group_key, status').eq('workspace_id', ws).in('contact_id', ids);
  if (error) return [];
  return (data ?? []).filter(r => r.status !== 'rejected').map(r => r.group_key).filter(Boolean);
}

/** Is anyone on the call a CRM record (a HubSpot or Pipedrive id)? */
export const CRM_KINDS = ['hubspot', 'pipedrive', 'crm'];
async function anyCrmPerson(sb, ws, ids) {
  if (!ids.length) return false;
  const { data, error } = await sb.from('entity_identifiers').select('entity_id').eq('workspace_id', ws).in('entity_id', ids).in('kind', CRM_KINDS).limit(1);
  return !error && (data ?? []).length > 0;
}

/** The card's choice for this conversation: 'auto', 'private' or 'shared' (GET-1390). */
async function cardChoice(sb, ws, ref) {
  const { data, error } = await sb.from('conversations').select('memory_visibility').eq('workspace_id', ws).eq('ref', ref).maybeSingle();
  return error ? 'auto' : data?.memory_visibility ?? 'auto';
}

/** Was this email thread read from a mailbox its owner marked Personal account (GET-1390)? */
async function fromPersonalMailbox(sb, ws, ref, owner) {
  const m = /^source:\/\/(gmail|outlook)\/(.+)$/i.exec(String(ref ?? ''));
  if (!m || !owner) return false;
  const { data: member, error } = await sb.from('workspace_members').select('personal_mailboxes').eq('workspace_id', ws).eq('user_id', owner).maybeSingle();
  const mine = new Set((error ? [] : member?.personal_mailboxes ?? []).map(a => String(a).toLowerCase()));
  if (!mine.size) return false;
  const { data: rows } = await sb.from('observations').select('raw').eq('workspace_id', ws).eq('raw->>thread_id', m[2]).limit(50);
  const addrs = (r) => [r?.participants?.from, ...(r?.participants?.to ?? []), ...(r?.participants?.cc ?? []), r?.from].flat().filter(Boolean).map(a => String(a).toLowerCase());
  return (rows ?? []).some(o => addrs(o.raw).some(a => mine.has(a)));
}

/** Stamp the call's notes and transcript with its class (metadata.conversation_class). */
async function stampDocs(sb, ws, ref, cls) {
  const { data } = await sb.from('claims').select('id, value').eq('workspace_id', ws).like('property', 'note.%').is('invalid_at', null)
    .eq('value->metadata->>source_ref', ref).not('value->metadata->>doc_type', 'is', null).limit(20);
  for (const d of data ?? []) {
    if (d.value?.metadata?.conversation_class === cls) continue;
    await sb.from('claims').update({ value: { ...d.value, metadata: { ...(d.value?.metadata ?? {}), conversation_class: cls } } }).eq('id', d.id);
  }
}

/** The workspace's memory settings; the defaults when the columns are not there yet. */
export async function memorySettings(sb, ws) {
  const { data, error } = await sb.from('workspaces').select('share_business_memory, partner_calls_business').eq('id', ws).maybeSingle();
  if (error || !data) return { shareBusiness: true, partnerIsBusiness: false };
  return { shareBusiness: data.share_business_memory !== false, partnerIsBusiness: data.partner_calls_business === true };
}

/**
 * Link the mentions filed since `sinceIso` only when certain: the exact full name of one contact,
 * the exact name or domain of one account, or a confirmed alias that points at one record and was
 * never turned down. A first name, a nickname or a near spelling waits in Identity.
 */
export async function linkCertainMentions(sb, ws, sinceIso) {
  const people = must(await sb.from('contacts').select('id, first_name, last_name').eq('workspace_id', ws).limit(5000));
  const accounts = must(await sb.from('companies').select('id, name, domain').eq('workspace_id', ws).limit(5000));
  const fullName = new Map();
  for (const p of people) {
    if (!p.first_name || !p.last_name) continue;
    const k = norm(`${p.first_name} ${p.last_name}`);
    fullName.set(k, fullName.has(k) ? null : p.id);   // two people with one name: not certain
  }
  const account = new Map();
  for (const a of accounts) for (const k of [a.name, a.domain].filter(Boolean).map(norm)) account.set(k, account.has(k) && account.get(k) !== a.id ? null : a.id);
  const aliases = must(await sb.from('entity_aliases').select('entity_id, spoken, entity_kind').eq('workspace_id', ws).eq('source', 'confirmed').limit(10000));
  // An unlink ("Not them") outweighs the alias: that name is never certain for that record again.
  const turnedDown = new Set(must(await sb.from('entity_alias_rejections').select('entity_id, spoken').eq('workspace_id', ws).limit(10000))
    .map(r => `${r.entity_id}|${norm(r.spoken)}`));
  for (const a of aliases) {
    if (turnedDown.has(`${a.entity_id}|${norm(a.spoken)}`)) continue;
    const map = a.entity_kind === 'company' ? account : fullName;
    const k = norm(a.spoken);
    map.set(k, map.has(k) && map.get(k) !== a.entity_id ? null : a.entity_id);
  }
  const open = must(await sb.from('memory_mentions').select('id, spoken_name, mention_kind, rejected_entity_ids').eq('workspace_id', ws).eq('tier', 'unresolved')
    .is('resolved_entity_id', null).eq('standing', 'relayed').gte('created_at', sinceIso));
  let linked = 0;
  for (const m of open) {
    const id = (m.mention_kind === 'company' ? account : fullName).get(norm(m.spoken_name));
    if (!id || (m.rejected_entity_ids ?? []).includes(id) || turnedDown.has(`${id}|${norm(m.spoken_name)}`)) continue;
    must(await sb.from('memory_mentions').update({ resolved_entity_id: id, tier: 'linked', method: 'identifier', confidence: 1 }).eq('id', m.id));
    linked++;
  }
  return linked;
}
