// Who a call is with decides what is read from it (GET-1147). Before the fact pass, one small read
// of the call itself (its title, who is on it, samples of what was said) places it in a group, and
// the group says what to extract. Nothing is looked up: a backfill of a year of calls has nothing
// marked, and a friend on Tuesday can be a buyer on Thursday, so the verdict belongs to the call.
//
// The groups below are every workspace's defaults. A workspace adds its own items to one ("their
// fund's check size") or a group of its own, in extraction_groups; mergeGroups lays those over the
// defaults. Internal calls (only our team on them) never come here: they keep the internal summary.
//
// Pure, apart from loadExtractionGroups.

import { CLAIM_CATEGORY_KEYS, normalizeClaimCategory } from '../db/claimCategories.js';

/** The group a call falls back to when the read fails or is unsure: today's behaviour, everything. */
export const FALLBACK_GROUP = 'prospect';
/** Below this the read is unsure, and the call is read as FALLBACK_GROUP. */
export const CONFIDENCE_FLOOR = 0.6;

const MAX_ITEMS = 30;
const MAX_GROUPS = 20;
const KEY = /^[a-z][a-z0-9_]{1,39}$/;

/**
 * categories: the claim categories filed from this kind of call. insights: the call-insights pass
 * (what the conversation teaches us). about_us: what they said about us. ours: our own commitments.
 */
export const DEFAULT_EXTRACTION_GROUPS = Object.freeze([
  {
    key: 'prospect', label: 'Prospect',
    description: 'Someone we are selling to who has not bought yet: discovery, demos, pricing, negotiation.',
    categories: [...CLAIM_CATEGORY_KEYS], insights: true, about_us: true, ours: true,
  },
  {
    key: 'customer', label: 'Customer',
    description: 'Someone who already pays us: onboarding, training, support, account reviews, renewals and expansion.',
    categories: [...CLAIM_CATEGORY_KEYS], insights: true, about_us: true, ours: true,
  },
  {
    key: 'partner', label: 'Partner',
    description: 'A partner, agency, reseller or integration we work with to reach or serve customers.',
    categories: ['relationship', 'requirement', 'tech_stack', 'staff_change', 'firmographic', 'timeline', 'blocker', 'general'],
    insights: true, about_us: true, ours: true,
  },
  {
    key: 'vendor', label: 'Vendor',
    description: 'A company selling something to us: their sales call, our evaluation of their tool, our account with them.',
    categories: ['relationship', 'timeline', 'general'], insights: false, about_us: false, ours: true,
  },
  {
    key: 'investor', label: 'Investor',
    description: 'An investor or advisor: fundraising, investor updates, board talk or advice on the business.',
    categories: ['relationship', 'preference', 'general'], insights: true, about_us: true, ours: true,
  },
  {
    // `relationship` is where the extractor already files what someone offered us and the
    // introductions they can make: a network contact's intros and asks.
    key: 'network', label: 'Network',
    description: 'Someone in our professional network: a former colleague, a founder friend, a connector. Intros, asks, advice.',
    categories: ['relationship'], insights: true, about_us: false, ours: true,
  },
  {
    // Personal memory is complete (founder ruling, 2026-11-03): a friend's news is kept, private to the
    // person whose call it was until they share it. Never a buying signal.
    key: 'friend', label: 'Friend',
    description: 'A personal friend or family, talking about life, not work.',
    focus: 'Their news, plans, offers, moves and dates worth remembering.',
    categories: ['relationship', 'goal', 'preference', 'staff_change', 'general'], insights: false, about_us: false, ours: true,
  },
  {
    key: 'candidate', label: 'Candidate',
    description: 'Hiring: an interview with a candidate, or a talk with a recruiter.',
    focus: 'Their background, what they want, their offers and their timing.',
    categories: ['relationship', 'goal', 'preference', 'staff_change', 'timeline', 'general'], insights: false, about_us: false, ours: true,
  },
  {
    // A company one of us also runs or works in (memory roadmap, Phase 0): its colleagues, customers
    // and pipeline are kept to the person whose call it was, never read as our sale, coached or put
    // in Insights. The workspace names those companies as the group's items, which the read sees.
    key: 'other_business', label: 'Other business',
    description: 'About a different company one of us also runs or works in: its colleagues, its customers, its pipeline. Not a sale for us.',
    focus: 'What happened in that business, for the person whose call it was.',
    categories: ['relationship', 'goal', 'timeline', 'requirement', 'general'], insights: false, about_us: false, ours: true,
  },
  {
    // On our team, whatever their email says (a co-founder on a personal address). Never read as a
    // buyer: their words are ours, and on a call with an outsider what our team decided is kept.
    key: 'teammate', label: 'Teammate', team: true,
    description: 'Someone on our own team: a co-founder, an employee, a contractor working for us.',
    categories: [], insights: false, about_us: false, ours: true,
  },
].map(g => Object.freeze({ ...g, team: g.team === true, builtin: true, items: [] })));

/** The group whose people are ours (TEAM_GROUP), never read as buyers. */
export const TEAM_GROUP = 'teammate';

const clean = (s, max) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

/** A list of items as stored: [{ id, text }], trimmed, deduped, capped. */
export function normalizeItems(items) {
  const seen = new Set();
  const out = [];
  for (const it of Array.isArray(items) ? items : []) {
    const text = clean(typeof it === 'string' ? it : it?.text, 200);
    if (!text || seen.has(text.toLowerCase())) continue;
    seen.add(text.toLowerCase());
    out.push({ id: clean(it?.id, 40) || text.toLowerCase().replace(/[^a-z0-9]+/g, '_').slice(0, 40), text });
    if (out.length >= MAX_ITEMS) break;
  }
  return out;
}

/** Only categories the extractor knows. */
export function normalizeCategories(categories) {
  const known = new Set(CLAIM_CATEGORY_KEYS);
  return [...new Set((Array.isArray(categories) ? categories : []).filter(c => known.has(c)))];
}

/** A workspace's own group, checked: null when it can't be one. Its key never takes a default's. */
export function normalizeCustomGroup(input) {
  const key = clean(input?.key, 40).toLowerCase();
  const label = clean(input?.label, 60);
  const description = clean(input?.description, 300);
  if (!KEY.test(key) || !label || !description) return null;
  if (DEFAULT_EXTRACTION_GROUPS.some(g => g.key === key)) return null;
  return {
    key, label, description, builtin: false,
    categories: normalizeCategories(input?.categories),
    items: normalizeItems(input?.items),
    insights: input?.insights !== false, about_us: input?.about_us === true, ours: input?.ours !== false,
  };
}

/**
 * The workspace's groups: the defaults, each with the items the workspace added and what it switched
 * (`changed` says so), then its own groups (archived ones left out). `rows` are extraction_groups rows.
 */
export function mergeGroups(rows) {
  const list = Array.isArray(rows) ? rows : [];
  const byKey = new Map(list.map(r => [r.key, r]));
  // A default takes what the workspace switched (a null column keeps the default). A teammate's
  // group is never read as a buyer, so nothing on it is switched.
  const defaults = DEFAULT_EXTRACTION_GROUPS.map(g => {
    const row = byKey.get(g.key);
    const set = (v) => (!g.team && typeof v === 'boolean' ? v : null);
    return {
      ...g,
      categories: !g.team && Array.isArray(row?.categories) ? normalizeCategories(row.categories) : [...g.categories],
      insights: set(row?.insights) ?? g.insights,
      about_us: set(row?.about_us) ?? g.about_us,
      items: g.team ? [] : normalizeItems(row?.items),
      changed: !g.team && (Array.isArray(row?.categories) || typeof row?.insights === 'boolean' || typeof row?.about_us === 'boolean'),
    };
  });
  const own = list.filter(r => !r.archived_at).map(normalizeCustomGroup).filter(Boolean).slice(0, MAX_GROUPS);
  return [...defaults, ...own];
}

/** The workspace's groups from extraction_groups; the defaults when it has none or the table isn't there. */
export async function loadExtractionGroups(supabase, workspaceId) {
  const { data, error } = await supabase.from('extraction_groups')
    .select('key, label, description, categories, items, insights, about_us, ours, archived_at')
    .eq('workspace_id', workspaceId);
  if (error) {
    if (error.code === '42P01' || error.code === 'PGRST205') return mergeGroups([]);
    throw error;
  }
  return mergeGroups(data);
}

/** What the read sees of a long call: the opening, and a stretch from the middle, where a catch-up turns to business. */
export function sampleCall(text, { opening = 2500, middle = 1500 } = {}) {
  const t = String(text ?? '');
  if (t.length <= opening + middle) return t;
  const at = Math.floor(t.length / 2) - Math.floor(middle / 2);
  return `${t.slice(0, opening)}\n[…]\n${t.slice(at, at + middle)}`;
}


/**
 * The read. `roster`: the people on the call from outside, as { name, company, email }, numbered in
 * this order. `ourTeam`: our own people on it, by name. An outsider's email domain is part of the
 * call, not a lookup: a gmail address and a fund's domain say different things.
 */
export function buildRelationshipPrompt({ title = null, roster = [], ourTeam = [], transcript = '', groups = DEFAULT_EXTRACTION_GROUPS, ourCompany = null, context = '', given = [] }) {
  const people = roster.length
    ? roster.map((p, i) => `${i + 1}. ${p.name || 'Unknown'}${p.company ? ` (${p.company})` : ''}${p.email ? ` <${p.email}>` : ''}`).join('\n')
    : '(none left to place)';
  // People whose relationship we set by hand (GET-1157): fixed, never re-placed. The read may only
  // say the call contradicts one.
  const labelOf = (k) => groups.find(g => g.key === k)?.label ?? k;
  const known = given.length
    ? `\n\nALREADY SET BY US (fixed, do not place them again):\n${given.map(p => `- ${p.name || 'Unknown'}${p.company ? ` (${p.company})` : ''}: ${labelOf(p.group)}`).join('\n')}\nIf what was said clearly contradicts one of these (a sales call with someone set as a friend), say so in "conflict" in one short sentence; otherwise "conflict" is null.`
    : '';
  // A group's items name what belongs in it ("Lumen Labs" under Other business), so the read sees them.
  const list = groups.map(g => `${g.key}: ${g.label}. ${g.description}${g.items?.length ? ` Includes: ${g.items.map(i => i.text).join('; ')}.` : ''}`).join('\n');
  return `Who is this call with, for us? Read only what is here: the title, who is on it, and what was said.

GROUPS:
${list}

Give each person from outside their own group: one call can hold a prospect and a co-founder of ours on a personal address. Then the ONE group the call is mostly about. A friendly tone is not friendship: a warm call about buying our product is a prospect. Talk about a job at their company is not hiring unless someone is being hired.

SPEAKING FOR ANOTHER COMPANY: when someone on our team speaks as part of a company that is not ${ourCompany ? `"${ourCompany}"` : 'our own'} (they say "our pipeline at X", plan, hire or sell for X, X's colleagues talk to them as one of their own), name that company in "speaks_for" with the shortest verbatim quote that shows it; the people from it are "other_business". Meeting someone FROM a company is not speaking for it. Otherwise "speaks_for" is null.

TITLE: ${title || '(none)'}

OUR TEAM ON THE CALL: ${ourTeam.length ? ourTeam.join(', ') : '(not known)'}${ourCompany ? `\nOUR COMPANY: ${ourCompany}` : ''}${context ? `\n\nWHAT WE KNOW ABOUT US:\n${context}` : ''}

PEOPLE FROM OUTSIDE:
${people}${known}

WHAT WAS SAID:
${sampleCall(transcript)}

If there is nothing to go on but a title or a calendar invite (no conversation), set "thin": true and "why": null.

Answer with ONLY this JSON: {"call":"<group key>","people":[{"n":<number>,"group":"<group key>"}],"confidence":<0 to 1>,"why":"<one short sentence>","thin":false,"speaks_for":null or {"company":"<name>","quote":"<verbatim>"}${given.length ? ',"conflict":null' : ''}}`;
}

/**
 * The read's answer as a verdict. `read` is what the model said the call is; `group` is what it is
 * read as (the fallback when the answer is unusable or unsure). `people[i]` is the i-th outsider's
 * group, the call's when the model named none; the fallback when unsure, except someone named as
 * ours, who is never read as a buyer.
 */
const flat = (t) => String(t ?? '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
/** Whether a quote is in the text, ignoring case, punctuation and line breaks. Pure. */
export const quoteIn = (quote, text) => { const q = flat(quote); return q.length >= 4 && flat(text).includes(q); };

export function parseRelationship(text, groups = DEFAULT_EXTRACTION_GROUPS, count = 0, transcript = '', ourNames = []) {
  const keys = new Set(groups.map(g => g.key));
  const valid = (k) => (typeof k === 'string' && keys.has(k.trim()) ? k.trim() : null);
  let reply = null;
  try { reply = JSON.parse(String(text ?? '').match(/\{[\s\S]*\}/)?.[0] ?? 'null'); } catch { reply = null; }
  const named = Array.from({ length: count }, (_, i) => valid((Array.isArray(reply?.people) ? reply.people : []).find(p => Number(p?.n) === i + 1)?.group));
  // The call is an outsider's: a call the model calls ours takes its most common outside group.
  let read = valid(reply?.call ?? reply?.group);
  // A call the model calls ours takes its most common outside group. When there is none, it is ours:
  // read as nobody's buyer, never as the fallback, which would extract everything. The surer the
  // model is that everyone is a colleague, the less is filed (memory roadmap, Phase 0).
  if (read === TEAM_GROUP) {
    const outside = named.filter(k => k && k !== TEAM_GROUP);
    read = outside.sort((a, b) => outside.filter(k => k === b).length - outside.filter(k => k === a).length)[0] ?? TEAM_GROUP;
  }
  const confidence = Number.isFinite(Number(reply?.confidence)) ? Math.max(0, Math.min(1, Number(reply.confidence))) : 0;
  // Nothing to read but a title or an invite (GET-1157): no reason worth showing.
  const thin = reply?.thin === true || isThinReason(reply?.why);
  const why = thin ? null : (clean(reply?.why, 200) || null);
  const conflict = clean(reply?.conflict, 200) || null;
  // Unsure is a mark, not a reroute (backfill of 2026-11-03: 35 of 69 email threads came back at
  // 0.2 to 0.5, mostly "network" or "partner", and reading each as a prospect filed buying signals on
  // friends of friends). What the model read stands, marked unsure for a person to check; only no
  // answer at all reads as the fallback.
  const unsure = !read || confidence < CONFIDENCE_FLOOR;
  const group = read ?? FALLBACK_GROUP;
  // Who on our team spoke for another company (GET-1147): kept only when it passes speaksForCheck.
  const sf = reply?.speaks_for;
  const speaksFor = speaksForCheck({ company: sf?.company, quote: sf?.quote }, { transcript, ourNames });
  return {
    group, read, confidence: read ? confidence : 0, why, unsure, speaks_for: speaksFor, thin, conflict,
    // A person the model named as ours stays ours; one it named nothing takes the call's group.
    people: named.map(k => (k === TEAM_GROUP ? TEAM_GROUP : (k ?? group))),
  };
}

// "We" and "our", in the languages our calls are in. A quote that names a company without one of
// these shows someone talking ABOUT it, not FOR it.
const WE = /\b(we|we're|we've|we'll|our|ours|us|wir|unser|unsere|unseren|unserem|unserer|uns|root|notre|nos|nosotros|nuestro|nuestra)\b/i;

/**
 * A "spoke for another company" claim, checked in code (GET-1147): the quote is really in the call,
 * it names the company, it speaks as "we"/"our", and the company is not one of our own names (a
 * mishearing like "Rout" is us, not another business). -> { company, quote } or null. Pure.
 */
export function speaksForCheck({ company, quote } = {}, { transcript = '', ourNames = [] } = {}) {
  const c = clean(company, 80), q = clean(quote, 200);
  if (!c || !q || !quoteIn(q, transcript)) return null;
  if (!flat(q).includes(flat(c)) || !WE.test(q)) return null;
  const ours = (ourNames ?? []).map(flat).filter(n => n.length >= 3);
  const fc = flat(c);
  if (ours.some(n => n === fc || fc.includes(n) || n.includes(fc) || soundsAlike(n, fc))) return null;
  return { company: c, quote: q };
}

/** Two names one edit or a vowel apart ("opennews" / "root"). Pure. */
function soundsAlike(a, b) {
  const squash = (s) => s.replace(/\s+/g, '').replace(/[aeiouy]+/g, 'a');
  const x = squash(a), y = squash(b);
  if (x === y) return true;
  if (Math.abs(x.length - y.length) > 1) return false;
  let i = 0, j = 0, edits = 0;
  while (i < x.length && j < y.length) {
    if (x[i] === y[j]) { i++; j++; continue; }
    if (++edits > 1) return false;
    if (x.length > y.length) i++; else if (y.length > x.length) j++; else { i++; j++; }
  }
  return edits + (x.length - i) + (y.length - j) <= 1;
}

const isEverything = (g) => CLAIM_CATEGORY_KEYS.every(c => g.categories.includes(c));

/** The categories a group files. Items of its own may land in `general`, so a group with items keeps it. */
export function allowedCategories(group) {
  const set = new Set(group?.categories ?? []);
  if (group?.items?.length) set.add('general');
  return set;
}

/** Whether a person in this group is read at all. */
export function readsFacts(group) {
  return !!group && !group.team && (allowedCategories(group).size > 0 || group.about_us === true || group.ours === true);
}

/**
 * Who on the call is read, and how (pure). Teammates join our side; outsiders in a group that reads
 * nothing (a friend, a candidate) are left out. `decisions`: two or more of our team are on it, so what
 * we decided between ourselves is kept too.
 */
export function roomPlan({ participants = [], verdict, groups = DEFAULT_EXTRACTION_GROUPS, ourNames = [] }) {
  const byKey = new Map(groups.map(g => [g.key, g]));
  const fallback = byKey.get(FALLBACK_GROUP);
  const placed = participants.map((p, i) => ({ ...p, group: byKey.get(verdict?.people?.[i] ?? verdict?.group) ?? fallback }));
  const team = placed.filter(p => p.group.team);
  const readers = placed.filter(p => readsFacts(p.group));
  const names = [...new Set([...ourNames, ...team.map(p => p.name).filter(Boolean)])];
  return {
    group: byKey.get(verdict?.group) ?? fallback,
    readers, ourNames: names,
    insights: placed.some(p => !p.group.team && p.group.insights),
    decisions: names.length >= 2,
    // memory (GET-1152): everyone from outside reads as one of us. Nothing is extracted, but the
    // conversation is ours, so it still gets our record of it and its mentions.
    teamOnly: placed.length > 0 && team.length === placed.length,
  };
}

const groupLine = (g) => {
  const allowed = [...allowedCategories(g)];
  return isEverything(g) ? 'every category' : allowed.length ? `only ${allowed.join(', ')}` : 'no facts';
};

const DECISIONS = `OUR TEAM ON THIS CALL DECIDED SOMETHING? Several of our team are on it. A decision our own team made between ourselves during the call (a choice we committed to: what we build, charge, offer or do next; not a promise to them) is also recorded with home "our_side", category "our_decision", with "quote" (our words, verbatim) and "speaker". A promise one of us made to another of us, not to them ("I'll update the deck tonight"), is category "commitment" with "to": "us".`;

/**
 * What the room adds to the extraction prompt. '' for a room of people whose group files everything,
 * with nothing added and no team decisions to keep, so such a call is read exactly as before.
 */
export function roomCriteria(readers = [], { decisions = false } = {}) {
  const groups = [...new Map(readers.map(r => [r.group.key, r.group])).values()];
  const parts = [];
  if (groups.length === 1) {
    const g = groups[0];
    if (!isEverything(g)) {
      parts.push(`WHO THIS CALL IS WITH: ${g.label}. ${g.description}${g.focus ? `\nKeep: ${g.focus}` : ''}
${allowedCategories(g).size
    ? `Record facts only in these categories: ${[...allowedCategories(g)].join(', ')}. This is not a sale: no buying signals, budget, objections or deal stages.`
    : 'Record no facts about them: this is not a sale.'}`);
    }
  } else if (groups.length > 1) {
    parts.push(`WHO EACH PERSON IS (record a fact about a person only in their categories):
${readers.map((r, i) => `${i + 1}. ${r.name || 'Unknown'}: ${r.group.label}, ${groupLine(r.group)}${r.group.focus ? ` (keep: ${r.group.focus})` : ''}`).join('\n')}`);
  }
  for (const g of groups) {
    if (g.items?.length) parts.push(`ALSO LOOK FOR${groups.length > 1 ? ` (${g.label})` : ''}, IN THIS CALL:\n${g.items.map(i => `- ${i.text}`).join('\n')}`);
  }
  if (decisions) parts.push(DECISIONS);
  return parts.length ? `\n\n${parts.join('\n\n')}` : '';
}

/** One group's prompt addition: a room of one. */
export const groupCriteria = (group, opts) => (group ? roomCriteria([{ name: null, group }], opts) : '');

/**
 * A read's routed facts, held to who each is about. A claim's `person` (its number on the roster)
 * picks the group; one with none takes the first reader's. Categories are compared normalised, as
 * they are filed, and a room where everyone's group files everything is not filtered at all.
 */
export function factsForPeople({ claims = [], aboutUs = [], ours = [] }, readers = [], { decisions = false } = {}) {
  if (!readers.length) return { claims, aboutUs, ours };
  const groups = readers.map(r => r.group);
  const claimsKept = groups.every(isEverything) ? claims : claims.filter(c => {
    const g = groups[Number(c?.person) - 1] ?? groups[0];
    return allowedCategories(g).has(normalizeClaimCategory(c?.category));
  });
  return {
    claims: claimsKept,
    aboutUs: groups.some(g => g.about_us) ? aboutUs : [],
    ours: decisions || groups.some(g => g.ours) ? ours : [],
  };
}

/** One group's filter: a room of one. */
export const factsForGroup = (read, group, opts) => (group ? factsForPeople(read, [{ group }], opts) : read);

// ── An account's relationship (GET-1147) ────────────────────────────────────────────────────────
// What the personal account and contact pages are shaped by: the group the agent gave this
// account's people on the latest call with them. A teammate's place is never an account's
// relationship. Nothing is marked by hand; a newer call can change it.

const SALES = new Set(['prospect', 'customer']);
/** Whether a group is a selling relationship, which keeps the sales page as it is. */
export const isSalesGroup = (key) => !key || SALES.has(key);

/**
 * The relationship from call verdicts (newest first): for the first verdict that placed one of
 * `ids`, that person's group. Pure. Null when no call placed any of them.
 */
export function relationshipFromVerdicts(rows = [], ids = [], groups = DEFAULT_EXTRACTION_GROUPS) {
  const want = new Set(ids.map(String));
  const byKey = new Map(groups.map(g => [g.key, g]));
  for (const r of rows) {
    const contacts = Array.isArray(r.contact_ids) ? r.contact_ids : [];
    const people = Array.isArray(r.people) ? r.people : [];
    for (let i = 0; i < contacts.length; i++) {
      if (!want.has(String(contacts[i]))) continue;
      const g = byKey.get(people[i] ?? r.group_key);
      if (!g || g.team) continue;
      return { group: g.key, label: g.label, at: r.occurred_at ?? null, title: r.title ?? null, unsure: !!r.unsure };
    }
  }
  return null;
}

// ── A person's relationship, set by hand (GET-1157) ───────────────────────────────────────────
// The founder's ruling of 2026-11-04: a relationship can be set per person, and it sticks. Every
// call they are on reads them as it; Teammate puts them on our side. Nothing set: the agent's read.

/** The call's group from its people's: the most common outside one, else the first. Pure. */
export function callGroupOf(people, groups = DEFAULT_EXTRACTION_GROUPS) {
  const team = new Set(groups.filter(g => g.team).map(g => g.key));
  const outside = people.filter(k => !team.has(k));
  const pool = outside.length ? outside : people;
  const count = (k) => pool.filter(x => x === k).length;
  return [...pool].sort((a, b) => count(b) - count(a))[0] ?? null;
}

/**
 * The relationships set on these people: Map contactId -> { group, set_at }. Empty when none, when
 * the table isn't there yet, or when it can't be read: the agent's read is the default.
 */
export async function loadSetRelationships(supabase, workspaceId, contactIds = []) {
  const list = [...new Set(contactIds.filter(Boolean).map(String))];
  const out = new Map();
  if (!list.length) return out;
  try {
    // '*': a database before the proposals columns (GET-1159) still reads.
    const { data, error } = await supabase.from('contact_relationships')
      .select('*').eq('workspace_id', workspaceId).in('contact_id', list);
    if (error) return out;
    for (const r of data ?? []) {
      // A bulk sender is not a person: nothing set, nothing proposed.
      if (r.status === 'ignored') continue;
      out.set(String(r.contact_id), { group: r.group_key, set_at: r.set_at ?? null, status: r.status ?? 'set', confidence: r.confidence ?? null });
    }
  } catch { /* unreadable: nothing set */ }
  return out;
}

/**
 * A verdict with what was set laid over it (pure): each person with a relationship set takes it,
 * whatever the verdict said. `known` keys outside `groups` are ignored (an archived group).
 * `all` says every person on the call had one set.
 */
export function applySetRelationships(verdict, contactIds = [], known = new Map(), groups = DEFAULT_EXTRACTION_GROUPS) {
  const keys = new Set(groups.map(g => g.key));
  const setOf = (i) => { const s = known.get(String(contactIds[i] ?? '')); return s && keys.has(s.group) ? s.group : null; };
  const people = contactIds.map((_, i) => setOf(i) ?? verdict?.people?.[i] ?? verdict?.group ?? FALLBACK_GROUP);
  const all = contactIds.length > 0 && contactIds.every((_, i) => !!setOf(i));
  const anySet = contactIds.some((_, i) => !!setOf(i));
  if (!anySet) return { ...verdict, all: false };
  const group = all ? callGroupOf(people, groups) : (verdict?.group ?? callGroupOf(people, groups));
  return { ...verdict, people, group, all };
}

// A "reason" that only says there was nothing to read: shown as "Not enough to read", never as a reason.
const THIN = /\b(only|just)\b.{0,30}\b(calendar|invite|invitation|title|subject)\b|\bno (transcript|conversation|content|notes)\b|\bnothing (was )?(said|discussed)\b/i;
/** Whether a read's reason is boilerplate for "nothing to read". Pure. */
export const isThinReason = (why) => typeof why === 'string' && THIN.test(why);

/**
 * Whether a kept verdict is a read that never happened (GET-1157): the model errored (credits out,
 * provider down) or gave no usable answer, and the call was filed as the fallback. Older rows,
 * written before read_failed existed, are told by an agent verdict with nothing read. Pure.
 */
export const isNotRead = (row) => !!row && (row.read_failed === true || (row.decided_by !== 'person' && !row.read_key && !row.thin));

/**
 * The facts a call filed that its people's groups, as they stand now, would not have filed (pure,
 * GET-1157): a buying signal on someone now set as a teammate, a deal fact on a friend. Each claim
 * is held to the person it is on (entity_id), else the person who voiced it (a company fact); a
 * company fact voiced by nobody on the call stands if any outsider's group files its category. Our
 * own side's facts (metadata.side 'ours': what we promised, what we decided) are never retired.
 * `claims`: [{ id, entity_id, value }]. Returns the ids to retire.
 */
export function claimsOffGroup(claims = [], { contactIds = [], people = [], groups = DEFAULT_EXTRACTION_GROUPS } = {}) {
  const byKey = new Map(groups.map(g => [g.key, g]));
  const groupAt = new Map(contactIds.map((id, i) => [String(id ?? ''), byKey.get(people[i])]).filter(([id, g]) => id && g));
  const outside = [...groupAt.values()].filter(g => !g.team);
  const files = (g, cat) => !!g && !g.team && allowedCategories(g).has(cat);
  return claims.filter(c => {
    const meta = c?.value?.metadata ?? {};
    if (meta.side === 'ours') return false;
    const cat = normalizeClaimCategory(c?.value?.category);
    const g = groupAt.get(String(c?.entity_id ?? '')) ?? groupAt.get(String(meta.voiced_by_contact_id ?? ''));
    if (g) return !files(g, cat);
    return !outside.some(o => files(o, cat));
  }).map(c => c.id);
}

/**
 * Retire what a call filed that its people's groups no longer allow (GET-1157), when a person's
 * relationship is set or a call is corrected: claims get invalid_at (never deleted) with
 * metadata.retired_for_relationship naming the call, and what was said about us is retired when no
 * one on the call is in a group that keeps it. A re-read of the call then files what the new
 * groups do keep. Returns { claims, about_us } counts.
 */
export async function retireOffGroupClaims(supabase, workspaceId, sourceRef, { contactIds = [], people = [], groups = DEFAULT_EXTRACTION_GROUPS } = {}) {
  if (!sourceRef) return { claims: 0, about_us: 0 };
  const at = new Date().toISOString();
  const { data, error } = await supabase.from('claims').select('id, entity_id, value')
    .eq('workspace_id', workspaceId).gte('property', 'note.').lt('property', 'note/')
    .eq('value->metadata->>source_ref', sourceRef).is('invalid_at', null).limit(500);
  if (error) throw new Error(`retireOffGroupClaims: ${error.message}`);
  const off = new Set(claimsOffGroup(data ?? [], { contactIds, people, groups }));
  let claims = 0;
  for (const c of (data ?? []).filter(x => off.has(x.id))) {
    const value = c.value ?? {};
    const metadata = { ...(value.metadata ?? {}), retired_for_relationship: { source_ref: sourceRef, at } };
    const { error: e } = await supabase.from('claims').update({ invalid_at: at, value: { ...value, metadata } })
      .eq('id', c.id).eq('workspace_id', workspaceId).is('invalid_at', null);
    if (e) throw new Error(`retireOffGroupClaims: ${e.message}`);
    claims++;
  }
  const byKey = new Map(groups.map(g => [g.key, g]));
  const keepsAboutUs = people.some(k => { const g = byKey.get(k); return !!g && !g.team && g.about_us === true; });
  let aboutUs = 0;
  if (!keepsAboutUs) {
    const { data: gone, error: e } = await supabase.from('about_us_claims').update({ retired_at: at })
      .eq('workspace_id', workspaceId).eq('source_ref', sourceRef).is('retired_at', null).select('id');
    if (e && !['42P01', 'PGRST205', '42703'].includes(e.code)) throw new Error(`retireOffGroupClaims: ${e.message}`);
    aboutUs = (gone ?? []).length;
  }
  return { claims, about_us: aboutUs };
}

/**
 * Whether a call can be read again by the worker's routing re-read sweep: the meeting sources it
 * can re-run by id, and email. Anything else takes a new relationship from its next read. Pure.
 */
export const canRereadCall = (sourceRef) => /^source:\/\/(fireflies|granola|wispr|fellow|ringcentral|gmail)\//i.test(String(sourceRef ?? ''));

/** The relationship of an account or person from its ids (the account and its people). Null when none, or no table yet. */
export async function loadRelationship(supabase, workspaceId, ids = []) {
  const list = [...new Set(ids.filter(Boolean).map(String))];
  if (!list.length) return null;
  // A relationship someone set on one of them comes first (GET-1157): the newest set, teammates aside.
  const set = await loadSetRelationships(supabase, workspaceId, list);
  if (set.size) {
    const groups = await loadExtractionGroups(supabase, workspaceId).catch(() => mergeGroups([]));
    const byKey = new Map(groups.map(g => [g.key, g]));
    const picked = [...set.values()].map(s => ({ ...s, g: byKey.get(s.group) })).filter(s => s.g && !s.g.team)
      .sort((a, b) => String(b.set_at ?? '').localeCompare(String(a.set_at ?? '')))[0];
    if (picked) return { group: picked.g.key, label: picked.g.label, at: picked.set_at ?? null, title: null, unsure: false, set: true };
  }
  const { data, error } = await supabase.from('call_relationships')
    .select('group_key, people, contact_ids, title, occurred_at, unsure')
    .eq('workspace_id', workspaceId).overlaps('contact_ids', list)
    .order('occurred_at', { ascending: false, nullsFirst: false }).limit(20);
  if (error) {
    if (['42P01', 'PGRST205', '42703'].includes(error.code)) return null;
    throw error;
  }
  const groups = await loadExtractionGroups(supabase, workspaceId).catch(() => mergeGroups([]));
  return relationshipFromVerdicts(data ?? [], list, groups);
}

/**
 * What a non-sales relationship's personal page adds (GET-1147): what we owe them and decided
 * (our-side claims, GET-1052, until now shown on no account page) and what they said about us
 * (about_us_claims, every kind). Each read failing yields an empty list, never a failed page.
 */
export async function relationshipNotes(supabase, workspaceId, { companyId = null, ids = [] } = {}) {
  const entityIds = [...new Set(ids.filter(Boolean).map(String))];
  const ours = entityIds.length
    ? supabase.from('claims').select('id, valid_from, category:value->>category, content:value->>content')
      .eq('workspace_id', workspaceId).in('entity_id', entityIds).like('property', 'note.%').is('invalid_at', null)
      .eq('value->metadata->>side', 'ours').in('value->>category', ['our_commitment', 'our_decision'])
      .order('valid_from', { ascending: false }).limit(30)
      .then(({ data, error }) => (error ? [] : (data ?? []).map(r => ({ id: r.id, category: r.category, content: r.content, at: r.valid_from ?? null }))), () => [])
    : Promise.resolve([]);
  let about = supabase.from('about_us_claims').select('id, kind, what, content, speaker, occurred_at, created_at')
    .eq('workspace_id', workspaceId).is('retired_at', null);
  about = companyId ? about.eq('company_id', companyId) : about.in('contact_id', entityIds.length ? entityIds : ['']);
  const aboutUs = about.order('occurred_at', { ascending: false, nullsFirst: false }).limit(30)
    .then(({ data, error }) => (error ? [] : (data ?? []).map(r => ({
      id: r.id, kind: r.kind ?? null, label: r.what ?? null, content: r.content, speaker: r.speaker ?? null, at: r.occurred_at ?? r.created_at ?? null,
    }))), () => []);
  const [o, a] = await Promise.all([ours, aboutUs]);
  return { ours: o, about_us: a };
}

/** Whether a group is read as a sale: prospects, customers, and a workspace's own group that keeps buying signals. */
export const sellsTo = (g) => !!g && !g.team && (SALES.has(g.key) || (!g.builtin && (g.categories ?? []).includes('buying_signal')));

/**
 * Whether a call is a sale (GET-1147): someone on it is in a group we sell to. The call score, the
 * after-call draft and the follow-up card run only on one. A call with no verdict on file (read
 * before routing existed, or while it was paused) is one, as everything was before. Never throws.
 */
export async function isSellingCall(supabase, workspaceId, sourceRef) {
  if (!sourceRef) return true;
  const { data, error } = await supabase.from('call_relationships').select('group_key, people')
    .eq('workspace_id', workspaceId).eq('source_ref', sourceRef).maybeSingle();
  if (error || !data) return true;
  const groups = await loadExtractionGroups(supabase, workspaceId).catch(() => mergeGroups([]));
  const byKey = new Map(groups.map(g => [g.key, g]));
  const keys = Array.isArray(data.people) && data.people.length ? data.people : [data.group_key];
  return keys.some(k => sellsTo(byKey.get(k)));
}

/**
 * Our side's words on a call with two or more of us (GET-1147): a decision, or a promise one of us
 * made to another, is the team's, not the outsider's. It is filed on the team's own record (the
 * workspace entity), keeping the account it came up on; what we promised THEM stays on their
 * account. Pure.
 */
export function teamSideFacts(ours = [], { decisions = false, teamEntityId = null } = {}) {
  if (!decisions || !teamEntityId) return ours;
  return ours.map(f => (f?.category === 'our_decision' || String(f?.to ?? '').toLowerCase() === 'us')
    ? { ...f, betweenUs: true, onAccountId: f.companyId ?? f.contactId ?? null, contactId: teamEntityId, companyId: null }
    : f);
}

/**
 * The context pack (GET-1152 contextPackForCall) as the read's "what we know about us": who we are,
 * our businesses, our teammates and their addresses, the names we're heard as, and one line per
 * person on the call. Confirmed items read as facts, the rest as hints. Capped, since it goes into
 * every read. '' when there is nothing. Pure.
 */
export function renderContextPack(pack, { max = 1500 } = {}) {
  if (!pack || typeof pack !== 'object') return '';
  const o = pack.owner ?? {};
  const hint = (x) => (x?.confirmed === false ? ' (unconfirmed)' : '');
  const lines = [];
  if (o.name) lines.push(`Us: ${o.name}${o.aliases?.length ? `, also heard as ${o.aliases.join(', ')}` : ''}.`);
  for (const b of o.businesses ?? []) {
    if (!b?.company) continue;
    lines.push(`Business: ${b.company}${b.domains?.length ? ` (${b.domains.join(', ')})` : ''}${b.role ? `, role ${b.role}` : ''}${b.colleagues?.length ? `, with ${b.colleagues.join(', ')}` : ''}${hint(b)}.`);
  }
  for (const t of o.teammates ?? []) {
    if (!t?.name) continue;
    lines.push(`Teammate: ${t.name}${t.emails?.length ? ` <${t.emails.join(', ')}>` : ''}${t.aliases?.length ? `, also heard as ${t.aliases.join(', ')}` : ''}${hint(t)}.`);
  }
  if (o.ourNames?.length) lines.push(`Our company is also heard as: ${o.ourNames.join(', ')}.`);
  for (const p of pack.people ?? []) if (p?.line) lines.push(`On this call: ${clean(p.line, 200)}`);
  let out = '';
  for (const l of lines) { if ((out + l).length + 1 > max) break; out += `${out ? '\n' : ''}${l}`; }
  return out;
}
