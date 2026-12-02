// Intelligence · Map (GET-1593): every conversation, both sides, mapped to the Brain.
//
// The read already files what buyers said (pain, objection, buying_signal…) and what we said
// (pitch_line, our_reply). None of it pointed at the Brain, so nothing could say whether a rep led with
// the pillar the Brain aims at this buyer, or which objection follows which pain. This tags each of
// those claims to the one Brain file it used or raised, and writes it as a row in `pillar_touches`:
//
//   buyer side   a pain to its pillar (or the capability it asks for), an objection to its file, a
//                buying signal to its signal file
//   our side     a pitch line to the pillar or capability it used, a reply to the objection it answered
//
// and scores our side against the account's Brain cell (the contact's persona, the account's segment):
// `on` when the pillar is aimed at that cell or at everyone, `off` when it is aimed elsewhere or the
// line matches nothing in the Brain, and a `missed` row when the buyer raised an objection the Brain
// answers and our side did not use the answer in that conversation. Resonance (GET-1594) and the
// learning loops (GET-1595) read these rows; motion comes with GET-1596.
//
// NEVER INVENTS. A claim gets an existing file or none. By meaning first (embeddings, the model claims
// and Brain files are matched with in match.mjs): sure and clear of the next option, it is that file.
// Anything closer goes to the judge on the workspace's AI source, asked once per conversation; not
// sure, or no judge, is no file ('unsure'). A wrong tag poisons every number built on it; an untagged
// claim only makes the sample smaller. The thresholds sit in MAP, set from a hand-checked sample
// (apps/worker/scripts/brainMapSample.mjs).
//
// RE-MAP WHEN THE BRAIN CHANGES. The mapped files have a fingerprint (brainRev). When it differs from the
// one the last pass used, the whole window (MAP.days) is mapped again, so a new pillar starts with its
// history instead of zero. Otherwise a pass reads only what is new.
//
// Same evidence rules as the learning loop (learn.mjs sharedBuyerFacts): shared business conversations
// with prospects and customers, read as the team, never a private or internal one.

import { createHash } from 'node:crypto';
import { listFiles } from './files.mjs';
import { capabilitiesOf, slug } from './markdown.mjs';
import { sharedBuyerFacts, personaFor } from './learn.mjs';
import { vectorsOf, cosine, judgeFor, phraseOf } from './match.mjs';
import { companiesOf, buyerVerdict as defaultVerdict } from '../services/objections.mjs';
import { asWorkflowReader } from '../services/workflowReader.mjs';

const DAY = 86_400_000;

/**
 * The thresholds. `floor`: the cosine a file needs to be an option at all. `sure`: the cosine at which
 * the best option is taken without asking, when the next one that is not its own family is `margin`
 * behind. `judgeSure`: the judge's confidence needed. `days`: the window a changed Brain re-maps.
 */
export const MAP = { floor: 0.3, sure: 0.72, margin: 0.06, judgeSure: 0.9, shortlist: 4, days: 90, perAsk: 10, maxFacts: 20000 };

/** The Brain files each claim category may map to, in order of preference. A category not here is no touch. */
export const MAP_BY_CATEGORY = {
  pain: ['pillar', 'capability'], goal: ['pillar'], status_quo: ['pillar'], blocker: ['pillar'], requirement: ['capability', 'pillar'],
  objection: ['objection'], objections: ['objection'],
  buying_signal: ['signal'], staff_change: ['signal'], expansion_signal: ['signal'],
  pitch_line: ['pillar', 'capability'], our_reply: ['objection'],
};
const OUR_CATEGORIES = new Set(['pitch_line', 'our_reply']);

const clip = (s, n) => { const t = String(s ?? '').replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };
const list = (v) => (Array.isArray(v) ? v : v == null || v === '' ? [] : [v]).map((x) => String(x).trim()).filter(Boolean);
const norm = (t) => String(t ?? '').trim().toLowerCase();
const join = (parts, n = 600) => clip(parts.filter(Boolean).join('. '), n);
/** A file's prose without its headings, list markers and source tails: what a pillar written as sections says. Pure. */
const bodyText = (content) => clip(String(content ?? '').split('\n').filter((l) => !/^\s*#/.test(l)).map((l) => l.replace(/^\s*[-*]\s+/, '').replace(/\s*\([^)]*\b(19|20)\d\d\)\s*$/, '')).join(' '), 400);

/**
 * The Brain files a claim can be mapped to, from listFiles: { path, kind, title, text, for?, solves?,
 * answered? }. Pillars, the capabilities inside products files (path#capability), objections, signals.
 * Personas and segments are not tags: they are the cell a touch is scored against. Pure.
 */
export function mapEntries(files = []) {
  const out = [];
  for (const f of files) {
    if (!f || f.status === 'archived') continue;
    const x = f.fields ?? {};
    if (f.kind === 'pillar') out.push({ path: f.path, kind: 'pillar', title: f.title, text: join([f.title, x.pain, x.value, x.outcome, bodyText(f.content)]), for: list(x.for) });
    else if (f.kind === 'product') {
      for (const c of capabilitiesOf(f)) {
        out.push({ path: `${c.path}#${slug(c.title)}`, kind: 'capability', title: c.title, product: c.product,
          text: join([c.title, c.outcome, ...c.solves.map((s) => s.label)]), solves: c.solves.map((s) => s.path).filter(Boolean) });
      }
    } else if (f.kind === 'objection') out.push({ path: f.path, kind: 'objection', title: f.title, text: join([f.title, ...list(x.phrasings).map(phraseOf)]), answered: !!String(x.response ?? '').trim() });
    else if (f.kind === 'signal') out.push({ path: f.path, kind: 'signal', title: f.title, text: join([f.title, ...list(x.look_for), x.why]) });
  }
  return out;
}

const KINDS = ['pillar', 'capability', 'objection', 'signal'];
/**
 * What of a file a mapping depends on. An objection's phrasings and counts are left out: the learning
 * loop writes them every day (learn.mjs writeLogged), and a re-map of 90 days each morning would ask the
 * judge about the same claims again for nothing. Its name, its path and whether it has an answer count.
 */
const identity = (e) => (e.kind === 'objection' ? `${e.path}\u0000${e.title}\u0000${e.answered}` : `${e.path}\u0000${e.text}\u0000${(e.for ?? []).join('|')}\u0000${(e.solves ?? []).join('|')}`);
/**
 * The fingerprint of what claims are mapped against, one part per kind ("pillar:…;capability:…;…"), so a
 * changed pillar re-maps the pains and pitch lines, not the objections. Pure.
 */
export function brainRev(entries = []) {
  return KINDS.map((k) => `${k}:${createHash('sha1').update(entries.filter((e) => e.kind === k).map(identity).sort().join('\n')).digest('hex').slice(0, 10)}`).join(';');
}
/** The parts of a fingerprint a mapping depends on: by its kinds, or by a buyer category's. Pure. */
export function revFor(rev, kinds) {
  const parts = Object.fromEntries(String(rev ?? '').split(';').map((p) => p.split(':')));
  return (Array.isArray(kinds) ? kinds : MAP_BY_CATEGORY[kinds] ?? []).map((k) => parts[k] ?? '').join(';');
}

/**
 * The kinds a claim may map to. The buyer's by category. Ours by what it does: a reply answers an
 * objection; anything else we said (a pitch line, or the pains and requirements the newer read files on
 * our side) is a message, so a pillar or a capability. Pure.
 */
export function kindsFor(fact) {
  if (fact?.side !== 'ours' && !OUR_CATEGORIES.has(fact?.category)) return MAP_BY_CATEGORY[fact?.category] ?? [];
  if (fact.category === 'our_reply' || fact.category === 'objection' || fact.category === 'objections') return ['objection'];
  return MAP_BY_CATEGORY[fact.category] ? ['pillar', 'capability'] : [];
}

/** The options for one claim: files of the allowed kinds at or above the floor, best first. Pure. */
export function shortlist(vec, kinds, entries, vecs) {
  if (!vec) return [];
  return entries.filter((e) => kinds.includes(e.kind))
    .map((e) => ({ entry: e, cos: cosine(vec, vecs.get(e.path)) ?? -1 }))
    .filter((x) => x.cos >= MAP.floor)
    .sort((a, b) => b.cos - a.cos)
    .slice(0, MAP.shortlist);
}

/** A capability and the pillar it solves are one family: they never compete for a claim. Pure. */
const family = (a, b) => a.path === b.path || (a.solves ?? []).includes(b.path) || (b.solves ?? []).includes(a.path);

/**
 * What to do with a claim's options: { how: 'meaning', entry, score } when the best is sure and clear of
 * the next option outside its family, { how: 'ask' } when there is something to ask about, { how: 'none' }
 * when nothing is close. Within a family the kind the category prefers wins (a pain is its pillar
 * before the capability that solves it). Pure.
 */
export function decideMatch(short = [], kinds = []) {
  if (!short.length) return { how: 'none' };
  const top = short[0];
  const rival = short.slice(1).find((x) => !family(x.entry, top.entry));
  if (top.cos < MAP.sure || (rival && top.cos - rival.cos < MAP.margin)) return { how: 'ask' };
  const fam = short.filter((x) => family(x.entry, top.entry) && top.cos - x.cos < MAP.margin);
  const rank = (e) => { const i = kinds.indexOf(e.kind); return i < 0 ? 99 : i; };
  const pick = fam.sort((a, b) => rank(a.entry) - rank(b.entry) || b.cos - a.cos)[0] ?? top;
  return { how: 'meaning', entry: pick.entry, score: Math.round(pick.cos * 100) / 100 };
}

/** What the judge is asked about one conversation's borderline claims: items [{ text, side?, options: [{ title, text }] }]. Pure. */
export function judgeMapPrompt(items = []) {
  const system = 'You map what was said in a sales conversation to a company\'s GTM Brain: its message pillars (the pains it leads with), the capabilities of its products, ' +
    'the objections it has an answer for, and the buying signals it watches. For each numbered line, pick the ONE option that line is about, or none. ' +
    'Pick an option only when the line itself states that pain or need (the buyer), that objection, that signal, or that message (our side). Sharing a topic is not enough: ' +
    'a line about building, pricing, staffing or planning the seller\'s own company, a personal goal, or a technical detail is none. Never invent a file and never stretch: none is a good answer. ' +
    'Answer with JSON only: [{"item": <line number>, "pick": <option number or null>, "confidence": <0 to 1>}]';
  const prompt = items.map((it, i) => [`${i + 1}. ${it.side === 'ours' ? '(our side said) ' : '(the buyer said) '}${clip(it.text, 300)}`,
    ...it.options.map((o, j) => `   ${j + 1}) ${clip(o.title, 120)}: ${clip(o.text, 220)}`)].join('\n')).join('\n\n');
  return { system, prompt };
}

/** The judge's answer, one per item: { pick (0-based) | null, confidence } or null when it said nothing about it. Pure. */
export function parseMapJudge(text, items = []) {
  const raw = String(text ?? '');
  const a = raw.indexOf('['), b = raw.lastIndexOf(']');
  let v = null;
  if (a >= 0 && b > a) { try { v = JSON.parse(raw.slice(a, b + 1)); } catch { v = null; } }
  const out = items.map(() => null);
  if (!Array.isArray(v)) return out;
  for (const x of v) {
    const i = Number(x?.item) - 1;
    if (!Number.isInteger(i) || i < 0 || i >= items.length) continue;
    const p = Number(x?.pick);
    const pick = x?.pick != null && Number.isInteger(p) && p >= 1 && p <= items[i].options.length ? p - 1 : null;
    out[i] = { pick, confidence: Math.max(0, Math.min(1, Number(x?.confidence) || 0)) };
  }
  return out;
}

/** The Brain cell a touch is scored against: the persona the contact's title matches, the account's segment. Pure. */
export function cellOf({ title = null, segment = null } = {}, personas = []) {
  return { persona: personaFor(title, personas)?.title ?? null, segment: segment ?? null };
}

const aims = (pillar, cell) => pillar.for.some((f) => [cell.persona, cell.segment].some((n) => n && (norm(f).includes(norm(n)) || norm(n).includes(norm(f)))));

/**
 * Adherence of one of our touches: 'on' when the pillar it used (or the one its capability solves) is
 * aimed at this cell or at everyone, 'off' when aimed elsewhere or when the line matched nothing in the
 * Brain, null when it cannot be told (a buyer's touch, an objection reply, no cell known). Pure.
 */
export function adherenceOf(touch, cell = {}, byPath = new Map()) {
  if (touch?.side !== 'ours') return null;
  if (!touch.brain_path) return touch.category === 'our_reply' ? null : 'off';
  const e = byPath.get(touch.brain_path);
  if (!e) return null;
  const pillars = e.kind === 'pillar' ? [e] : e.kind === 'capability' ? (e.solves ?? []).map((p) => byPath.get(p)).filter(Boolean) : [];
  if (!pillars.length) return null;
  if (pillars.some((p) => !p.for.length)) return 'on';
  if (!cell?.persona && !cell?.segment) return null;
  return pillars.some((p) => aims(p, cell)) ? 'on' : 'off';
}

/**
 * The objections our side missed: in one conversation, the buyer raised an objection whose file has an
 * answer, and no touch of ours used that file. One 'missed' row per raised objection. Pure.
 */
export function missedOf(touches = [], byPath = new Map()) {
  const ours = new Set(touches.filter((t) => t.side === 'ours' && t.brain_path).map((t) => `${t.source_ref}\u0000${t.brain_path}`));
  const seen = new Set();
  const out = [];
  for (const t of touches) {
    if (t.side !== 'buyer' || t.brain_kind !== 'objection' || !t.brain_path || !t.source_ref || !byPath.get(t.brain_path)?.answered) continue;
    const key = `${t.source_ref}\u0000${t.brain_path}`;
    if (ours.has(key) || seen.has(key)) continue;
    seen.add(key);
    out.push({ ...t, row_type: 'missed', side: 'ours', adherence: 'missed', rep: null });
  }
  return out;
}

const sideOf = (fact) => (fact.side === 'ours' || OUR_CATEGORIES.has(fact.category) ? 'ours' : 'buyer');

/** One pillar_touches row. Pure. */
export function touchRow({ ws, fact, match = {}, cell = {}, company = null, contact = null, rev = null, adherence = null }) {
  const side = sideOf(fact);
  return {
    workspace_id: ws, claim_id: fact.id, row_type: 'touch', side, category: fact.category, source_ref: fact.source_ref ?? null,
    observation_id: fact.observation_id ?? null, company_id: company, contact_id: contact, rep: side === 'ours' ? clip(fact.speaker, 120) || null : null,
    brain_path: match.entry?.path ?? null, brain_kind: match.entry?.kind ?? null, match_how: match.how ?? 'none', match_score: match.score ?? null,
    segment: cell.segment ?? null, persona: cell.persona ?? null, motion: null, adherence, said_at: fact.said_at ?? null, brain_rev: rev,
  };
}

/** The text a claim is matched on: what was said; for our reply, the concern it answered. Pure. */
const claimText = (f) => (f.category === 'our_reply' ? clip(f.metadata?.answers, 200) || f.text : f.text);

async function rowsIn(db, table, cols, ws, key, ids, extra = (q) => q) {
  const out = [];
  for (let i = 0; i < ids.length; i += 200) {
    const { data } = await extra(db.from(table).select(cols).eq('workspace_id', ws).in(key, ids.slice(i, i + 200))).then((r) => r, () => ({ data: [] }));
    out.push(...(data ?? []));
  }
  return out;
}

/**
 * Map a workspace's new (or, after a Brain change, last MAP.days of) claims to the Brain and write the
 * rows. `embed` and `judge` default to the Brain's (match.mjs); `judge: null` maps without asking.
 * `dryRun` returns the rows instead of writing them (the sample script). Never throws on a missing
 * table: a workspace that cannot map today maps tomorrow.
 * -> { facts, tagged, unsure, none, asked, missed, remapped, brain_rev, rows? , skipped? }
 */
export async function mapBrainTouches(db, ws, { now = Date.now(), days = MAP.days, embed, judge, buyerVerdict = defaultVerdict, dryRun = false } = {}) {
  return asWorkflowReader({ visibility: 'team' }, ws, () => mapAsTeam(db, ws, { now, days, embed, judge, buyerVerdict, dryRun }));
}

async function mapAsTeam(db, ws, { now, days, embed, judge, buyerVerdict, dryRun }) {
  const files = await listFiles(db, ws, {}, {});
  const entries = mapEntries(files);
  if (!entries.length) return { facts: 0, skipped: 'no_brain_files' };
  const rev = brainRev(entries);
  const byPath = new Map(entries.map((e) => [e.path, e]));
  const { data: state } = await db.from('brain_map_state').select('brain_rev, mapped_through').eq('workspace_id', ws).maybeSingle().then((r) => r, () => ({ data: null }));
  const remapped = !!state?.brain_rev && state.brain_rev !== rev;
  const windowFrom = now - days * DAY;
  const from = state?.brain_rev === rev && state.mapped_through ? Math.max(windowFrom, Date.parse(state.mapped_through) - DAY) : windowFrom;

  const { buyer, ours } = await sharedBuyerFacts(db, ws, { from: new Date(from).toISOString(), limit: MAP.maxFacts, categories: Object.keys(MAP_BY_CATEGORY),
    columns: 'supporting_observation_ids', verdict: buyerVerdict, oursByConversation: true });
  let facts = [...buyer, ...ours.map((f) => ({ ...f, side: 'ours' }))].filter((f) => kindsFor(f).length)
    .map((f) => ({ ...f, observation_id: f.row?.supporting_observation_ids?.[0] ?? null }));
  // A claim already mapped against the same part of the Brain is not asked about again.
  const kindsOf = new Map(facts.map((f) => [f.id, kindsFor(f)]));
  const done = new Set((await rowsIn(db, 'pillar_touches', 'claim_id, brain_rev, row_type', ws, 'claim_id', facts.map((f) => f.id)))
    .filter((r) => r.row_type === 'touch' && r.brain_rev && revFor(r.brain_rev, kindsOf.get(r.claim_id)) === revFor(rev, kindsOf.get(r.claim_id))).map((r) => r.claim_id));
  facts = facts.filter((f) => !done.has(f.id));
  const out = { facts: facts.length, tagged: 0, unsure: 0, none: 0, deferred: 0, asked: 0, missed: 0, remapped, brain_rev: rev };
  if (!facts.length) {
    if (!dryRun) await saveState(db, ws, rev, now);
    return out;
  }

  const texts = facts.map(claimText);
  const vecs = await vectorsOf([...entries.map((e) => e.text), ...texts], embed);
  if (!vecs) return { ...out, skipped: 'no_embeddings' };
  const fileVec = new Map(entries.map((e, i) => [e.path, vecs[i]]));
  const matches = facts.map((f, i) => {
    const kinds = kindsFor(f);
    const short = shortlist(vecs[entries.length + i], kinds, entries, fileVec);
    return { short, ...decideMatch(short, kinds) };
  });

  const shortOf = matches.map((m) => m.short.map((x) => ({ title: x.entry.title, path: x.entry.path, cos: Math.round(x.cos * 100) / 100 })));
  // The borderline ones, one question per conversation.
  const ask = judge === undefined ? judgeFor(db, ws) : judge;
  const byConv = new Map();
  matches.forEach((m, i) => { if (m.how === 'ask') { const k = facts[i].source_ref ?? facts[i].id; if (!byConv.has(k)) byConv.set(k, []); byConv.get(k).push(i); } });
  for (const idx of byConv.values()) {
    for (let at = 0; at < idx.length; at += MAP.perAsk) {
      const part = idx.slice(at, at + MAP.perAsk);
      if (typeof ask !== 'function') { for (const i of part) matches[i] = { how: 'unsure' }; continue; }
      const items = part.map((i) => ({ text: texts[i], side: sideOf(facts[i]), options: matches[i].short.map((s) => ({ title: s.entry.title, text: s.entry.text })) }));
      const { system, prompt } = judgeMapPrompt(items);
      out.asked++;
      const answer = await Promise.resolve(ask({ system, prompt, feature: 'brain-map', max_tokens: 800 })).catch(() => null);
      // No answer (a timeout, a runner away, a failed call) is not "unsure": those claims wait for the next pass.
      if (answer == null) { for (const i of part) matches[i] = { how: 'deferred' }; continue; }
      const picks = parseMapJudge(answer, items);
      part.forEach((i, j) => {
        const p = picks[j];
        matches[i] = p && p.pick != null && p.confidence >= MAP.judgeSure
          ? { how: 'judge', entry: matches[i].short[p.pick].entry, score: Math.round(p.confidence * 100) / 100 }
          : { how: 'unsure' };
      });
    }
  }

  // The cell: the account, the contact's persona, the account's segment from its latest ICP score.
  const company = await companiesOf(db, ws, facts.map((f) => f.entity_id)).catch(() => new Map());
  // Who it was said by (the buyer) or to (ours), else the claim's own entity when that is a person.
  const asked = (f) => (sideOf(f) === 'ours' ? f.metadata?.said_to_contact_id : f.voiced_by) ?? f.entity_id ?? null;
  const contacts = new Map((await rowsIn(db, 'contacts', 'id, job_title', ws, 'id', [...new Set(facts.map(asked).filter(Boolean))])).map((c) => [c.id, c.job_title]));
  const contactOf = (f) => { const id = asked(f); return id && contacts.has(id) ? id : null; };
  const companyIds = [...new Set(facts.map((f) => company.get(f.entity_id)).filter(Boolean))];
  const segmentOf = new Map();
  const preds = await rowsIn(db, 'predictions', 'entity_id, predicted_value, created_at', ws, 'entity_id', companyIds, (q) => q.eq('kind', 'icp_fit').order('created_at', { ascending: false }));
  for (const p of preds.sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)))) {
    if (!segmentOf.has(p.entity_id)) segmentOf.set(p.entity_id, p.predicted_value?.segment_label ?? null);
  }
  const personas = files.filter((f) => f.kind === 'persona');

  const touches = facts.map((f, i) => [f, i]).filter(([, i]) => { if (matches[i].how !== 'deferred') return true; out.deferred++; return false; }).map(([f, i]) => {
    const m = matches[i];
    const co = company.get(f.entity_id) ?? null, contact = contactOf(f);
    const cell = cellOf({ title: contact ? contacts.get(contact) : null, segment: co ? segmentOf.get(co) ?? null : null }, personas);
    const row = touchRow({ ws, fact: f, match: m, cell, company: co, contact, rev });
    row.adherence = adherenceOf(row, cell, byPath);
    if (m.entry) out.tagged++; else if (m.how === 'unsure') out.unsure++; else out.none++;
    return row;
  });
  const missed = missedOf(touches, byPath);
  out.missed = missed.length;
  const rows = [...touches, ...missed];
  // The sample script reads each touch with what was said and the options it had (GET-1593: measured by hand).
  if (dryRun) return { ...out, rows: rows.map((r) => { const i = facts.findIndex((f) => f.id === r.claim_id);
    return { ...r, text: texts[i], shortlist: shortOf[i] }; }) };

  const ids = [...new Set(rows.map((r) => r.claim_id))];
  for (let i = 0; i < ids.length; i += 200) {
    const { error } = await db.from('pillar_touches').delete().eq('workspace_id', ws).in('claim_id', ids.slice(i, i + 200)).then((r) => r, (e) => ({ error: e }));
    if (error) throw new Error(`pillar_touches: ${error.message ?? error}`);
  }
  for (let i = 0; i < rows.length; i += 500) {
    const { error } = await db.from('pillar_touches').insert(rows.slice(i, i + 500)).then((r) => r, (e) => ({ error: e }));
    if (error) throw new Error(`pillar_touches: ${error.message ?? error}`);
  }
  // An objection our side has now answered in that conversation is no longer missed there.
  for (const t of touches.filter((x) => x.side === 'ours' && x.brain_kind === 'objection' && x.brain_path && x.source_ref)) {
    await db.from('pillar_touches').delete().eq('workspace_id', ws).eq('row_type', 'missed').eq('source_ref', t.source_ref).eq('brain_path', t.brain_path).then(() => null, () => null);
  }
  // A claim waiting on the judge keeps the window open: the next pass reads from where this one started.
  await saveState(db, ws, rev, out.deferred ? state?.mapped_through ?? null : now);
  return out;
}

async function saveState(db, ws, rev, through) {
  const at = through == null ? null : typeof through === 'number' ? new Date(through).toISOString() : through;
  await db.from('brain_map_state').upsert({ workspace_id: ws, brain_rev: rev, mapped_through: at, updated_at: new Date().toISOString() }, { onConflict: 'workspace_id' }).then((r) => r, () => null);
}
