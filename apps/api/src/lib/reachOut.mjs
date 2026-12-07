// Who to reach out to, and the reason to do it now (the Inbox's people rows).
//
// Every row needs a reason. Quiet time alone is never one: it is context in the Signal line at most.
//
//   reply     they wrote last (or booked a call) and we have not answered: no email from us and no
//             meeting since, for 2 to 60 days ("Owes reply")
//   followup  a dated promise from a call or email is due or past due: an open action item
//             (claims action_item.*) with due_at in the last 60 days and nothing from us since
//             ("Follow-up due"). The line quotes the promise.
//   signal    something happened on the account: a buying, expansion, competitor or churn signal
//             (account_signals, readable by the team) in the last 30 days that we have not written
//             about since. Funding, hiring, leadership and job-change kinds count once they exist.
//
// Our own automated mail never counts as a touch or as the last message: reports and digests an
// automation sends from our mailbox (a "closed won · October 28, 2026" subject, a "- Root" or
// "- Root" sign-off, "sent by Root"), and no-reply or notification senders either way.
// Otherwise a nightly digest would read as us having answered.
//
// Who counts (relationship before extraction, private by default):
//   1. the relationship set on the person (contact_relationships), else
//   2. the conversations' verdict (call_relationships), else
//   3. the call type of a conversation they were on (conversations.call_type), else
//   4. the circle they meet in: someone with no verdict who meets mostly alongside people set as
//      network, friend or investor (a founders' circle) is that too.
//   Prospect, customer and partner are kept. Unclassified people are kept only on a business address
//   and only once there is a business sign: a meeting held, or a call booked on our scheduling page.
//   Network, vendor, teammate, friend, investor and the rest are left out, as is anyone on a free
//   mailbox (gmail.com, web.de…), a school (.edu), or an automated sender (calendar, no-reply).
//
// The touches come from one SQL function (inbox_contact_touches, supabase/migrations/
// 2026_11_27_inbox_contact_touches.sql). Before that migration is applied the same numbers are read
// from the observations directly (touchesFromObservations); both give the same Map.
import { isFreeEmailDomain } from '@useroothq/core';

const DAY = 86_400_000;
export const REPLY_MIN_DAYS = 2;
export const REPLY_MAX_DAYS = 60;
export const FOLLOWUP_MAX_DAYS = 60;
export const SIGNAL_MAX_DAYS = 30;
/** account_signals kinds that are a reason to write now. Others (next steps, budget notes) are not. */
export const SIGNAL_KINDS = new Set(['buying_signal', 'expansion_signal', 'competitor_mentioned', 'competitor_evaluating', 'churn_risk']);
const OUTSIDE_SIGNAL = /funding|raised|hiring|job_change|champion|leadership|new_exec|visit|news/i;
export const SIGNAL_LABEL = {
  buying_signal: 'Buying signal', expansion_signal: 'Expansion', competitor_mentioned: 'Competitor mentioned',
  competitor_evaluating: 'Evaluating a competitor', churn_risk: 'Churn risk',
};
/** The relationships worth reaching out to. Unclassified (null) is judged separately. */
export const REACH_GROUPS = new Set(['prospect', 'customer', 'partner']);
/** The circles a person with no verdict can take from the people they meet with. */
export const CIRCLE_GROUPS = new Set(['network', 'friend', 'investor']);
/** What a conversation's call type says about the people on it. */
export const CALL_TYPE_GROUP = { sale: 'prospect', customer: 'customer', partner_planning: 'partner', internal: 'teammate', personal: 'friend' };
export const TOUCH_PROPERTIES = ['interaction.email_sent', 'interaction.email_received', 'interaction.meeting_held'];

const BULK_LOCAL = /^(no-?reply|do-?not-?reply|donotreply|notifications?|notify|newsletters?|news|mailer(-daemon)?|bounces?|digest|alerts?|updates|marketing|automated|system|calendar|invitations?)$/i;
const AUTOMATED_LABEL = /^(calendar|notifications?|notify|mailer|bounces?|no-?reply)$/i;
// A booking: a calendar invitation, or a confirmation from a scheduling page (Calendly, Cal.com).
// The SQL function uses the same three patterns.
const INVITE_SUBJECT = /^(updated )?invitation\b/i;
const PAGE_BODY = /powered by calendly|calendly\.com|cal\.com\/|event name\b/i;
const EVENT_NAME = /event name\s+([^:]{1,60}?)\s+(?:location|date|time|invitee)\b/i;

// Our own automations' mail (the SQL function uses the same patterns). Outbound only: a person's
// reply to one of these keeps the subject and is a real message.
const OUR_SIGNOFF = /(^|\s)[-\u2013\u2014]\s*(root|root)\s*$/i;
const OUR_FOOTER = /\b(sent|generated|delivered) (by|from|with|via) (root|root)\b/i;
const MONTH_DATE = /(january|february|march|april|may|june|july|august|september|october|november|december) \d{1,2}, \d{4}/i;

const lower = (s) => String(s ?? '').trim().toLowerCase();
export const domainOf = (email) => { const e = lower(email); const at = e.lastIndexOf('@'); return at > 0 ? e.slice(at + 1) : null; };

/** What kind of address this is: business | free | school | automated, or null with none. Pure. */
export function addressKind(email) {
  const e = lower(email);
  const at = e.lastIndexOf('@');
  if (at <= 0) return null;
  const local = e.slice(0, at);
  const domain = e.slice(at + 1);
  if (BULK_LOCAL.test(local) || domain.split('.').some((l) => AUTOMATED_LABEL.test(l)) || /(^|\.)luma-mail\.com$/.test(domain)) return 'automated';
  if (isFreeEmailDomain(domain)) return 'free';
  if (/\.edu(\.[a-z]{2})?$/.test(domain) || /\.ac\.[a-z]{2}$/.test(domain)) return 'school';
  return 'business';
}

/** Is this inbound email a booking, one made on our scheduling page, and the event's name. Pure. */
export function bookingOf({ subject, body } = {}) {
  const page = PAGE_BODY.test(String(body ?? ''));
  const booking = page || INVITE_SUBJECT.test(String(subject ?? '').trim());
  const name = booking ? (EVENT_NAME.exec(String(body ?? ''))?.[1]?.trim() || null) : null;
  return { booking, page, name };
}

/**
 * Mail an automation sent, not a person: a no-reply or notification sender either way, and on our
 * side a dated report subject ("X closed won · October 28, 2026"), our product's sign-off or footer.
 * Pure.
 */
export function isAutomatedEmail({ outbound = false, from = null, subject = '', body = '' } = {}) {
  if (from && addressKind(from) === 'automated') return true;
  if (!outbound) return false;
  const subj = String(subject ?? '');
  const text = String(body ?? '').trim();
  if (subj.includes('\u00b7') && MONTH_DATE.test(subj)) return true;
  return OUR_SIGNOFF.test(text) || OUR_FOOTER.test(text);
}

const iso = (ms) => (ms ? new Date(ms).toISOString() : null);
const ms = (v) => { const t = Date.parse(v ?? ''); return Number.isFinite(t) ? t : 0; };

/**
 * Per-person touches from interaction observations (the fallback before the SQL function). Pure.
 * rows: { id, entity_id, property, observed_at, message_id, from, subject, body, bulk, attendees }.
 * Emails count once per message (a copy in each mailbox is one email), meetings once per day
 * (the calendar and the recorder both log the same call), bulk and automated mail not at all.
 */
export function touchesFromObservations(rows, { now = Date.now() } = {}) {
  const by = new Map();
  for (const r of rows ?? []) {
    if (!r?.entity_id || !TOUCH_PROPERTIES.includes(r.property)) continue;
    const at = ms(r.observed_at);
    if (!at || at > now) continue;
    if (r.bulk === true || r.bulk === 'true') continue;
    if (r.property !== 'interaction.meeting_held' && isAutomatedEmail({ outbound: r.property === 'interaction.email_sent', from: r.from, subject: r.subject, body: r.body })) continue;
    const p = by.get(r.entity_id) ?? { contact_id: r.entity_id, inbound: new Map(), outbound: new Set(), days: new Set(), peers: new Map(), last_in: 0, last_out: 0, last_meeting: 0, last: 0 };
    p.last = Math.max(p.last, at);
    if (r.property === 'interaction.meeting_held') {
      const d = new Date(at).toISOString().slice(0, 10);
      p.days.add(d);
      p.last_meeting = Math.max(p.last_meeting, at);
      const att = Array.isArray(r.attendees) ? r.attendees : [];
      for (const e of new Set(att.map(lower).filter(Boolean))) {
        const seen = p.peers.get(e) ?? new Set();
        seen.add(d);
        p.peers.set(e, seen);
      }
    } else {
      const key = r.message_id || r.id;
      if (r.property === 'interaction.email_sent') { p.outbound.add(key); p.last_out = Math.max(p.last_out, at); }
      else {
        const prev = p.inbound.get(key);
        if (!prev || at > prev.at) p.inbound.set(key, { at, ...bookingOf({ subject: r.subject, body: r.body }) });
        p.last_in = Math.max(p.last_in, at);
      }
    }
    by.set(r.entity_id, p);
  }
  const out = new Map();
  for (const p of by.values()) {
    const answered = Math.max(p.last_out, p.last_meeting);
    const open = [...p.inbound.values()].filter((m) => m.booking && m.at > answered).sort((a, b) => b.at - a.at);
    out.set(p.contact_id, {
      contact_id: p.contact_id, emails_in: p.inbound.size, emails_out: p.outbound.size, meetings: p.days.size,
      last_at: iso(p.last), last_in_at: iso(p.last_in), last_out_at: iso(p.last_out), last_meeting_at: iso(p.last_meeting),
      bookings: open.length, booking_name: open.find((m) => m.name)?.name ?? null,
      page_booked: [...p.inbound.values()].some((m) => m.page),
      peers: Object.fromEntries([...p.peers].map(([e, d]) => [e, d.size])),
    });
  }
  return out;
}

/** The SQL function's rows as the same Map. Pure. */
export function touchesFromRpc(rows) {
  const out = new Map();
  for (const r of rows ?? []) {
    if (!r?.contact_id) continue;
    out.set(r.contact_id, {
      contact_id: r.contact_id, emails_in: Number(r.emails_in) || 0, emails_out: Number(r.emails_out) || 0, meetings: Number(r.meetings) || 0,
      last_at: r.last_at ? iso(ms(r.last_at)) : null, last_in_at: r.last_in_at ? iso(ms(r.last_in_at)) : null,
      last_out_at: r.last_out_at ? iso(ms(r.last_out_at)) : null, last_meeting_at: r.last_meeting_at ? iso(ms(r.last_meeting_at)) : null,
      bookings: Number(r.bookings) || 0, booking_name: r.booking_name ?? null, page_booked: !!r.page_booked, peers: r.peers ?? {},
    });
  }
  return out;
}

/**
 * The person's relationship, and where it came from. Pure.
 * set / verdict / callType: a group key or null. peers: { email: meetings together } and
 * peerGroup(email) → the group set on that person, for the circle a person with no verdict meets in.
 */
export function relationshipOf({ set = null, verdict = null, callType = null, meetings = 0, peers = {}, peerGroup = () => null } = {}) {
  if (set) return { group: set, from: 'set' };
  if (verdict) return { group: verdict, from: 'verdict' };
  if (callType) return { group: callType, from: 'call_type' };
  if (meetings > 0) {
    const circles = new Map();
    for (const [email, n] of Object.entries(peers ?? {})) {
      const g = peerGroup(email);
      if (!CIRCLE_GROUPS.has(g)) continue;
      circles.set(g, Math.max(circles.get(g) ?? 0, Number(n) || 0));
    }
    const [g, n] = [...circles].sort((a, b) => b[1] - a[1])[0] ?? [];
    if (g && n * 2 > meetings) return { group: g, from: 'circle' };
  }
  return { group: null, from: null };
}

const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
const times = (n) => (n === 1 ? '' : n === 2 ? ' twice' : ` ${n} times`);
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const shortDate = (v) => { const t = ms(v); if (!t) return null; const d = new Date(t); return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}`; };
const clip = (s, n = 70) => { const t = String(s ?? '').replace(/\s+/g, ' ').trim().replace(/[.\s]+$/, ''); return t.length > n ? `${t.slice(0, n - 1).trimEnd()}…` : t; };
const sourceWord = (t) => (t === 'meeting' || t === 'call' ? 'call' : t === 'email' ? 'email' : null);

/** The Signal column for an Owes reply row: one short plain line. Pure. */
export function signalOf(kind, t, days) {
  if (t.bookings > 0) return `Booked ${t.booking_name ? `a ${t.booking_name.toLowerCase()}` : 'a call'}${times(t.bookings)}, no reply`;
  return `Wrote ${plural(days, 'day')} ago, no reply`;
}

/**
 * "Said: check back after Black Friday, 12 Nov call". The promise as the extraction wrote it (clean),
 * else the verbatim quote, which on a call is often a garbled transcript. Pure.
 */
export function promiseLine(v = {}) {
  const text = [v.title, v.description, v.quote].find((x) => typeof x === 'string' && x.trim()) ?? 'a follow-up';
  const where = [shortDate(v.occurred_at), sourceWord(v.source_type)].filter(Boolean).join(' ');
  return `Said: ${clip(text)}${where ? `, ${where}` : ''}`;
}

/** "Competitor mentioned: Gong, 12 Nov". Pure. */
export function accountSignalLine(s = {}) {
  const label = SIGNAL_LABEL[s.kind] ?? String(s.kind ?? 'Signal').replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase());
  const what = clip(s.title || s.content || s.quote || '', 60);
  const when = shortDate(s.occurred_at);
  return [`${label}${what ? `: ${what}` : ''}`, when].filter(Boolean).join(', ');
}

/** Is this account_signals kind a reason to write now. Pure. */
export const isReasonSignal = (kind) => SIGNAL_KINDS.has(kind) || (OUTSIDE_SIGNAL.test(String(kind ?? '')) && !/^next_step/.test(String(kind ?? '')));

/**
 * Who may get a row at all, and their group. Pure. ctx: { contacts, setGroups, verdictGroups,
 * callTypeGroups, emailGroups, team, teamGroups, visible }. t: the person's touches, or null.
 */
export function vetPerson(id, t, ctx) {
  const c = ctx.contacts.get(id);
  if (!c || ctx.team.has(id) || !ctx.visible(id)) return null;
  const address = addressKind(c.email);
  if (address && address !== 'business') return null;
  const rel = relationshipOf({
    set: ctx.setGroups.get(id) ?? null, verdict: ctx.verdictGroups.get(id) ?? null, callType: ctx.callTypeGroups.get(id) ?? null,
    meetings: t?.meetings ?? 0, peers: t?.peers ?? {}, peerGroup: (e) => ctx.emailGroups.get(e) ?? null,
  });
  if (rel.group) { if (ctx.teamGroups.has(rel.group) || !REACH_GROUPS.has(rel.group)) return null; }
  else if (!address || !((t?.meetings ?? 0) > 0 || t?.page_booked)) return null;
  return { contact: c, group: rel.group };
}

const answeredAt = (t) => Math.max(ms(t?.last_out_at), ms(t?.last_meeting_at));

/**
 * The people rows, each with its reason. Pure.
 *   touches    Map contact_id → touch (touchesFromObservations / touchesFromRpc)
 *   promises   open action items: { id, entity_id, value: { title, quote, due_at, occurred_at, source_type, status, ignored } }
 *   signals    account_signals rows readable by the team: { id, entity_id, account_id, kind, title, content, quote, occurred_at }
 *   contacts   Map contact_id → { name, email, company_id }
 *   setGroups, verdictGroups, callTypeGroups   Map contact_id → group key
 *   emailGroups  Map lower(email) → group key: the people set, for the circle a person meets in
 *   team       contact ids on our side; teamGroups: groups that are our team
 *   visible    (id) → may this request see the person
 * Returns { contact_id, kind: 'reply' | 'followup' | 'signal', key, group, name, email, company_id,
 * domain, touches, quiet_days, last_at, signal } rows, the most urgent first within a kind.
 */
export function reachOutPeople({
  touches = new Map(), promises = [], signals = [], contacts = new Map(), setGroups = new Map(), verdictGroups = new Map(),
  callTypeGroups = new Map(), emailGroups = new Map(), team = new Set(), teamGroups = new Set(['teammate']), visible = () => true,
  now = Date.now(),
} = {}) {
  const ctx = { contacts, setGroups, verdictGroups, callTypeGroups, emailGroups, team, teamGroups, visible };
  const empty = { emails_in: 0, emails_out: 0, meetings: 0 };
  const base = (id, v, t) => ({
    contact_id: id, group: v.group, name: v.contact.name ?? null, email: v.contact.email ?? null, company_id: v.contact.company_id ?? null,
    domain: domainOf(v.contact.email), touches: t ? t.emails_in + t.emails_out + t.meetings : 0,
    talks: t ? t.emails_in + t.emails_out + t.meetings : 0, last_title: null, last_source_ref: null,
  });
  const rows = [];

  // Owes reply.
  for (const t of touches.values()) {
    const v = vetPerson(t.contact_id, t, ctx);
    if (!v) continue;
    const lastIn = ms(t.last_in_at);
    const days = Math.floor((now - lastIn) / DAY);
    if (!lastIn || lastIn <= answeredAt(t) || days < REPLY_MIN_DAYS || days > REPLY_MAX_DAYS) continue;
    rows.push({ ...base(t.contact_id, v, t), kind: 'reply', key: `reply:${t.last_in_at.slice(0, 10)}`, quiet_days: days, last_at: t.last_in_at, signal: signalOf('reply', t, days) });
  }

  // Follow-up due: one row per person, the promise due longest ago.
  const due = new Map();
  for (const p of promises) {
    const v = p.value ?? {};
    if (v.status && v.status !== 'open') continue;
    if (v.ignored === true || v.ignored === 'true') continue;
    const at = ms(v.due_at);
    const id = p.entity_id;
    if (!at || at > now || now - at > FOLLOWUP_MAX_DAYS * DAY || !id) continue;
    if (answeredAt(touches.get(id)) > at) continue;   // we wrote or met since it fell due
    const cur = due.get(id);
    if (!cur || at < ms(cur.value.due_at)) due.set(id, p);
  }
  for (const [id, p] of due) {
    const t = touches.get(id) ?? null;
    const vet = vetPerson(id, t, ctx);
    if (!vet) continue;
    const days = Math.floor((now - ms(p.value.due_at)) / DAY);
    rows.push({ ...base(id, vet, t ?? empty), kind: 'followup', key: `followup:${p.id}`, quiet_days: days, last_at: iso(ms(p.value.due_at)), signal: promiseLine(p.value), promise: { id: p.id, title: p.value.title ?? null, due_at: p.value.due_at } });
  }

  // Signal: the newest reason signal per person, newer than our last email to them.
  const sig = new Map();
  for (const s of signals) {
    const at = ms(s.occurred_at);
    if (!s.entity_id || !isReasonSignal(s.kind) || !at || at > now || now - at > SIGNAL_MAX_DAYS * DAY) continue;
    if (ms(touches.get(s.entity_id)?.last_out_at) > at) continue;
    const cur = sig.get(s.entity_id);
    if (!cur || at > ms(cur.occurred_at)) sig.set(s.entity_id, s);
  }
  for (const [id, s] of sig) {
    const t = touches.get(id) ?? null;
    const vet = vetPerson(id, t, ctx);
    if (!vet) continue;
    rows.push({
      ...base(id, vet, t ?? empty),
      kind: 'signal',
      key: `signal:${s.id}`,
      quiet_days: Math.floor((now - ms(s.occurred_at)) / DAY),
      last_at: iso(ms(s.occurred_at)),
      signal: accountSignalLine(s),
      signal_meta: { kind: s.kind, title: s.title ?? null, content: s.content ?? null, quote: s.quote ?? null },
    });
  }
  return rows.sort((a, b) => b.touches - a.touches || a.quiet_days - b.quiet_days);
}

const MISSING_FN = new Set(['PGRST202', '42883']);
const SCAN_PAGE = 1000;
const SCAN_MAX = 20_000;

/**
 * Every person's touches in this workspace: the SQL function when it is there, else a read of the
 * observations. Returns { touches, via: 'rpc' | 'scan' }.
 */
export async function loadTouches(supabase, ws, { now = Date.now(), sinceDays = 730 } = {}) {
  const since = new Date(now - sinceDays * DAY).toISOString();
  const { data, error } = await supabase.rpc('inbox_contact_touches', { p_workspace: ws, p_since: since });
  if (!error) return { touches: touchesFromRpc(data), via: 'rpc' };
  if (!MISSING_FN.has(error.code) && !/Could not find the function|does not exist/i.test(error.message ?? '')) throw error;
  const rows = [];
  for (let from = 0; from < SCAN_MAX; from += SCAN_PAGE) {
    const { data: page, error: e } = await supabase.from('observations')
      .select('id, entity_id, property, observed_at, message_id:raw->>message_id, from:raw->>from, subject:raw->>subject, body:raw->>body_text, bulk:raw->>bulk, attendees:raw->attendee_emails')
      .eq('workspace_id', ws).in('property', TOUCH_PROPERTIES).gte('observed_at', since)
      .order('observed_at', { ascending: false }).range(from, from + SCAN_PAGE - 1);
    if (e) throw e;
    rows.push(...(page ?? []));
    if ((page ?? []).length < SCAN_PAGE) break;
  }
  return { touches: touchesFromObservations(rows, { now }), via: 'scan' };
}
