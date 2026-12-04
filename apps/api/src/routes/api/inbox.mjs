// /api/inbox — the Inbox's Follow-ups (GET-1156): people worth getting back in touch with.
// Commitments and Waiting on are the open action items /api/tasks already serves; this is the
// third list, read from who each conversation was with (call_relationships, GET-1147).
//
//   GET /reconnect   people talked to more than once, gone quiet for a while, newest silence first
//   GET /signals     the Inbox (GET-1399): who to go back to and why, one row per account
//                    (lib/signalInbox.mjs); POST /signals/:id/done|dismiss|reopen
//   GET /thread      the emails an item came from, oldest first, only the ones this viewer may read
//                    (message privacy, GET-244). ?ref=source://gmail/<thread> lists the Gmail thread;
//                    ?entity=<contact>&source=<tool> lists that person's emails from a tool with no
//                    threads (Instantly, Smartlead…: each send and reply is stored on the contact).
//
// Held to the viewer's book like the Logs drawer: someone else's personal records never show.
import { Router } from 'express';
import { getSupabaseClient, getInternalEntityIds, inBook, loadExtractionGroups, mergeGroups, canReadMessage } from '@useroothq/core';
import { verifySupabaseAuth } from '../../middleware/supabaseAuth.mjs';
import { isWorkspaceMember } from '../../lib/authz.mjs';
import { requestBook } from '../../lib/visibility.mjs';
import { requestMessageViewer } from '../../lib/messagePrivacy.mjs';
import { verdictVisible } from './logs.mjs';
import { KINDS, syncInbox, actOnInbox } from '../../lib/signalInbox.mjs';

const DAY = 86_400_000;
const MISSING = new Set(['42P01', 'PGRST205', '42703']);
// What was written, not opens, clicks or bounces.
const EMAIL_PROPERTIES = ['interaction.email_sent', 'interaction.email_received', 'interaction.email_replied'];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Who to get back in touch with, from the conversations' verdicts. Pure.
 * A person counts when they were in at least `minTalks` conversations, the last one between
 * `quietDays` and `maxDays` ago, and they aren't on our team. One row per person, the shortest
 * silence first, so the ones just slipping away show on top.
 */
export function reconnectList(verdicts, { now = Date.now(), team = new Set(), teamGroups = new Set(['teammate']), visible = () => true, minTalks = 2, quietDays = 21, maxDays = 365 } = {}) {
  const people = new Map();
  for (const v of verdicts ?? []) {
    const at = Date.parse(v.occurred_at ?? v.updated_at ?? '');
    if (!Number.isFinite(at)) continue;
    (v.contact_ids ?? []).forEach((id, i) => {
      if (!id || team.has(id) || !visible(id)) return;
      const group = v.people?.[i] ?? v.group_key;
      if (teamGroups.has(group)) return;
      const p = people.get(id) ?? { contact_id: id, talks: 0, last_at: 0, last_title: null, last_source_ref: null, groups: {} };
      p.talks += 1;
      p.groups[group] = (p.groups[group] ?? 0) + 1;
      if (at > p.last_at) Object.assign(p, { last_at: at, last_title: v.title ?? null, last_source_ref: v.source_ref ?? null });
      people.set(id, p);
    });
  }
  return [...people.values()]
    .map(p => ({ ...p, quiet_days: Math.floor((now - p.last_at) / DAY), group: Object.entries(p.groups).sort((a, b) => b[1] - a[1])[0]?.[0] ?? null }))
    .filter(p => p.talks >= minTalks && p.quiet_days >= quietDays && p.quiet_days <= maxDays)
    .sort((a, b) => a.quiet_days - b.quiet_days)
    .map(({ groups: _g, last_at, ...p }) => ({ ...p, last_at: new Date(last_at).toISOString() }));
}

/** The Gmail thread id a source ref names ("source://gmail/<id>" or ".../gmail_<id>"), else null. Pure. */
export function gmailThreadOf(ref) {
  const m = /^source:\/\/gmail\/(?:gmail_)?([0-9a-f]{8,})$/i.exec(String(ref ?? ''));
  return m ? m[1] : null;
}

/** A thread's stored emails as the panel lists them: one per message (a copy in each mailbox is the
 *  same email), oldest first. Pure. */
export function threadMessages(rows) {
  const seen = new Set();
  return [...(rows ?? [])]
    .sort((a, b) => String(a.observed_at).localeCompare(String(b.observed_at)))
    .filter(r => { const k = r.raw?.message_id ?? r.raw?.rfc_message_id ?? r.id; if (seen.has(k)) return false; seen.add(k); return true; })
    .map(r => ({
      id: r.id, at: r.observed_at, from: r.raw?.from ?? null, to: r.raw?.to ?? null, cc: r.raw?.cc ?? null,
      subject: r.raw?.subject ?? null, outbound: !!r.raw?.is_outbound || /_sent$/.test(r.property ?? ''),
      body: r.raw?.body_text ?? r.raw?.text ?? r.raw?.sent_body ?? r.value?.summary ?? r.value?.description ?? '',
      // The HTML when the tool kept it (Instantly's sends): its line breaks are the email's layout.
      html: typeof r.raw?.body_html === 'string' ? r.raw.body_html : null,
    }));
}

export function inboxRouter({ db = getSupabaseClient, auth = verifySupabaseAuth, member = isWorkspaceMember, book = requestBook, internal = getInternalEntityIds, messageViewer = requestMessageViewer } = {}) {
  const router = Router();

  router.get('/reconnect', auth, async (req, res) => {
    try {
      const workspaceId = req.query.workspaceId;
      if (typeof workspaceId !== 'string') return res.status(400).json({ error: 'workspaceId_required' });
      const supabase = db();
      if (!req.internalUserId || !await member(supabase, workspaceId, req.internalUserId)) return res.status(403).json({ error: 'not_a_member' });
      const { data, error } = await supabase.from('call_relationships')
        .select('source_ref, title, occurred_at, updated_at, group_key, people, contact_ids')
        .eq('workspace_id', workspaceId).order('occurred_at', { ascending: false, nullsFirst: false }).limit(2000);
      if (error && MISSING.has(error.code)) return res.json({ rows: [] });
      if (error) throw error;
      const [visible, team, groups] = await Promise.all([
        book(supabase, workspaceId, req),
        internal(supabase, workspaceId).catch(() => new Set()),
        loadExtractionGroups(supabase, workspaceId).catch(() => mergeGroups([])),
      ]);
      const rows = reconnectList((data ?? []).filter(v => verdictVisible(v, visible)), {
        team, teamGroups: new Set(groups.filter(g => g.team).map(g => g.key)), visible: id => inBook(visible, id),
      }).slice(0, 200);
      const ids = rows.map(r => r.contact_id);
      const { data: contacts } = ids.length
        ? await supabase.from('contacts').select('id, first_name, last_name, email, company_id').eq('workspace_id', workspaceId).in('id', ids)
        : { data: [] };
      const byId = new Map((contacts ?? []).map(c => [c.id, c]));
      const label = new Map(groups.map(g => [g.key, g.label]));
      res.json({
        rows: rows.filter(r => byId.has(r.contact_id)).map(r => {
          const c = byId.get(r.contact_id);
          return { ...r, name: [c.first_name, c.last_name].filter(Boolean).join(' ') || c.email || null, company_id: c.company_id ?? null, group_label: label.get(r.group) ?? r.group };
        }),
      });
    } catch (err) {
      console.error('[GET /api/inbox/reconnect]', err.message);
      if (!res.headersSent) res.status(500).json({ error: 'internal_error' });
    }
  });

  // The Inbox's signal rows (GET-1399): who to go back to, and why. lib/signalInbox.mjs.
  const memberOf = async (req, res) => {
    const workspaceId = req.query.workspaceId;
    if (typeof workspaceId !== 'string') { res.status(400).json({ error: 'workspaceId_required' }); return null; }
    const supabase = db();
    if (!req.internalUserId || !await member(supabase, workspaceId, req.internalUserId)) { res.status(403).json({ error: 'not_a_member' }); return null; }
    return { supabase, workspaceId };
  };
  router.get('/signals', auth, async (req, res) => {
    try {
      const m = await memberOf(req, res); if (!m) return;
      const kind = KINDS.includes(req.query.kind) ? req.query.kind : null;
      res.json({ items: await syncInbox(m.supabase, m.workspaceId, req, { kind, limit: 200 }) });
    } catch (err) {
      console.error('[GET /api/inbox/signals]', err.message);
      if (!res.headersSent) res.status(500).json({ error: 'internal_error' });
    }
  });
  router.post('/signals/:id/:action', auth, async (req, res) => {
    try {
      const m = await memberOf(req, res); if (!m) return;
      if (!UUID.test(req.params.id)) return res.status(400).json({ error: 'invalid_id' });
      const ok = await actOnInbox(m.supabase, m.workspaceId, req.params.id, req.params.action, req);
      res.status(ok ? 200 : 404).json(ok ? { ok: true } : { error: 'not_found' });
    } catch (err) {
      if (err.status === 400) return res.status(400).json({ error: err.message });
      console.error('[POST /api/inbox/signals/:id/:action]', err.message);
      if (!res.headersSent) res.status(500).json({ error: 'internal_error' });
    }
  });

  router.get('/thread', auth, async (req, res) => {
    try {
      const workspaceId = req.query.workspaceId;
      if (typeof workspaceId !== 'string') return res.status(400).json({ error: 'workspaceId_required' });
      const thread = gmailThreadOf(req.query.ref);
      const entity = typeof req.query.entity === 'string' && UUID.test(req.query.entity) ? req.query.entity : null;
      const tool = typeof req.query.source === 'string' && /^[a-z0-9_]+$/.test(req.query.source) ? req.query.source : null;
      if (!thread && !(entity && tool)) return res.status(400).json({ error: 'ref_or_entity_and_source_required' });
      const supabase = db();
      if (!req.internalUserId || !await member(supabase, workspaceId, req.internalUserId)) return res.status(403).json({ error: 'not_a_member' });
      let q = supabase.from('observations').select('id, entity_id, observed_at, owner_user_id, property, value, raw').eq('workspace_id', workspaceId);
      q = thread
        ? q.eq('source', 'gmail').eq('raw->>thread_id', thread)
        : q.eq('entity_id', entity).eq('source', tool).in('property', EMAIL_PROPERTIES);
      const { data, error } = await q.order('observed_at', { ascending: true }).limit(100);
      if (error) throw error;
      const [visible, viewer] = await Promise.all([book(supabase, workspaceId, req), messageViewer(supabase, req, workspaceId)]);
      // A record outside the viewer's book, or an email they may not read, is simply not listed.
      const readable = (data ?? []).filter(r => inBook(visible, r.entity_id) && canReadMessage(r, viewer));
      const messages = threadMessages(readable);
      // Who our side's emails went out as, when the tool didn't say: the mailbox's owner, and for a
      // sequencer's owner-less sends (Instantly…) the workspace's owner, whose name they carry.
      const owners = new Map(readable.map(r => [r.id, r.owner_user_id]));
      if (messages.some(m => m.outbound && !m.from)) {
        const { data: members } = await supabase.from('workspace_members').select('user_id, role, users:user_id(name, email)').eq('workspace_id', workspaceId);
        const nameOf = new Map((members ?? []).map(m => { const u = Array.isArray(m.users) ? m.users[0] : m.users; return [m.user_id, u?.name || u?.email || null]; }));
        const owner = (members ?? []).find(m => m.role === 'owner')?.user_id ?? null;
        for (const m of messages) if (m.outbound && !m.from) m.sender_name = nameOf.get(owners.get(m.id) ?? owner) ?? null;
      }
      res.json({ messages });
    } catch (err) {
      console.error('[GET /api/inbox/thread]', err.message);
      if (!res.headersSent) res.status(500).json({ error: 'internal_error' });
    }
  });

  return router;
}
