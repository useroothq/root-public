// What a workflow may read (visibility audit G9, G10; 2026-11-17).
//
// A workflow used to read memory as the system: every fact, personal ones included, and the bodies of
// every owner's emails on an account. Then a shared workflow wrote pages and dashboards the whole team
// reads. Now:
//   - a personal workflow reads with its owner's access: what they would see in the app;
//   - a shared (team) workflow reads as the team: only what every member may read. Its outputs (pages,
//     dashboards, the Win/loss table, the Objection playbook) are therefore built only from that.
// The run's reader is kept for the run in AsyncLocalStorage, so the readers deep inside a run
// (gatherAccount, the memory step, objections) apply it without every call passing it along.
import { AsyncLocalStorage } from 'node:async_hooks';
import { factVisible, rawVisible, teamReadContext } from '../policy/readContext.js';
import { privateHiddenIds } from '../policy/visibility.js';
import { crmPersonalContacts, crmFriendFactVisible } from '../policy/crmPersonal.js';
import { loadMessageViewer, canReadMessage, isPrivateMessageType, TEAM_VIEWER, loadSharedMeetingOwners } from '../privacy/messagePrivacy.mjs';
import { quoteForReader } from '../privacy/memoryVisibility.mjs';

const store = new AsyncLocalStorage();

/** The access a workflow reads with. Pure. */
export function workflowReadContext(automation, workspaceId) {
  if (automation?.visibility === 'personal' && automation.user_id) {
    return { workspaceId, viewerUserId: automation.user_id, viewerScope: 'member', openVisibility: true };
  }
  return teamReadContext(workspaceId);
}

/** Run `fn` reading as this workflow. No automation: the caller's reader, or the system. */
export function asWorkflowReader(automation, workspaceId, fn) {
  if (!automation || !workspaceId) return fn();
  return store.run({ ctx: workflowReadContext(automation, workspaceId), tools: null }, fn);
}

/** The run's reader context, or null when nothing set one (the system). */
export function currentWorkflowContext() {
  return store.getStore()?.ctx ?? null;
}

/**
 * The run's read rules, loaded once per run. null when no reader is set (the system reads everything).
 * -> { ctx, team, hidden, factOk(entityId, metadata), rawOk(row), quote(fact) }
 */
export async function workflowReadRules(supabase, workspaceId) {
  const s = store.getStore();
  if (!s) return null;
  if (s.tools) return s.tools;
  const ctx = s.ctx;
  const team = !!ctx.teamOnly;
  const [hidden, crm, viewer] = await Promise.all([
    privateHiddenIds(supabase, workspaceId, team ? null : ctx.viewerUserId).then(r => r.ids).catch(() => null),
    crmPersonalContacts(supabase, workspaceId),
    // The team reads the business meetings their owners shared (Share meetings, GET-1390), nothing else.
    team ? loadSharedMeetingOwners(supabase, workspaceId).then(o => ({ ...TEAM_VIEWER, emails: new Set(), sharedMeetingOwners: o }))
      : loadMessageViewer(supabase, workspaceId, ctx.viewerUserId),
  ]);
  s.tools = makeRules(ctx, { hidden, crm, viewer });
  return s.tools;
}

/** The rules from what was loaded. A personal-records list that failed to load hides every record. Pure. */
export function makeRules(ctx, { hidden = new Set(), crm = new Set(), viewer = null } = {}) {
  const team = !!ctx.teamOnly;
  const blind = hidden == null;
  return {
    ctx, team,
    /** May the run read this record at all (not a teammate's personal one)? */
    recordOk: (entityId) => !blind && !(entityId && hidden.has(entityId)),
    /** May the run read this fact? Its own flag, its record, a CRM friend's rule. */
    factOk: (entityId, metadata) => !blind && !(entityId && hidden.has(entityId)) && factVisible(metadata, ctx) && crmFriendFactVisible(entityId, metadata, ctx, crm),
    /** May the run read a raw row's words (an email body, a call summary)? */
    rawOk: (row) => {
      if (isPrivateMessageType(row?.property ?? row?.kind)) return canReadMessage(row, viewer);
      if (row?.owner_user_id) return rawVisible(row.owner_user_id, ctx);
      return true;
    },
    /** The quote the run may use from a fact (the quote rule). */
    quote: (fact) => quoteForReader(fact, { viewerUserId: team ? null : ctx.viewerUserId }).quote ?? null,
  };
}
