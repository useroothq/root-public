// /api/home — Home: what is coming up, four numbers, and what needs your attention (GET-476/477/478).
//
// Needs attention is what Root RECOMMENDS, not what someone promised on a call (those are Tasks).
// Each recommendation comes from a signal we already hold:
//   an account going quiet            → follow up
//   a meeting in the next 24 hours    → prepare a brief
//   a sales call that just ended      → send the follow-up   (the follow_up_ready flag)
//   buying intent                     → reach out
//   a closed deal's handoff brief      → read it before taking the account over (GET-495)
// and is kept once in ri_recommendations (category 'home'), so it has a stable page (/home/:id), a
// dismissal sticks, and it is never recommended twice. It shows to whoever it is assigned to,
// else the account's owner; an admin also sees accounts nobody owns.
//
// The follow-up engine's cards (follow_ups, Phase 3) join the list as follow_up_call
// recommendations with a `fu:` id and the card as `followup`. They are not ri_recommendations
// rows: a card is decided through /api/follow-ups (approve, skip, which deal), not dismissed here.

import { withDealLinks } from '../../lib/crmLinks.mjs';
import { Router } from 'express';
import { getSupabaseClient, getAttention, readContextFromReq, listFlags, getAccountRecord, labelEntities, getPipelineWeek, joinWeekDeals, dealsAtRisk } from '@useroothq/core';
import { verifySupabaseAuth } from '../../middleware/supabaseAuth.mjs';
import { getMeetings } from '../../lib/calendar.mjs';
import { listDealRows } from '../../lib/listRows.mjs';
import { resolveViewerOwner, resolveScopedOwner, readScope, ownerFilter } from '../../lib/ownerScope.mjs';
import { loadFollowUpCards, toRecommendation } from './followUps.mjs';

export const homeApiRouter = Router();

const DAY = 86_400_000;
const CATEGORY = 'home';

// What each kind of recommendation asks you to do, and what we prepare for it.
const KINDS = {
  follow_up_quiet: { move: (n) => `Send ${n} a short follow-up that picks up where you left off.`, ready: 'draft_email' },
  meeting_brief:   { move: (n) => `Read the brief on ${n} before the meeting.`, ready: 'brief' },
  follow_up_call:  { move: (n) => `Send ${n} the follow-up from your call while it is fresh.`, ready: 'draft_email' },
  reach_out:       { move: (n) => `Reach out to ${n} while they are showing interest.`, ready: 'draft_email' },
  handoff:         { move: (n) => `Read the handoff brief on ${n} before you take the account over.`, ready: 'document' },
};

// ── Settings (per member, in workspace_members.agent_prefs.home) ─────────────────
// Which recommendations Root creates for you, and whether a follow-up is drafted the moment you
// open it (drafting spends credits). Everything is on until someone turns it off.
export const HOME_DEFAULTS = { kinds: { follow_up_quiet: true, meeting_brief: true, follow_up_call: true, reach_out: true, handoff: true }, auto_draft: true };
async function readSettings(supabase, ws, userId) {
  if (!userId) return HOME_DEFAULTS;
  const { data } = await supabase.from('workspace_members').select('agent_prefs').eq('workspace_id', ws).eq('user_id', userId).maybeSingle();
  const h = data?.agent_prefs?.home ?? {};
  return { kinds: { ...HOME_DEFAULTS.kinds, ...(h.kinds ?? {}) }, auto_draft: h.auto_draft ?? HOME_DEFAULTS.auto_draft };
}

const guard = (req, res) => {
  const { workspaceId } = req.query;
  if (!workspaceId) { res.status(400).json({ error: 'workspace_id_required' }); return null; }
  if (req.workspaceId !== workspaceId) { res.status(403).json({ error: 'workspace_not_found_or_unauthorized' }); return null; }
  return workspaceId;
};
const isAdmin = (req) => (req.viewerScope || 'admin') === 'admin';

/** Names, logos, photos and owners for a set of entities, and the company each person works at.
 *  Names, domains and photos come from labelEntities — the same source the People and Accounts
 *  pages draw faces from (a company's domain lives on the companies projection, not a claim). */
async function describeEntities(supabase, ws, ids) {
  const out = new Map();
  if (!ids.length) return out;
  const [{ data: rel }, { data: owners }] = await Promise.all([
    supabase.from('relationships').select('from_entity_id, to_entity_id').eq('workspace_id', ws).eq('type', 'works_at').is('valid_to', null).in('from_entity_id', ids),
    supabase.from('claims').select('entity_id, value').eq('workspace_id', ws).is('invalid_at', null).in('entity_id', ids).eq('property', 'relationship_owner'),
  ]);
  const companyOf = new Map((rel ?? []).map((r) => [r.from_entity_id, r.to_entity_id]));
  const companyIds = [...new Set([...companyOf.values()])];
  const [labels, { data: cOwners }] = await Promise.all([
    labelEntities(supabase, ws, [...ids, ...companyIds]).catch(() => new Map()),
    companyIds.length ? supabase.from('claims').select('entity_id, value').eq('workspace_id', ws).is('invalid_at', null).in('entity_id', companyIds).eq('property', 'relationship_owner') : { data: [] },
  ]);
  const ownerOf = new Map([...(owners ?? []), ...(cOwners ?? [])].map((c) => [c.entity_id, c.value?.primary ?? null]));
  for (const id of ids) {
    const self = labels.get(id);
    const companyId = companyOf.get(id) ?? (self?.type === 'company' ? id : null);
    const company = companyId ? labels.get(companyId) : null;
    const isPerson = self?.type === 'person' || (companyId && companyId !== id);
    out.set(id, {
      name: self?.name ?? null, company_id: companyId, company_name: company?.name ?? null,
      domain: company?.domain ?? null, owner: ownerOf.get(id) ?? (companyId ? ownerOf.get(companyId) : null) ?? null,
      person: isPerson ? { name: self?.name ?? null, photo: self?.photo_url ?? null, email: self?.email ?? null } : null,
    });
  }
  return out;
}

/** Today's candidates from the signals, as rows ready for ri_recommendations. */
async function candidates(supabase, ws, req) {
  const out = [];
  const [attention, flags, handoffs] = await Promise.all([
    getAttention(supabase, ws, { limit: 60 }, readContextFromReq(req)).catch(() => ({ items: [] })),
    listFlags(supabase, ws, { statuses: ['open'], limit: 60 }).catch(() => []),
    // HANDOFFS: the brief an automation writes when a deal closes. It is written to be read by
    // whoever takes the account over, so it belongs where that person looks first — and it
    // leaves on its own after 14 days, or when they dismiss it.
    supabase.from('documents').select('id, subject_entity_id, title, created_at')
      .eq('workspace_id', ws).eq('kind', 'account_summary').eq('written_by', 'automation')
      .is('deleted_at', null).not('subject_entity_id', 'is', null)
      .gte('created_at', new Date(Date.now() - 14 * DAY).toISOString())
      .order('created_at', { ascending: false }).limit(30)
      .then(({ data }) => data ?? [], () => []),
  ]);
  const now = Date.now();
  for (const a of attention.items ?? []) {
    if (a.kind === 'going_dark') {
      const since = a.source ? ` since the last ${String(a.source).replace(/_/g, ' ')}` : '';
      out.push({ kind: 'follow_up_quiet', entity: a.entity_id, why: `No conversation in ${a.age_days} days${since}.`, when: null, source: a.source ?? null });
    }
    else if (a.kind === 'upcoming_meeting' && a.when && Date.parse(a.when) - now < DAY && Date.parse(a.when) > now - 2 * 3600_000) {
      out.push({ kind: `meeting_brief`, key: `meeting_brief:${a.when.slice(0, 10)}`, entity: a.entity_id, why: a.what, when: a.when, source: a.source ?? null });
    } else if (a.kind === 'hot_intent') out.push({ kind: 'reach_out', entity: a.entity_id, why: a.what, when: null, source: a.source ?? null });
  }
  for (const f of flags) {
    if (f.flag_type === 'follow_up_ready') out.push({ kind: 'follow_up_call', entity: f.entity_id, why: f.reason || 'A sales call just ended and the follow-up is ready to send.', when: null, source: null });
  }
  for (const d of handoffs) {
    // "Harborline Motors — closed won" → "Closed won". The newest brief per account leads.
    const stage = String(d.title ?? '').split(/\s+[—–]\s+/)[1] ?? null;
    const what = stage ? `${stage.charAt(0).toUpperCase()}${stage.slice(1)} — the handoff brief is ready.` : 'The handoff brief is ready.';
    out.push({ kind: 'handoff', entity: d.subject_entity_id, why: what, when: null, source: null, document_id: d.id });
  }
  // One recommendation per entity and kind.
  const seen = new Set();
  return out.filter((c) => { const k = `${c.key ?? c.kind}|${c.entity}`; if (seen.has(k)) return false; seen.add(k); return true; });
}

const title = (kind, n) => ({
  follow_up_quiet: `Follow up with ${n}`,
  meeting_brief: `Prepare for your meeting with ${n}`,
  follow_up_call: `Send the follow-up to ${n}`,
  reach_out: `Reach out to ${n}`,
  handoff: `Take over ${n}`,
}[kind] ?? n);

/** Write today's candidates (new ones only), expire the ones whose signal is gone, and return
 *  the open recommendations this viewer should see. */
async function syncRecommendations(supabase, ws, req) {
  const settings = await readSettings(supabase, ws, req.internalUserId ?? null);
  const all = (await candidates(supabase, ws, req)).filter((c) => settings.kinds[c.kind] !== false);
  const info = await describeEntities(supabase, ws, [...new Set(all.map((c) => c.entity))]);
  // One recommendation per ACCOUNT for each kind: three people at Harborline showing intent is one
  // "Reach out to Harborline", not three rows that read as the same one. The first signal leads.
  const seenAccount = new Set();
  const cands = all.filter((c) => {
    const acct = info.get(c.entity)?.company_id ?? c.entity;
    const k = `${c.key ?? c.kind}|${acct}`;
    if (seenAccount.has(k)) return false;
    seenAccount.add(k);
    return true;
  });
  const rows = cands.map((c) => {
    const e = info.get(c.entity) ?? {};
    const name = e.company_name && e.name && e.company_name !== e.name ? `${e.name} at ${e.company_name}` : (e.name || e.company_name || 'this account');
    return {
      workspace_id: ws, category: CATEGORY, rec_key: c.key ?? c.kind, target_type: 'entity', target_id: c.entity,
      text: title(c.kind, e.company_name || e.name || 'this account'), status: 'open',
      evidence: { kind: c.kind, why: c.why, when: c.when, source: c.source, name, person: e.person?.name ?? null,
        document_id: c.document_id ?? null,
        person_photo: e.person?.photo ?? null, person_email: e.person?.email ?? null,
        account_id: e.company_id ?? null,
        account_name: e.company_name ?? e.name ?? null, domain: e.domain ?? null, owner: e.owner ?? null },
    };
  });
  if (rows.length) {
    // ignoreDuplicates: a recommendation already on file keeps its status — a dismissal sticks.
    await supabase.from('ri_recommendations').upsert(rows, { onConflict: 'workspace_id,target_type,target_id,rec_key', ignoreDuplicates: true });
  }
  const { data: open } = await supabase.from('ri_recommendations').select('id, rec_key, target_id, text, evidence, status, created_at')
    .eq('workspace_id', ws).eq('category', CATEGORY).eq('status', 'open').order('created_at', { ascending: false }).limit(300);
  const live = new Set(rows.map((r) => `${r.rec_key}|${r.target_id}`));
  // Keep open recommendations current: the signal's wording and the account details can change
  // (a new last touch, a name we learned). Assignee and status are the team's, never overwritten.
  const fresh = new Map(rows.map((r) => [`${r.rec_key}|${r.target_id}`, r]));
  for (const o of open ?? []) {
    const f = fresh.get(`${o.rec_key}|${o.target_id}`);
    if (!f) continue;
    const merged = { ...f.evidence, assignee: o.evidence?.assignee ?? undefined };
    if (JSON.stringify(merged) === JSON.stringify(o.evidence) && f.text === o.text) continue;
    o.evidence = merged; o.text = f.text;
    await supabase.from('ri_recommendations').update({ evidence: merged, text: f.text, updated_at: new Date().toISOString() }).eq('id', o.id);
  }
  const stale = (open ?? []).filter((r) => !live.has(`${r.rec_key}|${r.target_id}`));
  if (stale.length) await supabase.from('ri_recommendations').update({ status: 'expired', updated_at: new Date().toISOString() }).in('id', stale.map((r) => r.id));
  const me = req.internalUserId ?? null;
  return (open ?? []).filter((r) => live.has(`${r.rec_key}|${r.target_id}`)).filter((r) => {
    const assignee = r.evidence?.assignee ?? null;
    const owner = r.evidence?.owner ?? null;
    if (assignee) return assignee === me;
    if (owner) return owner === me || (isAdmin(req) && !me);
    return isAdmin(req);
  });
}

// When to do it, from what kind of recommendation it is: a meeting brief before the meeting, a
// follow-up after a call today, a nudge on a quiet account this week.
const dueOf = (kind, when) => kind === 'meeting_brief' ? (when ?? 'today') : kind === 'follow_up_quiet' ? 'this_week' : 'today';

const shape = (r) => ({
  id: r.id, kind: r.evidence?.kind ?? r.rec_key, title: r.text, why: r.evidence?.why ?? null, when: r.evidence?.when ?? null,
  entity_id: r.target_id, account: { id: r.evidence?.account_id ?? null, name: r.evidence?.account_name ?? null, domain: r.evidence?.domain ?? null },
  person: r.evidence?.person ?? (r.evidence?.account_id ? null : r.evidence?.account_name ?? null),
  person_photo: r.evidence?.person_photo ?? null, person_email: r.evidence?.person_email ?? null,
  due: dueOf(r.evidence?.kind ?? r.rec_key.split(':')[0], r.evidence?.when ?? null),
  assignee: r.evidence?.assignee ?? null, created_at: r.created_at,
  // A handoff opens the brief itself, not a recommendation page about it.
  document_id: r.evidence?.document_id ?? null,
});

/**
 * The deals on this week's lines that the open and won lists do not hold (a lost deal, mostly),
 * read by id and handed back in listDealRows' MAPPED shape (`id`, `value`), so the join reads one
 * shape. One indexed read per 100 ids rather than a second walk of every deal in the workspace.
 * `owner` narrows to a book exactly as the deal lists do; null reads them all.
 */
async function weekDealRows(supabase, ws, ids, owner) {
  const out = [];
  const f = owner ? ownerFilter(owner) : null;
  for (let i = 0; i < ids.length; i += 100) {
    let q = supabase.from('entity_list_rows')
      .select('entity_id, name, company_id, company_name, pipeline_value, stage, status, owner_name')
      .eq('workspace_id', ws).eq('kind', 'deal').in('entity_id', ids.slice(i, i + 100));
    if (f) q = q.or(f);
    const { data, error } = await q;
    if (error) { console.error('[home] week deals', error.message); break; }
    for (const d of data ?? []) {
      out.push({ id: d.entity_id, name: d.name, company_id: d.company_id, company_name: d.company_name,
        value: d.pipeline_value, stage: d.stage, status: d.status, owner_name: d.owner_name });
    }
  }
  return out;
}

// GET /api/home?workspaceId=&scope=mine|team — coming up, the four numbers, and needs attention.
//
// `scope` (optional, the redesign's My book / Team toggle) narrows every DEAL number on the page:
// team = the workspace's deals, mine = the viewer's own even for an admin, and none at all (with
// `scope_unmapped: true`) when we cannot place them. Absent = exactly what Home always read.
// Recommendations keep their own rule (assignee, else owner) either way.
homeApiRouter.get('/', verifySupabaseAuth, async (req, res) => {
  try {
    const ws = guard(req, res); if (!ws) return;
    const supabase = getSupabaseClient();
    const scope = readScope(req.query.scope);
    // Whose book, before the deals are read, so the lists arrive already narrowed to it.
    const scoped = scope
      ? await resolveScopedOwner(supabase, ws, req, scope).catch(() => ({ scope, owner: null, unmapped: scope === 'mine' }))
      : null;
    const dealOwner = scoped?.owner ?? null;
    const deals = (status) => (scoped?.unmapped ? Promise.resolve([])
      : listDealRows(supabase, ws, { status, owner: dealOwner }).catch((e) => { console.error(`[home] ${status} deals`, e.message); return []; }));
    const [meetings, recs, won, open, owner, followUpCards] = await Promise.all([
      getMeetings(supabase, ws, { fromDays: 0, toDays: 9, upcomingOnly: true }).catch(() => []),
      syncRecommendations(supabase, ws, req).catch((e) => { console.error('[home] recommendations', e.message); return []; }),
      deals('won'),
      deals('open'),
      // The "deal change required" rule below. With a scope the deal lists already ARE the book,
      // so there is nothing left to narrow.
      scope ? null : resolveViewerOwner(supabase, ws, req).catch(() => null),
      // The follow-up engine's cards waiting on a decision, in the viewer's book. A workspace
      // without the table (or the engine switched off) simply has none.
      loadFollowUpCards(supabase, ws, req, { scope, statuses: ['ready'] })
        .then((r) => r.cards, (e) => { console.error('[home] follow-ups', e.message); return []; }),
    ]);
    const upcoming = (meetings ?? []).filter((m) => m.status !== 'cancelled');
    const today = new Date().toDateString();
    const weekStart = new Date(); weekStart.setHours(0, 0, 0, 0); weekStart.setDate(weekStart.getDate() - ((weekStart.getDay() + 6) % 7));
    const lastWeekStart = new Date(weekStart); lastWeekStart.setDate(lastWeekStart.getDate() - 7);
    const accountsNeeding = new Set(recs.map((r) => r.evidence?.account_id || r.target_id)).size;
    // Open value and this week's won value come from the two deal lists above. listDealRows hands
    // rows back already mapped: the amount is `value` and the deal's id is `id` (not the
    // entity_list_rows column names pipeline_value / entity_id). A deal with no amount in the CRM
    // has value null; it counts as a deal but adds nothing to the total, so Home says how many of
    // the open deals carry an amount.
    const todayStart = new Date(); todayStart.setHours(0, 0, 0, 0);
    const now = new Date();
    const value = (rows) => rows.reduce((s, d) => s + (Number(d.value) || 0), 0);
    const wonThisWeek = (won ?? []).filter((d) => d.close_date && new Date(d.close_date) >= weekStart && new Date(d.close_date) <= now);
    // New, moved up, won, lost, slipped: from the CRM's own stage and close-date history.
    const week = await getPipelineWeek(supabase, ws, {
      since: weekStart, openDeals: (open ?? []).map((d) => ({ entity_id: d.id, close_date: d.close_date ?? null })),
    }).catch((e) => { console.error('[home] pipeline week', e.message); return null; });
    // Each line's deals by name, account and amount, joined from the rows already in hand; only
    // the ones neither list holds (lost, mostly) are read, by id. The history behind the week is
    // workspace-wide, so under "mine" a deal stays on a line only when its row is in the book.
    let weekView = null;
    if (week) {
      const rowsById = new Map([...(won ?? []), ...(open ?? [])].map((d) => [d.id, d]));
      const missing = [...new Set(Object.values(week.deals ?? {}).flat().map((r) => r.id))].filter((id) => !rowsById.has(id));
      if (missing.length && !scoped?.unmapped) {
        for (const d of await weekDealRows(supabase, ws, missing, scope === 'mine' ? dealOwner : null)) rowsById.set(d.id, d);
      }
      weekView = joinWeekDeals(week, rowsById, { inScope: scope === 'mine' ? (id) => rowsById.has(id) : null });
    }
    // "Deal change required": an open deal whose close date passed. Root never moves a stage or a
    // date itself (the rep does, in the CRM), so this is a flag, not an action. Kept to what a
    // person can act on: the viewer's own book (admins and unmapped viewers see the workspace,
    // like every list that uses resolveViewerOwner; with a `scope`, the book it chose), dates
    // that passed in the last 30 days (a deal overdue since spring is a cleanup job, not today's
    // attention), and one per account, the most recently overdue.
    const mine = (d) => !owner?.names?.length || owner.names.includes(d.owner_name);
    const overdueFloor = new Date(todayStart.getTime() - 30 * DAY);
    const seenAccounts = new Set();
    const slipped = (open ?? [])
      .filter((d) => mine(d) && d.close_date && new Date(d.close_date) < todayStart && new Date(d.close_date) >= overdueFloor)
      .sort((a, b) => String(b.close_date).localeCompare(String(a.close_date)))
      .filter((d) => { const k = d.company_id ?? d.id; if (seenAccounts.has(k)) return false; seenAccounts.add(k); return true; });
    // The engine's cards lead; the flag-based follow_up_call recommendations still follow them,
    // because API and plugin users raise those without the engine.
    const recommendations = [...followUpCards.map(toRecommendation), ...recs.map(shape)];
    return res.json({
      meetings: upcoming.slice(0, 12).map((m) => ({
        // getMeetings names the lead external attendee `with` (calendar.mjs); `name` was read
        // from a field it never sets, so every meeting arrived nameless.
        when: m.when, title: m.title, entity_id: m.entity_id ?? null, name: m.with ?? m.name ?? null, company: m.company ?? null,
        // What the meeting is for. Phase 3 fills it; the key is here so the page reads one shape.
        purpose: null,
        attendees: (m.attendees ?? []).filter((a) => a.side !== 'internal').slice(0, 4).map((a) => ({ name: a.name, company: a.company, entity_id: a.entity_id })),
      })),
      metrics: {
        // How many calls just ended with the follow-up ready to send: the recommendations below,
        // the engine's cards and the flag-based ones alike.
        follow_ups_ready: recommendations.filter((r) => r.kind === 'follow_up_call').length,
        // Open deals in scope whose last touch is 9+ days old, or with a Root health under 50 where
        // the deal row carries one: the Pipeline page's At risk rule, so the two numbers agree
        // (pipelineWeek.ts dealsAtRisk). A deal never worked at all is not "quiet" here.
        deals_at_risk: dealsAtRisk(open ?? []),
        deals_won_this_week: wonThisWeek.length,
        // The same list, one week back — so Home can show which way the week moved rather than a
        // bare figure. Free: `won` is already loaded and already carries close_date.
        deals_won_last_week: (won ?? []).filter((d) => {
          if (!d.close_date) return false;
          const t = new Date(d.close_date);
          return t >= lastWeekStart && t < weekStart;
        }).length,
        open_deals: (open ?? []).length,
        open_deals_with_amount: (open ?? []).filter((d) => Number(d.value) > 0).length,
        meetings_today: upcoming.filter((m) => new Date(m.when).toDateString() === today).length,
        accounts_need_attention: accountsNeeding,
      },
      pipeline: {
        open_value: value(open ?? []),
        open_count: (open ?? []).length,
        won_value: value(wonThisWeek),
        // The five counts and has_history as before, plus `value` (each line's amount) and `deals`
        // (the rows behind each line, biggest first).
        week: weekView,
      },
      // "Open in HubSpot" on each flag: the change itself is made there, never here.
      deal_changes: (await withDealLinks(supabase, ws, slipped.slice(0, 50))).map((d) => ({
        deal_id: d.id, deal: d.name, account_id: d.company_id ?? null, account: d.company_name ?? null,
        domain: d.company_domain ?? null, stage: d.stage ?? null, close_date: d.close_date, reason: 'close_date_passed',
        // The amount, for the deal's row in Priorities (GET-678).
        value: d.value ?? null,
        hubspot_url: d.hubspot_url ?? null,
      })),
      recommendations,
      ...(scope ? { scope, scope_unmapped: !!scoped?.unmapped } : {}),
    });
  } catch (err) {
    console.error('[GET /api/home]', err);
    return res.status(500).json({ error: 'internal_error' });
  }
});

// GET /api/home/settings?workspaceId= — this member's Home settings.
homeApiRouter.get('/settings', verifySupabaseAuth, async (req, res) => {
  try {
    const ws = guard(req, res); if (!ws) return;
    return res.json({ settings: await readSettings(getSupabaseClient(), ws, req.internalUserId ?? null) });
  } catch (err) {
    console.error('[GET /api/home/settings]', err);
    return res.status(500).json({ error: 'internal_error' });
  }
});

// PUT /api/home/settings?workspaceId= { kinds?: {kind: bool}, auto_draft?: bool } — merged into
// agent_prefs.home, never touching the other agent_prefs keys (memory_enabled lives there too).
homeApiRouter.put('/settings', verifySupabaseAuth, async (req, res) => {
  try {
    const ws = guard(req, res); if (!ws) return;
    const userId = req.internalUserId;
    if (!userId) return res.status(400).json({ error: 'no_member' });
    const supabase = getSupabaseClient();
    const { data } = await supabase.from('workspace_members').select('agent_prefs').eq('workspace_id', ws).eq('user_id', userId).maybeSingle();
    const prefs = data?.agent_prefs ?? {};
    const cur = await readSettings(supabase, ws, userId);
    const kinds = { ...cur.kinds };
    for (const [k, v] of Object.entries(req.body?.kinds ?? {})) if (k in HOME_DEFAULTS.kinds && typeof v === 'boolean') kinds[k] = v;
    const next = { kinds, auto_draft: typeof req.body?.auto_draft === 'boolean' ? req.body.auto_draft : cur.auto_draft };
    const { error } = await supabase.from('workspace_members').update({ agent_prefs: { ...prefs, home: next } }).eq('workspace_id', ws).eq('user_id', userId);
    if (error) throw error;
    return res.json({ settings: next });
  } catch (err) {
    console.error('[PUT /api/home/settings]', err);
    return res.status(500).json({ error: 'internal_error' });
  }
});

// GET /api/home/members?workspaceId= — who a recommendation can be assigned to.
homeApiRouter.get('/members', verifySupabaseAuth, async (req, res) => {
  try {
    const ws = guard(req, res); if (!ws) return;
    const { data } = await getSupabaseClient().from('workspace_members').select('user_id, users:user_id(name, email, profile_picture_url)').eq('workspace_id', ws);
    return res.json({ members: (data ?? []).map((m) => { const u = Array.isArray(m.users) ? m.users[0] : m.users; return { id: m.user_id, name: u?.name || u?.email?.split('@')[0] || 'Member', avatar: u?.profile_picture_url ?? null }; }) });
  } catch (err) {
    console.error('[GET /api/home/members]', err);
    return res.status(500).json({ error: 'internal_error' });
  }
});

// GET /api/home/recommendations/:id?workspaceId= — one recommendation, with why now, impact,
// sources, the move and what is ready.
homeApiRouter.get('/recommendations/:id', verifySupabaseAuth, async (req, res) => {
  try {
    const ws = guard(req, res); if (!ws) return;
    const supabase = getSupabaseClient();
    const { data: r } = await supabase.from('ri_recommendations').select('id, rec_key, target_id, text, evidence, status, created_at, decided_at')
      .eq('workspace_id', ws).eq('category', CATEGORY).eq('id', req.params.id).maybeSingle();
    if (!r) return res.status(404).json({ error: 'not_found' });
    const ev = r.evidence ?? {};
    const accountId = ev.account_id || r.target_id;
    const [record, deals] = await Promise.all([
      getAccountRecord(supabase, ws, r.target_id, readContextFromReq(req)).catch(() => null),
      listDealRows(supabase, ws, { status: 'open' }).catch(() => []),
    ]);
    const deal = (deals ?? []).filter((d) => d.company_id === accountId).sort((a, b) => (Number(b.value) || 0) - (Number(a.value) || 0))[0] ?? null;
    // Sources: the conversations and emails this rests on, newest first — where it comes from.
    const sources = (record?.recent_observations ?? []).filter((o) => o.kind === 'event').slice(0, 8).map((o) => {
      const v = o.value && typeof o.value === 'object' ? o.value : {};
      return {
        kind: String(o.property || '').replace(/^interaction\./, ''), when: o.observed_at, system: o.source,
        title: v.title || v.subject || v.summary?.slice?.(0, 90) || null, ref: o.source_ref ?? null,
      };
    });
    const kind = ev.kind ?? r.rec_key.split(':')[0];
    // A HANDOFF CARRIES ITS BRIEF, read in this page rather than sent off to the document view:
    // the sections as the writer wrote them, text only. Blocks (charts, tiles) are not a brief.
    let brief = null;
    if (kind === 'handoff' && ev.document_id) {
      const { data: doc } = await supabase.from('documents').select('id, sections, created_at')
        .eq('workspace_id', ws).eq('id', ev.document_id).is('deleted_at', null).maybeSingle();
      if (doc) brief = {
        document_id: doc.id, written_at: doc.created_at,
        sections: (Array.isArray(doc.sections) ? doc.sections : [])
          .filter((x) => typeof x?.body === 'string' && x.body.trim())
          .map((x) => ({ label: x.label ?? '', body: x.body })),
      };
    }
    return res.json({
      recommendation: {
        ...shape(r), status: r.status, decided_at: r.decided_at,
        why_now: ev.why ?? null,
        impact: deal ? { deal: deal.name, value: deal.value ?? null, stage: deal.stage ?? null, close_date: deal.close_date ?? null } : null,
        sources,
        move: KINDS[kind]?.move(ev.name || ev.account_name || 'them') ?? null,
        ready: KINDS[kind]?.ready ?? null,
        person_name: ev.name ?? null,
        brief,
        auto_draft: (await readSettings(supabase, ws, req.internalUserId ?? null)).auto_draft,
      },
    });
  } catch (err) {
    console.error('[GET /api/home/recommendations/:id]', err);
    return res.status(500).json({ error: 'internal_error' });
  }
});

// POST /api/home/recommendations/:id/:action?workspaceId= — done | dismiss | assign {userId}.
homeApiRouter.post('/recommendations/:id/:action', verifySupabaseAuth, async (req, res) => {
  try {
    const ws = guard(req, res); if (!ws) return;
    const { id, action } = req.params;
    const supabase = getSupabaseClient();
    const { data: r } = await supabase.from('ri_recommendations').select('id, evidence').eq('workspace_id', ws).eq('category', CATEGORY).eq('id', id).maybeSingle();
    if (!r) return res.status(404).json({ error: 'not_found' });
    const now = new Date().toISOString();
    let patch;
    if (action === 'done') patch = { status: 'acted', decided_at: now, updated_at: now };
    else if (action === 'dismiss') patch = { status: 'dismissed', decided_at: now, updated_at: now };
    else if (action === 'assign') {
      const userId = req.body?.userId;
      if (typeof userId !== 'string' || !userId) return res.status(400).json({ error: 'user_id_required' });
      patch = { evidence: { ...(r.evidence ?? {}), assignee: userId }, updated_at: now };
    } else return res.status(400).json({ error: 'invalid_action' });
    const { error } = await supabase.from('ri_recommendations').update(patch).eq('workspace_id', ws).eq('id', id);
    if (error) throw error;
    return res.json({ ok: true });
  } catch (err) {
    console.error('[POST /api/home/recommendations/:id/:action]', err);
    return res.status(500).json({ error: 'internal_error' });
  }
});
