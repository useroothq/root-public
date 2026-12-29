// The GTM Brain's research setup (GET-1400, PR 2): a one-time run that fills an empty brain with
// PROPOSED items, each with its sources, for a person to confirm.
//
// Two ways to run it, the same seven steps:
//   - THE AGENT (primary). `brain { action: "setup" }` hands the user's own agent (Claude Code, with web
//     search) the step plan; it researches and proposes items itself (`propose` with `step`), and
//     each step it finishes is marked done on the run.
//   - THE SERVER. "Start research" in the app queues a run the worker works through, one step a pass:
//     it reads the company's website (and, for Voice, the starter's own sent business email), asks the
//     model on the workspace's AI source (the person's own plan through `root runner`, else credits),
//     and proposes what comes back. Steps that need a web search run only when the server has one
//     (EXA_API_KEY); without it they are marked "Needs your agent", never guessed.
//
// A run is a row in brain_setup_runs (migration 2026_11_24_brain_setup.sql).

import { cleanLinks, keptRepoSource, runSources } from './ownSources.mjs';

// The company step's two passes (GET-1734): what it is and sells, then how it is different and the pillars.
const COMPANY_OVERVIEW = `Propose three things — crisp and scannable, never bare-bones one-liners. Every file must have enough operational detail that a rep or AI agent can immediately use it for outbound, positioning, or call prep. (0) The company file, COMPANY.md (GET-1891; section company, title 'Company'; body in their words: 2–3 sentences on what the company does, for whom, and the core problem it solves, then '## What we sell' with 1–2 sentences per offering linking brain/products/<offering>.md, '## Who it is for' (2–3 concrete bullets: economic buyer, champion, daily user), '## What we believe' (3–4 sharp, opinionated bullets on their thesis/POV in their words; leave out only if none exists), and '## Stage & context' if known; website on its own line). (1) The Market profile Overview (section market, title 'Overview'; body: 3–4 sentences on what is broken in the status quo, why now, their category name, and how they name their buyers; fields.shifting: 3–5 specific market shifts, each naming why it matters to buyers). (2) What it sells (GET-1592): one Products file per offering they name (section products, title: the offering's own name, like 'Lumen Pulse'; most companies have 1–3). fields.use_cases: 3–5 concrete use cases in their words. Body: a 1–2 sentence overview, then '## Capabilities', then 3–6 '### <capability>' blocks for what a buyer actually pays for, named as they name it, each with: '- **Solves:** <the buyer's pain it answers, in their words; several separated by ;>', '- **Outcome:** <what the buyer gets, 1–2 concrete sentences>', '- **Proof:** <a customer, number, or quote from their text; omit if none>', '- **Feature:** <the product's own name for it, when it has one>'.`;
const COMPANY_POSITIONING = `Propose two things, from what they wrote and the overview and products already proposed — concrete and operationally useful, never generic buzzwords. (1) How it is different (section value-prop, title "How it's different"): 3–4 categories a buyer would confuse it with (e.g. a CRM, an automation builder, a personal note tool, a point call recorder), one detailed bullet each in the form '**Not a <category>.** <what that category does and where it breaks>; <what this company does instead that it cannot>', in their terms. When they already say how they differ (a 'not a CRM' line, a comparison table), use that, not your own. (2) 3–5 Message pillars, each a distinct angle to lead with (title: the buyer's pain in one vivid sentence, in their words, like 'Pipeline reviews run on CRM fields that went stale a month ago'). A pillar has no body, only fields: fields.pain (1–2 specific sentences on what breaks and why it hurts), fields.value (1–2 concrete sentences on their answer, in their words), fields.for (which persona or segment it speaks to), fields.proof (1–3 concrete proof points from their text: customer, number, quote; leave empty if none, never invent), fields.capability (products/<offering>.md#<capability>, lower case, dashes, so it links), fields.outcome (1–2 sentences on the measurable/operational result). Make every pillar distinct: different pains, not one claim said five ways.`;

/** The steps, in order. `needs`: what a step reads; web search steps fall back to the agent. */
export const SETUP_STEPS = [
  // GET-1463: fuller files, but short and to the point. A field is never repeated in the body.
  { id: 'company', label: 'Research your company', sections: ['company', 'market', 'pillars', 'value-prop', 'products'], needs: ['website'],
    // GET-1734: two calls, each with room: what it is and sells, then how it is different and the pillars.
    parts: [
      { id: 'overview', sections: ['company', 'market', 'products'], strong: true, max_tokens: 6000, agent: COMPANY_OVERVIEW },
      { id: 'positioning', sections: ['value-prop', 'pillars'], strong: true, max_tokens: 6000, agent: COMPANY_POSITIONING },
    ],
    agent: `Read what the company wrote first: its own docs, then <site>/llms-full.txt and /llms.txt, then the sitemap's main pages (product, pricing, customers, about), and keep their words. Two passes. FIRST: ${COMPANY_OVERVIEW} THEN: ${COMPANY_POSITIONING} Cite every page you used as a source URL.` },
  { id: 'icp', label: 'Shape your ICP and personas', sections: ['market', 'icp', 'personas'], needs: ['website'],
    agent: "From the site's customers, case studies and pricing (and the deals already in Root, if any), propose three things. Be selective and concrete — brief and scannable, never bare-bones stubs. (1) The Ideal customer profile (section market, title 'Ideal customer profile'); body: '**Best fit:**' 2–3 concrete sentences (industry, size, stack, trigger), '**Buying path:**' 1–2 sentences (how they discover, evaluate, and sign), '**Not a fit:**' 1–2 sentences on hard disqualifiers. (2) 1–3 ICP segments (section icp; title: a narrow segment, like 'Series A–C B2B SaaS with a 5–20 person sales team on HubSpot'). Each segment's body MUST include every section below with concrete bullets: first line 'Industry · Company size (employees and team size) · Region'; '## Why they buy' (2–3 sentences); '## Tools they already use' (3–5 specific tools: CRM, call recorder, sequencer, etc.); '## Pain inside the team' (3–4 concrete bullets: what breaks, for whom, and what it costs); '## Technical capacity' (1–2 bullets: who sets it up and whether they have engineering/RevOps); '## Qualifies when' (3–5 concrete criteria); '## Not a fit when' (3–4 hard disqualifiers); '## Signs they need it now' (3–4 observable external triggers); '## People' (one bullet per persona: '**Persona title** (signs / pushes for it / uses it): what they care about and what they fear'). Segments must not overlap. (3) 2–4 Personas (section personas; title: the role, like 'Head of RevOps'), each a different buying role (economic buyer, champion, daily user). Never share role, pains, or words across personas. Fields only, no body: fields.role (2 sentences: seniority, mandate, KPIs owned), fields.titles (3–5 exact job titles), fields.responsibilities (3–4 concrete responsibilities), fields.problems (3–4 specific pains in their own terms), fields.how_they_buy (2 sentences: how they evaluate, who approves, what blocks them), fields.words (3–5 real phrases they say). Cite sources." },
  { id: 'competitors', label: 'Research competitors', sections: ['competitors'], needs: ['website', 'web_search'], strong: true,
    agent: "Find the competitors buyers really compare this company with, in three tiers (GET-1734). FIRST the ones the company names itself: its own vs, compare and alternative pages and its llms.txt. THEN direct competitors: the same category and the same buyer, found with a web search only when the company names fewer than four. LAST at most 1–2 indirect alternatives (e.g. a spreadsheet, DIY scripts, or a general tool). Never a broad platform just because it is famous, and never a company with a similar name. Read each competitor's own site and llms.txt so you use its real positioning. Propose 3–6 Competitors (title: the company name). Body MUST be structured markdown with enough meat for a real battlecard: 2–3 sentences on what they do, who they target, and how they price/position; '## Where they're strong' (3 concrete bullets); '## Where they're weak' (3 concrete bullets); '## When we win / lose' (2–3 bullets on deal dynamics). fields.type: 'direct' or 'indirect'; fields.named_by_company: true when the company's own pages name it; fields.how_we_win: 2–3 crisp sentences on the winning angle, in the company's words. Cite the page that names or compares it." },
  // How they sell (GET-1675): only the user knows it, so the agent asks; the server never guesses it.
  { id: 'selling', label: 'Learn how you sell', sections: ['how-we-sell'], needs: ['user'],
    agent: "Ask, do not research: only the user knows how they sell. Their site's pricing page and its calls to action ('Book a demo', 'Start free') are a starting guess to check with them, and when you have their CRM connector here, read the pipeline's stage names from it and show them. Propose three sections of How we sell (section 'how-we-sell', title the section's name) with concrete operational detail — not 1-line stubs. (1) 'Motion': inbound, outbound, or product-led (and the mix, main one first), where deals originate, trial/pilot structure, and pricing/packaging tiers. (2) 'Deal stages': every stage in their own names, numbered, each with its concrete exit criteria (what moves a deal forward), plus typical sales cycle length and ACV/deal size range. (3) 'Who is on a deal': who on their side works it (founder, AE, SE, CSM) and who on the buyer's side is usually involved, linked to personas (links: brain/personas/<name>.md), plus common stall points if shared. Concise bullets, their words. The source is the user: evidence { quotes: [{ text: '<what they said, in their words>', label: '<their name>, in chat, <date>' }] } plus any page you read." },
  { id: 'stack', label: 'Check hiring and tech stack', sections: ['signals'], needs: ['web_search'],
    agent: "Work out which hiring and tech stack changes mark a good prospect for this company. Propose four to six Signals, no body, a mix of the two types: hiring (roles being hired that show the pain, like a first RevOps hire or a sales team doubling) and tech_stack (tools they adopt or leave, like moving to HubSpot or buying a call recorder). Title: the signal in a few words, like 'Hiring a first RevOps lead'. fields.type 'hiring' or 'tech_stack', fields.look_for (one or two concrete things to look for: the job title, the tool name), fields.why (one sentence: why it means they need this now). Cite sources." },
  { id: 'keywords', label: 'Propose keywords', sections: ['keywords'], needs: ['web_search'],
    agent: "Propose five to ten Keywords buyers use for the problem, the solution category and competitors (title: the keyword itself), no body: fields.intent (problem, solution, competitor or category), fields.where (where you saw it). Start from the company's own words (its category name, the phrases it repeats); search the web only for the words buyers use that its text leaves out. Cite where you saw them." },
  { id: 'signals', label: 'Configure buying signals', sections: ['signals'], needs: [],
    agent: "Propose three to five external buying Signals to watch: funding rounds, leadership changes (a new CRO, VP Sales or Head of RevOps) and anything else that makes an account ready now. No body: fields.type (funding, leadership or other), fields.look_for, fields.why (one sentence)." },
  { id: 'voice', label: 'Learn your voice', sections: ['voice'], needs: ['website', 'emails'],
    agent: "Read how the company writes on its site (and, if the user lets you, a few of their own sent business emails; never personal or internal mail). Propose 4–6 Voice rules (title: the rule, like 'Lead with the outcome'), no body: fields.do (2–3 concrete writing behaviors), fields.dont (2 concrete anti-patterns), fields.phrases (2–3 real phrases they actually use, quoted verbatim from the source)." },
];
const STEP_IDS = SETUP_STEPS.map(s => s.id);

/**
 * In a chat, nothing goes into the Brain until the user approves it (GET-1675), the same questions
 * /welcome asks on its cards (BrainResearch): `before` is what to ask before researching (only the
 * audience asks first: who they sell to is theirs to say), `ask` is the question with the draft, and
 * `phase` groups the steps into the order the user sees.
 */
export const STEP_CONFIRM = {
  company: { phase: 'Your company', ask: 'Here is what I found about your company: what you do, what you sell, how you are different and the angles to lead with. Does this look right? Tell me anything that is off.' },
  icp: { phase: 'Your ideal customer and buyer personas',
    before: 'Before you research: ask who their best customers are (industry, size, the tools they run) and who signs, who pushes for it and who uses it day to day. Use their answer first; the site only fills the gaps.',
    ask: 'Show the ideal customer profile and each segment, then the personas as a numbered list. Ask: "Is this who you sell to? Change anything that is off, and keep the personas that really buy from you (or write your own)." Propose only what they keep.' },
  competitors: { phase: 'Your competitors', ask: 'List the competitors as a numbered list, one line each. Ask: "Keep the ones you run into in deals, or name one I missed." Propose only the ones they keep and the ones they add.' },
  selling: { phase: 'How you sell',
    before: 'Ask in one message: how do deals usually start (inbound, outbound, product-led)? What are your deal stages, and how long does a deal usually take? Who is usually on a deal, on your side and theirs?',
    ask: 'Show the three sections (Motion, Deal stages, Who is on a deal) in a few lines each. Ask: "Is this how you sell? Change anything that is off." Propose what they approve, with their corrections.' },
  stack: { phase: 'Market signals and keywords', ask: 'Show the hiring and tech stack signals as a numbered list. Ask: "Keep the useful ones." Propose only those.' },
  keywords: { phase: 'Market signals and keywords', ask: 'Show the keywords as one list. Ask: "Keep the useful ones." Propose only those.' },
  signals: { phase: 'Market signals and keywords', ask: 'Show the buying signals as a numbered list. Ask: "Keep the useful ones." Propose only those.' },
  voice: { phase: 'Your voice', ask: 'Show the voice rules, each with one phrase they really use. Ask: "Is this how you sound?" Propose what they keep, with their corrections.' },
};
export const stepOf = (id) => SETUP_STEPS.find(s => s.id === id) ?? null;

export const STEP_STATES = ['pending', 'running', 'waiting', 'done', 'skipped', 'needs_agent', 'failed'];
const FINISHED = new Set(['done', 'skipped', 'needs_agent', 'failed']);

/** A run's steps: every step once, in order, with its state. Pure. */
export function runSteps(stored = []) {
  const by = new Map((Array.isArray(stored) ? stored : []).map(s => [s?.id, s]));
  return SETUP_STEPS.map(s => {
    const have = by.get(s.id) ?? {};
    return { id: s.id, label: s.label, status: STEP_STATES.includes(have.status) ? have.status : 'pending', note: have.note ?? null, proposals: have.proposals ?? 0,
      ...(have.own_call ? { own_call: have.own_call } : {}), ...(have.at ? { at: have.at } : {}), ...(have.reason ? { reason: have.reason } : {}), ...(Array.isArray(have.files) && have.files.length ? { files: have.files } : {}) };
  });
}

/** The run's state from its steps: done when every step is finished. Pure. */
export function runStatus(steps) {
  if (steps.every(s => FINISHED.has(s.status))) return 'done';
  if (steps.some(s => s.status === 'waiting')) return 'waiting';
  return steps.some(s => s.status !== 'pending') ? 'running' : 'queued';
}

/** The next step the server works on, or null. Pure. */
export const nextStep = (steps) => steps.find(s => s.status === 'pending' || s.status === 'running' || s.status === 'waiting') ?? null;

/** Can the server do this step with what it has? -> true, or why not. Pure. */
export function serverCan(step, { website = null, webSearch = false } = {}) {
  const s = stepOf(step.id ?? step);
  if (!s) return 'unknown_step';
  if (s.needs.includes('website') && !website && s.id !== 'voice') return 'no_website';
  if (s.needs.includes('web_search') && !webSearch) return 'needs_web_search';
  if (s.needs.includes('user')) return 'needs_user';
  return true;
}

/**
 * What an agent gets for `brain { action: "setup" }`: the steps with their state and how to do each,
 * the company's website, and how to propose. Pure.
 */
export function agentPlan({ run = null, website = null, company = null, brain = null, brainUrl = null } = {}) {
  const steps = runSteps(run?.steps ?? []);
  const lines = [
    ...(website ? [] : [
      'FIRST: ask the user for their company website (and the company name), then call brain { action: "setup", website, name }. The research starts from the site; nothing else works well without it.',
      '',
    ]),
    `Set up the GTM Brain for ${company ?? 'this company'}${website ? ` (${website})` : ''}. One-time research. Work through the steps in order with your web tools.`,
    'Before you research, ask the user what to use: their website (always), and anything they already wrote down (an ICP doc, positioning, a pitch deck, files in this repository, links). Read their own material first and keep its words; the web only fills what it leaves out. The user decides what goes in.',
    `READ IN THIS ORDER: their own docs, then ${website ? `https://${website}` : 'the site'}/llms-full.txt and /llms.txt (what they wrote for models: read them like their docs), then the sitemap's main pages, then the home page's links. Their own vs, compare and alternative pages name their real competitors.`,
    'USE THEIR WORDS: before proposing anything, list their own phrases (the name of their category, how they name their buyers, their product and feature names, the terms they repeat). Reuse them in every title, pillar and product; never rename their category. An item their own text does not say is marked inferred: start its reason with "Inferred:".',
    'SEARCH ONLY FOR GAPS: search the web only for what their own text leaves out (direct competitors they do not name, the words buyers use).',
    'THE USER APPROVES EVERYTHING (like the cards in the app): nothing goes into the Brain until they say so. For each step, in order: research it, show the draft in chat (a few short lines per item, numbered so they can answer "keep 1 and 3"), ask the step\'s question below, wait for the answer, apply their corrections in their words, then propose ONLY what they kept, each with confirmed: true. What they drop is never proposed. A short answer like "looks right" or "go ahead" approves the draft as shown. Then mark the step done.',
    'ONE STEP AT A TIME: never run ahead to the next step, and never propose a step\'s items before the user has answered its question.',
    'The brain is markdown files under brain/ (read brain/BRAIN.md first). Each item you propose lands in its file: a persona in brain/personas/<name>.md, a competitor in brain/competitors/<name>.md, a pillar as a ### block under Pillars in brain/VALUE-PROP.md, a keyword or signal under Keywords or Signals in brain/MARKET.md, a voice rule in brain/VOICE.md, an ICP segment in brain/icp/<segment>.md, how they sell as ## sections of brain/HOW-WE-SELL.md, and so on. One document is one file at the top (COMPANY.md, VALUE-PROP.md, HOW-WE-SELL.md, VOICE.md, MARKET.md); folders for icp, personas, products, pillars, competitors, objections, pain-points, product-feedback, customer-language, signals, and reports. Link the files to each other with `links` (a persona to the objections it raises and the competitors it compares).',
    'MINIMUM DEPTH (CRITICAL): Keep writing crisp and scannable, NEVER bare-bones one-line stubs. Every file must have enough concrete, operational detail (specific tools, pains, disqualifiers, buyer quotes, exit criteria, competitive strengths/weaknesses, and real proof points where available) that an AE, marketer, or AI agent can immediately run outbound, positioning, battlecards, or call prep from it without asking follow-up questions. Follow every section and bullet minimum named in each step.',
    'For each item: brain { action: "propose", step: "<step id>", confirmed: true, section, title, body, fields, links?: [{ path, label }], evidence: { sources: [{ url, title }], quotes? }, reason }.',
    'Every item needs a source: the URL you read, or for what the user told you a quote of their words (quotes: [{ text, label: "<their name>, in chat, <date>" }]). Plain, concrete text — no filler, no fluff, no em dashes. An approved item is written into its file right away, as a version noted "From setup research".',
    'When a step is finished (or the user wants none of it): brain { action: "setup", step: "<step id>", status: "done" | "skipped" }.',
    '',
    'THE ORDER (tell the user this plan before you start, then go through it):',
  ];
  const phases = [...new Set(SETUP_STEPS.map(d => STEP_CONFIRM[d.id].phase))];
  for (const [i, ph] of phases.entries()) {
    const mine = steps.filter(s => STEP_CONFIRM[s.id].phase === ph);
    const all = mine.every(s => FINISHED.has(s.status) && s.status !== 'needs_agent');
    lines.push(`${i + 1}. ${ph}${all ? ' (done)' : ''}`);
  }
  lines.push('');
  for (const s of steps) {
    const def = stepOf(s.id);
    lines.push(`${s.status === 'done' ? '[done]' : s.status === 'skipped' ? '[skipped]' : '[ ]'} ${s.id}: ${def.label} → ${def.sections.join(', ')}`);
    if (!FINISHED.has(s.status) || s.status === 'needs_agent') {
      const c = STEP_CONFIRM[s.id];
      if (c.before) lines.push(`   FIRST ASK: ${c.before}`);
      lines.push(`   ${def.agent}`);
      lines.push(`   CONFIRM: ${c.ask}`);
    }
  }
  const finished = steps.every(s => FINISHED.has(s.status) && s.status !== 'needs_agent');
  if (brainUrl) {
    lines.push('', finished
      ? `THE BRAIN IS READY. Give the user the link to see it: ${brainUrl}. They can look through it there; to change anything, they tell you here and you propose it.`
      : `WHEN EVERY STEP IS DONE: give the user the link to see their Brain: ${brainUrl}. They can look through it there; to change anything, they tell you here.`);
  }
  if (brain) { lines.push('', 'What the brain holds now:', brain); }
  return { run_id: run?.id ?? null, steps, ...(brainUrl ? { brain_url: brainUrl } : {}), finished, text: lines.join('\n') };
}

// ── The server's step: the prompt and the answer ────────────────────────────

const JSON_SHAPE = `{"items":[{"section":"<one of the step's sections>","title":"<short>","body":"<markdown, or empty when the fields say it all>","fields":{...},"sources":["<url>"],"reason":"<one line>","inferred":false}]}`;

/** The part of a step a call works on (the company step has two, GET-1734), or the step itself. Pure. */
export function stepPart(stepId, partId = null) {
  const s = stepOf(stepId);
  if (!s) return null;
  const p = partId ? (s.parts ?? []).find(x => x.id === partId) : null;
  return p ? { ...p, step: s } : { id: null, sections: s.sections, agent: s.agent, strong: !!s.strong, max_tokens: null, step: s };
}

/**
 * The model's request for one step (or one part of it, `part`). `site`: [{ url, text, kind? }]; `own`:
 * what the company wrote itself (its docs, then its llms files, GET-1518/GET-1734), read first; `vocab`:
 * its own words (companyVocabulary); `named`: the competitors it names itself; `rivals`: those
 * competitors' own sites; `prior`: what the step's first part proposed; `emails`: [text]; `search`:
 * [{ url, title, text }]. `tier` is 'brain_strong' for the company and competitor calls. Pure.
 */
export function stepPrompt(stepId, { company = null, website = null, site = [], emails = [], search = [], brain = '', own = [], vocab = null, named = [], rivals = [], prior = [], part = null } = {}) {
  const s = stepOf(stepId);
  const pt = stepPart(stepId, part);
  const words = vocabularyText(vocab);
  // The llms files share one budget, llms-full.txt first (llms.txt is mostly its index); when they
  // carry the company's story, its web pages are cut shorter (measured in GET-1734: prompts tripled).
  let llmsLeft = stepId === 'company' || stepId === 'competitors' ? 30000 : 12000;
  const ownText = (d) => {
    if (d.kind !== 'llms') return String(d.text ?? '').slice(0, 6000);
    const t = String(d.text ?? '').slice(0, Math.max(0, llmsLeft));
    llmsLeft -= t.length;
    return t;
  };
  const ownDocs = own.map(d => ({ ...d, text: ownText(d) })).filter(d => d.kind !== 'llms' || d.text.length > 200);
  const pageChars = own.some(d => d.kind === 'llms') && llmsLeft < 15000 ? 3000 : 6000;
  const sources = [
    ...(ownDocs.length ? [`THEIR OWN DOCS (written by the company itself: its docs, then its llms.txt; read these first)\n${ownDocs.map(d => `SOURCE ${d.url}${d.title ? ` (${d.title})` : ''}\n${d.text}`).join('\n\n')}\nEND OF THEIR OWN DOCS`] : []),
    ...(named.length ? [`COMPETITORS THEY NAME THEMSELVES\n${named.map(n => `- ${n.name} (${n.source})`).join('\n')}`] : []),
    // Compare pages are for the competitors and how the company is different, not for its overview.
    ...site.filter(p => p.kind !== 'compare' || stepId === 'competitors' || part === 'positioning').map(p => `SOURCE ${p.url}${p.kind === 'compare' ? ' (their compare page)' : ''}\n${String(p.text ?? '').slice(0, p.kind === 'compare' ? 4000 : pageChars)}`),
    ...rivals.map(p => `SOURCE ${p.url} (${p.name}'s own site)\n${String(p.text ?? '').slice(0, 3000)}`),
    ...search.map(r => `SOURCE ${r.url}${r.title ? ` (${r.title})` : ''}\n${String(r.text ?? '').slice(0, 2500)}`),
    ...(emails.length ? [`THEIR OWN SENT EMAILS (business, for voice only; never quote names or private details)\n${emails.map(e => `---\n${String(e).slice(0, 800)}`).join('\n')}`] : []),
  ].join('\n\n');
  const label = pt.id ? `${s.label} (${pt.id})` : s.label;
  return {
    feature: `brain-setup:${s.id}${pt.id ? `:${pt.id}` : ''}`,
    tier: pt.strong ? 'brain_strong' : 'brain',
    system: `You research a company to set up its GTM brain: what it knows about its market, buyers and message. Step: ${label}. ${pt.agent}\n` +
      `Use ONLY the sources given. Every item cites at least one source URL from them (for voice from emails, cite the website instead). ` +
      (own.length ? `What the company wrote itself comes first (its docs and its llms.txt). When it already covers what this step proposes (its category, products, ICP, personas, voice, positioning, competitors), draft from it: keep its words and its choices, cite its URL, and set reason to "From <its title>". Use the website and the web only to fill what it leaves out, and never contradict it with a guess. ` : '') +
      // GET-1734: their language, not ours.
      `Write in the company's own words: reuse the exact terms it uses for its category, its buyers, its products and their features, in titles and in text. Never rename its category or invent your own labels for what it already named. When an item says something its own text does not say, set "inferred": true on it. ` +
      `Never invent customers, numbers or quotes. A source about a different company with a similar name is not about this one, and that company is not a competitor: leave it out. Plain, short text, no em dashes. ` +
      `Never say the same thing twice: what goes in a field is not repeated in the body, and the body never lists the fields with bold labels. Write the body as markdown. ` +
      `Answer with JSON only, in this shape: ${JSON_SHAPE}. ` +
      `Sections allowed: ${pt.sections.join(', ')}. Nothing found: {"items":[]}.`,
    messages: [{ role: 'user', content: `Company: ${company ?? 'unknown'}${website ? ` (${website})` : ''}\n\n` +
      (words ? `THEIR WORDS (reuse them)\n${words}\n\n` : '') +
      `What the brain holds now:\n${brain || '(empty)'}\n\n` +
      (prior.length ? `ALREADY PROPOSED IN THIS STEP\n${prior.map(it => `- ${it.section}: ${it.title}${it.body ? `\n${String(it.body).slice(0, 1500)}` : ''}`).join('\n')}\n\n` : '') +
      `${sources || '(no sources)'}` }],
    // The ICP step writes the ICP, its segments and the personas: more to say. Each part of the company step has its own room (GET-1734).
    max_tokens: pt.max_tokens ?? (s.id === 'icp' ? 8000 : s.id === 'competitors' ? 6000 : 4000),
  };
}

/** The model's answer as proposals for this step: only the step's sections, a title, a source URL. Pure. */
export function parseStepAnswer(stepId, text, { allowed = [], part = null } = {}) {
  const s = stepOf(stepId);
  const sections = stepPart(stepId, part)?.sections ?? s.sections;
  const raw = String(text ?? '');
  const at = raw.indexOf('{'), end = raw.lastIndexOf('}');
  if (at < 0 || end < at) return [];
  let data;
  try { data = JSON.parse(raw.slice(at, end + 1)); } catch { return []; }
  // www and the bare host are the same site, and a trailing slash or capital host changes nothing
  // (rev-box.com's home answers on the bare host, the model cites www, GET-1442).
  const norm = (u) => String(u).trim().replace(/^https?:\/\//i, '').replace(/^www\./i, '').replace(/\/+$/, '').replace(/^[^/?#]+/, h => h.toLowerCase());
  const ok = new Set(allowed.map(norm));
  const out = [];
  for (const it of Array.isArray(data?.items) ? data.items : []) {
    if (!it || !sections.includes(it.section) || !String(it.title ?? '').trim()) continue;
    const urls = (Array.isArray(it.sources) ? it.sources : []).map(u => String(typeof u === 'string' ? u : u?.url ?? '')).filter(u => /^https?:\/\//.test(u));
    // A source the model made up is dropped; with none left, so is the item.
    const real = ok.size ? urls.filter(u => { const n = norm(u); return ok.has(n) || [...ok].some(k => /^[/?#]/.test(n.slice(k.length)) && n.startsWith(k)); }) : urls;
    if (!real.length) continue;
    const fields = it.fields && typeof it.fields === 'object' && !Array.isArray(it.fields) ? { ...it.fields } : {};
    // A competitor says which tier it is (GET-1734): direct or indirect, and whether the company names it.
    if (it.section === 'competitors') {
      const t = String(fields.type ?? '').toLowerCase();
      fields.type = t === 'indirect' ? 'indirect' : 'direct';
      if (fields.named_by_company != null) fields.named_by_company = fields.named_by_company === true || fields.named_by_company === 'true';
    }
    // Said in their own words, or inferred: an inferred item says so in its reason (GET-1734).
    const why = it.reason ? String(it.reason).slice(0, 280) : s.label;
    const inferred = it.inferred === true || it.inferred === 'true';
    out.push({ section: it.section, title: String(it.title).slice(0, 160), body: it.body ? String(it.body) : null, fields,
      evidence: { sources: real.map(url => ({ url })) }, reason: inferred && !/^inferred\b/i.test(why) ? `Inferred: ${why}` : why, ...(inferred ? { inferred: true } : {}) });
  }
  return out.slice(0, 12);
}

// ── Reads of the company: the website and the starter's own business email ──

const strip = (html) => String(html ?? '').replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>|<noscript[\s\S]*?<\/noscript>/gi, ' ')
  .replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&#39;|&rsquo;/g, "'").replace(/&quot;/g, '"').replace(/\s+/g, ' ').trim();

// The pages that say what a company sells and to whom, best first (GET-1442: /programs and /faq were
// skipped, so rev-box.com read as its home page alone).
const PAGE_KEYS = ['about', 'product', 'platform', 'feature', 'solution', 'service', 'program', 'pricing', 'how-it-works', 'customer', 'case',
  'industr', 'integration', 'why', 'use-case', 'faq', 'compare', 'vs'];
const pageRank = (url) => { const path = url.replace(/^https?:\/\/[^/]+/, '').toLowerCase(); const i = PAGE_KEYS.findIndex(k => path.includes(k)); return i < 0 ? 99 : i; };
/** A page where the company compares itself with a competitor: /vs/x, /compare/x, /x-alternative, a-vs-b (GET-1734). Pure. */
const NOT_COMPARE = /(^|\/)(docs?|documentation|help|api|guides?|tutorials?|handbook|changelog|academy|learn|kb|support|reference)(\/|$)/i;
export const isComparePath = (path) => {
  const p = String(path ?? '').replace(/^https?:\/\/[^/]+/, '');
  return !NOT_COMPARE.test(p) && /(^|\/)(vs|versus|compare|comparison|alternatives?)(\/|$)|(^|[/-])vs-|-vs(-|\/|$)|-alternatives?(\/|$)/i.test(p);
};
/** Compare pages that name the company, or sit under /vs or /compare, before a blog post that compares two other things. */
const compareRank = (path, ownKey) => {
  const p = String(path ?? '').toLowerCase();
  if (ownKey && p.replace(/[^a-z0-9/]/g, '').includes(ownKey) && /vs|versus/.test(p)) return 0;
  if (/(^|\/)(vs|versus|compare|comparison|alternatives?)\/[a-z0-9-]+$/.test(p) || /-alternatives?$/.test(p)) return 1;
  return 2;
};
const SKIP_LINK = /\.(css|js|png|jpe?g|svg|ico|webp|woff2?|pdf|xml|txt|gif|mp4|zip)$/i;
const MAX_COMPARE = 6;

/** Is this body plain text and not an HTML page (a site that answers every path with its home page)? Pure. */
const plainText = (t) => { const x = String(t ?? '').trim(); return x.length > 200 && !/^<(!doctype|html|head|body)\b/i.test(x) && !/<html[\s>]/i.test(x.slice(0, 2000)); };

/**
 * The company's site as it describes itself (GET-1734), in the order the research reads it:
 *   1. /llms-full.txt, then /llms.txt: what the company wrote for models to read, kept whole-ish
 *      (kind 'llms'; read like their own docs, its words kept);
 *   2. the home page;
 *   3. the main pages, from the sitemap and the home page's links, best first (pricing, product,
 *      customers…);
 *   4. its own compare pages (/vs/x, /compare/x, x-alternative; kind 'compare'), where it names its
 *      real competitors.
 * `get(url)` -> body. A site can serve its home page on the bare domain and every other page only on
 * www (rev-box.com, GET-1442), so each page is tried on the host that answered the home page, then on
 * the other one. Everything after the home page is read at the same time (GET-1508), and `onPage(n)`
 * hears the count each time one more page has been read. `light`: the home page and llms.txt only (a
 * competitor's site). -> [{ url, text, kind?: 'llms' | 'compare' }]
 */
export async function readSite(domain, { get = defaultGet, maxPages = 10, onPage = null, light = false } = {}) {
  const host = String(domain ?? '').trim().replace(/^https?:\/\//i, '').replace(/^www\./i, '').split('/')[0].toLowerCase();
  if (!host) return [];
  const bases = [`https://${host}`, `https://www.${host}`];
  const safeGet = async (u) => { try { return String(await get(u) ?? ''); } catch { return ''; } };
  let home = await safeGet(bases[0]);
  if (strip(home).length <= 200) { const w = await safeGet(bases[1]); if (strip(w).length > strip(home).length) { home = w; bases.reverse(); } }
  const sameSite = new RegExp(`^https?://(www\\.)?${host.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?=/|$)`, 'i');
  const pathOf = (h) => (h.startsWith('/') && !h.startsWith('//') ? h : sameSite.test(h) ? h.replace(sameSite, '') || '/' : null);
  const keep = (h) => h && h !== '/' && !SKIP_LINK.test(h) && !h.startsWith('/_next');
  const homeLinks = [...new Set([...home.matchAll(/href=["']([^"'#?]+)["']/g)].map(m => pathOf(m[1])).filter(keep).map(h => h.replace(/\/+$/, '')))];
  let read = 0;
  const counted = () => { read++; try { onPage?.(read); } catch { /* a note, never the read */ } };
  const homePage = { url: bases[0], text: strip(home).slice(0, 8000) };
  if (homePage.text.length > 200) counted();
  // A text file on either host, at once: the first that is real text.
  const textFile = async (path, max) => {
    const [a, b] = await Promise.all(bases.map(b0 => safeGet(b0 + path)));
    const [url, t] = plainText(a) ? [bases[0] + path, a] : plainText(b) ? [bases[1] + path, b] : [null, ''];
    if (!url) return null;
    counted();
    return { url, text: t.replace(/\r\n/g, '\n').trim().slice(0, max), kind: 'llms' };
  };
  const readPage = async (path, max) => {
    let url = bases[0] + path, t = strip(await safeGet(url));
    if (t.length <= 200) { url = bases[1] + path; t = strip(await safeGet(url)); }
    if (t.length <= 200) return null;
    counted();
    return { url, text: t.slice(0, max) };
  };
  if (light) {
    const llms = await textFile('/llms.txt', 12000);
    return [...(llms ? [llms] : []), homePage].filter(p => p.text.length > 200);
  }
  // The home page's main links are read while the llms files and the sitemap arrive.
  const ranked = (list) => list.filter(h => pageRank(h) < 99 && !isComparePath(h)).sort((a, b) => pageRank(a) - pageRank(b));
  const first = ranked(homeLinks).slice(0, maxPages - 1);
  const [full, short, map, firstPages] = await Promise.all([
    textFile('/llms-full.txt', 60000), textFile('/llms.txt', 20000), sitemapPaths(bases[0], safeGet, pathOf),
    Promise.all(first.map(p => readPage(p, 6000))),
  ]);
  const all = [...new Set([...homeLinks, ...map.map(h => h.replace(/\/+$/, ''))])].filter(keep);
  const more = ranked(all).filter(h => !first.includes(h)).slice(0, Math.max(0, maxPages - 1 - firstPages.filter(Boolean).length));
  const ownKey = host.split('.')[0].replace(/[^a-z0-9]/g, '');
  const compare = all.filter(isComparePath).sort((a, b) => compareRank(a, ownKey) - compareRank(b, ownKey)).slice(0, MAX_COMPARE);
  const [morePages, comparePages] = await Promise.all([Promise.all(more.map(p => readPage(p, 6000))), Promise.all(compare.map(p => readPage(p, 4000)))]);
  const llms = [full, short].filter(Boolean);
  return [...llms, homePage, ...firstPages.filter(Boolean), ...morePages.filter(Boolean), ...comparePages.filter(Boolean).map(p => ({ ...p, kind: 'compare' }))]
    .filter(p => p.text.length > 200);
}

/** The site's paths from /sitemap.xml (and up to three sitemaps an index names). Never throws. */
async function sitemapPaths(base, get, pathOf) {
  const locs = (xml) => [...String(xml ?? '').matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/gi)].map(m => m[1]);
  const top = await get(`${base}/sitemap.xml`);
  if (!/<(urlset|sitemapindex)\b/i.test(top)) return [];
  let urls = locs(top);
  if (/<sitemapindex\b/i.test(top)) urls = (await Promise.all(urls.slice(0, 3).map(u => get(u)))).flatMap(locs);
  return urls.slice(0, 2000).map(pathOf).filter(Boolean);
}

// ── The company's own words (GET-1734) ──────────────────────────────────────

const STOP = new Set(('a an the and or but of to in on for with by from at as is are be was were it its this that these those your you our we us they their them ' +
  'can will more most all any each every not no into out up so than then also how what why when who which one two new get use using more just make like over own ' +
  'about across after before between both do does done have has had here there via per if may might must should would could very much many some such only other').split(' '));
const GENERIC_CATEGORY = new Set('single one all-in-one complete modern better best new easy simple open source platform platforms tool tools solution solutions way place home product products app apps company service suite system hub'.split(' '));
const wordsOf = (t) => String(t ?? '').toLowerCase().replace(/[’']/g, "'").match(/[a-z0-9][a-z0-9'+-]*[a-z0-9+]|[a-z0-9]/g) ?? [];

/**
 * The company's own vocabulary, from its own text (llms files, docs, pages; no model): the category it
 * puts itself in and the buyers it names ("X is the <category> for <buyers>"), its capitalised terms
 * (product and feature names), and the phrases it repeats. -> { category: [], buyers: [], names: [],
 * terms: [] }, each best first. Pure.
 */
export function companyVocabulary(texts = [], { company = null } = {}) {
  const list = (texts ?? []).map(t => String(t ?? '')).filter(Boolean);
  const own = String(company ?? '').toLowerCase().trim();
  const category = [], buyers = [];
  const add = (arr, v, n = 8) => { const x = String(v ?? '').replace(/\s+/g, ' ').replace(/^[\s"'*_>#-]+|[\s"'*_.,:;]+$/g, '').trim(); if (x.length >= 3 && x.length <= 90 && arr.length < n && !arr.some(a => a.toLowerCase() === x.toLowerCase())) arr.push(x); };
  // "<Company> is the <category> for <buyers>": with a company name, only sentences about it count
  // (its docs say "X is the required host for this event" about other things).
  const subject = own ? `${own.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:\\s+\\([^)]*\\))?,?\\s+` : '\\b';
  const sentence = new RegExp(`${subject}(?:is|are)\\s+(?:an?|the)\\s+((?:[\\w'&/+-]+\\s+){0,7}?[\\w'&/+-]+)\\s+(?:for|built for|that helps|that gives|made for)\\s+((?:[\\w'&/+-]+[ ,]+){0,6}?[\\w'&/+-]+)(?=[.;:\\n—(]|$|,? (?:so|to|with|who|that)\\b)`, 'gi');
  for (const t of list) {
    const head = t.slice(0, own ? 60000 : 4000);
    for (const m of head.matchAll(sentence)) {
      // "a single platform for people" names no category: every word is generic.
      if (wordsOf(m[1]).every(w => GENERIC_CATEGORY.has(w) || STOP.has(w))) continue;
      add(category, m[1]); add(buyers, m[2]);
    }
  }
  // Capitalised terms said at least twice: product, feature and category names.
  const caps = new Map();
  for (const t of list) for (const m of t.matchAll(/\b([A-Z][A-Za-z0-9]+(?:[ -][A-Z][A-Za-z0-9]+){1,3})\b/g)) {
    const k = m[1];
    if (k.toLowerCase() === own || STOP.has(k.split(/[ -]/)[0].toLowerCase())) continue;
    caps.set(k, (caps.get(k) ?? 0) + 1);
  }
  const names = [...caps].filter(([, n]) => n >= 2).sort((a, b) => b[1] - a[1] || b[0].length - a[0].length).slice(0, 20).map(([k]) => k);
  // Two- and three-word phrases it repeats, never starting or ending on a filler word.
  const grams = new Map();
  for (const t of list) {
    const w = wordsOf(t);
    for (let n = 2; n <= 3; n++) for (let i = 0; i + n <= w.length; i++) {
      const g = w.slice(i, i + n);
      if (STOP.has(g[0]) || STOP.has(g[n - 1]) || g.some(x => /^\d+$/.test(x)) || g.join(' ') === own) continue;
      const k = g.join(' ');
      grams.set(k, (grams.get(k) ?? 0) + 1);
    }
  }
  let terms = [...grams].filter(([, n]) => n >= 3).sort((a, b) => b[1] * b[0].split(' ').length - a[1] * a[0].split(' ').length);
  // A two-word phrase that is only ever part of one three-word phrase is that phrase.
  terms = terms.filter(([k, n]) => !terms.some(([k2, n2]) => k2 !== k && k2.includes(k) && n2 >= n));
  return { category, buyers, names, terms: terms.slice(0, 30).map(([k]) => k) };
}

/** The vocabulary as the lines a prompt reads, or '' when there is none. Pure. */
export function vocabularyText(v) {
  if (!v) return '';
  const line = (label, xs) => (xs?.length ? `${label}: ${xs.map(x => `"${x}"`).join(', ')}` : null);
  return [line('How they name their category', v.category), line('How they name their buyers', v.buyers), line('Their product and feature names', v.names), line('Phrases they repeat', v.terms)]
    .filter(Boolean).join('\n');
}

const titleCase = (s) => s.split(/[\s_-]+/).filter(Boolean).map(w => w.length <= 3 && /^(ai|crm|hq|io|ai)$/i.test(w) ? w.toUpperCase() : w[0].toUpperCase() + w.slice(1)).join(' ');
const NOT_A_NAME = /^(pricing|features?|alternatives?|competitors?|compare|comparisons?|vs|versus|others?|tools?|software|platforms?|index|all|best|top|us|blog|the|and|roundups?|overview|list|reviews?|guides?|more|page|products?)$/i;

/**
 * The competitors a company names itself (GET-1734): from its compare pages' addresses (/vs/gong,
 * /compare/root-vs-clari, /attio-alternative) and from its own text ("vs Gong", "compared to Clari",
 * "an alternative to Attio"). Never itself. -> [{ name, key, source }], at most `max`. Pure.
 */
export function namedCompetitors(pages = [], { company = null, website = null, max = 8 } = {}) {
  const ownKeys = new Set([company, String(website ?? '').replace(/^https?:\/\//, '').replace(/^www\./, '').split(/[./]/)[0]].filter(Boolean).map(x => String(x).toLowerCase().replace(/[^a-z0-9]/g, '')));
  const out = [];
  const add = (raw, source) => {
    const name = String(raw ?? '').replace(/\s+/g, ' ').trim();
    const key = name.toLowerCase().replace(/[^a-z0-9]/g, '');
    // "Acuity" and "Acuity Scheduling" are one competitor.
    if (!key || key.length < 2 || ownKeys.has(key) || NOT_A_NAME.test(name) || out.some(o => o.key.startsWith(key) || key.startsWith(o.key)) || out.length >= max) return;
    out.push({ name, key, source });
  };
  for (const p of pages ?? []) {
    const path = String(p.url ?? '').replace(/^https?:\/\/[^/]+/, '').replace(/\/+$/, '').toLowerCase();
    const last = path.split('/').pop() ?? '';
    let m;
    if ((m = /(?:^|\/)(?:vs|versus|compare|comparison|alternatives?)\/([a-z0-9-]+)$/.exec(path))) {
      const slug = m[1];
      const parts = slug.split(/-vs-|-versus-/);
      for (const x of parts.length > 1 ? parts : [slug.replace(/-alternatives?$/, '')]) add(titleCase(x), p.url);
    } else if ((m = /^(.+?)-(?:vs|versus)-(.+)$/.exec(last))) {
      // A blog post comparing two other things ("anonymous vs identified events") names no competitor:
      // only a page with the company on one side does.
      const sides = [m[1], m[2]];
      const own = sides.findIndex(x => ownKeys.has(x.replace(/[^a-z0-9]/g, '')));
      if (own >= 0) add(titleCase(sides[1 - own]), p.url);
    }
    else if ((m = /^(.+?)-alternatives?$/.exec(last))) add(titleCase(m[1]), p.url);
  }
  for (const p of (pages ?? []).filter(x => x.kind === 'llms' || x.kind === 'compare')) {
    for (const m of String(p.text ?? '').matchAll(/\b(?:vs\.?|versus|compared (?:to|with)|an alternative to|alternatives? to|instead of|switch(?:ing)? from)\s+([A-Z][A-Za-z0-9.&]+(?:\s[A-Z][A-Za-z0-9.&]+)?)/g)) add(m[1].replace(/\.$/, ''), p.url);
  }
  return out;
}

/**
 * What the company's own text leaves out for a step (GET-1734): the web search runs only for these.
 * `own`: all of the company's own text (docs, llms files, pages), `named`: the competitors it names.
 * -> [gap], empty when its own text covers the step. Pure.
 */
export function researchGaps(stepId, { own = '', named = [], vocab = null } = {}) {
  const t = String(own ?? '').toLowerCase();
  if (stepId === 'competitors') return named.length >= 4 ? [] : named.length >= 2 ? ['direct'] : ['direct', 'alternatives'];
  if (stepId === 'keywords') return (vocab?.terms?.length ?? 0) >= 8 ? ['buyer_words'] : ['category', 'buyer_words'];
  if (stepId === 'stack') return ['stack'];
  return [];
}

/**
 * Search results about a different company that shares this one's name: another domain whose name is
 * the same once dots and dashes go (revbox.ai and revbox.co for rev-box.com, GET-1442). Cheaper models
 * listed them as competitors. -> the results without them. Pure.
 */
export function dropLookalikes(results, website) {
  const host = String(website ?? '').toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').split('/')[0];
  if (!host) return results ?? [];
  const label = (h) => h.replace(/^www\./, '').split('.')[0].replace(/[^a-z0-9]/g, '');
  const name = label(host);
  return (results ?? []).filter((r) => {
    let h = '';
    try { h = new URL(r.url).hostname.toLowerCase(); } catch { return true; }
    const bare = h.replace(/^www\./, '');
    if (bare === host || bare.endsWith(`.${host}`)) return true;
    return !(name.length >= 4 && label(h) === name);
  });
}

async function defaultGet(url) {
  try { const r = await fetch(url, { redirect: 'follow', headers: { 'user-agent': 'Root' }, signal: AbortSignal.timeout(15_000) }); return r.ok ? await r.text() : ''; }
  catch { return ''; }
}

const FREE_MAIL = /@(gmail|googlemail|outlook|hotmail|live|yahoo|icloud|me|proton|protonmail|gmx|web|aol)\./i;

/**
 * The starter's own sent emails from a WORK mailbox to people outside the company: what Voice reads.
 * Never a personal mailbox (a free mail provider, or one they marked Personal account), never internal
 * mail. -> [text], at most `limit`.
 */
export async function ownBusinessEmails(db, ws, userId, { limit = 20 } = {}) {
  if (!userId) return [];
  const [{ data: member }, { data: own }] = await Promise.all([
    db.from('workspace_members').select('personal_mailboxes').eq('workspace_id', ws).eq('user_id', userId).maybeSingle(),
    db.from('workspace_own_domains').select('domain').eq('workspace_id', ws).limit(20),
  ]);
  const personal = new Set((member?.personal_mailboxes ?? []).map(s => String(s).toLowerCase()));
  const domains = (own ?? []).map(d => String(d.domain).toLowerCase()).filter(Boolean);
  const { data } = await db.from('observations').select('value, raw').eq('workspace_id', ws).eq('property', 'interaction.email_sent').eq('owner_user_id', userId)
    .order('observed_at', { ascending: false }).limit(200);
  const out = [];
  for (const o of data ?? []) {
    const from = String(o.raw?.from ?? '').toLowerCase();
    if (!from || FREE_MAIL.test(from) || personal.has(from)) continue;
    if (domains.length && !domains.some(d => from.endsWith(`@${d}`))) continue;
    const to = (o.raw?.to ?? []).map(t => String(t).toLowerCase());
    if (!to.length || to.every(t => domains.some(d => t.endsWith(`@${d}`)))) continue;   // internal mail
    if (o.raw?.bulk) continue;
    const text = String(o.raw?.text ?? o.value?.summary ?? '').split(/\n>|\nOn .+ wrote:/)[0].trim();
    if (text.length > 80) out.push(text.slice(0, 1200));
    if (out.length >= limit) break;
  }
  return out;
}

// ── Runs ────────────────────────────────────────────────────────────────────

const RUN_COLS = 'id, workspace_id, started_by, mode, status, steps, ai_source, created_at, updated_at, finished_at';

/** The workspace's latest run, or null. */
export async function latestRun(db, ws) {
  const r = await db.from('brain_setup_runs').select(RUN_COLS).eq('workspace_id', ws).order('created_at', { ascending: false }).limit(1);
  if (r?.error) return null;
  return r?.data?.[0] ?? null;
}

/** Start a run (or hand back the one still going). mode: 'agent' | 'server'. */
/**
 * `sources`: what the person handed over at "Create your Brain" (GET-1518), { links }. Kept on the run
 * (migration 2026_11_29_brain_setup_sources.sql); before that is applied the run starts without them.
 */
export async function startRun(db, ws, { userId = null, mode = 'agent', aiSource = null, sources = null } = {}) {
  const cur = await latestRun(db, ws);
  // The links and the repo read at onboarding (GET-1518, GET-1543), never a token.
  const repo = sources ? keptRepoSource(sources.repo) : null;
  const kept = sources ? { links: cleanLinks(sources.links).links, ...(repo ? { repo } : {}) } : null;
  if (cur && cur.status !== 'done' && cur.status !== 'canceled') {
    // A second start on an open run adds to what it was handed; it never drops the links or the repo.
    if (kept?.links.length || kept?.repo) {
      const had = await runSources(db, cur.id).catch(() => ({}));
      const merged = { links: kept.links.length ? kept.links : (had.links ?? []), ...((kept.repo ?? had.repo) ? { repo: kept.repo ?? had.repo } : {}) };
      await db.from('brain_setup_runs').update({ sources: merged }).eq('id', cur.id).then(() => null, () => null);
    }
    if (mode === 'server' && cur.mode !== 'server') {
      const { data } = await db.from('brain_setup_runs').update({ mode: 'server', ai_source: aiSource, updated_at: new Date().toISOString() }).eq('id', cur.id).select(RUN_COLS).single();
      return data ?? cur;
    }
    return cur;
  }
  const row = { workspace_id: ws, started_by: userId, mode, status: mode === 'server' ? 'queued' : 'running', steps: runSteps([]), ai_source: aiSource };
  let { data, error } = await db.from('brain_setup_runs').insert({ ...row, ...(kept ? { sources: kept } : {}) }).select(RUN_COLS).single();
  // The sources column not there yet: the run starts without the links rather than not at all.
  if (error && kept && /sources/.test(error.message ?? '')) ({ data, error } = await db.from('brain_setup_runs').insert(row).select(RUN_COLS).single());
  if (error) throw new Error(error.message);
  return data;
}

/**
 * Stop a run at one step: that step failed with `note` and `reason` (e.g. 'website': the site couldn't
 * be read, so nothing after it can be researched), every unfinished step after it skipped. The run is done.
 */
export function stopRun(db, ws, runId, stepId, opts) {
  return underRunLock(runId, () => stopRunNow(db, ws, runId, stepId, opts));
}

async function stopRunNow(db, ws, runId, stepId, { note, reason }) {
  const { data: run } = await db.from('brain_setup_runs').select(RUN_COLS).eq('workspace_id', ws).eq('id', runId).maybeSingle();
  if (!run) return null;
  const at = new Date().toISOString();
  const steps = runSteps(run.steps).map((s) => {
    if (s.id === stepId) { const { own_call, ...rest } = s; return { ...rest, status: 'failed', note, reason, at }; }
    return FINISHED.has(s.status) ? s : { ...s, status: 'skipped', note: null, at };
  });
  const { data } = await db.from('brain_setup_runs').update({ steps, status: 'done', updated_at: at, finished_at: at }).eq('id', runId).select(RUN_COLS).single();
  return data ?? { ...run, steps, status: 'done' };
}

// Steps of one run now work at the same time (GET-1463): their writes to the run's steps go one after
// another in this process, so none overwrites another's.
const runLocks = new Map();
function underRunLock(runId, fn) {
  const prev = runLocks.get(runId) ?? Promise.resolve();
  const next = prev.then(fn, fn);
  const tail = next.catch(() => {});
  runLocks.set(runId, tail);
  tail.then(() => { if (runLocks.get(runId) === tail) runLocks.delete(runId); });
  return next;
}

/** Set one step's state on a run; the run's status follows. */
export function markStep(db, ws, runId, stepId, patch) {
  return underRunLock(runId, () => markStepNow(db, ws, runId, stepId, patch));
}

async function markStepNow(db, ws, runId, stepId, patch) {
  if (!STEP_IDS.includes(stepId)) throw Object.assign(new Error('unknown_step'), { status: 400, code: 'unknown_step' });
  const { data: run } = await db.from('brain_setup_runs').select(RUN_COLS).eq('workspace_id', ws).eq('id', runId).maybeSingle();
  if (!run) return null;
  const steps = runSteps(run.steps).map(s => (s.id === stepId ? { ...s, ...patch, proposals: (s.proposals ?? 0) + (patch.add ?? 0), at: new Date().toISOString() } : s))
    .map(({ add, ...s }) => s);
  if (patch.own_call === null) for (const s of steps) if (s.id === stepId) delete s.own_call;
  const status = runStatus(steps);
  const { data } = await db.from('brain_setup_runs').update({ steps, status, updated_at: new Date().toISOString(), ...(status === 'done' ? { finished_at: new Date().toISOString() } : {}) })
    .eq('id', runId).select(RUN_COLS).single();
  return data ?? { ...run, steps, status };
}

