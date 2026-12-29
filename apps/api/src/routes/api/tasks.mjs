import { requestBook, inBook, requestHidden, requestOpens, requestViewer, openableIds } from '../../lib/visibility.mjs';
// /api/tasks — what's going on, and what to do about it.
//
// Two things land here:
//   1. Meetings coming up.
//   2. Commitments made in those meetings ("send him the deck", "share the MVP"),
//      which the worker already extracts from transcripts into action_item.*
//      claims. They were being written and never surfaced.
//
// Every item ships with SUGGESTED ACTIONS — prompts you hand straight to the
// agent ("Brief me on this meeting", "Draft the follow-up"). That's the point of
// the page: it isn't a to-do list you tick off, it's a launcher into the agent
// for the work the record says you owe someone.

import { Router } from 'express';
import { getSupabaseClient, getInternalEntityIds, filterDerivedForViewer, seatsByEmail, ownerOfTask, companyDomains } from '@useroothq/core';
import { requestMessageViewer } from '../../lib/messagePrivacy.mjs';
import { verifySupabaseAuth } from '../../middleware/supabaseAuth.mjs';
import { isWorkspaceMember } from '../../lib/authz.mjs';
import { getMeetings } from '../../lib/calendar.mjs';
import { autoCloseActionItems, statusValue, taskEvidenceForViewer } from '@useroothq/core';
import { taskContactOf, fullNameOf } from '../../lib/taskCounterpart.mjs';
import { photosForPeople } from '../../lib/listRows.mjs';
import { viewerReadContext } from '../../lib/messagePrivacy.mjs';
import { departedOwners, flagOwnerLeft } from '../../lib/affiliationsRead.mjs';

export const tasksRouter = Router();

const firstName = (full) => (full ?? '').trim().split(/\s+/)[0] || 'them';

/**
 * Every action-item claim in the workspace, paged.
 *
 * This was `.limit(200)` with no ORDER BY. A busy workspace holds several hundred of them, so most
 * never reached the browser and WHICH 200 arrived was whatever the planner returned — a worklist that silently
 * shows a third of the work, differently on each load, is worse than one that admits it is long.
 *
 * PostgREST caps any single response at 1,000 rows and reports no error when it truncates, so a
 * bigger `.limit()` would have moved the cliff rather than removed it (GET-330). Paging with an
 * explicit `order` is the only version that terminates correctly: without one, two pages can
 * return the same row and skip another.
 *
 * The ceiling is a real number rather than Infinity because an unbounded loop against a table this
 * size is a way to hang the page, not a way to be thorough. 5,000 open promises is already far past
 * the point where the answer is "close some", and the counts below still report the true total.
 */
/**
 * Where a task came from — the part of it a reader can check.
 *
 * `quote` is the sentence the promise was actually made in. Every extractor stores one (nearly
 * every task carries it) and no surface has ever read it. It does for a task what a
 * quote does for a claim: turns "Send the Articles of Incorporation" from an instruction you
 * have to trust into one you can verify against what was said.
 *
 * ALL OF IT COMES OFF THE ROW WE ALREADY READ. Resolving the source email or meeting by id
 * would be the richer answer — "from your July 10 call with Belleville Nissan" — but it is an
 * N+1 against a 142,000-row table, and the obvious `raw->>thread_id` lookup has no index and
 * times out on its own (measured, 2026-09-20). Provenance that needs a second query is
 * provenance nobody renders, which is how this ended up missing in the first place. The richer
 * label belongs on the WRITE side, where the extractor already holds the thread and can stamp
 * it once for free.
 */
export function taskProvenance(value) {
  const v = value ?? {};
  const quote = typeof v.quote === 'string' ? v.quote.trim() : '';
  const str = (x) => (typeof x === 'string' && x.trim() ? x.trim() : null);
  return {
    quote: quote || null,
    // Who SAID it — which is not who owes it. "Please send the dealer list" is owed by them and
    // written by us (GET-329). Anything else is not an answer, so it is not passed off as one.
    stated_by: v.stated_by === 'us' || v.stated_by === 'them' ? v.stated_by : null,
    source_ref: typeof v.source_ref === 'string' && v.source_ref ? v.source_ref : null,
    // The write-side provenance (GET-400). The extractor stamps these where they are free — the
    // call's title, date and link, the person waiting on it, who asked, the deal. Tasks written
    // before that carry nulls and render exactly as they did.
    description:   str(v.description),
    for_name:      str(v.for_name),
    for_entity_id: str(v.for_entity_id),
    asked_by:      str(v.asked_by),
    source_title:  str(v.source_title),
    source_url:    str(v.source_url),
    // When it was SAID. Only the writers that know the call's date set it; the claim's own
    // computed_at is when we extracted, which is a different fact and is not substituted here.
    occurred_at:   str(v.occurred_at),
    deal_id:       str(v.deal_id),
    // A CHASE (GET-425): the commitment was theirs, the follow-up is ours. The row is ours either
    // way; this is what lets it read as "waiting on Archie" rather than as our own deliverable.
    awaiting_them: v.awaiting_them === true,
    owed_by:       str(v.owed_by),
    deal_link:     v.deal_link === 'filed' || v.deal_link === 'only_open_deal' ? v.deal_link : null,
  };
}

/**
 * The name a task shows for its owner, seat or no seat.
 *
 * "Dana to send the Lumen signup" under a row that said "unassigned" was the row telling on
 * itself: the extractor knew dana@harborline.example and the reader threw it away. A seat's name wins;
 * then the name the writer recorded; then the address, made readable — "dana" beats a blank.
 */
export function ownerLabel({ seatName = null, ownerName = null, ownerEmail = null }) {
  if (seatName) return seatName;
  if (ownerName) return ownerName;
  const local = String(ownerEmail ?? '').split('@')[0].trim();
  if (!local) return null;
  return local.split(/[._-]+/).filter(Boolean).map(w => w[0].toUpperCase() + w.slice(1)).join(' ');
}

/**
 * Which account a task belongs to, given the entity it hangs on.
 *
 * A task can hang on EITHER kind of entity, and the two carry the account name in different
 * properties. A person has a `company` claim; a company has a `name` claim and no `company` claim
 * at all. Reading only `company` is what produced the "No account" card: about one in seven open
 * tasks in a busy workspace sit on a company entity — every meeting commitment does, which is exactly where GET-357
 * says they belong — and every one came back `company: null`. The tasks bound most CORRECTLY to an
 * account were the ones the worklist could not name.
 *
 * So the entity's own type decides which property to read, and `company` means one thing
 * everywhere afterwards: the account this task belongs to. Callers group on it.
 */
export function bindAccount({ entityId, entityType, claims, companyId = null }) {
  const m = claims ?? {};
  const named = m.name
    ? String(m.name)
    : [m.first_name, m.last_name].filter(Boolean).join(' ').trim() || null;

  if (entityType === 'company') {
    // The entity IS the account. There is no person to name, and saying so lets a reader tell
    // "the whole account owes this" from "we don't know whose this is".
    return { account: null, company: named, company_id: entityId };
  }

  const account = named;
  let company = m.company ? String(m.company) : null;
  // A company that just repeats the person's name is a bad enrichment claim, not a company.
  // "Jordan Lee · Jordan Lee" is that bug showing through — drop it.
  if (company && account && company.trim().toLowerCase() === account.trim().toLowerCase()) company = null;
  return { account, company, company_id: companyId };
}

const ACTION_CLAIM_PAGE = 1000;
const ACTION_CLAIM_MAX = 5000;

// Tasks are found by prefix: property LIKE 'action_item.%' (GET-1798).
//
// It used to be a half-open range (>= 'action_item.' AND < 'action_item/'), because a prefix LIKE
// could not use claims_ws_property_live and ran as a scan (GET-396: 540 ms vs 59 ms on prod). But the
// range only holds under C collation: on a self-hosted database collated en_US.utf8 it matched no task
// at all. claims_ws_property_pattern indexes (workspace_id, property text_pattern_ops), which serves a
// prefix LIKE under any collation, so the LIKE is both right everywhere and indexed.
const ACTION_LO = 'action_item.';

// An account's tasks are read by ENTITY, not by scanning the workspace (GET-400). The account
// page used to fetch every task in the workspace and keep the ~10 on this account in the browser
// — five paged reads of a 700-row list, on a tab that shows "No tasks" until they arrive.
async function allActionClaims(supabase, workspaceId, entityIds = null) {
  const rows = [];
  for (let from = 0; from < ACTION_CLAIM_MAX; from += ACTION_CLAIM_PAGE) {
    let q = supabase
      .from('claims')
      .select('entity_id, property, value, computed_at, supporting_observation_ids')
      .eq('workspace_id', workspaceId)
      .like('property', `${ACTION_LO}%`)
      .is('invalid_at', null);
    if (entityIds) q = q.in('entity_id', entityIds);
    const { data, error } = await q
      .order('entity_id')
      .order('property')
      .range(from, from + ACTION_CLAIM_PAGE - 1);
    if (error) throw error;
    rows.push(...(data ?? []));
    if (!data || data.length < ACTION_CLAIM_PAGE) break;
  }
  return rows;
}

// ─── Auto-close, off the request path ───────────────────────────────────────
//
// Closing tasks means asking a model whether a later conversation shows the work
// was done — which costs ~3 seconds. Doing that inside GET /api/tasks made the
// page take 3 seconds to render EVERY time you opened it, usually to close
// nothing. Nobody should wait on housekeeping to read their own task list.
//
// So it runs in the background, at most once every few minutes per workspace,
// and whatever it closes is reported on the NEXT load. The page is instant; the
// closures still happen; you still get told about them.
const CLOSE_INTERVAL_MS = 5 * 60_000;
const lastCloseAt = new Map();     // workspaceId -> timestamp
const pendingNews = new Map();     // workspaceId -> [{id, title, reason}]

function maybeAutoClose(supabase, workspaceId) {
  const last = lastCloseAt.get(workspaceId) ?? 0;
  if (Date.now() - last < CLOSE_INTERVAL_MS) return;
  lastCloseAt.set(workspaceId, Date.now());

  setImmediate(async () => {
    try {
      const closed = await autoCloseActionItems(supabase, workspaceId);
      if (closed.length) {
        // Held until the next load, so an auto-close is never silent.
        pendingNews.set(workspaceId, [...(pendingNews.get(workspaceId) ?? []), ...closed]);
      }
    } catch (e) {
      console.error('[tasks] autoclose:', e.message);
    }
  });
}

/** What closed itself since you last looked. Shown once, then cleared. */
function takeNews(workspaceId) {
  const news = pendingNews.get(workspaceId) ?? [];
  pendingNews.delete(workspaceId);
  return news;
}

// ─── Suggested actions ──────────────────────────────────────────────────────
//
// The action is a prompt. Clicking it drops that prompt into the agent, where
// the account record already is — so "draft the follow-up" is one click from the
// evidence it needs, instead of a note you retype into a blank chat.

function meetingActions(m) {
  const who = m.with ?? 'them';
  const first = firstName(m.with);
  return [
    {
      label: 'Brief me on this meeting',
      prompt: `Brief me on my meeting with ${who}${m.company ? ` at ${m.company}` : ''}. Who are they, what have we already discussed, where did we leave it, and what should I open with?`,
    },
    {
      label: 'What should I ask?',
      prompt: `What are the three questions I should ask ${first} in our next meeting, based on what we already know about them?`,
    },
    {
      label: 'What changed since we last spoke?',
      prompt: `What has changed with ${who} since our last conversation? Anything I'd look out of touch not knowing?`,
    },
  ];
}

// What kind of commitment is this? The title is written by the extraction worker
// in plain language ("Share MVP of the platform with Brennick for testing"), so
// the verb tells us what help the person actually wants.
const COMMITMENT_KINDS = [
  {
    match: /deck|presentation|pitch|slide/i,
    kind: 'deck',
    actions: (t, who) => [
      { label: 'Brainstorm the deck', prompt: `Help me brainstorm the deck for ${who}. What's the story, what do they actually care about, and what should each slide land? Use what we know about them.` },
      { label: 'Draft an outline',    prompt: `Draft a slide-by-slide outline for the presentation for ${who}, grounded in what we know about their situation.` },
    ],
  },
  {
    match: /email|follow[- ]?up|send|reply|respond|reach out/i,
    kind: 'email',
    actions: (t, who) => [
      { label: 'Draft the follow-up', prompt: `Draft the follow-up to ${who} for this: "${t}". Use what we last discussed and their own words. Sound like a peer, not a seller.` },
      { label: 'What should it say?', prompt: `What should I actually say to ${who} here — what's the one thing that moves this forward?` },
    ],
  },
  {
    match: /call|meeting|schedule|invite|book|demo/i,
    kind: 'scheduling',
    actions: (t, who) => [
      { label: 'Draft the message',   prompt: `Draft a short message to ${who} to get this scheduled: "${t}". Keep it easy to say yes to.` },
      { label: 'Prep me for it',      prompt: `When I get this call with ${who}, what do I need to know going in?` },
    ],
  },
  {
    match: /mvp|demo|access|trial|test|share|platform/i,
    kind: 'delivery',
    actions: (t, who) => [
      { label: 'Draft the handover',  prompt: `Draft the message to ${who} for this: "${t}". Tell them what they're getting and what feedback I want back.` },
      { label: 'What do they need?',  prompt: `What does ${who} actually need from this, based on what they told us?` },
    ],
  },
];

function commitmentActions(item) {
  // The person if we have one, else the account — a task on a company entity has no person, and
  // "Catch me up on them" is a prompt nobody can answer.
  const who = item.account ?? item.company ?? 'them';
  const title = item.title ?? '';
  const kindDef = COMMITMENT_KINDS.find(k => k.match.test(title));
  const actions = kindDef
    ? kindDef.actions(title, who)
    : [
        { label: 'Help me with this', prompt: `Help me with this: "${title}" — it's for ${who}. What's the context, and what's the best way to do it?` },
      ];
  // Always a way back to the person the commitment is to.
  actions.push({ label: `Catch me up on ${firstName(who)}`, prompt: `Catch me up on ${who} — where are we, and what do they need from me?` });
  return { kind: kindDef?.kind ?? 'general', actions };
}

// ─── The list itself ────────────────────────────────────────────────────────
//
// One builder, two readers. The worklist (`GET /api/tasks`) reads the whole workspace, with
// meetings, scoped to the signed-in seat. The account and deal pages (`GET /api/tasks/account/:id`)
// read one account's entities, without meetings, and show everyone's — a commitment made on a
// call is the account's business, whoever made it (the same line the Conversations tab draws).
async function buildTaskList(supabase, req, workspaceId, { entityIds = null, includeMeetings = true, personal = true } = {}) {
  {

    // This page cost 3.2-3.5 SECONDS, and almost none of it was work (GET-317). Every call to
    // this database costs about 130ms whatever it asks for — measured: 14ms ping, 16ms connect,
    // ~130ms to first byte for `select id limit 1` — and this handler made a dozen of them one
    // after another, though almost none of them depended on each other.
    //
    // They are started together now, in three waves: everything that needs only the workspace,
    // then the viewer filter, then the two lookups that need the ids the first wave produced.
    const meetingsP = includeMeetings
      ? getMeetings(supabase, workspaceId, { fromDays: 0, toDays: 14, upcomingOnly: true })
          .then(found => found.filter(m => m.status !== 'cancelled').map(m => ({ ...m, actions: meetingActions(m) })))
          .catch(e => { console.error('[GET /api/tasks] meetings:', e.message); return []; })
      : Promise.resolve([]);
    const actionRowsP = allActionClaims(supabase, workspaceId, entityIds);
    const internalSetP = getInternalEntityIds(supabase, workspaceId).catch(() => new Set());
    const wsNameP = supabase.from('workspaces').select('name').eq('id', workspaceId).maybeSingle()
      .then(r => r.data?.name ?? null, () => null);
    const viewerP = requestMessageViewer(supabase, req, workspaceId);
    // Members, then their profiles: the only pair here that genuinely has to be sequential.
    const teamP = supabase.from('workspace_members').select('user_id, role').eq('workspace_id', workspaceId)
      .then(async ({ data: members }) => {
        const roleOf = new Map((members ?? []).map(m => [m.user_id, m.role]));
        const memberIds = (members ?? []).map(m => m.user_id);
        if (!memberIds.length) return [];
        const { data: users } = await supabase
          .from('users').select('id, name, email, profile_picture_url').in('id', memberIds);
        return (users ?? []).map(u => ({
          role: roleOf.get(u.id) ?? null,
          id: u.id,
          name: u.name || u.email?.split('@')[0] || null,
          avatar: u.profile_picture_url || null,
        }));
      })
      .catch(() => []);

    const meetings = await meetingsP;

    // Kick off closing anything the record shows you already did — but do NOT
    // wait for it. It reports back on the next load.
    maybeAutoClose(supabase, workspaceId);
    const autoClosed = takeNews(workspaceId);

    // 2. What you owe people. Extracted from meeting transcripts by the worker
    //    and written as action_item.* claims — the promises you made out loud.
    const rows = await actionRowsP;
    // Enforce closed-book (person/company/deal), hidden personal records (all entity types including
    // custom `record`), and internal-meeting owner scoping BEFORE enrichment or deduplication (GET-1943).
    const [openable, hidden, rawSeats] = await Promise.all([
      openableIds(supabase, workspaceId, req, (rows ?? []).map((r) => r.entity_id)),
      requestHidden(supabase, workspaceId, req),
      seatsByEmail(supabase, workspaceId, (rows ?? []).map((r) => r.value?.owner_email)).catch(() => new Map()),
    ]);
    const authorizedRows = (rows ?? []).filter((r) => canAccessTaskRow(r, {
      viewerUserId: requestViewer(req),
      viewerScope: req.viewerScope ?? 'member',
      book: openable, hidden, seats: rawSeats, inBookFn: (set, id) => set.has(id),
    }));
    // A task read out of an email is the business of the people on that email (GET-253).
    const viewer = await viewerP;
    const visibleRows = await filterDerivedForViewer(supabase, workspaceId, authorizedRows, viewer);

    const allItems = visibleRows.map(r => {
      const v = r.value || {};
      // An auto-close on an email carries that email's words; a teammate who could not open the
      // email sees who emailed whom and when, not what it said (GET-904).
      const closedOn = taskEvidenceForViewer(
        v.completed_evidence && typeof v.completed_evidence === 'object' ? v.completed_evidence : null,
        v.completed_reason || null, viewer);
      const looksDone = v.status !== 'done' && v.suggested_done && typeof v.suggested_done === 'object'
        ? taskEvidenceForViewer(v.suggested_done.evidence ?? null, v.suggested_done.reason ?? null, viewer)
        : null;
      return {
        id:          `${r.entity_id}:${r.property}`,
        entity_id:   r.entity_id,
        title:       v.title || null,
        owner_kind:  v.owner_kind || 'user',
        // Who actually said they'd do it. The extraction worker reads this off
        // the transcript, so it's the only reliable answer to "whose task is it".
        owner_name:  v.owner_name || null,
        // ...and their ADDRESS, which is the durable key (GET-383): the seat is looked up from it
        // below, so a host with no seat today is still named, and owns her history the day she
        // gets one.
        owner_email: v.owner_email || null,
        status:      v.status || 'open',
        ...dueOf(v, r.computed_at),
        due_phrase:  v.due_phrase || null,
        source_type: v.source_type || null,
        source_id:   v.source_id || null,
        internal:    isInternalTask(r),
        linear_issues: linearIssuesOf(v),
        progress_note: progressNoteOf(v),
        progress_updated_at: v.progress_updated_at || null,
        ...taskProvenance(v),
        recorded_at: r.computed_at,
        completed_at:     v.completed_at || null,
        completed_reason: closedOn.reason,
        completed_by:     v.completed_by || null,
        // The evidence an auto-close rested on — the quote, or which email/meeting — so a done
        // row can be checked and reopened rather than taken on faith (GET-407).
        completed_evidence: closedOn.evidence,
        // "Looks done, close?": an email that probably did it, for a person to confirm (GET-904).
        suggested_done: looksDone ? { reason: looksDone.reason, evidence: looksDone.evidence } : null,
        reopened_at:      v.reopened_at || null,
      };
    }).filter(i => i.title);

    let items = allItems.filter(i => i.status === 'open');

    // Finished work, but only recently finished. A task list you can't look back
    // at gives you no way to check whether an auto-close was right — but the
    // window for that check is short, and a Finished section that keeps every
    // done task forever becomes hundreds of rows nobody reads. So a done task
    // ARCHIVES after 7 days: still in the record (status stays 'done'), just no
    // longer surfaced here. The row is not deleted, only aged out of the view.
    const ARCHIVE_AFTER_DAYS = 7;
    const archiveCutoff = Date.now() - ARCHIVE_AFTER_DAYS * 864e5;
    const completed = allItems
      .filter(i => i.status === 'done')
      // completed_at is when it was ticked; fall back to when the claim was
      // written so a done row with no timestamp still ages out rather than
      // living here forever.
      .filter(i => new Date(i.completed_at ?? i.recorded_at).getTime() >= archiveCutoff)
      .sort((a, b) =>
        new Date(b.completed_at ?? b.recorded_at).getTime() -
        new Date(a.completed_at ?? a.recorded_at).getTime())
      .slice(0, 40);

    // Name the person each commitment is to — "send the deck" means nothing
    // without knowing who's waiting on it.
    const ids = [...new Set([...items, ...completed].map(i => i.entity_id).filter(Boolean))];
    // The owner lookup needs the same ids plus the meetings', so both go out now, together.
    const ownerIds = [...new Set([...meetings, ...items, ...completed].map(x => x.entity_id).filter(Boolean))];
    const ownerClaimsP = ownerIds.length
      ? supabase.from('claims').select('entity_id, value')
          .eq('workspace_id', workspaceId).eq('property', 'relationship_owner').in('entity_id', ownerIds)
      : Promise.resolve({ data: [] });
    if (ids.length) {
      // The entity's TYPE decides which property holds the account name — see bindAccount.
      const [{ data: nameClaims }, { data: entityRows }] = await Promise.all([
        supabase.from('claims')
          .select('entity_id, property, value')
          .eq('workspace_id', workspaceId)
          .in('entity_id', ids)
          .in('property', ['first_name', 'last_name', 'name', 'company']),
        supabase.from('entities').select('id, type').in('id', ids),
      ]);
      const typeOf = new Map((entityRows ?? []).map(e => [e.id, e.type]));
      const byEntity = new Map();
      for (const c of nameClaims ?? []) {
        const m = byEntity.get(c.entity_id) ?? {};
        m[c.property] = c.value;
        byEntity.set(c.entity_id, m);
      }
      // The person's company, as an id, so the card can link to the account instead of being
      // matched back by name. Focus.tsx rebuilt this by lowercasing company names and joining them
      // against contacts — two accounts sharing a name silently became one card.
      const personIds = ids.filter(id => typeOf.get(id) !== 'company');
      const companyIdOf = new Map();
      if (personIds.length) {
        const { data: cs } = await supabase.from('contacts').select('id, company_id').in('id', personIds);
        for (const c of cs ?? []) if (c.company_id) companyIdOf.set(c.id, c.company_id);
      }

      for (const i of [...items, ...completed]) {
        Object.assign(i, bindAccount({
          entityId: i.entity_id,
          entityType: typeOf.get(i.entity_id),
          claims: byEntity.get(i.entity_id),
          companyId: companyIdOf.get(i.entity_id) ?? null,
        }));
      }
    }

    // Internal meetings are not client accounts. A task pulled from the co-founder call is
    // work the TEAM owes itself, so it should read as the workspace, not as a teammate
    // wearing a prospect's clothes. We already flag these entities is_internal; here we
    // just relabel the account so the page stops calling Jordan a lead.
    const internalSet = await internalSetP;
    const workspaceName = (await wsNameP) ?? 'Internal';
    for (const i of [...items, ...completed]) {
      // The workspace's own name is the account here, not a null one — bucketing on `company`
      // would otherwise drop every internal task into "No account" alongside the real orphans.
      if (internalSet.has(i.entity_id)) { i.account = null; i.company = workspaceName; i.company_id = null; i.internal = true; }
    }

    // The deal a task is filed on, by name: "Open the deal" says less than "Northgate Hyundai ·
    // Growth". One batched read of the deals' own name claims, only for tasks that carry a deal.
    const dealIds = [...new Set([...items, ...completed].map(i => i.deal_id).filter(Boolean))];
    if (dealIds.length) {
      const { data: dealNames } = await supabase.from('claims').select('entity_id, value')
        .eq('workspace_id', workspaceId).eq('property', 'name').in('entity_id', dealIds);
      const nameOf = new Map((dealNames ?? []).map(c => [c.entity_id, typeof c.value === 'string' ? c.value : c.value?.value ?? null]));
      for (const i of [...items, ...completed]) i.deal_name = i.deal_id ? nameOf.get(i.deal_id) ?? null : null;
    }

    // Mine first (things I promised), then whatever they owe me. Newest first.
    items.sort((a, b) => {
      if (a.owner_kind !== b.owner_kind) return a.owner_kind === 'user' ? -1 : 1;
      return new Date(b.recorded_at).getTime() - new Date(a.recorded_at).getTime();
    });

    const commitments = items.map(i => {
      const { kind, actions } = commitmentActions(i);
      return { ...i, kind, actions };
    });

    // Who on the team owns this.
    //
    // The extraction worker already knows: it reads the transcript and records
    // owner_name — the person who actually said they'd do it. That's the truth.
    // relationship_owner (whoever touches the account most) is a DIFFERENT fact
    // and using it here gets the wrong person: "Share the MVP with Brennick" was
    // promised by Avery, not by whoever happens to own the Brennick relationship.
    //
    // So: match the commitment's owner_name to a team member. Fall back to the
    // account's relationship owner only for meetings, which have no promiser.
    const team = await teamP;

    // Name → team member. The transcript says "Alex Rivera"; the account may
    // just say "Alex", so we match on the first name too.
    //
    // Which means ties are real: a workspace can hold two people called Alex
    // (an old account and the live one). Picking the first match landed on a
    // dormant account whose avatar URL had gone stale — so break ties toward the
    // person actually using the app, then toward whoever has a picture at all.
    const matchMember = (name) => {
      if (!name) return null;
      const n = String(name).trim().toLowerCase();
      if (!n) return null;

      const candidates = team.filter(m => {
        const mn = (m.name ?? '').toLowerCase();
        if (!mn) return false;
        return mn === n || n.startsWith(mn) || mn.startsWith(n.split(/\s+/)[0]);
      });
      if (!candidates.length) return null;
      if (candidates.length === 1) return candidates[0];

      return candidates.find(m => m.id === req.internalUserId)
        ?? candidates.find(m => m.avatar)
        ?? candidates[0];
    };

    // The account's relationship owner — the fallback for anything with no named
    // promiser. A meeting was nobody's promise, and an email or LinkedIn DM has
    // no speaker labels (only Fireflies attributes by speaker), so the person who
    // actually works that conversation is the right answer.
    const relOwner = new Map();
    {
      // Already in flight since the ids were known (commitments carry the same entity ids the
      // items did, so the set is unchanged).
      const { data: ownerClaims } = await ownerClaimsP;
      const byId = new Map(team.map(m => [m.id, m]));
      for (const c of ownerClaims ?? []) {
        const m = byId.get(c.value?.primary);
        if (m) relOwner.set(c.entity_id, m);
      }
    }

    // A named promiser always wins — Fireflies heard who said it. Otherwise fall
    // back to whoever owns the relationship. We also record whether the promiser is one
    // of US: that, not the extraction worker's owner_kind, is the honest answer to "is
    // this mine to do, or is someone waiting on me". (The worker labels every non-owner
    // speaker "prospect", which brands a co-founder as a lead.)
    // The ADDRESS on the task resolves to a seat when one exists (GET-383, taskAssignee.ts). It
    // beats the name match: "Dana" matched nobody while dana@harborline.example was sitting on the row.
    // The seat that holds this workspace: the founder if there is one, else the first owner
    // or admin, else the first member. Resolved once for the page.
    const seats = await seatsByEmail(supabase, workspaceId, [...commitments, ...completed].map(r => r.owner_email)).catch(() => new Map());
    const memberById = new Map(team.map(m => [m.id, m]));

    // OUR PEOPLE WITHOUT A SEAT. A client's team (Dana, Priya at Harborline) owns most of its
    // tasks and none of them log in, so matching owners to seats alone sent every one of their
    // 884 tasks to the workspace holder: the founder's card read "528 open" and nobody else had a
    // card. The extractor recorded who it was — the address on 426 of them, the name in the title
    // ("Dana to add …") on most of the rest — so that person is the assignee, seat or not.
    const staffEmails = [...new Set([...commitments, ...completed]
      .filter(r => r.owner_kind !== 'prospect' && r.owner_email).map(r => String(r.owner_email).trim().toLowerCase()))];
    const photoByEmail = new Map();
    // Their full name, so a card says "Dana Reyes", not "Dana": the name a task was written with
    // when it has a surname, else their contact record's.
    const nameByEmail = new Map();
    for (const r of [...commitments, ...completed]) {
      const e = String(r.owner_email ?? '').trim().toLowerCase();
      if (e && /\s/.test(String(r.owner_name ?? '').trim()) && !nameByEmail.has(e)) nameByEmail.set(e, String(r.owner_name).trim());
    }
    if (staffEmails.length) {
      const { data: faces } = await supabase.from('contacts').select('email, photo_url, first_name, last_name')
        .eq('workspace_id', workspaceId).in('email', staffEmails);
      for (const f of faces ?? []) {
        const e = String(f.email).toLowerCase();
        if (f.photo_url) photoByEmail.set(e, f.photo_url);
        const full = [f.first_name, f.last_name].filter(Boolean).join(' ').trim();
        if (/\s/.test(full) && !nameByEmail.has(e)) nameByEmail.set(e, full);
      }
    }
    const staffPerson = (email, name) => {
      const key = email || String(name).toLowerCase();
      return { id: `person:${key}`, name: (email && nameByEmail.get(email)) || ownerLabel({ ownerName: name, ownerEmail: email }), email: email || null, avatar: photoByEmail.get(email) ?? null, seat: false };
    };
    // First name → the address it goes by, from the tasks that carry one ("dana" → dana@harborline.example).
    const staffByFirst = new Map();
    for (const e of staffEmails) {
      const first = e.split('@')[0].split(/[._-]+/)[0];
      if (first && !staffByFirst.has(first)) staffByFirst.set(first, e);
    }
    // "Dana to add 555-0100 back to the text notifications" — the promiser named at the head of the
    // title. Only a name we already know as one of ours counts, so "Greg to send the form" (the
    // customer) is never handed to anyone.
    const promiserInTitle = (title) => {
      const m = /^([A-Z][a-z'’-]+)(?:\s+[A-Z][a-z'’-]+)?\s+(?:to|will|should|needs to|must|is going to)\b/.exec(String(title ?? '').trim());
      if (!m) return null;
      const first = m[1].toLowerCase();
      const member = team.find(t => (t.name ?? '').toLowerCase().split(/\s+/)[0] === first);
      if (member) return member;
      const email = staffByFirst.get(first);
      return email ? staffPerson(email, null) : null;
    };

    const assign = (row) => {
      const owner = ownerOfTask(row, seats);
      const member = (owner.userId && memberById.get(owner.userId)) || matchMember(row.owner_name);
      const ours = row.owner_kind !== 'prospect';
      const email = ours && row.owner_email ? String(row.owner_email).trim().toLowerCase() : null;
      // The name at the head of the title beats the thread's address: "Dana to email the
      // webmaster" on a thread Omar owns in the CRM is Dana's task.
      row.assignee = member
        ?? promiserInTitle(row.title)
        ?? (email || (ours && row.owner_name) ? staffPerson(email, ours ? row.owner_name : null) : null)
        ?? relOwner.get(row.entity_id) ?? null;
      // THE ACCOUNT OWNER, kept separate from the task's owner (GET-426). They are the same
      // person most of the time and the two questions are still different ones: "who is doing
      // this" and "whose account is this". The row used to collapse them, so a task handed to
      // a specialist looked like it belonged to whoever runs the relationship.
      row.account_owner = relOwner.get(row.entity_id) ?? null;
      row.owner_is_member = !!member;
      // What the row SHOWS for its owner, seat or not. Null only when the writer knew nothing.
      row.owner_label = row.owner_kind === 'prospect'
        ? (row.owner_name ?? null)
        : ownerLabel({ seatName: member?.name ?? null, ownerName: row.owner_name, ownerEmail: row.owner_email });
    };
    commitments.forEach(assign);
    completed.forEach(assign);
    // An owner memory heard leave (GET-1359): the task says so, and stays theirs until someone moves it.
    {
      const gone = await departedOwners(supabase, workspaceId, viewerReadContext(req, workspaceId)).catch(() => ({ byEmail: new Map(), byName: new Map() }));
      for (const r of [...commitments, ...completed]) flagOwnerLeft(r, gone);
    }
    meetings.forEach(m => { m.assignee = relOwner.get(m.entity_id) ?? null; });

    // WHERE THE TASK WAS SAID, for the rows written before provenance existed (GET-426).
    //
    // Tasks from tonight's readers carry source_title and source_url on the claim. The older
    // shape — action_item.email_<id> — carries only source_id and source_type, and the id is
    // an observation. So resolve a title from that observation rather than showing nothing:
    // its raw subject when it has one ("Re: idea for Neil"), else the campaign it came from.
    // One query over every source id on the page.
    {
      const need = [...commitments, ...completed].filter(r => !r.source_title && r.source_id);
      const ids = [...new Set(need.map(r => r.source_id))];
      if (ids.length) {
        const { data: obs } = await supabase.from('observations')
          .select('id, raw, source, source_ref').eq('workspace_id', workspaceId).in('id', ids);
        const byId = new Map((obs ?? []).map(o => [o.id, o]));
        for (const r of need) {
          const o = byId.get(r.source_id);
          if (!o) continue;
          r.source_title = o.raw?.subject || o.raw?.title || o.raw?.campaign_name || o.source || null;
          r.source_system = o.source ?? null;
          // …and somewhere to go and read it. A permalink when the source carries one; a
          // Gmail thread link when the ref names one; otherwise the account's own record,
          // which is where that conversation is filed and is never a dead end.
          const ref = String(o.source_ref ?? '');
          const gmail = /^source:\/\/gmail\/(.+)$/.exec(ref);
          r.source_url = o.raw?.url || o.raw?.permalink || o.raw?.transcript_url
            || (gmail ? `https://mail.google.com/mail/u/0/#all/${encodeURIComponent(gmail[1])}` : null)
            || (r.company_id ? `/companies/${r.company_id}` : null);
        }
      }
    }

    // A MEETING'S ACCOUNT (GET-1141): Home's "Coming up" opens the account, not a meeting page,
    // since the meeting hasn't happened. The first person on their side who belongs to one decides.
    {
      const people = [...new Set(meetings.flatMap(m => [m.entity_id, ...(m.entity_ids ?? [])]).filter(Boolean))];
      const companyOf = new Map();
      for (let i = 0; i < people.length; i += 200) {
        const { data: cs } = await supabase.from('contacts').select('id, company_id')
          .eq('workspace_id', workspaceId).in('id', people.slice(i, i + 200));
        for (const c of cs ?? []) if (c.company_id) companyOf.set(c.id, c.company_id);
      }
      for (const m of meetings) {
        m.company_id = [m.entity_id, ...(m.entity_ids ?? [])].map(id => companyOf.get(id)).find(Boolean) ?? null;
      }
    }

    // WHO A TASK IS WITH (GET-1317, GET-1331). A task with no "for whom" shows the person it is filed
    // on (teammates and partners too: GET-1317 left them out, and most tasks are filed on one), unless
    // that is who owes it; then the person or account the title names. See taskContactOf.
    {
      const need = [...commitments, ...completed].filter(r => !r.for_name && (r.internal || !r.company_id));
      if (need.length) {
        const people = [];
        const companies = [];
        for (let from = 0; from < 10_000; from += 1000) {
          const { data, error } = await supabase.from('contacts').select('id, first_name, last_name, email, company_id')
            .eq('workspace_id', workspaceId).not('first_name', 'is', null).range(from, from + 999);
          if (error) break;
          people.push(...(data ?? []));
          if (!data || data.length < 1000) break;
        }
        for (let from = 0; from < 10_000; from += 1000) {
          const { data, error } = await supabase.from('companies').select('id, name')
            .eq('workspace_id', workspaceId).not('name', 'is', null).range(from, from + 999);
          if (error) break;
          companies.push(...(data ?? []));
          if (!data || data.length < 1000) break;
        }
        const companyName = new Map(companies.map(c => [c.id, c.name]));
        for (const r of need) {
          const { contact, company } = taskContactOf(r, people, companies);
          if (contact) {
            r.for_name = fullNameOf(contact);
            r.for_entity_id = contact.id;
            if (contact.company_id && companyName.has(contact.company_id)) {
              Object.assign(r, { company: companyName.get(contact.company_id), company_id: contact.company_id, account: null, internal: r.source_type === 'internal_meeting' });
            }
          } else if (company) {
            Object.assign(r, { company: company.name, company_id: company.id, account: null, internal: r.source_type === 'internal_meeting' });
          }
        }
      }
    }

    // THE CONTACT'S FACE (GET-1333): the photo on file, and the address for the Gravatar fallback, so
    // the Inbox shows who it is at a glance. One read each for every contact on the page.
    {
      const rows = [...commitments, ...completed].filter(r => r.for_entity_id);
      const ids = [...new Set(rows.map(r => r.for_entity_id))];
      if (ids.length) {
        const photos = await photosForPeople(supabase, workspaceId, ids).catch(() => new Map());
        const emails = new Map();
        for (let i = 0; i < ids.length; i += 200) {
          const { data } = await supabase.from('contacts').select('id, email').eq('workspace_id', workspaceId).in('id', ids.slice(i, i + 200));
          for (const c of data ?? []) if (c.email) emails.set(c.id, c.email);
        }
        for (const r of rows) { r.for_photo_url = photos.get(r.for_entity_id) ?? null; r.for_email = emails.get(r.for_entity_id) ?? null; }
      }
    }

    // THE ACCOUNT'S LOGO NEEDS THE ACCOUNT'S DOMAIN, and a person's claims do not carry their
    // employer's — it is a column on the `companies` projection. companyDomains is the one
    // place that knows that; a row with no company simply keeps no domain.
    {
      const domainOf = await companyDomains(supabase, workspaceId,
        [...commitments, ...completed, ...meetings].map(r => r.company_id).filter(Boolean));
      for (const r of [...commitments, ...completed, ...meetings]) {
        r.company_domain = r.company_id ? domainOf.get(r.company_id) ?? null : null;
      }
    }

    // WHO IT IS FOR, by their whole name. The extractor wrote what was said ("Callie"); the
    // person is on the account, so a first name that matches exactly one of its people becomes
    // theirs ("Callie Moore"), and a row that names the person's record uses it outright.
    {
      const rows = [...commitments, ...completed].filter(r => r.for_name && !/\s/.test(r.for_name.trim()));
      const companyIds = [...new Set(rows.map(r => r.company_id).filter(Boolean))];
      const byCompany = new Map();
      for (let i = 0; i < companyIds.length; i += 200) {
        const { data: people } = await supabase.from('contacts').select('company_id, first_name, last_name')
          .eq('workspace_id', workspaceId).in('company_id', companyIds.slice(i, i + 200));
        for (const c of people ?? []) {
          if (!byCompany.has(c.company_id)) byCompany.set(c.company_id, []);
          byCompany.get(c.company_id).push(c);
        }
      }
      for (const r of rows) {
        const first = r.for_name.trim().toLowerCase();
        const hits = (byCompany.get(r.company_id) ?? []).filter(c => String(c.first_name ?? '').trim().toLowerCase() === first && c.last_name);
        if (hits.length === 1) r.for_name = `${hits[0].first_name} ${hits[0].last_name}`.trim();
      }
    }

    // ── Personal scope ───────────────────────────────────────────────────────
    //
    // Tasks are a mailbox, not a shared board. I see what is mine — what I promised, and
    // what a client owes ME on an account I own. Jordan sees his. Neither of us reads the
    // other's desk. This is the same "scope the mailbox" line the privacy model draws
    // everywhere else in the product.
    //
    // The scope IS the assignee: every row already resolves to exactly one person, so
    // "mine" is simply "assigned to the logged-in user". A row that resolves to nobody
    // (no named promiser, no relationship owner) would otherwise vanish for everyone, so
    // those stay visible — an orphan task you can see beats one silently dropped.
    //
    // An ACCOUNT page is the exception, by design: it is read to learn what the account is owed
    // and owes, across everyone on it — the way its Conversations tab already shows every call.
    const me = req.internalUserId;
    // Personal is private (GET-1143): a task on a teammate's personal record is theirs alone, in the
    // Everyone view too. Assigned to me, I still see it.
    const onHidden = (row) => [row.entity_id, row.company_id, ...(row.entity_ids ?? [])].some(id => id && hidden.has(id));
    const isMine = (row) => (row.assignee?.id === me) || ((!personal || !row.assignee) && !onHidden(row));
    const scopedCommitments = commitments.filter(isMine);
    const scopedCompleted   = completed.filter(isMine);
    // A meeting is yours when YOU are on the invite, whoever owns the account. Ludo's call
    // was dropped for the rep in it because his record names another seat as owner (GET-230).
    // Sources with no guest list fall back to the owner rule.
    const onInvite = (m) => (m.attendees ?? []).some(a => a.side === 'internal' && a.user_id === me);
    // On the invite, it is on my calendar: mine, whoever owns the account.
    const scopedMeetings    = meetings.filter(m => onInvite(m) || isMine(m));

    // No holder fallback any more: an unowned task used to be shown as the founder's, which on a
    // client workspace put every one of the client team's tasks on the founder. Nobody named it,
    // so the page says "No owner".

    return {
      meetings: scopedMeetings,
      commitments: scopedCommitments,
      completed: scopedCompleted,
      // What closed itself since you last looked, and why — shown once, so an
      // auto-close is something you notice rather than something that just
      // silently happens to your list.
      auto_closed: autoClosed,
      counts: { meetings: scopedMeetings.length, commitments: scopedCommitments.length, completed: scopedCompleted.length },
    };
  }
}

// ─── GET /api/tasks?workspaceId=… ───────────────────────────────────────────

tasksRouter.get('/', verifySupabaseAuth, async (req, res) => {
  try {
    const workspaceId = req.query.workspaceId;
    if (!workspaceId) return res.status(400).json({ error: 'workspaceId_required' });
    const supabase = getSupabaseClient();
    // ?scope=team lifts the personal mailbox for an owner/admin — the founder reads the whole
    // team's desk (the Tasks page's Everyone view). A member asking for it still gets their own.
    const team = req.query.scope === 'team' && req.viewerScope === 'admin';
    return res.json(await buildTaskList(supabase, req, workspaceId, { personal: !team }));
  } catch (err) {
    console.error('[GET /api/tasks]', err);
    return res.status(500).json({ error: 'internal_error' });
  }
});

// ─── GET /api/tasks/account/:companyId?workspaceId=…&dealId=… ───────────────
//
// One account's tasks: the company's own and every contact's, read by entity id rather than by
// scanning the workspace. With `dealId`, each row also says whether it was FILED to that deal —
// the write side stamps the account's one open deal, or the deal the call was filed to — so the
// deal page can show its own tasks first and the account's others under them, the way its
// Conversations tab marks what the CRM filed. `account` (the implied deal) files nothing.
tasksRouter.get('/account/:companyId', verifySupabaseAuth, async (req, res) => {
  try {
    const workspaceId = req.query.workspaceId;
    const { companyId } = req.params;
    const dealId = req.query.dealId && req.query.dealId !== 'account' ? String(req.query.dealId) : null;
    if (!workspaceId) return res.status(400).json({ error: 'workspaceId_required' });
    const supabase = getSupabaseClient();
    if (!inBook(await requestBook(supabase, workspaceId, req), companyId)) return res.status(404).json({ error: 'not_found' });

    const { data: people, error } = await supabase.from('contacts').select('id')
      .eq('workspace_id', workspaceId).eq('company_id', companyId).limit(500);
    if (error) throw error;
    const entityIds = [companyId, ...(people ?? []).map(p => p.id)];

    const list = await buildTaskList(supabase, req, workspaceId, { entityIds, includeMeetings: false, personal: false });
    const mark = (rows) => rows.map(r => ({ ...r, filed_to_deal: !!dealId && r.deal_id === dealId }));
    const commitments = mark(list.commitments);
    const completed = mark(list.completed);
    return res.json({
      commitments, completed, auto_closed: list.auto_closed,
      counts: { commitments: commitments.length, completed: completed.length, filed_to_deal: commitments.filter(r => r.filed_to_deal).length },
    });
  } catch (err) {
    console.error('[GET /api/tasks/account]', err);
    return res.status(500).json({ error: 'internal_error' });
  }
});

// ─── GET /api/tasks/record/:recordId?workspaceId=… ──────────────────────────
//
// One record of the workspace's own objects (GET-1168): its own tasks, read by entity id.
tasksRouter.get('/record/:recordId', verifySupabaseAuth, async (req, res) => {
  try {
    const workspaceId = req.query.workspaceId;
    if (!workspaceId) return res.status(400).json({ error: 'workspaceId_required' });
    const supabase = getSupabaseClient();
    if (!await isWorkspaceMember(supabase, workspaceId, req.internalUserId)) return res.status(403).json({ error: 'forbidden' });
    const { data: ent, error } = await supabase.from('entities').select('id, type')
      .eq('workspace_id', workspaceId).eq('id', req.params.recordId).maybeSingle();
    if (error) throw error;
    if (!ent || ent.type !== 'record' || (await requestHidden(supabase, workspaceId, req)).has(ent.id)) return res.status(404).json({ error: 'not_found' });
    const list = await buildTaskList(supabase, req, workspaceId, { entityIds: [ent.id], includeMeetings: false, personal: false });
    return res.json({ commitments: list.commitments, completed: list.completed, auto_closed: list.auto_closed });
  } catch (err) {
    console.error('[GET /api/tasks/record]', err);
    return res.status(500).json({ error: 'internal_error' });
  }
});

// PATCH /api/tasks/:entityId/:property — mark one done (or reopen it) by hand.
// Evidence can't prove everything ("brainstorm the pitch"), so the user always
// has the final say.
tasksRouter.patch('/:entityId/:property', verifySupabaseAuth, async (req, res) => {
  try {
    const { entityId, property } = req.params;
    const workspaceId = writeGuard(req, res); if (!workspaceId) return;
    const { status } = req.body || {};
    // ignored (GET-1334): the Inbox's Ignore. A person decided it isn't theirs to do: it closes like
    // done, marked ignored, so it leaves the Inbox, stays on the record and can be reopened.
    if (!['open', 'done', 'ignored'].includes(status)) return res.status(400).json({ error: 'invalid_status' });
    if (!property.startsWith('action_item.') || !isUuid(entityId)) return res.status(400).json({ error: 'not_an_action_item' });

    const supabase = getSupabaseClient();
    const { data: row, error } = await supabase
      .from('claims')
      .select('id, entity_id, property, value')
      .eq('workspace_id', workspaceId)
      .eq('entity_id', entityId)
      .eq('property', property)
      .is('invalid_at', null)
      .maybeSingle();
    if (error) throw error;
    if (!row) return res.status(404).json({ error: 'not_found' });
    if (!await callerCanAccessTask(supabase, workspaceId, req, row)) return res.status(404).json({ error: 'not_found' });

    const prev = row.value || {};
    // The same edit the bulk route and the public API make (core statusValue, GET-830).
    const ignored = status === 'ignored';
    const closed = statusValue(prev, ignored ? 'done' : status, new Date().toISOString(), ignored ? { reason: 'you ignored it' } : {});
    const next = ignored ? { ...closed, ignored: true } : status === 'open' ? { ...closed, ignored: null } : closed;
    const { error: upErr } = await supabase.from('claims').update({ value: next }).eq('id', row.id).eq('workspace_id', workspaceId);
    if (upErr) throw upErr;

    // Follow-up write-back (Phase 4): a task Root created in HubSpot follows its tick there. After
    // the write, never awaited, never fatal: the tick in Root stands whatever HubSpot answers.
    // Only a task that carries a HubSpot id has one to close, and only with write-back on.
    if ((prev.status ?? 'open') !== (ignored ? 'done' : status)) {
      void (async () => {
        const { hubspotTaskIdOf, syncTaskStatusToHubspot } = await import('@useroothq/core');
        const hubspotTaskId = await hubspotTaskIdOf(supabase, workspaceId, entityId, property, prev);
        if (hubspotTaskId) await syncTaskStatusToHubspot({ supabase, workspaceId, hubspotTaskId, done: status !== 'open' });
      })().catch((err) => console.error('[PATCH /api/tasks] hubspot task status', err?.message || err));
    }

    return res.json({ ok: true, status });
  } catch (err) {
    console.error('[PATCH /api/tasks]', err);
    return res.status(500).json({ error: 'internal_error' });
  }
});

// PATCH /api/tasks/:entityId/:property/progress — link Linear issues, update progress note, and/or
// close/reopen a commitment (GET-1943). Starts from the raw stored claim value so quotes stay intact.
tasksRouter.patch('/:entityId/:property/progress', verifySupabaseAuth, async (req, res) => {
  try {
    const { entityId, property } = req.params;
    const workspaceId = writeGuard(req, res); if (!workspaceId) return;
    if (!property.startsWith('action_item.') || !isUuid(entityId)) return res.status(400).json({ error: 'not_an_action_item' });
    const parsed = parseTaskProgressPatch(req.body);
    if (parsed.error) return res.status(400).json(parsed);

    const supabase = getSupabaseClient();
    const { data: row, error } = await supabase
      .from('claims')
      .select('id, entity_id, property, value')
      .eq('workspace_id', workspaceId)
      .eq('entity_id', entityId)
      .eq('property', property)
      .is('invalid_at', null)
      .maybeSingle();
    if (error) throw error;
    if (!row) return res.status(404).json({ error: 'not_found' });
    if (!await callerCanAccessTask(supabase, workspaceId, req, row)) return res.status(404).json({ error: 'not_found' });

    const out = await applyTaskProgress(supabase, workspaceId, row, parsed.patch, {
      onWritten: async ({ prev, value }) => {
        if ((prev.status ?? 'open') === (value.status ?? 'open')) return;
        const { hubspotTaskIdOf, syncTaskStatusToHubspot } = await import('@useroothq/core');
        const hubspotTaskId = await hubspotTaskIdOf(supabase, workspaceId, entityId, property, prev);
        if (hubspotTaskId) await syncTaskStatusToHubspot({ supabase, workspaceId, hubspotTaskId, done: value.status === 'done' });
      },
    });
    if (!out.ok) {
      const code = out.error === 'too_many_linear_issues' ? 400 : out.error === 'not_found' ? 404 : out.error === 'conflict' ? 409 : 500;
      return res.status(code).json({ error: out.error, ...(out.max ? { max: out.max } : {}) });
    }
    const viewer = await requestMessageViewer(supabase, req, workspaceId);
    const closedOn = taskEvidenceForViewer(
      out.value.completed_evidence && typeof out.value.completed_evidence === 'object' ? out.value.completed_evidence : null,
      out.value.completed_reason || null,
      viewer,
    );
    return res.json({
      ok: true,
      id: out.id,
      status: out.value.status || 'open',
      linear_issues: linearIssuesOf(out.value),
      progress_note: progressNoteOf(out.value),
      progress_updated_at: out.value.progress_updated_at || null,
      completed_at: out.value.completed_at || null,
      completed_reason: closedOn.reason,
    });
  } catch (err) {
    console.error('[PATCH /api/tasks/:entityId/:property/progress]', err);
    return res.status(500).json({ error: 'internal_error' });
  }
});

// ─── Tasks made and moved by hand (Phase 3.7) ────────────────────────────────
//
// New, rescheduled and bulk-closed tasks. The writes live in lib/taskActions.mjs, shared with the
// Insights "Close the loop" route, so a task typed here and one filed per account when a fix ships
// are the same observation in the same shape. The import sits here rather than at the top so this
// block stays one piece; ES imports are hoisted either way.
import {
  isUuid, parseNewTask, parseDue, parseBulk, newTaskKeys, newTaskValue, fileTasks, snoozeTask,
  applyBulkStatus, readTaskClaim, accountRows, loopOwner, memberOf, dueOf,
  parseTaskProgressPatch, isInternalTask, canAccessTaskRow, linearIssuesOf, progressNoteOf, applyTaskProgress,
} from '../../lib/taskActions.mjs';
import { companyOfContact, readTaskClaims } from '@useroothq/core';

/** The caller of a write route, when the workspace in the body is the one they signed in to. */
function writeGuard(req, res) {
  const workspaceId = req.body?.workspaceId;
  if (!workspaceId) { res.status(400).json({ error: 'workspaceId_required' }); return null; }
  if (req.workspaceId !== workspaceId) { res.status(403).json({ error: 'workspace_not_found_or_unauthorized' }); return null; }
  if (req.workspaceRole === 'viewer') { res.status(403).json({ error: 'viewer_read_only' }); return null; }
  return workspaceId;
}

async function callerCanAccessTask(supabase, workspaceId, req, row) {
  const [openable, hidden, seats] = await Promise.all([
    openableIds(supabase, workspaceId, req, [row?.entity_id]),
    requestHidden(supabase, workspaceId, req),
    seatsByEmail(supabase, workspaceId, [row?.value?.owner_email]).catch(() => new Map()),
  ]);
  return canAccessTaskRow(row, {
    viewerUserId: req.internalUserId ?? null,
    viewerScope: req.viewerScope ?? 'member',
    book: openable, hidden, seats, inBookFn: (set, id) => set.has(id),
  });
}

/**
 * One task as GET /api/tasks shapes it, for a write route to hand back. The list is the only thing
 * that assembles a task, so this mirrors its fields for a single row rather than inventing a second
 * shape: the account binding, the owner's seat and face, the deal's name and the suggested actions.
 */
async function taskRow(supabase, workspaceId, { entityId, property, value, recordedAt, viewer = null }) {
  const v = value ?? {};
  const closedOn = viewer
    ? taskEvidenceForViewer(
        v.completed_evidence && typeof v.completed_evidence === 'object' ? v.completed_evidence : null,
        v.completed_reason || null,
        viewer,
      )
    : { reason: v.completed_reason || null, evidence: v.completed_evidence && typeof v.completed_evidence === 'object' ? v.completed_evidence : null };
  const row = {
    id: `${entityId}:${property}`, entity_id: entityId, title: v.title || null,
    owner_kind: v.owner_kind || 'user', owner_name: v.owner_name || null, owner_email: v.owner_email || null,
    status: v.status || 'open', ...dueOf(v, recordedAt), due_phrase: v.due_phrase || null,
    source_type: v.source_type || null, source_id: v.source_id || null,
    internal: isInternalTask({ property, value: v }),
    linear_issues: linearIssuesOf(v),
    progress_note: progressNoteOf(v),
    progress_updated_at: v.progress_updated_at || null,
    ...taskProvenance(v),
    recorded_at: recordedAt,
    completed_at: v.completed_at || null, completed_reason: closedOn.reason, completed_by: v.completed_by || null,
    completed_evidence: closedOn.evidence,
    reopened_at: v.reopened_at || null,
  };
  const [{ data: ent }, { data: claims }, seats, { data: rel }] = await Promise.all([
    supabase.from('entities').select('id, type').eq('workspace_id', workspaceId).eq('id', entityId).maybeSingle(),
    supabase.from('claims').select('property, value').eq('workspace_id', workspaceId).eq('entity_id', entityId)
      .in('property', ['first_name', 'last_name', 'name', 'company']).is('invalid_at', null),
    seatsByEmail(supabase, workspaceId, [v.owner_email]).catch(() => new Map()),
    supabase.from('claims').select('value').eq('workspace_id', workspaceId).eq('entity_id', entityId)
      .eq('property', 'relationship_owner').is('invalid_at', null).maybeSingle(),
  ]);
  const named = {};
  for (const c of claims ?? []) named[c.property] = c.value;
  const companyId = ent?.type === 'company' ? entityId : await companyOfContact(supabase, workspaceId, entityId).catch(() => null);
  Object.assign(row, bindAccount({ entityId, entityType: ent?.type, claims: named, companyId }));
  row.company_domain = row.company_id ? (await companyDomains(supabase, workspaceId, [row.company_id]).catch(() => new Map())).get(row.company_id) ?? null : null;
  if (row.deal_id) {
    const { data: d } = await supabase.from('claims').select('value').eq('workspace_id', workspaceId)
      .eq('entity_id', row.deal_id).eq('property', 'name').is('invalid_at', null).maybeSingle();
    row.deal_name = typeof d?.value === 'string' ? d.value : d?.value?.value ?? null;
  }
  // The owner: their seat when the address has one, else the person the task names.
  const owner = ownerOfTask(v, seats);
  const userIds = [owner.userId, rel?.value?.primary].filter(Boolean);
  const { data: users } = userIds.length
    ? await supabase.from('users').select('id, name, email, profile_picture_url').in('id', userIds)
    : { data: [] };
  const face = (u) => (u ? { id: u.id, name: u.name || u.email?.split('@')[0] || null, avatar: u.profile_picture_url || null } : null);
  const seat = face((users ?? []).find((u) => u.id === owner.userId));
  const email = v.owner_email ? String(v.owner_email).trim().toLowerCase() : null;
  row.assignee = seat ?? (email || v.owner_name
    ? { id: `person:${email || String(v.owner_name).toLowerCase()}`, name: ownerLabel({ ownerName: v.owner_name, ownerEmail: email }), email, avatar: null, seat: false }
    : null);
  row.account_owner = face((users ?? []).find((u) => u.id === rel?.value?.primary));
  row.owner_is_member = !!seat;
  row.owner_label = ownerLabel({ seatName: seat?.name ?? null, ownerName: v.owner_name, ownerEmail: email });
  const { kind, actions } = commitmentActions(row);
  return { ...row, kind, actions };
}

// POST /api/tasks { workspaceId, title, entityId, due_at?, deal_id?, source?: { kind, key?, title? },
//                   owner_user_id? | owner_email? + owner_name?, client_id? }
//
// One task, typed by a person: one action_item observation. The owner is the caller unless the page
// names someone; a close-the-loop task defaults to whoever owns the account (its CS owner when it is
// a customer, else its AE). A close-the-loop task is keyed by topic and account, and a create that
// carries the page's own client_id is keyed by that, so a second click files nothing.
tasksRouter.post('/', verifySupabaseAuth, async (req, res) => {
  try {
    const workspaceId = writeGuard(req, res); if (!workspaceId) return;
    const parsed = parseNewTask(req.body);
    if (parsed.error) return res.status(400).json({ error: parsed.error });
    const input = parsed.input;
    const supabase = getSupabaseClient();

    // The task hangs on this workspace's own account or person, never an id from somewhere else.
    const { data: ent, error: entErr } = await supabase.from('entities').select('id, type')
      .eq('workspace_id', workspaceId).eq('id', input.entityId).maybeSingle();
    if (entErr) throw entErr;
    // A workspace's own record takes tasks too (GET-1168), like an account or a person.
    // Enforce closed-book and hidden-record visibility on both entity and deal targets (GET-1943).
    if (!ent || !['company', 'person', 'record'].includes(ent.type)) return res.status(404).json({ error: 'entity_not_found' });
    if (!await requestOpens(supabase, workspaceId, req, ent.id, ent.type)) return res.status(404).json({ error: 'entity_not_found' });
    if (input.dealId) {
      const { data: deal } = await supabase.from('entities').select('id, type')
        .eq('workspace_id', workspaceId).eq('id', input.dealId).maybeSingle();
      if (!deal || deal.type !== 'deal' || !await requestOpens(supabase, workspaceId, req, deal.id, deal.type)) {
        return res.status(400).json({ error: 'deal_not_found' });
      }
    }

    const creator = await memberOf(supabase, workspaceId, req.internalUserId).catch(() => null);
    let owner = null;
    if (input.ownerUserId) {
      owner = await memberOf(supabase, workspaceId, input.ownerUserId);
      if (!owner) return res.status(400).json({ error: 'owner_not_a_member' });
    } else if (input.ownerEmail || input.ownerName) {
      owner = { email: input.ownerEmail, name: input.ownerName };
    } else if (input.source.kind === 'close_loop') {
      const rows = await accountRows(supabase, workspaceId, [input.entityId]).catch(() => new Map());
      owner = loopOwner(rows.get(input.entityId));
    }
    owner = owner ?? (creator ? { email: creator.email, name: creator.name } : null);

    const now = new Date().toISOString();
    const keys = newTaskKeys({ source: input.source, entityId: input.entityId, clientId: input.clientId });
    const value = newTaskValue({
      title: input.title, dueAt: input.dueAt, dealId: input.dealId, source: input.source,
      owner, createdBy: isUuid(req.internalUserId) ? req.internalUserId : null, now,
    });
    const { results, settled } = await fileTasks(supabase, workspaceId, [{ entityId: input.entityId, property: keys.property, value, externalId: keys.externalId }], { at: now });
    const created = results[0]?.created ?? false;

    // Hand back the task as the list will read it: the settled claim when there is one (a repeat
    // click answers with the task as it is now, snoozed or done), else what was just written.
    const live = await readTaskClaim(supabase, workspaceId, input.entityId, keys.property).catch(() => null);
    const viewer = await requestMessageViewer(supabase, req, workspaceId);
    const task = await taskRow(supabase, workspaceId, {
      entityId: input.entityId, property: keys.property, value: live?.value ?? value, recordedAt: live?.computed_at ?? now, viewer,
    });
    return res.status(created ? 201 : 200).json({ task, created, settled });
  } catch (err) {
    console.error('[POST /api/tasks]', err);
    return res.status(500).json({ error: 'internal_error' });
  }
});

// POST /api/tasks/bulk { workspaceId, ids: ["<entityId>:<property>", …], status: 'done' | 'open' }
//
// "Mark all done" in one request instead of one PATCH per row. The same edit the single PATCH makes
// (taskActions.statusValue), at most BULK_MAX ids, one result per id so the page can put back
// exactly the rows that did not save.
tasksRouter.post('/bulk', verifySupabaseAuth, async (req, res) => {
  try {
    const workspaceId = writeGuard(req, res); if (!workspaceId) return;
    const parsed = parseBulk(req.body);
    if (parsed.error) return res.status(400).json({ error: parsed.error, ...(parsed.max ? { max: parsed.max } : {}) });
    const supabase = getSupabaseClient();
    const rows = await readTaskClaims(supabase, workspaceId, parsed.ids.filter((a) => a.parsed).map((a) => a.parsed));
    const [openable, hidden, seats] = await Promise.all([
      openableIds(supabase, workspaceId, req, rows.map((r) => r.entity_id)),
      requestHidden(supabase, workspaceId, req),
      seatsByEmail(supabase, workspaceId, rows.map((r) => r.value?.owner_email)).catch(() => new Map()),
    ]);
    const allowedRows = rows.filter((r) => canAccessTaskRow(r, {
      viewerUserId: req.internalUserId ?? null, viewerScope: req.viewerScope ?? 'member', book: openable, hidden, seats, inBookFn: (set, id) => set.has(id),
    }));
    const results = await applyBulkStatus(supabase, workspaceId, parsed.ids, parsed.status, { claimRows: allowedRows });
    const ok = results.filter((r) => r.ok).length;
    return res.json({ status: parsed.status, results, counts: { ok, failed: results.length - ok } });
  } catch (err) {
    console.error('[POST /api/tasks/bulk]', err);
    return res.status(500).json({ error: 'internal_error' });
  }
});

// PATCH /api/tasks/:entityId/:property/due { workspaceId, due_at: 'YYYY-MM-DD' | null }
//
// Snooze or reschedule. A new observation of the same property carrying everything the task already
// says with the new date: the date is a fact a person stated, so it is observed like every other one,
// and the task keeps its status, its closure and where it came from.
tasksRouter.patch('/:entityId/:property/due', verifySupabaseAuth, async (req, res) => {
  try {
    const { entityId, property } = req.params;
    const workspaceId = writeGuard(req, res); if (!workspaceId) return;
    if (!property.startsWith('action_item.') || !isUuid(entityId)) return res.status(404).json({ error: 'not_an_action_item' });
    const due = parseDue(req.body);
    if (due.error) return res.status(400).json({ error: due.error });
    const supabase = getSupabaseClient();
    const existing = await readTaskClaim(supabase, workspaceId, entityId, property);
    if (!existing || !await callerCanAccessTask(supabase, workspaceId, req, { entity_id: entityId, property, value: existing.value })) {
      return res.status(404).json({ error: 'not_found' });
    }
    const out = await snoozeTask(supabase, workspaceId, { entityId, property, dueAt: due.dueAt });
    if (!out) return res.status(404).json({ error: 'not_found' });
    return res.json({ ok: true, id: `${entityId}:${property}`, due_at: out.value.due_at, due_phrase: null, settled: out.settled });
  } catch (err) {
    console.error('[PATCH /api/tasks/:entityId/:property/due]', err);
    return res.status(500).json({ error: 'internal_error' });
  }
});
