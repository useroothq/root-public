import type { SupabaseClient } from '@supabase/supabase-js';
import { bookAnchors } from '../db/relationshipOwner.js';
import { getWorkspaceEntityId } from '../db/notes.js';
import { effectiveRole } from './actions.mjs';
import type { Principal } from './principal.js';
import type { ReadContext } from './readContext.js';
import { NO_CONTENT_VIEWER } from './readContext.js';

// Workspace account-visibility policy.
//
// open (default)           : every member reads every account and its CLAIMS. Root never
//                            stores raw data (transcripts/emails live in the operator's
//                            git) — it holds only structured claims (deal stage, objections,
//                            facts), which are safe for the whole team to read. A 5-person
//                            team needs the full pipeline, not just its own 10 accounts.
// open === false (opt-in)  : a member sees only the accounts they own / are in touch with.
//                            Owners and admins (viewerScope 'admin') always see all.
//
// Only an explicit `open_account_visibility = false` closes a workspace. A dial we couldn't read
// answers neither way: see AccessReadFailed. Ownership is still tracked (relationship_owner / owner_user_id) — we
// always know WHO owns an account; open just means everyone can READ it.
//
// `restrict` is the per-request answer: whether THIS caller's account/people reads should be
// narrowed to their own book. True for anyone but an admin in a closed workspace (GET-1060): a
// caller with no viewer has an empty book, not the whole workspace.

/** A read this decision depends on failed. Not "no" and not "nobody": the caller answers 503. */
export class AccessReadFailed extends Error {
  code = 'access_unavailable';
  status = 503;
  constructor(what: string, cause?: { message?: string } | null) {
    super(`${what}: ${cause?.message ?? 'read failed'}`);
  }
}

export type VisibleSet = { unrestricted: true } | { unrestricted: false; ids: Set<string> };

// ── Personal is private (GET-1143) ───────────────────────────────────────────
// A record that is not in the synced CRM and was never shared belongs to the seats whose own data
// brought it in (or who were assigned it). Nobody else reads it: not a teammate, not an admin or
// owner, not an open workspace, not a workspace key. The SQL function private_entity_ids
// (migration 2026_11_03_private_entities.sql) answers which ids a viewer may not see; this is the
// one place that asks it, and every book below subtracts it.

/** Everything except `hidden`. A book that reads the whole workspace but someone's personal records:
 *  `has` answers like any book, but it cannot be listed, because it has no end. Listing it throws
 *  rather than hand back the very ids it is hiding. */
export class ExceptSet extends Set<string> {
  readonly hidden: Set<string>;
  constructor(hidden: Iterable<string>) {
    super();
    this.hidden = new Set(hidden);
  }
  override has(id: string): boolean { return !this.hidden.has(id); }
  override add(): this { throw new Error('ExceptSet: a whole-workspace book takes no additions'); }
  override forEach(): void { throw new Error('ExceptSet: a whole-workspace book cannot be listed'); }
  override values(): SetIterator<string> { throw new Error('ExceptSet: a whole-workspace book cannot be listed'); }
  override keys(): SetIterator<string> { throw new Error('ExceptSet: a whole-workspace book cannot be listed'); }
  override entries(): SetIterator<[string, string]> { throw new Error('ExceptSet: a whole-workspace book cannot be listed'); }
  override [Symbol.iterator](): SetIterator<string> { throw new Error('ExceptSet: a whole-workspace book cannot be listed'); }
}
// No end: any "is it small enough to put in a query" check answers no.
Object.defineProperty(ExceptSet.prototype, 'size', { get() { return Number.MAX_SAFE_INTEGER; } });

export type PrivateIds = { ids: Set<string>; kinds: Map<string, string> };

const PRIVATE_TTL_MS = 15_000;
const privateCache = new Map<string, { at: number; value: PrivateIds }>();

/** Drop what we remember about a workspace's personal records: after a share, an undo, an assign. */
export function forgetPrivateIds(workspaceId?: string): void {
  if (!workspaceId) { privateCache.clear(); return; }
  for (const k of privateCache.keys()) if (k.startsWith(`${workspaceId}|`)) privateCache.delete(k);
}

/**
 * The ids this viewer may not see, because they are someone else's personal records. `viewerUserId`
 * null reads as the team: it owns nothing, so every personal record is in the answer. A failed read
 * throws AccessReadFailed (503): we never guess "nothing is private".
 */
export async function privateHiddenIds(
  supabase: SupabaseClient, workspaceId: string, viewerUserId: string | null | undefined,
): Promise<PrivateIds> {
  const key = `${workspaceId}|${viewerUserId ?? ''}`;
  const hit = privateCache.get(key);
  if (hit && Date.now() - hit.at < PRIVATE_TTL_MS) return hit.value;
  const value: PrivateIds = { ids: new Set(), kinds: new Map() };
  // A hand-built client in a unit test has no rpc; a real one always does.
  if (typeof (supabase as { rpc?: unknown }).rpc !== 'function') return value;
  const PAGE = 1000;
  for (let from = 0; ; from += PAGE) {
    const call = supabase.rpc('private_entity_ids', { p_workspace: workspaceId, p_viewer: viewerUserId ?? null }) as unknown as
      PromiseLike<{ data: unknown; error: { message?: string } | null }> & { range?: (a: number, b: number) => PromiseLike<{ data: unknown; error: { message?: string } | null }> };
    // A stub with no paging answers once.
    const paged = typeof call.range === 'function';
    const { data, error } = await (paged ? call.range!(from, from + PAGE - 1) : call);
    if (error) throw new AccessReadFailed('personal records', error);
    const rows = (Array.isArray(data) ? data : []) as { entity_id: string; kind: string }[];
    for (const r of rows) { value.ids.add(r.entity_id); value.kinds.set(r.entity_id, r.kind); }
    if (!paged || rows.length < PAGE) break;
  }
  privateCache.set(key, { at: Date.now(), value });
  return value;
}

/** A book with someone else's personal records taken out. null (the whole workspace) becomes an
 *  ExceptSet, or stays null when nothing is private; a listed book loses the hidden ids. */
export function withoutPrivate(book: Set<string> | null, hidden: Set<string>): Set<string> | null {
  if (!hidden.size) return book;
  if (book == null) return new ExceptSet(hidden);
  if (book instanceof ExceptSet) return new ExceptSet([...book.hidden, ...hidden]);
  const out = new Set<string>();
  for (const id of book) if (!hidden.has(id)) out.add(id);
  return out;
}

type ScopedRequest = {
  internalUserId?: string | null; memberUserId?: string | null; viewerScope?: string;
  workspaceId?: string; openVisibility?: boolean;
};

/** Is this workspace open? False for a missing row. A failed read throws AccessReadFailed. */
export async function workspaceIsOpen(supabase: SupabaseClient, workspaceId: string): Promise<boolean> {
  const { data, error } = await supabase
    .from('workspaces').select('open_account_visibility').eq('id', workspaceId).maybeSingle();
  if (error) throw new AccessReadFailed('workspace dial', error);
  if (!data) return false;
  return (data as { open_account_visibility: boolean | null }).open_account_visibility !== false;
}

export async function getVisibilityScope(supabase: SupabaseClient, workspaceId: string, req: ScopedRequest) {
  const viewerUserId = req.internalUserId ?? req.memberUserId ?? null;
  // Auth read the dial for this request's workspace already.
  const known = req.workspaceId === workspaceId && typeof req.openVisibility === 'boolean';
  const open = known ? req.openVisibility as boolean : await workspaceIsOpen(supabase, workspaceId);
  if (open) return { open, restrict: false, viewerUserId };
  // The scope auth worked out holds for the request's own workspace only: admin in one workspace is
  // not admin in another (GET-1757). A route that names its workspace after auth, or another one,
  // reads the role there.
  const ownScope = req.workspaceId == null || req.workspaceId === workspaceId;
  let admin = ownScope && req.viewerScope === 'admin';
  if ((!ownScope || req.viewerScope == null) && viewerUserId) {
    const { data, error } = await supabase.from('workspace_members').select('role')
      .eq('workspace_id', workspaceId).eq('user_id', viewerUserId).maybeSingle();
    if (error) throw new AccessReadFailed('seat', error);
    const role = (data as { role?: string } | null)?.role;
    admin = role === 'owner' || role === 'admin';
  }
  return { open, restrict: !admin, viewerUserId };
}

// The accounts a restricted member may see: the people they are in touch with (their
// relationship_owner membership), plus the companies those people belong to, plus the people who
// work at an account they OWN (the CRM owner or a manual assignment, GET-1770). A touch widens up to
// the company, never down to its other people.
export async function memberVisibleAccounts(supabase: SupabaseClient, workspaceId: string, viewerUserId: string | null | undefined) {
  const { inTouch, owned } = await bookAnchors(supabase, workspaceId, viewerUserId);
  const contactIds = new Set(inTouch);
  const companyIds = new Set<string>();
  // A company entity the member is directly attributed to is visible too.
  for (const id of contactIds) companyIds.add(id);
  if (contactIds.size) {
    const ids = [...contactIds];
    for (let i = 0; i < ids.length; i += 200) {
      const { data, error } = await supabase
        .from('contacts').select('company_id')
        .in('id', ids.slice(i, i + 200)).not('company_id', 'is', null);
      if (error) throw new AccessReadFailed('book', error);
      for (const c of (data ?? []) as { company_id: string | null }[]) if (c.company_id) companyIds.add(c.company_id);
    }
  }
  const accounts = [...owned];
  for (let i = 0; i < accounts.length; i += 200) {
    const { data, error } = await supabase
      .from('relationships').select('from_entity_id')
      .eq('workspace_id', workspaceId).eq('type', 'works_at').is('valid_to', null)
      .in('to_entity_id', accounts.slice(i, i + 200));
    if (error) throw new AccessReadFailed('book', error);
    for (const r of (data ?? []) as { from_entity_id: string }[]) contactIds.add(r.from_entity_id);
  }
  return { contactIds, companyIds };
}

// The viewer's visible-account set as ONE resolved value, for callers that must test
// many entities at once (e.g. redacting a whole shared transcript). Computed once so the
// caller doesn't hit entityVisibleToMember per row.
//
// Personal records (GET-1143): whoever reads, someone else's personal records are not in the set.
// `team` reads as nobody (a workspace key): every personal record is out. A null viewer that is not
// the team is the system — a job that is not a privacy boundary — and keeps the old answer.
export async function viewerVisibleAccountSet(
  supabase: SupabaseClient, workspaceId: string, viewerUserId: string | null | undefined,
  { isAdmin = false, team = false }: { isAdmin?: boolean; team?: boolean } = {},
): Promise<VisibleSet> {
  const system = !viewerUserId && !team;
  const hidden = system ? new Set<string>() : (await privateHiddenIds(supabase, workspaceId, team ? null : viewerUserId)).ids;
  if (isAdmin || await workspaceIsOpen(supabase, workspaceId)) {
    return hidden.size ? { unrestricted: false, ids: new ExceptSet(hidden) } : { unrestricted: true };
  }
  const { companyIds, contactIds } = await memberVisibleAccounts(supabase, workspaceId, viewerUserId);
  const ids = new Set([...companyIds, ...contactIds]);
  for (const h of hidden) ids.delete(h);
  return { unrestricted: false, ids };
}

// A book as readers need it: the member's accounts and people, the deals on those accounts, and the
// workspace's own entity, which is what the company knows about itself and belongs to everyone.
async function widenBook(supabase: SupabaseClient, workspaceId: string, ids: Set<string>): Promise<Set<string>> {
  const book = new Set(ids);
  const own = await getWorkspaceEntityId(supabase, workspaceId);
  if (own) book.add(own);
  const accounts = [...ids];
  for (let i = 0; i < accounts.length; i += 200) {
    const { data: links, error } = await supabase.from('relationships').select('from_entity_id')
      .eq('workspace_id', workspaceId).eq('type', 'belongs_to').is('valid_to', null)
      .in('to_entity_id', accounts.slice(i, i + 200));
    if (error) throw new AccessReadFailed('book', error);
    const from = [...new Set(((links ?? []) as { from_entity_id: string }[]).map(l => l.from_entity_id))];
    if (!from.length) continue;
    const { data: deals, error: dealError } = await supabase.from('entities').select('id')
      .eq('workspace_id', workspaceId).eq('type', 'deal').in('id', from);
    if (dealError) throw new AccessReadFailed('book', dealError);
    for (const d of (deals ?? []) as { id: string }[]) book.add(d.id);
  }
  return book;
}

/** The book this viewer is held to, or null when they read the whole workspace. Filter with inBook. */
export async function visibleBook(
  supabase: SupabaseClient, workspaceId: string, viewerUserId: string | null | undefined,
  opts: { isAdmin?: boolean; team?: boolean } = {},
): Promise<Set<string> | null> {
  const set = await viewerVisibleAccountSet(supabase, workspaceId, viewerUserId, opts);
  if (set.unrestricted) return null;
  // The whole workspace but someone's personal records: deals on those accounts are already out.
  if (set.ids instanceof ExceptSet) return set.ids;
  const book = await widenBook(supabase, workspaceId, set.ids);
  if (!viewerUserId && !opts.team) return book;
  return withoutPrivate(book, (await privateHiddenIds(supabase, workspaceId, opts.team ? null : viewerUserId)).ids);
}

/** The one test every filter uses. A row on no account isn't an account's, so it stays. */
export function inBook(book: Set<string> | null, entityId: string | null | undefined): boolean {
  return !book || !entityId || book.has(entityId);
}

// Can THIS member see THIS account? The same Access-control dial the account reads use,
// resolved for one entity — so the engine (memory, watches, autopilot) obeys governance too.
export async function entityVisibleToMember(
  supabase: SupabaseClient, workspaceId: string, viewerUserId: string | null | undefined, entityId: string | null | undefined,
  { isAdmin = false }: { isAdmin?: boolean } = {},
): Promise<boolean> {
  if (!entityId) return false;
  return inBook(await visibleBook(supabase, workspaceId, viewerUserId, { isAdmin }), entityId);
}

/** The book a read context is held to, or null when it reads the whole workspace. For readers in
 *  core that build a list from many accounts. No context is an empty book. */
export async function readContextBook(supabase: SupabaseClient, ctx: ReadContext | undefined): Promise<Set<string> | null> {
  if (!ctx) return new Set();
  // What everyone sees, and a workspace key, read as the team: no personal record (GET-1143).
  const team = !!ctx.teamOnly || ctx.viewerUserId === NO_CONTENT_VIEWER;
  if (ctx.viewerScope === 'admin' || ctx.openVisibility) {
    if (!ctx.viewerUserId && !team) return null;   // the system
    return withoutPrivate(null, (await privateHiddenIds(supabase, ctx.workspaceId, team ? null : ctx.viewerUserId)).ids);
  }
  return visibleBook(supabase, ctx.workspaceId, team ? null : ctx.viewerUserId, { team });
}

/** What this principal may see. Fails closed: nobody we recognise means an empty book. */
export async function visibleSet(supabase: SupabaseClient, principal: Principal | null | undefined): Promise<VisibleSet> {
  if (!principal?.workspaceId) return { unrestricted: false, ids: new Set() };
  if (principal.kind === 'system') return { unrestricted: true };
  return viewerVisibleAccountSet(supabase, principal.workspaceId, principal.userId, {
    isAdmin: principal.role === 'owner' || principal.role === 'admin',
    // A workspace key acts for the team: Company Brain only (GET-1143).
    team: principal.kind === 'workspace_key' || !principal.userId,
  });
}
