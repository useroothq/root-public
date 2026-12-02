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

/** The steps, in order. `needs`: what a step reads; web search steps fall back to the agent. */
export const SETUP_STEPS = [
  // GET-1463: fuller files, but short and to the point. A field is never repeated in the body.
  { id: 'company', label: 'Research your company', sections: ['market', 'pillars', 'value-prop', 'products'], needs: ['website'],
    agent: "Read the company's website (home, product, pricing, customers, about). Propose four things. (1) The Market profile Overview (section market, title 'Overview'; body: two or three sentences on what the company does, for whom and why now; fields.shifting: two to four changes in its market). (2) How it is different (section value-prop, title \"How it's different\"): the two or three categories a buyer would confuse it with (for example a CRM, an automation builder, a personal note tool), one bullet each in the form '**Not a <category>.** <what that category does>; <what this company does that it can't>'. Short and concrete, in the company's own terms. (3) Three to five Message pillars, each a different angle to lead with (title: the buyer's pain in one sentence, in their words, like 'Pipeline reviews run on CRM fields that went stale a month ago'). A pillar has no body, only fields: fields.pain (that pain, one sentence), fields.value (the value proposition that answers it, one sentence), fields.for (which persona or segment it speaks to), fields.proof (one or two concrete proof points taken from the site: a customer, a number, a quote; leave it empty when the site has none, never invent one). Make the pillars differ from each other: different pains, not one claim said five ways. (4) What it sells (GET-1592): one Products file per offering the site names (section products, title: the offering's name, like 'Lumen Pulse'; most companies have one to three). fields.use_cases: two to four use cases, a few words each. Body: '## Capabilities', then one '### <capability>' per thing the offering does that a buyer would pay for (two to five), each with these lines: '- **Solves:** <the pillar titles it answers, separated by ;>', '- **Outcome:** <what the buyer gets, one sentence>', '- **Proof:** <a customer, a number or a quote from the site; leave the line out when there is none>', '- **Feature:** <the product's own name for it, when it has one>'. On each pillar, fields.capability is the capability that answers it, written as products/<offering>.md#<capability> (lower case, dashes) so it links, and fields.outcome what the buyer gets. Cite every page you used as a source URL." },
  { id: 'icp', label: 'Shape your ICP and personas', sections: ['market', 'icp', 'personas'], needs: ['website'],
    agent: "From the site's customers, case studies and pricing (and the deals already in Root, if any), propose three things. Be selective: an ICP that fits everyone is useless. (1) The Ideal customer profile (section market, title 'Ideal customer profile'); body: '**Best fit:**' one or two sentences, '**Buying path:**' one sentence, '**Not a fit:**' one sentence. (2) One to three ICP segments (section icp; title: a narrow segment, like 'Series A–C B2B SaaS with a 5–20 person sales team on HubSpot'). Each segment's body is markdown, short bullets, in this order: a first line 'Industry · Company size (employees and team size) · Region'; '## Why they buy' (one or two sentences); '## Tools they already use' (the CRM, call recorder and other tools they run, two to four bullets); '## Pain inside the team' (two or three bullets: what breaks, for whom); '## Technical capacity' (one or two bullets: who would set it up, and whether they have an engineer or RevOps person to do it); '## Qualifies when' (three bullets); '## Not a fit when' (two or three hard disqualifiers); '## Signs they need it now' (two or three bullets, each something you could spot from outside the company); '## People' (one bullet per persona: '**Persona title** (signs / pushes for it / uses it): what they care about'). Segments must not overlap. (3) Two to four Personas (section personas; title: the role, like 'Head of RevOps'), each a different buying role: one who signs, one who pushes for it, one who uses it day to day. Two personas must never share their role, their pains or their words. Fields only, no body: fields.role (one sentence: who they are, their seniority and what they own), fields.titles (two to four job titles), fields.problems (their two or three top pains, one sentence each, in their terms, different from the other personas'), fields.how_they_buy (one sentence), fields.words (two or three phrases they use). The best information, nothing padded. Cite sources." },
  { id: 'competitors', label: 'Research competitors', sections: ['competitors'], needs: ['web_search'],
    agent: "Search the web for the competitors buyers actually compare this company with: first the best-known market leaders and big names in its category (the ones a buyer has heard of), then at most one or two close, smaller alternatives. Never list a small unknown project instead of a known leader. Propose four to six Competitors (title: the company name). Body is markdown: one sentence on what they do and for whom, then '## Where they're strong' (two bullets) and '## Where they're weak' (two bullets). fields.how_we_win: one or two sentences. Cite sources." },
  { id: 'stack', label: 'Check hiring and tech stack', sections: ['signals'], needs: ['web_search'],
    agent: "Work out which hiring and tech stack changes mark a good prospect for this company. Propose four to six Signals, no body, a mix of the two types: hiring (roles being hired that show the pain, like a first RevOps hire or a sales team doubling) and tech_stack (tools they adopt or leave, like moving to HubSpot or buying a call recorder). Title: the signal in a few words, like 'Hiring a first RevOps lead'. fields.type 'hiring' or 'tech_stack', fields.look_for (one or two concrete things to look for: the job title, the tool name), fields.why (one sentence: why it means they need this now). Cite sources." },
  { id: 'voice', label: 'Learn your voice', sections: ['voice'], needs: ['website', 'emails'],
    agent: "Read how the company writes on its site (and, if the user lets you, a few of their own sent business emails; never personal or internal mail). Propose three to five Voice rules (title: the rule, like 'Lead with the outcome'), no body: fields.do (one or two items), fields.dont (one item), fields.phrases (one or two phrases they really use, quoted from the source)." },
  { id: 'keywords', label: 'Propose keywords', sections: ['keywords'], needs: ['web_search'],
    agent: "Propose five to ten Keywords buyers use for the problem, the solution category and competitors (title: the keyword itself), no body: fields.intent (problem, solution, competitor or category), fields.where (where you saw it). Cite where you saw them." },
  { id: 'signals', label: 'Configure buying signals', sections: ['signals'], needs: [],
    agent: "Propose three to five external buying Signals to watch: funding rounds, leadership changes (a new CRO, VP Sales or Head of RevOps) and anything else that makes an account ready now. No body: fields.type (funding, leadership or other), fields.look_for, fields.why (one sentence)." },
];
const STEP_IDS = SETUP_STEPS.map(s => s.id);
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
  return true;
}

/**
 * What an agent gets for `brain { action: "setup" }`: the steps with their state and how to do each,
 * the company's website, and how to propose. Pure.
 */
export function agentPlan({ run = null, website = null, company = null, brain = null } = {}) {
  const steps = runSteps(run?.steps ?? []);
  const lines = [
    ...(website ? [] : [
      'FIRST: ask the user for their company website (and the company name), then call brain { action: "setup", website, name }. The research starts from the site; nothing else works well without it.',
      '',
    ]),
    `Set up the GTM Brain for ${company ?? 'this company'}${website ? ` (${website})` : ''}. One-time research. Work through the steps in order with your web tools.`,
    'Before you research, ask the user what to use: their website (always), and anything they already wrote down (an ICP doc, positioning, a pitch deck, files in this repository, links). Read their own material first and keep its words; the web only fills what it leaves out. The user decides what goes in.',
    'Show the user what you found for each step in a few lines and let them correct it before you propose it.',
    'The brain is markdown files under brain/ (read brain/BRAIN.md first). Each item you propose lands in its file: a persona in brain/personas/<name>.md, a competitor in brain/competitors/<name>.md, a pillar as a ### block under Pillars in brain/VALUE-PROP.md, a keyword or signal under Keywords or Signals in brain/MARKET.md, a voice rule in brain/VOICE.md, an ICP segment in brain/icp/<segment>.md, and so on. One document is one file at the top (COMPANY.md, VALUE-PROP.md, HOW-WE-SELL.md, VOICE.md, MARKET.md); folders only for icp, personas, competitors and objections. Link the files to each other with `links` (a persona to the objections it raises and the competitors it compares).',
    'For each item: brain { action: "propose", step: "<step id>", section, title, body, fields, links?: [{ path, label }], evidence: { sources: [{ url, title }], quotes? }, reason }.',
    'Every item needs a source (the URL you read). Short, plain text. The user asked for this research, so each item is written into its file right away, as a version noted "From setup research".',
    'When a step is finished (or has nothing to add): brain { action: "setup", step: "<step id>", status: "done" | "skipped" }.',
    '',
  ];
  for (const s of steps) {
    const def = stepOf(s.id);
    lines.push(`${s.status === 'done' ? '[done]' : s.status === 'skipped' ? '[skipped]' : '[ ]'} ${s.id}: ${def.label} → ${def.sections.join(', ')}`);
    if (!FINISHED.has(s.status) || s.status === 'needs_agent') lines.push(`   ${def.agent}`);
  }
  if (brain) { lines.push('', 'What the brain holds now:', brain); }
  return { run_id: run?.id ?? null, steps, text: lines.join('\n') };
}

// ── The server's step: the prompt and the answer ────────────────────────────

const JSON_SHAPE = `{"items":[{"section":"<one of the step's sections>","title":"<short>","body":"<markdown, or empty when the fields say it all>","fields":{...},"sources":["<url>"],"reason":"<one line>"}]}`;

/** The model's request for one step. `site`: [{ url, text }]; `emails`: [text]; `search`: [{ url, title, text }]. Pure. */
/** `own`: what the company already wrote down (GET-1518), [{ url, title, text }], read before anything else. */
export function stepPrompt(stepId, { company = null, website = null, site = [], emails = [], search = [], brain = '', own = [] } = {}) {
  const s = stepOf(stepId);
  const sources = [
    ...(own.length ? [`THEIR OWN DOCS (written by the company itself; read these first)\n${own.map(d => `SOURCE ${d.url}${d.title ? ` (${d.title})` : ''}\n${String(d.text ?? '').slice(0, 6000)}`).join('\n\n')}\nEND OF THEIR OWN DOCS`] : []),
    ...site.map(p => `SOURCE ${p.url}\n${String(p.text ?? '').slice(0, 6000)}`),
    ...search.map(r => `SOURCE ${r.url}${r.title ? ` (${r.title})` : ''}\n${String(r.text ?? '').slice(0, 2500)}`),
    ...(emails.length ? [`THEIR OWN SENT EMAILS (business, for voice only; never quote names or private details)\n${emails.map(e => `---\n${String(e).slice(0, 800)}`).join('\n')}`] : []),
  ].join('\n\n');
  return {
    feature: `brain-setup:${s.id}`,
    system: `You research a company to set up its GTM brain: what it knows about its market, buyers and message. Step: ${s.label}. ${s.agent}\n` +
      `Use ONLY the sources given. Every item cites at least one source URL from them (for voice from emails, cite the website instead). ` +
      (own.length ? `The company's own docs come first. When one already covers what this step proposes (its ICP, personas, voice, positioning, competitors), draft from it: keep its words and its choices, cite its URL, and set reason to "From <its title>". Use the website and the web only to fill what their docs leave out, and never contradict their docs with a guess. ` : '') +
      `Never invent customers, numbers or quotes. A source about a different company with a similar name is not about this one, and that company is not a competitor: leave it out. Plain, short text, no em dashes. ` +
      `Never say the same thing twice: what goes in a field is not repeated in the body, and the body never lists the fields with bold labels. Write the body as markdown. ` +
      `Answer with JSON only, in this shape: ${JSON_SHAPE}. ` +
      `Sections allowed: ${s.sections.join(', ')}. Nothing found: {"items":[]}.`,
    messages: [{ role: 'user', content: `Company: ${company ?? 'unknown'}${website ? ` (${website})` : ''}\n\nWhat the brain holds now:\n${brain || '(empty)'}\n\n${sources || '(no sources)'}` }],
    // The ICP step writes the ICP, its segments and the personas: more to say.
    max_tokens: s.id === 'icp' ? 8000 : 4000,
  };
}

/** The model's answer as proposals for this step: only the step's sections, a title, a source URL. Pure. */
export function parseStepAnswer(stepId, text, { allowed = [] } = {}) {
  const s = stepOf(stepId);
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
    if (!it || !s.sections.includes(it.section) || !String(it.title ?? '').trim()) continue;
    const urls = (Array.isArray(it.sources) ? it.sources : []).map(u => String(typeof u === 'string' ? u : u?.url ?? '')).filter(u => /^https?:\/\//.test(u));
    // A source the model made up is dropped; with none left, so is the item.
    const real = ok.size ? urls.filter(u => { const n = norm(u); return ok.has(n) || [...ok].some(k => /^[/?#]/.test(n.slice(k.length)) && n.startsWith(k)); }) : urls;
    if (!real.length) continue;
    out.push({ section: it.section, title: String(it.title).slice(0, 160), body: it.body ? String(it.body) : null, fields: it.fields ?? {},
      evidence: { sources: real.map(url => ({ url })) }, reason: it.reason ? String(it.reason).slice(0, 300) : s.label });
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

/**
 * The site's home page and up to `maxPages - 1` of its main pages, as text. `get(url)` -> html. A site
 * can serve its home page on the bare domain and every other page only on www (rev-box.com, GET-1442),
 * so each page is tried on the host that answered the home page, then on the other one. The main pages
 * are read at the same time (GET-1508: one by one they took eight seconds before the first model call),
 * and `onPage(n)` hears the count each time one more page has been read, the home page first.
 */
export async function readSite(domain, { get = defaultGet, maxPages = 8, onPage = null } = {}) {
  const host = String(domain ?? '').trim().replace(/^https?:\/\//i, '').replace(/^www\./i, '').split('/')[0].toLowerCase();
  if (!host) return [];
  const bases = [`https://${host}`, `https://www.${host}`];
  let home = await get(bases[0]);
  if (strip(home).length <= 200) { const w = await get(bases[1]); if (strip(w).length > strip(home).length) { home = w; bases.reverse(); } }
  const sameSite = new RegExp(`^https?://(www\\.)?${host.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?=/|$)`, 'i');
  const paths = [...new Set([...String(home).matchAll(/href=["']([^"'#?]+)["']/g)].map(m => m[1])
    .map(h => (h.startsWith('/') && !h.startsWith('//') ? h : sameSite.test(h) ? h.replace(sameSite, '') : null))
    .filter(h => h && h !== '/' && !/\.(css|js|png|jpe?g|svg|ico|webp|woff2?|pdf|xml|txt)$/i.test(h) && !h.startsWith('/_next') && pageRank(h) < 99)
    .map(h => h.replace(/\/+$/, '')))]
    .sort((a, b) => pageRank(a) - pageRank(b)).slice(0, maxPages - 1);
  const homePage = { url: bases[0], text: strip(home).slice(0, 8000) };
  let read = 0;
  const counted = () => { read++; try { onPage?.(read); } catch { /* a note, never the read */ } };
  if (homePage.text.length > 200) counted();
  const rest = await Promise.all(paths.map(async (path) => {
    let url = bases[0] + path, t = strip(await get(url));
    if (t.length <= 200) { url = bases[1] + path; t = strip(await get(url)); }
    if (t.length <= 200) return null;
    counted();
    return { url, text: t.slice(0, 6000) };
  }));
  return [homePage, ...rest.filter(Boolean)].filter(p => p.text.length > 200);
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

