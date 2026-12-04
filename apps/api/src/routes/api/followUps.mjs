// /api/follow-ups — the follow-up cards (workspace redesign Phase 3).
//
// The worker (followUpBuilder) turns a meeting into a card: what happened, the tasks it created,
// the updates worth logging, a drafted email, and "which deal?" when the account has several open
// deals. A card is a PROPOSAL. Nothing it holds reaches the task list until a person approves it
// (decision D1, 2026-10-02), and nothing reaches the CRM until a person presses "Sync to HubSpot"
// on a workspace that switched write-back on (Phase 4, follow_up_settings.crm_writeback).
//
// This file is everything that reads and acts on a card:
//   GET  /api/follow-ups?workspaceId=&accountId=&status=&scope=   the cards, shaped for the UI
//   POST /api/follow-ups/:id/approve      files the ticked tasks, marks the card approved
//   POST /api/follow-ups/:id/sync         approves (when still ready), then writes the approved
//                                         tasks and updates to HubSpot and the email to Gmail drafts
//   POST /api/follow-ups/:id/skip         marks it skipped
//   POST /api/follow-ups/:id/attribution  answers "which deal?"
// and the Home integration (loadFollowUpCards + toRecommendation), so Home and this route read
// one shape.
//
// Every read and write is filtered by the caller's workspace. Any member of the workspace may act
// on its cards: the reviewer is who the card is FOR, not a lock.

import { Router } from 'express';
import {
  getSupabaseClient, recordObservation, emptyTaskProvenance, labelEntities,
  resolveDuePhrase, dueDateAgreeingWith, getWorkspaceTimezone,
  crmWritebackEnabled, hubspotWritebackToken, syncFollowUpToHubspot, readSyncState,
  currentTaskValue, stampHubspotTaskId, persistFollowUpSync,
} from '@useroothq/core';
import { verifySupabaseAuth } from '../../middleware/supabaseAuth.mjs';
import { requireFeature } from '../../lib/access.mjs';
import { hubspotLinker, hubspotDealIds } from '../../lib/crmLinks.mjs';
import { resolveScopedOwner, resolveViewerOwner, readScope } from '../../lib/ownerScope.mjs';
import { createFollowUpDraft } from '../../services/gmailDraft.mjs';
import { sendGmailEmail } from '../../services/gmailSend.mjs';
import { chosenMailbox } from '../../lib/automationMailboxes.mjs';

export const followUpsApiRouter = Router();

export const FOLLOW_UP_STATUSES = ['ready', 'approved', 'synced', 'skipped', 'merged'];
// A merged card was folded into a later one and lives on only in that card's history, so a list
// that does not name it never shows it.
export const DEFAULT_STATUSES = ['ready', 'approved', 'synced', 'skipped'];
const COLS = 'id, workspace_id, account_entity_id, deal_entity_id, status, meeting_keys, meetings, content, reviewer_name, reviewer_email, decided_by, decided_at, verdict, created_at, updated_at';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

const arr = (v) => (Array.isArray(v) ? v : []);
const obj = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : null);
const idOf = (v) => (typeof v === 'string' && v ? v : typeof v === 'number' && Number.isFinite(v) ? String(v) : null);
const text = (v, max = 2000) => {
  if (typeof v !== 'string') return null;
  const t = v.replace(/\s+/g, ' ').trim();
  return t ? t.slice(0, max) : null;
};
const num = (v) => (v == null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));
const dateOnly = (v) => (typeof v === 'string' && v.length >= 10 ? v.slice(0, 10) : null);
export const isUuid = (v) => typeof v === 'string' && UUID.test(v);
const uniq = (xs) => [...new Set(xs.filter(Boolean))];

// ── Pure: reading a card ─────────────────────────────────────────────────────

/** `?status=` as a list. Unknown values are dropped; nothing usable means every live status. */
export function parseStatuses(raw) {
  const asked = String(raw ?? '').split(',').map((s) => s.trim().toLowerCase()).filter((s) => FOLLOW_UP_STATUSES.includes(s));
  return asked.length ? [...new Set(asked)] : DEFAULT_STATUSES;
}

/**
 * The card's content as the UI reads it. The worker writes it, but a card that arrives without a
 * field must still draw, so every list is a list and every task has an id, text and `on`.
 */
export function normalizeContent(content) {
  const c = obj(content) ?? {};
  const tasks = arr(c.tasks).map((t) => {
    const id = idOf(t?.id);
    const body = text(t?.text, 300);
    if (!id || !body) return null;
    return {
      ...t, id, text: body,
      due: typeof t.due === 'string' && DATE.test(t.due) ? t.due : null,
      due_phrase: text(t.due_phrase, 120),
      // Proposed ticked unless the worker said otherwise.
      on: t.on !== false,
      quote: text(t.quote),
      stated_by: t.stated_by === 'us' || t.stated_by === 'them' ? t.stated_by : null,
      owed_by: text(t.owed_by, 120),
      existing: t.existing === true,
      dropped: text(t.dropped, 400),
    };
  }).filter(Boolean);
  const updates = arr(c.updates).map((u) => {
    const id = idOf(u?.id);
    if (!id || typeof u.value !== 'string' || !u.value.trim()) return null;
    return { ...u, id, label: text(u.label, 80) ?? 'Note', value: u.value.trim(), on: u.on !== false, quote: text(u.quote), speaker: text(u.speaker, 120) };
  }).filter(Boolean);
  const e = obj(c.email);
  const email = e && (typeof e.subject === 'string' || typeof e.body === 'string')
    ? { to: arr(e.to).filter((x) => typeof x === 'string' && x), subject: String(e.subject ?? ''), body: String(e.body ?? '') }
    : null;
  const a = obj(c.attribution);
  const options = arr(a?.options).map((o) => {
    const id = idOf(o?.id);
    return id ? { id, name: text(o.name, 200) ?? 'Deal', value: num(o.value), stage: text(o.stage, 80) } : null;
  }).filter(Boolean);
  const attribution = a && options.length
    ? { question: text(a.question, 400), options, chosen: idOf(a.chosen) }
    : null;
  const dc = obj(c.deal_change);
  const deal_change = dc && text(dc.reason, 600) ? { reason: text(dc.reason, 600), deal_id: idOf(dc.deal_id) } : null;
  const insights = arr(c.insights).filter((i) => obj(i) && typeof i.text === 'string');
  return { summary: text(c.summary, 1200), tasks, updates, email, attribution, deal_change, insights };
}

/** The meetings folded into a card, oldest first, so the last one is the call that just ran. */
export function sortMeetings(meetings) {
  return arr(meetings).filter((m) => obj(m))
    .slice().sort((a, b) => String(a.at ?? '').localeCompare(String(b.at ?? '')));
}

/**
 * One row of GET /api/follow-ups. The content's own fields sit at the top level (the contract
 * spreads it), normalized, with the account, the deal as HubSpot has it, and the deal's link.
 * `ctx` carries what the route looked up: { account: {name, domain}, deal: entity_list_rows row,
 * dealUrl, changeUrl, writeback }. `writeback` is the workspace's switch, on every card, so the
 * card knows whether its button approves or syncs without a second request.
 */
export function shapeCard(row, ctx = {}) {
  const raw = obj(row?.content) ?? {};
  const n = normalizeContent(raw);
  const deal = ctx.deal ?? null;
  return {
    ...raw,
    id: row.id,
    status: row.status,
    account: { id: row.account_entity_id ?? null, name: ctx.account?.name ?? null, domain: ctx.account?.domain ?? null },
    deal_id: row.deal_entity_id ?? null,
    reviewer_name: row.reviewer_name ?? null,
    meetings: sortMeetings(row.meetings),
    summary: n.summary,
    tasks: n.tasks,
    updates: n.updates,
    email: n.email,
    attribution: n.attribution,
    // A flag, never an action: the link is where the rep makes the change.
    deal_change: n.deal_change ? { ...n.deal_change, url: ctx.changeUrl ?? null } : null,
    insights: n.insights,
    // What HubSpot says now, read only. Null until the card is on a deal.
    crm: deal ? {
      deal: deal.name ?? null, stage: deal.stage ?? null, amount: num(deal.pipeline_value),
      close_date: dateOnly(deal.close_date), url: ctx.dealUrl ?? null,
    } : null,
    created_at: row.created_at ?? null,
    updated_at: row.updated_at ?? null,
    decided_at: row.decided_at ?? null,
    verdict: row.verdict ?? null,
    // Sent from Priorities with Approve & send (GET-742): when, from which mailbox.
    email_sent: row.verdict?.email_sent ?? null,
    hubspot_url: ctx.dealUrl ?? null,
    writeback: ctx.writeback === true,
  };
}

/**
 * A card as one of Home's recommendations: kind follow_up_call, so the page's "Follow-ups ready"
 * list holds it, with the card itself as `followup`. The id carries a `fu:` prefix so it can never
 * collide with an ri_recommendations id, and so the page knows to act through this route.
 */
export function toRecommendation(card) {
  const meetings = arr(card.meetings);
  const last = meetings[meetings.length - 1] ?? null;
  const name = card.account?.name || 'this account';
  return {
    id: `fu:${card.id}`, kind: 'follow_up_call', title: `Send the follow-up to ${name}`,
    why: card.summary ?? null, when: last?.at ?? null,
    entity_id: card.account?.id ?? null,
    account: { id: card.account?.id ?? null, name: card.account?.name ?? null, domain: card.account?.domain ?? null },
    person: null, person_photo: null, person_email: null,
    due: 'today', assignee: null, created_at: card.created_at, document_id: null,
    followup: {
      follow_up_id: card.id,
      status: card.status,
      tasks: card.tasks, updates: card.updates, email: card.email, email_sent: card.email_sent ?? null, attribution: card.attribution,
      meeting: last ? { kind: last.kind ?? null, at: last.at ?? null, title: last.title ?? null } : null,
      meetings,
      summary: card.summary,
      deal_change: card.deal_change ? { reason: card.deal_change.reason, url: card.deal_change.url ?? null } : null,
      crm: card.crm,
      writeback: card.writeback === true,
    },
  };
}

/**
 * Whose cards a viewer sees: the reviewer (as the CRM names them) against the viewer's own CRM
 * owner. No owner = everything (team, an admin, or a viewer the default rule leaves open).
 */
export function reviewerMatcher(owner) {
  if (!owner) return () => true;
  const names = new Set(arr(owner.names).map((n) => String(n).trim().toLowerCase()).filter(Boolean));
  const emails = new Set(arr(owner.emails).map((e) => String(e).trim().toLowerCase()).filter(Boolean));
  return (row) => {
    const e = String(row?.reviewer_email ?? '').trim().toLowerCase();
    const n = String(row?.reviewer_name ?? '').trim().toLowerCase();
    return !!((e && emails.has(e)) || (n && names.has(n)));
  };
}

// ── Pure: deciding ───────────────────────────────────────────────────────────
// What each action does from each status. 'write' acts; 'unchanged' answers with the card as it
// is (a double click, a retry); 'conflict' refuses; 'gone' is a card merged into another.

/** Approve. A skipped card can still be approved: skipping is a change of mind, not a lock. */
export function approveDecision(status) {
  if (status === 'ready' || status === 'skipped') return 'write';
  if (status === 'approved' || status === 'synced') return 'unchanged';
  return 'gone';
}
export function skipDecision(status) {
  if (status === 'ready') return 'write';
  if (status === 'skipped') return 'unchanged';
  if (status === 'merged') return 'gone';
  return 'conflict';
}
export function attributionDecision(status) {
  if (status === 'ready' || status === 'skipped') return 'write';
  if (status === 'merged') return 'gone';
  return 'conflict';
}

/** "Which deal?" asked and not answered: approving now would file tasks on a guess. */
export function needsAttribution(content) {
  const a = normalizeContent(content).attribution;
  return !!a && !a.chosen;
}

/**
 * Sync to HubSpot. A card still waiting is approved first (the same approval, the same tasks); an
 * approved one syncs what that approval chose, which is also how a partial sync is retried; a
 * synced one answers as it is.
 */
export function syncDecision(status) {
  if (status === 'ready' || status === 'skipped') return 'approve_first';
  if (status === 'approved') return 'sync';
  if (status === 'synced') return 'unchanged';
  return 'gone';
}

// Two presses in the same moment would both read "nothing synced yet" and both create the tasks.
// The first takes this lock (guarded on updated_at); a lock older than this is a crashed run.
export const SYNC_LOCK_MS = 2 * 60_000;
export function syncLockHeld(verdict, now = Date.now()) {
  const at = Date.parse(obj(obj(verdict)?.sync)?.locked_at ?? '');
  return Number.isFinite(at) && now - at < SYNC_LOCK_MS;
}

/**
 * The approved tasks as they were FILED: the approval's task ids, each read back from the Root
 * task it became (`values`: task id → the action_item value), so an edited title or date goes to
 * HubSpot as the rep left it. A task whose value cannot be read falls back to the card's words.
 */
export function approvedTaskList(row, values = new Map()) {
  const v = obj(row?.verdict) ?? {};
  const byId = new Map(normalizeContent(row?.content).tasks.map((t) => [t.id, t]));
  const out = [];
  for (const id of uniq(arr(v.task_ids).map(idOf))) {
    const filed = obj(values.get(id));
    const t = byId.get(id);
    const title = text(filed?.title, 300) ?? t?.text ?? null;
    if (!title) continue;
    const due = typeof filed?.due_at === 'string' && DATE.test(filed.due_at.slice(0, 10)) ? filed.due_at.slice(0, 10) : filed ? null : t?.due ?? null;
    out.push({
      id, text: title, due,
      quote: text(filed?.quote) ?? t?.quote ?? null,
      // Approved earlier and ticked done since: it lands in HubSpot already completed.
      done: filed?.status === 'done',
      property: `action_item.followup_${row.id}_${taskKey(id)}`,
    });
  }
  return out;
}

/** The card after a sync run: synced only when every chosen item made it; the lock released either way. */
export function finishSync({ verdict, sync, complete, now }) {
  const v = obj(verdict) ?? {};
  return {
    status: complete ? 'synced' : 'approved',
    verdict: { ...v, sync: { ...sync, locked_at: null, attempted_at: now, synced_at: complete ? now : (sync?.synced_at ?? null) } },
  };
}

/** A draft in the response, without the internals: what the receipt links to. */
export function draftView(d) {
  if (!d) return null;
  if (d.status === 'created') return { status: 'created', url: d.url ?? null, mailbox: d.mailbox ?? null };
  if (d.status === 'no_gmail') return { status: 'no_gmail' };
  return { status: 'failed', error: d.error ?? 'gmail_failed', message: d.message ?? null };
}

/**
 * An answer to "which deal?": one of the card's own options, "both" or "neither". Anything else
 * is refused, so a client can never file a card onto a deal the card did not offer.
 * @returns {{ chosen: string, dealId: string|null } | { error: string }}
 */
export function resolveAttributionChoice(content, choice) {
  const a = normalizeContent(content).attribution;
  if (!a) return { error: 'no_attribution_question' };
  const c = idOf(choice);
  if (!c) return { error: 'choice_required' };
  if (c === 'both' || c === 'neither') return { chosen: c, dealId: null };
  if (!a.options.some((o) => o.id === c)) return { error: 'not_an_option' };
  // deal_entity_id is a foreign key to entities; an option the worker wrote without a real deal
  // id is still an answer, just not one the card can be filed on.
  return { chosen: c, dealId: isUuid(c) ? c : null };
}

/**
 * What an approval files, from the card and the body the page sent:
 *   body = { tasks: [{ id, text, due, restored? }], updates: [ids], email: { subject, body } | null }
 * The body's tasks are the TICKED ones, possibly edited. Only the card's own tasks are filed; one
 * already on Tasks (existing) never is; a dropped one only when the rep restored it (`restored`),
 * so a client that does not know about dropping can never file one by accident.
 */
export function planApproval(content, body) {
  const n = normalizeContent(content);
  const byId = new Map(n.tasks.map((t) => [t.id, t]));
  const seen = new Set();
  const tasks = [];
  for (const raw of arr(body?.tasks)) {
    const id = idOf(raw?.id);
    const t = id ? byId.get(id) : null;
    if (!t || seen.has(id) || t.existing) continue;
    if (t.dropped && raw?.restored !== true) continue;
    seen.add(id);
    const title = text(raw?.text, 300) ?? t.text;
    const due = typeof raw?.due === 'string' && DATE.test(raw.due) ? raw.due : raw?.due === null ? null : t.due;
    const dueEdited = (due ?? null) !== (t.due ?? null);
    tasks.push({ task: t, text: title, due, dueEdited, edited: title !== t.text || dueEdited });
  }
  const known = new Set(n.updates.map((u) => u.id));
  const updates = [...new Set(arr(body?.updates).map(idOf).filter((id) => id && known.has(id)))];
  const sent = obj(body?.email);
  const email = n.email && sent ? {
    subject: String(sent.subject ?? '').trim(), body: String(sent.body ?? '').trim(),
    // The mailbox chosen on the card (GET-745), checked again when the draft is made.
    ...(typeof sent.from === 'string' && sent.from ? { from: sent.from } : {}),
  } : null;
  const emailEdited = !!email && (email.subject !== n.email.subject.trim() || email.body !== n.email.body.trim());
  return {
    tasks, updates, email,
    // The learning label: what was proposed, what the rep kept, what they rewrote. The ids and the
    // final email are what Phase 4's write-back sends; nothing reads them before then.
    verdict: {
      tasks_proposed: n.tasks.filter((t) => !t.existing && !t.dropped).length,
      tasks_ticked: tasks.length,
      tasks_edited: tasks.filter((t) => t.edited).length,
      updates_ticked: updates.length,
      email_edited: emailEdited,
      task_ids: tasks.map((t) => t.task.id),
      update_ids: updates,
      email,
    },
  };
}

/** A task id as a property segment. Ids come from a model; a property key must stay plain. */
export const taskKey = (id) => String(id).replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 80);

/**
 * The date a due phrase means, the way the call scorer computes it: against the MEETING's date
 * (not whenever the card is approved), in the workspace's time zone, and dropped when the task's
 * own words name a different month. The model says the phrase; code computes the date.
 */
export function phraseDue(phrase, meetingAt, timeZone, title) {
  if (!phrase || !meetingAt) return null;
  const anchor = new Date(meetingAt);
  if (Number.isNaN(anchor.getTime())) return null;
  return dueDateAgreeingWith(resolveDuePhrase(phrase, anchor, timeZone), title) ?? null;
}

/**
 * One approved task as the observation the Tasks page reads: the same `action_item.*` shape the
 * call scorer files (callScore.mjs fileMeetingCommitments), owned by the person who approved it.
 * The external id makes a retry or a double click land once (observations_dedup).
 */
export function taskObservation({ workspaceId, followUpId, entityId, task, text: title, due, dueEdited = false, meeting, dealId, approver, at }) {
  const key = taskKey(task.id);
  return {
    workspaceId, entityId, kind: 'state',
    property: `action_item.followup_${followUpId}_${key}`,
    value: {
      ...emptyTaskProvenance(),
      title,
      owner_kind: 'user',
      status: 'open',
      due_at: due ?? null,
      // The phrase belongs to the date the call said; a date the rep changed has no phrase.
      due_phrase: dueEdited ? null : (task.due_phrase ?? null),
      quote: task.quote ?? null,
      stated_by: task.stated_by ?? null,
      owed_by: task.owed_by ?? null,
      // A thing the CUSTOMER owes is still our row, read as a chase ("waiting on Christine"),
      // exactly as the call scorer files it (GET-425).
      awaiting_them: task.owed_by ? true : null,
      source_type: 'follow_up',
      source_id: followUpId,
      source_title: meeting?.title ?? null,
      occurred_at: meeting?.at ?? null,
      deal_id: dealId ?? null,
      deal_link: dealId ? 'filed' : null,
      owner_email: approver?.email ?? null,
      owner_name: approver?.name ?? null,
    },
    source: 'root:follow_up',
    method: 'manual',
    externalId: `${followUpId}:${key}`,
    observedAt: at,
  };
}

// ── Reads ─────────────────────────────────────────────────────────────────────

/** The deals behind a set of cards, as the deal lists hold them (name, stage, amount, close). */
async function readDeals(supabase, ws, ids) {
  const out = new Map();
  for (let i = 0; i < ids.length; i += 100) {
    const { data, error } = await supabase.from('entity_list_rows')
      .select('entity_id, name, stage, status, pipeline_value, close_date')
      .eq('workspace_id', ws).eq('kind', 'deal').in('entity_id', ids.slice(i, i + 100));
    if (error) { console.error('[follow-ups] deals', error.message); break; }
    for (const d of data ?? []) out.set(d.entity_id, d);
  }
  return out;
}

/** Deal id → "Open in HubSpot" URL. Empty when the portal is not known yet. */
async function dealLinks(supabase, ws, ids) {
  const out = new Map();
  if (!ids.length) return out;
  const link = await hubspotLinker(supabase, ws);
  if (!link) return out;
  const hs = await hubspotDealIds(supabase, ws, ids);
  for (const id of ids) { const u = link('deal', hs.get(id)); if (u) out.set(id, u); }
  return out;
}

/** The workspace's write-back switch. Off on any failure, including the column before its migration. */
const writebackOn = (supabase, ws) => crmWritebackEnabled(supabase, ws).catch(() => false);

async function enrich(supabase, ws, rows, writeback) {
  if (!rows.length) return [];
  const dealIds = uniq(rows.flatMap((r) => [r.deal_entity_id, obj(r.content)?.deal_change?.deal_id]).filter(isUuid));
  const [labels, deals, links, wb] = await Promise.all([
    labelEntities(supabase, ws, uniq(rows.map((r) => r.account_entity_id))).catch(() => new Map()),
    readDeals(supabase, ws, dealIds).catch(() => new Map()),
    dealLinks(supabase, ws, dealIds).catch(() => new Map()),
    writeback === undefined ? writebackOn(supabase, ws) : writeback,
  ]);
  return rows.map((r) => {
    const changeDeal = obj(r.content)?.deal_change?.deal_id ?? r.deal_entity_id;
    return shapeCard(r, {
      account: labels.get(r.account_entity_id) ?? null,
      deal: r.deal_entity_id ? deals.get(r.deal_entity_id) ?? null : null,
      dealUrl: r.deal_entity_id ? links.get(r.deal_entity_id) ?? null : null,
      changeUrl: changeDeal ? links.get(changeDeal) ?? null : null,
      writeback: wb === true,
    });
  });
}

/**
 * Whose book. `mine` is the viewer's own CRM owner, failing closed, with the sign-in email riding
 * along: a card is reviewed by the CS owner on a customer, and a CS rep who is nobody's AE is
 * placed by no other join (the Customer Success page does the same). `team` is everyone. Absent is
 * the default rule every list uses (admins all, a rep their own, an unplaced viewer open).
 */
async function followUpViewer(supabase, ws, req, scope) {
  if (scope === 'team') return { owner: null, unmapped: false };
  if (scope === 'mine') {
    const r = await resolveScopedOwner(supabase, ws, req, 'mine', { withLoginEmail: true })
      .catch(() => ({ owner: null, unmapped: true }));
    return { owner: r.owner ?? { names: [], emails: [] }, unmapped: r.unmapped };
  }
  return { owner: await resolveViewerOwner(supabase, ws, req).catch(() => null), unmapped: false };
}

/**
 * The cards a viewer sees, shaped. Home reads its "Follow-ups ready" through this too.
 * @returns {Promise<{ cards: object[], scope: 'mine'|'team'|null, unmapped: boolean, writeback: boolean }>}
 */
export async function loadFollowUpCards(supabase, ws, req, { scope: rawScope = null, statuses = ['ready'], accountId = null, meetingKeys = null, limit = 200 } = {}) {
  const scope = readScope(rawScope);
  const [viewer, writeback] = await Promise.all([followUpViewer(supabase, ws, req, scope), writebackOn(supabase, ws)]);
  let q = supabase.from('follow_ups').select(COLS)
    .eq('workspace_id', ws).in('status', statuses)
    .order('updated_at', { ascending: false }).limit(limit);
  if (accountId) q = q.eq('account_entity_id', accountId);
  if (meetingKeys) q = q.overlaps('meeting_keys', meetingKeys);
  const { data, error } = await q;
  if (error) throw new Error(error.message);
  const cards = await enrich(supabase, ws, (data ?? []).filter(reviewerMatcher(viewer.owner)), writeback);
  // "We could not place you" only when that is why the list is empty.
  return { cards, scope, unmapped: scope === 'mine' && viewer.unmapped && !cards.length, writeback };
}

async function readCard(supabase, ws, id) {
  const { data, error } = await supabase.from('follow_ups').select(COLS).eq('workspace_id', ws).eq('id', id).maybeSingle();
  if (error) throw new Error(error.message);
  return data ?? null;
}
const shapeOne = async (supabase, ws, row) => (await enrich(supabase, ws, [row]))[0];

// ── Routes ────────────────────────────────────────────────────────────────────

const guard = (req, res) => {
  const workspaceId = req.query.workspaceId ?? req.body?.workspaceId;
  if (!workspaceId) { res.status(400).json({ error: 'workspace_id_required' }); return null; }
  if (req.workspaceId !== workspaceId) { res.status(403).json({ error: 'workspace_not_found_or_unauthorized' }); return null; }
  return workspaceId;
};
// decided_by is a uuid column; a legacy identity that is not one is recorded as nobody, not a 500.
const decidedBy = (req) => (isUuid(req.internalUserId) ? req.internalUserId : null);

// GET /api/follow-ups?workspaceId=&accountId=&status=ready[,approved]&scope=mine|team
followUpsApiRouter.get('/', verifySupabaseAuth, async (req, res) => {
  try {
    const ws = guard(req, res); if (!ws) return;
    const accountId = req.query.accountId ? String(req.query.accountId) : null;
    if (accountId && !isUuid(accountId)) return res.status(400).json({ error: 'invalid_account_id' });
    const { cards, scope, unmapped, writeback } = await loadFollowUpCards(getSupabaseClient(), ws, req, {
      scope: req.query.scope, statuses: parseStatuses(req.query.status), accountId,
    });
    return res.json({ follow_ups: cards, writeback, ...(scope ? { scope, scope_unmapped: unmapped } : {}) });
  } catch (err) {
    console.error('[GET /api/follow-ups]', err);
    return res.status(500).json({ error: 'internal_error' });
  }
});

// POST /api/follow-ups/:id/approve { workspaceId, tasks: [{id, text, due, restored?}], updates: [ids], email: {subject, body} | null }
// Approving files tasks, and Tasks is a Workspace-plan surface: the same gate /api/tasks has.
followUpsApiRouter.post('/:id/approve', verifySupabaseAuth, requireFeature('tasks'), async (req, res) => {
  try {
    const ws = guard(req, res); if (!ws) return;
    const { id } = req.params;
    if (!isUuid(id)) return res.status(404).json({ error: 'not_found' });
    const supabase = getSupabaseClient();
    const row = await readCard(supabase, ws, id);
    if (!row) return res.status(404).json({ error: 'not_found' });
    const decision = approveDecision(row.status);
    if (decision === 'unchanged') return res.json({ follow_up: await shapeOne(supabase, ws, row), filed: 0 });
    if (decision === 'gone') return res.status(409).json({ error: 'merged', follow_up: await shapeOne(supabase, ws, row) });
    if (needsAttribution(row.content)) return res.status(409).json({ error: 'attribution_required' });

    const { row: after, filed } = await approveCard(supabase, req, ws, row, req.body);
    return res.json({ follow_up: await shapeOne(supabase, ws, after), filed });
  } catch (err) {
    console.error('[POST /api/follow-ups/:id/approve]', err);
    return res.status(500).json({ error: 'internal_error' });
  }
});

/**
 * POST /api/follow-ups/:id/send-email — Approve & send on the card's email (GET-742): the reviewer's
 * edited email goes out from their own Gmail, now. The card stays open for its tasks; its sync no
 * longer drafts the email, and it cannot be sent twice.
 * body = { to?: string[] | string, subject, body }
 */
followUpsApiRouter.post('/:id/send-email', verifySupabaseAuth, requireFeature('tasks'), async (req, res) => {
  try {
    const ws = guard(req, res); if (!ws) return;
    const { id } = req.params;
    if (!isUuid(id)) return res.status(404).json({ error: 'not_found' });
    const supabase = getSupabaseClient();
    const row = await readCard(supabase, ws, id);
    if (!row) return res.status(404).json({ error: 'not_found' });
    if (row.verdict?.email_sent) return res.status(409).json({ error: 'already_sent', message: 'This email was already sent.' });
    const card = normalizeContent(row.content).email;
    if (!card) return res.status(409).json({ error: 'no_email' });
    const subject = String(req.body?.subject ?? card.subject ?? '').trim();
    const text = String(req.body?.body ?? card.body ?? '').trim();
    const to = req.body?.to ?? card.to ?? [];
    if (!text) return res.status(400).json({ error: 'empty', message: 'The email is empty.' });
    // From (GET-745): one of the sender's own mailboxes, or their default Gmail.
    const picked = await chosenMailbox(supabase, ws, req.internalUserId, req.body?.from ?? null);
    if (picked === false) return res.status(403).json({ error: 'mailbox_not_yours', message: 'You can only send from your own mailbox.' });
    const out = await sendGmailEmail(supabase, { workspaceId: ws, userId: req.internalUserId, to, subject, body: text, connectionId: picked?.id ?? null });
    if (out.status === 'no_gmail') return res.status(409).json({ error: 'no_gmail', message: 'Connect your Gmail in Integrations to send from here.' });
    if (out.status !== 'sent') return res.status(502).json({ error: out.error ?? 'failed', message: out.message ?? 'Gmail did not send it.' });
    const email_sent = { at: new Date().toISOString(), mailbox: out.mailbox ?? null, subject, by: req.internalUserId ?? null };
    const { data: updated } = await supabase.from('follow_ups').update({ verdict: { ...(row.verdict ?? {}), email_sent }, updated_at: email_sent.at })
      .eq('workspace_id', ws).eq('id', id).select(COLS);
    return res.json({ follow_up: await shapeOne(supabase, ws, updated?.[0] ?? row), email_sent });
  } catch (err) {
    console.error('[POST /api/follow-ups/:id/send-email]', err);
    return res.status(500).json({ error: 'internal_error' });
  }
});

/** The person pressing the button, as the users table names them. */
async function approverOf(supabase, req) {
  const { data: user } = req.internalUserId
    ? await supabase.from('users').select('name, email').eq('id', req.internalUserId).maybeSingle()
    : { data: null };
  return { name: user?.name ?? null, email: user?.email ?? null };
}

/**
 * Approve one card: file the ticked tasks, then mark it approved. The caller has already checked
 * the status (approveDecision) and the deal question. Approve and Sync both come through here, so
 * a synced card's tasks are the same tasks an approved one files.
 * @returns {Promise<{ row: object, filed: number }>} the card as it now is
 */
async function approveCard(supabase, req, ws, row, body) {
  const id = row.id;
  const plan = planApproval(row.content, body);
  const approver = await approverOf(supabase, req);
  const meetings = sortMeetings(row.meetings);
  const meeting = meetings[meetings.length - 1] ?? null;
  const chosen = normalizeContent(row.content).attribution?.chosen ?? null;
  const dealId = row.deal_entity_id ?? (isUuid(chosen) ? chosen : null);
  const now = new Date().toISOString();

  // The engine writes a phrase ("by Friday") and leaves the date to code, as the call scorer does.
  const timeZone = plan.tasks.some((t) => !t.due && t.task.due_phrase)
    ? await getWorkspaceTimezone(supabase, ws).catch(() => undefined)
    : undefined;

  // Tasks first, the status after. A write that fails leaves the card ready, and the retry
  // files the same keys again, which the external id turns into no-ops.
  let filed = 0;
  for (const t of plan.tasks) {
    const due = t.due ?? (t.dueEdited ? null : phraseDue(t.task.due_phrase, meeting?.at, timeZone, t.text));
    const obs = await recordObservation(supabase, taskObservation({
      workspaceId: ws, followUpId: id, entityId: row.account_entity_id, task: t.task, text: t.text, due, dueEdited: t.dueEdited,
      meeting, dealId, approver, at: now,
    }));
    if (obs) filed++;
  }

  const { data: updated, error } = await supabase.from('follow_ups')
    .update({ status: 'approved', decided_by: decidedBy(req), decided_at: now, verdict: plan.verdict, updated_at: now })
    .eq('workspace_id', ws).eq('id', id).in('status', ['ready', 'skipped'])
    .select(COLS);
  if (error) throw new Error(error.message);
  // Someone else decided it in the same moment: answer with the card as it now is.
  return { row: updated?.[0] ?? await readCard(supabase, ws, id), filed };
}

/** Take the sync lock, or null when another press holds it or the card moved underneath. */
async function acquireSyncLock(supabase, ws, row) {
  if (syncLockHeld(row.verdict)) return null;
  const now = new Date().toISOString();
  const v = obj(row.verdict) ?? {};
  const { data, error } = await supabase.from('follow_ups')
    .update({ verdict: { ...v, sync: { ...(obj(v.sync) ?? {}), locked_at: now } }, updated_at: now })
    .eq('workspace_id', ws).eq('id', row.id).eq('status', 'approved').eq('updated_at', row.updated_at)
    .select(COLS);
  if (error) throw new Error(error.message);
  return data?.[0] ?? null;
}

/** Let go of the lock after a run that threw, keeping every id it recorded. Best-effort. */
async function releaseSyncLock(supabase, ws, id) {
  try {
    const row = await readCard(supabase, ws, id);
    const v = obj(row?.verdict);
    if (!v?.sync?.locked_at) return;
    await supabase.from('follow_ups').update({ verdict: { ...v, sync: { ...v.sync, locked_at: null } } })
      .eq('workspace_id', ws).eq('id', id);
  } catch (err) {
    console.error('[follow-ups] sync lock release', err?.message || err);
  }
}

// POST /api/follow-ups/:id/sync { workspaceId, tasks, updates, email }  (the approve body)
// Approve, then write what was approved where the rep works: each task as a HubSpot task and the
// updates as one note on the deal, and the email as a draft in the approver's own Gmail. Only on
// a workspace that switched write-back on; nothing is sent, and no deal property is ever written.
// The card becomes 'synced' only when every chosen item made it. Anything short of that leaves it
// 'approved' with what DID land in verdict.sync, and pressing again finishes the job.
followUpsApiRouter.post('/:id/sync', verifySupabaseAuth, requireFeature('tasks'), requireFeature('crmSync'), async (req, res) => {
  let locked = null;
  let supabase = null;
  try {
    const ws = guard(req, res); if (!ws) return;
    const { id } = req.params;
    if (!isUuid(id)) return res.status(404).json({ error: 'not_found' });
    supabase = getSupabaseClient();
    // Both checked before anything is filed, so a refusal here never leaves half an approval.
    if (!(await writebackOn(supabase, ws))) return res.status(409).json({ error: 'writeback_off' });
    const token = await hubspotWritebackToken(supabase, ws).catch(() => null);
    if (!token) return res.status(409).json({ error: 'hubspot_not_connected' });

    let row = await readCard(supabase, ws, id);
    if (!row) return res.status(404).json({ error: 'not_found' });
    const decision = syncDecision(row.status);
    if (decision === 'gone') return res.status(409).json({ error: 'merged', follow_up: await shapeOne(supabase, ws, row) });
    if (decision === 'unchanged') {
      return res.json({ follow_up: await shapeOne(supabase, ws, row), filed: 0, sync: readSyncState(row.verdict), failed: [], draft: null, complete: true });
    }

    let filed = 0;
    if (decision === 'approve_first') {
      if (needsAttribution(row.content)) return res.status(409).json({ error: 'attribution_required' });
      ({ row, filed } = await approveCard(supabase, req, ws, row, req.body));
      if (row?.status !== 'approved') return res.json({ follow_up: await shapeOne(supabase, ws, row), filed, sync: readSyncState(row?.verdict), failed: [], draft: null, complete: row?.status === 'synced' });
    }

    locked = await acquireSyncLock(supabase, ws, row);
    if (!locked) return res.status(409).json({ error: 'sync_in_progress', follow_up: await shapeOne(supabase, ws, await readCard(supabase, ws, id) ?? row) });
    row = locked;

    const [approver, timeZone] = await Promise.all([
      approverOf(supabase, req),
      getWorkspaceTimezone(supabase, ws).catch(() => undefined),
    ]);
    const v = obj(row.verdict) ?? {};
    const values = new Map();
    for (const tid of uniq(arr(v.task_ids).map(idOf))) {
      values.set(tid, await currentTaskValue(supabase, ws, row.account_entity_id, `action_item.followup_${row.id}_${taskKey(tid)}`).catch(() => null));
    }
    const tasks = approvedTaskList(row, values);

    const result = await syncFollowUpToHubspot({
      supabase, workspaceId: ws, card: row, token,
      approved: { tasks, updateIds: arr(v.update_ids).map(idOf).filter(Boolean) },
      ownerEmails: [approver.email, row.reviewer_email],
      timeZone, approverName: approver.name, approverId: decidedBy(req),
    });
    const now = new Date().toISOString();
    const sync = result.sync;

    // The HubSpot id onto each Root task, so a tick on Tasks can close it there. Re-run on every
    // press: a stamp that failed last time is written now, one that landed is a no-op.
    for (const t of tasks) {
      const hs = sync.tasks[t.id];
      if (!hs) continue;
      await stampHubspotTaskId(supabase, {
        workspaceId: ws, entityId: row.account_entity_id, property: t.property, hubspotTaskId: hs,
        externalId: `${row.id}:${taskKey(t.id)}:hubspot:${hs}`, at: now,
      }).catch((err) => console.error('[follow-ups] hubspot task id stamp', err?.message || err));
    }

    // The email, as a draft in the approver's own Gmail. Never sent. No Gmail is not a failure:
    // the card keeps "Copy email". A draft made on an earlier press is not made twice.
    let draft = null;
    const email = obj(v.email);
    // Already sent from the card (GET-742): nothing to draft.
    if (!row.verdict?.email_sent && email && (String(email.subject ?? '').trim() || String(email.body ?? '').trim())) {
      const had = obj(sync.draft);
      if (had?.url || had?.id) draft = { status: 'created', ...had };
      else {
        const picked = await chosenMailbox(supabase, ws, req.internalUserId, email.from ?? null).catch(() => null);
        draft = await createFollowUpDraft(supabase, {
          workspaceId: ws, userId: req.internalUserId, to: normalizeContent(row.content).email?.to ?? [],
          subject: email.subject, body: email.body, connectionId: picked ? picked.id : null,
        }).catch((err) => ({ status: 'failed', error: 'gmail_failed', message: String(err?.message || err).slice(0, 200) }));
        if (draft.status === 'created') {
          sync.draft = { id: draft.id, message_id: draft.message_id, url: draft.url, mailbox: draft.mailbox, at: now };
          // Kept at once, like every HubSpot id: a run that fails after this never makes a second draft.
          await persistFollowUpSync(supabase, ws, row.id, row.verdict, sync)
            .catch((err) => console.error('[follow-ups] draft id', err?.message || err));
        }
      }
    }

    const complete = result.complete && draft?.status !== 'failed';
    const done = finishSync({ verdict: row.verdict, sync, complete, now });
    const { data: updated, error } = await supabase.from('follow_ups')
      .update({ status: done.status, verdict: done.verdict, updated_at: now })
      .eq('workspace_id', ws).eq('id', id).eq('status', 'approved')
      .select(COLS);
    if (error) throw new Error(error.message);
    locked = null;
    const after = updated?.[0] ?? await readCard(supabase, ws, id);
    const body = {
      follow_up: await shapeOne(supabase, ws, after), filed,
      sync: readSyncState(done.verdict), failed: result.failed, draft: draftView(draft), complete,
    };
    if (result.error) return res.status(403).json({ error: result.error, message: result.message, ...body });
    return res.json(body);
  } catch (err) {
    console.error('[POST /api/follow-ups/:id/sync]', err);
    if (locked && supabase) await releaseSyncLock(supabase, locked.workspace_id, locked.id);
    return res.status(500).json({ error: 'internal_error' });
  }
});

// POST /api/follow-ups/:id/skip { workspaceId }
followUpsApiRouter.post('/:id/skip', verifySupabaseAuth, async (req, res) => {
  try {
    const ws = guard(req, res); if (!ws) return;
    const { id } = req.params;
    if (!isUuid(id)) return res.status(404).json({ error: 'not_found' });
    const supabase = getSupabaseClient();
    const row = await readCard(supabase, ws, id);
    if (!row) return res.status(404).json({ error: 'not_found' });
    const decision = skipDecision(row.status);
    if (decision === 'unchanged') return res.json({ follow_up: await shapeOne(supabase, ws, row) });
    if (decision !== 'write') return res.status(409).json({ error: decision === 'gone' ? 'merged' : 'already_decided', follow_up: await shapeOne(supabase, ws, row) });
    const now = new Date().toISOString();
    const { data: updated, error } = await supabase.from('follow_ups')
      .update({ status: 'skipped', decided_by: decidedBy(req), decided_at: now, updated_at: now })
      .eq('workspace_id', ws).eq('id', id).eq('status', 'ready')
      .select(COLS);
    if (error) throw new Error(error.message);
    const after = updated?.[0] ?? await readCard(supabase, ws, id);
    return res.json({ follow_up: await shapeOne(supabase, ws, after) });
  } catch (err) {
    console.error('[POST /api/follow-ups/:id/skip]', err);
    return res.status(500).json({ error: 'internal_error' });
  }
});

// POST /api/follow-ups/:id/attribution { workspaceId, choice: <deal id> | "both" | "neither" }
followUpsApiRouter.post('/:id/attribution', verifySupabaseAuth, async (req, res) => {
  try {
    const ws = guard(req, res); if (!ws) return;
    const { id } = req.params;
    if (!isUuid(id)) return res.status(404).json({ error: 'not_found' });
    const supabase = getSupabaseClient();
    const row = await readCard(supabase, ws, id);
    if (!row) return res.status(404).json({ error: 'not_found' });
    const decision = attributionDecision(row.status);
    if (decision !== 'write') return res.status(409).json({ error: decision === 'gone' ? 'merged' : 'already_decided', follow_up: await shapeOne(supabase, ws, row) });
    const pick = resolveAttributionChoice(row.content, req.body?.choice);
    if (pick.error) return res.status(400).json({ error: pick.error });
    const content = obj(row.content) ?? {};
    const now = new Date().toISOString();
    // Guarded on updated_at: the worker rewrites a ready card when a later meeting merges into
    // it, and an answer written over that rewrite would put the old content back.
    const { data: updated, error } = await supabase.from('follow_ups')
      .update({ content: { ...content, attribution: { ...(obj(content.attribution) ?? {}), chosen: pick.chosen } }, deal_entity_id: pick.dealId, updated_at: now })
      .eq('workspace_id', ws).eq('id', id).eq('updated_at', row.updated_at)
      .select(COLS);
    if (error) throw new Error(error.message);
    if (!updated?.length) {
      const fresh = await readCard(supabase, ws, id);
      return res.status(409).json({ error: 'changed', follow_up: fresh ? await shapeOne(supabase, ws, fresh) : null });
    }
    return res.json({ follow_up: await shapeOne(supabase, ws, updated[0]) });
  } catch (err) {
    console.error('[POST /api/follow-ups/:id/attribution]', err);
    return res.status(500).json({ error: 'internal_error' });
  }
});
