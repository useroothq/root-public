// Closing a task, or reopening it: the one edit every surface makes (GET-830).
//
// A task is an action_item.* claim. Its status changes in place, field for field the same whether a
// person ticks it on the Tasks page (PATCH /api/tasks, POST /api/tasks/bulk) or an agent closes it
// through the API (POST /v2/action-items/status, the MCP `tasks` tool). It lived in the Cloud task
// routes, which left the public API able to READ tasks and not close one, so an agent told "that's
// done" had no move but to write a note saying so while the task stayed open in every worklist.
//
// The pure halves are exported for tests; applyBulkStatus takes the client.

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ACTION_PREFIX = 'action_item.';

export const TASK_STATUSES = ['open', 'done'];
export const MAX_LINEAR_ISSUES = 20;
export const MAX_PROGRESS_NOTE_CHARS = 1000;

const LINEAR_KEY_RE = /^([A-Z][A-Z0-9]{1,9}-\d{1,7})$/i;
const LINEAR_URL_RE = /^https?:\/\/linear\.app\/(?:[a-z0-9_-]+\/)?issue\/([A-Z][A-Z0-9]{1,9}-\d{1,7})(?:\/[^?#]*)?(?:[?#].*)?$/i;

/** Parse a Linear issue key ('GET-1942') or Linear issue URL into its canonical uppercase key, or null. */
export function parseLinearIssueKey(raw) {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 300) return null;
  const direct = LINEAR_KEY_RE.exec(trimmed);
  if (direct) return direct[1].toUpperCase();
  const url = LINEAR_URL_RE.exec(trimmed);
  if (url) return url[1].toUpperCase();
  return null;
}

/** Validate and normalize a list of Linear issue keys/URLs. Deduplicates preserving order. */
export function normalizeLinearIssues(input) {
  if (!Array.isArray(input)) return { error: 'invalid_linear_issues' };
  const issues = [];
  const seen = new Set();
  for (const item of input) {
    const key = parseLinearIssueKey(item);
    if (!key) return { error: 'invalid_linear_issue', invalid: String(item ?? '') };
    if (seen.has(key)) continue;
    seen.add(key);
    issues.push(key);
    if (issues.length > MAX_LINEAR_ISSUES) return { error: 'too_many_linear_issues', max: MAX_LINEAR_ISSUES };
  }
  return { issues };
}

/** Validate and normalize a commitment progress note. Empty/null clears the note. */
export function normalizeProgressNote(input) {
  if (input === null) return { note: null };
  if (typeof input !== 'string') return { error: 'invalid_progress_note' };
  const cleaned = input.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').trim();
  if (!cleaned) return { note: null };
  return { note: cleaned.slice(0, MAX_PROGRESS_NOTE_CHARS) };
}

/** Safe reader for stored linear_issues on a claim value. */
export function linearIssuesOf(value) {
  const raw = value?.linear_issues;
  if (!Array.isArray(raw)) return [];
  const out = [];
  const seen = new Set();
  for (const item of raw) {
    const key = parseLinearIssueKey(item);
    if (key && !seen.has(key)) {
      seen.add(key);
      out.push(key);
      if (out.length >= MAX_LINEAR_ISSUES) break;
    }
  }
  return out;
}

/** Safe reader for stored progress_note on a claim value. */
export function progressNoteOf(value) {
  const n = value?.progress_note;
  return typeof n === 'string' && n.trim() ? n.trim() : null;
}

/**
 * Plan the next claim value after updating linked Linear issues, a progress note, and/or status (GET-1943).
 * Applies removals before additions so replacing one link at capacity succeeds, and explicitly rejects
 * overflow above MAX_LINEAR_ISSUES rather than silently dropping links.
 * Starts from the stored unredacted claim value so quotes and provenance are never lost.
 */
export function planTaskProgress(prev, patch, now) {
  const base = patch?.status && TASK_STATUSES.includes(patch.status)
    ? statusValue(prev, patch.status, now, { reason: patch.reason ?? null })
    : { ...(prev ?? {}) };
  let issues = patch?.linearIssues !== undefined ? [...patch.linearIssues] : linearIssuesOf(base);
  let touchedProgress = patch?.linearIssues !== undefined;

  // Apply removals before additions so removing one and adding one at MAX_LINEAR_ISSUES succeeds.
  if (Array.isArray(patch?.removeLinearIssues) && patch.removeLinearIssues.length) {
    const drop = new Set(patch.removeLinearIssues);
    issues = issues.filter((k) => !drop.has(k));
    touchedProgress = true;
  }
  if (Array.isArray(patch?.addLinearIssues) && patch.addLinearIssues.length) {
    const seen = new Set(issues);
    for (const k of patch.addLinearIssues) {
      if (seen.has(k)) continue;
      if (issues.length >= MAX_LINEAR_ISSUES) {
        return { error: 'too_many_linear_issues', max: MAX_LINEAR_ISSUES };
      }
      seen.add(k);
      issues.push(k);
    }
    touchedProgress = true;
  }
  if (issues.length > MAX_LINEAR_ISSUES) {
    return { error: 'too_many_linear_issues', max: MAX_LINEAR_ISSUES };
  }

  let nextNote = progressNoteOf(base);
  if (patch?.note !== undefined) {
    nextNote = patch.note;
    touchedProgress = true;
  }

  const prevRev = Number.isInteger(Number(base.progress_rev)) && Number(base.progress_rev) >= 0 ? Number(base.progress_rev) : 0;
  if (!touchedProgress) {
    return { value: { ...base, progress_rev: prevRev + 1 } };
  }
  return {
    value: {
      ...base,
      linear_issues: issues,
      progress_note: nextNote,
      progress_updated_at: now,
      progress_rev: prevRev + 1,
    },
  };
}

/** Convenience wrapper around planTaskProgress that returns the value or throws on capacity overflow. */
export function progressValue(prev, patch, now) {
  const res = planTaskProgress(prev, patch, now);
  if (res.error) {
    const err = new Error(res.error);
    err.code = res.error;
    err.max = res.max;
    throw err;
  }
  return res.value;
}

/**
 * Apply a progress / Linear-link / status update to one live task claim with optimistic concurrency (GET-1943).
 * Guards against superseded claims (`invalid_at IS NULL`) and concurrent status/progress edits via CAS on
 * `value->>status` and `value->>progress_rev`, retrying with fresh live state before returning conflict.
 * `claimRow` MUST be the raw stored claim (not a redacted viewer copy).
 */
export async function applyTaskProgress(
  supabase,
  workspaceId,
  claimRow,
  patch,
  { onWritten = null, now = null, maxRetries = 3 } = {},
) {
  const id = taskIdOf(claimRow.entity_id, claimRow.property);
  let live = claimRow;

  for (let attempt = 0; attempt < maxRetries; attempt++) {
    if (attempt > 0) {
      const { data: fresh, error: readErr } = await supabase
        .from('claims')
        .select('id, entity_id, property, value')
        .eq('workspace_id', workspaceId)
        .eq('entity_id', claimRow.entity_id)
        .eq('property', claimRow.property)
        .is('invalid_at', null)
        .maybeSingle();
      if (readErr) return { ok: false, error: 'read_failed' };
      if (!fresh) return { ok: false, error: 'not_found' };
      live = fresh;
    }

    const prev = live?.value ?? {};
    const ts = now ?? new Date().toISOString();
    const planned = planTaskProgress(prev, patch, ts);
    if (planned.error) return { ok: false, error: planned.error, max: planned.max };

    let q = supabase
      .from('claims')
      .update({ value: planned.value })
      .eq('id', live.id)
      .eq('workspace_id', workspaceId)
      .is('invalid_at', null);

    const prevStatus = typeof prev.status === 'string' ? prev.status : null;
    q = prevStatus === null ? q.is('value->>status', null) : q.eq('value->>status', prevStatus);
    const prevRev = prev.progress_rev == null ? null : String(prev.progress_rev);
    q = prevRev === null ? q.is('value->>progress_rev', null) : q.eq('value->>progress_rev', prevRev);

    const { data: updated, error } = await q.select('id');
    if (error) return { ok: false, error: 'write_failed' };
    if (Array.isArray(updated) && updated.length > 0) {
      if (onWritten) {
        try {
          await onWritten({
            id,
            entityId: live.entity_id,
            property: live.property,
            status: planned.value.status ?? 'open',
            prev,
            value: planned.value,
          });
        } catch (e) {
          console.warn('[tasks] progress hook failed:', id, e?.message ?? e);
        }
      }
      return { ok: true, id, value: planned.value };
    }
  }

  return { ok: false, error: 'conflict' };
}

/** A task's id is `<entityId>:<property>`, the pair that names its claim. Null when it isn't one. */
export function parseTaskId(id) {
  if (typeof id !== 'string') return null;
  const at = id.indexOf(':');
  if (at <= 0) return null;
  const entityId = id.slice(0, at);
  const property = id.slice(at + 1);
  if (!UUID.test(entityId) || !property.startsWith(ACTION_PREFIX) || property.length > 300) return null;
  return { entityId, property };
}

/** The id a task is closed by, from the claim's own two columns. */
export const taskIdOf = (entityId, property) => `${entityId}:${property}`;

/**
 * The claim value after a status change. A close by a person, or by an agent acting for one, is the
 * person's close (`completed_by: 'user'`): the agent works under its key's seat, and the auto-closer
 * treats a hand close as final. `reason` says what made it done when the caller knows.
 */
export function statusValue(prev, status, now, { reason = null } = {}) {
  const p = prev ?? {};
  const why = typeof reason === 'string' && reason.trim() ? reason.replace(/\s+/g, ' ').trim().slice(0, 300) : null;
  return {
    ...p,
    status,
    completed_at: status === 'done' ? now : null,
    completed_reason: status === 'done' ? why ?? 'you marked it done' : null,
    completed_by: status === 'done' ? 'user' : null,
    completed_evidence: status === 'done' ? null : p.completed_evidence ?? null,
    // REOPENING IS A VERDICT ON THE CLOSE (GET-407): only what happens after it may close it again.
    reopened_at: status === 'open' && p.status === 'done' ? now : p.reopened_at ?? null,
    // A person settled it: the "looks done, close?" question is answered either way (GET-904).
    ...(p.suggested_done ? { suggested_done: null } : {}),
  };
}

/**
 * What a bulk status change writes, from the live claims it read. Each asked id gets a result; only
 * the rows that exist become writes. Pure.
 */
export function planBulk(asked, claimRows, status, now, opts = {}) {
  const byKey = new Map((claimRows ?? []).map((r) => [`${r.entity_id}|${r.property}`, r]));
  const writes = [];
  const results = [];
  for (const { id, parsed } of asked) {
    if (!parsed) { results.push({ id, ok: false, error: 'invalid_id' }); continue; }
    const row = byKey.get(`${parsed.entityId}|${parsed.property}`);
    if (!row) { results.push({ id, ok: false, error: 'not_found' }); continue; }
    writes.push({ id, claimId: row.id, prev: row.value ?? {}, value: statusValue(row.value, status, now, opts) });
    results.push({ id, ok: true, status });
  }
  return { writes, results };
}

/** The live action-item claims behind a set of parsed ids, read 50 at a time. */
export async function readTaskClaims(supabase, workspaceId, parsedIds, columns = 'id, entity_id, property, value') {
  const rows = [];
  for (let i = 0; i < parsedIds.length; i += 50) {
    const slice = parsedIds.slice(i, i + 50);
    const { data, error } = await supabase.from('claims').select(columns)
      .eq('workspace_id', workspaceId).is('invalid_at', null)
      .in('entity_id', [...new Set(slice.map((p) => p.entityId))])
      .in('property', [...new Set(slice.map((p) => p.property))]);
    if (error) throw error;
    rows.push(...(data ?? []));
  }
  return rows;
}

/**
 * Set the status of many tasks. `asked` is `[{ id, parsed }]` (parsed from parseTaskId); one result
 * per id. `claimRows`, when given, is the set the caller is allowed to touch (already read and
 * filtered for its viewer); without it the claims are read here. `onWritten` runs after each saved
 * write and is never fatal.
 */
export async function applyBulkStatus(supabase, workspaceId, asked, status, { onWritten = null, reason = null, claimRows = null } = {}) {
  const rows = claimRows ?? await readTaskClaims(supabase, workspaceId, asked.filter((a) => a.parsed).map((a) => a.parsed));
  const { writes, results } = planBulk(asked, rows, status, new Date().toISOString(), { reason });
  const failed = new Set();
  const parsedOf = new Map(asked.map((a) => [a.id, a.parsed]));
  for (let i = 0; i < writes.length; i += 10) {
    await Promise.all(writes.slice(i, i + 10).map(async (w) => {
      const { error } = await supabase.from('claims').update({ value: w.value }).eq('id', w.claimId).eq('workspace_id', workspaceId);
      if (error) { failed.add(w.id); return; }
      if (onWritten) {
        const p = parsedOf.get(w.id);
        try { await onWritten({ id: w.id, entityId: p.entityId, property: p.property, status, prev: w.prev, value: w.value }); }
        catch (e) { console.warn('[tasks] status hook failed:', w.id, e?.message ?? e); }
      }
    }));
  }
  return results.map((r) => (failed.has(r.id) ? { id: r.id, ok: false, error: 'write_failed' } : r));
}
