import { listSignals, seedSignals, listNotes, getIcpScorer, systemReadContext, gtmBrain, workspaceIcpContext, scorecardSeedText } from '@useroothq/core';
import { createMessage, messageText } from './llm.mjs';

// Shared scorecard-seed logic — the ICP scoring model is built by translating
// the workspace's GTM memory (ICP / Market / Product / Pricing / Competitors /
// Positioning notes) into a weighted signal list. Used by both the human web
// route (POST /api/mind/scorecard/seed) and the agent route
// (POST /v2/workspace/scoring-model), so the two never drift.

// One model call, through the model door's extraction tier like every other (GET-257). The
// SCORECARD_BASE_URL direct-fetch branch is gone: it skipped the fallback, the host pins and metering.
async function runScorecardModel(prompt, workspaceId = null) {
  const msg = await createMessage({
    meter: { workspaceId },
    feature: 'scorecard-seed-translate',
    max_tokens: 8192,
    accept: (t) => /\[[\s\S]*\]/.test(t),
    messages: [{ role: 'user', content: prompt }],
  });
  return messageText(msg);
}

// The canonical buying-signal classes signal-scan produces. Any signal.* rule
// must target one of these and be 'scaled' — otherwise it can never fire.
const SIGNAL_CLASSES = ['domain', 'friction', 'hiring', 'momentum', 'stack', 'intent'];

// Normalize an LLM-produced rule to the shape the scorer reads. Guards against
// the two ways a seed has gone wrong: (1) nested `{ feature: { op, value } }`
// instead of flat `{ feature, op, value }` (silently scored everyone a flat 50),
// and (2) signal.* features with the wrong op (exists/in never grade, so they
// don't reflect signal strength). Returns {} for unsalvageable rules.
export function normalizeScorecardRule(rule, { disqualify: flagged = false } = {}) {
  if (!rule || typeof rule !== 'object') return {};
  let r = rule;
  if (!r.feature) {
    const keys = Object.keys(r);
    if (keys.length === 1 && r[keys[0]] && typeof r[keys[0]] === 'object' && 'op' in r[keys[0]]) {
      r = { feature: keys[0], op: r[keys[0]].op, value: r[keys[0]].value };
    }
  }
  if (!r.feature || !r.op) return {};
  // The model marks a knockout on the signal as often as on its rule (GET-1549): a flag on
  // either is the rule's, or "more than 80 employees" fires at -10 and knocks nothing out.
  if (flagged && r.disqualify !== true) r = { ...r, disqualify: true };
  // Semantic exclusion feature (exclusion.<key>): a website-read disqualifier set
  // by signal-scan, for "who we are NOT" that firmographics can't isolate (e.g. a
  // cold-CALLING agency vs the cold-EMAIL agencies we want). Always exists+disqualify.
  if (String(r.feature).startsWith('exclusion.')) {
    const key = String(r.feature).slice('exclusion.'.length).toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
    if (!key) return {};
    return { feature: `exclusion.${key}`, op: 'exists', disqualify: true };
  }
  // Keyword/text match against descriptive text. Two kinds of text feature:
  //   • keywords / description — company enrichment text (Apollo/Prospeo).
  //   • job_title / title — the PERSON's LinkedIn headline one-liner. This is the
  //     single richest, always-present signal about who someone is, and it is messy
  //     free text ("GTM Engineering Consultant @ Workflows.io | ..."), so it must be
  //     matched by substring (contains_any), never exact `in` — an `in` rule on a
  //     headline almost never fires, which is why headline-only leads scored a flat 50.
  // Only `contains_any` makes sense on any of these, and a disqualifier on a headline
  // term (e.g. "recruiter", "seo", "general contractor") is exactly how the one-liner
  // vetoes an off-ICP lead — so `disqualify` is honored here.
  const TEXT_FEATURES = new Set(['keywords', 'description', 'job_title', 'title']);
  if (TEXT_FEATURES.has(r.feature)) {
    if (r.op !== 'contains_any') return {};
    let terms = (Array.isArray(r.value) ? r.value : [r.value])
      .map(t => String(t).trim().toLowerCase()).filter(Boolean);
    if (r.disqualify === true) terms = knockoutTerms(terms);
    if (!terms.length) return {};
    return { feature: r.feature, op: 'contains_any', value: terms, ...(r.disqualify === true ? { disqualify: true } : {}) };
  }
  const cls = String(r.feature).replace(/^signal\./, '');
  if (String(r.feature).startsWith('signal.') || SIGNAL_CLASSES.includes(cls)) {
    if (!SIGNAL_CLASSES.includes(cls)) return {}; // unknown signal.* — would never fire
    // signal.* is always a graded positive inclusion — a buying signal can't be a
    // hard disqualifier, so the disqualify flag never rides on one.
    return { feature: `signal.${cls}`, op: 'scaled', value: typeof r.value === 'number' ? r.value : 5 };
  }
  // Size is a range (GET-1549). The model writes "5-20 employees" as op "scaled" with
  // { min, max }, but scaled grades a 0-10 signal, so every company of 10+ people got the
  // full weight of every size rule. A range becomes the whole numbers in it.
  if (r.feature === 'employee_count') {
    // A count is a number, even when the model writes "45" (GET-1549): "45" is never 45 to `in`.
    if (Array.isArray(r.value) && r.op === 'in') {
      const nums = r.value.map(Number).filter(Number.isFinite);
      if (!nums.length) return {};
      return { feature: 'employee_count', op: 'in', value: nums, ...(r.disqualify === true ? { disqualify: true } : {}) };
    }
    if (typeof r.value === 'string' && Number.isFinite(Number(r.value))) r = { ...r, value: Number(r.value) };
    const range = sizeRange(r);
    if (range) {
      const value = Array.from({ length: range.max - range.min + 1 }, (_, i) => range.min + i);
      return { feature: 'employee_count', op: 'in', value, ...(r.disqualify === true ? { disqualify: true } : {}) };
    }
  }
  // Scaled grades a 0-10 buying signal only (handled above); anywhere else it never means
  // what the model meant.
  if (r.op === 'scaled') return {};
  // Industry is free text ("Computer and Network Security", "Financial Services"), so an
  // exact "in" almost never fires: match it by words, like a headline.
  if (r.feature === 'industry' && (r.op === 'in' || r.op === '==' || r.op === 'contains_any')) {
    // A slug ("it_services_msp") is words to the model and nothing to an industry name.
    let terms = listOf(r.value).map(t => String(t).trim().toLowerCase().replace(/[_]+/g, ' ')).filter(Boolean);
    if (r.disqualify === true) terms = knockoutTerms(terms);
    if (!terms.length) return {};
    return { feature: 'industry', op: 'contains_any', value: terms, ...(r.disqualify === true ? { disqualify: true } : {}) };
  }
  // A country is a name or a code: "US" and "United States" are the same place.
  if (r.feature === 'country' && (r.op === 'in' || r.op === '==')) {
    const value = countryNames(listOf(r.value));
    if (!value.length) return {};
    return { feature: 'country', op: 'in', value, ...(r.disqualify === true ? { disqualify: true } : {}) };
  }
  // "Not X" (GET-1549). The model writes "based outside the US or Canada" as country != "US|CA",
  // and != fires on every lead whose value isn't exactly that string, the US ones included, and on
  // every lead whose value nobody knows. not_in fires only on a known value that is none of them,
  // so it can be a knockout.
  if ((r.op === '!=' || r.op === 'not_in') && r.value != null && r.value !== '') {
    const raw = listOf(r.value);
    const value = r.feature === 'country' ? countryNames(raw) : raw.map(t => String(t).trim().toLowerCase()).filter(Boolean);
    if (!value.length) return {};
    return { feature: r.feature, op: 'not_in', value, ...(r.disqualify === true ? { disqualify: true } : {}) };
  }
  // Exclusions fire WHEN the bad trait is present, so they must use a positive
  // match op (==, in, exists), or a bound for a size limit (> 80, < 5: GET-1549, it was
  // dropped here, so "more than 80 employees" could never knock anyone out). A
  // disqualifier on != would fire on everyone else and suppress the whole list — drop
  // the flag if the op can't express "is one".
  const disqualify = r.disqualify === true && ['==', 'in', 'not_in', 'exists', '>', '<', '>=', '<='].includes(r.op);
  return { feature: r.feature, op: r.op, value: r.value, ...(disqualify ? { disqualify: true } : {}) };
}

// Words that describe the companies an ICP wants as often as the ones it rules out: never a
// knockout on their own (GET-1551). A real build knocked out an 18-person MSP, squarely in the ICP,
// because "no dev tools or AI infrastructure" came back with the bare word "infrastructure".
const GENERIC_WORDS = new Set(['infrastructure', 'software', 'services', 'service', 'platform', 'platforms', 'technology', 'technologies',
  'tech', 'cloud', 'data', 'solutions', 'solution', 'consulting', 'digital', 'enterprise', 'saas', 'b2b', 'ai', 'it', 'api', 'apis',
  'security', 'automation', 'analytics', 'internet', 'network', 'networks', 'systems', 'computer', 'online', 'marketing', 'sales']);

/**
 * A knockout's words, only the ones narrow enough to rule a company out: a generic business word
 * alone never is, and a word the list already says more precisely ("infrastructure" beside "ai
 * infrastructure") only broadens it. Pure.
 */
export function knockoutTerms(terms) {
  const list = [...new Set(terms.map(t => String(t).trim().toLowerCase()).filter(Boolean))];
  return list.filter(t => !GENERIC_WORDS.has(t) && !list.some(o => o !== t && o.includes(t)));
}

/** A rule value as a list: an array, or "US|CA" / "US, CA" split. */
function listOf(v) {
  if (Array.isArray(v)) return v;
  return String(v ?? '').split(/[|,]/).map(x => x.trim()).filter(Boolean);
}

/** { min, max } of a size rule written as a range: { min, max }, [a, b], or op "between". */
function sizeRange(r) {
  const v = r.value;
  let lo = null, hi = null;
  if (v && typeof v === 'object' && !Array.isArray(v)) { lo = Number(v.min); hi = Number(v.max); }
  else if (Array.isArray(v) && v.length === 2 && (r.op === 'between' || r.op === 'scaled')) { lo = Number(v[0]); hi = Number(v[1]); }
  if (!Number.isFinite(lo) || !Number.isFinite(hi) || hi < lo || hi - lo > 5000) return null;
  return { min: Math.max(0, Math.round(lo)), max: Math.round(hi) };
}

const COUNTRY_ALIASES = [
  ['united states', 'us', 'usa', 'u.s.', 'u.s.a.', 'united states of america'], ['canada', 'ca'],
  ['united kingdom', 'uk', 'gb', 'great britain', 'england'], ['germany', 'de'], ['france', 'fr'], ['australia', 'au'],
  ['india', 'in'], ['singapore', 'sg'], ['japan', 'jp'], ['netherlands', 'nl'], ['ireland', 'ie'], ['spain', 'es'],
  ['brazil', 'br'], ['mexico', 'mx'], ['israel', 'il'], ['sweden', 'se'], ['switzerland', 'ch'],
];
/** Country values with their names and codes, lowercased. Pure. */
function countryNames(values) {
  const out = new Set();
  for (const raw of values) {
    const v = String(raw ?? '').trim().toLowerCase();
    if (!v) continue;
    out.add(v);
    for (const a of COUNTRY_ALIASES.find(g => g.includes(v)) ?? []) out.add(a);
  }
  return [...out];
}

export const FEATURE_VOCAB =
  // job_title holds the PERSON\'s full LinkedIn HEADLINE one-liner (e.g. "GTM
  // Engineering Consultant @ Workflows.io | ..." or "General Contractor | I estimate
  // proposals"), not a clean title. It is the richest, always-present signal about
  // who someone is. ALWAYS match it with op "contains_any" (value = array of lowercase
  // substrings), for BOTH role inclusions ("gtm engineer","head of sales","revops",
  // "founder") and role/industry EXCLUSIONS. NEVER use op "in"/"==" on job_title — an
  // exact match on a messy headline almost never fires.
  'job_title (the person\'s LinkedIn headline one-liner, free text; match with "contains_any"), ' +
  'seniority (one of: c_suite, vp, director, manager, ic), ' +
  'department (string), employee_count (number), ' +
  // industry is the ONLY extracted company-type/vertical feature — it carries
  // BOTH the vertical and the kind of company. Bind any "what kind of company"
  // rule to `industry` (values like: agency, services, software, marketplace,
  // ecommerce, media, b2b_saas, …). Do NOT emit company_type / size_band /
  // funding_stage rules — those features are not extracted, so such a rule would
  // never fire. Use employee_count (number) for size, not size_band.
  'industry (string — also the company TYPE; e.g. agency, services, software, marketplace, ecommerce, media, b2b_saas), ' +
  'country (string), company (string). ' +
  // Descriptive company text from enrichment (Apollo/Prospeo) — the keyword layer
  // for exclusions: matched with op "contains_any" (value = array of lowercase
  // terms) at score time, no website read. `keywords` is the richest (Apollo's
  // own classifier, e.g. "cold calling","telemarketing","brand strategy").
  'keywords (array of company keyword strings; use op "contains_any"), ' +
  'description (company description text; use op "contains_any"). ' +
  // Buying signals from signal-scan — the canonical 6 classes, each a 0–10
  // STRENGTH. Use op "scaled" (contributes weight × score/10) with value = the
  // floor (min score to count, typically 4–6). These are the ONLY signal.*
  // features; never invent other signal.* keys (they would never fire):
  'signal.domain (0-10, how strongly the company fits the niche/vertical), ' +
  'signal.friction (0-10, a pain the offer removes), ' +
  'signal.hiring (0-10, roles/expansion that signal the need), ' +
  'signal.momentum (0-10, funding/growth/expansion), ' +
  'signal.stack (0-10, tools/process that signal fit), ' +
  'signal.intent (0-10, expressed buying intent from their content). ' +
  // Pipeline-engagement (how the deal went), bucketed from the activity log:
  'pipe.lead_source (e.g. inbound_website, outbound_email, inbound_linkedin), ' +
  'pipe.channel (email|linkedin|meeting|website|slack|other), ' +
  'pipe.inbound (boolean), pipe.replied (boolean), ' +
  'pipe.meetings_band (0|1|2|3+), pipe.touches_band (1-2|3-5|6-10|10+). ' +
  // Semantic exclusion flags, set by a website-reading enrichment pass
  // (signal-scan), for "who we are NOT" that firmographics can't separate — e.g.
  // a cold-CALLING agency vs the cold-EMAIL agencies you want. Name one per stated
  // exclusion: exclusion.<snake_case_key>. Always op "exists" with disqualify true.
  'exclusion.<snake_case_key> (a semantic "not a fit" flag set from a website read, ' +
  'e.g. exclusion.cold_calling_agency, exclusion.branding_agency — op "exists", disqualify true).';

/**
 * Build (or rebuild) the ICP scoring model from the workspace's GTM memory.
 *
 * Returns a tagged result so callers map it to their own response shape:
 *   { status: 'exists',            signals }  — a model already exists and force was not set
 *   { status: 'no_icp_memory',     signals: [] } — no GTM context recorded yet
 *   { status: 'translation_failed',signals: [] } — the model came back empty
 *   { status: 'created',           signals }  — built and saved
 * Throws only on unexpected failures.
 */
export async function seedScorecardFromMemory(supabase, workspaceId, { force = false, generate = runScorecardModel, segments = gtmBrain.brainSegments } = {}) {
  // A workspace that scores for itself (GET-586) keeps its ICP prose for agents to read, but there
  // is no scorecard to build from it and no reason to pay for the translation.
  if (await getIcpScorer(supabase, workspaceId) === 'external') return { status: 'external_scorer', signals: [] };

  const existing = await listSignals(supabase, workspaceId);
  if (existing.length > 0 && !force) {
    return { status: 'exists', signals: existing };
  }

  const mems = await listNotes(supabase, workspaceId, {
    categories: ['ICP', 'Market', 'Product', 'Pricing', 'Competitors', 'Positioning'],
    limit: 80,
  }, systemReadContext(workspaceId));
  // A file marked ICP in Settings > Context (GET-875) is the ICP from then on: it leads, and the
  // older ICP notes are left out. Without one, the notes as before.
  const icpFile = await workspaceIcpContext(supabase, workspaceId).catch(() => null);
  const icpText = scorecardSeedText(mems, icpFile);
  if (!icpText) return { status: 'no_icp_memory', signals: [] };

  // An ICP with segments (brain/icp/<segment>.md, GET-1551): one rule set per segment, each tagged with it,
  // so each segment scores on its own rules plus the ones every segment shares (bestSegment in
  // core). One translation per segment, side by side. If any fails the old scorecard stays: a
  // half-built one, missing a segment nobody could then fit, is worse than the last good one.
  const segs = await Promise.resolve(segments(supabase, workspaceId)).catch(() => []);
  if (segs?.length) {
    // The knockouts every segment shares are built ONCE, from the whole profile, and left untagged
    // so they apply everywhere. Built per segment, the same "no dev tools" came out as a keyword rule
    // in one segment and a website-read flag in another, and the best segment is the one where the
    // knockout happened not to fire.
    const [shared, ...built] = await Promise.all([
      translateIcp(sharedKnockoutText(icpText), workspaceId, generate),
      ...segs.map((seg) => translateIcp(segmentIcpText(icpText, seg), workspaceId, generate)),
    ]);
    if (shared.status || built.some((b) => b.status)) return { status: 'translation_failed', signals: [] };
    const global = shared.signals.filter((x) => x.rule?.disqualify).map((x) => ({ ...x, key: `all__${x.key}`.slice(0, 80) }));
    const tag = (seg) => ({ segment: seg.slug, segment_label: String(seg.title).slice(0, 80) });
    const tagged = built.flatMap((b, i) => [
      ...b.signals.map((x) => ({ ...x, key: `${segs[i].slug.slice(0, 24)}__${x.key}`.slice(0, 80), rule: { ...x.rule, ...tag(segs[i]) } })),
      // A segment's headcount is its edge, in code, not left to the model: founder-led (5-20) leaves
      // out a 30-person company even when the model only carried over the profile's "over 80".
      ...headcountKnockouts(segs[i]).map((x) => ({ ...x, rule: { ...x.rule, ...tag(segs[i]) } })),
    ]);
    const created = await seedSignals(supabase, workspaceId, [...global, ...tagged]);
    return { status: 'created', signals: created, segments: segs.map((x) => x.slug) };
  }
  const one = await translateIcp(icpText, workspaceId, generate);
  if (one.status) return { status: one.status, signals: [] };
  const created = await seedSignals(supabase, workspaceId, one.signals);
  return { status: 'created', signals: created };
}

/** The ask for the knockouts every segment shares: the whole profile, knockouts only. Pure. */
export function sharedKnockoutText(icpText) {
  return `${icpText}\n\n---\nThis profile has several segments, built separately. Emit ONLY the hard disqualifiers that ` +
    `apply to EVERY segment (an industry, a region, a kind of company the profile never sells to), each with disqualify true. ` +
    `No inclusions, and no headcount limits: each segment has its own.`;
}

/** A segment's headcount range as two knockouts: below its minimum, above its maximum. Pure. */
export function headcountKnockouts(seg) {
  const h = seg?.headcount;
  if (!h) return [];
  const slug = String(seg.slug).slice(0, 24);
  return [
    ...(h.min > 0 ? [{ key: `${slug}__below_${h.min}`.slice(0, 80), label: `Fewer than ${h.min} employees — outside ${seg.title}`, weight: -10, rule: { feature: 'employee_count', op: '<', value: h.min, disqualify: true } }] : []),
    ...(Number.isFinite(h.max) ? [{ key: `${slug}__above_${h.max}`.slice(0, 80), label: `More than ${h.max} employees — outside ${seg.title}`, weight: -10, rule: { feature: 'employee_count', op: '>', value: h.max, disqualify: true } }] : []),
  ];
}

/**
 * The ICP text one segment's rules are built from: the whole profile for context, then this
 * segment, with its fields, and the instruction to build for it alone. Pure.
 */
export function segmentIcpText(icpText, seg) {
  const f = seg.fields ?? {};
  const facts = [
    f.industries?.length ? `Industries: ${f.industries.join('; ')}` : null,
    f.headcount ? `Headcount: ${f.headcount}` : seg.headcount ? `Headcount: ${seg.headcount.min} to ${seg.headcount.max === Infinity ? 'any' : seg.headcount.max}` : null,
    f.countries?.length ? `Countries: ${f.countries.join('; ')}` : null,
    f.buyers?.length ? `Buyers: ${f.buyers.join('; ')}` : null,
    f.disqualifiers?.length ? `Not a fit in this segment: ${f.disqualifiers.join('; ')}` : null,
  ].filter(Boolean);
  return `${icpText}\n\n---\nTHIS SEGMENT: ${seg.title}\n${facts.join('\n')}${facts.length ? '\n' : ''}${String(seg.text ?? '').slice(0, 3000)}\n---\n` +
    `Build the scorecard for THIS SEGMENT ONLY. Its inclusions are this segment's own industries, headcount and buyers, ` +
    `never another segment's. Its headcount is a range: an inclusion for the range and knockouts below and above it. ` +
    `The disqualifiers every segment shares are built separately: add only this segment's own.`;
}

/** One ICP text into scorecard rules (a model call). -> { signals } | { status: 'translation_failed' }. */
async function translateIcp(icpText, workspaceId, generate) {
  const prompt =
    `Translate this Ideal Customer Profile into a Scorecard — a list of ` +
    `weighted signals that score how well a lead fits.\n\n` +
    `ICP: """${icpText}"""\n\n` +
    `Produce 4 to 8 INCLUSION signals (who we sell to) plus an exclusion signal ` +
    `for EACH "not a fit / we don't work with / avoid / exclude" statement the ICP ` +
    `makes. Inclusions have a positive weight; the learning loop later sharpens them ` +
    `and adds soft negatives from real replies.\n\n` +
    `ROLES LIVE IN THE HEADLINE. A person's role/persona is read from job_title, which ` +
    `is their messy LinkedIn HEADLINE one-liner (e.g. "GTM Engineering Consultant @ ` +
    `Workflows.io | ..."), NOT a clean title. So EVERY job_title rule — inclusion or ` +
    `exclusion — MUST use op "contains_any" with an array of lowercase substrings ` +
    `("gtm engineer","head of sales","revops","founder"), never "in"/"==" (an exact ` +
    `match on a headline almost never fires — this is the #1 bug we are fixing). The ` +
    `headline is the strongest fit signal we have; weight persona inclusions accordingly.\n\n` +
    `EXCLUSIONS — "who we are NOT". When the ICP explicitly names a kind of company ` +
    `it does not want (e.g. "not cold-calling agencies", "no pure branding/messaging ` +
    `marketing agencies"), emit a signal with a NEGATIVE weight (-6 to -10) AND ` +
    `"disqualify": true. A disqualifier hard-caps the account below Not-ICP no matter ` +
    `what else it fires — so use it only for the genuine "we will not work with them" ` +
    `cases the ICP states, never as a mild preference. It must fire WHEN the bad trait ` +
    `is present, so use op == or in (never !=). Bind it to a real EXTRACTED feature ` +
    `(industry, department, country, employee_count) — pick the value(s) ` +
    `that best capture the named kind of company.\n\n` +
    `CRITICAL — stay faithful to the ICP. A signal must be exactly as narrow as ` +
    `what the ICP states, never broader:\n` +
    `- Preserve stated numbers exactly. "1-20 employees" becomes employee_count ` +
    `<= 20 (or a 1-20 range), NOT employee_count < 50. Never loosen a threshold.\n` +
    `- Map qualitative descriptors to the tightest faithful rule. "AI service ` +
    `businesses and agencies" becomes industry in the specific terms given, NOT ` +
    `a vague "operates in the AI space".\n` +
    `- Do not invent criteria the ICP never mentions, and do not generalize a ` +
    `narrow, niche ICP into a broad one. If the ICP is narrow, the signals are narrow.\n` +
    `- Only emit an exclusion the ICP actually states. Do not invent disqualifiers.\n` +
    `- Emit EVERY hard disqualifier the ICP states, each its own signal: a scorecard ` +
    `without them scores a company the ICP rules out as a strong fit. A size limit ` +
    `("fewer than 5 or more than 80 employees") is two knockouts on employee_count: ` +
    `op "<" with the minimum and op ">" with the maximum, both disqualify true. ` +
    `List the disqualifiers FIRST, then the inclusions.\n` +
    `- "Outside X" (a country, an industry) is op "not_in" with the list of what IS allowed, ` +
    `e.g. country not_in ["United States","Canada"]. Never use "!=".\n` +
    `- industry values are plain lowercase words found in real industry names (LinkedIn's), ` +
    `never ids or slugs: cybersecurity → ["cybersecurity","computer and network security"]; ` +
    `MSPs → ["managed service","it services"]; vertical SaaS → ["software"] plus the verticals.\n` +
    `- FIRMOGRAPHIC vs SEMANTIC exclusion — pick the right feature:\n` +
    `   • If a firmographic value cleanly isolates the excluded kind WITHOUT ` +
    `catching anyone you include (e.g. exclude a whole country, or an industry you ` +
    `never sell to), bind the disqualifier to that feature (country/industry/` +
    `employee_count) with == or in.\n` +
    `   • If an included kind shares the same firmographics (e.g. ICP excludes ` +
    `"cold-calling agencies" but INCLUDES "cold-email agencies" — both industry=agency; ` +
    `or excludes "pure branding agencies" while including other agencies), do NOT use ` +
    `a firmographic rule (it would nuke your real ICP). Emit TWO disqualifiers for ` +
    `that one exclusion:\n` +
    `       (a) a KEYWORD rule that fires automatically at score time. When the ` +
    `excluded kind is identifiable from the PERSON'S ROLE (a contractor, recruiter, ` +
    `SEO/branding operator, realtor, job-seeker), target the HEADLINE: feature ` +
    `"job_title", op "contains_any", disqualify true — because scraped leads often ` +
    `have ONLY a headline and no company keywords. Also emit the same terms on ` +
    `feature "keywords" (and "description") for company-level matches. Use ` +
    `HIGH-PRECISION lowercase terms that the excluded kind carries but the ` +
    `INCLUDED kind does NOT — e.g. cold-calling → ["cold calling","cold call",` +
    `"telemarketing","dialer","call center","outbound calling"] (NOT "appointment ` +
    `setting" or "lead generation", which cold-email shops also use); branding → ` +
    `["brand strategy","branding","visual identity","logo design","naming"]. ` +
    `disqualify true. Pick terms precise enough that a hard cap on them is safe.\n` +
    `       (b) a SEMANTIC backstop: feature "exclusion.<snake_case_key>", op ` +
    `"exists", disqualify true, label DESCRIBING the excluded kind precisely (a ` +
    `website read classifies the accounts the keywords miss).\n` +
    `   The keyword rule catches most automatically; the exclusion.<key> catches the ` +
    `rest. A too-broad firmographic disqualifier that nukes your real ICP is far ` +
    `worse than these — when in doubt, use keyword + semantic, never firmographic.\n\n` +
    `Each signal has:\n` +
    `- key: short snake_case id\n- label: one plain sentence that restates the ` +
    `ICP's own specifics (e.g. "1-20 employees", not "small company"; ` +
    `"cold-calling agencies — not a fit" for an exclusion)\n` +
    `- weight: integer -10..10. Positive = inclusion (higher = more predictive of ` +
    `fit). Negative = exclusion.\n` +
    `- disqualify: true ONLY on a hard exclusion (omit otherwise)\n` +
    `- rule: how it fires on a lead's features — ` +
    `{ "feature": <name>, "op": <operator>, "value": <value> }\n\n` +
    `Available features: ${FEATURE_VOCAB}\n` +
    `Operators: ==, >=, <=, >, <, in, not_in, exists, scaled, contains_any. For "in" and "not_in", value is an ` +
    `array. For any signal.* feature ALWAYS use "scaled" with value = the floor ` +
    `(min 0-10 score to count, e.g. 5); never use exists/in on a signal.* feature, ` +
    `and never put disqualify on a signal.* feature.\n\n` +
    `Respond with ONLY a JSON array, no prose.`;

  // The model call itself must never throw out of here — a dead key, a migrated-away
  // provider, a rate limit or an overloaded model would otherwise 500 the whole sync_icp
  // (the import already wrote the ICP prose before this rebuild). Degrade to
  // translation_failed so the route returns cleanly and the prose still syncs.
  let text;
  try {
    text = await generate(prompt, workspaceId);
  } catch (e) {
    console.error('[scorecardSeed] model call failed:', e.message);
    return { status: 'translation_failed', signals: [] };
  }
  // Defensive parse: strip any markdown fence, pull the JSON array, and never let
  // a malformed/truncated LLM response throw — degrade to translation_failed.
  const raw = String(text || '').trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  let parsed;
  try {
    parsed = JSON.parse(raw.match(/\[[\s\S]*\]/)?.[0] || raw);
  } catch (e) {
    console.error('[scorecardSeed] non-JSON scorecard response:', e.message);
    return { status: 'translation_failed', signals: [] };
  }

  // At most 12 inclusions and 10 knockouts, counted apart (GET-1549). One cap of 12 over
  // the whole list cut the knockouts off whenever the model listed them last, and a real
  // build came out with twelve positive rules and not one disqualifier.
  const all = Array.isArray(parsed) ? parsed : [];
  const isKnockout = (s) => s?.disqualify === true || s?.rule?.disqualify === true || Number(s?.weight) < 0;
  const signals = [...all.filter(isKnockout).slice(0, 10), ...all.filter((s) => !isKnockout(s)).slice(0, 12)]
    .map(s => {
      const rule = normalizeScorecardRule(s.rule, { disqualify: s?.disqualify === true });
      // Allow negatives now (exclusions). Default to a positive inclusion weight;
      // a disqualifier with a non-negative weight is forced negative so it always
      // reads as a detractor even if the model mislabels the sign.
      let weight = Math.max(-10, Math.min(10, Math.round(Number(s.weight) || 3)));
      // A negative-weight keyword/description rule IS an exclusion — force the hard
      // disqualifier (chosen policy: keyword matches cap, like a website-read flag).
      // The LLM is inconsistent about emitting the flag, so we set it deterministically.
      if ((rule.feature === 'keywords' || rule.feature === 'description') && weight < 0) {
        rule.disqualify = true;
      }
      if (rule.disqualify && weight >= 0) weight = -8;
      if (weight === 0) weight = rule.disqualify ? -8 : 1;
      return {
        key: String(s.key || '').trim().slice(0, 60),
        label: String(s.label || '').trim().slice(0, 200),
        weight,
        rule,
      };
    })
    .filter(s => s.key && s.label && s.rule.feature);

  if (signals.length === 0) return { status: 'translation_failed' };
  return { signals };
}
