// A first look at a new person (GET-1322): seconds after Google connects, a written profile of them
// from their mail's headers and snippets and their calendar, the way Fyxer greets a new user. No
// email body is read. The counting is code: who they write with and how much, the companies behind
// those addresses, the meetings that repeat and how often. One model call then writes it up, in the
// About you page's own shape, so the page the hourly writer keeps from calls builds on it.

import { isFreeEmailDomain } from '../utils/identity.js';

const ADDRESS = /([^\s<>,;"']+@[^\s<>,;"'.]+\.[^\s<>,;"']+)/g;
const NAMED = /^\s*"?([^"<]*?)"?\s*<([^>]+)>\s*$/;
const AUTOMATED = /^(no-?reply|noreply|notifications?|mailer-daemon|bounce|updates?|news(letter)?|info|support|hello|team|calendar-notification|do-not-reply)\b/i;
const DAY = 86_400_000;

/** "Ada Lovelace <ada@x.com>, bob@y.com" → [{ name, email }]. Pure. */
export function parseAddresses(value) {
  const list = Array.isArray(value) ? value : String(value ?? '').split(/,(?![^<]*>)/);
  const out = [];
  for (const raw of list) {
    const s = typeof raw === 'string' ? raw : (raw?.email ? `${raw.name ?? ''} <${raw.email}>` : '');
    const named = NAMED.exec(s);
    if (named) { out.push({ name: named[1].trim() || null, email: named[2].trim().toLowerCase() }); continue; }
    for (const m of s.matchAll(ADDRESS)) out.push({ name: null, email: m[1].toLowerCase() });
  }
  return out.filter((a) => a.email.includes('@'));
}

const domainOf = (email) => String(email).split('@')[1] ?? '';
const companyOf = (domain) => {
  const base = domain.split('.').slice(-2, -1)[0] ?? domain;
  return base ? base.charAt(0).toUpperCase() + base.slice(1) : domain;
};

/** "every week", "every 2 weeks", "every month", from the median gap in days. Pure. */
export function cadenceOf(dates) {
  const ts = [...new Set(dates.map((d) => Date.parse(d)).filter(Number.isFinite))].sort((a, b) => a - b);
  if (ts.length < 2) return null;
  const gaps = ts.slice(1).map((t, i) => (t - ts[i]) / DAY).sort((a, b) => a - b);
  const g = gaps[Math.floor(gaps.length / 2)];
  if (g <= 1.5) return 'daily';
  if (g <= 9) return 'weekly';
  if (g <= 18) return 'every two weeks';
  if (g <= 40) return 'monthly';
  return null;
}

/**
 * The digest the model writes from. `me` { email, name, emails: [other addresses of theirs] };
 * `messages` [{ from, to, cc, subject, snippet, date }] (headers only); `events` Google events
 * [{ summary, start, attendees, recurringEventId }]. Pure.
 */
export function firstLookDigest({ me, messages = [], events = [], now = Date.now() }) {
  const mine = new Set([me?.email, ...(me?.emails ?? [])].filter(Boolean).map((e) => String(e).toLowerCase()));
  const ownDomain = me?.email && !isFreeEmailDomain(domainOf(me.email)) ? domainOf(me.email) : null;
  const people = new Map();   // email → { name, email, sent, received, meetings }
  const person = (a) => {
    if (!a?.email || mine.has(a.email) || AUTOMATED.test(a.email.split('@')[0])) return null;
    const p = people.get(a.email) ?? { name: null, email: a.email, sent: 0, received: 0, meetings: 0 };
    if (a.name && !p.name && !a.name.includes('@')) p.name = a.name;
    people.set(a.email, p);
    return p;
  };
  const subjects = [];
  for (const m of messages) {
    const from = parseAddresses(m.from)[0];
    const fromMe = from && mine.has(from.email);
    const others = fromMe ? [...parseAddresses(m.to), ...parseAddresses(m.cc)] : [from];
    for (const a of others) { const p = person(a); if (p) p[fromMe ? 'sent' : 'received']++; }
    // Subjects of conversations with a person, not of newsletters: one side wrote, or someone wrote to us by name.
    if (m.subject && (fromMe || (from && person(from)))) subjects.push({ date: String(m.date ?? '').slice(0, 10), subject: String(m.subject).slice(0, 120), snippet: String(m.snippet ?? '').replace(/\s+/g, ' ').slice(0, 140), fromMe: !!fromMe });
  }
  // Meetings: the ones that repeat, with whom and how often; then the people they meet most.
  const series = new Map();
  for (const e of events) {
    const start = e.start?.dateTime ?? e.start?.date ?? e.start;
    if (!start || Date.parse(start) > now) continue;
    const attendees = (e.attendees ?? []).map((a) => ({ name: a.displayName ?? null, email: String(a.email ?? '').toLowerCase() })).filter((a) => a.email && !a.email.endsWith('resource.calendar.google.com'));
    const withOthers = attendees.filter((a) => !mine.has(a.email));
    if (!withOthers.length) continue;
    for (const a of withOthers) { const p = person(a); if (p) p.meetings++; }
    const key = e.recurringEventId || String(e.summary ?? '').trim().toLowerCase();
    if (!key) continue;
    const s = series.get(key) ?? { title: String(e.summary ?? '').trim() || 'Meeting', dates: [], with: new Map() };
    s.dates.push(start);
    for (const a of withOthers) s.with.set(a.email, a.name ?? a.email);
    series.set(key, s);
  }
  const recurring = [...series.values()].filter((s) => s.dates.length >= 2)
    .map((s) => ({ title: s.title, times: s.dates.length, cadence: cadenceOf(s.dates), first: s.dates.slice().sort()[0].slice(0, 10), last: s.dates.slice().sort().at(-1).slice(0, 10), with: [...s.with.values()].slice(0, 6) }))
    .sort((a, b) => b.times - a.times).slice(0, 12);
  const ranked = [...people.values()].map((p) => ({ ...p, weight: p.sent * 3 + p.received + p.meetings * 4 }))
    .filter((p) => p.sent > 0 || p.meetings > 0).sort((a, b) => b.weight - a.weight).slice(0, 20);
  const companies = new Map();
  for (const p of ranked) {
    const d = domainOf(p.email);
    if (!d || isFreeEmailDomain(d) || d === ownDomain) continue;
    const c = companies.get(d) ?? { domain: d, name: companyOf(d), people: [] };
    c.people.push(p.name ?? p.email);
    companies.set(d, c);
  }
  return {
    me: { name: me?.name ?? null, email: me?.email ?? null, own_domain: ownDomain, free_address: !ownDomain },
    people: ranked.map(({ weight, ...p }) => p),
    companies: [...companies.values()].slice(0, 12),
    recurring,
    recent_subjects: subjects.sort((a, b) => b.date.localeCompare(a.date)).slice(0, 30),
    counted: { messages: messages.length, events: events.length },
  };
}

const SHAPE = `# <Full name>

<One sentence: who they are and what they spend their time on.>

## Ventures
- **<Venture>**: <what it is, ≤12 words>. With <people, comma separated> (<their company, when it is another one>).

## People around them
- **<Name>**: <who they are to this person: a co-founder, a client, a regular call, an investor>, <how often they talk>.

## Working on now
<1-4 bullets from the latest subjects and meetings.>`;

/** The prompt for the first look. Pure. */
export function buildFirstLookPrompt({ name, email = null, digest }) {
  const system = `You write the first private profile a sales memory keeps about one of its new users, from their
email headers, short previews and calendar only (no email bodies). It greets them right after they connect
Google, so it should feel like you already know their working life.

Rules: every line comes from the data given. Name people and companies only as the data shows them.
A recurring meeting says how often ("every two weeks"). When the data does not make something clear
(their role, their company), say plainly what is and is not known, in one short line, and move on.
Several ventures are each their own; never fold them into one company. Short, plain, fact first.
English. Markdown in exactly this shape:

${SHAPE}

Answer with the page only.`;
  const user = `Person: ${name ?? email ?? 'this person'}${email ? ` <${email}>` : ''}

DATA (last 90 days; counts are emails they sent to / received from someone, and meetings with them)
${JSON.stringify(digest, null, 1)}`;
  return { system, user };
}
