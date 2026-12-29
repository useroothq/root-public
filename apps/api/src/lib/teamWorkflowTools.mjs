// The read-only tools an in-app workflow's model gets (GET-1438), acting as the workflow's owner.
//
// SAME RULES AS MCP, BY CONSTRUCTION. Each tool is one GET on the /v2 route the MCP tool of the same
// job calls (accounts, conversations, the GTM Brain), served in-process by the very routers the API
// mounts, with the request dressed the way verifyApiKey dresses a member's read-only key: the owner as
// the viewer, member scope (never admin, whatever the owner's role), their book attached. So the
// owner's book, the Permissions settings and the conversation-class rules (GET-1434, GET-1435) decide
// what comes back, exactly as for their agent.
//
// ONE RULE MORE. What a workflow writes is a page the workspace reads, so a run may only use what its
// owner can SHARE: a conversation that is the workspace's (business, partner when the workspace counts
// partner calls as business, or shared from its card). Anything from another conversation (a
// partner, internal or personal call, or one we cannot class) is cut from every tool result before
// the model sees it, and a personal fact or the owner's personal brain file is never handed over.
import express from 'express';
import { randomUUID } from 'node:crypto';
import { getSupabaseClient, memoryVisibility, conversationMeta } from '@useroothq/core';

const CLIP = 20_000;

export const READ_TOOLS = Object.freeze([
  { name: 'find_accounts', path: () => '/v2/accounts',
    description: 'Find accounts (companies) by name, domain or email. Returns each account\'s id, name, domain, stage, owner, open deals and last activity.',
    input_schema: { type: 'object', properties: { search: { type: 'string', description: 'A name, domain or email.' }, has_open_deal: { type: 'boolean' }, limit: { type: 'integer', minimum: 1, maximum: 50 } } },
    query: (i) => ({ search: i.search, has_open_deal: i.has_open_deal, include: 'all', limit: i.limit ?? 15 }) },
  { name: 'get_account', path: (i) => `/v2/accounts/${encodeURIComponent(String(i.id ?? ''))}`,
    description: 'The full record of one account or person: what we know about them, with confidence, and what they said and did, ranked. Pass an entity id from find_accounts, an email or a domain.',
    input_schema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
    query: () => ({ intent: 'account_review', compress: '1' }) },
  { name: 'search_conversations', path: () => '/v2/conversations/search',
    description: 'Search what was said on calls and in emails, by words and by meaning. Returns passages with the conversation they come from (ref). Optionally only one account.',
    input_schema: { type: 'object', properties: { q: { type: 'string' }, account: { type: 'string', description: 'An account entity id.' }, since: { type: 'string', description: 'ISO date.' }, limit: { type: 'integer', minimum: 1, maximum: 20 } }, required: ['q'] },
    query: (i) => ({ q: i.q, account: i.account, since: i.since, limit: i.limit ?? 10 }) },
  { name: 'list_conversations', path: () => '/v2/conversations',
    description: 'Calls and email threads, newest first: date, who was on it, the account, the call type, a short summary and next step. Filter by account, since/until, call_type.',
    input_schema: { type: 'object', properties: { account: { type: 'string' }, since: { type: 'string' }, until: { type: 'string' }, call_type: { type: 'string' }, limit: { type: 'integer', minimum: 1, maximum: 30 } } },
    query: (i) => ({ account: i.account, since: i.since, until: i.until, call_type: i.call_type, limit: i.limit ?? 15 }) },
  { name: 'read_conversation', path: () => '/v2/conversations/source',
    description: 'The words of one conversation, by its ref (source://...). Pass find to get only the passages around a phrase.',
    input_schema: { type: 'object', properties: { ref: { type: 'string' }, find: { type: 'string' } }, required: ['ref'] },
    query: (i) => ({ ref: i.ref, find: i.find, limit: 12000 }) },
  { name: 'gtm_brain', path: (i) => (i.path ? '/v2/gtm-brain/file' : i.q ? '/v2/gtm-brain/search' : '/v2/gtm-brain'),
    description: 'The GTM Brain: the team\'s positioning, ICP, competitors and playbooks. No arguments: the overview and the list of files. q: search the files. path: read one file.',
    input_schema: { type: 'object', properties: { q: { type: 'string' }, path: { type: 'string' } } },
    query: (i) => (i.path ? { path: i.path } : i.q ? { q: i.q } : {}) },
]);

const BY_NAME = new Map(READ_TOOLS.map((t) => [t.name, t]));

// ── Shareable only (pure) ────────────────────────────────────────────────────

const SOURCE = /^source:\/\//i;

/** Every source:// ref anywhere in a tool's output. Pure. */
export function collectRefs(value, out = new Set()) {
  if (typeof value === 'string') { if (SOURCE.test(value)) out.add(value); return out; }
  if (Array.isArray(value)) { for (const v of value) collectRefs(v, out); return out; }
  if (value && typeof value === 'object') for (const v of Object.values(value)) collectRefs(v, out);
  return out;
}

const PRIVATE_WORDS = new Set(['personal', 'private']);

/**
 * The output with everything the owner cannot share taken out: any object that points at a
 * conversation not in `shareable`, or (for workspace workflows) marked personal or private.
 * Personal workflows (`allowPersonal: true` with `personalOwnerId`) keep personal facts belonging
 * to `personalOwnerId` while still dropping private objects owned by another user (GET-1941).
 * Pure; never mutates.
 */
export function pruneUnshareable(value, shareable, { allowPersonal = false, personalOwnerId = null } = {}) {
  if (Array.isArray(value)) return value.map((v) => pruneUnshareable(v, shareable, { allowPersonal, personalOwnerId })).filter((v) => v !== DROP);
  if (!value || typeof value !== 'object') return value;
  const allowOwnedPersonal = allowPersonal && Boolean(personalOwnerId);
  const objectOwner = value.owner_user_id ?? value.author_user_id ?? value.user_id ?? null;
  let isPrivateObj = false;
  let hasVerifiedRef = false;
  for (const [k, v] of Object.entries(value)) {
    if (typeof v === 'string' && SOURCE.test(v)) {
      if (!shareable.has(v)) return DROP;
      hasVerifiedRef = true;
    }
    if ((k === 'visibility' || k === 'memory_visibility') && PRIVATE_WORDS.has(String(v))) isPrivateObj = true;
    if (k === 'private' && v === true) isPrivateObj = true;
  }
  if (isPrivateObj) {
    if (!allowOwnedPersonal) return DROP;
    // Fail-closed: a private object must either carry a verified shareable ref owned by/open to the
    // workflow owner or explicitly name personalOwnerId as its owner (GET-1941).
    if (objectOwner ? objectOwner !== personalOwnerId : !hasVerifiedRef) return DROP;
  }
  const out = {};
  for (const [k, v] of Object.entries(value)) {
    if (!allowOwnedPersonal && (k === 'personal_md' || k === 'personal')) continue;   // the owner's own brain file
    const p = pruneUnshareable(v, shareable, { allowPersonal, personalOwnerId });
    if (p !== DROP) out[k] = p;
  }
  return out;
}
const DROP = Symbol('drop');

/**
 * Which of these refs the workflow may read. Pure over the loaded cards and metas.
 * - Workspace workflow (`personalOwnerId == null`): strictly workspace-shareable conversations only.
 * - Personal workflow (`personalOwnerId` set, GET-1941): workspace-shareable conversations PLUS
 *   the owner's own conversations (`card.owner_user_id === personalOwnerId`, e.g. internal calls),
 *   while still never exposing another member's private or internal calls.
 */
export function shareableOf(refs, { cards, metas, partnerIsBusiness = false, personalOwnerId = null }) {
  const out = new Set();
  for (const ref of refs) {
    const card = cards.get(ref);
    if (!card) continue;   // nothing to class it by: not shared
    if (memoryVisibility.openToWorkspace(card, metas.get(ref) ?? null, { partnerIsBusiness })) {
      out.add(ref);
    } else if (personalOwnerId && card.owner_user_id === personalOwnerId) {
      out.add(ref);
    }
  }
  return out;
}

/** What the run's request looks like to the routers: the owner's read-only member key. Pure. */
export function ownerRequestFields(routine, role) {
  return {
    workspaceId: routine.workspace_id, apiKeyWorkspaceId: routine.workspace_id,
    memberUserId: routine.user_id, noContent: false,
    viewerScope: 'member', workspaceRole: role ?? 'member',
    keyCapability: 'read_only', isApiKeyAuth: true, isOAuth: false, clientType: 'workflow',
  };
}

// ── In-process dispatch through the real routers ─────────────────────────────

const runs = new Map();   // token → request fields, for the life of one run
let server = null;

async function loopback() {
  if (server) return server;
  const [{ accountsV2Router }, { conversationsV2Router }, { gtmBrainV2Router }, { attachBook, refuseWholeWorkspace }] = await Promise.all([
    import('../routes/v2/accounts.mjs'), import('../routes/v2/conversations.mjs'),
    import('../routes/v2/gtmBrain.mjs'), import('./visibility.mjs'),
  ]);
  const app = express();
  app.use(async (req, res, next) => {
    const fields = runs.get(String(req.headers['x-workflow-run'] ?? ''));
    if (!fields || req.method !== 'GET') return res.status(403).json({ error: 'forbidden' });
    Object.assign(req, fields);
    try { await attachBook(getSupabaseClient(), req); } catch { return res.status(503).json({ error: 'access_unavailable' }); }
    if (refuseWholeWorkspace(req, res)) return undefined;
    return next();
  });
  app.use('/v2/accounts', accountsV2Router);
  app.use('/v2/conversations', conversationsV2Router);
  app.use('/v2/gtm-brain', gtmBrainV2Router);
  server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  server.unref();
  return server;
}

const clip = (s) => (s.length > CLIP ? `${s.slice(0, CLIP)}\n...(cut)` : s);

/** The tools for one run: { defs, run(name, input) }. Refuses an owner who is not a member. */
export async function teamToolsFor(supabase, routine) {
  const { data: member, error } = await supabase.from('workspace_members').select('role').eq('workspace_id', routine.workspace_id).eq('user_id', routine.user_id).maybeSingle();
  if (error) throw error;
  if (!member) throw new Error('The owner of this workflow is no longer in the workspace.');
  const { data: ws } = await supabase.from('workspaces').select('partner_calls_business').eq('id', routine.workspace_id).maybeSingle();
  const partnerIsBusiness = ws?.partner_calls_business === true;
  const token = randomUUID();
  runs.set(token, ownerRequestFields(routine, member.role));
  setTimeout(() => runs.delete(token), 15 * 60_000).unref();
  const srv = await loopback();
  const base = `http://127.0.0.1:${srv.address().port}`;

  const personalOwnerId = routine?.visibility === 'personal' ? routine.user_id ?? null : null;

  async function shareable(refs) {
    if (!refs.size) return new Set();
    const list = [...refs];
    const { data: cards, error: e } = await supabase.from('conversations').select('ref, call_type, relationship, memory_visibility, owner_user_id')
      .eq('workspace_id', routine.workspace_id).in('ref', list);
    if (e) throw e;
    const metas = await conversationMeta(supabase, routine.workspace_id, list);
    return shareableOf(list, { cards: new Map((cards ?? []).map((c) => [c.ref, c])), metas, partnerIsBusiness, personalOwnerId });
  }

  return {
    defs: READ_TOOLS.map(({ name, description, input_schema }) => ({ name, description, input_schema })),
    async run(name, input = {}) {
      const tool = BY_NAME.get(name);
      if (!tool) return { error: 'unknown_tool' };
      if (name === 'read_conversation') {
        const ok = await shareable(new Set([String(input.ref ?? '')]));
        if (!ok.size) return { error: 'not_shareable', message: personalOwnerId ? 'This conversation is not readable by this personal workflow.' : 'This conversation is not the workspace\'s to share, so a workflow cannot read it.' };
      }
      const qs = new URLSearchParams();
      for (const [k, v] of Object.entries(tool.query(input))) if (v != null && v !== '') qs.set(k, String(v));
      const res = await fetch(`${base}${tool.path(input)}${qs.size ? `?${qs}` : ''}`, { headers: { 'x-workflow-run': token } });
      const body = await res.json().catch(() => ({ error: `status_${res.status}` }));
      if (!res.ok) return { error: body?.error ?? `status_${res.status}` };
      const clean = pruneUnshareable(body, await shareable(collectRefs(body)), { allowPersonal: Boolean(personalOwnerId), personalOwnerId });
      const text = JSON.stringify(clean ?? {});
      return text.length > CLIP ? { truncated: true, text: clip(text) } : clean ?? {};
    },
  };
}
