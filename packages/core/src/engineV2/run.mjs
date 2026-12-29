// Conversation engine v2: one conversation through the four passes (GET-1171, GET-1174).
//
//   1. READ       part by part, every item tied to transcript lines and checked (checkItems)
//   2. INTERPRET  the meaning with evidence, and what Read missed (checked the same way)
//   3. SORT       sections, signals and tags on the short facts (gated by the call's frame)
//   4. ACCOUNT    the running story, stakeholders, summary and next best action
//
// The same passes the CLI backfill runs on someone's Claude plan and the worker runs live on the
// workspace's credits: only `ask` differs. `ask(pass, model, system, user)` answers
// { text, parsed, cost?, usage?, ms?, model }, with `parsed` the answer's JSON (parseAnswer).
// The account's running state comes in and goes back out (`account`): the CLI keeps it in memory
// across one run, live reads load it from the last read and the facts on file.
import { transcriptOf, rosterFor, pairUnknownSpeaker, toLines, renderLines, renderRoster, partsOf, callMetrics } from './lines.mjs';
import { buildReadPrompt, buildInterpretPrompt, buildSortPrompt, buildAccountPrompt, renderForSort } from './prompts.mjs';
import { checkItems, checkReads, applySort, applyChanges, checkFrame, gateSignals } from './check.mjs';
import { renderThemeList, parseThemeChoice } from './themeList.mjs';
import { renderKnown, renderPromises } from './known.mjs';

export const ENGINE_V2_FRAMEWORK = 'metrics · economic_buyer · decision_criteria · decision_process · paper_process · pain · champion · competition';
export const GROUP_LINE = {
  prospect: 'a conversation with a prospect', customer: 'a conversation with a customer', investor: 'a conversation with an investor',
  partner: 'a conversation with a partner', network: 'a conversation with someone in our network', friend: 'a conversation with a friend',
  teammate: 'an internal conversation between teammates', vendor: 'a conversation with a vendor', candidate: 'a conversation with a candidate',
};
export const ENGINE_V2_MODELS = { read: 'sonnet', interpret: 'sonnet', sort: 'haiku', account: 'sonnet' };

/**
 * A fresh account state: { name, entity_id, story, stakeholders, open, promises, seq }. `promises`
 * (GET-1900) are the promises our side made the account, on file: [{ id, deliverable, fact?, to, by,
 * when, on, claim? }], ids like "pr1"; one with a status (replaced, withdrawn) is no longer open.
 */
export const newAccountState = (name = 'Unknown', entityId = null) => ({ name, entity_id: entityId, story: '', stakeholders: [], open: [], promises: [], seq: 0 });

/** The account a call belongs to: their company, else the first person on their side. Pure. */
export function accountKeyOf(people, ref) {
  const them = people.filter(p => p.side === 'them');
  return {
    key: them.find(p => p.company_id)?.company_id ?? them[0]?.id ?? `call:${ref}`,
    name: them.find(p => p.company)?.company ?? them[0]?.name ?? null,
    entity_id: them.find(p => p.company_id)?.company_id ?? them[0]?.id ?? null,
  };
}

/** Our people and theirs, as the roster wants them. `members` [{ id, name, email }], `contacts` the call's. */
// A name as it compares: lower case, no spaces, dots, dashes or underscores ("Bennet Glinder" and
// "bennet.glinder" and "bennetglinder" are one name).
const flat = (s) => String(s ?? '').toLowerCase().replace(/[\s._-]+/g, '');

/** A summary cut to a roster line: one paragraph, at most `max` characters, at a sentence when it can be. Pure. */
export function knownLine(text, max = 320) {
  const t = String(text ?? '').replace(/\s+/g, ' ').trim();
  if (t.length <= max) return t;
  const cut = t.slice(0, max);
  const end = cut.lastIndexOf('. ');
  return end > max * 0.5 ? cut.slice(0, end + 1) : `${cut.slice(0, max - 1)}…`;
}

/**
 * Who is on our side and who is on theirs. `internal` (GET-1808): contacts marked is_internal, a
 * co-founder or colleague who is no member here; they are us, so their words are never the
 * customer's and an unnamed voice is never paired to them.
 */
export function peopleFor(members, contacts, internal = null) {
  const people = [];
  for (const m of members) people.push({ ref: `u${people.filter(p => p.side === 'us').length + 1}`, name: m.name || m.email, aliases: [m.email?.split('@')[0]].filter(Boolean), side: 'us', id: m.id });
  // A contact that is one of our members (their own record, often under another address: the
  // notetaker's "Bennet Glinder" for the member "bennetglinder") is that member, never the other side:
  // its name becomes one of the member's names so the transcript's speaker resolves to them.
  const memberOf = (c, name) => people.find(p => p.side === 'us' && (
    (c.email && members.find(m => m.id === p.id)?.email?.toLowerCase() === String(c.email).toLowerCase())
    || [p.name, ...(p.aliases ?? [])].some(n => flat(n) && flat(n) === flat(name))));
  for (const c of contacts) {
    const name = [c.first_name, c.last_name].filter(Boolean).join(' ') || c.email;
    const me = memberOf(c, name);
    // On the invite (attended): if they never speak under their name, an unnamed voice may be them.
    if (me) { if (!me.aliases.includes(name)) me.aliases.push(name); me.attended = true; continue; }
    if (internal?.has?.(c.id)) {
      people.push({ ref: `u${people.filter(p => p.side === 'us').length + 1}`, name, aliases: [], side: 'us', id: c.id, teammate: true, attended: true });
      continue;
    }
    // What we already know about them (GET-1316): their summary, so the reader knows who they are
    // before the first line. Context for reading, never a fact from this conversation.
    const known = knownLine(c.memory_summary);
    people.push({ ref: `p${people.filter(p => p.side === 'them').length + 1}`, name, side: 'them', id: c.id, company: c.company, company_id: c.company_id, title: c.job_title, ...(known ? { known } : {}) });
  }
  return people;
}

const SALE_FRAMES_SORT = new Set(['sale', 'customer']);
const escapeRe = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Deterministic safety net after Sort: on a sale/customer call, if a buyer fact names a known
 * competitor (from brain/competitors/ or frame.discussed) and Sort left it with no signal (which
 * would file as `category: "general"` / `"status_quo"`), promote it to section `competition` with
 * a `competitor` signal. Pure.
 */
export function ensureCompetitorSignals(items, { frame = null, competitors = [] } = {}) {
  if (!Array.isArray(items) || !items.length) return items ?? [];
  if (!SALE_FRAMES_SORT.has(frame?.type)) return items;
  const names = [
    ...(competitors ?? []),
    ...((frame?.discussed ?? []).filter(d => d?.what === 'competitor').map(d => d.name)),
  ].map(n => String(n ?? '').trim()).filter(n => n.length >= 3);
  if (!names.length) return items;
  // Longest first so multi-word names match before substrings.
  const unique = [...new Map(names.map(n => [n.toLowerCase(), n])).values()].sort((a, b) => b.length - a.length);
  const matchers = unique.map(name => ({ name, re: new RegExp(`(?<![\\p{L}\\p{N}])${escapeRe(name)}(?![\\p{L}\\p{N}])`, 'iu') }));
  return items.map((i) => {
    if (!i || (i.kind !== 'learned' && i.kind !== 'question')) return i;
    if (i.signal?.type) return i;
    const text = `${i.fact ?? ''} ${i.quote ?? ''}`;
    const hit = matchers.find(m => m.re.test(text));
    if (!hit) return i;
    return { ...i, section: 'competition', signal: { type: 'competitor', name: hit.name, stance: 'mentioned' } };
  });
}

/**
 * The Sort pass on its own: every item gets a section, a signal and a tag, then the frame gates the
 * signals only the other side can give. readConversation runs it, and the extraction eval re-runs it
 * alone on saved Read/Interpret output to compare sort models (GET-1614). Adds new tags to `tags`.
 * `themes` (GET-1845): the workspace's live themes [{ id, category, name, description, fact_count }];
 * when given, each themed fact also gets `theme`, an existing one ({ id, name, category }) or a new
 * name ({ name }). Left out, the prompt asks for no theme (the CLI and older callers).
 * `competitors`: known competitor names from brain/competitors/ so Sort tags mentions consistently.
 * Returns { items, answer } (answer null when there was nothing to sort).
 */
export async function sortPass({ ask, model, items, roster, frame, tags = new Set(), ourCompany, whatWeSell, themes = null, competitors = [] }) {
  if (!items.length) return { items, answer: null };
  const list = Array.isArray(themes) ? renderThemeList(themes) : null;
  const sp = buildSortPrompt({ ourCompany, whatWeSell, existingTags: [...tags], items: renderForSort(items, roster), themes: list ? list.text : null, competitors });
  const answer = await ask('sort', model, sp.system, sp.user);
  const sorted = ensureCompetitorSignals(gateSignals(applySort(items, answer.parsed), frame), { frame, competitors }).map(i => withTheme(i, list?.refOf));
  for (const i of sorted) if (i.tag) tags.add(String(i.tag).replace(/^new:/, ''));
  return { items: sorted, answer };
}

/** An item with the model's raw theme answer resolved against the list (an unknown ref is dropped). Pure. */
function withTheme(i, refOf) {
  if (!('theme_raw' in i)) return i;
  const { theme_raw: raw, ...rest } = i;
  const theme = refOf ? parseThemeChoice(raw, refOf) : null;
  return theme ? { ...rest, theme } : rest;
}

/**
 * Read one conversation. `conv` { ref, title, date, system, content }; `people` from peopleFor;
 * `group` the relationship (call_relationships), `account` its state, `tags` the labels in use,
 * `aboutUs` who we are (whoWeAreDigest: our company and who recorded the call), `themes` the
 * workspace's live themes for Sort to name each fact's theme from (GET-1845; see sortPass).
 * `known` (GET-1900): pickKnown's records the conversation names, [{ ref, id, name, kind, role, match }];
 * anyone already on the call is left out. `account.promises`: the promises on file (newAccountState).
 * Returns { skipped } for a call with no transcript, else { output, usage, account, accountOutput }.
 */
export async function readConversation({ ask, conv, people, group = null, account, tags = new Set(), themes = null, known = [], competitors = [], ourCompany, whatWeSell, aboutUs = '', models = ENGINE_V2_MODELS, framework = ENGINE_V2_FRAMEWORK }) {
  const turns = transcriptOf(conv.content);
  const date = String(conv.date ?? '').slice(0, 10);
  if (!turns) return { skipped: 'no transcript (summary only)' };

  const { roster, refOf } = rosterFor(turns, people);
  pairUnknownSpeaker(roster, refOf);
  for (const p of roster) p.onCall = turns.some(t => refOf.get(t.speaker) === p.ref);
  const lines = toLines(turns, refOf);
  const company = roster.filter(p => p.side === 'them').find(p => p.company)?.company ?? null;
  const relationshipLine = `${GROUP_LINE[group] ?? 'a conversation'}${company ? ` at ${company}` : ''}`;
  const storyText = account.story || '';
  const cardsText = account.stakeholders.length ? JSON.stringify(account.stakeholders) : '';
  const usage = {};
  const add = (pass, r) => { usage[pass] = { model: r.model, cost: +(r.cost ?? 0).toFixed(4), ms: r.ms, in: r.usage?.input_tokens, out: r.usage?.output_tokens }; };
  const openText = (list) => list.filter(o => !o.status).slice(-40).reverse().map(o => `${o.id} ${o.fact} (${o.on})`).join('\n');
  const source = conv.system || 'call';
  // What we already promised them, still open, and the records the conversation names (GET-1900).
  const promisesOpen = (account.promises ?? []).filter(p => p?.id && !p.status);
  const promisesText = renderPromises(promisesOpen);
  const onCall = new Set(people.map(p => p.id).filter(Boolean));
  const knownHere = (Array.isArray(known) ? known : []).filter(k => k?.ref && k?.id && !onCall.has(k.id));
  const knownText = renderKnown(knownHere);
  const checkWith = { promises: promisesOpen, known: knownHere };

  // 1. READ, part by part; each part sees the earlier parts' items as open.
  const parts = partsOf(lines);
  const items = [];
  const dropped = [];
  let frame = null;
  const partOpen = [];
  for (let n = 0; n < parts.length; n++) {
    const p = buildReadPrompt({ ourCompany, whatWeSell, sourceType: source, date, relationshipLine,
      roster: renderRoster(roster), openItems: [openText(account.open), partOpen.map(o => `${o.id} ${o.fact}`).join('\n')].filter(Boolean).join('\n'),
      accountStory: storyText, stakeholders: cardsText,
      part: parts.length > 1 ? { n: n + 1, of: parts.length } : null, lines: renderLines(parts[n]), aboutUs, promises: promisesText, known: knownText });
    const r = await ask('read', models.read, p.system, p.user);
    add(n ? `read_${n + 1}` : 'read', r);
    if (!frame) frame = checkFrame(r.parsed.frame, roster);   // the first part's frame holds for the call
    const raw = (r.parsed.items ?? []).map(i => ({ ...i, id: parts.length > 1 ? `${n + 1}.${i.id}` : i.id }));
    const checked = checkItems(raw, { lines, roster, frame, openIds: [...account.open.filter(o => !o.status).map(o => o.id), ...partOpen.map(o => o.id)], priorIds: items.map(i => i.id), ...checkWith });
    items.push(...checked.kept);
    dropped.push(...checked.dropped);
    partOpen.push(...checked.kept.filter(i => i.kind === 'learned').map(i => ({ id: i.id, fact: i.fact })));
  }

  // 2. INTERPRET: the meaning, with evidence; and what Read missed (checked the same way).
  const itemText = items.map(i => `${i.id} [${i.kind}${i.certainty ? `, ${i.certainty}` : ''}] (${i.about}) ${i.fact}${i.context ? ` — ${i.context}` : ''}`).join('\n');
  const sale = ['sale', 'customer'].includes(frame?.type);
  const ip = buildInterpretPrompt({ ourCompany, whatWeSell, sourceType: source, date, relationshipLine, frame: JSON.stringify(frame), roster: renderRoster(roster),
    accountStory: account.story, stakeholders: cardsText, openItems: openText(account.open),
    readItems: itemText, framework, sale, lines: renderLines(lines), aboutUs });
  const ir = await ask('interpret', models.interpret, ip.system, ip.user);
  add('interpret', ir);
  const missed = checkItems((ir.parsed.missed ?? []).map((m, k) => ({ ...m, id: `m${k + 1}` })), { lines, roster, frame, openIds: account.open.filter(o => !o.status).map(o => o.id), priorIds: items.map(i => i.id), ...checkWith });
  items.push(...missed.kept.map(i => ({ ...i, missed: true })));
  dropped.push(...missed.dropped);
  const reads = checkReads(ir.parsed.reads, { itemIds: items.map(i => i.id), lineCount: lines.length });

  // 3. SORT on the short facts with their evidence.
  const sortedPass = await sortPass({ ask, model: models.sort, items, roster, frame, tags, themes, competitors, ourCompany, whatWeSell });
  if (sortedPass.answer) add('sort', sortedPass.answer);
  const sorted = sortedPass.items;

  // Changes against what is open on this account, then the new learned items join the open list.
  // The promises on file change the same way (updated, withdrawn); a new promise joins them.
  const promiseIds = new Set((account.promises ?? []).map(p => p.id));
  const changes = applyChanges([...account.open, ...(account.promises ?? []).map(p => ({ ...p, fact: p.fact ?? p.deliverable }))], sorted, { date });
  const next = { ...account, open: changes.open.filter(o => !promiseIds.has(o.id)), promises: changes.open.filter(o => promiseIds.has(o.id)), seq: account.seq + 1 };
  for (const i of sorted.filter(x => x.kind === 'learned' || x.kind === 'question' || x.kind === 'mention')) next.open.push({ id: `o${next.seq}.${i.id}`, fact: i.fact, on: date, section: i.section });
  for (const i of sorted.filter(x => x.kind === 'promise')) next.promises.push({ id: `pr${next.seq}.${i.id}`, deliverable: i.deliverable, fact: i.fact, by: i.by ?? null, when: i.when ?? null, on: date });

  // 4. ACCOUNT: the running story.
  const ap = buildAccountPrompt({ ourCompany, accountName: account.name, date, sourceType: source, accountStory: account.story,
    stakeholders: cardsText, memo: ir.parsed.memo, reads: JSON.stringify(reads.kept),
    call: JSON.stringify(ir.parsed.call ?? null), changes: changes.events.map(e => `${e.of} ${e.type} by ${e.by}: "${e.was}" → "${e.now}"`).join('\n'),
    sortedItems: sorted.map(i => `${i.id} [${i.section}${i.signal?.type ? ` · ${i.signal.type}` : ''}] ${i.fact}`).join('\n') });
  const ar = await ask('account', models.account, ap.system, ap.user);
  add('account', ar);
  next.story = ar.parsed.story ?? account.story;
  next.stakeholders = ar.parsed.stakeholders ?? account.stakeholders;
  next.summary = ar.parsed.summary ?? null;
  next.gaps = ar.parsed.gaps ?? [];
  next.next = ar.parsed.next_best_action ?? null;

  const output = { items: sorted, dropped, memo: ir.parsed.memo ?? null, reads: reads.kept, reads_dropped: reads.dropped, call: ir.parsed.call ?? null,
    changes: changes.events, metrics: callMetrics(lines, roster), roster, relationship: group, frame, ...(knownHere.length ? { known: knownHere } : {}) };
  const accountOutput = { summary: next.summary, story: next.story, stakeholders: next.stakeholders, gaps: next.gaps, next_best_action: next.next, after: conv.ref };
  return { output, usage, account: next, accountOutput };
}
