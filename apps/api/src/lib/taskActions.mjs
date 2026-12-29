// Tasks made and moved by hand (workspace redesign Phase 3.7): a new task, a new due date, many
// closed at once, and one per affected account when an Insights topic ships.
//
// Every write here that MAKES or RESCHEDULES a task is an observation, never a claim: the same
// `action_item.*` shape the call scorer (worker callScore.mjs fileMeetingCommitments) and an
// approved follow-up card (routes/api/followUps.mjs taskObservation) file. So the Tasks page, the
// auto-closer and the account tabs read a task someone typed exactly like one heard on a call, and
// nothing here needs a reader of its own.
//
// Closing and reopening is the exception, on purpose: it applies the same direct claim edit the
// single PATCH /api/tasks/:entityId/:property has always made (statusValue, now in core, is that edit,
// field for field), so a bulk "Mark all done" can never mean something different from ticking the
// rows one at a time.
//
// The pure halves are exported for tests (apps/api/tests/taskActions.test.mjs); the I/O halves take
// the client.

import { randomUUID, createHash } from 'node:crypto';
import {
  recordObservation, recordObservations, emptyTaskProvenance, settleClaimTargets,
  parseTaskId, TASK_STATUSES, normalizeLinearIssues, normalizeProgressNote, ownerOfTask,
} from '@useroothq/core';

// The status edit is shared with the public API (POST /v2/action-items/status, GET-830), so it lives
// in core. Re-exported here so the Tasks routes and their tests keep one import.
export {
  parseTaskId, statusValue, planBulk, applyBulkStatus,
  parseLinearIssueKey, normalizeLinearIssues, normalizeProgressNote,
  linearIssuesOf, progressNoteOf, progressValue, applyTaskProgress,
} from '@useroothq/core';

/** Every task written here carries this source, so the dedup key (workspace, source, external id) is one namespace. */
export const TASK_SOURCE = 'root:task';
export const SOURCE_KINDS = ['manual', 'insight', 'close_loop'];
export const BULK_MAX = 200;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const ACTION_PREFIX = 'action_item.';

export const isUuid = (v) => typeof v === 'string' && UUID.test(v);
const text = (v, max) => {
  if (typeof v !== 'string') return null;
  const t = v.replace(/\s+/g, ' ').trim();
  return t ? t.slice(0, max) : null;
};

/** A real calendar day as YYYY-MM-DD. "2026-02-30" is not one, whatever the regex says. */
export function isDay(v) {
  if (typeof v !== 'string' || !DAY_RE.test(v)) return false;
  const [y, m, d] = v.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d;
}

// ── Keys ──────────────────────────────────────────────────────────────────────

/**
 * A uuid that is a function of its key, so the same close-the-loop click names the same task every
 * time. Shaped like a v5 uuid (version and variant bits set) so nothing downstream that expects a
 * uuid-looking segment is surprised.
 */
export function stableUuid(key) {
  const h = createHash('sha1').update(String(key)).digest('hex').slice(0, 32).split('');
  h[12] = '5';
  h[16] = ((parseInt(h[16], 16) & 0x3) | 0x8).toString(16);
  const s = h.join('');
  return `${s.slice(0, 8)}-${s.slice(8, 12)}-${s.slice(12, 16)}-${s.slice(16, 20)}-${s.slice(20, 32)}`;
}

/** One task per (topic, account), ever: a second click on "Close the loop" files nothing. */
export const closeLoopExternalId = (topicKey, accountId) => `close_loop:${topicKey}:${accountId}`;

/**
 * The property and dedup key a new task is filed under. A close-the-loop task is keyed by its
 * topic and account, so both the property and the external id repeat on a repeat click. Anything
 * else takes the page's own id when it sent one (a retry or a double click lands once), else a
 * fresh one.
 */
export function newTaskKeys({ source, entityId, clientId = null }) {
  if (source?.kind === 'close_loop') {
    const externalId = closeLoopExternalId(source.key, entityId);
    return { property: `${ACTION_PREFIX}manual_${stableUuid(externalId)}`, externalId };
  }
  const id = isUuid(clientId) ? clientId.toLowerCase() : randomUUID();
  return { property: `${ACTION_PREFIX}manual_${id}`, externalId: `manual:${id}` };
}

// ── Reading a request ─────────────────────────────────────────────────────────

/**
 * POST /api/tasks's body, checked. Returns `{ input }` or `{ error }`; nothing is defaulted from the
 * caller here (the route knows who is asking).
 */
export function parseNewTask(body) {
  const b = body && typeof body === 'object' ? body : {};
  const title = text(b.title, 300);
  if (!title) return { error: 'title_required' };
  if (!isUuid(b.entityId)) return { error: 'entity_id_required' };
  let dueAt = null;
  if (b.due_at != null && b.due_at !== '') {
    if (!isDay(b.due_at)) return { error: 'invalid_due_at' };
    dueAt = b.due_at;
  }
  if (b.deal_id != null && b.deal_id !== '' && !isUuid(b.deal_id)) return { error: 'invalid_deal_id' };
  const s = b.source && typeof b.source === 'object' ? b.source : {};
  const kind = s.kind ?? 'manual';
  if (!SOURCE_KINDS.includes(kind)) return { error: 'invalid_source' };
  const key = text(s.key, 200);
  if (kind === 'close_loop' && !key) return { error: 'source_key_required' };
  const ownerEmail = b.owner_email == null || b.owner_email === '' ? null : text(b.owner_email, 320);
  if (ownerEmail && !/^[^\s@]+@[^\s@]+$/.test(ownerEmail)) return { error: 'invalid_owner_email' };
  if (b.owner_user_id != null && b.owner_user_id !== '' && !isUuid(b.owner_user_id)) return { error: 'invalid_owner_user_id' };
  if (b.client_id != null && b.client_id !== '' && !isUuid(b.client_id)) return { error: 'invalid_client_id' };
  return {
    input: {
      title, entityId: b.entityId, dueAt,
      dealId: isUuid(b.deal_id) ? b.deal_id : null,
      source: { kind, key, title: text(s.title, 300) },
      ownerEmail: ownerEmail ? ownerEmail.toLowerCase() : null,
      ownerName: text(b.owner_name, 120),
      ownerUserId: isUuid(b.owner_user_id) ? b.owner_user_id : null,
      clientId: isUuid(b.client_id) ? b.client_id : null,
    },
  };
}

/** PATCH …/due's body: a day, or null to take the date off. Returns `{ dueAt }` or `{ error }`. */
export function parseDue(body) {
  const v = body?.due_at;
  if (v === null || v === '') return { dueAt: null };
  if (v === undefined) return { error: 'due_at_required' };
  return isDay(v) ? { dueAt: v } : { error: 'invalid_due_at' };
}

/** POST /api/tasks/bulk's body. Ids are de-duplicated; more than BULK_MAX is refused, not cut. */
export function parseBulk(body) {
  const status = body?.status;
  if (!['open', 'done'].includes(status)) return { error: 'invalid_status' };
  if (!Array.isArray(body?.ids) || !body.ids.length) return { error: 'ids_required' };
  const ids = [...new Set(body.ids.map((x) => (typeof x === 'string' ? x : '')))];
  if (ids.length > BULK_MAX) return { error: 'too_many_ids', max: BULK_MAX };
  return { status, ids: ids.map((id) => ({ id, parsed: parseTaskId(id) })) };
}

/**
 * Parse a commitment progress update (GET-1943): linked Linear issues, a progress note, and/or status.
 * Returns `{ patch }` or `{ error, ... }`.
 */
export function parseTaskProgressPatch(body) {
  const b = body && typeof body === 'object' ? body : {};
  const patch = {};
  let hasAny = false;

  if (b.linear_issues !== undefined) {
    const res = normalizeLinearIssues(b.linear_issues);
    if (res.error) return res;
    patch.linearIssues = res.issues;
    hasAny = true;
  }
  if (b.add_linear_issues !== undefined) {
    const res = normalizeLinearIssues(b.add_linear_issues);
    if (res.error) return res;
    patch.addLinearIssues = res.issues;
    hasAny = true;
  }
  if (b.remove_linear_issues !== undefined) {
    const res = normalizeLinearIssues(b.remove_linear_issues);
    if (res.error) return res;
    patch.removeLinearIssues = res.issues;
    hasAny = true;
  }
  const rawNote = b.progress_note !== undefined ? b.progress_note : b.note;
  if (rawNote !== undefined) {
    const res = normalizeProgressNote(rawNote);
    if (res.error) return res;
    patch.note = res.note;
    hasAny = true;
  }
  if (b.status !== undefined) {
    if (!TASK_STATUSES.includes(b.status)) return { error: 'invalid_status' };
    patch.status = b.status;
    hasAny = true;
  }
  if (b.reason !== undefined && b.reason !== null) {
    if (typeof b.reason !== 'string') return { error: 'invalid_reason' };
    patch.reason = b.reason;
  }
  if (!hasAny) return { error: 'empty_update' };
  return { patch };
}

/** True when an action_item claim came from an internal team meeting. */
export function isInternalTask(row) {
  const p = String(row?.property ?? '');
  const v = row?.value ?? {};
  return p.startsWith('action_item.internal_') || v.internal_meeting === true || v.source_type === 'internal_meeting';
}

/**
 * Whether this request may read or mutate one task claim (GET-1943).
 * Enforces closed-book visibility, teammates' personal hidden records, and internal-meeting owner scoping.
 */
export function canAccessTaskRow(row, { viewerUserId = null, viewerScope = 'member', book = null, hidden = new Set(), seats = new Map(), inBookFn }) {
  if (!row) return false;
  const v = row.value ?? {};
  const ownerId = ownerOfTask(v, seats)?.userId ?? null;
  const isOwner = Boolean(viewerUserId && ownerId && ownerId === viewerUserId);
  const isHidden = Boolean(hidden && hidden.has(row.entity_id));
  if (isHidden && !isOwner) return false;

  if (isInternalTask(row)) {
    if (viewerScope === 'admin') return true;
    if (isOwner) return true;
    const hasNamedOwner = Boolean(v.owner_email || v.owner_name);
    if (hasNamedOwner) return false;
    return inBookFn ? inBookFn(book, row.entity_id) : true;
  }

  return inBookFn ? inBookFn(book, row.entity_id) : true;
}

// ── Values ────────────────────────────────────────────────────────────────────

/**
 * The action_item value for a task made by hand, in the shape every other writer files.
 *
 * Where it came from is stamped now, because now is the only time it is free (GET-400): a manual
 * task says so; one made from an Insights topic carries the topic as its source, with a link back to
 * the topic's page, so the task opens onto the reason it exists.
 */
export function newTaskValue({ title, dueAt = null, dealId = null, source = { kind: 'manual' }, owner = null, createdBy = null, now }) {
  const kind = SOURCE_KINDS.includes(source?.kind) ? source.kind : 'manual';
  const fromTopic = kind !== 'manual' && source?.key;
  return {
    ...emptyTaskProvenance(),
    title,
    owner_kind: 'user',
    status: 'open',
    due_at: dueAt ?? null,
    // Typed by a person as a date, never a phrase: nothing for a reader to re-resolve.
    due_phrase: null,
    quote: null,
    stated_by: null,
    source_type: kind,
    source_id: source?.key ?? null,
    source_title: source?.title ?? null,
    source_url: fromTopic ? `/insights/${encodeURIComponent(source.key)}` : null,
    occurred_at: now,
    deal_id: dealId ?? null,
    deal_link: dealId ? 'filed' : null,
    owner_email: owner?.email ?? null,
    owner_name: owner?.name ?? null,
    created_by: createdBy ?? null,
  };
}

/** How long after the conversation a promise with no date is taken to be due. */
export const ESTIMATED_DUE_DAYS = 7;

/**
 * A task's due day as the lists show it (GET-1174). A date someone said or set wins. A promise with
 * no date is taken to be due a week after the conversation it was made in, marked as estimated, so
 * a months-old promise reads as overdue instead of sitting undated forever. Done tasks keep what
 * they had. Returns { due_at, due_estimated }. Pure.
 */
export function dueOf(v, recordedAt = null) {
  if (v?.due_at || v?.status === 'done' || v?.status === 'dismissed') return { due_at: v?.due_at || null, due_estimated: false };
  const said = Date.parse(v?.occurred_at || recordedAt || '');
  if (!Number.isFinite(said)) return { due_at: null, due_estimated: false };
  return { due_at: new Date(said + ESTIMATED_DUE_DAYS * 86_400_000).toISOString().slice(0, 10), due_estimated: true };
}

/**
 * A rescheduled task: everything it already says, with the new date. `due_phrase` goes, because the
 * words said on the call no longer describe the date. `due_set_by` marks the date as a person's
 * choice, which a later re-read of the call can respect.
 */
export function snoozedValue(prev, dueAt, now) {
  return { ...(prev ?? {}), due_at: dueAt ?? null, due_phrase: null, due_set_by: 'user', due_set_at: now };
}

// ── Closing the loop ──────────────────────────────────────────────────────────

const str = (v) => (typeof v === 'string' && v.trim() ? v.trim() : null);

/**
 * Who tells an account its fix is live. A customer is Customer Success's to tell, so the CS owner
 * the CRM names (entity_list_rows.cs.owner_*); anyone else is the account owner, the AE. The two
 * are different people on most accounts and are never merged: a customer with no CS owner recorded
 * goes to its AE, not to a guess.
 *
 * `row` is an entity_list_rows account row. A customer is the CRM's own word (`cs.status`); with no
 * health bag at all, a won deal is the only fact there is.
 */
export function loopOwner(row) {
  if (!row) return null;
  const cs = row.cs && typeof row.cs === 'object' ? row.cs : null;
  const customer = cs?.status ? cs.status === 'client' : Number(row.won_deals ?? 0) > 0;
  const csName = str(cs?.owner_name), csEmail = str(cs?.owner_email);
  if (customer && (csName || csEmail)) return { name: csName, email: csEmail ? csEmail.toLowerCase() : null, role: 'cs' };
  const name = str(row.owner_name), email = str(row.owner_email);
  if (name || email) return { name, email: email ? email.toLowerCase() : null, role: 'ae' };
  return null;
}

export function closeLoopTitle(account, topic) {
  const t = str(topic);
  return t ? `Tell ${account} the ${t} fix is live` : `Tell ${account} the fix is live`;
}

/** Today as YYYY-MM-DD in a time zone (the workspace's), falling back to UTC. */
export function todayIn(timeZone, now = new Date()) {
  try {
    const parts = new Intl.DateTimeFormat('en-CA', { timeZone: timeZone || 'UTC', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(now);
    const get = (t) => parts.find((p) => p.type === t)?.value;
    const d = `${get('year')}-${get('month')}-${get('day')}`;
    if (isDay(d)) return d;
  } catch { /* an unknown zone reads as UTC */ }
  return now.toISOString().slice(0, 10);
}

/** `n` working days after `day` (Monday to Friday). Friday + 3 is Wednesday; Saturday + 3 is Wednesday. */
export function addBusinessDays(day, n) {
  const [y, m, d] = day.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1, d));
  let left = Math.max(0, Math.floor(n));
  while (left > 0) {
    t.setUTCDate(t.getUTCDate() + 1);
    const wd = t.getUTCDay();
    if (wd !== 0 && wd !== 6) left--;
  }
  return t.toISOString().slice(0, 10);
}

// ── I/O ───────────────────────────────────────────────────────────────────────

/** The live claim behind one task id, or null. */
export async function readTaskClaim(supabase, workspaceId, entityId, property) {
  const { data, error } = await supabase.from('claims')
    .select('id, value, computed_at')
    .eq('workspace_id', workspaceId).eq('entity_id', entityId).eq('property', property)
    .is('invalid_at', null).maybeSingle();
  if (error) throw error;
  return data ?? null;
}

// The queue clean-up after our own writes lives in core with the rest of the claim queue.
export const settleTargets = settleClaimTargets;

/**
 * The one writer for new tasks: POST /api/tasks files one through it, "Close the loop" files one
 * per account. `plans` are `{ entityId, property, value, externalId }`.
 *
 * A plan whose external id is already recorded is not written again and comes back `created: false`
 * (a second "Close the loop", a retried create). Then the claims are settled, best-effort: the
 * observation is the write, and if the settle fails the engine still derives the claim within a
 * minute.
 */
export async function fileTasks(supabase, workspaceId, plans, { at = new Date().toISOString() } = {}) {
  if (!plans.length) return { results: [], settled: true };
  const existing = new Set();
  const ext = [...new Set(plans.map((p) => p.externalId).filter(Boolean))];
  for (let i = 0; i < ext.length; i += 200) {
    const { data, error } = await supabase.from('observations').select('external_id')
      .eq('workspace_id', workspaceId).eq('source', TASK_SOURCE).in('external_id', ext.slice(i, i + 200));
    if (error) throw new Error(`task dedup read failed: ${error.message}`);
    for (const r of data ?? []) existing.add(r.external_id);
  }
  const fresh = plans.filter((p) => !existing.has(p.externalId));
  const rows = fresh.map((p) => ({
    workspaceId, entityId: p.entityId, kind: 'state', property: p.property, value: p.value,
    source: TASK_SOURCE, method: 'manual', externalId: p.externalId, observedAt: at,
  }));
  if (rows.length === 1) await recordObservation(supabase, rows[0]);
  else if (rows.length) await recordObservations(supabase, rows);
  let settled = true;
  if (fresh.length) {
    await settleTargets(supabase, workspaceId, fresh.map((p) => ({ entityId: p.entityId, property: p.property })))
      .catch((e) => { settled = false; console.warn('[tasks] settle after create failed:', e.message); });
  }
  return { results: plans.map((p) => ({ ...p, created: !existing.has(p.externalId) })), settled };
}

/**
 * Reschedule one task: a new observation of the SAME property carrying the claim's whole current
 * value with the new date, so nothing else on the task (its status, its closure, its provenance)
 * is lost. Returns the value written, or null when there is no such task.
 */
export async function snoozeTask(supabase, workspaceId, { entityId, property, dueAt }) {
  const row = await readTaskClaim(supabase, workspaceId, entityId, property);
  if (!row) return null;
  const at = new Date().toISOString();
  const value = snoozedValue(row.value, dueAt, at);
  await recordObservation(supabase, {
    workspaceId, entityId, kind: 'state', property, value,
    source: TASK_SOURCE, method: 'manual', observedAt: at,
  });
  let settled = true;
  await settleTargets(supabase, workspaceId, [{ entityId, property }])
    .catch((e) => { settled = false; console.warn('[tasks] settle after snooze failed:', e.message); });
  return { value, settled };
}

/** entity_list_rows account rows for a set of ids: name, the AE, won deals and the CRM health bag. */
export async function accountRows(supabase, workspaceId, ids) {
  const out = new Map();
  const uniq = [...new Set((ids ?? []).filter(Boolean))];
  let cols = 'entity_id, name, owner_name, owner_email, won_deals, cs';
  for (let i = 0; i < uniq.length; i += 100) {
    let { data, error } = await supabase.from('entity_list_rows').select(cols)
      .eq('workspace_id', workspaceId).eq('kind', 'account').in('entity_id', uniq.slice(i, i + 100));
    // A database without the health column yet: the AE is still known.
    if (error && /\bcs\b.*does not exist|column .*cs/i.test(String(error.message))) {
      cols = 'entity_id, name, owner_name, owner_email, won_deals';
      ({ data, error } = await supabase.from('entity_list_rows').select(cols)
        .eq('workspace_id', workspaceId).eq('kind', 'account').in('entity_id', uniq.slice(i, i + 100)));
    }
    if (error) throw error;
    for (const r of data ?? []) out.set(r.entity_id, r);
  }
  return out;
}

/** A workspace member's name and address, or null when the id is not a member here. */
export async function memberOf(supabase, workspaceId, userId) {
  if (!isUuid(userId)) return null;
  const { data: m } = await supabase.from('workspace_members').select('user_id')
    .eq('workspace_id', workspaceId).eq('user_id', userId).maybeSingle();
  if (!m) return null;
  const { data: u } = await supabase.from('users').select('id, name, email').eq('id', userId).maybeSingle();
  return { id: userId, name: u?.name ?? (u?.email ? String(u.email).split('@')[0] : null), email: u?.email ? String(u.email).toLowerCase() : null };
}
