// The Inbox (GET-1399, GET-1440): the people worth writing to now, and the reason, on accounts already
// in the graph. Not new-account prospecting, and never "they have been quiet": every row needs a reason.
//
// Each row is one reason, with a short kind (tab):
//   reply     Owes reply (Reply): they wrote last, or booked a call, and nobody answered for 2 to 60 days
//   followup  Follow-up due (Follow-up): a dated promise from a call or email is due or past due
//   signal    Signal (Signals): a buying, expansion, competitor or churn signal on the account
//   stalled   Stalled: an open deal nobody has worked for 9+ days, with the person last talked to there
// The people rows come from lib/reachOut.mjs (every email and meeting, the open action items, the
// account signals); quiet time is only ever context.
//
// One row per account, the strongest reason in tab order: Owes reply, Follow-up due, Signal, Stalled.
// The account is the person's company, or their email domain when there is no company. A row is kept
// in ri_recommendations (category 'inbox') so Done and Not relevant stick. The key carries the date of
// the message, or the promise or signal it is about, so a new one makes a fresh row and a dismissal
// never hides it.
//
// ICP fit orders rows within a kind (GET-1399): why them, next to why now. A signal on an account the
// ICP marks as not a fit is left out; a reply owed, a promise and a stalled deal stay whatever the fit.
// An account not scored yet ranks in the middle.
//
// The app (/api/inbox/signals), the API (/v2/inbox) and the MCP `inbox` tool read this one module.
import { inBook, loadExtractionGroups, mergeGroups, getInternalEntityIds, loadSetRelationships, filterDerivedForViewer, signalKindLabel, signalTone, signalText } from '@useroothq/core';
import { reconnectList } from '../routes/api/inbox.mjs';
import { verdictVisible } from '../routes/api/logs.mjs';
import { listDealRows, photosForPeople } from './listRows.mjs';
import { requestBook } from './visibility.mjs';
import { requestMessageViewer } from './messagePrivacy.mjs';
import { CALL_TYPE_GROUP, FOLLOWUP_MAX_DAYS, SIGNAL_MAX_DAYS, domainOf, loadTouches, reachOutPeople } from './reachOut.mjs';

const DAY = 86_400_000;
const CATEGORY = 'inbox';
const MISSING = new Set(['42P01', 'PGRST205', '42703']);
export const KINDS = ['reply', 'followup', 'signal', 'stalled'];
/** reengage stays readable for rows stored before GET-1440; nothing makes new ones. */
export const KIND_LABEL = { reply: 'Owes reply', followup: 'Follow-up due', signal: 'Signal', stalled: 'Stalled', reengage: 'Re-engage' };
/** The person kinds, strongest first: the first one an account gets speaks for it. */
export const PERSON_KINDS = ['reply', 'followup', 'signal'];
/** The relationships worth writing to. A friend or vendor is not a sales signal. */
export const SELLING_GROUPS = new Set(['prospect', 'customer', 'partner']);
export const STALLED_DAYS = 9;
/** Below this ICP score a signal is not worth acting on. */
export const ICP_FLOOR = 30;
/** What a stalled deal adds to its account's fit when ranking: the deal is already open. */
export const STALLED_LIFT = 20;
/** Each kind's place: a reply owed first, then a promise due, a signal, a stalled deal; fit within. */
const KIND_LIFT = { reply: 3000, followup: 2000, signal: 1000, stalled: STALLED_LIFT };
const UNSCORED = 50;
/** Deal stages that are not open, whatever the row's status says. */
const CLOSED_STAGE = /closed|won|lost/i;

/** The rank a row sorts by: its kind's place, then its account's fit. Pure. */
export function rankOf(row) {
  return (row.icp?.score ?? UNSCORED) + (KIND_LIFT[row.kind] ?? 0);
}

const day = (iso) => String(iso ?? '').slice(0, 10);
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;

/**
 * The Inbox rows from what we already hold. Pure.
 *   people   reachOutPeople rows, named and placed: { contact_id, kind, key, signal, name, email,
 *            company_id, company_name, domain, talks, quiet_days, last_at, group }. A null group is
 *            an unclassified person reachOutPeople already vetted. Any other kind is ignored.
 *   deals    open deals: { id, name, company_id, company_name, company_domain, value, stage, last_activity_at }
 *   lastAt   company_id → the person last talked to there: { contact_id, name, email, last_at, last_title }
 *   icp      company_id → { score, fit, reason }: the account's ICP fit, when it has been scored
 */
export function inboxRows({ people = [], deals = [], lastAt = new Map(), icp = new Map(), now = Date.now(), stalledDays = STALLED_DAYS } = {}) {
  const fitOf = (id) => {
    const f = id ? icp.get(id) : null;
    return f && f.score != null ? { score: Number(f.score), fit: f.fit ?? null, reason: f.reason ?? null } : null;
  };
  const rows = [];
  const accounts = new Set();
  const accountOf = (p) => p.company_id ?? p.domain ?? p.contact_id;
  const personRow = (p, fit) => ({
    key: p.key ?? `${p.kind}:${day(p.last_at)}`, target_id: p.contact_id, kind: p.kind,
    signal: p.signal, days: p.quiet_days ?? null, since: p.last_at ?? null,
    person: { id: p.contact_id, name: p.name ?? null, email: p.email ?? null },
    account: { id: p.company_id ?? null, name: p.company_name || p.domain || null, domain: p.domain ?? null },
    deal: null,
    last: { title: p.last_title ?? null, at: p.last_at ?? null, talks: p.talks ?? 0 },
    icp: fit,
    ...(p.signal_meta ? { signal_meta: p.signal_meta } : {}),
  });
  for (const kind of PERSON_KINDS) {
    for (const p of people) {
      if (p.kind !== kind || !p.signal) continue;
      if (p.group != null && !SELLING_GROUPS.has(p.group)) continue;
      const acct = accountOf(p);
      if (accounts.has(acct)) continue;
      const fit = fitOf(p.company_id);
      if (kind === 'signal' && fit && (fit.fit === false || fit.score < ICP_FLOOR)) continue;   // not a fit: not worth chasing
      accounts.add(acct);
      rows.push(personRow(p, fit));
    }
  }
  const stalled = deals
    .filter((d) => !CLOSED_STAGE.test(String(d.stage ?? '')) && !CLOSED_STAGE.test(String(d.status ?? 'open')))
    .map((d) => ({ d, quiet: d.last_activity_at ? Math.floor((now - Date.parse(d.last_activity_at)) / DAY) : null }))
    .filter(({ quiet }) => quiet != null && Number.isFinite(quiet) && quiet >= stalledDays && quiet <= 365)
    .sort((a, b) => (Number(b.d.value) || 0) - (Number(a.d.value) || 0) || a.quiet - b.quiet);
  for (const { d, quiet } of stalled) {
    const acct = d.company_id ?? d.id;
    if (accounts.has(acct)) continue;   // a stronger reason, else the biggest open deal, speaks for its account
    accounts.add(acct);
    const p = d.company_id ? lastAt.get(d.company_id) ?? null : null;
    rows.push({
      key: `stalled:${day(d.last_activity_at)}`, target_id: d.id, kind: 'stalled',
      signal: `No activity in ${plural(quiet, 'day')}${d.stage ? ` · ${d.stage}` : ''}`,
      days: quiet, since: d.last_activity_at,
      person: p ? { id: p.contact_id, name: p.name ?? null, email: p.email ?? null } : null,
      account: { id: d.company_id ?? null, name: d.company_name ?? null, domain: d.company_domain ?? null },
      deal: { id: d.id, name: d.name ?? null, value: d.value == null ? null : Number(d.value), stage: d.stage ?? null },
      last: p?.last_title ? { title: p.last_title, at: p.last_at ?? null } : null,
      icp: fitOf(d.company_id),
    });
  }
  // Kind first, then best fit; a tie keeps the order above (most touches, bigger deal).
  return rows.map((r, i) => ({ r, i, rank: rankOf(r) })).sort((a, b) => b.rank - a.rank || a.i - b.i).map(({ r }) => r);
}

/** The row as callers see it. Pure. */
export function shapeItem(r) {
  const e = r.evidence ?? {};
  const m = e.signal_meta ?? null;
  return {
    id: r.id, kind: e.kind, label: KIND_LABEL[e.kind] ?? e.kind, signal: r.text, days: e.days ?? null, since: e.since ?? null,
    person: e.person ?? null, account: e.account ?? null, deal: e.deal ?? null, last: e.last ?? null, icp: e.icp ?? null,
    ...(m?.kind ? {
      signal_kind: m.kind,
      signal_label: signalKindLabel(m.kind, m.title),
      signal_tone: signalTone(m.kind),
      signal_text: signalText(m),
      signal_quote: m.quote ?? null,
      signal_title: m.title ?? null,
    } : {}),
    status: r.status === 'acted' ? 'done' : r.status, created_at: r.created_at,
  };
}

/** Each account's ICP fit, from the companies projection (the same score the Companies list shows). */
async function icpById(supabase, ws, ids) {
  const out = new Map();
  for (let i = 0; i < ids.length; i += 100) {
    const { data } = await supabase.from('companies').select('id, icp_score, icp_fit, icp_reasoning')
      .eq('workspace_id', ws).in('id', ids.slice(i, i + 100));
    for (const c of data ?? []) if (c.icp_score != null) out.set(c.id, { score: c.icp_score, fit: c.icp_fit, reason: c.icp_reasoning ?? null });
  }
  return out;
}

/** The account rows' names and domains, by id. */
async function accountsById(supabase, ws, ids) {
  const out = new Map();
  for (let i = 0; i < ids.length; i += 100) {
    const { data } = await supabase.from('entity_list_rows').select('entity_id, name, domain')
      .eq('workspace_id', ws).eq('kind', 'account').in('entity_id', ids.slice(i, i + 100));
    for (const a of data ?? []) out.set(a.entity_id, a);
  }
  return out;
}

async function contactsWhere(supabase, ws, col, ids) {
  const out = [];
  for (let i = 0; i < ids.length; i += 100) {
    const { data } = await supabase.from('contacts').select('id, first_name, last_name, email, company_id')
      .eq('workspace_id', ws).in(col, ids.slice(i, i + 100));
    out.push(...(data ?? []));
  }
  return out;
}
const nameOf = (c) => [c.first_name, c.last_name].filter(Boolean).join(' ') || c.email || null;

/** Each person's group from the conversations they were on (conversations.call_type), the most common. */
async function callTypeGroups(supabase, ws) {
  const { data, error } = await supabase.from('conversations').select('participants, call_type')
    .eq('workspace_id', ws).not('call_type', 'is', null).order('occurred_at', { ascending: false }).limit(2000);
  if (error) return new Map();
  const counts = new Map();
  for (const c of data ?? []) {
    const g = CALL_TYPE_GROUP[c.call_type];
    if (!g) continue;
    for (const p of Array.isArray(c.participants) ? c.participants : []) {
      if (!p?.entity_id || p.side === 'us') continue;
      const m = counts.get(p.entity_id) ?? new Map();
      m.set(g, (m.get(g) ?? 0) + 1);
      counts.set(p.entity_id, m);
    }
  }
  return new Map([...counts].map(([id, m]) => [id, [...m].sort((a, b) => b[1] - a[1])[0][0]]));
}

/** The groups set on these people: Map id → group (a bulk sender marked 'ignored' has none). */
async function setGroupsOf(supabase, ws, ids, loadSet) {
  const out = new Map();
  for (let i = 0; i < ids.length; i += 200) {
    const set = await loadSet(supabase, ws, ids.slice(i, i + 200)).catch(() => new Map());
    for (const [id, r] of set) if (r?.group) out.set(id, r.group);
  }
  return out;
}

/** Open action items with a due date in the window: the promises (claims action_item.*). */
async function openPromises(supabase, ws, { now }) {
  const since = new Date(now - FOLLOWUP_MAX_DAYS * DAY).toISOString();
  const until = new Date(now).toISOString();
  const { data, error } = await supabase.from('claims').select('id, entity_id, property, value, supporting_observation_ids, derived_visibility')
    .eq('workspace_id', ws).like('property', 'action_item.%').is('invalid_at', null)
    .eq('value->>status', 'open').gte('value->>due_at', since.slice(0, 10)).lte('value->>due_at', until).limit(2000);
  if (error) { if (MISSING.has(error.code)) return []; throw error; }
  return data ?? [];
}

/** Account signals the team may read, from the last SIGNAL_MAX_DAYS days. */
async function recentSignals(supabase, ws, { now }) {
  const { data, error } = await supabase.from('account_signals').select('id, entity_id, account_id, kind, title, content, quote, occurred_at')
    .eq('workspace_id', ws).eq('team_readable', true).is('archived_at', null)
    .gte('occurred_at', new Date(now - SIGNAL_MAX_DAYS * DAY).toISOString()).limit(2000);
  if (error) { if (MISSING.has(error.code)) return []; throw error; }
  return data ?? [];
}

/**
 * Today's candidate rows for this request's book: the people with a reason (lib/reachOut.mjs: replies
 * owed, promises due, account signals) and the open deals. `deps` swaps the reads that need more than
 * a table (tests, the dry run).
 */
export async function buildInbox(supabase, ws, req, { now = Date.now(), deps = {}, only = null } = {}) {
  const {
    book = requestBook, internal = getInternalEntityIds, groupsOf = loadExtractionGroups, openDeals = listDealRows,
    touchesOf = loadTouches, setOf = loadSetRelationships, messageViewer = requestMessageViewer, derivedFor = filterDerivedForViewer,
  } = deps;
  const { data: verdicts, error } = await supabase.from('call_relationships')
    .select('source_ref, title, occurred_at, updated_at, group_key, people, contact_ids')
    .eq('workspace_id', ws).order('occurred_at', { ascending: false, nullsFirst: false }).limit(2000);
  if (error && !MISSING.has(error.code)) throw error;
  const [visible, team, groups, open, touchRead, callTypes, promiseRows, signals, viewer] = await Promise.all([
    book(supabase, ws, req),
    internal(supabase, ws).catch(() => new Set()),
    groupsOf(supabase, ws).catch(() => mergeGroups([])),
    openDeals(supabase, ws, { status: 'open' }).catch(() => []),
    touchesOf(supabase, ws, { now }).catch((e) => { console.warn('[inbox] touches unreadable:', e?.message); return { touches: new Map(), via: 'none' }; }),
    callTypeGroups(supabase, ws).catch(() => new Map()),
    openPromises(supabase, ws, { now }).catch((e) => { console.warn('[inbox] promises unreadable:', e?.message); return []; }),
    recentSignals(supabase, ws, { now }).catch((e) => { console.warn('[inbox] signals unreadable:', e?.message); return []; }),
    Promise.resolve().then(() => messageViewer(supabase, req, ws)).catch(() => null),
  ]);
  // A promise's wording follows the message it came from: someone else's private email reads shortened.
  const promises = await Promise.resolve(derivedFor(supabase, ws, promiseRows, viewer)).catch(() => promiseRows);
  const teamGroups = new Set(groups.filter((g) => g.team).map((g) => g.key));
  const sees = (id) => inBook(visible, id);
  const seen = (verdicts ?? []).filter((v) => verdictVisible(v, visible));
  const touches = touchRead.touches;
  // Everyone the verdicts name, with their most common group: the second word on who someone is.
  const verdictGroups = new Map(reconnectList(seen, { now, team, teamGroups: new Set(), minTalks: 1, quietDays: -Infinity, maxDays: Infinity })
    .map((p) => [p.contact_id, p.group]));

  // The people anything names, and the people they meet with (for the circle someone meets in).
  const personIds = [...new Set([...touches.keys(), ...promises.map((p) => p.entity_id), ...signals.map((s) => s.entity_id)].filter(Boolean))];
  const peerEmails = [...new Set([...touches.values()].flatMap((t) => Object.keys(t.peers ?? {})))].slice(0, 2000);
  const [personContacts, peerContacts] = await Promise.all([
    contactsWhere(supabase, ws, 'id', personIds),
    contactsWhere(supabase, ws, 'email', peerEmails),
  ]);
  const setGroups = await setGroupsOf(supabase, ws, [...new Set([...personIds, ...peerContacts.map((c) => c.id)])], setOf);
  const emailGroups = new Map();
  for (const c of peerContacts) {
    const g = setGroups.get(c.id) ?? verdictGroups.get(c.id) ?? callTypes.get(c.id) ?? null;
    if (g && c.email) emailGroups.set(String(c.email).toLowerCase(), g);
  }
  const reach = reachOutPeople({
    touches, promises, signals,
    contacts: new Map(personContacts.map((c) => [c.id, { name: nameOf(c), email: c.email ?? null, company_id: c.company_id ?? null }])),
    setGroups, verdictGroups, callTypeGroups: callTypes, emailGroups, team, teamGroups, visible: sees, now,
  });

  // The last touch with each person: who to write to on a stalled deal.
  const lastBy = new Map();
  for (const v of seen) {
    const at = v.occurred_at ?? v.updated_at;
    for (const id of v.contact_ids ?? []) {
      if (!id || team.has(id) || !sees(id)) continue;
      if (!lastBy.has(id)) lastBy.set(id, { last_at: at, last_title: v.title ?? null });   // newest first
    }
  }
  for (const t of touches.values()) {
    if (team.has(t.contact_id) || !sees(t.contact_id) || !t.last_at) continue;
    const cur = lastBy.get(t.contact_id);
    if (!cur || String(t.last_at) > String(cur.last_at)) lastBy.set(t.contact_id, { last_at: t.last_at, last_title: cur?.last_title ?? null });
  }
  const deals = open.filter((d) => inBook(visible, d.id) && inBook(visible, d.company_id));
  const isStalled = (d) => d.last_activity_at && now - Date.parse(d.last_activity_at) >= STALLED_DAYS * DAY;
  const stalledCompanies = [...new Set(deals.filter(isStalled).map((d) => d.company_id).filter(Boolean))].slice(0, 500);
  const dealContacts = await contactsWhere(supabase, ws, 'company_id', stalledCompanies);
  const lastAt = new Map();
  for (const c of dealContacts) {
    const l = lastBy.get(c.id);
    if (!l || !c.company_id || team.has(c.id)) continue;
    const cur = lastAt.get(c.company_id);
    if (!cur || String(l.last_at) > String(cur.last_at)) lastAt.set(c.company_id, { contact_id: c.id, name: nameOf(c), email: c.email ?? null, ...l });
  }
  const accounts = await accountsById(supabase, ws, [...new Set(reach.map((p) => p.company_id).filter(Boolean))]);
  const people = reach.map((p) => {
    const a = p.company_id ? accounts.get(p.company_id) : null;
    return { ...p, company_name: a?.name || null, domain: a?.domain || p.domain || domainOf(p.email) };
  });
  const companyIds = [...new Set([...people.map((p) => p.company_id), ...stalledCompanies].filter(Boolean))];
  const icp = await icpById(supabase, ws, companyIds).catch(() => new Map());
  // `only` one kind (a Play, GET-1469): every row of that kind, not only an account's strongest reason.
  return inboxRows({
    people: !only ? people : only === 'stalled' ? [] : people.filter((p) => p.kind === only),
    deals: !only || only === 'stalled' ? deals : [], lastAt, icp, now,
  });
}

/**
 * Write today's rows (new ones only: a decided row keeps its status), expire the open ones whose
 * signal is gone, and return the open rows. `kind` narrows the answer.
 */
export async function syncInbox(supabase, ws, req, { kind = null, limit = 100 } = {}) {
  const rows = await buildInbox(supabase, ws, req);
  const records = rows.map((r) => ({
    workspace_id: ws, category: CATEGORY, rec_key: r.key, target_type: 'entity', target_id: r.target_id,
    text: r.signal, status: 'open',
    evidence: {
      kind: r.kind, days: r.days, since: r.since, person: r.person, account: r.account, deal: r.deal, last: r.last, icp: r.icp,
      ...(r.signal_meta ? { signal_meta: r.signal_meta } : {}),
    },
  }));
  for (let i = 0; i < records.length; i += 200) {
    const { error } = await supabase.from('ri_recommendations')
      .upsert(records.slice(i, i + 200), { onConflict: 'workspace_id,target_type,target_id,rec_key', ignoreDuplicates: true });
    if (error) throw error;
  }
  const live = new Map(records.map((r) => [`${r.rec_key}|${r.target_id}`, r]));
  const { data: open } = await supabase.from('ri_recommendations').select('id, rec_key, target_id, text, evidence, status, created_at')
    .eq('workspace_id', ws).eq('category', CATEGORY).eq('status', 'open').order('created_at', { ascending: false }).limit(1000);
  const stale = (open ?? []).filter((r) => !live.has(`${r.rec_key}|${r.target_id}`)).map((r) => r.id);
  // Only a request that sees the whole workspace expires rows: a member's narrower book would
  // otherwise expire what a teammate still has open.
  if (stale.length && (req.viewerScope ?? 'admin') === 'admin') {
    for (let i = 0; i < stale.length; i += 100) {
      await supabase.from('ri_recommendations').update({ status: 'expired', updated_at: new Date().toISOString() }).in('id', stale.slice(i, i + 100));
    }
  }
  const nowMs = Date.now();
  const order = new Map(rows.map((r, i) => [`${r.key}|${r.target_id}`, i]));
  const items = (open ?? [])
    .filter((r) => live.has(`${r.rec_key}|${r.target_id}`))
    .filter((r) => {
      const until = Date.parse(r.evidence?.snoozed_until ?? '');
      return !Number.isFinite(until) || until <= nowMs;
    })
    .map((r) => {
      // The wording and the account details move with the data; status is the team's.
      const f = live.get(`${r.rec_key}|${r.target_id}`);
      return { ...r, text: f.text, evidence: f.evidence };
    })
    .filter((r) => !kind || r.evidence.kind === kind)
    .sort((a, b) => order.get(`${a.rec_key}|${a.target_id}`) - order.get(`${b.rec_key}|${b.target_id}`))
    .slice(0, limit)
    .map(shapeItem);
  // Each person's photo, read at serve time like the People page does: a stored row would keep a
  // photo that has since changed, and before this every Inbox face was initials (GET-1817).
  const photos = await photosForPeople(supabase, ws, [...new Set(items.map((it) => it.person?.id).filter(Boolean))]);
  return withPhotos(items, photos);
}

/** Each row's person with their photo (`photos`: person id → url), or null when none is on file. Pure. */
export function withPhotos(items, photos) {
  return items.map((it) => (it.person ? { ...it, person: { ...it.person, photo_url: photos.get(it.person.id) ?? null } } : it));
}

/** A row names a person, an account and maybe a deal: on a closed workspace all must be in the
 *  caller's book (GET-1757). */
async function rowOpens(supabase, ws, req, row) {
  const book = await requestBook(supabase, ws, req);
  return !book || (inBook(book, row.target_id) && inBook(book, row.evidence?.person?.id)
    && inBook(book, row.evidence?.account?.id) && inBook(book, row.evidence?.deal?.id));
}

/** One row by id, any status, when the caller may see it. */
export async function getInboxItem(supabase, ws, id, req = {}) {
  const { data, error } = await supabase.from('ri_recommendations').select('id, rec_key, target_id, text, evidence, status, created_at')
    .eq('workspace_id', ws).eq('category', CATEGORY).eq('id', id).maybeSingle();
  if (error) throw error;
  return data && await rowOpens(supabase, ws, req, data) ? shapeItem(data) : null;
}

/** done | dismiss | reopen | snooze. Returns false when there is no such row, or the caller may not see it. */
export async function actOnInbox(supabase, ws, id, action, req = {}) {
  const status = { done: 'acted', dismiss: 'dismissed', reopen: 'open', snooze: 'open' }[action];
  if (!status) throw Object.assign(new Error('invalid_action'), { status: 400 });
  const { data: row, error: readError } = await supabase.from('ri_recommendations').select('id, target_id, evidence')
    .eq('workspace_id', ws).eq('category', CATEGORY).eq('id', id).maybeSingle();
  if (readError) throw readError;
  if (!row || !await rowOpens(supabase, ws, req, row)) return false;
  const now = new Date().toISOString();
  const patch = { status, decided_at: status === 'open' ? null : now, updated_at: now };
  if (action === 'snooze') {
    const rawUntil = req.body?.until ? Date.parse(String(req.body.until)) : NaN;
    const days = Math.min(90, Math.max(1, Number(req.body?.days) || 1));
    const until = Number.isFinite(rawUntil) && rawUntil > Date.now()
      ? new Date(rawUntil).toISOString()
      : new Date(Date.now() + days * DAY).toISOString();
    patch.evidence = { ...(row.evidence ?? {}), snoozed_until: until };
  } else if (action === 'reopen' && row.evidence?.snoozed_until) {
    const nextEv = { ...(row.evidence ?? {}) };
    delete nextEv.snoozed_until;
    patch.evidence = nextEv;
  }
  const { data, error } = await supabase.from('ri_recommendations')
    .update(patch)
    .eq('workspace_id', ws).eq('category', CATEGORY).eq('id', id).select('id');
  if (error) throw error;
  return (data ?? []).length > 0;
}
