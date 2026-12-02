// Per-member privacy: the viewer context threaded into read resolvers, and the
// single filter that decides whether a raw row is visible to that viewer.
// See PRIVACY_MODEL.md. This is the one audited chokepoint — every leak-critical
// reader routes its raw rows through `rawVisible`, so the rule lives in one place.

export type ViewerScope = 'admin' | 'member';

/** Who a workspace key reads as (GET-248). Not a person and not a row in users: a viewer on
 *  nothing, so it may read no message, transcript or raw payload, whatever its scope. */
export const NO_CONTENT_VIEWER = '00000000-0000-0000-0000-000000000001';

export interface ReadContext {
  /** The workspace being read. */
  workspaceId: string;
  /** The member doing the reading (their users.id), or null for a legacy/
   *  workspace-wide caller that predates per-member identity. */
  viewerUserId: string | null;
  /** 'admin' = owner/admin/legacy key, sees all raw. 'member' = scoped to own. */
  viewerScope: ViewerScope;
  /** Open workspace: every member reads every account + its CLAIMS. Root holds only
   *  structured claims (raw lives in the operator's git), so claims are safe for the
   *  whole team. Default OPEN — only an explicit closed workspace narrows a member to
   *  their own book. Ownership is still tracked; open just means everyone can read. */
  openVisibility?: boolean;
  /** Read as the whole team: only what every member may read. Aggregates (summaries, coaching,
   *  graph labels) are shown to everyone, so they are built from team-readable material (GET-253). */
  teamOnly?: boolean;
}

/** Read as the whole team (GET-253): for a job whose OUTPUT every member sees — a summary, a
 *  score's reasons, a coaching note. Honoured by listNotes, listAccountNotes, getClaims,
 *  searchClaims and listActivities; it names no member, so anything else reads it as system. */
export function teamReadContext(workspaceId: string): ReadContext {
  return { workspaceId, viewerUserId: null, viewerScope: 'admin', teamOnly: true };
}

/** Build a ReadContext from the fields the auth middleware sets on the request. The middleware
 *  reads the workspace's dial, so a request that never passed it reads as closed (GET-1060). */
export function readContextFromReq(req: {
  workspaceId?: string;
  memberUserId?: string | null;
  noContent?: boolean;
  viewerScope?: string;
  openVisibility?: boolean;
}): ReadContext {
  return {
    workspaceId: req.workspaceId ?? '',
    viewerUserId: req.noContent ? NO_CONTENT_VIEWER : req.memberUserId ?? null,
    viewerScope: req.viewerScope === 'admin' ? 'admin' : 'member',
    openVisibility: req.openVisibility === true,
  };
}

/** An admin-scoped context (sees all raw). For system/worker callers that are not
 *  acting as a specific member (ingestion, scoring, cron) — they are not a
 *  privacy boundary and must see everything to do their job. The only way to read
 *  as the system: a reader handed no context sees no private row (GET-1060). */
export function systemReadContext(workspaceId: string): ReadContext {
  return { workspaceId, viewerUserId: null, viewerScope: 'admin' };
}

/** Should this reader's raw rows be cut down by owner? Every member, and a workspace key, whose
 *  admin scope is for config and accounts and says nothing about raw content (GET-248). */
export function ownerScoped(ctx?: ReadContext): boolean {
  // A named reader of any role (GET-1143): an owner or admin reads their own raw, not a teammate's.
  return !!ctx && (!!ctx.viewerUserId || ctx.viewerScope === 'member' || !!ctx.teamOnly);
}

/**
 * Whether a raw row (an observation or a document carrying an owner_user_id) is
 * visible to the viewer.
 *
 * - the system (no reader named, admin scope): everything.
 * - null owner: a system/derived/shared row (enrichment, a non-channel event, an
 *   un-attributed legacy row) — not a private conversation, so shared.
 * - otherwise: only if the viewer owns it, whatever their role (GET-1143).
 *
 * - team (teamOnly): only unowned rows, plus the named reader's own. What it builds is shown to
 *   everyone, so a rep's private document stays out of it.
 *
 * No ReadContext means nobody is named, so nothing is visible here. A system caller says so with
 * systemReadContext (GET-1060). This is the rule for readers that call it: listActivities and
 * hybridSearch with no context skip it and still read as the system.
 */
export function rawVisible(ownerUserId: string | null | undefined, ctx?: ReadContext): boolean {
  if (!ctx || ctx.viewerUserId === NO_CONTENT_VIEWER) return false;
  if (ownerUserId == null) return true;
  if (ctx.teamOnly) return ownerUserId === ctx.viewerUserId;
  // Personal is private (GET-1143): a row someone owns is theirs, whatever the reader's role or the
  // workspace's dial. Only the system — no reader named, admin scope — reads every owner's rows.
  if (!ctx.viewerUserId) return ctx.viewerScope === 'admin';
  return ownerUserId === ctx.viewerUserId;
}

/**
 * Whether a viewer may see an extracted FACT (GET-1174). A fact marked `visibility: 'personal'` (it
 * came from a call that was not about a sale: a friend, family, the team) is its owner's alone, as
 * their raw rows are (rawVisible): never a teammate's, never an admin's, never a team read. Every
 * other fact is shared as before. No context is the system reading, which sees every fact.
 */
export function factVisible(metadata: { visibility?: unknown; owner_user_id?: unknown } | null | undefined, ctx?: ReadContext): boolean {
  if (metadata?.visibility !== 'personal' || !ctx) return true;
  const owner = typeof metadata.owner_user_id === 'string' ? metadata.owner_user_id : null;
  return rawVisible(owner, ctx);
}

/**
 * The single rule for whether a viewer may see a CLAIM — the claim-level twin of `rawVisible`.
 * A claim is a DERIVED fact about an entity, so its visibility is the account dial PLUS the
 * Phase-4 promotion:
 *
 *   - admin: every claim. No ctx: none.
 *   - member: a claim for an entity in their visible set, OR a claim an admin has explicitly
 *     promoted (`derived_visibility === 'shared'`) — the one way a fact crosses the account gate.
 *
 * FAIL-CLOSED: a member with an UNKNOWN visible set (null) sees ONLY promoted claims, never a
 * whole-workspace fallback — a misconfigured caller under-shares, it never leaks. Callers pass the
 * viewer's visible entity ids (computed once via memberVisibleAccounts) so this stays a pure,
 * synchronous filter with no DB access of its own — route every member-facing claim read through it.
 */
export function claimVisible(
  claim: { entity_id: string; derived_visibility?: string | null },
  ctx: ReadContext | undefined,
  visibleEntityIds: Set<string> | null,
): boolean {
  if (!ctx) return false;
  if (ctx.viewerScope === 'admin' || ctx.openVisibility) return true;
  if (claim.derived_visibility === 'shared') return true;
  return visibleEntityIds != null && visibleEntityIds.has(claim.entity_id);
}

/** Filter a list of claims to those the viewer may see. See `claimVisible`. */
export function filterClaimsForViewer<T extends { entity_id: string; derived_visibility?: string | null }>(
  claims: T[],
  ctx: ReadContext | undefined,
  visibleEntityIds: Set<string> | null,
): T[] {
  if (ctx && (ctx.viewerScope === 'admin' || ctx.openVisibility)) return claims;
  return claims.filter((c) => claimVisible(c, ctx, visibleEntityIds));
}
