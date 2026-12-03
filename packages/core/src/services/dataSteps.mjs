// Data steps in Plays (GET-1480): the outside data a Play needs that calls, email and the CRM do not
// have, on Root's own keys, charged to the workspace as data credits.
//
//   linkedin_posts      a creator's recent LinkedIn posts                      Apify harvestapi~linkedin-profile-posts
//   linkedin_engagers   the people who commented on (or reacted to) posts     Apify harvestapi~linkedin-post-comments / -reactions
//   find_companies      companies that match a description                     Exa /search, category company
//   company_signals     accounts (in the CRM, or rows) with fresh news: hiring, funding, a new tool   Exa /search, category news
//   find_people         the right people at each company, by title tiers       Blitz /v2/search/waterfall-icp-keyword
//   find_email          a verified work email for each person                  Blitz /v2/enrichment/email
//   icp_check           each row against the ICP in the Brain: why it fits, the misfits dropped,
//                       the ones already in the CRM dropped                    our model (usage, not credits)
//
// RULES EVERY DATA STEP KEEPS
//   - A cap per run (`max`), clamped to a hard ceiling; a test run takes at most TEST_MAX.
//   - The credit gate before it spends; a lookup that finds nothing costs nothing.
//   - Its rows go to the next step as JSON ({{steps.<id>.output}}), the same as an AI step's.
//   - It never sends anything to anyone.

import { createMessage, messageText, recordModelUsage } from '../llm/modelDoor.mjs';
import { jev, jevKey } from '../llm/jev.mjs';
import { dataStepModel } from './playModels.mjs';
import { parseFile } from '../brain/markdown.mjs';
import { brainSignals, brainSearchPhrases, brainSection, brainCompetitorNames, brainPersonaTitles, brainSegments } from '../brain/read.mjs';

// A test shows 10 rows (GET-1556): enough to judge a Play by before a real run is paid for. Tests charge no data credits.
export const TEST_MAX = 10;
/**
 * Credits per unit (one credit is $0.01; what it costs us, 2026-11-21):
 *   linkedin_posts     1 per post               Apify ~$0.002
 *   linkedin_engagers  1 per person             Apify ~$0.002
 *   find_companies     1 per company returned   Exa ~$0.007 a search + ~$0.001 a summary
 *   company_signals    2 per account checked    Exa ~$0.005 (a search, 2 summaries), news or not: the search is the work
 *   find_people        1 per person             Blitz flat ($99 for 200k records)
 *   find_email         6 per email found        Blitz flat; cut from 10 (GET-1488) so a level's credits go further.
 *                      NOTE: an enrichment-route work email is still CREDIT_COSTS.work_email (10); these two no longer match.
 */
export const DATA_CREDITS = Object.freeze({
  linkedin_posts: 1, linkedin_engagers: 1, find_companies: 1, company_signals: 2, find_people: 1, find_email: 6, icp_check: 0,
});
/** Where each step's credits are counted (meters CREDIT_CATEGORIES). */
const CATEGORY = { linkedin_posts: 'research', linkedin_engagers: 'research', find_companies: 'research', company_signals: 'signals', find_people: 'enrichment', find_email: 'enrichment' };
/** Default and ceiling of `max` per step. */
export const DATA_LIMITS = Object.freeze({
  linkedin_posts: [10, 50], linkedin_engagers: [100, 500], find_companies: [25, 100], company_signals: [50, 200],
  find_people: [3, 10], find_email: [50, 200], icp_check: [200, 500],
});
export const DATA_STEP_TYPES = new Set(Object.keys(DATA_LIMITS));
/** Steps that bring in people or companies from outside: an icp_check must come after them, before any output. */
export const OUTSIDE_SOURCES = new Set(['linkedin_engagers', 'find_companies', 'find_people']);
export const DATA_STEP_NAME = {
  linkedin_posts: 'LinkedIn posts', linkedin_engagers: 'People on the posts', find_companies: 'Find companies',
  company_signals: 'Account signals', find_people: 'Find people', find_email: 'Find emails', icp_check: 'Check the ICP',
};
const PROVIDER = { linkedin_posts: 'apify', linkedin_engagers: 'apify', find_companies: 'exa', company_signals: 'exa', find_people: 'blitz', find_email: 'blitz' };
const KEY_ENV = { apify: 'APIFY_TOKEN', exa: 'EXA_API_KEY', blitz: 'BLITZ_API_KEY' };

const clip = (s, n = 300) => { const t = String(s ?? '').replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };
const list = (v) => (Array.isArray(v) ? v : typeof v === 'string' ? v.split(/[\n,]+/) : []).map((x) => String(x).trim()).filter(Boolean);
export const domainOf = (u) => { try { return new URL(/^https?:/i.test(String(u)) ? String(u) : `https://${u}`).hostname.replace(/^www\./, '').toLowerCase(); } catch { return null; } };
const linkedinKey = (u) => String(u ?? '').toLowerCase().replace(/[?#].*$/, '').replace(/\/+$/, '').replace(/^https?:\/\/(www\.)?/, '');

/** The cap a step runs with. Pure. */
export function capOf(type, max, { test = false } = {}) {
  const [def, ceil] = DATA_LIMITS[type] ?? [10, 50];
  const n = Number.isFinite(Number(max)) && Number(max) > 0 ? Math.min(Math.floor(Number(max)), ceil) : def;
  return test ? Math.min(n, TEST_MAX) : n;
}

/** The most credits one run of these steps can spend (for the estimate shown before a Play is made). Pure. */
export function dataCreditsMax(steps = []) {
  let rows = 0, total = 0;
  for (const s of steps) {
    const t = s?.type;
    if (!DATA_STEP_TYPES.has(t)) continue;
    const cap = capOf(t, s?.config?.max);
    const n = t === 'find_people' ? Math.max(rows, 1) * cap : t === 'find_email' ? Math.min(cap, Math.max(rows, cap)) : cap;
    total += n * (DATA_CREDITS[t] ?? 0);
    if (t !== 'icp_check') rows = n;
  }
  return total;
}

/**
 * What is wrong with a Play's data steps, or null. A source from outside must be checked against the
 * ICP before anything leaves the Play (a table, a draft, a post); each step needs its input. Pure.
 */
export function dataStepsProblem(steps = []) {
  let unchecked = null;
  for (const s of steps) {
    const t = s?.type, c = s?.config ?? {};
    // linkedin_posts with no `creators` searches LinkedIn (`search`, else the Brain's Signals and
    // Keywords), and company_signals with no `signal` looks for the Brain's Signals (GET-1520). Neither
    // is an error any more: the Brain is the answer, and a Brain with nothing in it stops at run time.
    if (t === 'find_companies' && !String(c.query ?? '').trim() && !['customers', 'icp'].includes(c.like)) return { error: 'query_required', message: 'Find companies needs `query` (the companies to find, in words) or `like`: "customers" (like your closed-won accounts) or "icp" (the ICP in the Brain).' };
    if (t === 'find_people' && !list(c.titles).length) return { error: 'titles_required', message: 'Find people needs `titles`: the job titles to find, best first.' };
    // A LinkedIn search brings people in (its authors are the leads), so it is checked like any other
    // outside source (GET-1520). Reading named creators' posts brings in posts, not people: unchanged.
    if (OUTSIDE_SOURCES.has(t) || (t === 'linkedin_posts' && !list(c.creators).length)) unchecked = t;
    if (t === 'icp_check') unchecked = null;
    const leaves = ['save_rows', 'gmail', 'email', 'slack', 'webhook', 'hubspot', 'create_record', 'update_record'].includes(t);
    if (leaves && unchecked) return { error: 'icp_check_required', message: `Add an icp_check step after ${DATA_STEP_NAME[unchecked]} and before ${t}: rows from outside are checked against the ICP in the Brain, and the ones already in the CRM are dropped, before they go anywhere.` };
  }
  return null;
}

// ── Providers (each takes `fetch` so tests run without the network) ─────────

async function asJson(resp, provider) {
  const text = await resp.text();
  let body = null;
  try { body = text ? JSON.parse(text) : null; } catch { /* not JSON */ }
  if (!resp.ok) {
    const msg = body?.message ?? body?.error?.message ?? body?.error ?? clip(text, 160);
    const err = new Error(`${provider} ${resp.status}: ${msg}`);
    err.status = resp.status;
    throw err;
  }
  return body;
}

/** Apify: run an actor and wait for its items (at most 300 s). */
export async function apifyItems(actor, input, { token, fetch = globalThis.fetch, maxItems = null } = {}) {
  // The cap goes in the actor's own input (maxItems, maxPosts): a URL maxItems sets a cost ceiling Apify
  // refuses below its minimum ($0.002) on a small run. `maxItems` here only limits what is read back.
  const q = new URLSearchParams({ timeout: '280', ...(maxItems ? { limit: String(maxItems) } : {}) });
  const resp = await fetch(`https://api.apify.com/v2/acts/${actor}/run-sync-get-dataset-items?${q}`, {
    method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify(input),
  });
  const body = await asJson(resp, 'apify');
  return Array.isArray(body) ? body : [];
}

/** Exa search. */
export async function exaSearch(body, { key, fetch = globalThis.fetch } = {}) {
  const resp = await fetch('https://api.exa.ai/search', { method: 'POST', headers: { 'x-api-key': key, 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return (await asJson(resp, 'exa'))?.results ?? [];
}

/** Blitz, one call. */
export async function blitz(path, body, { key, fetch = globalThis.fetch } = {}) {
  const resp = await fetch(`https://api.blitz-api.ai${path}`, { method: 'POST', headers: { 'x-api-key': key, 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return asJson(resp, 'blitz');
}

// ── Rows from provider answers (pure) ─────────────────────────────────────

export const postRow = (it) => ({ post_url: it?.linkedinUrl ?? null, author: it?.author?.name ?? null, author_url: it?.author?.linkedinUrl ?? null,
  posted_at: it?.postedAt?.date ?? null, content: clip(it?.content, 400), comments: it?.engagement?.comments ?? null, likes: it?.engagement?.likes ?? null });

/** Posts from a LinkedIn search as leads (GET-1520): the author is the person, so the row carries
 *  their profile as `linkedin_url` (what icp_check and find_email read) and their headline. Pure. */
export function searchPostRows(items = []) {
  const seen = new Set();
  const out = [];
  for (const it of Array.isArray(items) ? items : []) {
    if (!it?.linkedinUrl) continue;
    const r = postRow(it);
    const who = it.author?.linkedinUrl ?? null;
    // One row per author: a person posting twice about the same thing is one lead, not two.
    const k = (who ?? r.post_url).toLowerCase();
    if (seen.has(k)) continue;
    seen.add(k);
    out.push({ name: r.author, linkedin_url: who, headline: it.author?.info ? clip(it.author.info, 160) : null, ...r, matched: it.query?.search ?? null });
  }
  return out;
}

/** The Brain signal a numbered answer names ("2: ..." is the second), or null. Pure. */
export function brainSignalOf(summary, signals = []) {
  const m = /^\s*(\d+)\s*[:.)-]/.exec(String(summary ?? ''));
  const i = m ? Number(m[1]) - 1 : -1;
  return i >= 0 && i < signals.length ? signals[i] : null;
}

/**
 * A title and company from a LinkedIn headline (GET-1561): the first " | "-part that reads
 * "<title> at <company>" or "<title> @ <company>". For when the lookup finds nothing: "Head of
 * Sales @ Harborline" -> { title, company }. Null when no part says it plainly. Pure.
 */
const JOB_WORD = /\b(founder|co-?founder|ceo|cto|coo|cfo|cmo|cro|cso|chief|president|owner|partner|principal|head|vp|vice president|director|manager|lead|engineer|architect|operator|consultant|advisor|strategist|specialist|analyst|executive|officer|developer|designer|marketer|seller|recruiter|sdr|bdr|ae|account|sales|revops|marketing|growth|gtm)\b/i;

export function headlineJob(headline) {
  // Decorative letters ("𝐂𝐄𝐎 𝐚𝐭 …", LinkedIn's bold and italic fonts) read as plain ones first.
  for (const part of String(headline ?? '').normalize('NFKC').split(/\s+[|·•]\s+|\s*\|\s*/)) {
    const m = /^(.{2,60}?)\s*(?:@|\s+at\s+)\s*([^\s@].{0,58}?)\s*$/i.exec(part.replace(/[^\p{L}\p{N}&@.,'’()\- ]/gu, ' ').replace(/\s+/g, ' ').trim());
    if (!m) continue;
    const title = m[1].trim(), company = m[2].replace(/[.,]+$/, '').trim();
    if (title.split(' ').length > 8 || company.split(' ').length > 6 || /^(the|a|an|my|our|your)$/i.test(company)) continue;
    // A title names a job: "Built a Global Tech Company Starting at Age 24" is not one.
    if (!JOB_WORD.test(title)) continue;
    return { title, company };
  }
  return null;
}

export function engagerRows(items, kind) {
  const out = [];
  const seen = new Set();
  for (const it of items ?? []) {
    const a = it?.actor ?? {};
    const k = linkedinKey(a.linkedinUrl) || a.name;
    // A company page that commented is not a person to reach.
    if (!a.name || !k || seen.has(k) || /linkedin\.com\/company\//i.test(String(a.linkedinUrl ?? ''))) continue;
    seen.add(k);
    out.push({ name: a.name, headline: clip(a.position, 200) || null, linkedin_url: a.linkedinUrl ?? null,
      engaged: kind === 'reactions' ? `Reacted (${String(it?.reactionType ?? 'like').toLowerCase()})` : 'Commented',
      comment: kind === 'comments' ? clip(it?.commentary, 300) || null : null, post_url: it?.postUrl ?? it?.query?.post ?? null });
  }
  return out;
}

export const companyRow = (r) => ({ name: clip(r?.title, 120).replace(/\s[|·–-]\s.*$/, ''), domain: domainOf(r?.url), url: r?.url ?? null, about: clip(r?.summary ?? r?.text, 300) || null });

export const peopleRows = (resp, company) => (resp?.results ?? []).map((r) => {
  const p = r?.person ?? r ?? {};
  const job = (p.experiences ?? []).find((e) => e?.job_is_current) ?? {};
  return { name: p.full_name ?? [p.first_name, p.last_name].filter(Boolean).join(' '), title: job.job_title ?? clip(p.headline, 120) ?? null,
    linkedin_url: p.linkedin_url ?? null, company: job.company_name ?? company?.name ?? null, domain: job.company_domain ?? company?.domain ?? null,
    ...(Number(r?.icp) > 0 ? { found_as: Number(r.icp) } : {}) };
}).filter((r) => r.name);

/**
 * The people search's tiers, best first (GET-1534, GET-1553): the asked titles, then the segment's
 * buyers (each matched to a persona by name or title, or asked for as a title when none matches),
 * then the remaining personas. A title is asked for once; at most 6 tiers. Pure.
 * -> [{ label, titles }]
 */
export function peopleTiers(asked = [], personas = [], segment = null, { fallback } = {}) {
  const tiers = [{ label: 'Asked titles', titles: asked }];
  if (fallback === false) return tiers;
  const norm = (t) => String(t ?? '').trim().toLowerCase();
  const seen = new Set(asked.map(norm));
  const used = new Set();
  const add = (label, titles) => {
    const rest = titles.filter((t) => !seen.has(norm(t)));
    rest.forEach((t) => seen.add(norm(t)));
    if (rest.length && tiers.length < 6) tiers.push({ label, titles: rest });
  };
  const matches = (b, p) => norm(p.persona) === b || p.titles.some((t) => norm(t) === b) || norm(p.persona).startsWith(`${b} `);
  for (const buyer of list(segment?.fields?.buyers)) {
    const b = norm(buyer);
    if (!b) continue;
    const p = personas.find((x) => !used.has(x) && matches(b, x));
    if (p) { used.add(p); add(p.persona, p.titles); } else add(String(buyer).trim(), [String(buyer).trim()]);
  }
  for (const p of personas) if (!used.has(p)) add(p.persona, p.titles);
  return tiers;
}

// ── The ICP check ─────────────────────────────────────────────────────────

const stripFront = (md) => String(md ?? '').replace(/^---\n[\s\S]*?\n---\n?/, '').trim();

/** The ICP in the Brain, icp/core.md first. -> text | null */
export async function brainIcpText(supabase, ws) {
  const { data, error } = await supabase.from('workspace_context_files').select('path, body').eq('workspace_id', ws).like('path', 'brain/icp/%').limit(20);
  if (error) return null;
  const files = (data ?? []).filter((f) => stripFront(f.body) && parseFile(f.body ?? '').meta.status !== 'archived').sort((a, b) => (a.path === 'brain/icp/core.md' ? -1 : b.path === 'brain/icp/core.md' ? 1 : a.path.localeCompare(b.path)));
  return files.length ? files.map((f) => stripFront(f.body)).join('\n\n').slice(0, 6000) : null;
}

/** One line per row for the model. Pure. */
/** How many leads one ICP-check call judges, and the model asked again for any a call leaves out (GET-1558). */
export const ICP_BATCH = 10;
export const ICP_FALLBACK_MODEL = 'deepseek/deepseek-v4.1-flash';

/**
 * This Play's own judged leads (GET-1568): the newest a person kept and dropped on it, with the reason
 * they gave, as lines for the ICP check. What a team wants from one source (LinkedIn commenters) is
 * not what it wants from another (funding news), so each Play learns from its own thumbs, from the
 * next run. -> { kept: [line], dropped: [line] }. Never throws.
 */
export async function playExamples(supabase, ws, playId, { each = 12 } = {}) {
  const none = { kept: [], dropped: [] };
  if (!supabase || !playId) return none;
  const prefix = `lead:${playId}:`;
  try {
    const { data } = await supabase.from('ri_decisions').select('decision_id, verdict, verdict_note, payload, updated_at')
      .eq('workspace_id', ws).eq('category', 'lead_feedback').like('decision_id', `${prefix}%`).order('updated_at', { ascending: false }).limit(200);
    const lineOf = (r) => {
      const row = r.payload?.row ?? {};
      const who = [row.name, row.title ?? row.headline, row.company].filter(Boolean).map((x) => clip(x, 90)).join(' | ');
      return who ? `${who}${r.verdict === 'rejected' && r.verdict_note ? ` (why not: "${clip(r.verdict_note, 120)}")` : ''}` : null;
    };
    const mine = (data ?? []).filter((r) => String(r.decision_id ?? '').startsWith(prefix));
    return { kept: mine.filter((r) => r.verdict === 'accepted').map(lineOf).filter(Boolean).slice(0, each),
      dropped: mine.filter((r) => r.verdict === 'rejected').map(lineOf).filter(Boolean).slice(0, each) };
  } catch { return none; }
}

export function icpPrompt(icp, rows, segments = [], examples = null) {
  const lines = rows.map((r, i) => `${i + 1}. ${Object.entries(r).filter(([k, v]) => v != null && v !== '' && !/^(why_it_fits|fits|segment)$/.test(k)).map(([k, v]) => `${k}: ${clip(v, 160)}`).join(' | ')}`);
  // An ICP with segments (GET-1552): the check also says which one a lead belongs to.
  const segs = segments.length
    ? `\n\nThe profile has these segments:\n${segments.map((x) => `- ${segmentBrief(x)}`).join('\n')}\nFor each row that fits, also name the ONE segment it fits best, by its exact name before the colon; null if none.`
    : '';
  // This Play's own judged leads (GET-1568): what the team kept and dropped from this source.
  const ex = examples && (examples.kept?.length || examples.dropped?.length)
    ? `\n\nThe team already judged leads from this same Play. Judge new rows the way they did: a row like the ones they dropped does not fit, even if the profile alone would let it through.\nKept:\n${(examples.kept ?? []).map((x) => `- ${x}`).join('\n') || '- (none yet)'}\nDropped:\n${(examples.dropped ?? []).map((x) => `- ${x}`).join('\n') || '- (none yet)'}`
    : '';
  return `Our ideal customer profile:\n\n${icp}${segs}${ex}\n\nFor each numbered row (a person or a company), say if it fits the profile and why, in one short line (at most 14 words) naming the concrete reason: their role, company size, what they use, the pain, a disqualifier. Judge on what is known. A person's headline is evidence of their role and company ("GTM Engineer at …", "building RevOps systems"). A fact the row does not give (headcount, country) counts neither way: say it is unknown in the line, never reject for it alone. Answer fits true when something known matches the profile (a buyer role, an industry it names) and nothing known breaks it; false when something known breaks it, or nothing known matches it. No hedging.\n\n${lines.join('\n')}\n\nAnswer with JSON only: [{"n":<row number>,"fits":true|false,"line":"<one line>"${segments.length ? ',"segment":"<segment name or null>"' : ''}}]`;
}

/** A segment in one line: "Founder-led (5-20 employees): 5-20 people; vertical SaaS, MSPs; US, Canada". Pure. */
export function segmentBrief(seg) {
  const f = seg?.fields ?? {};
  const bits = [f.headcount ? `${f.headcount} people` : null, f.industries?.length ? f.industries.slice(0, 5).join(', ') : null,
    f.countries?.length ? f.countries.slice(0, 4).join(', ') : null, f.buyers?.length ? `buyers: ${f.buyers.slice(0, 4).join(', ')}` : null].filter(Boolean);
  return clip(`${seg?.title ?? seg?.slug ?? ''}${bits.length ? `: ${bits.join('; ')}` : ''}`, 220);
}

/** A segment named by slug or title, any case; null when the Brain has none by that name. Pure. */
export function resolveSegment(name, segments = []) {
  const k = String(name ?? '').trim().toLowerCase();
  if (!k || k === 'null' || k === 'none') return null;
  const norm = (t) => String(t ?? '').trim().toLowerCase();
  return segments.find((x) => norm(x.slug) === k || norm(x.title) === k)
    ?? segments.find((x) => k.startsWith(norm(x.title)) || norm(x.title).startsWith(k)) ?? null;
}

// ── The ICP check on Jev (GET-1546) ──────────────────────────────────────
// Two typed questions per lead: does it fit, and if not, the main reason. Jev answers each with a
// choice and its probabilities; it writes no text, so the line a person reads is built here.

export const JEV_ICP_QUESTIONS = Object.freeze({
  fit: { type: 'choice',
    instructions: 'Does the candidate fit the ideal customer profile? Judge the company (what it does, its industry, headcount and where it is based) and, for a person, their role. Any hard disqualifier in the profile means not_fit. A fact the candidate does not give counts neither way.',
    criteria: { fit: 'Fits the ideal customer profile', not_fit: 'Does not fit: it breaks a rule or a hard disqualifier in the profile' } },
  reason: { type: 'choice',
    instructions: 'The main reason the candidate does not fit the profile; fits if it does.',
    criteria: { fits: 'It fits the profile', size: 'Its headcount is outside the range the profile allows', region: 'It is based outside the countries the profile allows',
      industry: 'It is not in one of the industries the profile names', disqualified: 'It is in a category the profile rules out',
      role: 'The person is not in one of the buyer roles', competitor: 'It sells what we sell', unclear: 'Too little is known to tell' } },
});
const JEV_REASON = { size: 'headcount outside the ICP range', region: 'based outside the ICP countries', industry: 'not one of the ICP industries',
  disqualified: 'in a category the ICP rules out', role: 'not one of the buyer roles', competitor: 'sells what we sell', unclear: 'too little is known' };

/** The ICP check's questions: fit and reason, and with segments, which one (GET-1552). Pure. */
export function jevIcpQuestions(segments = []) {
  if (!segments.length) return JEV_ICP_QUESTIONS;
  const criteria = Object.fromEntries(segments.slice(0, 200).map((x) => [x.slug, segmentBrief(x)]));
  criteria.none = 'None of these segments';
  return { ...JEV_ICP_QUESTIONS, segment: { type: 'choice', instructions: 'Which one segment of the profile does the candidate belong to? none if it belongs to no segment.', criteria } };
}

/** Does a company's size fit ANY of these ranges? true if one does, false if every one says no, else null (unknown). Pure. */
export function sizeFitsAny(info, ranges = []) {
  const v = ranges.map((r) => sizeFits(info, r));
  return v.includes(true) ? true : v.length && v.every((x) => x === false) ? false : null;
}

const COUNTRY_CODES = { 'united states': 'US', usa: 'US', 'u.s.': 'US', 'u.s.a.': 'US', 'united states of america': 'US', america: 'US',
  canada: 'CA', 'united kingdom': 'GB', uk: 'GB', 'great britain': 'GB', england: 'GB', germany: 'DE', france: 'FR', australia: 'AU',
  india: 'IN', singapore: 'SG', japan: 'JP', netherlands: 'NL', ireland: 'IE', spain: 'ES', brazil: 'BR', mexico: 'MX', israel: 'IL',
  sweden: 'SE', switzerland: 'CH', 'north america': null };
/** A country as an ISO code: "Canada" -> "CA", "us" -> "US"; null when unknown. Pure. */
export function countryCode(name) {
  const k = String(name ?? '').trim().toLowerCase().replace(/\s*\(.*\)$/, '');
  if (k in COUNTRY_CODES) return COUNTRY_CODES[k];
  return /^[a-z]{2}$/.test(k) ? k.toUpperCase() : null;
}

/** What Jev reads for one lead: the ICP and the lead's own facts. Pure. */
export function jevIcpState(icp, row) {
  const candidate = Object.fromEntries(Object.entries(row ?? {})
    .filter(([k, v]) => v != null && v !== '' && !/^(why_it_fits|fits|fit_score|segment)$/.test(k))
    .map(([k, v]) => [k, typeof v === 'string' ? clip(v, 300) : v]));
  return { ideal_customer_profile: String(icp ?? '').slice(0, 6000), candidate };
}

/** Jev's answers as { fits, score (0-100), line }, or null when it gave no fit answer. Pure. */
export function jevVerdict(row, answers) {
  const fit = answers?.fit;
  if (!fit?.choice || !['fit', 'not_fit'].includes(fit.choice)) return null;
  const p = Number(fit.probabilities?.fit);
  const pct = (x) => (Number.isFinite(x) ? ` (${Math.round(x * 100)}%)` : '');
  const score = Number.isFinite(p) ? Math.round(p * 100) : null;
  if (fit.choice === 'fit') {
    // Why it fits, from the row's own facts: who they are, the segment, the signal that fired.
    const facts = [row?.title && row?.company ? `${row.title} at ${row.company}` : null, row?.market ?? null, row?.brain_signal ?? null].filter(Boolean).slice(0, 3);
    return { fits: true, score, line: `Fits${pct(p)}${facts.length ? `: ${facts.join(', ')}` : ''}` };
  }
  const why = JEV_REASON[answers?.reason?.choice] ?? 'does not match the ICP';
  return { fits: false, score, line: `Not a fit: ${why}${pct(Number.isFinite(p) ? 1 - p : NaN)}` };
}

/** The model's answer as row index -> { fits, line }. Pure. */
export function parseIcpAnswer(text, count) {
  const out = new Map();
  let arr = [];
  try { arr = JSON.parse(String(text ?? '').match(/\[[\s\S]*\]/)?.[0] ?? '[]'); } catch { return out; }
  for (const r of Array.isArray(arr) ? arr : []) {
    const i = Number(r?.n) - 1;
    const line = clip(r?.line, 140).replace(/\.$/, '');
    if (!Number.isInteger(i) || i < 0 || i >= count || !line) continue;
    out.set(i, { fits: r.fits === true, line, segment: typeof r.segment === 'string' && r.segment.trim() ? clip(r.segment, 160) : null });
  }
  return out;
}

/** Which rows are already in the CRM: a company's domain, a person's email or LinkedIn URL. -> (row) => bool */
export async function knownRows(supabase, ws, rows) {
  const read = async (table, col, vals, norm) => {
    const have = new Set();
    for (let i = 0; i < vals.length; i += 100) {
      const { data } = await supabase.from(table).select(col).eq('workspace_id', ws).in(col, vals.slice(i, i + 100)).then((x) => x, () => ({ data: [] }));
      for (const r of data ?? []) if (r?.[col]) have.add(norm(r[col]));
    }
    return have;
  };
  const companyDomain = (r) => (r.email || r.linkedin_url ? null : domainOf(r.domain ?? r.website ?? r.url));
  const lower = (v) => String(v).toLowerCase();
  const domains = await read('companies', 'domain', [...new Set(rows.map(companyDomain).filter(Boolean))], lower);
  const emails = await read('contacts', 'email', [...new Set(rows.map((r) => r.email && lower(r.email)).filter(Boolean))], lower);
  const lis = await read('contacts', 'linkedin_url', [...new Set(rows.map((r) => r.linkedin_url).filter(Boolean))], linkedinKey);
  return (r) => (!!r.email && emails.has(lower(r.email))) || (!!r.linkedin_url && lis.has(linkedinKey(r.linkedin_url)))
    || (!!companyDomain(r) && domains.has(companyDomain(r)));
}

// ── Running one step ──────────────────────────────────────────────────────

/** Rows a step reads: its `rows` (a template or a list), else the step named in `from`, else the last data rows. Pure over vars. */
export function inputRows(c, vars, fillText) {
  const raw = c.rows != null ? (typeof c.rows === 'string' ? fillText(c.rows) : c.rows)
    : c.from ? vars[`steps.${c.from}.output`] : vars['rows.last'];
  if (Array.isArray(raw)) return raw.filter((r) => r && typeof r === 'object');
  try { const v = JSON.parse(String(raw ?? '').replace(/^```(?:json)?\s*|\s*```$/g, '')); return Array.isArray(v) ? v.filter((r) => r && typeof r === 'object') : []; } catch { return []; }
}

/** The usage meter for a data step's model calls (GET-1544): tagged with the run and the step, the
 *  way agent steps are, so what the search plan and the ICP check cost lands on the run. Pure. */
export function runMeter(workspaceId, ctx = {}, stepNo = null) {
  return { workspaceId, ...(ctx?.runId && Number(stepNo) > 0 ? { requestId: `automation-run:${ctx.runId}:step:${Number(stepNo)}` } : {}) };
}

/**
 * Run one data step. `rc`: { supabase, workspaceId, ctx, handlers, extraVars, fill(text) -> text,
 * env, fetch, ask }. -> { rows, detail, credits } | { stop }
 */
export async function runDataStep(s, rc) {
  const { supabase, workspaceId, ctx = {}, handlers = {}, extraVars = {}, fill = async (t) => t, env = process.env, fetch = globalThis.fetch, ask = null } = rc;
  const type = s?.type, c = s?.config ?? {};
  const problem = dataStepsProblem([s]);
  if (problem && problem.error !== 'icp_check_required') return { stop: problem.error };
  const test = !!ctx.test;
  const meter = runMeter(workspaceId, ctx, rc.stepNo);
  const cap = capOf(type, c.max, { test });
  const provider = PROVIDER[type];
  const key = provider ? env[KEY_ENV[provider]] : null;
  if (provider && !key) return { stop: `${provider}_not_set_up` };
  if (provider && handlers.data_credit_gate) {
    const g = await Promise.resolve(handlers.data_credit_gate({ supabase, workspaceId })).catch(() => ({ allowed: true }));
    if (g && g.allowed === false) return { stop: 'credits_paused' };
  }
  // Templates ({{trigger.account}}, {{steps.x.output}}) filled once, before anything is called.
  const filled = {};
  for (const k of ['query', 'signal', 'rows']) if (typeof c[k] === 'string') filled[k] = String(await fill(c[k]));
  const input = () => inputRows({ ...c, ...(filled.rows != null ? { rows: filled.rows } : {}) }, extraVars, (t) => t);
  let rows = [];
  let hits = 0;
  let foundNote = '';

  if (type === 'linkedin_posts' && list(c.creators).length) {
    const items = await apifyItems('harvestapi~linkedin-profile-posts', { targetUrls: list(c.creators).slice(0, 20), maxPosts: cap, postedLimit: ['24h', 'week', 'month'].includes(c.posted) ? c.posted : 'week', includeReposts: false, includeQuotePosts: true }, { token: key, fetch, maxItems: cap * list(c.creators).length });
    rows = items.filter((it) => it?.linkedinUrl).map(postRow).slice(0, cap * Math.max(1, list(c.creators).length));
    hits = rows.length;
  } else if (type === 'linkedin_posts') {
    // LinkedIn searched by topic (GET-1520): the phrases the step names, else the Brain's Signals and
    // Keywords, so "founders posting about launching their company podcast" is a Play and the Brain
    // decides what to listen for. The author is the lead.
    const phrases = list(c.search).length ? list(c.search).slice(0, 10) : await brainSearchPhrases(supabase, workspaceId);
    if (!phrases.length) return { stop: 'no_signals_in_brain' };
    const per = Math.max(1, Math.ceil(cap / phrases.length));
    const items = await apifyItems('harvestapi~linkedin-post-search', { searchQueries: phrases, maxPosts: per, postedLimit: ['24h', 'week', 'month'].includes(c.posted) ? c.posted : 'week', sortBy: 'date', profileScraperMode: 'short' }, { token: key, fetch, maxItems: cap });
    rows = searchPostRows(items).slice(0, cap);
    hits = rows.length;
  } else if (type === 'linkedin_engagers') {
    const posts = list(c.posts).length ? list(c.posts) : input().map((r) => r.post_url).filter(Boolean);
    if (!posts.length) return { rows: [], detail: 'No posts to read', credits: 0 };
    const kinds = list(c.kinds).filter((k) => k === 'comments' || k === 'reactions');
    const seen = new Set();
    for (const kind of kinds.length ? kinds : ['comments']) {
      if (rows.length >= cap) break;
      const actor = kind === 'reactions' ? 'harvestapi~linkedin-post-reactions' : 'harvestapi~linkedin-post-comments';
      const items = await apifyItems(actor, { posts: posts.slice(0, 20), maxItems: cap - rows.length, ...(kind === 'reactions' ? { profileScraperMode: 'short' } : { scrapeReplies: false }) }, { token: key, fetch, maxItems: cap - rows.length });
      for (const r of engagerRows(items, kind)) {
        const k = linkedinKey(r.linkedin_url) || r.name;
        if (seen.has(k) || rows.length >= cap) continue;
        seen.add(k); rows.push(r);
      }
    }
    hits = rows.length;
    // Who they are, looked up (GET-1556). A commenter arrives as a name and a headline; the ICP check
    // can't judge headcount or country it never sees. Each one's current title and company, and the
    // company's size, country and industry, from their LinkedIn URL. lookup: false skips it.
    const bk = env[KEY_ENV.blitz];
    if (bk && c.lookup !== false && rows.length) {
      const facts = await pooled(rows, 5, (r) => (r.linkedin_url ? personFacts(r.linkedin_url, { key: bk, fetch }).catch(() => null) : null));
      rows = rows.map((r, i) => (facts[i] ? { ...r, ...facts[i] } : r));
      const known = facts.filter(Boolean).length;
      if (known) foundNote = `, ${known} with their company looked up`;
    }
    // Whoever the lookup didn't find (or with no lookup): title and company from their headline (GET-1561).
    rows = rows.map((r) => { if (r.title && r.company) return r; const j = headlineJob(r.headline); return j ? { ...r, title: r.title ?? j.title, company: r.company ?? j.company } : r; });
  } else if (type === 'find_companies' && c.like === 'icp' && !String(filled.query ?? c.query ?? '').trim()) {
    // ACTIVE buyers, not everyone in the segment (GET-1537): the Brain's segments times the Brain's
    // Signals, one search each, so every company comes with a dated reason to reach out now.
    const found = await findActiveBuyers(supabase, workspaceId, c, { key, fetch, ask, meter, cap, test, blitzKey: env[KEY_ENV.blitz] ?? null, seen: await tableSeen(supabase, workspaceId, rc.tables ?? []) });
    if (found.stop) return { stop: found.stop };
    rows = found.rows;
    hits = rows.length;   // per company returned
    foundNote = found.note;
  } else if (type === 'find_companies') {
    // Like your customers (GET-1480), or a query the step wrote: one search.
    let query = String(filled.query ?? c.query ?? '').trim();
    if (!query && ['customers', 'icp'].includes(c.like)) {
      query = await likeQuery(supabase, workspaceId, c.like, { ask, meter });
      if (!query) return { stop: c.like === 'customers' ? 'no_won_accounts' : 'no_icp_in_brain' };
    }
    // A few extra, so leaving out our competitors (GET-1532) does not leave the run short. A competitor
    // is dropped before it is counted, so it is never charged as a credit.
    const rivals = await brainCompetitorNames(supabase, workspaceId).catch(() => []);
    const res = await exaSearch({ query: query.slice(0, 1000), category: 'company', numResults: Math.min(cap + (rivals.length ? 5 : 0), 100), contents: { summary: { query: 'What the company does, who it sells to, and its size' } } }, { key, fetch });
    const byDomain = new Map();
    let leftOut = 0;
    for (const r of res.map(companyRow)) {
      if (!r.domain || byDomain.has(r.domain)) continue;
      if (isCompetitor(r, rivals)) { leftOut += 1; continue; }
      byDomain.set(r.domain, r);
    }
    rows = [...byDomain.values()].slice(0, cap);
    hits = rows.length;   // per company returned
    if (leftOut) foundNote = `, ${leftOut} competitor${leftOut === 1 ? '' : 's'} left out`;
  } else if (type === 'company_signals') {
    // What to look for: the step's own `signal`, else the Brain's Signals (GET-1520). One search per
    // account either way, for ANY of them, so the Brain's five signals cost what one did.
    const own = String(filled.signal ?? c.signal ?? '').trim();
    const brain = own ? [] : (await brainSignals(supabase, workspaceId)).filter((x) => x.look_for.length || x.title);
    if (!own && !brain.length) return { stop: 'no_signals_in_brain' };
    const asked = own ? own : brain.map((x, i) => `${i + 1}. ${x.title}${x.look_for.length ? ` (${x.look_for.slice(0, 3).join('; ')})` : ''}`).join('\n');
    const terms = own ? own : brain.flatMap((x) => (x.look_for.length ? x.look_for.slice(0, 2) : [x.title])).slice(0, 6).join(' OR ');
    const accounts = (c.accounts === 'rows' || c.from || c.rows ? input() : await crmAccounts(supabase, workspaceId, c.accounts ?? 'all', cap)).slice(0, cap);
    const days = Math.min(Math.max(Number(c.days) || 30, 1), 180);
    const since = new Date(Date.now() - days * 86_400_000).toISOString();
    for (const a of accounts) {
      const name = a.name ?? a.company ?? a.account;
      if (!name) continue;
      hits += 1;   // per account checked, news or not
      const summary = own
        ? `If this says ${name} ${own.replace(/^is\s+/, 'is ')}, say what happened in one sentence that names ${name}. If not, answer only "no".`
        : `Does this say ${name} did one of these?\n${asked}\nIf it does, start with that item's number and a colon, then say what happened in one sentence that names ${name}. If not, answer only "no".`;
      const res = await exaSearch({ query: `${name}${a.domain ? ` (${a.domain})` : ''} ${terms.slice(0, 300)}`, category: 'news', numResults: 2, startPublishedDate: since, contents: { summary: { query: summary } } }, { key, fetch }).catch(() => []);
      const first = String(name).toLowerCase().split(/\s+/)[0];
      const hit = res.find((r) => r?.summary && !/^\s*no\b/i.test(r.summary) && String(`${r.title} ${r.summary}`).toLowerCase().includes(first));
      if (!hit) continue;
      const fired = own ? null : brainSignalOf(hit.summary, brain);
      const said = String(hit.summary).replace(/^\s*\d+\s*[:.)-]\s*/, '');
      rows.push({ name, domain: a.domain ?? null, account_id: a.id ?? a.account_id ?? null,
        signal: clip(/^\s*yes\b/i.test(said) || said.length < 25 ? hit.title : said, 240),
        // Which of the Brain's signals fired, in the Brain's own words, and why it matters to us.
        ...(fired ? { brain_signal: fired.title, signal_type: fired.type, ...(fired.why ? { why_it_matters: fired.why } : {}) } : {}),
        source: hit.url, published: String(hit.publishedDate ?? '').slice(0, 10) || null, ...(a.stage ? { stage: a.stage } : {}) });
    }
  } else if (type === 'find_people') {
    const companies = input().slice(0, test ? TEST_MAX : 50);
    // The titles the step asks for first, then each of the Brain's personas as its own tier (GET-1534).
    // At a 15-person company there is no VP Sales: the founder buys, and the Brain says so. The search
    // runs the tiers in order and stops at the first that finds someone, so a fallback never costs more.
    // A company the ICP check put in a segment asks for that segment's buyers first (GET-1553).
    const exclude = list(c.exclude).length ? { exclude_title: list(c.exclude).slice(0, 50) } : {};
    const asked = list(c.titles).slice(0, 50);
    const personas = c.fallback !== false ? await brainPersonaTitles(supabase, workspaceId).catch(() => []) : [];
    const segs = c.fallback !== false && companies.some((co) => co?.segment) ? await brainSegments(supabase, workspaceId).catch(() => []) : [];
    const tiersFor = (co) => peopleTiers(asked, personas, co?.segment ? resolveSegment(co.segment, segs) : null, { fallback: c.fallback });
    let viaBrain = 0, alreadyPeople = 0;
    const seenPeople = (await tableSeen(supabase, workspaceId, rc.tables ?? [])).linkedins;
    const notOnLinkedin = [];
    for (const co of companies) {
      const li = co.company_linkedin_url ?? (String(co.linkedin_url ?? '').includes('/company/') ? co.linkedin_url : null) ?? await companyLinkedin(co, { key, fetch });
      // Said, not skipped in silence: "found 0 people" with no reason sent us hunting.
      if (!li) { notOnLinkedin.push(co.name ?? co.domain ?? '?'); continue; }
      const tiers = tiersFor(co);
      const cascade = tiers.map((t) => ({ include_title: t.titles, ...exclude }));
      const resp = await blitz('/v2/search/waterfall-icp-keyword', { company_linkedin_url: li, cascade, max_results: cap }, { key, fetch }).catch(() => null);
      const found = peopleRows(resp, { name: co.name, domain: co.domain }).slice(0, cap).map((p) => ({ ...p, ...(co.why_it_fits ? { company_fit: co.why_it_fits } : {}), ...(co.signal ? { signal: co.signal } : {}),
        // Which tier found them, by the tier's name: the table shows a founder came in for a VP Sales.
        found_as: tiers[(Number(p.found_as) || 1) - 1]?.label ?? tiers[0].label, ...(co.segment ? { segment: co.segment } : {}),
        // Why this company now (GET-1537): the signal travels with its people into the table.
        ...(co.brain_signal ? { brain_signal: co.brain_signal } : {}), ...(co.published ? { signal_date: co.published } : {}), ...(co.source ? { signal_source: co.source } : {}) }));
      // A person already in this Play's table is not found again (GET-1542).
      const fresh = found.filter((p) => !(p.linkedin_url && seenPeople.has(linkedinKey(p.linkedin_url))));
      alreadyPeople += found.length - fresh.length;
      found.splice(0, found.length, ...fresh);
      rows.push(...found);
      hits += found.length;
      viaBrain += found.filter((p) => p.found_as !== tiers[0].label).length;
    }
    if (viaBrain) foundNote = `, ${viaBrain} through the Brain's personas (the asked titles weren't there)`;
    if (alreadyPeople) foundNote += `, ${alreadyPeople} already in your table`;
    if (notOnLinkedin.length) foundNote += `; not found on LinkedIn: ${notOnLinkedin.slice(0, 5).join(', ')}${notOnLinkedin.length > 5 ? ` and ${notOnLinkedin.length - 5} more` : ''}`;
  } else if (type === 'find_email') {
    for (const p of input().slice(0, cap)) {
      if (!p.linkedin_url) { rows.push({ ...p, email: p.email ?? null }); continue; }
      const r = await blitz('/v2/enrichment/email', { person_linkedin_url: p.linkedin_url }, { key, fetch }).catch(() => null);
      if (r?.found && r.email) hits += 1;
      rows.push({ ...p, email: r?.found ? r.email : p.email ?? null });
    }
  } else if (type === 'icp_check') {
    const all = input().slice(0, cap);
    const known = c.skip_known === false ? () => false : await knownRows(supabase, workspaceId, all).catch(() => () => false);
    const fresh = all.filter((r) => !known(r));
    const icp = await brainIcpText(supabase, workspaceId);
    if (!icp) return { stop: 'no_icp_in_brain' };
    // The ICP's segments (GET-1552): each lead is placed in one, and a Play can keep only one segment.
    const segs = await brainSegments(supabase, workspaceId).catch(() => []);
    const target = c.segment ? resolveSegment(c.segment, segs) : null;
    if (c.segment && !target) return { stop: 'segment_not_in_brain' };
    const bySlug = (slug) => segs.find((x) => x.slug === slug) ?? null;
    const examples = await playExamples(supabase, workspaceId, rc.playId);
    // Root picks this model, never the agent (GET-1546): a fit/no-fit decision is what Jev is
    // for, so it runs there when TYPESAFE_API_KEY is set. A lead Jev can't answer, or every lead
    // without the key, goes to the cheapest model that writes (dataStepModel), as before.
    const jk = jevKey(env);
    const byIndex = new Array(fresh.length).fill(null);
    if (jk) {
      const exState = examples.kept.length || examples.dropped.length ? { judged_by_the_team_on_this_play: examples } : {};
      const answers = await pooled(fresh, 8, (r) => jev({ state: { ...jevIcpState(icp, r), ...exState }, questions: jevIcpQuestions(segs) }, { key: jk, fetch }).catch(() => null));
      answers.forEach((a, i) => {
        if (!a) return;
        recordModelUsage({ model: a.model, usage: a.usage, cost_usd: a.cost_usd }, 'play-icp-check', meter);
        const v = jevVerdict(fresh[i], a.answers);
        if (v) byIndex[i] = { ...fresh[i], fits: v.fits, fit_score: v.score, why_it_fits: v.line, ...(segs.length ? { segment: v.fits ? bySlug(a.answers?.segment?.choice)?.title ?? null : null } : {}) };
      });
    }
    const rest = fresh.map((r, i) => i).filter((i) => !byIndex[i]);
    // Every lead gets an answer or is counted (GET-1558). A model can answer a batch with nothing:
    // Jev Router returned an empty answer for 25 LinkedIn commenters and all 25 vanished from the run
    // without a word. Batches of 10; whoever a batch leaves out is asked again on the fallback model;
    // anyone still unanswered is counted on the step's line.
    let unjudged = 0;
    if (rest.length) {
      const picked = dataStepModel(c, { jev: false });
      const askWith = (model) => ask ?? (async (prompt) => messageText(await createMessage({ meter, feature: 'play-icp-check', tier: 'pipeline', ...(model ? { model } : {}), max_tokens: 4000, accept: (t) => t.includes('['), messages: [{ role: 'user', content: prompt }] })));
      const judge = async (idx, askFn) => {
        const got = parseIcpAnswer(await askFn(icpPrompt(icp, idx.map((i) => fresh[i]), segs, examples)).catch(() => ''), idx.length);
        idx.forEach((i, j) => { const f = got.get(j); if (f) byIndex[i] = { ...fresh[i], fits: f.fits, why_it_fits: f.fits ? f.line : `Not a fit: ${f.line}`, ...(segs.length ? { segment: f.fits ? resolveSegment(f.segment, segs)?.title ?? null : null } : {}) }; });
      };
      for (let k = 0; k < rest.length; k += ICP_BATCH) await judge(rest.slice(k, k + ICP_BATCH), askWith(picked.explicit ? picked.run : null));
      const missed = rest.filter((i) => !byIndex[i]);
      for (let k = 0; k < missed.length; k += ICP_BATCH) await judge(missed.slice(k, k + ICP_BATCH), askWith(ICP_FALLBACK_MODEL));
      unjudged = rest.filter((i) => !byIndex[i]).length;
    }
    const checked = byIndex.filter(Boolean);
    // A Play kept to one segment: a lead that fits another is not this Play's.
    if (target) for (const r of checked) {
      if (r.fits && r.segment !== target.title) { r.fits = false; r.why_it_fits = `Not a fit: ${r.segment ? `${r.segment}, not ${target.title}` : `not in ${target.title}`}`; }
    }
    rows = c.keep_misfits ? checked : checked.filter((r) => r.fits);
    const dropped = checked.length - rows.length, inCrm = all.length - fresh.length;
    // WHAT THE CHECK LEFT OUT, kept on the run (GET-1519). A filter whose rejects are thrown away can
    // never be found to be wrong: feedback only ever arrives on leads that already passed, so the
    // learning would be read from a censored sample. Nobody is shown these; they are logged so a
    // later pass can ask whether the check is leaving out the kind of lead people keep.
    const excluded = checked.filter((r) => !r.fits).slice(0, 50)
      .map((r) => ({ name: r.name ?? r.company ?? null, domain: r.domain ?? null, linkedin_url: r.linkedin_url ?? null, why: r.why_it_fits }));
    const perSeg = new Map();
    for (const r of rows) if (r.segment) perSeg.set(r.segment, (perSeg.get(r.segment) ?? 0) + 1);
    const segNote = perSeg.size ? ` (${[...perSeg].map(([t, n]) => `${n} ${t}`).join(', ')})` : '';
    return { rows, excluded, credits: 0, detail: `${rows.length} fit ${target ? target.title : 'the ICP'}${segNote}${dropped ? `, ${dropped} didn't` : ''}${inCrm ? `, ${inCrm} already in your CRM` : ''}${unjudged ? `, ${unjudged} couldn't be checked` : ''}` };
  }

  const credits = hits * (DATA_CREDITS[type] ?? 0);
  if (credits > 0 && !test && supabase) await chargeData(supabase, workspaceId, { category: CATEGORY[type], credits, reason: `play:${type}`, ref: ctx.runId ? `play:${ctx.runId}:${s.id ?? type}` : null });
  const n = type === 'find_email' ? hits : rows.length;
  return { rows, credits, detail: `Found ${n} ${nounOf(type, n)}${foundNote}` };
}

const NOUNS = { linkedin_posts: ['post', 'posts'], linkedin_engagers: ['person', 'people'], find_companies: ['company', 'companies'],
  company_signals: ['account with news', 'accounts with news'], find_people: ['person', 'people'], find_email: ['email', 'emails'] };
/** "1 person", "3 people". Pure. */
export const nounOf = (type, n) => (NOUNS[type] ?? ['row', 'rows'])[n === 1 ? 0 : 1];

/** The words of a search for companies like the closed-won accounts, or like the ICP. -> text | null */
async function likeQuery(supabase, ws, like, { ask = null, meter = { workspaceId: ws } } = {}) {
  const icp = await brainIcpText(supabase, ws);
  const won = like === 'customers' ? await crmAccounts(supabase, ws, 'customers', 25) : [];
  if (like === 'customers' && !won.length) return null;
  if (!icp && !won.length) return null;
  const prompt = likePrompt({ icp, won, like, ours: (await brainSection(supabase, ws, 'company'))[0]?.text ?? null, competitors: await brainCompetitorNames(supabase, ws) });
  const askFn = ask ?? (async (p) => messageText(await createMessage({ meter, feature: 'play-find-like', tier: 'pipeline', max_tokens: 200, messages: [{ role: 'user', content: p }] })));
  const q = clip(String(await askFn(prompt)).replace(/^["']|["']$/g, ''), 300);
  return q || null;
}

/**
 * The prompt that turns the ICP into one company search, written from the BUYER'S side (GET-1532).
 *
 * It used to ask for companies like the profile, "their industry, size, market and what they sell".
 * An ICP describes who buys from us, in our words, so a search written from it finds companies that
 * SELL what we sell: for a GTM product, other GTM products, our competitors. So the writer is told
 * what we sell, told to find the companies that would buy it, and told to describe them by their own
 * business, never by the problem we solve, because that is the language our competitors use. Pure.
 */
export function likePrompt({ icp = '', won = [], like = 'icp', ours = null, competitors = [] } = {}) {
  return [
    icp ? `Our ideal customer profile:\n\n${icp.slice(0, 3000)}` : null,
    ours ? `What WE sell (so you can tell a company that would buy it from a company that sells it):\n\n${clip(ours, 1500)}` : null,
    won.length ? `Accounts we won: ${won.map((a) => `${a.name}${a.domain ? ` (${a.domain})` : ''}`).join(', ')}` : null,
    competitors.length ? `Companies that sell what we sell, and every company like them, are NOT what we want: ${competitors.join(', ')}.` : null,
    `Write ONE web search query (at most 30 words) that finds companies that would BUY what we sell${like === 'customers' ? ', like the accounts we won' : ', the companies in the profile'}. Describe them by THEIR OWN business: their industry, what they sell to their own customers, their size and where they are. Never describe them by the problem we solve or by our kind of software, and keep out anything the profile rules out: a search in our own words finds companies that sell what we sell. Name no company. Answer with the query only.`,
  ].filter(Boolean).join('\n\n');
}

// ── Active buyers: the Brain's segments times its Signals (GET-1537) ─────────
//
// WHY. The old search had the cheapest model squeeze the whole Brain into ONE sentence. It came out
// as keyword salad ("vertical saas cybersecurity msp gtm agencies 5-80 employees founder ceo vp
// sales ... sales calls email CRM"), and a search in those words finds companies whose websites talk
// about sales calls and CRMs: sales-tech vendors, our competitors. And even a clean search finds
// everyone in a segment, when what a founder wants is the ones buying NOW. So: the writing model
// plans the Brain's segments (in each company's own words) and the Brain's Signals (as news), and
// each pair is its own search for recent news. The article says which company and what happened;
// that sentence, its date and its link are the reason to reach out today.

/** The prompt that plans the searches from the Brain. Pure. */
export function searchPlanPrompt({ icp = '', ours = null, signals = [], competitors = [], focus = null } = {}) {
  return [
    `Our ideal customer profile:\n\n${String(icp).slice(0, 4000)}`,
    // A Play kept to one segment (GET-1552): its searches are for that segment's companies only.
    focus ? `Plan ONLY for this segment of the profile, and only its industries: ${segmentBrief(focus)}\n${clip(focus.text, 1200)}` : null,
    ours ? `What WE sell (we want the companies that would BUY it, never the ones that sell it):\n\n${clip(ours, 1200)}` : null,
    signals.length ? `The buying signals we watch for:\n${signals.map((x) => `- ${x.title}${x.look_for.length ? `: ${x.look_for.slice(0, 2).join(' ')}` : ''}`).join('\n')}` : null,
    competitors.length ? `Our competitors, and companies like them, are NOT buyers: ${competitors.slice(0, 15).join(', ')}.` : null,
    `Plan web searches that find companies in this profile. Answer with JSON only:
{"segments": ["..."], "employees": {"min": 0, "max": 0}, "countries": ["US"], "signals": [{"title": "...", "search": "...", "did": "..."}]}
- segments: at most 4. Each is ONE kind of company the profile names, described by THEIR OWN business (what they sell to their own customers) plus where they are, in under 10 words, e.g. "managed IT service provider in the US". Split the profile's industries into separate segments; never blend them. Keep the profile's own words for the industry and never broaden it: an outbound sales agency is not a marketing agency, a managed IT provider is not an IT company. Use no job titles, no company size numbers, and no words about sales, CRMs, calls or our kind of software: those words find companies that sell what we sell.
- employees: the company headcount range the profile allows, as numbers; null if it names none.
- countries: the ISO country codes the profile allows (e.g. "US", "CA"); an empty list if it names none.
- signals: one per buying signal above, with its exact title. "search" is how a news headline says a company did it, in under 8 words, e.g. "raises seed or Series A funding". "did" finishes the sentence "the company ...", e.g. "raised a seed, Series A or later round".${signals.length ? '' : ' There are none: answer with an empty list.'}`,
  ].filter(Boolean).join('\n\n');
}

/** The plan out of the model's answer: { segments: [text], signals: [{ title, search, did }] }. Pure. */
export function parseSearchPlan(text) {
  let v = null;
  try { v = JSON.parse(String(text ?? '').replace(/^[\s\S]*?(\{[\s\S]*\})[\s\S]*$/, '$1')); } catch { return { segments: [], signals: [], employees: null, countries: [] }; }
  const segments = (Array.isArray(v?.segments) ? v.segments : []).map((x) => clip(x, 100)).filter(Boolean).slice(0, 4);
  const signals = (Array.isArray(v?.signals) ? v.signals : [])
    .map((x) => ({ title: clip(x?.title, 80), search: clip(x?.search, 80), did: clip(x?.did, 160) }))
    .filter((x) => x.title && x.search).slice(0, 6);
  // The size and the countries the ICP allows (GET-1542), so the search can check them on real data.
  const lo = Number(v?.employees?.min), hi = Number(v?.employees?.max);
  const employees = Number.isFinite(hi) && hi > 0 ? { min: Number.isFinite(lo) && lo > 0 ? lo : 0, max: hi } : null;
  const countries = (Array.isArray(v?.countries) ? v.countries : []).map((x) => String(x ?? '').trim().toUpperCase()).filter((x) => /^[A-Z]{2}$/.test(x)).slice(0, 30);
  return { segments, signals, employees, countries };
}

/** What we ask of each article: which company, what it does, what it did. */
const signalQuestion = (did) => `Which one company does this article say ${did}? Answer exactly in this form: Company name | the company's own website domain | what the company does, in under 12 words | what happened, in one sentence. If it does not clearly report one specific company doing this, answer only: no. A single routine hire, a job ad for one junior role, or a passing mention does not count.`;

/** "Name | domain | about | what happened" -> { name, domain, about, happened } | null. Pure. */
export function parseSignalSummary(text) {
  const t = String(text ?? '').trim();
  if (!t || /^no\b/i.test(t)) return null;
  const parts = t.split('|').map((x) => x.trim());
  if (parts.length < 4 || !parts[0]) return null;
  const d = domainOf(parts[1]);
  return { name: clip(parts[0], 120), domain: d && d.includes('.') ? d : null, about: clip(parts[2], 200) || null, happened: clip(parts.slice(3).join(' | '), 300) };
}

/** Run `fn` over `items`, `n` at a time. */
async function pooled(items, n, fn) {
  const out = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => { while (next < items.length) { const i = next++; out[i] = await fn(items[i], i); } }));
  return out;
}

/**
 * Does a company's size fit the ICP's range? Its LinkedIn headcount first, with room to spare (not
 * everyone is on LinkedIn), else Blitz's size range (overlapping the range fits), else null:
 * unknown, kept, and left to the ICP check. The headcount goes first because a range is coarse:
 * "51-200" overlaps 5-80, and let through companies with 160 people on LinkedIn. Pure. (GET-1542)
 */
export function sizeFits(info, range) {
  if (!range || !info) return null;
  const n = Number(info.employees_on_linkedin);
  if (Number.isFinite(n) && n > 0) return n <= range.max * 1.5;
  const m = /^\s*(\d[\d,]*)\s*(?:-\s*(\d[\d,]*)|\+)?\s*$/.exec(String(info.size ?? ''));
  if (m) {
    const lo = Number(m[1].replace(/,/g, '')), hi = m[2] ? Number(m[2].replace(/,/g, '')) : Infinity;
    return lo <= range.max && hi >= (range.min || 0);
  }
  return null;
}

/** What a Play's own tables already hold (GET-1542): their domains and LinkedIn profiles, so a second
 *  run finds new companies and people instead of the same ones. Never throws. */
export async function tableSeen(supabase, ws, objects = []) {
  const domains = new Set(), linkedins = new Set();
  if (!supabase || !objects.length) return { domains, linkedins };
  try {
    const { data: ents } = await supabase.from('entities').select('id, status').eq('workspace_id', ws).eq('type', 'record').in('object', objects).limit(2000);
    const ids = (ents ?? []).filter((e) => e.status !== 'merged').map((e) => e.id);
    for (let i = 0; i < ids.length; i += 200) {
      const { data } = await supabase.from('claims').select('entity_id, property, value').eq('workspace_id', ws).in('entity_id', ids.slice(i, i + 200))
        .in('property', ['field.domain', 'field.website', 'field.url', 'field.linkedin_url', 'field.company_linkedin_url']).is('invalid_at', null);
      for (const c of data ?? []) {
        const v = c.value && typeof c.value === 'object' && 'value' in c.value ? c.value.value : c.value;
        if (typeof v !== 'string' || !v.trim()) continue;
        if (/linkedin/.test(c.property)) { if (v.includes('/in/')) linkedins.add(linkedinKey(v)); } else { const d = domainOf(v); if (d) domains.add(d); }
      }
    }
  } catch { /* nothing known: everything is new */ }
  return { domains, linkedins };
}

/**
 * A person's current job and company from their LinkedIn URL (GET-1556): Blitz's person lookup, then
 * the company's size, country and industry from its LinkedIn page. -> row fields | null
 */
async function personFacts(linkedinUrl, { key, fetch }) {
  const r = await blitz('/v2/enrichment/person', { person_linkedin_url: linkedinUrl }, { key, fetch }).catch(() => null);
  const p = r?.found ? r.person : null;
  if (!p) return null;
  const job = (p.experiences ?? []).find((e) => e?.job_is_current) ?? null;
  const out = {
    ...(job?.job_title ? { title: clip(job.job_title, 120) } : {}),
    ...(job?.company_name ? { company: clip(job.company_name, 120) } : {}),
    ...(job?.company_linkedin_url ? { company_linkedin_url: job.company_linkedin_url } : {}),
    ...(job?.company_domain ? { domain: domainOf(job.company_domain) } : {}),
    ...(p.location?.country_code ? { country: String(p.location.country_code).toUpperCase() } : {}),
  };
  if (job?.company_linkedin_url) {
    const co = await blitz('/v2/enrichment/company', { company_linkedin_url: job.company_linkedin_url }, { key, fetch }).catch(() => null);
    const c = co?.company ?? null;
    if (c) Object.assign(out,
      c.employees_on_linkedin != null ? { employees: c.employees_on_linkedin } : {}, c.size ? { company_size: c.size } : {},
      c.hq?.country_code ? { hq_country: String(c.hq.country_code).toUpperCase() } : {}, c.industry ? { industry: c.industry } : {},
      !out.domain && (c.domain || c.website) ? { domain: domainOf(c.domain ?? c.website) } : {});
  }
  return Object.keys(out).length ? out : null;
}

/** A company's size, HQ and LinkedIn page from Blitz, by its domain: one exact lookup, one read. -> info | null */
async function companyFacts(domain, { key, fetch }) {
  const d2l = await blitz('/v2/enrichment/domain-to-linkedin', { domain }, { key, fetch }).catch(() => null);
  if (!d2l?.found || !d2l.company_linkedin_url) return null;
  const r = await blitz('/v2/enrichment/company', { company_linkedin_url: d2l.company_linkedin_url }, { key, fetch }).catch(() => null);
  const c = r?.company ?? r ?? {};
  return { linkedin_url: d2l.company_linkedin_url, size: c.size ?? null, employees_on_linkedin: c.employees_on_linkedin ?? null,
    country: c.hq?.country_code ? String(c.hq.country_code).toUpperCase() : null, industry: c.industry ?? null, founded: c.founded_year ?? null };
}

async function findActiveBuyers(supabase, ws, c, { key, fetch, ask, meter = { workspaceId: ws }, cap, test, blitzKey = null, seen = { domains: new Set() } }) {
  const icp = await brainIcpText(supabase, ws);
  if (!icp) return { stop: 'no_icp_in_brain' };
  const brain = c.signals === false ? [] : await brainSignals(supabase, ws).catch(() => []);
  const rivals = await brainCompetitorNames(supabase, ws).catch(() => []);
  const ours = (await brainSection(supabase, ws, 'company').catch(() => []))[0]?.text ?? null;
  // The plan is the one place judgment goes in, so it is the writing model's, not the cheapest one.
  const askFn = ask ?? (async (p) => messageText(await createMessage({ meter, feature: 'play-find-like', tier: 'writing', max_tokens: 1500, accept: (t) => t.includes('{'), messages: [{ role: 'user', content: p }] })));
  // The ICP's segments (GET-1552): their own headcount and countries decide size and region, read
  // from the segment files, not from one range the model reads out of the prose. A 300-person
  // company sits between "5-20" and "20-80" and is in neither.
  const bsegs = await brainSegments(supabase, ws).catch(() => []);
  const target = c.segment ? resolveSegment(c.segment, bsegs) : null;
  if (c.segment && !target) return { stop: 'segment_not_in_brain' };
  const scope = target ? [target] : bsegs;
  const ranges = scope.map((x) => x.headcount).filter(Boolean);
  const segCountries = [...new Set(scope.flatMap((x) => (x.fields?.countries ?? []).map(countryCode).filter(Boolean)))];
  const plan = parseSearchPlan(await askFn(searchPlanPrompt({ icp, ours, signals: brain, competitors: rivals, focus: target })).catch(() => ''));
  if (!plan.segments.length) return { stop: 'no_icp_in_brain' };
  const countries = segCountries.length ? segCountries : plan.countries;
  // The plan names the Brain's signals by title; only those count, so the Brain stays the source.
  const byTitle = new Map(brain.map((x) => [x.title.toLowerCase(), x]));
  const signals = plan.signals.map((x) => ({ ...x, brain: byTitle.get(x.title.toLowerCase()) })).filter((x) => x.brain);
  const days = Math.min(Math.max(Number(c.days) || 90, 7), 365);
  const since = new Date(Date.now() - days * 86_400_000).toISOString();
  const found = [];
  let leftOut = 0, already = 0;
  const had = new Set();
  const keep = (row) => {
    const k = row.domain || row.name.toLowerCase();
    if (had.has(k)) return;
    had.add(k);
    if (isCompetitor(row, rivals)) { leftOut += 1; return; }
    // Already in this Play's table (GET-1542): "find 10 more" means ten new ones.
    if (row.domain && seen.domains.has(row.domain)) { already += 1; return; }
    found.push(row);
  };
  if (signals.length) {
    // Every signal with every segment, ordered so that the first few cover every signal AND every
    // segment (signal a with segment a+k), and a short run, or the 12-search cap, still sees them all.
    const G = plan.segments.length;
    const searches = [];
    for (let k = 0; k < G; k++) signals.forEach((sig, a) => searches.push({ seg: plan.segments[(a + k) % G], sig }));
    searches.splice(12);
    const per = Math.min(10, Math.max(test ? 3 : 4, Math.ceil((cap * 3) / searches.length)));
    const answers = await pooled(searches, 4, ({ seg, sig }) => exaSearch({ query: `${seg} ${sig.search}`, category: 'news', numResults: per, startPublishedDate: since, contents: { summary: { query: signalQuestion(sig.did || sig.search) } } }, { key, fetch }).catch(() => []));
    // Every search takes its turn, newest first within it. A vague signal with lots of news, or a
    // segment whose trade press is all hiring announcements, must not fill the run on its own: a
    // test run takes 5, and five marketing agencies is a run where nothing fits.
    const newest = (a, b) => String(b.r.publishedDate ?? '').localeCompare(String(a.r.publishedDate ?? ''));
    const bySearch = answers.map((res, i) => (res ?? []).map((r) => ({ got: parseSignalSummary(r?.summary), r, ...searches[i] })).filter((h) => h.got).sort(newest));
    const turns = [];
    for (let j = 0; bySearch.some((l) => j < l.length); j++) for (const l of bySearch) if (l[j]) turns.push(l[j]);
    for (const { got, r, seg, sig } of turns) keep({ name: got.name, domain: got.domain, about: got.about, market: seg,
      brain_signal: sig.brain.title, signal_type: sig.brain.type, signal: got.happened,
      ...(sig.brain.why ? { why_it_matters: sig.brain.why } : {}), source: r.url ?? null, published: String(r.publishedDate ?? '').slice(0, 10) || null });
  } else {
    // No Signals to watch: one clean search per segment, never one blended sentence.
    const per = Math.min(25, Math.max(3, Math.ceil((cap * 2) / plan.segments.length)));
    const answers = await pooled(plan.segments, 4, (seg) => exaSearch({ query: seg, category: 'company', numResults: per, contents: { summary: { query: 'What the company does, who it sells to, and its size' } } }, { key, fetch }).catch(() => []));
    const rr = Math.max(...answers.map((a) => a.length), 0);
    for (let j = 0; j < rr; j++) answers.forEach((res, i) => { const r = res[j]; if (r) { const row = companyRow(r); if (row.domain) keep({ ...row, market: plan.segments[i] }); } });
  }
  // Size and HQ on real data (GET-1542): an article never says "40 people", so the ICP check was
  // guessing. Each candidate is looked up in order until the run has enough that fit; one clearly
  // outside the ICP's range or countries is left out before it is counted or charged.
  const rows = [];
  let offSize = 0;
  for (const row of found) {
    if (rows.length >= cap) break;
    const facts = blitzKey && row.domain && (plan.employees || ranges.length || countries.length) ? await companyFacts(row.domain, { key: blitzKey, fetch }) : null;
    if (facts) {
      const fits = ranges.length ? sizeFitsAny(facts, ranges) : sizeFits(facts, plan.employees);
      const inCountry = !countries.length || !facts.country || countries.includes(facts.country);
      if (fits === false || !inCountry) { offSize += 1; continue; }
      rows.push({ ...row, company_linkedin_url: facts.linkedin_url,
        ...(facts.employees_on_linkedin != null ? { employees: facts.employees_on_linkedin } : {}), ...(facts.size ? { company_size: facts.size } : {}),
        ...(facts.country ? { hq_country: facts.country } : {}), ...(facts.industry ? { industry: facts.industry } : {}), ...(facts.founded ? { founded: facts.founded } : {}) });
    } else rows.push(row);
  }
  const counts = new Map();
  for (const r of rows) if (r.brain_signal) counts.set(r.brain_signal, (counts.get(r.brain_signal) ?? 0) + 1);
  const parts = [...counts].map(([t, n]) => `${n} ${t}`);
  if (leftOut) parts.push(`${leftOut} competitor${leftOut === 1 ? '' : 's'} left out`);
  if (offSize) parts.push(`${offSize} left out by size or HQ`);
  if (already) parts.push(`${already} already in your table`);
  return { rows, note: parts.length ? `: ${parts.join(', ')}` : '' };
}

/** Is this company one we compete with? Its name or domain names a competitor. Pure. */
export function isCompetitor(row, names = []) {
  const name = String(row?.name ?? '').trim().toLowerCase();
  const host = String(row?.domain ?? '').trim().toLowerCase().replace(/^www\./, '').split('.')[0];
  // Exact name, or the domain's own name. Not a prefix: a logistics company called "Cargo Plus" is
  // not the competitor Cargo, and dropping it would lose a buyer. "Pancake AI" at pancake.ai still matches.
  return names.some((n) => n === name || n === host);
}

/** Accounts in the CRM to watch: all, closed-lost, customers (closed-won), or open deals. */
async function crmAccounts(supabase, ws, which, cap) {
  const want = String(which ?? 'all');
  if (want === 'all') {
    const { data } = await supabase.from('entity_list_rows').select('entity_id, name, domain').eq('workspace_id', ws).eq('kind', 'account').not('domain', 'is', null).limit(cap);
    return (data ?? []).map((a) => ({ id: a.entity_id, name: a.name, domain: a.domain }));
  }
  const { data } = await supabase.from('entity_list_rows').select('company_id, name, stage, values').eq('workspace_id', ws).eq('kind', 'deal').limit(2000);
  const match = (d) => { const st = String(d.stage ?? '').toLowerCase(); return want === 'closed_lost' ? /lost/.test(st) : want === 'customers' ? /won/.test(st) : !/won|lost/.test(st); };
  const ids = [...new Set((data ?? []).filter(match).map((d) => d.company_id).filter(Boolean))].slice(0, cap);
  if (!ids.length) return [];
  const { data: acc } = await supabase.from('entity_list_rows').select('entity_id, name, domain').eq('workspace_id', ws).eq('kind', 'account').in('entity_id', ids);
  const stage = new Map((data ?? []).map((d) => [d.company_id, d.stage]));
  return (acc ?? []).map((a) => ({ id: a.entity_id, name: a.name, domain: a.domain, stage: stage.get(a.entity_id) ?? null }));
}

/** A company's LinkedIn URL: Blitz's exact domain lookup first, then its company search by name,
 *  matched on the domain (GET-1537). The name search alone missed often: five companies share a
 *  name, and a company listed under an old domain never matched. */
async function companyLinkedin(co, { key, fetch }) {
  const dom = domainOf(co?.domain ?? co?.website ?? co?.url);
  if (dom) {
    const byDomain = await blitz('/v2/enrichment/domain-to-linkedin', { domain: dom }, { key, fetch }).catch(() => null);
    if (byDomain?.found && byDomain.company_linkedin_url) return byDomain.company_linkedin_url;
  }
  if (!co?.name) return null;
  const r = await blitz('/v2/search/companies', { company: { name: { include: [String(co.name).slice(0, 80)] } }, max_results: 5 }, { key, fetch }).catch(() => null);
  const d = domainOf(co.domain ?? co.website ?? co.url);
  const hit = (r?.results ?? []).find((x) => d && domainOf(x.domain ?? x.website) === d) ?? (d ? null : r?.results?.[0]);
  return hit?.linkedin_url ?? null;
}

/** Record credits (idempotent on ref). Never throws. */
export async function chargeData(supabase, ws, { category, credits, reason, ref = null }) {
  try {
    const { error } = await supabase.from('data_credit_usage').insert({ workspace_id: ws, category, credits: Math.round(credits), reason, ref });
    if (error && error.code !== '23505') console.warn('[data-steps] credits not recorded:', error.message);
  } catch (e) { console.warn('[data-steps] credits threw:', e?.message ?? e); }
}
