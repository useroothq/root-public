// The GTM Brain matches by meaning, not by words (GET-1429).
//
// Before anything creates a NEW file in objections/, competitors/ or personas/ (the update loop, a
// workflow, an agent's propose or write), it asks: is this the same underlying thing as a file the
// brain already has? "Why not just point Claude at our files" and "Copilot already searches our
// files" are one objection ("We can do this with tools we have"); "HubSpot CRM" is HubSpot; "Founder
// or GTM engineer" is the founder persona. Same: the suggestion ADDS to that file (the new phrasing
// under "What they say" with its source and date, the counts, the answer when the file has none).
// Different: a new file.
//
// HOW IT DECIDES, cheapest first:
//   1. The name: the same file name, the same brand key (competitors), or a phrasing / alias / title
//      the file already lists (both ways). Sure, nothing asked.
//   2. Embeddings (embed.ts, text-embedding-3-small, the model claims are embedded with): the title,
//      the phrasings and the opening line of each file, cosine. At MATCH.same or above: the same.
//   3. Borderline (cosine at MATCH.maybe or above, or most of the words shared): a small AI judge, on
//      the workspace's AI source (the person's own Claude or Codex through `root runner`, else the
//      server model on credits). It names the file it is the same as, with a confidence; only at
//      MATCH.sure or above is it the same. No judge, no answer, or not sure: a new file. A wrong
//      merge hides a real objection; a duplicate is cheap to tidy later (tidy.mjs).
// Without an embedding key and a judge it falls back to the word rule the loop used before.
//
// The judge is plugged in by the app that runs it (configureBrainMatch: the API and the worker),
// so the tests and a self-hosted build without a model never wait on one.

import { embedBatch } from '../embed.js';
import { readFile, slug, withoutSource, folderKeyOf, sameClaim } from './markdown.mjs';
import { nameKey } from '../context/selfPages.mjs';
import { createMessage, messageText } from '../llm/modelDoor.mjs';
import { workflowAiSource, runnerRequest, runnerModels } from '../services/workflowOwnPlan.mjs';

/** The folders whose files are matched by meaning before a new one is made. */
export const MATCH_FOLDERS = ['objections', 'competitors', 'personas'];
/**
 * The thresholds. `same`: cosine at which two texts are the same without asking (paraphrases of one
 * objection land around 0.8 with text-embedding-3-small; two different objections of the same
 * product rarely pass 0.7). `maybe`: cosine at which the judge is asked. `words`: the share of words
 * at which the judge is asked too. `sure`: the judge's confidence needed to call it the same.
 */
export const MATCH = { same: 0.8, maybe: 0.5, words: 0.34, sure: 0.7 };
/** The field each kind lists its other names in. */
export const ALIAS_FIELD = { objections: 'phrasings', competitors: 'aliases', personas: 'titles' };
const NOUN = { objections: 'objection', competitors: 'competitor', personas: 'persona' };

const clip = (s, n) => { const t = String(s ?? '').replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };
const WORD = /[a-z0-9][a-z0-9'-]{2,}/g;
const STOP = new Set(['the', 'and', 'for', 'with', 'that', 'this', 'they', 'their', 'our', 'are', 'was', 'have', 'has', 'not', 'but', 'too', 'very', 'about', 'from', 'what', 'when', 'will', 'would', 'want', 'wants', 'need', 'needs', 'why', 'just', 'can', 'already', 'we', 'you']);
const words = (t) => new Set((String(t ?? '').toLowerCase().match(WORD) ?? []).filter(w => !STOP.has(w)));
const share = (a, b) => { const x = words(a), y = words(b); return x.size ? [...x].filter(w => y.has(w)).length / x.size : 0; };

/** A phrasing line as plain words: the quoted words when it is a quote, its source tail dropped. Pure. */
export function phraseOf(line) {
  const t = withoutSource(line);
  const q = /^[“"](.+?)[”"]/.exec(t);
  return clip(q ? q[1] : t, 200);
}

/**
 * A file (or a new file only suggested so far) as the matcher reads it: { path, folder, id, title,
 * aliases, lead, fields, text }. `text` is what is embedded. Pure.
 */
export function matchEntry({ path, body = '', title = null, id = null, pending = false }) {
  const f = readFile(path, body ?? '');
  const folder = folderKeyOf(path);
  const aliases = [...new Set((f.fields?.[ALIAS_FIELD[folder]] ?? []).map(phraseOf).filter(Boolean))].slice(0, 12);
  const lead = clip(withoutSource(String(f.content ?? '').replace(/^#\s+.+$/m, '').split(/\n\s*\n|\n## /).map(s => s.trim()).find(s => s && !s.startsWith('#')) ?? ''), 300);
  const name = clip(title ?? f.title, 160);
  return { path, folder, id, pending, title: name, key: path.split('/').pop().replace(/\.md$/, ''), aliases, lead, fields: f.fields ?? {},
    text: clip([name, ...aliases.slice(0, 6), lead].filter(Boolean).join('. '), 900) };
}

/** A new file's input as the matcher reads it (section/path, title, body, fields, evidence). Pure. */
export function candidateEntry(input, path) {
  const folder = folderKeyOf(path);
  const quotes = (input?.evidence?.quotes ?? []).map(q => (typeof q === 'string' ? q : q?.text)).filter(Boolean).slice(0, 3);
  const f = input?.replace ? readFile(path, input.replace) : null;
  const title = clip(input?.title ?? f?.title ?? path.split('/').pop().replace(/\.md$/, '').replace(/-/g, ' '), 160);
  const aliases = [...(input?.fields?.[ALIAS_FIELD[folder]] ?? []), ...(f?.fields?.[ALIAS_FIELD[folder]] ?? [])].map(phraseOf).filter(Boolean).slice(0, 6);
  const lead = clip(withoutSource(String(input?.body ?? f?.content ?? '').replace(/^#\s+.+$/m, '').trim().split(/\n\s*\n/)[0] ?? ''), 300);
  return { path, folder, title, key: path.split('/').pop().replace(/\.md$/, ''), aliases, lead, quotes,
    text: clip([title, ...aliases, ...quotes.map(q => clip(q, 160)), lead].filter(Boolean).join('. '), 900) };
}

/** How many of the words two entries share, the best of title-to-title and title-to-phrasing, both ways. Pure. */
export function wordScore(a, b) {
  const as = [a.title, ...(a.aliases ?? [])], bs = [b.title, ...(b.aliases ?? [])];
  let best = 0;
  for (const x of as) for (const y of bs) best = Math.max(best, share(x, y), share(y, x));
  return best;
}

const same = (x, y) => { const a = String(x ?? '').trim().toLowerCase(), b = String(y ?? '').trim().toLowerCase(); return !!a && a === b; };
/** The entry the candidate is by name: the file name, the brand key, a phrasing or alias it lists. Pure. */
export function nameMatch(c, entries) {
  const k = slug(c.title);
  for (const e of entries) {
    if (k && (k === e.key || k === slug(e.title))) return { entry: e, how: 'name' };
    if (e.folder === 'competitors' && nameKey(c.title) && [e.title, ...e.aliases].some(x => nameKey(x) === nameKey(c.title))) return { entry: e, how: 'name' };
    if (e.aliases.some(a => same(a, c.title) || (sameClaim(a, c.title) && sameClaim(c.title, a)))) return { entry: e, how: 'phrasing' };
    if ((c.aliases ?? []).some(a => same(a, e.title))) return { entry: e, how: 'phrasing' };
  }
  return null;
}

/** Cosine similarity. Pure. */
export function cosine(a, b) {
  if (!a || !b || a.length !== b.length) return null;
  let d = 0, x = 0, y = 0;
  for (let i = 0; i < a.length; i++) { d += a[i] * b[i]; x += a[i] * a[i]; y += b[i] * b[i]; }
  return x && y ? d / Math.sqrt(x * y) : null;
}

// ── Embeddings and the judge, plugged in ─────────────────────────────────────

const config = { embed: (texts) => embedBatch(texts), judge: null };
/**
 * Plug in how the brain embeds and judges: `embed(texts) -> vectors | null`, `judge(db, ws, actor) ->
 * ask | null` (ask({ system, prompt }) -> text | null). The API and the worker plug in brainJudge.
 */
export function configureBrainMatch({ embed, judge } = {}) {
  if (embed !== undefined) config.embed = embed;
  if (judge !== undefined) config.judge = judge;
  cache.clear();
}
/** The judge for a workspace and actor, or null when none is plugged in. */
export const judgeFor = (db, ws, actor = {}) => (typeof config.judge === 'function' ? config.judge(db, ws, actor) : null);

const cache = new Map();
/** Vectors for texts (cached by text), or null when there is no embedding key. */
export async function vectorsOf(texts, embed = config.embed) {
  if (typeof embed !== 'function' || !texts.length) return null;
  const missing = [...new Set(texts.filter(t => !cache.has(t)))];
  if (missing.length) {
    let out = null;
    try { out = await embed(missing); } catch { out = null; }
    if (!out || out.length !== missing.length) return null;
    missing.forEach((t, i) => cache.set(t, out[i]));
    while (cache.size > 2000) cache.delete(cache.keys().next().value);
  }
  return texts.map(t => cache.get(t) ?? null);
}

/** What the judge is asked about one new entry and its closest files. Pure. */
export function judgePrompt(folder, c, options) {
  const noun = NOUN[folder] ?? 'entry';
  const line = (e) => [e.title, e.aliases.length ? `also said as: ${e.aliases.slice(0, 4).join(' | ')}` : null, e.lead || null].filter(Boolean).join(' · ');
  const system = `You keep a company's GTM Brain tidy: one file per underlying ${noun}. Decide if a new ${noun} is the same underlying ${noun} as one of the existing files, said in other words. ` +
    (folder === 'objections' ? 'Two objections are the same when one answer handles both: "Why not just point Claude at our files" and "Copilot already searches our files" are both "We can do this with tools we have". Price and data privacy are different objections even when raised together. '
      : folder === 'competitors' ? 'Two competitors are the same when they are the same company or product under another name ("HubSpot CRM" and "HubSpot"). A category ("CRM") and one product in it are the same only when the file is about the category. '
        : 'Two personas are the same when they are the same buyer role with the same job and problems ("Founder" and "Founder or GTM engineer"), not when they merely work together. ') +
    'When unsure, say no match: a duplicate is cheap to merge later, a wrong merge hides a real one. Answer with JSON only: {"match": <the number of the existing file, or null>, "confidence": <0 to 1>, "theme": "<a short name for the underlying ' + noun + (folder === 'objections' ? ', a theme like Price, Data privacy, No proof yet' : '') + '>", "why": "<one short line>"}';
  const prompt = `New ${noun}: ${line(c)}${c.quotes?.length ? `\nIn the buyer's words: ${c.quotes.map(q => `"${clip(q, 160)}"`).join(' ')}` : ''}\n\nExisting files:\n${options.map((e, i) => `${i + 1}. ${line(e)}`).join('\n')}`;
  return { system, prompt };
}

/** The judge's answer: { pick (0-based index) | null, confidence, theme, why }, or null when unreadable. Pure. */
export function parseJudge(text, n) {
  const raw = String(text ?? '');
  const a = raw.indexOf('{'), b = raw.lastIndexOf('}');
  if (a < 0 || b <= a) return null;
  let v;
  try { v = JSON.parse(raw.slice(a, b + 1)); } catch { return null; }
  const m = Number(v?.match);
  const pick = Number.isInteger(m) && m >= 1 && m <= n ? m - 1 : null;
  const confidence = Math.max(0, Math.min(1, Number(v?.confidence) || 0));
  return { pick, confidence, theme: clip(v?.theme, 120) || null, why: clip(v?.why, 200) || null };
}

/**
 * The existing file a new entry is the same as, or null (make a new file). `entries`: the folder's
 * files (and new files only suggested so far), as matchEntry reads them. `judge`: ask({ system,
 * prompt }) -> text, or null. -> { entry, how: 'name' | 'phrasing' | 'meaning' | 'judge' | 'words', score, why?, theme? } | null
 */
export async function findMatch(candidate, entries, { judge = null, embed = config.embed } = {}) {
  const pool = entries.filter(e => e.path !== candidate.path);
  if (!pool.length) return null;
  const byName = nameMatch(candidate, pool);
  if (byName) return { ...byName, score: 1 };
  const vecs = await vectorsOf([candidate.text, ...pool.map(e => e.text)], embed);
  const scored = pool.map((e, i) => ({ e, cos: vecs ? cosine(vecs[0], vecs[i + 1]) : null, words: wordScore(candidate, e) }))
    .sort((x, y) => (y.cos ?? -1) - (x.cos ?? -1) || y.words - x.words);
  const top = scored[0];
  if (top.cos != null && top.cos >= MATCH.same) return { entry: top.e, how: 'meaning', score: Math.round(top.cos * 100) / 100 };
  const maybe = scored.filter(s => (s.cos ?? 0) >= MATCH.maybe || s.words >= MATCH.words).slice(0, 4);
  if (!maybe.length) return null;
  if (typeof judge === 'function') {
    const { system, prompt } = judgePrompt(candidate.folder, candidate, maybe.map(s => s.e));
    const ans = parseJudge(await Promise.resolve(judge({ system, prompt, feature: 'brain-match' })).catch(() => null), maybe.length);
    if (ans?.pick != null && ans.confidence >= MATCH.sure) return { entry: maybe[ans.pick].e, how: 'judge', score: ans.confidence, why: ans.why, theme: ans.theme };
    if (ans) return null;   // the judge answered: not the same, or not sure enough
  }
  // No judge (or no answer): the word rule the loop always used, and only without embeddings to say otherwise.
  const w = scored.filter(s => s.words >= 0.5).sort((x, y) => y.words - x.words)[0];
  if (w && (w.cos == null || w.cos >= MATCH.maybe)) return { entry: w.e, how: 'words', score: Math.round(w.words * 100) / 100 };
  return null;
}

// ── Adding to the match instead of a new file ───────────────────────────────

const numOf = (v) => (Number.isFinite(Number(v)) && v !== '' && v != null ? Number(v) : null);
const TEXT_ONCE = { objections: ['response'], competitors: ['how_we_win'], personas: ['role', 'how_they_buy'] };
const COUNTS = { objections: ['raised'], competitors: ['mentions', 'deals'], personas: [] };

/**
 * The phrasing line a new entry adds to the file it matched: the buyer's own words when there is a
 * quote (with its label), else the new title as a plain line (never in quote marks: it is not their words). Pure.
 */
export function phrasingLine(input) {
  const q = (input?.evidence?.quotes ?? []).find(x => (typeof x === 'string' ? x : x?.text));
  if (q) { const text = clip(typeof q === 'string' ? q : q.text, 240); const label = typeof q === 'string' ? null : clip(q.label, 100); return `"${text}"${label ? ` ${label}` : ''}`; }
  return clip(input?.title, 200);
}

/**
 * A new file's input turned into an addition to the file it matched (pure): the match's path and
 * title, no new opening text, its other name under the kind's alias field, counts added when this
 * phrasing is new to the file (kept when it was already there), text fields only where the file has
 * none, the evidence and links as they came.
 */
export function addToMatch(input, entry, match = {}) {
  const folder = entry.folder;
  const fields = { ...(input?.fields ?? {}) };
  const aliasKey = ALIAS_FIELD[folder];
  const phrase = phrasingLine(input);
  const titled = (t) => [entry.title, ...entry.aliases].some(x => same(phraseOf(x), phraseOf(t)) || (sameClaim(phraseOf(x), phraseOf(t)) && sameClaim(phraseOf(t), phraseOf(x))));
  const isNew = !!phrase && !titled(input?.title ?? '') && !titled(phrase);
  const given = Array.isArray(fields[aliasKey]) ? [...fields[aliasKey]] : fields[aliasKey] ? [fields[aliasKey]] : [];
  if (folder === 'personas') { if (isNew && input?.title) given.push(clip(input.title, 160)); }
  else if (isNew) given.push(phrase);
  if (given.length) fields[aliasKey] = given; else delete fields[aliasKey];
  for (const k of TEXT_ONCE[folder] ?? []) if (entry.fields?.[k] && fields[k] != null) { delete fields[k]; if (k === 'response') delete fields.status; }
  for (const k of COUNTS[folder] ?? []) {
    const had = numOf(entry.fields?.[k]), add = numOf(fields[k]);
    if (add == null) continue;
    fields[k] = had == null ? add : isNew ? had + add : Math.max(had, add);
  }
  if (folder === 'objections' && fields.trend && entry.fields?.trend === 'rising' && fields.trend !== 'rising') delete fields.trend;
  const how = { name: 'the same name', phrasing: 'a phrasing it already lists', meaning: 'the same meaning', judge: match.why ?? 'judged the same', words: 'mostly the same words' }[match.how] ?? 'the same';
  const why = `Same ${NOUN[folder] ?? 'thing'} as "${entry.title}" (${how})`;
  const out = {
    ...(entry.pending ? { path: entry.path } : { item_id: entry.id, path: entry.path }), section: folder, title: entry.title, body: null, fields,
    ...(input?.evidence ? { evidence: input.evidence } : {}), ...(input?.links ? { links: input.links } : {}), ...(input?.source ? { source: input.source } : {}),
    reason: clip(`${input?.reason ? `${input.reason}. ` : ''}${why}`, 400),
  };
  return out;
}

// ── The judge on the workspace's AI source ───────────────────────────────────

const sleep = (ms) => new Promise(r => setTimeout(r, ms));
/** The workspace's owner (or first admin), who an own-plan call is queued for when no person asked. */
async function ownerId(db, ws) {
  const { data } = await db.from('workspace_members').select('user_id, role').eq('workspace_id', ws).limit(200).then(r => r, () => ({ data: [] }));
  const rank = (r) => ({ owner: 0, founder: 0, admin: 1 }[String(r ?? '').toLowerCase()] ?? 2);
  return (data ?? []).sort((a, b) => rank(a.role) - rank(b.role))[0]?.user_id ?? null;
}

/**
 * The brain's judge for a workspace: ask({ system, prompt, feature, max_tokens }) -> text | null. On the
 * workspace's AI source (workspaces.workflow_ai_source): 'own_plan' queues the call for the person's
 * `root runner` (own_model_calls, Haiku tier) and waits up to `waitMs`, then gives up (null: the caller
 * makes a new file); 'credits' asks the server model, metered to the workspace.
 */
export function brainJudge(db, ws, { userId = null, waitMs = 45_000, pollMs = 1500, wait = sleep, now = Date.now, source: forced = null, featurePrefix = '' } = {}) {
  // `source` forces where it asks: the setup research passes 'credits', it never waits on a runner (GET-1463).
  let source = forced, away = false;
  return async ({ system, prompt, feature: asked = 'brain-match', max_tokens = 600 }) => {
    const feature = `${featurePrefix}${asked}`;
    source ??= await workflowAiSource(db, ws).catch(() => 'credits');
    if (away) return null;   // the runner did not answer once: the rest of this run does not wait again
    const messages = [{ role: 'user', content: prompt }];
    if (source === 'own_plan') {
      const owner = userId ?? await ownerId(db, ws);
      if (!owner) return null;
      const { data: call, error } = await db.from('own_model_calls').insert({ job_id: null, workspace_id: ws, owner_user_id: owner, feature: `brain:${feature}`,
        request: runnerRequest({ feature, system, messages, max_tokens, temperature: 0, models: runnerModels('haiku') }) }).select('id').single();
      if (error || !call?.id) { console.warn('[brain-match] judge call not queued:', error?.message ?? 'no id'); return null; }
      const started = now();
      try {
        for (;;) {
          const { data: row } = await db.from('own_model_calls').select('status, answer').eq('id', call.id).maybeSingle();
          if (row?.status === 'done') return row.answer ?? null;
          if (row?.status === 'failed' || !row) return null;
          if (now() - started > waitMs) { away = true; return null; }
          await wait(pollMs);
        }
      } finally { await db.from('own_model_calls').delete().eq('id', call.id).then(() => null, () => null); }
    }
    try {
      const msg = await createMessage({ feature, tier: 'extraction', max_tokens, system, messages, temperature: 0, meter: { workspaceId: ws }, accept: (t) => t.includes('{') });
      return messageText(msg) || null;
    } catch (e) { console.warn('[brain-match] judge unavailable:', e?.message ?? e); return null; }
  };
}
