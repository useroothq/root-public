// Topics and consolidated memory (GET-1275).
//
// The facts we extract say one thing heard on one day. What we talk about with someone spans many
// calls: the product, their pitches, the website, positioning. This file builds two layers over a
// record's facts:
//
//   1. Topics. Each fact joins one or two of the workspace's topics. The reader picks an existing
//      topic when one fits and names a new one when none does, so a property manager's workspace
//      grows different topics than a construction firm's. There is no fixed list.
//   2. Beliefs. Per topic and record, short statements of where each thing stands, consolidated
//      from the facts in the order they were SAID. A new fact restates a belief (more proof),
//      changes it (the old text goes to history: "positioning v1 → v2 → pivot") or starts one.
//
// The consolidation step follows Hindsight's (vectorize-io/hindsight, MIT, engine/consolidation):
// facts are handed over with their dates, existing beliefs carry a "newer_than_input_facts" mark that
// CODE computes, and the model returns creates / updates / merges, each with the fact ids behind it
// and a reason. Its time rule and its update-over-create rules are adapted below. See
// THIRD_PARTY_NOTICES.md.
//
// Everything here is derived and rebuildable: deleting a scope's beliefs and its memory_consolidated
// rows and running again gives the same layer back.

import { quoteForReader } from '../privacy/memoryVisibility.mjs';
import { normJob, recordJobChanges, foldAffiliations, departureContext, loadAffiliations, companyKey } from './affiliations.mjs';

const must = ({ data, error }) => { if (error) throw error; return data ?? []; };
const CHUNK = 200;
/** Facts per model read. Small enough that every fact gets a careful topic, large enough to be cheap. */
export const BATCH = 25;
/** Topics shown to the reader at once: the most recently used first. */
export const TOPICS_SHOWN = 150;
/** A topic with more than this many current beliefs for one record shows the reader only the newest. */
const BELIEFS_SHOWN = 40;

// ---- Pure parts ----

/** One topic name, tidy: trimmed, single-spaced, first letter upper, at most 48 characters. */
export function normTopic(name) {
  const s = String(name ?? '').replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim().replace(/^["'#]+|["'.:]+$/g, '').slice(0, 48).trim();
  return s ? s[0].toUpperCase() + s.slice(1) : '';
}
const key = (s) => normTopic(s).toLowerCase();

/** The text of an object in a model reply: the first `{` to its matching `}`. Null when there is none. */
export function jsonObjectIn(text) {
  const t = String(text ?? '');
  const start = t.indexOf('{');
  if (start < 0) return null;
  let depth = 0, inStr = false, esc = false;
  for (let i = start; i < t.length; i++) {
    const c = t[i];
    if (inStr) { if (esc) esc = false; else if (c === '\\') esc = true; else if (c === '"') inStr = false; continue; }
    if (c === '"') inStr = true;
    else if (c === '{') depth++;
    else if (c === '}' && --depth === 0) {
      try { return JSON.parse(t.slice(start, i + 1)); } catch { return null; }
    }
  }
  return null;
}

const day = (iso) => (iso ? String(iso).slice(0, 10) : 'unknown');
const clean = (s, n = 600) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, n);

const lower = (s) => String(s ?? '').trim().toLowerCase();
/** The keys a teammate is known by in a transcript: full name, first name, the name run together,
 *  the email's local part ("bennetglinder"). */
export function personKeys({ name, email }) {
  const n = lower(name);
  return new Set([n, n.split(/\s+/)[0], n.replace(/\s+/g, ''), lower(email).split('@')[0]].filter(k => k && k.length >= 3));
}

/**
 * Who said a fact, as the model should read it (GET-1282): the speaker's full name, and "(us)" when
 * that person is on our side. Facts our side says are filed on the other person's record (side =
 * 'ours'), so without this the model reads Bennet's advice to Soren as Soren's. `people` is
 * { ours: [{ name, keys }], records: Map id → name }.
 */
export function whoSaid(f, people = {}, us = 'our company') {
  const m = f?.metadata ?? {};
  const raw = clean(m.speaker, 80);
  const ours = people.ours ?? [];
  const mate = raw ? ours.find(p => p.keys.has(lower(raw))) : null;
  const knownOther = raw && !mate && [...(people.records?.values?.() ?? [])].some(n => lower(n) === lower(raw));
  const name = mate?.name || raw || (m.voiced_by_contact_id && people.records?.get(m.voiced_by_contact_id)) || null;
  const isOurs = !!mate || (m.side === 'ours' && !knownOther);
  if (!name) return isOurs ? `someone at ${us}` : 'not recorded';
  return isOurs ? `${name} (${us})` : name;
}
const saidBy = (f) => f.by ?? (f.metadata?.speaker ? clean(f.metadata.speaker, 60) : null);

/** Resolve a name to a topic: exact name or alias, case-insensitive. */
export function topicIndex(topics) {
  const byKey = new Map();
  for (const t of topics) {
    byKey.set(key(t.name), t);
    for (const a of t.aliases ?? []) if (!byKey.has(key(a))) byKey.set(key(a), t);
  }
  return byKey;
}

/** The groups a shared topic may sit in; the reader may add one when none fits. */
/**
 * What KIND of statement a point is (GET-1298), across topics: the topic says what it is about, the tag
 * what sort of thing was said. 0 to 2 per point. The Insights board's lanes live on as these.
 */
export const PULSE_TAGS = [
  // A BUYER's (GET-1386): a co-founder's view of the equity split or a partner's of a product name is not one.
  { key: 'objection', label: 'Objection', side: 'them', rule: 'a reason a buyer (a prospect or a customer) gives not to buy, or their hesitation about us. Never our own team\'s, a co-founder\'s, a partner\'s, an investor\'s, an advisor\'s or a friend\'s pushback or opinion' },
  { key: 'feature_ask', label: 'Feature ask', side: 'them', rule: 'asks for something we do not have' },
  { key: 'bug', label: 'Bug', side: 'them', rule: 'something of ours broke or gave a wrong result' },
  { key: 'friction', label: 'Friction', side: 'them', rule: 'something of ours works but is slow, manual or confusing' },
  { key: 'pricing', label: 'Pricing', side: 'them', rule: 'a reaction to cost, price or value for money (ours or what they pay others)' },
  { key: 'praise', label: 'Praise', side: 'them', rule: 'what someone likes about us; proof for the website and pitch' },
  { key: 'comparison', label: 'Comparison', side: 'them', rule: 'measured against a competitor or another tool' },
  { key: 'buying_signal', label: 'Buying signal', side: 'them', rule: 'intent, budget, timeline or a next step toward buying' },
  { key: 'churn_risk', label: 'Churn risk', side: 'them', rule: 'a customer unhappy, stalling or thinking of leaving' },
  { key: 'referral', label: 'Referral', side: 'them', rule: 'someone offers an introduction or to connect us with someone' },
  { key: 'pain', label: 'Pain', side: 'them', rule: 'what hurts them today, the problem behind wanting something' },
  { key: 'goal', label: 'Goal', side: 'them', rule: 'what they want to achieve (a number, a result, a date)' },
  { key: 'must_have', label: 'Must-have', side: 'them', rule: 'a requirement or dealbreaker: without it they will not buy or use it' },
  { key: 'current_setup', label: 'Current setup', side: 'them', rule: 'the tools and process they use now, and how' },
  { key: 'why_now', label: 'Why now', side: 'them', rule: 'the trigger that makes it urgent now (a price change, a new hire, a loss)' },
  { key: 'decision', label: 'Decision', side: 'us', rule: 'our team settled something' },
  { key: 'promise', label: 'Promise', side: 'us', rule: 'we committed something to someone' },
  { key: 'open_question', label: 'Open question', side: 'us', rule: 'something still undecided or waiting on an answer' },
  { key: 'lesson', label: 'Lesson', side: 'us', rule: 'what worked or did not, and why' },
  { key: 'risk', label: 'Risk', side: 'us', rule: 'an internal worry about what could go wrong (security, legal, cost, a dependency)' },
  { key: 'idea', label: 'Idea', side: 'us', rule: 'proposed but not decided' },
  { key: 'milestone', label: 'Milestone', side: 'us', rule: 'something we achieved' },
  { key: 'advice', label: 'Advice', side: 'us', rule: 'what a mentor, peer or advisor told us to do or avoid' },
];
const TAG_KEYS = new Set(PULSE_TAGS.map(t => t.key));
/** Tags as stored: known keys only, at most two, in the given order. Pure. */
export function normTags(xs) {
  const out = [];
  for (const x of Array.isArray(xs) ? xs : []) {
    const k = String(x ?? '').trim().toLowerCase().replace(/[\s-]+/g, '_');
    if (TAG_KEYS.has(k) && !out.includes(k)) out.push(k);
    if (out.length === 2) break;
  }
  return out;
}
const tagRules = () => PULSE_TAGS.map(t => `   - ${t.key}: ${t.rule}`).join('\n');

const BUYER_TYPE = /^(sale|customer|prospect)/;
/**
 * May a point backed by these facts be tagged objection? (GET-1386) Not when every fact is known to come
 * from someone other than a buyer: our own side, or a call that was no sale (internal, partner planning,
 * personal). A fact that says nothing keeps the tag; the readers check again with the call's relationship.
 * Pure.
 */
export function buyerMayObject(facts = []) {
  if (!facts.length) return true;
  return facts.some((f) => {
    const m = f?.metadata ?? {};
    if (m.side === 'ours' || m.kind === 'ours') return false;
    return !m.frame_type || BUYER_TYPE.test(String(m.frame_type).toLowerCase());
  });
}
/** Tags as stored, without objection when no buyer said it (GET-1386). Pure. */
export function guardTags(tags, facts) {
  const t = normTags(tags);
  return t.includes('objection') && !buyerMayObject(facts) ? t.filter(k => k !== 'objection') : t;
}

export const TOPIC_GROUPS = ['Company', 'Product', 'Sales', 'Marketing', 'Market', 'Competitors', 'Team', 'Clients', 'Partners', 'Finance'];

/**
 * The prompt that puts each fact under one or two topics. `facts` are [{ id, content, said_at }],
 * `topics` the workspace's [{ name, description, kind, grp }], `subject` who the facts are on,
 * `company` the workspace's own name.
 *
 * Two kinds (GET-1277): SHARED topics are what the company tracks across everyone (itself, its
 * product, website, pitches, each competitor, the market); a RECORD topic is about the person or
 * account the facts are on and nobody else (their visa, their own plans). Memory shows the shared
 * ones; a record's Profile shows both.
 */
export function buildAssignPrompt({ subject, facts, topics, company }) {
  const label = (t) => t.kind === 'record' ? 'about one person or account' : `shared${t.grp ? ` · ${t.grp}` : ''}`;
  const list = topics.length
    ? topics.map(t => `- ${t.name} [${label(t)}]${t.description ? `: ${clean(t.description, 140)}` : ''}`).join('\n')
    : '(none yet: name the ones these facts need)';
  const groups = [...new Set([...TOPIC_GROUPS, ...topics.map(t => t.grp).filter(Boolean)])].join(', ');
  const lines = facts.map((f, i) => {
    const by = saidBy(f) ? ` (said by ${saidBy(f)})` : '';
    const ctx = f.metadata?.context ? ` [context: ${clean(f.metadata.context, 220)}]` : '';
    return `${i + 1}. [${day(f.said_at)}]${by} ${clean(f.content)}${ctx}`;
  }).join('\n');
  const us = company || 'our company';
  return `You sort what was said in ${us}'s conversations into TOPICS: the subjects people keep coming back to across calls, emails and messages.

The facts below are all on the record of: ${subject}.

## Two kinds of topic
- SHARED: something ${us} tracks across many people and conversations. ${us} itself (its set-up, decisions, direction) is the topic named exactly "${us}" in the group Company. Also its product and the parts of it, the website, positioning, pitches and how they land, pricing, outreach, hiring, fundraising, clients as a whole, the market. EACH COMPETITOR is its own shared topic, named exactly as the competitor (e.g. "Day AI"), in the group Competitors.
- The topic "${us}" holds only what ${us}'s OWN team decides, plans or sets up. Someone outside the team (a friend, a partner, a prospect, an advisor) proposing a joint project with us, or describing their own plans and timing, is about THEM: "self" when it is ${subject}, "other" when it is someone else. Never file it under "${us}" (GET-1297: a friend's "lock the idea for six months, build from May" became the company's plan).
- RECORD: about ${subject} and nobody else: their own situation, plans, work status, life, their own company's internal matters (when they are not ${us}). These only show on ${subject}'s profile.
When a fact is about ${subject} AND about a shared subject ("Rhea wants the website relaunched"), put it under the shared topic.

## Who each fact is about (GET-1277)
The facts were filed on ${subject}'s record because ${subject} was in the conversation. That does not make every fact about ${subject}. For each fact decide "about":
- "self": about ${subject} themselves: their situation, work, plans, life, their own business. A fact someone else said ABOUT ${subject} is still "self".
- "shared": about ${us} or a shared subject (its product, website, pitches, pricing, a competitor, the market), including ${subject}'s own ideas and opinions on it, and work ${subject} does for ${us} (building a feature, running outreach): that is ${us}'s, not ${subject}'s personal matter.
- "other": about another person or company, named or not ("my friend's agency", "an investor we met", "Soren"). Put who it is in "who": their full name when the fact or its context names them, else a short description.
Read "said by" and the context: "my friend scaled his agency to $15k" said by someone on ${us}'s side is about that friend, not about ${subject}.
"Said by" names who spoke; "(${us})" after a name marks someone on ${us}'s side. What they say about their OWN life, studies, visa or plans is "other" with "who" = their name, never "self": it is not ${subject}'s. Their advice, pitch or decisions for ${us} are "shared".

## Job changes (GET-1359)
When a fact says a person LEFT a company, JOINED one, MOVED from one to another, or CHANGED ROLE there (co-founder to advisor), add "job" to that fact:
{"person":"their full name","change":"left|joined|moved|role","company":"the company they left, joined or work at (for moved: the one they left)","to":"for moved: the company they joined, else null","role":"their role after the change, or for left the role they had","was":"their role before, or null"}
Only when it has happened or is decided ("Rhea is leaving Harborline at the end of the month"), never a rumour, a wish or a maybe. ${us} itself is a company too: someone leaving ${us}'s team is "left" with company "${us}". Leave "job" out of every other fact.

## Existing topics
${list}

## Rules
1. Give every fact one topic, or two when it is genuinely about both. Never more than two.
2. PREFER AN EXISTING TOPIC, spelled exactly as listed, whenever the fact is about that subject, even in other words.
3. When none fits, name a NEW one: a subject that will come up again. 1 to 4 words, sentence case, in the workspace's own words for its own world. Not a date, not a whole sentence, and NEVER a person's name ("Michael investor" is wrong: what Michael said about fundraising goes under "Fundraising"). A named competitor gets its own topic named after it; competitors with no name share "Other competitors".
4. For each NEW topic give a one-line description, its kind ("shared" or "record"), and for a shared topic its group, one of: ${groups} (or a new group when none fits).
5. Use the language the facts are written in.

## Facts
${lines}

Reply with JSON only:
{"facts":[{"n":1,"about":"self","who":null,"topics":["Topic"]},{"n":2,"about":"other","who":"Rhea Calder","topics":["Team"],"job":{"person":"Rhea Calder","change":"left","company":"Harborline","to":null,"role":"co-founder","was":null}}],"new_topics":[{"name":"New topic","description":"What belongs here","kind":"shared","group":"Product"}]}`;
}

/**
 * The reply as [{ id, names }] plus the new topics to create ({ name, description, kind, grp }). A
 * name that resolves to an existing topic (or alias) is that topic; a name the reply both uses and
 * declares is new; anything else is dropped, so a stray label never becomes a topic by accident.
 */
export function parseAssign(text, facts, topics) {
  const obj = jsonObjectIn(text);
  if (!obj || !Array.isArray(obj.facts)) return null;
  const index = topicIndex(topics);
  const declared = new Map();
  for (const t of Array.isArray(obj.new_topics) ? obj.new_topics : []) {
    const name = normTopic(t?.name);
    if (!name || index.has(key(name)) || declared.has(key(name))) continue;
    const kind = String(t?.kind ?? '').toLowerCase() === 'record' ? 'record' : 'shared';
    const grp = kind === 'shared' ? (normTopic(t?.group) || null) : null;
    declared.set(key(name), { name, description: clean(t?.description, 200) || null, kind, grp });
  }
  const used = new Set();
  const out = [];
  for (const row of obj.facts) {
    const f = facts[Number(row?.n) - 1];
    if (!f) continue;
    const names = [];
    for (const raw of (Array.isArray(row?.topics) ? row.topics : []).slice(0, 2)) {
      const k = key(raw);
      if (!k) continue;
      const hit = index.get(k)?.name ?? declared.get(k)?.name ?? null;
      if (hit && !names.includes(hit)) names.push(hit);
    }
    if (!names.length && !row?.job) continue;
    names.forEach(n => used.add(key(n)));
    const about = ['self', 'shared', 'other'].includes(String(row?.about ?? '').toLowerCase()) ? String(row.about).toLowerCase() : 'self';
    // A job change rides along (GET-1359), only when the reply gave a usable one.
    const job = normJob(row?.job);
    out.push({ id: f.id, names, about, who: about === 'other' ? (clean(row?.who, 80) || null) : null, ...(job ? { job } : {}) });
  }
  return { assignments: out, newTopics: [...declared.values()].filter(t => used.has(key(t.name))) };
}

/** True when the belief was last said after every input fact (Hindsight's newer_than_input_facts). */
export function newerThanInput(belief, facts) {
  const latest = Math.max(...facts.map(f => Date.parse(f.said_at ?? '') || 0));
  const b = Date.parse(belief.last_said_at ?? '') || 0;
  return b > latest;
}

/**
 * The consolidation prompt for one topic on one record. Rules adapted from Hindsight's consolidation
 * prompt (TIME, PROCESSING RULES 1-4, 7-10, 12, and the output contract): MIT, see THIRD_PARTY_NOTICES.md.
 */
export function buildConsolidatePrompt({ topic, subject, facts, beliefs }) {
  const factLines = facts.map(f => `[${f.id}] ${clean(f.content)}${f.quote ? ` (quote: "${clean(f.quote, 240)}")` : ''} (said by ${saidBy(f) ?? 'not recorded'}; said_at=${day(f.said_at)})`).join('\n');
  const obs = beliefs.map(b => ({
    id: b.id, text: b.text, proof_count: b.proof_count ?? 0,
    first_said_at: day(b.first_said_at), last_said_at: day(b.last_said_at),
    ...(newerThanInput(b, facts) ? { newer_than_input_facts: true } : {}),
  }));
  return `You keep a company's memory of what is true about one TOPIC for one record, consolidated from what was said over time.

Topic: ${topic}
Record: ${subject}

## TIME
Facts are NOT handed to you in the order they were said: old calls are imported late. What counts is when something was SAID (said_at). The current state of anything is the most recently said one. Never judge recency from the wording ("now", "updated", "new"): an older fact that describes a change describes the EARLIER state.
A belief marked "newer_than_input_facts": true was said more recently than every input fact. Its current state stays; an input fact may only add to its history ("positioned as X; before that, as Y").

## RULES
1. PREFER UPDATE OVER CREATE when there is something to merge with. If new facts say the same thing as, or change, an existing belief, UPDATE it and list the new fact ids as evidence. Never create a near-duplicate sibling. When no belief covers a fact's point, CREATE one.
2. ONE BELIEF PER POINT A FOUNDER WOULD TRACK within the topic: one plan, one initiative, one decision, one recurring piece of feedback, one opinion of one person. Fold related facts into the same point (the outreach plan and its later results are one point that moved), so a topic holds a handful of points that change over time, not one per fact. Never mash unrelated points together.
3. STATE CHANGES: when a fact changes where something stands (a new positioning, a plan dropped, a website relaunched, feedback that turned), UPDATE the belief to the current state and keep what it replaced in a short clause with dates: "Positions as customer memory for agents (since 12 Nov); before that, a revenue record (Oct) and a GTM brain (Sep)."
4. KEEP WHO SAID IT AND WHO IT IS ABOUT when it matters: an opinion ("Kormakur thinks CRMs only store data") is not a company decision, and a fact about someone else names them ("Bennet's friend Soren scaled his agency to $15k a month"). When the record is the company across all conversations, every belief that is one person's view says whose.
   Every fact says who said it. A view, plan, piece of advice or pitch names the person who said it ("Bennet advises putting exact formatting rules in the skill"). A name marked as ours is OUR side: what they said is never ${subject}'s view, approach or plan, even though it sits on ${subject}'s record.
5. NO COMPUTATION. Never add up, derive or guess numbers; only restate numbers that were said.
6. AN UPDATE REPLACES THE WHOLE TEXT: it must still say everything the belief said, except what the facts change.
7. Skip chatter with no lasting content.
8. Write 1 to 2 plain sentences per belief, in the language of the facts. No ids, no "said_at", no labels in the text.
9. TAG every created or updated belief with 0 to 2 kinds of statement (use none when none fits):
${tagRules()}

## New facts
${factLines}

## Existing beliefs on this topic for this record
${obs.length ? JSON.stringify(obs, null, 1) : '[] (none yet)'}

## Output
JSON only, three arrays. Every entry has a one-sentence "reason" (for an update, say first which is newer).
{"creates":[{"text":"...","source_fact_ids":["<fact id>"],"tags":["objection"],"reason":"..."}],
 "updates":[{"belief_id":"<id>","text":"...","source_fact_ids":["<fact id>"],"tags":[],"reason":"..."}],
 "merges":[{"belief_id":"<id>","merged_into":"<id>","reason":"..."}]}
At most ONE update per belief_id. Copy ids exactly. Return {"creates":[],"updates":[],"merges":[]} if nothing lasting is said.`;
}

/**
 * The consolidation reply, validated: fact ids must be input facts, belief ids existing beliefs,
 * one update per belief (later ones fold into the first), no merge into itself or into a merged one.
 */
export function parseConsolidate(text, facts, beliefs) {
  const obj = jsonObjectIn(text);
  if (!obj) return null;
  const factIds = new Set(facts.map(f => f.id));
  const beliefIds = new Set(beliefs.map(b => b.id));
  const ids = (xs) => [...new Set((Array.isArray(xs) ? xs : []).map(String).filter(x => factIds.has(x)))];
  const creates = [];
  for (const c of Array.isArray(obj.creates) ? obj.creates : []) {
    const t = clean(c?.text, 700);
    const src = ids(c?.source_fact_ids);
    if (t && src.length) creates.push({ text: t, source_fact_ids: src, tags: normTags(c?.tags), reason: clean(c?.reason, 300) || null });
  }
  const updates = new Map();
  for (const u of Array.isArray(obj.updates) ? obj.updates : []) {
    const id = String(u?.belief_id ?? '');
    const t = clean(u?.text, 700);
    if (!beliefIds.has(id) || !t) continue;
    const prev = updates.get(id);
    updates.set(id, { belief_id: id, text: prev ? prev.text : t, source_fact_ids: [...new Set([...(prev?.source_fact_ids ?? []), ...ids(u?.source_fact_ids)])],
      tags: prev ? prev.tags : (Array.isArray(u?.tags) ? normTags(u.tags) : null), reason: prev?.reason ?? (clean(u?.reason, 300) || null) });
  }
  const merges = [];
  const gone = new Set();
  for (const m of Array.isArray(obj.merges) ? obj.merges : []) {
    const from = String(m?.belief_id ?? ''), into = String(m?.merged_into ?? '');
    if (!beliefIds.has(from) || !beliefIds.has(into) || from === into || gone.has(into) || gone.has(from)) continue;
    gone.add(from);
    merges.push({ belief_id: from, merged_into: into, reason: clean(m?.reason, 300) || null });
  }
  return { creates, updates: [...updates.values()].filter(u => !gone.has(u.belief_id)), merges };
}

/**
 * May this viewer see a belief? Yes when at least one fact behind it is visible to them, and no fact
 * behind it that still exists vetoes it. A fact that was re-read away (retired, so no longer current)
 * hides nothing: the belief keeps what it said.
 *
 * Which facts veto (2026-11-17): a point keeps its sources' visibility. A point written for the team
 * (audience 'shared') shows to a reader with only the sources they may see; only a fact on a record they
 * may not open (`blockedIds`: a teammate's personal record, outside their book) hides it, since its text
 * could name that record. A point written before points were kept apart (audience 'mixed') still hides
 * when any current fact behind it is hidden. Without `blockedIds` every current fact vetoes, as before.
 */
export function beliefVisible(belief, visibleIds, currentIds, blockedIds = null) {
  const src = belief.source_claim_ids ?? [];
  const veto = blockedIds && belief.audience !== 'mixed' ? blockedIds : currentIds;
  let seen = false;
  for (const id of src) {
    if (visibleIds.has(id)) seen = true;
    else if (veto.has(id)) return false;
  }
  return seen;
}

/** Who a fact's point is written for: the team, or its owner alone (2026-11-17). Pure. */
export function factAudience(metadata) {
  const m = metadata ?? {};
  return m.visibility === 'personal' ? `personal:${m.owner_user_id ?? 'unknown'}` : 'shared';
}

/** Is this point the viewer's own private one ("Only you")? Pure. */
export const isPrivatePoint = (b, viewerUserId) => !!viewerUserId && b.audience === `personal:${viewerUserId}`;
/** Is this point part of the shared layer (written for the team, or from before the split)? Pure. */
export const isSharedPoint = (b) => !String(b.audience ?? 'shared').startsWith('personal:');

// ---- Database ----

/** Does the text itself say this name (word-bounded, case-insensitive)? A fact linked to someone only
 *  through its background context is not about them (GET-1287). */
export function namesInText(text, spoken) {
  const n = lower(spoken).replace(/[^\p{L}\p{N} ]+/gu, ' ').trim();
  const t = ` ${lower(text).normalize('NFKD').replace(/[^\p{L}\p{N}. ]+/gu, ' ').replace(/\s+/g, ' ')} `;
  return !!n && t.includes(` ${n} `);
}

/** The system's own notes, not something anyone said (GET-1285): "linked this meeting by transcript
 *  speaker name" became a Pulse topic of its own. Identity resolution writes them with a flag. */
export function isBookkeeping(value) {
  return value?.source === 'identity_resolution' || !!value?.metadata?.flag || value?.metadata?.category_raw === 'Data Quality';
}

/** A record's current facts (note.* claims, not documents or bookkeeping), oldest said first. */
export async function loadRecordFacts(db, ws, entityId) {
  const out = [];
  for (let from = 0; from < 5000; from += 1000) {
    const rows = must(await db.from('claims').select('id, entity_id, value, valid_from, computed_at').eq('workspace_id', ws).eq('entity_id', entityId)
      .like('property', 'note.%').is('invalid_at', null).is('value->metadata->>doc_type', null).range(from, from + 999));
    for (const r of rows) {
      const content = clean(r.value?.content, 1200);
      if (!content || isBookkeeping(r.value)) continue;
      out.push({ id: r.id, entity_id: r.entity_id, content, quote: r.value?.metadata?.quote ?? null, metadata: r.value?.metadata ?? {},
        said_at: r.valid_from ?? r.computed_at, source_title: r.value?.metadata?.source_title ?? null, source_ref: r.value?.metadata?.source_ref ?? null });
    }
    if (rows.length < 1000) break;
  }
  return out.sort((a, b) => String(a.said_at).localeCompare(String(b.said_at)));
}

async function loadTopics(db, ws) {
  return must(await db.from('memory_topics').select('id, name, description, aliases, kind, grp, fact_count, last_said_at').eq('workspace_id', ws)
    .order('last_said_at', { ascending: false, nullsFirst: false }).limit(1000));
}

async function doneIds(db, ws, scopeKey) {
  const out = new Set();
  for (let from = 0; from < 50000; from += 1000) {
    const rows = must(await db.from('memory_consolidated').select('claim_id').eq('workspace_id', ws).eq('scope_key', scopeKey).range(from, from + 999));
    rows.forEach(r => out.add(r.claim_id));
    if (rows.length < 1000) break;
  }
  return out;
}

/** How many of a record's facts are not consolidated yet. */
export async function pendingCount(db, ws, entityId) {
  const [facts, done] = await Promise.all([loadRecordFacts(db, ws, entityId), doneIds(db, ws, entityId)]);
  return facts.filter(f => !done.has(f.id)).length;
}

async function recordName(db, ws, entityId) {
  const [p, c] = await Promise.all([
    db.from('contacts').select('first_name, last_name, email').eq('workspace_id', ws).eq('id', entityId).maybeSingle(),
    db.from('companies').select('name, domain').eq('workspace_id', ws).eq('id', entityId).maybeSingle(),
  ]);
  if (p.data) return [p.data.first_name, p.data.last_name].filter(Boolean).join(' ') || p.data.email || 'this person';
  if (c.data) return c.data.name || c.data.domain || 'this company';
  // The workspace's own record holds what someone noted on a topic (GET-1359): it is the company.
  const { data: e } = await db.from('entities').select('type').eq('workspace_id', ws).eq('id', entityId).maybeSingle();
  if (e?.type === 'workspace') return (await companyName(db, ws)) || 'our company';
  return 'this record';
}

/** Our company's name: the About us file's ("About Root"), else the workspace's. */
export async function companyName(db, ws) {
  const { data: about } = await db.from('workspace_context_files').select('title').eq('workspace_id', ws).eq('kind', 'about').limit(1);
  const fromAbout = String(about?.[0]?.title ?? '').replace(/^about\s+(us\s*[:·-]\s*)?/i, '').trim();
  if (fromAbout && !/^us$/i.test(fromAbout)) return fromAbout;
  const { data } = await db.from('workspaces').select('name').eq('id', ws).maybeSingle();
  return data?.name ? String(data.name).trim() : null;
}

/** The workspace's own company is a shared topic in the group Company, named after it (GET-1277). */
async function ensureCompanyTopic(db, ws, company) {
  if (!company) return;
  const { error } = await db.from('memory_topics').insert({ workspace_id: ws, name: normTopic(company) || company, kind: 'shared', grp: 'Company',
    description: 'Our company: how it is set up, what it decided, where it is going.' });
  if (error && error.code !== '23505') throw error;
}

function minIso(a, b) { if (!a) return b ?? null; if (!b) return a; return a < b ? a : b; }
function maxIso(a, b) { if (!a) return b ?? null; if (!b) return a; return a > b ? a : b; }

/**
 * Consolidate a record's new facts: topics first, then beliefs per topic, oldest said first so the
 * history reads forward. `ask(prompt, feature)` returns the model's text or null. Returns counts.
 * A batch whose model read fails is left unconsolidated and picked up by the next run.
 */
export async function consolidateRecord(db, ws, entityId, { ask, maxFacts = 400, log = () => {} } = {}) {
  const counts = { facts: 0, topics_created: 0, beliefs_created: 0, beliefs_updated: 0, beliefs_merged: 0, failed_batches: 0 };
  const [all, done, subject, company] = await Promise.all([loadRecordFacts(db, ws, entityId), doneIds(db, ws, entityId), recordName(db, ws, entityId), companyName(db, ws)]);
  await ensureCompanyTopic(db, ws, company);
  const [directory, ours] = await Promise.all([allRecords(db, ws), ourPeople(db, ws).catch(() => [])]);
  const recordNames = new Map(directory.map(r => [r.id, r.name]));
  const self = directory.find(r => r.id === entityId) ?? null;
  counts.job_changes = 0;
  const people = { ours, records: recordNames };
  const todo = all.filter(f => !done.has(f.id)).slice(0, maxFacts).map(f => ({ ...f, by: whoSaid(f, people, company || 'our company') }));
  for (let i = 0; i < todo.length; i += BATCH) {
    const batch = todo.slice(i, i + BATCH);
    const topics = await loadTopics(db, ws);
    const shown = topics.slice(0, TOPICS_SHOWN);
    const assigned = parseAssign(await ask(buildAssignPrompt({ subject, facts: batch, topics: shown, company }), 'memory-topics-assign'), batch, topics);
    if (!assigned) { counts.failed_batches++; log(`assign failed for batch ${i / BATCH + 1}`); continue; }

    // New topics: created once; a race with another run lands on the unique name and is read back.
    for (const t of assigned.newTopics) {
      const { error } = await db.from('memory_topics').insert({ workspace_id: ws, name: t.name, description: t.description, kind: t.kind, grp: t.grp });
      if (error && error.code !== '23505') throw error;
      if (!error) counts.topics_created++;
    }
    const byName = topicIndex(await loadTopics(db, ws));
    // Whom each fact names (fact_entities, the links the relationship graph is drawn from).
    const named = await namedRecords(db, ws, batch.map(f => f.id), entityId);
    // Someone left, joined, moved or changed role (GET-1359): a dated change on the person.
    counts.job_changes += await recordJobChanges(db, ws, { batch, assignments: assigned.assignments, self, records: directory, linkedByFact: named, log,
      onRows: (rows) => staleTopicsAfterJobChange(db, ws, rows) })
      .catch(err => { log(`job changes failed: ${err.message}`); return 0; });
    const links = [];
    const perTopic = new Map();   // `${topic}|${scope}` → { topic, scope, facts }
    for (const a of assigned.assignments) {
      const scope = routeFact(a, entityId, named.get(a.id) ?? [], recordNames);
      for (const n of a.names) {
        const t = byName.get(key(n));
        if (!t) continue;
        links.push({ workspace_id: ws, claim_id: a.id, topic_id: t.id });
        // A topic about one record never holds a company-wide belief: it stays on the record.
        const at = t.kind === 'record' && scope === null ? entityId : scope;
        // A point keeps its sources' visibility (2026-11-17): a private fact never joins a shared point.
        const fact = batch.find(f => f.id === a.id);
        const audience = factAudience(fact?.metadata);
        const k = `${t.id}|${at ?? 'ws'}|${audience}`;
        if (!perTopic.has(k)) perTopic.set(k, { topic: t, scope: at, audience, facts: [] });
        perTopic.get(k).facts.push(fact);
      }
    }
    if (links.length) must(await db.from('fact_topics').upsert(links, { onConflict: 'claim_id,topic_id', ignoreDuplicates: true }));

    // A fact is done when every topic it joined was consolidated. One whose topic read failed is
    // read again next run; one the reader gave no topic (chatter) is done, so it never loops.
    const failed = new Set();
    for (const { topic, scope, audience, facts } of perTopic.values()) {
      const label = scope === null ? `${company || 'the company'}, across all conversations` : (recordNames.get(scope) ?? subject);
      const ok = await consolidateTopic(db, ws, scope, topic, facts, label, ask, counts, log, audience);
      if (!ok) facts.forEach(f => failed.add(f.id));
    }
    if (failed.size) counts.failed_batches++;
    const finished = batch.filter(f => !failed.has(f.id));
    if (finished.length) must(await db.from('memory_consolidated').upsert(finished.map(f => ({ workspace_id: ws, scope_key: entityId, claim_id: f.id })),
      { onConflict: 'workspace_id,scope_key,claim_id', ignoreDuplicates: true }));
    counts.facts += finished.length;
    log(`batch ${i / BATCH + 1}: ${batch.length} facts into ${perTopic.size} topics`);
  }
  await refreshTopicStats(db, ws);
  return counts;
}

/**
 * Where a fact's belief lives (GET-1277): its own record when it is about them; the workspace (null)
 * when it is about the company or a shared subject; the record it is about when it is about someone
 * else and the fact names them (fact_entities), else the workspace, where the text says who.
 */
export function routeFact(a, entityId, linked, names = new Map()) {
  if (a.about === 'shared') return null;
  if (a.about !== 'other') return entityId;
  const others = linked.filter(id => id !== entityId);
  if (others.length === 1) return others[0];
  const who = String(a.who ?? '').toLowerCase();
  const hit = who && others.find(id => { const n = String(names.get(id) ?? '').toLowerCase(); return n && (who.includes(n.split(' ')[0]) || n.includes(who.split(' ')[0])); });
  if (hit) return hit;
  // Named but not linked: a record whose full name is in "who", or whose first name is, when only one has it.
  if (!who) return null;
  const full = [...names].filter(([id, n]) => id !== entityId && n && String(n).includes(' ') && who.includes(String(n).toLowerCase()));
  if (full.length === 1) return full[0][0];
  const first = who.split(/[^\p{L}\p{N}'-]+/u).filter(Boolean)[0] ?? '';
  if (first.length < 3) return null;
  const byFirst = [...names].filter(([id, n]) => id !== entityId && String(n ?? '').toLowerCase().split(' ')[0] === first);
  return byFirst.length === 1 ? byFirst[0][0] : null;
}

async function namedRecords(db, ws, claimIds, selfId) {
  const out = new Map();
  if (!claimIds.length) return out;
  const rows = must(await db.from('fact_entities').select('claim_id, entity_id').eq('workspace_id', ws).is('archived_at', null).in('claim_id', claimIds));
  for (const r of rows) if (r.entity_id !== selfId) out.set(r.claim_id, [...(out.get(r.claim_id) ?? []), r.entity_id]);
  return out;
}

/** Our side: the workspace's members, by the names they speak under in transcripts (GET-1282). */
export async function ourPeople(db, ws) {
  const { data: members } = await db.from('workspace_members').select('user_id').eq('workspace_id', ws);
  const ids = (members ?? []).map(m => m.user_id).filter(Boolean);
  if (!ids.length) return [];
  const { data: users } = await db.from('users').select('id, email, name').in('id', ids);
  const { data: cards } = await db.from('contacts').select('email, first_name, last_name').eq('workspace_id', ws).not('last_name', 'is', null).limit(10000);
  const full = (c) => [c.first_name, c.last_name].filter(Boolean).join(' ');
  return (users ?? []).map(u => {
    // Their full name: the card with their email, else the card whose name run together is their
    // email's local part ("Rhea Dalton" for rhea.dalton@…), else the account name.
    const local = lower(u.email).split('@')[0];
    const card = (cards ?? []).find(c => lower(c.email) === lower(u.email))
      ?? (cards ?? []).find(c => full(c).toLowerCase().replace(/\s+/g, '') === local);
    const name = (card && full(card)) || u.name || u.email;
    const keys = new Set([...personKeys({ name, email: u.email }), ...personKeys({ name: u.name, email: u.email })]);
    return { name, keys };
  });
}

/** Every person and company record: [{ id, name, kind, domain }]. */
async function allRecords(db, ws) {
  const [p, c] = await Promise.all([
    db.from('contacts').select('id, first_name, last_name, email').eq('workspace_id', ws).limit(10000),
    db.from('companies').select('id, name, domain').eq('workspace_id', ws).limit(10000),
  ]);
  return [
    ...(p.data ?? []).map(x => ({ id: x.id, name: [x.first_name, x.last_name].filter(Boolean).join(' ') || x.email, kind: 'person', domain: null })),
    ...(c.data ?? []).map(x => ({ id: x.id, name: x.name || x.domain, kind: 'company', domain: x.domain ?? null })),
  ];
}

async function consolidateTopic(db, ws, scope, topic, facts, subject, ask, counts, log, audience = 'shared') {
  // Only points written for the same audience are candidates to update or merge (2026-11-17).
  let q = db.from('memory_beliefs').select('id, text, source_claim_ids, proof_count, first_said_at, last_said_at, tags')
    .eq('workspace_id', ws).eq('topic_id', topic.id).eq('status', 'current').eq('audience', audience);
  q = scope === null ? q.is('scope_entity_id', null) : q.eq('scope_entity_id', scope);
  const beliefs = must(await q.order('last_said_at', { ascending: false, nullsFirst: false }).limit(BELIEFS_SHOWN));
  const entityId = scope;
  const reply = parseConsolidate(await ask(buildConsolidatePrompt({ topic: topic.name, subject, facts, beliefs }), 'memory-topics-consolidate'), facts, beliefs);
  if (!reply) { log(`consolidate failed: ${topic.name}`); return false; }
  const saidOf = new Map(facts.map(f => [f.id, f.said_at]));
  const span = (ids) => ids.reduce((acc, id) => ({ first: minIso(acc.first, saidOf.get(id)), last: maxIso(acc.last, saidOf.get(id)) }), { first: null, last: null });
  const now = new Date().toISOString();

  const factOf = new Map(facts.map(f => [f.id, f]));
  const factsFor = (ids) => ids.map(id => factOf.get(id)).filter(Boolean);
  for (const c of reply.creates) {
    const s = span(c.source_fact_ids);
    c.tags = guardTags(c.tags ?? [], factsFor(c.source_fact_ids));
    must(await db.from('memory_beliefs').insert({ workspace_id: ws, topic_id: topic.id, scope_entity_id: entityId, audience, text: c.text,
      source_claim_ids: c.source_fact_ids, proof_count: c.source_fact_ids.length, first_said_at: s.first, last_said_at: s.last, tags: c.tags ?? [] }));
    counts.beliefs_created++;
  }
  const byId = new Map(beliefs.map(b => [b.id, b]));
  for (const u of reply.updates) {
    const b = byId.get(u.belief_id);
    const src = [...new Set([...(b.source_claim_ids ?? []), ...u.source_fact_ids])];
    const s = span(u.source_fact_ids);
    // A point already tagged objection keeps it (its older facts may be a buyer's); a new tag needs one.
    if (u.tags && u.tags.includes('objection') && !(b.tags ?? []).includes('objection')) u.tags = guardTags(u.tags, factsFor(u.source_fact_ids));
    // The text it had is history, unless the update only added proof and kept the words.
    if (u.text !== b.text) {
      must(await db.from('memory_belief_history').insert({ workspace_id: ws, belief_id: b.id, text: b.text, last_said_at: b.last_said_at,
        reason: u.reason, source_claim_ids: u.source_fact_ids }));
    }
    must(await db.from('memory_beliefs').update({ text: u.text, source_claim_ids: src, proof_count: src.length,
      first_said_at: minIso(b.first_said_at, s.first), last_said_at: maxIso(b.last_said_at, s.last), updated_at: now,
      ...(u.tags ? { tags: u.tags } : {}) }).eq('id', b.id));
    counts.beliefs_updated++;
  }
  for (const m of reply.merges) {
    const from = byId.get(m.belief_id), into = byId.get(m.merged_into);
    const src = [...new Set([...(into.source_claim_ids ?? []), ...(from.source_claim_ids ?? [])])];
    must(await db.from('memory_beliefs').update({ source_claim_ids: src, proof_count: src.length, tags: normTags([...(into.tags ?? []), ...(from.tags ?? [])]),
      first_said_at: minIso(into.first_said_at, from.first_said_at), last_said_at: maxIso(into.last_said_at, from.last_said_at), updated_at: now }).eq('id', into.id));
    must(await db.from('memory_beliefs').update({ status: 'merged', merged_into: into.id, updated_at: now }).eq('id', from.id));
    counts.beliefs_merged++;
  }
  return true;
}

// ---- Mixed points, split by audience (GET-1392) ----
// Points written before 2026-11-17 could mix shared and private facts ('mixed'). They stay hidden from
// teammates (beliefVisible's strict rule) until re-consolidated: each one's current facts go back through
// consolidateTopic per audience, the shared ones into the team's layer and each member's private ones into
// their "Only you" layer, then the mixed point is retired (status 'merged', no single target). The model
// only ever sees one audience's facts and that audience's points, so no private words reach a shared point.
// Idempotent: only current 'mixed' points are read, and one is retired only when every part landed.

/** How a mixed point splits: its current facts grouped by audience. Pure. -> [{ audience, factIds }] */
export function splitByAudience(belief, facts) {
  const groups = new Map();
  for (const id of belief.source_claim_ids ?? []) {
    const f = facts.get(id);
    if (!f) continue;   // retired facts hide nothing and join nothing
    const a = factAudience(f.metadata);
    if (!groups.has(a)) groups.set(a, []);
    groups.get(a).push(id);
  }
  // The team's layer first, so a member's own part can restate it rather than the other way round.
  return [...groups].sort(([a], [b]) => (a === 'shared' ? -1 : b === 'shared' ? 1 : a.localeCompare(b)))
    .map(([audience, factIds]) => ({ audience, factIds }));
}

/**
 * Re-consolidate a workspace's mixed points per audience. `apply: false` reads only and reports what it
 * would do. `ask` is the topics model call (topicsAsker). Returns counts and one line per point.
 */
export async function splitMixedPoints(db, ws, { ask = null, apply = false, limit = 50, log = () => {} } = {}) {
  const mixed = must(await db.from('memory_beliefs').select('id, topic_id, scope_entity_id, text, source_claim_ids, audience')
    .eq('workspace_id', ws).eq('status', 'current').eq('audience', 'mixed').limit(limit));
  const out = { points: mixed.length, shared_parts: 0, private_parts: 0, shared_facts: 0, private_facts: 0, split: 0, failed: 0, empty: 0,
    beliefs_created: 0, beliefs_updated: 0, beliefs_merged: 0, results: [] };
  if (!mixed.length) return out;
  const facts = await loadFactsById(db, ws, mixed.flatMap(b => b.source_claim_ids ?? []));
  const plans = mixed.map(b => ({ b, parts: splitByAudience(b, facts) }));
  for (const { parts } of plans) {
    for (const p of parts) {
      if (p.audience === 'shared') { out.shared_parts++; out.shared_facts += p.factIds.length; }
      else { out.private_parts++; out.private_facts += p.factIds.length; }
    }
  }
  if (!apply) {
    out.results = plans.map(({ b, parts }) => ({ id: b.id, topic_id: b.topic_id, scope: b.scope_entity_id ? 'record' : 'workspace',
      parts: parts.map(p => ({ audience: p.audience === 'shared' ? 'shared' : 'personal', facts: p.factIds.length })) }));
    return out;
  }
  if (typeof ask !== 'function') throw new Error('splitMixedPoints: ask is required to apply');
  const topicIds = [...new Set(mixed.map(b => b.topic_id))];
  const topics = new Map(must(await db.from('memory_topics').select('id, name, kind').eq('workspace_id', ws).in('id', topicIds)).map(t => [t.id, t]));
  const [directory, ours, company] = await Promise.all([allRecords(db, ws), ourPeople(db, ws).catch(() => []), companyName(db, ws)]);
  const recordNames = new Map(directory.map(r => [r.id, r.name]));
  const people = { ours, records: recordNames };
  const counts = { facts: 0, topics_created: 0, beliefs_created: 0, beliefs_updated: 0, beliefs_merged: 0, failed_batches: 0 };
  const retire = async (id) => must(await db.from('memory_beliefs').update({ status: 'merged', merged_into: null, updated_at: new Date().toISOString() })
    .eq('id', id).eq('status', 'current'));
  for (const { b, parts } of plans) {
    const topic = topics.get(b.topic_id);
    if (!topic || !parts.length) {
      // No current fact behind it (or its topic is gone): nothing to rebuild, so it just retires.
      await retire(b.id);
      out.empty++; out.results.push({ id: b.id, retired: true, parts: 0 });
      continue;
    }
    const scope = b.scope_entity_id ?? null;
    const label = scope === null ? `${company || 'the company'}, across all conversations` : (recordNames.get(scope) ?? 'this record');
    let ok = true;
    for (const p of parts) {
      const list = p.factIds.map(id => facts.get(id)).filter(Boolean).sort((x, y) => String(x.said_at ?? '').localeCompare(String(y.said_at ?? '')))
        .map(f => ({ ...f, by: whoSaid(f, people, company || 'our company') }));
      if (!await consolidateTopic(db, ws, scope, topic, list, label, ask, counts, log, p.audience)) { ok = false; break; }
    }
    if (!ok) { out.failed++; out.results.push({ id: b.id, retired: false }); log(`mixed point ${b.id} not split; tried again next run`); continue; }
    await retire(b.id);
    out.split++; out.results.push({ id: b.id, retired: true, parts: parts.length });
  }
  out.beliefs_created = counts.beliefs_created;
  out.beliefs_updated = counts.beliefs_updated;
  out.beliefs_merged = counts.beliefs_merged;
  if (out.split || out.empty) await refreshTopicStats(db, ws).catch(() => {});
  return out;
}

// ---- Splitting a topic that grew too big (GET-1304) ----
// "Root" held 38 points (equity, legal entity, roles, direction...) and "Pitches" 36. A page that
// long is not read. The model proposes 2 to 5 sub-topics in the same group and puts every point in one;
// points move with their history, and the facts' topic links follow them.

export const SPLIT_AT = 20;

/** The prompt that splits one topic's points into sub-topics. `points` are [{ text, last_said_at }]. Pure. */
export function buildSplitPrompt({ topic, description, group, points, keepName = false }) {
  const lines = points.map((p, i) => `${i + 1}. [${day(p.last_said_at)}] ${clean(p.text, 400)}`).join('\n');
  return `A topic in a company's memory has grown too long to read. Split its points into 2 to 5 sub-topics.

Topic: ${topic}${group ? ` (group: ${group})` : ''}${description ? `\nWhat belongs here: ${clean(description, 200)}` : ''}

## Rules
- Each sub-topic is a subject someone would look up on its own: 1 to 4 words, sentence case, never a person's name, never a date.
- Every point goes to exactly one sub-topic. Each sub-topic gets at least 3 points; fold smaller ones into the closest.
${keepName ? `- One sub-topic keeps the exact name "${topic}" for what is about the topic as a whole (its set-up, direction, core decisions).\n` : ''}- A one-line description for each sub-topic, in the language of the points.

## Points
${lines}

Reply with JSON only: {"subtopics":[{"name":"Equity","description":"How ownership is split between founders and advisors","points":[1,4,7]}]}`;
}

/** The split from the model's reply: sub-topics with the ids of their points; null when unusable. Pure. */
export function parseSplit(text, points, { topic = null, keepName = false } = {}) {
  const o = jsonObjectIn(text);
  if (!o || !Array.isArray(o.subtopics)) return null;
  const taken = new Set();
  const out = [];
  for (const st of o.subtopics) {
    const name = normTopic(st?.name);
    if (!name || name.length > 60) continue;
    const ids = [];
    for (const n of Array.isArray(st?.points) ? st.points : []) {
      const p = points[Number(n) - 1];
      if (p && !taken.has(p.id)) { taken.add(p.id); ids.push(p.id); }
    }
    if (ids.length) out.push({ name, description: clean(st?.description, 200) || null, ids });
  }
  if (out.length < 2) return null;
  // A point the model left out stays where it was, in the sub-topic that keeps the name, or the biggest.
  const left = points.filter(p => !taken.has(p.id)).map(p => p.id);
  if (left.length) {
    const home = (keepName && out.find(x => key(x.name) === key(topic ?? ''))) || [...out].sort((a, b) => b.ids.length - a.ids.length)[0];
    home.ids.push(...left);
  }
  return out;
}

/**
 * Split one big topic. Returns { moved, topics } or null when the model's answer was unusable. The
 * company's own topic keeps its name for what stays; every other topic is replaced by its sub-topics.
 */
export async function splitTopic(db, ws, topicId, { ask, log = () => {} } = {}) {
  const [topic] = must(await db.from('memory_topics').select('id, name, description, kind, grp').eq('workspace_id', ws).eq('id', topicId).limit(1));
  if (!topic) return null;
  const points = (await loadCurrentBeliefs(db, ws, topicId)).sort((a, b) => String(b.last_said_at ?? '').localeCompare(String(a.last_said_at ?? '')));
  if (points.length < SPLIT_AT) return { moved: 0, topics: [] };
  const company = await companyName(db, ws);
  const keepName = key(topic.name) === key(company ?? '');
  const split = parseSplit(await ask(buildSplitPrompt({ topic: topic.name, description: topic.description, group: topic.grp, points, keepName }), 'memory-topics-split'),
    points, { topic: topic.name, keepName });
  if (!split) { log(`split failed: ${topic.name}`); return null;
  }
  const byName = topicIndex(await loadTopics(db, ws));
  const now = new Date().toISOString();
  let moved = 0;
  const made = [];
  for (const st of split) {
    let target = key(st.name) === key(topic.name) ? topic : byName.get(key(st.name));
    if (!target) {
      const { data, error } = await db.from('memory_topics').insert({ workspace_id: ws, name: st.name, description: st.description, kind: topic.kind, grp: topic.grp })
        .select('id, name').single();
      if (error && error.code !== '23505') throw error;
      target = data ?? (await loadTopics(db, ws)).find(t => key(t.name) === key(st.name));
    }
    made.push({ name: target.name, points: st.ids.length });
    if (target.id === topic.id) continue;
    for (let i = 0; i < st.ids.length; i += CHUNK) {
      must(await db.from('memory_beliefs').update({ topic_id: target.id, updated_at: now }).in('id', st.ids.slice(i, i + CHUNK)).select('id'));
    }
    moved += st.ids.length;
    // The facts behind the moved points now belong to the new topic.
    const claims = [...new Set(points.filter(p => st.ids.includes(p.id)).flatMap(p => p.source_claim_ids ?? []))];
    for (let i = 0; i < claims.length; i += CHUNK) {
      must(await db.from('fact_topics').upsert(claims.slice(i, i + CHUNK).map(c => ({ workspace_id: ws, claim_id: c, topic_id: target.id })), { onConflict: 'claim_id,topic_id', ignoreDuplicates: true }));
    }
  }
  // Facts no point left in the old topic stands on leave it; the page is rewritten for every topic touched.
  const stay = new Set((await loadCurrentBeliefs(db, ws, topicId)).flatMap(b => b.source_claim_ids ?? []));
  const gone = [...new Set(points.flatMap(p => p.source_claim_ids ?? []))].filter(c => !stay.has(c));
  for (let i = 0; i < gone.length; i += CHUNK) must(await db.from('fact_topics').delete().eq('topic_id', topicId).in('claim_id', gone.slice(i, i + CHUNK)));
  const touched = [topic.name, ...made.map(m => m.name)];
  must(await db.from('memory_topics').update({ summary_at: null }).eq('workspace_id', ws).in('name', touched));
  if (!stay.size) must(await db.from('memory_topics').delete().eq('id', topicId));
  await refreshTopicStats(db, ws);
  log(`split ${topic.name} (${points.length}) into ${made.map(m => `${m.name} ${m.points}`).join(', ')}`);
  return { moved, topics: made };
}

/** Each topic's fact count and when it was last talked about, from fact_topics and the facts' dates. */
export async function refreshTopicStats(db, ws) {
  const topics = await loadTopics(db, ws);
  const links = [];
  for (let from = 0; from < 100000; from += 1000) {
    const rows = must(await db.from('fact_topics').select('claim_id, topic_id').eq('workspace_id', ws).range(from, from + 999));
    links.push(...rows);
    if (rows.length < 1000) break;
  }
  const claimIds = [...new Set(links.map(l => l.claim_id))];
  const said = new Map();
  for (let i = 0; i < claimIds.length; i += CHUNK) {
    const rows = must(await db.from('claims').select('id, valid_from').eq('workspace_id', ws).is('invalid_at', null).in('id', claimIds.slice(i, i + CHUNK)));
    rows.forEach(r => said.set(r.id, r.valid_from));
  }
  for (const t of topics) {
    const mine = links.filter(l => l.topic_id === t.id && said.has(l.claim_id));
    const last = mine.reduce((acc, l) => maxIso(acc, said.get(l.claim_id)), null);
    if (mine.length !== t.fact_count || last !== t.last_said_at) {
      must(await db.from('memory_topics').update({ fact_count: mine.length, last_said_at: last, updated_at: new Date().toISOString() }).eq('id', t.id));
    }
  }
}

/** The current facts behind these ids: Map id → { id, entity_id, content, quote, said_at, source_title, source_ref, metadata }. */
export async function loadFactsById(db, ws, ids) {
  const out = new Map();
  const list = [...new Set(ids)];
  for (let i = 0; i < list.length; i += CHUNK) {
    const rows = must(await db.from('claims').select('id, entity_id, value, valid_from, computed_at').eq('workspace_id', ws).is('invalid_at', null).in('id', list.slice(i, i + CHUNK)));
    for (const r of rows) out.set(r.id, { id: r.id, entity_id: r.entity_id, content: clean(r.value?.content, 1200), quote: r.value?.metadata?.quote ?? null,
      said_at: r.valid_from ?? r.computed_at, source_title: r.value?.metadata?.source_title ?? null, source_ref: r.value?.metadata?.source_ref ?? null, metadata: r.value?.metadata ?? {} });
  }
  return out;
}

/**
 * The facts behind a point that this viewer may read, newest first, each with who said it (GET-1312).
 * `facts` is loadFactsById's map; a fact the viewer can't see, or from a hidden record, never shows. Pure.
 */
export function pointSources(facts, { visibleFacts, hidden = new Set(), names = new Map(), viewerUserId = null, system = false }, limit = 8) {
  // The quote rule (2026-11-17): the viewer's own facts keep their words; from anyone else's, one short
  // quote with its label, and only from a business conversation.
  let quoted = false;
  return [...facts.values()]
    .filter(f => visibleFacts.has(f.id))
    .sort((x, y) => String(y.said_at ?? '').localeCompare(String(x.said_at ?? '')))
    .slice(0, limit)
    .map(f => {
      const own = system || (viewerUserId && f.metadata?.owner_user_id === viewerUserId);
      let q = quoteForReader(f, { viewerUserId, system });
      if (!own && q.quote) { if (quoted) q = { quote: null }; else quoted = true; }
      return { id: f.id, content: f.content, ...q, said_at: f.said_at, source_title: f.source_title,
        who: f.entity_id && !hidden.has(f.entity_id) ? names.get(f.entity_id) ?? null : null };
    });
}

/**
 * A record's topics as this viewer may see them, most recently talked about first. A record holds
 * (GET-1277) the beliefs ABOUT it (its own, and ones routed to it from other records' calls that
 * name it) and the shared beliefs its own conversations fed. Each comes with its history and the
 * facts behind it. `canSee(metadata, fact)` is the viewer's read rule on one fact; `blocked(fact)` says
 * the fact is hidden by its record (see beliefVisible).
 */
export async function recordTopics(db, ws, entityId, { canSee, blocked = null, viewerUserId = null, system = false }) {
  const sel = 'id, topic_id, scope_entity_id, text, source_claim_ids, proof_count, first_said_at, last_said_at, updated_at, tags, audience';
  const own = must(await db.from('memory_beliefs').select(sel).eq('workspace_id', ws).eq('scope_entity_id', entityId).eq('status', 'current').limit(2000));
  const mine = (await loadRecordFacts(db, ws, entityId)).map(f => f.id);
  // Facts that name them, said anywhere (GET-1286): "Bennet will ask Dom to help with leads" was said
  // to Rhea, and belongs on Soren's Profile too. The same links the relationship graph draws.
  const linkRows = must(await db.from('fact_entities').select('claim_id, spoken').eq('workspace_id', ws).eq('entity_id', entityId).is('archived_at', null).limit(5000));
  const spokenOf = new Map(linkRows.map(r => [r.claim_id, r.spoken]));
  const linked = linkRows.map(r => r.claim_id);
  const linkedSet = new Set(linked);
  const touch = [...new Set([...mine, ...linked])];
  const shared = [];
  for (let i = 0; i < touch.length; i += 100) {
    shared.push(...must(await db.from('memory_beliefs').select(sel).eq('workspace_id', ws).is('scope_entity_id', null).eq('status', 'current')
      .overlaps('source_claim_ids', touch.slice(i, i + 100)).limit(2000)));
  }
  const candidates = [...new Map([...own, ...shared].map(b => [b.id, b])).values()];
  const facts = await loadFactsById(db, ws, candidates.flatMap(b => b.source_claim_ids ?? []));
  const current = new Set(facts.keys());
  // canSee gets the whole fact too, so a reader can apply the record check (the book), not only the fact's own flag.
  const visible = new Set([...facts.values()].filter(f => canSee(f.metadata, f)).map(f => f.id));
  // `blocked(fact)` (GET-1392): a fact hidden by its RECORD, the memory rule's veto, as on the topic page and
  // Pulse: a shared point shows with the sources the reader may see. Without it every hidden fact vetoes.
  const blockedIds = blocked ? new Set([...facts.values()].filter(f => blocked(f)).map(f => f.id)) : null;
  const seen = candidates.filter(b => beliefVisible(b, visible, current, blockedIds));
  // On a company topic, the Profile shows what THEY said, not the company's whole point (GET-1285):
  // one of Jack's facts in the six behind "Pitches" put Root's entire pitch history on his page.
  // Our side's words to them, and the system's own notes, are not theirs.
  const mineSet = new Set(mine);
  const theirs = (id) => {
    const f = facts.get(id);
    if (!f || !visible.has(id) || isBookkeeping({ metadata: f.metadata })) return false;
    if (linkedSet.has(id) && namesInText(f.content, spokenOf.get(id))) return true;   // about them, whoever said it
    return mineSet.has(id) && f.metadata?.side !== 'ours' && f.metadata?.kind !== 'ours';
  };
  const said = new Map();
  for (const b of seen.filter(b => !b.scope_entity_id)) {
    for (const id of (b.source_claim_ids ?? []).filter(theirs)) {
      const f = facts.get(id);
      said.set(`${b.topic_id}|${id}`, { id, topic_id: b.topic_id, scope_entity_id: null, text: f.content, source_claim_ids: [id], proof_count: 1,
        first_said_at: f.said_at, last_said_at: f.said_at, updated_at: f.said_at, said_by_them: true, tags: b.tags ?? [] });
    }
  }
  const beliefs = [...seen.filter(b => b.scope_entity_id), ...said.values()];
  if (!beliefs.length) return [];
  const topicIds = [...new Set(beliefs.map(b => b.topic_id))];
  const topics = must(await db.from('memory_topics').select('id, name, description, kind, grp').eq('workspace_id', ws).in('id', topicIds));
  const history = [];
  const ids = beliefs.filter(b => !b.said_by_them).map(b => b.id);
  for (let i = 0; i < ids.length; i += CHUNK) {
    history.push(...must(await db.from('memory_belief_history').select('belief_id, text, last_said_at, changed_at').eq('workspace_id', ws).in('belief_id', ids.slice(i, i + CHUNK))));
  }
  // The quote rule (2026-11-17): see quoteForReader. One short quote per point from someone else's facts.
  const fact = (id) => {
    const f = visible.has(id) ? facts.get(id) : null;
    return f ? { id, content: f.content, ...quoteForReader(f, { viewerUserId, system }), said_at: f.said_at, source_title: f.source_title, source_ref: f.source_ref,
      own: system || (!!viewerUserId && f.metadata?.owner_user_id === viewerUserId) } : null;
  };
  const oneQuote = (list) => {
    let quoted = false;
    return list.map(({ own, ...x }) => { if (own || !x.quote) return x; if (quoted) return { ...x, quote: null, quote_label: undefined, quote_short: undefined }; quoted = true; return x; });
  };
  return topics.map(t => {
    const list = beliefs.filter(b => b.topic_id === t.id).sort((a, b) => String(b.last_said_at ?? '').localeCompare(String(a.last_said_at ?? '')));
    return {
      id: t.id, name: t.name, description: t.description, kind: t.kind ?? 'shared', group: t.grp ?? null,
      last_said_at: list[0]?.last_said_at ?? null,
      fact_count: new Set(list.flatMap(b => b.source_claim_ids ?? [])).size,
      beliefs: list.map(b => ({
        id: b.id, text: b.text, proof_count: b.proof_count, first_said_at: b.first_said_at, last_said_at: b.last_said_at, tags: b.tags ?? [],
        // About them, or the company's (fed by their conversations and others').
        scope: b.scope_entity_id ? 'record' : 'workspace',
        history: history.filter(h => h.belief_id === b.id).sort((x, y) => String(y.changed_at).localeCompare(String(x.changed_at)))
          .map(h => ({ text: h.text, last_said_at: h.last_said_at, changed_at: h.changed_at })),
        sources: oneQuote((b.source_claim_ids ?? []).map(fact).filter(Boolean).sort((x, y) => String(y.said_at).localeCompare(String(x.said_at)))),
        ...(isPrivatePoint(b, viewerUserId) ? { private: true } : {}),
      })),
    };
  }).sort((a, b) => String(b.last_said_at ?? '').localeCompare(String(a.last_said_at ?? '')));
}

/**
 * The workspace's memory as a constellation: topics (cluster centres) and beliefs (dots), each belief
 * tied to its topic and its record, only what the viewer may see. `visibleFacts` is the viewer's
 * readable fact ids, `currentFacts` every current fact id, `hidden` records the viewer may not open.
 */
export async function constellation(db, ws, { visibleFacts, currentFacts, blockedFacts = null, hidden, names, factRecord = new Map() }) {
  // The workspace's memory (GET-1277): what the company knows across conversations. A belief about
  // one person or account stays on their Profile.
  const shown = (await loadCurrentBeliefs(db, ws)).filter(b => b.scope_entity_id === null && beliefVisible(b, visibleFacts, currentFacts, blockedFacts));
  const topicIds = [...new Set(shown.map(b => b.topic_id))];
  const all = topicIds.length ? must(await db.from('memory_topics').select('id, name, description, kind, grp, fact_count, last_said_at').eq('workspace_id', ws).in('id', topicIds)) : [];
  // Shared topics only (GET-1277): a record's own topics are on its Profile, not in the workspace's graph.
  const topics = all.filter(t => t.kind !== 'record').map(({ kind, grp, ...t }) => ({ ...t, group: grp ?? null }));
  const keep = new Set(topics.map(t => t.id));
  shown.splice(0, shown.length, ...shown.filter(b => keep.has(b.topic_id)));
  return {
    topics: topics.map(t => ({ ...t, beliefs: shown.filter(b => b.topic_id === t.id).length })),
    beliefs: shown.map(b => ({ id: b.id, topic_id: b.topic_id, text: b.text, proof_count: b.proof_count, last_said_at: b.last_said_at,
      from: fromRecords(b, factRecord, hidden, names) })),
  };
}

/** The records a workspace belief came from (whose conversations held its facts): [{ id, name }]. */
function fromRecords(b, factRecord, hidden, names) {
  const ids = [...new Set((b.source_claim_ids ?? []).map(id => factRecord.get(id)).filter(id => id && !hidden.has(id)))];
  return ids.map(id => ({ id, name: names.get(id) ?? null }));
}

/**
 * Company points that hold every word of a search, newest said first (GET-1289): one read of the
 * workspace's current beliefs, checked against what this viewer may see. It used to open every topic
 * page, one round of queries per topic, which ran six seconds and timed out next to the other searches.
 */
export async function searchPoints(db, ws, words, { visibleFacts, currentFacts, blockedFacts = null, hidden, names, factRecord = new Map() }, { limit = 20, topics = [], tags = [], only = null } = {}) {
  const want = normTags(tags);
  if (!words.length && !want.length) return [];
  const nameOf = new Map(topics.map(t => [t.id, t.name]));
  const all = await loadCurrentBeliefs(db, ws);
  // A tag picks the kind of statement (GET-1298): every objection, across topics.
  // Ranked by how many search words a point holds (GET-1304), then newest: requiring every word made
  // an agent's long "start OR origin OR founding" search find nothing.
  const need = Math.min(2, Math.max(1, words.length - 1));
  const score = (b) => words.reduce((n, w) => n + (String(b.text ?? '').toLowerCase().includes(w) ? 1 : 0), 0);
  const hits = all.filter(b => b.scope_entity_id === null && nameOf.has(b.topic_id) && beliefVisible(b, visibleFacts, currentFacts, blockedFacts)
    && (!words.length || score(b) >= need) && want.every(t => (b.tags ?? []).includes(t)) && (!only || only.has(b.id)));
  return hits.sort((x, y) => score(y) - score(x) || String(y.last_said_at ?? '').localeCompare(String(x.last_said_at ?? ''))).slice(0, limit)
    .map(b => ({ topic: nameOf.get(b.topic_id), topic_id: b.topic_id, id: b.id, text: b.text, last_said_at: b.last_said_at, tags: b.tags ?? [], from: fromRecords(b, factRecord, hidden, names) }));
}

/** The prompt that tags existing points (GET-1298), in one batch. Pure. */
export function buildTagPrompt(beliefs, { company = 'our company' } = {}) {
  const lines = beliefs.map((b, i) => `${i + 1}. [${b.topic ?? 'topic'}] ${clean(b.text, 500)}`).join('\n');
  return `Each line below is one point in ${company}'s memory. Tag each with 0 to 2 kinds of statement it is. Use none when none fits; most points about plans, facts or people need none.

Kinds:
${tagRules()}

"them" kinds are what customers, prospects or others say about ${company}; "us" kinds are ${company}'s own team.

Points:
${lines}

Reply with JSON only: {"tags":[{"n":1,"tags":["objection"]},{"n":2,"tags":[]}]}`;
}

/** The tags per point from the tagging reply, by position. Pure. */
export function parseTagReply(text, beliefs) {
  const o = jsonObjectIn(text);
  if (!o || !Array.isArray(o.tags)) return null;
  const out = new Map();
  for (const r of o.tags) {
    const b = beliefs[Number(r?.n) - 1];
    if (b) out.set(b.id, normTags(r?.tags));
  }
  return out;
}

/** Tag the workspace's untagged points, a batch per model call (GET-1298). Returns counts. */
export async function tagBeliefs(db, ws, { ask, batch = 40, all = false, log = () => {} } = {}) {
  const [beliefs, topics, company] = await Promise.all([loadCurrentBeliefs(db, ws), loadTopics(db, ws), companyName(db, ws)]);
  const nameOf = new Map(topics.map(t => [t.id, t.name]));
  const todo = beliefs.filter(b => all || b.tags == null || !b.tags.length).map(b => ({ ...b, topic: nameOf.get(b.topic_id) }));
  const counts = { points: todo.length, tagged: 0, failed: 0 };
  for (let i = 0; i < todo.length; i += batch) {
    const part = todo.slice(i, i + batch);
    const tags = parseTagReply(await ask(buildTagPrompt(part, { company: company || 'our company' }), 'memory-topics-tags'), part);
    if (!tags) { counts.failed += part.length; log(`tag batch ${i / batch + 1} failed`); continue; }
    // Objection only when a buyer said it (GET-1386): the point's facts decide, not the point's wording.
    const asked = part.filter(b => (tags.get(b.id) ?? []).includes('objection'));
    const facts = asked.length ? await loadFactsById(db, ws, asked.flatMap(b => b.source_claim_ids ?? [])) : new Map();
    for (const [id, raw] of tags) {
      const b = part.find(x => x.id === id);
      const t = raw.includes('objection') ? guardTags(raw, (b?.source_claim_ids ?? []).map(x => facts.get(x)).filter(Boolean)) : raw;
      must(await db.from('memory_beliefs').update({ tags: t }).eq('id', id)); if (t.length) counts.tagged++;
    }
    log(`tag batch ${i / batch + 1}: ${part.length} points`);
  }
  return counts;
}

// ---- Topic pages (GET-1276) ----
//
// A topic's page reads like a mental model: where it stands across everyone, what changed lately,
// what is open, then what each person said. The first part is written by the model from the topic's
// current beliefs and stored on the topic (summary, summary_at); it is stale once a belief on the
// topic changes after summary_at.

/** The prompt that writes a topic's page from its beliefs: [{ record, text, last_said_at, history }]. */
export function buildTopicSummaryPrompt({ topic, description, beliefs, context = [], departures = [] }) {
  const lines = beliefs.map((b, i) => `${i + 1}. [${day(b.last_said_at)}] ${b.record ? `${b.record}: ` : ''}${clean(b.text, 500)}${b.history?.length ? ` (before: ${b.history.map(h => `${day(h.last_said_at)} ${clean(h.text, 160)}`).join('; ')})` : ''}`).join('\n');
  return `You write the page for one TOPIC in a company's memory: the current state of the topic across everyone it came up with, for a person who has a minute.

Topic: ${topic}${description ? `\nWhat belongs here: ${clean(description, 200)}` : ''}

## What is known, newest first (each line: date said, who it is about, the statement)
${lines}

${context.length ? `## Company decisions and nearby topics, newest first (context only: never summarise these, use them to see what is outdated)
${context.map(c => `- [${day(c.last_said_at)}] ${c.topic}: ${clean(c.text, 300)}`).join('\n')}

` : ''}${departures.length ? `## People who left or changed role, newest first (context only)
${departures.map(d => `- [${day(d.at)}] ${d.person} ${d.change === 'left' ? `left ${d.company}${d.role ? ` (was ${d.role})` : ''}` : `is now ${d.role ?? 'in a new role'} at ${d.company}${d.previous_role ? ` (was ${d.previous_role})` : ''}`}`).join('\n')}

` : ''}## Rules
- The CURRENT state is the most recently said one. An older line describes an earlier state.
- Someone listed as having left: a line said before that which has them doing, owning or planning something from now on is outdated, and "now" and "open" never count on them. What they decided, said or built before they left still holds. Someone whose role changed: a line that needs their old role is outdated.
- A newer decision can end an older line even in another topic: "no self-serve plan, custom setup only" makes an earlier self-serve price or free tier outdated.
- "about": two plain sentences on what this topic covers for the company and why it matters, without its current state ("Signing our first clients and the early deals that lead to them. Who is close, what they want to start with and how rollouts are staged.").
- "headline": where it stands in at most 12 words, plain, no full stop ("Website relaunch with the new pitch ships next week").
- "now": 2 to 4 sentences on where this topic stands TODAY: only the current state, the newest plan, price, pitch or version. Never mention a plan, price or idea that a newer line replaced; that belongs in "changes". Name the people or companies when it matters.
- "outdated": the numbers of the lines a newer line replaced (an old price, an earlier plan, a pitch that changed since). A line that still holds is not outdated just because it is old.
- "changes": up to 5 short lines on how it moved, oldest to newest, each starting with a date ("12 Sep: ..."). When the lines span different dates and say different things, there is always a change to list; empty only when nothing moved.
- "open": up to 5 short lines on what is undecided, waiting or next. Empty when nothing is.
- Only what the lines say. No advice, no guesses, no numbers that were not said. Plain words, the language of the lines.

JSON only: {"about":"...","headline":"...","now":"...","changes":["..."],"open":["..."],"outdated":[3,7]}`;
}

export function parseTopicSummary(text) {
  const o = jsonObjectIn(text);
  if (!o || typeof o.now !== 'string' || !o.now.trim()) return null;
  const list = (xs) => (Array.isArray(xs) ? xs : []).map(x => clean(x, 300)).filter(Boolean).slice(0, 5);
  const words = clean(o.headline, 160).replace(/\.$/, '').split(' ').filter(Boolean);
  const outdated = [...new Set((Array.isArray(o.outdated) ? o.outdated : []).map(Number).filter(n => Number.isInteger(n) && n > 0))];
  return { about: clean(o.about, 400) || null, headline: words.length ? words.slice(0, 12).join(' ') : null, now: clean(o.now, 1200), changes: list(o.changes), open: list(o.open), outdated };
}

/**
 * The workspace's topics with what the viewer may see: [{ id, name, description, last_said_at, beliefs, shared, only_you, complete, records }].
 * Two layers (2026-11-17): the shared points everyone may see, and the viewer's own private points
 * ("Only you"). A topic with no shared point the viewer may see, and none of their own, is not listed.
 * `complete`: the viewer sees every shared point, so the shared summary is theirs to read.
 */
export async function topicList(db, ws, { visibleFacts, currentFacts, blockedFacts = null, hidden, factRecord = new Map(), viewerUserId = null }) {
  const [topics, beliefs] = await Promise.all([loadTopics(db, ws), loadCurrentBeliefs(db, ws)]);
  const workspace = beliefs.filter(b => b.scope_entity_id === null);
  const shown = workspace.filter(b => beliefVisible(b, visibleFacts, currentFacts, blockedFacts));
  const total = new Map();
  for (const b of workspace) if (isSharedPoint(b)) total.set(b.topic_id, (total.get(b.topic_id) ?? 0) + 1);
  // The workspace's Memory holds the SHARED topics (GET-1277); a record topic stays on its Profile.
  return topics.filter(t => t.kind !== 'record').map(t => {
    const mine = shown.filter(b => b.topic_id === t.id);
    const shared = mine.filter(isSharedPoint).length;
    // How many points of each kind (GET-1298), for the Filter.
    const tags = {};
    for (const b of mine) for (const k of b.tags ?? []) tags[k] = (tags[k] ?? 0) + 1;
    // complete: the viewer sees every shared point, so a summary written from them is theirs to read.
    return { id: t.id, name: t.name, description: t.description, group: t.grp ?? null, beliefs: mine.length, shared,
      only_you: mine.filter(b => isPrivatePoint(b, viewerUserId)).length, tags,
      complete: shared > 0 && shared === (total.get(t.id) ?? 0),
      records: new Set(mine.flatMap(b => (b.source_claim_ids ?? []).map(id => factRecord.get(id)).filter(id => id && !hidden.has(id)))).size,
      last_said_at: mine.reduce((acc, b) => maxIso(acc, b.last_said_at), null) };
  }).filter(t => t.beliefs > 0).sort((a, b) => String(b.last_said_at ?? '').localeCompare(String(a.last_said_at ?? '')));
}

async function loadCurrentBeliefs(db, ws, topicId = null) {
  const out = [];
  for (let from = 0; from < 50000; from += 1000) {
    let q = db.from('memory_beliefs').select('id, topic_id, scope_entity_id, text, source_claim_ids, proof_count, first_said_at, last_said_at, updated_at, tags, audience')
      .eq('workspace_id', ws).eq('status', 'current');
    if (topicId) q = q.eq('topic_id', topicId);
    const rows = must(await q.range(from, from + 999));
    out.push(...rows);
    if (rows.length < 1000) break;
  }
  return out;
}

/**
 * One topic's page for this viewer, in two layers (2026-11-17):
 *   points   the shared layer: points written for the team that the viewer may see, newest first. The
 *            summary (where it stands, what changed, what is open) is built only from these, and shown
 *            when the viewer sees every one of them. A point whose sources are all someone else's says
 *            whose conversation it came from (`from_call_of`): the viewer sees the point, not the call.
 *   only_you the viewer's own private points (partner, internal, personal conversations), never in the
 *            summary, never shown to anyone else.
 * `stale` tells the caller to rewrite the summary.
 */
export async function topicPage(db, ws, topicId, { visibleFacts, currentFacts, blockedFacts = null, hidden, names, factRecord = new Map(), viewerUserId = null, factOwner = new Map(), memberNames = new Map() }) {
  const topic = must(await db.from('memory_topics').select('id, name, description, kind, grp, summary, summary_at, fact_count, last_said_at').eq('workspace_id', ws).eq('id', topicId).limit(1))[0];
  if (!topic) return null;
  const all = (await loadCurrentBeliefs(db, ws, topicId)).filter(b => b.scope_entity_id === null);
  const sharedAll = all.filter(isSharedPoint);
  const shown = all.filter(b => beliefVisible(b, visibleFacts, currentFacts, blockedFacts))
    .sort((x, y) => String(y.last_said_at ?? '').localeCompare(String(x.last_said_at ?? '')));
  const shared = shown.filter(isSharedPoint);
  const mine = shown.filter(b => isPrivatePoint(b, viewerUserId));
  const history = [];
  const ids = [...shared, ...mine].map(b => b.id);
  for (let i = 0; i < ids.length; i += CHUNK) {
    history.push(...must(await db.from('memory_belief_history').select('belief_id, text, last_said_at, changed_at').eq('workspace_id', ws).in('belief_id', ids.slice(i, i + CHUNK))));
  }
  // The summary is written from the shared points only (refreshTopicSummary), so only they make it stale.
  const newestChange = sharedAll.reduce((acc, b) => maxIso(acc, b.updated_at), null);
  const stale = !topic.summary_at || (newestChange && newestChange > topic.summary_at);
  // Whose conversation a shared point came from, when none of its sources is the viewer's own.
  const fromCallOf = (b) => {
    if (!viewerUserId) return null;
    const src = (b.source_claim_ids ?? []).filter(id => visibleFacts.has(id));
    if (!src.length || src.some(id => factOwner.get(id)?.owner === viewerUserId)) return null;
    const o = factOwner.get(src[src.length - 1]) ?? factOwner.get(src[0]);
    const name = o?.owner ? memberNames.get(o.owner) ?? null : null;
    return name ? { name, channel: o.channel ?? 'call' } : null;
  };
  const point = (b) => ({ id: b.id, text: b.text, proof_count: b.proof_count, first_said_at: b.first_said_at, last_said_at: b.last_said_at,
    tags: b.tags ?? [], from: fromRecords(b, factRecord, hidden, names),
    history: history.filter(h => h.belief_id === b.id).sort((x, y) => String(y.changed_at).localeCompare(String(x.changed_at))).map(h => ({ text: h.text, last_said_at: h.last_said_at })) });
  return {
    id: topic.id, name: topic.name, description: topic.description, kind: topic.kind ?? 'shared', group: topic.grp ?? null,
    summary: shared.length && shared.length === sharedAll.length ? topic.summary ?? null : null,
    summary_at: topic.summary_at, stale: Boolean(stale && sharedAll.length),
    points: shared.map(b => { const f = fromCallOf(b); return { ...point(b), ...(f ? { from_call_of: f.name, from_channel: f.channel } : {}) }; }),
    only_you: mine.map(b => ({ ...point(b), private: true })),
  };
}

/** Rewrite one topic's page from all its current beliefs. Returns true when written. */
export async function refreshTopicSummary(db, ws, topicId, { ask, names = new Map() }) {
  const topic = must(await db.from('memory_topics').select('id, name, description, grp').eq('workspace_id', ws).eq('id', topicId).limit(1))[0];
  if (!topic) return false;
  // Built ONLY from shared points (2026-11-17): it is shown to everyone who sees the topic's shared layer.
  // A 'mixed' point (from before the split) is left out too: its text was written partly from private facts.
  const beliefs = (await loadCurrentBeliefs(db, ws, topicId)).filter(b => b.scope_entity_id === null && (b.audience ?? 'shared') === 'shared')
    .sort((a, b) => String(b.last_said_at ?? '').localeCompare(String(a.last_said_at ?? ''))).slice(0, 120);
  if (!beliefs.length) return false;
  const history = [];
  const ids = beliefs.map(b => b.id);
  for (let i = 0; i < ids.length; i += CHUNK) {
    history.push(...must(await db.from('memory_belief_history').select('belief_id, text, last_said_at').eq('workspace_id', ws).in('belief_id', ids.slice(i, i + CHUNK))));
  }
  const at = new Date().toISOString();
  // What the page needs to judge what is outdated: the company's own topic and the topics in the same
  // group, newest first (GET-1281). Context only; the page is still about this topic.
  const related = must(await db.from('memory_topics').select('id, name, grp').eq('workspace_id', ws).eq('kind', 'shared').neq('id', topicId)
    .or(`grp.eq.Company${topic.grp ? `,grp.eq."${String(topic.grp).replace(/["\\]/g, '')}"` : ''}`));
  const relName = new Map(related.map(t => [t.id, t.name]));
  const context = related.length ? must(await db.from('memory_beliefs').select('topic_id, text, last_said_at').eq('workspace_id', ws).is('scope_entity_id', null)
    .eq('status', 'current').eq('audience', 'shared').in('topic_id', related.map(t => t.id)).order('last_said_at', { ascending: false, nullsFirst: false }).limit(20))
    .map(b => ({ topic: relName.get(b.topic_id), text: b.text, last_said_at: b.last_said_at })) : [];
  // Who left or changed role (GET-1359): the people behind its lines, and anyone who left the company it
  // is named after. Shared changes only: this page is shown to everyone who may see its lines.
  const departures = await topicDepartures(db, ws, topic.name, beliefs, names).catch(() => []);
  const summary = parseTopicSummary(await ask(buildTopicSummaryPrompt({
    topic: topic.name, description: topic.description, context, departures,
    beliefs: beliefs.map(b => ({ record: null, text: b.text, last_said_at: b.last_said_at, history: history.filter(h => h.belief_id === b.id) })),
  }), 'memory-topics-page'));
  if (!summary) return false;
  // Lines a newer one replaced, by belief id, so the page can put them under Earlier (GET-1281).
  summary.outdated = summary.outdated.map(n => beliefs[n - 1]?.id).filter(Boolean);
  must(await db.from('memory_topics').update({ summary, summary_at: at }).eq('id', topicId));
  return true;
}

/**
 * A shared job change makes the pages it touches stale (GET-1359): the topics their lines are on and
 * the topic named after the company. Each is rewritten the next time it is opened, now knowing who left.
 */
export async function staleTopicsAfterJobChange(db, ws, rows) {
  const shared = rows.filter(r => r.visibility === 'shared');
  if (!shared.length) return;
  const ids = new Set();
  for (const p of new Set(shared.map(r => r.person_entity_id))) {
    const facts = (await loadRecordFacts(db, ws, p)).map(f => f.id);
    for (let i = 0; i < facts.length; i += 100) {
      must(await db.from('memory_beliefs').select('topic_id').eq('workspace_id', ws).is('scope_entity_id', null).eq('status', 'current')
        .overlaps('source_claim_ids', facts.slice(i, i + 100)).limit(2000)).forEach(b => ids.add(b.topic_id));
    }
  }
  const keys = new Set(shared.map(r => r.company_key));
  for (const t of await loadTopics(db, ws)) if (keys.has(companyKey(t.name))) ids.add(t.id);
  if (ids.size) must(await db.from('memory_topics').update({ summary_at: null }).eq('workspace_id', ws).in('id', [...ids]));
}

/** The departures a topic page should know about (GET-1359): shared changes of the people behind its
 *  lines, and of anyone at the company it is named after. */
export async function topicDepartures(db, ws, topicName, beliefs, names = new Map()) {
  const facts = await loadFactsById(db, ws, beliefs.flatMap(b => b.source_claim_ids ?? []).slice(0, 2000));
  const people = new Set([...facts.values()].map(f => f.entity_id).filter(Boolean));
  const key = companyKey(topicName);
  const rows = await loadAffiliations(db, ws, { personIds: [...people], companyKeys: key ? [key] : [] });
  if (!rows.length) return [];
  const folded = foldAffiliations(rows, (v) => v.visibility === 'shared');
  let who = names;
  const missing = [...folded.keys()].filter(id => !who.has(id));
  if (missing.length) {
    const { data } = await db.from('contacts').select('id, first_name, last_name, email').eq('workspace_id', ws).in('id', missing);
    who = new Map([...who, ...(data ?? []).map(x => [x.id, [x.first_name, x.last_name].filter(Boolean).join(' ') || x.email])]);
  }
  return departureContext(folded, who, { keys: new Set([key]), people });
}

/** The records with facts no topic covers yet, said since `since`: [{ entity_id, pending, newest }]. */
export async function pendingRecords(db, ws, { since = '1970-01-01', limit = 50 } = {}) {
  const { data, error } = await db.rpc('memory_topics_pending', { p_workspace_id: ws, p_since: since, p_limit: limit });
  if (error) throw error;
  return data ?? [];
}

/** Start a record over: its beliefs (and their history) and what it has read are removed, its facts kept. */
export async function resetRecord(db, ws, entityId) {
  // Its facts also fed beliefs elsewhere (company-wide, or about someone it named): they are taken
  // out of those first, so reading them again does not count them twice. A belief left with no
  // fact is removed. (GET-1277)
  const ids = (await loadRecordFacts(db, ws, entityId)).map(f => f.id);
  const touched = new Map();
  for (let i = 0; i < ids.length; i += 100) {
    for (const b of must(await db.from('memory_beliefs').select('id, source_claim_ids').eq('workspace_id', ws).neq('scope_entity_id', entityId)
      .overlaps('source_claim_ids', ids.slice(i, i + 100)).limit(5000))) touched.set(b.id, b);
    for (const b of must(await db.from('memory_beliefs').select('id, source_claim_ids').eq('workspace_id', ws).is('scope_entity_id', null)
      .overlaps('source_claim_ids', ids.slice(i, i + 100)).limit(5000))) touched.set(b.id, b);
  }
  const mine = new Set(ids);
  for (const b of touched.values()) {
    const left = (b.source_claim_ids ?? []).filter(id => !mine.has(id));
    if (!left.length) must(await db.from('memory_beliefs').delete().eq('id', b.id));
    else must(await db.from('memory_beliefs').update({ source_claim_ids: left, proof_count: left.length, updated_at: new Date().toISOString() }).eq('id', b.id));
  }
  must(await db.from('memory_beliefs').delete().eq('workspace_id', ws).eq('scope_entity_id', entityId));
  must(await db.from('memory_consolidated').delete().eq('workspace_id', ws).eq('scope_key', entityId));
}

/** Workspaces that use topics (have at least one): the sweep only works there. */
export async function topicWorkspaces(db) {
  const rows = must(await db.from('memory_topics').select('workspace_id').limit(10000));
  return [...new Set(rows.map(r => r.workspace_id))];
}
