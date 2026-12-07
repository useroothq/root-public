// /v2/conversations (GET-1271): the conversation cards, then one source's words, by ref.
//
//   GET /v2/conversations?account=&person=&tags=&kind=&call_type=&relationship=&tool=&since=&until=&limit=&offset=
//   GET /v2/conversations/source?ref=source://wispr/<id>&find=&offset=&limit=
//   GET /v2/conversations/search?q=&<card filters>&limit=   passages across conversations (GET-1272)
//
// Both read through the Permissions settings: the caller's book (Accounts, with others' personal
// records taken out, admins included) decides what is listed; the Raw data rule decides whether a
// summary or the words come back (core/services/conversations.mjs). A failed lookup is a 500/503,
// never an unfiltered answer.

import { Router } from 'express';
import { getSupabaseClient, getEntity, listConversations, readConversationSource, searchConversationPassages, derivedViewerForContext, readContextFromReq } from '@useroothq/core';
import { requestBook, resolveFocusFor } from '../../lib/visibility.mjs';
import { logView } from '../../lib/viewLog.mjs';

export const conversationsV2Router = Router();

const str = (v) => (typeof v === 'string' && v.trim() ? v.trim() : null);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ISO = (v) => { const s = str(v); if (!s) return null; const t = Date.parse(s); return Number.isFinite(t) ? new Date(t).toISOString() : undefined; };

async function access(supabase, req) {
  const book = await requestBook(supabase, req.workspaceId, req);
  const viewer = await derivedViewerForContext(supabase, readContextFromReq(req));
  // No record on a row is not a record out of the book: core decides those by who may read them.
  return { viewer, inBook: (id) => !book || !id || book.has(id) };
}

// `account` and `person` take what an agent has (GET-1825): an entity id, a domain or an email, or a
// name, resolved the way every other route resolves a focus. Several matches are a 400 with the
// candidates; nothing, the wrong kind of record, or one outside the caller's book is a 404.
const WANT = { account: 'company', person: 'person' };
async function resolveRefs(supabase, req, q) {
  const out = {};
  for (const k of ['account', 'person']) {
    const raw = str(q[k]);
    if (!raw) { out[k] = null; continue; }
    if (UUID.test(raw)) { out[k] = raw; continue; }
    const r = await resolveFocusFor(req, supabase, req.workspaceId, raw);
    if (r?.status === 'ambiguous') {
      return { status: 400, body: { error: `ambiguous_${k}`, detail: 'that name matches several records; pass an entity id, a domain or an email', candidates: r.candidates } };
    }
    const ent = r?.status === 'resolved' ? await getEntity(supabase, req.workspaceId, r.entity_id) : null;
    const book = ent ? await requestBook(supabase, req.workspaceId, req) : null;
    if (!ent || ent.type !== WANT[k] || (book && !book.has(ent.id))) {
      return { status: 404, body: { error: `${k}_not_found`, detail: `no ${k} matches ${raw}` } };
    }
    out[k] = ent.id;
  }
  return { refs: out };
}

conversationsV2Router.get('/', async (req, res) => {
  try {
    const q = req.query;
    const since = ISO(q.since), until = ISO(q.until);
    if (since === undefined || until === undefined) return res.status(400).json({ error: 'invalid_date', detail: 'since and until are ISO dates, e.g. 2026-11-01' });
    const tags = [].concat(q.tags ?? []).flatMap((t) => String(t).split(',')).map((t) => t.trim()).filter(Boolean);
    const supabase = getSupabaseClient();
    const resolved = await resolveRefs(supabase, req, q);
    if (!resolved.refs) return res.status(resolved.status).json(resolved.body);
    const out = await listConversations(supabase, req.workspaceId, {
      account: resolved.refs.account, person: resolved.refs.person, tags, kind: str(q.kind), call_type: str(q.call_type),
      relationship: str(q.relationship), tool: str(q.tool), since, until, limit: q.limit, offset: q.offset,
    }, await access(supabase, req));
    return res.json(out);
  } catch (err) {
    console.error('[GET /v2/conversations]', err?.message ?? err);
    return res.status(500).json({ error: 'internal_error' });
  }
});

conversationsV2Router.get('/search', async (req, res) => {
  try {
    const q = req.query;
    const text = str(q.q);
    if (!text) return res.status(400).json({ error: 'q_required', detail: 'q is the words or meaning to look for' });
    const since = ISO(q.since), until = ISO(q.until);
    if (since === undefined || until === undefined) return res.status(400).json({ error: 'invalid_date' });
    const tags = [].concat(q.tags ?? []).flatMap((t) => String(t).split(',')).map((t) => t.trim()).filter(Boolean);
    const supabase = getSupabaseClient();
    const resolved = await resolveRefs(supabase, req, q);
    if (!resolved.refs) return res.status(resolved.status).json(resolved.body);
    const out = await searchConversationPassages(supabase, req.workspaceId, text, {
      account: resolved.refs.account, person: resolved.refs.person, tags, call_type: str(q.call_type), relationship: str(q.relationship),
      tool: str(q.tool), since, until, limit: q.limit, recency: q.recency !== 'false',
    }, await access(supabase, req));
    return res.json(out);
  } catch (err) {
    console.error('[GET /v2/conversations/search]', err?.message ?? err);
    return res.status(500).json({ error: 'internal_error' });
  }
});

conversationsV2Router.get('/source', async (req, res) => {
  try {
    const ref = str(req.query.ref);
    if (!ref || !/^source:\/\/[a-z0-9_-]+\/.+/i.test(ref)) return res.status(400).json({ error: 'invalid_ref', detail: 'ref looks like source://wispr/<id> or source://gmail/<thread>' });
    const supabase = getSupabaseClient();
    const out = await readConversationSource(supabase, req.workspaceId, ref, {
      ...(await access(supabase, req)), find: str(req.query.find), offset: req.query.offset, limit: req.query.limit,
    });
    if (out.error) return res.status(400).json(out);
    if (out.not_found) return res.status(404).json({ error: 'not_found' });
    if (out.kind === 'call' && !out.locked) logView(req, 'meeting', ref);
    return res.json(out);
  } catch (err) {
    console.error('[GET /v2/conversations/source]', err?.message ?? err);
    return res.status(500).json({ error: 'internal_error' });
  }
});
