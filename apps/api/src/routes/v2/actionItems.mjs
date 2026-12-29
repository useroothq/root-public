import { requestHidden, requestViewer, openableIds } from '../../lib/visibility.mjs';
import { Router } from 'express';
import { getSupabaseClient, isoDateIn, shiftIsoDate, getWorkspaceTimezone, filterDerivedForViewer, derivedViewerForContext, readContextFromReq,
  parseTaskId, taskIdOf, readTaskClaims, applyBulkStatus, TASK_STATUSES, hubspotTaskIdOf, syncTaskStatusToHubspot, seatsByEmail,
  parseLinearIssueKey, linearIssuesOf, progressNoteOf, applyTaskProgress, taskEvidenceForViewer } from '@useroothq/core';
import { parseTaskProgressPatch, isInternalTask, canAccessTaskRow } from '../../lib/taskActions.mjs';

// GET /v2/action-items — the agent's read path for commitments extracted from
// meetings/emails. Action items live as `action_item.*` state claims on the
// account entity (written by the worker), so this just reads + filters them.
//   owner=me|prospect|all   (default me — the founder's own commitments)
//   status=open|done|all    (default open)
//   focus=<email|entity_id> (optional — scope to one account)
//   due=today|week|all      (default all; today/week filter items that have a due_at)
// Every item carries `task_id` (`<entity_id>:<property>`), the id POST /status closes it by.
//
// POST /v2/action-items/status { ids: [task_id, …], status: 'done' | 'open', reason? } — close or
// reopen tasks (GET-830). The same edit as ticking them on the Tasks page. A read-only key is
// refused by verifyApiKey (a non-GET outside its read list).
export const actionItemsV2Router = Router();

const STATUS_MAX = 100;

const DAY = 86_400_000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

actionItemsV2Router.get('/', async (req, res) => {
  try {
    const supabase = getSupabaseClient();
    const workspaceId = req.workspaceId;
    const owner  = (req.query.owner  || 'me').toString();
    const status = (req.query.status || 'open').toString();
    const due    = (req.query.due    || 'all').toString();
    const scope  = (req.query.scope  || 'all').toString();
    const linearIssueRaw = req.query.linear_issue ? req.query.linear_issue.toString().trim() : null;
    const linearIssue = linearIssueRaw ? parseLinearIssueKey(linearIssueRaw) : null;
    if (linearIssueRaw && !linearIssue) return res.status(400).json({ error: 'invalid_linear_issue' });
    const focus  = req.query.focus ? req.query.focus.toString().trim() : null;
    const limit  = Math.min(parseInt(req.query.limit, 10) || 200, 500);

    // Optional account scope: resolve focus (entity id or email) → entity_id.
    let focusEntityId = null;
    if (focus) {
      if (UUID.test(focus)) {
        focusEntityId = focus;
      } else {
        const email = focus.toLowerCase();
        const { data: ident } = await supabase.from('entity_identifiers')
          .select('entity_id').eq('workspace_id', workspaceId)
          .eq('kind', 'email').eq('value', email).maybeSingle();
        focusEntityId = ident?.entity_id
          || (await supabase.from('contacts').select('id')
                .eq('workspace_id', workspaceId).eq('email', email).maybeSingle()).data?.id
          || null;
      }
      if (!focusEntityId) return res.json({ items: [], count: 0 });
    }

    // Paginate through claims until we collect `limit + 1` matching rows (or exhaust the workspace)
    // so scope / linear_issue / owner / due filters never produce false negatives (GET-1943).
    const PAGE = 500;
    const MAX_SCAN = 5000;
    const now = Date.now();
    const [hidden, viewer, horizon] = await Promise.all([
      requestHidden(supabase, workspaceId, req),
      derivedViewerForContext(supabase, readContextFromReq(req)),
      due === 'today' || due === 'week'
        ? getWorkspaceTimezone(supabase, workspaceId)
            .catch(() => undefined)
            .then((tz) => {
              const today = isoDateIn(new Date(now), tz);
              return today ? (due === 'today' ? today : shiftIsoDate(today, 7)) : null;
            })
        : Promise.resolve(null),
    ]);
    const viewerUserId = requestViewer(req);
    const viewerScope = req.viewerScope ?? 'member';
    const asDate = (v) => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}/.test(v) ? v.slice(0, 10) : null);

    let items = [];
    let hitScanCap = false;
    for (let from = 0; from < MAX_SCAN && items.length <= limit; from += PAGE) {
      let q = supabase.from('claims')
        .select('id, entity_id, property, value, computed_at, supporting_observation_ids')
        .eq('workspace_id', workspaceId)
        .like('property', 'action_item.%')
        .is('invalid_at', null)
        .order('computed_at', { ascending: false })
        .order('id', { ascending: false });
      if (focusEntityId) q = q.eq('entity_id', focusEntityId);
      if (status === 'done') q = q.eq('value->>status', 'done');
      else if (status === 'open') q = q.or('value->>status.is.null,value->>status.eq.open');
      const { data: pageRows, error } = await (typeof q.range === 'function' ? q.range(from, from + PAGE - 1) : q.limit(PAGE));
      if (error) throw error;
      const batch = pageRows || [];
      if (!batch.length) break;

      const [openable, seats] = await Promise.all([
        openableIds(supabase, workspaceId, req, batch.map((r) => r.entity_id)),
        seatsByEmail(supabase, workspaceId, batch.map((r) => r.value?.owner_email)).catch(() => new Map()),
      ]);
      const scopedRows = batch.filter((r) => canAccessTaskRow(r, {
        viewerUserId, viewerScope, book: openable, hidden, seats, inBookFn: (set, id) => set.has(id),
      }));
      const visibleRows = await filterDerivedForViewer(supabase, workspaceId, scopedRows, viewer);

      for (const r of visibleRows) {
        const v = r.value || {};
        if (!v.title) continue;
        const ownerKind = v.owner_kind || 'user';
        if (owner !== 'all' && ownerKind !== (owner === 'me' ? 'user' : owner)) continue;
        const rowStatus = v.status || 'open';
        if (status !== 'all' && rowStatus !== status) continue;
        const internal = isInternalTask(r);
        if (scope === 'internal' && !internal) continue;
        if (scope === 'external' && internal) continue;
        const linearIssues = linearIssuesOf(v);
        if (linearIssue && !linearIssues.includes(linearIssue)) continue;
        if (horizon) {
          const d = asDate(v.due_at);
          if (!d || d > horizon) continue;
        }
        const closedOn = rowStatus === 'done'
          ? taskEvidenceForViewer(
              v.completed_evidence && typeof v.completed_evidence === 'object' ? v.completed_evidence : null,
              v.completed_reason || null,
              viewer,
            )
          : null;
        items.push({
          id:          r.property,
          task_id:     taskIdOf(r.entity_id, r.property),
          entity_id:   r.entity_id,
          title:       v.title || null,
          owner_kind:  ownerKind,
          owner_name:  v.owner_name || null,
          status:      rowStatus,
          due_at:      v.due_at || null,
          due_phrase:  v.due_phrase || null,
          source_type: v.source_type || null,
          source_id:   v.source_id || null,
          source_title: typeof v.source_title === 'string' && v.source_title.trim() ? v.source_title.trim() : null,
          source_url:  typeof v.source_url === 'string' && v.source_url.trim() ? v.source_url.trim() : null,
          internal,
          linear_issues: linearIssues,
          progress_note: progressNoteOf(v),
          progress_updated_at: v.progress_updated_at || null,
          recorded_at: r.computed_at,
          ...(rowStatus === 'done' ? { completed_at: v.completed_at || null, completed_reason: closedOn?.reason ?? null } : {}),
        });
        if (items.length > limit) break;
      }
      if (batch.length < PAGE || typeof q.range !== 'function') break;
      if (from + PAGE >= MAX_SCAN && items.length <= limit) hitScanCap = true;
    }

    const ids = [...new Set(items.map(i => i.entity_id).filter(Boolean))];
    if (ids.length) {
      const { data: contacts } = await supabase.from('contacts')
        .select('id, first_name, last_name, email, company').in('id', ids);
      const byId = new Map((contacts || []).map(c => [c.id, c]));
      for (const i of items) {
        const c = byId.get(i.entity_id);
        i.account       = c ? ([c.first_name, c.last_name].filter(Boolean).join(' ') || c.email) : null;
        i.account_email = c?.email || null;
        i.company       = c?.company || null;
      }
    }
    items.sort((a, b) => new Date(b.recorded_at).getTime() - new Date(a.recorded_at).getTime());
    const truncated = items.length > limit || hitScanCap;
    if (items.length > limit) items = items.slice(0, limit);
    return res.json({ items, count: items.length, truncated });
  } catch (err) {
    console.error('[GET /v2/action-items]', err);
    return res.status(500).json({ error: 'internal_error' });
  }
});

actionItemsV2Router.post('/status', async (req, res) => {
  try {
    const supabase = getSupabaseClient();
    const workspaceId = req.workspaceId;
    const { ids, status, reason } = req.body || {};
    if (!TASK_STATUSES.includes(status)) return res.status(400).json({ error: 'invalid_status', detail: "status must be 'done' or 'open'" });
    if (!Array.isArray(ids) || !ids.length) return res.status(400).json({ error: 'ids_required', detail: 'Pass the task_id of each task (from GET /v2/action-items or /v2/attention).' });
    const unique = [...new Set(ids.map((x) => (typeof x === 'string' ? x.trim() : '')))];
    if (unique.length > STATUS_MAX) return res.status(400).json({ error: 'too_many_ids', max: STATUS_MAX });
    const asked = unique.map((id) => ({ id, parsed: parseTaskId(id) }));

    // Only tasks that exist and are within the caller's book/scope can be closed (GET-985, GET-1943).
    const rows = await readTaskClaims(supabase, workspaceId, asked.filter((a) => a.parsed).map((a) => a.parsed),
      'id, entity_id, property, value, supporting_observation_ids');
    const [openable, hidden, seats] = await Promise.all([
      openableIds(supabase, workspaceId, req, rows.map((r) => r.entity_id)),
      requestHidden(supabase, workspaceId, req),
      seatsByEmail(supabase, workspaceId, rows.map((r) => r.value?.owner_email)).catch(() => new Map()),
    ]);
    const allowedRows = rows.filter((r) => canAccessTaskRow(r, {
      viewerUserId: requestViewer(req),
      viewerScope: req.viewerScope ?? 'member',
      book: openable, hidden, seats, inBookFn: (set, id) => set.has(id),
    }));
    const visible = await filterDerivedForViewer(supabase, workspaceId, allowedRows,
      await derivedViewerForContext(supabase, readContextFromReq(req)));

    const results = await applyBulkStatus(supabase, workspaceId, asked, status, {
      // The write starts from the stored rows, never the viewer's copy: that copy has the quote
      // stripped, and writing it back would erase the owner's quote for good (GET-985).
      claimRows: allowedRows,
      reason: typeof reason === 'string' ? reason : null,
      // A task Root created in HubSpot follows its close there, as from the Tasks page. Never fatal.
      onWritten: async ({ entityId, property, prev }) => {
        if ((prev.status ?? 'open') === status) return;
        const hubspotTaskId = await hubspotTaskIdOf(supabase, workspaceId, entityId, property, prev);
        if (hubspotTaskId) await syncTaskStatusToHubspot({ supabase, workspaceId, hubspotTaskId, done: status === 'done' });
      },
    });
    const titleOf = new Map(visible.map((r) => [taskIdOf(r.entity_id, r.property), r.value?.title ?? null]));
    const out = results.map((r) => (r.ok ? { ...r, title: titleOf.get(r.id) ?? null } : r));
    const ok = out.filter((r) => r.ok).length;
    return res.json({ status, results: out, counts: { ok, failed: out.length - ok } });
  } catch (err) {
    console.error('[POST /v2/action-items/status]', err);
    return res.status(500).json({ error: 'internal_error' });
  }
});

// POST /v2/action-items/progress — link Linear issues, update progress note, and/or close/reopen
// one commitment by task_id (GET-1943). Used by the MCP `tasks` tool (`action: 'update'`).
actionItemsV2Router.post('/progress', async (req, res) => {
  try {
    const supabase = getSupabaseClient();
    const workspaceId = req.workspaceId;
    const rawId = typeof req.body?.id === 'string' ? req.body.id.trim() : '';
    const parsedId = parseTaskId(rawId);
    if (!parsedId) return res.status(400).json({ error: 'invalid_id', detail: "Pass `id` as '<entity_id>:action_item.…'" });
    const parsed = parseTaskProgressPatch(req.body);
    if (parsed.error) return res.status(400).json(parsed);

    const rows = await readTaskClaims(supabase, workspaceId, [parsedId],
      'id, entity_id, property, value, supporting_observation_ids');
    const row = rows.find((r) => r.entity_id === parsedId.entityId && r.property === parsedId.property);
    if (!row) return res.status(404).json({ error: 'not_found' });

    const [openable, hidden, seats] = await Promise.all([
      openableIds(supabase, workspaceId, req, [row.entity_id]),
      requestHidden(supabase, workspaceId, req),
      seatsByEmail(supabase, workspaceId, [row.value?.owner_email]).catch(() => new Map()),
    ]);
    if (!canAccessTaskRow(row, {
      viewerUserId: requestViewer(req),
      viewerScope: req.viewerScope ?? 'member',
      book: openable, hidden, seats, inBookFn: (set, id) => set.has(id),
    })) {
      return res.status(404).json({ error: 'not_found' });
    }

    const out = await applyTaskProgress(supabase, workspaceId, row, parsed.patch, {
      onWritten: async ({ entityId, property, prev, value }) => {
        if ((prev.status ?? 'open') === (value.status ?? 'open')) return;
        const hubspotTaskId = await hubspotTaskIdOf(supabase, workspaceId, entityId, property, prev);
        if (hubspotTaskId) await syncTaskStatusToHubspot({ supabase, workspaceId, hubspotTaskId, done: value.status === 'done' });
      },
    });
    if (!out.ok) {
      const code = out.error === 'too_many_linear_issues' ? 400 : out.error === 'not_found' ? 404 : out.error === 'conflict' ? 409 : 500;
      return res.status(code).json({ error: out.error, ...(out.max ? { max: out.max } : {}) });
    }
    const viewer = await derivedViewerForContext(supabase, readContextFromReq(req));
    const closedOn = taskEvidenceForViewer(
      out.value.completed_evidence && typeof out.value.completed_evidence === 'object' ? out.value.completed_evidence : null,
      out.value.completed_reason || null,
      viewer,
    );
    return res.json({
      ok: true,
      id: out.id,
      title: out.value.title || null,
      status: out.value.status || 'open',
      linear_issues: linearIssuesOf(out.value),
      progress_note: progressNoteOf(out.value),
      progress_updated_at: out.value.progress_updated_at || null,
      completed_at: out.value.completed_at || null,
      completed_reason: closedOn.reason,
    });
  } catch (err) {
    console.error('[POST /v2/action-items/progress]', err);
    return res.status(500).json({ error: 'internal_error' });
  }
});
